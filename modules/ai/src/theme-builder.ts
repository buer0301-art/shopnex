// AI Theme & Page Builder:
// 1. editPage: edits a page's ThemeDocument (sections, blocks, global header/announcement bar, global colors/fonts,
//    and custom HTML/CSS blocks) from natural-language instructions + optional reference webpage screenshot, grounded
//    in the shop's real collections, products, menus and uploaded media.
// 2. editCode: writes or modifies Liquid / CSS / JSON theme files with automatic checkThemeFile() syntax validation
//    and one self-healing retry if Liquid parsing fails.
import { randomUUID } from 'node:crypto'
import { asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { sanitizeHtml } from '@shopnex/catalog'
import { collections as collectionsTable, productImages, products as productsTable } from '@shopnex/catalog/schema'
import { menus as menusTable, pages as pagesTable } from '@shopnex/content/schema'
import { shops } from '@shopnex/core/schema'
import type { Conn } from '@shopnex/db'
import { fileService } from '@shopnex/files'
import {
  MAX_SECTION_BLOCKS,
  THEME_STATIC_PAGE,
  resolveDocument,
  type ThemeBlock,
  type ThemeDefinition,
  type ThemeDocument,
  type ThemeSection,
  type ThemeSettingField,
  type ThemeSettings,
} from '@shopnex/storefront-sdk/theme'
import { checkThemeFile } from '@shopnex/theme'
import * as builtin from './builtin'
import type { aiThemeEditCodeInput, aiThemeEditPageInput } from './ai.contract'
import { AiError } from './ai.errors'
import { aiGenerations } from './ai.schema'

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const VALID_ID = /^[a-z][a-z0-9_-]{0,63}$/

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const makeId = (prefix: 's' | 'b') => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`

const settingEntrySchema = z.object({
  id: z.string().describe('Exact setting field id from the theme definition'),
  valueJson: z
    .string()
    .describe('JSON-encoded value matching the field type, e.g. "\\"#1f3a2e\\"", "true", "120", "[\\"hoodie\\"]"'),
})

const blockEditSchema = z.object({
  id: z.string().describe('Existing block id, or a new id like "b1a2b3c4d"'),
  type: z.string().describe('Exact block type declared on this section'),
  disabled: z.boolean().describe('false when visible, true when hidden'),
  settings: z.array(settingEntrySchema),
})

const sectionEditSchema = z.object({
  id: z.string().describe('Existing section id when modifying an existing section, or a new id like "s1a2b3c4d"'),
  type: z.string().describe('Exact section type declared in the theme definition'),
  disabled: z.boolean().describe('false when visible, true when hidden'),
  settings: z.array(settingEntrySchema),
  blocks: z.array(blockEditSchema),
})

const pageEditResponseSchema = z.object({
  globalSettingsPatch: z
    .array(settingEntrySchema)
    .describe('Global theme settings (colors, fonts, etc.) to update; empty array if unchanged'),
  updateGlobalSections: z
    .boolean()
    .describe('true ONLY when the user asked to change global header/announcement bar/footer sections'),
  globalSections: z
    .array(sectionEditSchema)
    .describe('Updated static global sections when updateGlobalSections is true; empty array otherwise'),
  pageSections: z
    .array(sectionEditSchema)
    .describe('Complete ordered list of sections for the target page after applying the requested changes'),
  summary: z
    .array(z.string())
    .describe('2 to 5 concise bullet points summarizing what was changed on the page'),
})

function decodeValue(raw: string): unknown {
  const trimmed = raw.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    return trimmed
  }
}

function coerceSettingValue(
  field: ThemeSettingField,
  raw: unknown,
): string | number | boolean | null | string[] | undefined {
  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'url':
    case 'image':
    case 'collection':
    case 'product':
    case 'link_list':
    case 'code':
      return typeof raw === 'string' ? raw : raw == null ? '' : String(raw)
    case 'richtext':
      return typeof raw === 'string' ? sanitizeHtml(raw) : ''
    case 'color':
      return typeof raw === 'string' && HEX_COLOR.test(raw.trim()) ? raw.trim() : undefined
    case 'checkbox':
      return typeof raw === 'boolean' ? raw : raw === 'true' ? true : raw === 'false' ? false : undefined
    case 'range': {
      const n = typeof raw === 'number' ? raw : Number(raw)
      if (!Number.isFinite(n)) return undefined
      const clamped = Math.min(field.max, Math.max(field.min, n))
      return clamped
    }
    case 'select': {
      const s = typeof raw === 'string' ? raw : String(raw ?? '')
      return field.options.some((o) => o.value === s) ? s : undefined
    }
    case 'product_list': {
      if (!Array.isArray(raw)) return undefined
      const list = raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      return field.limit ? list.slice(0, field.limit) : list.slice(0, 50)
    }
  }
}

function sanitizeSettingsMap(
  fields: readonly ThemeSettingField[],
  entries: { id: string; valueJson: string }[],
  fallbackBase: ThemeSettings = {},
): ThemeSettings {
  const byId = new Map(fields.map((f) => [f.id, f]))
  const out: ThemeSettings = { ...fallbackBase }
  for (const entry of entries) {
    const field = byId.get(entry.id)
    if (!field) continue
    const coerced = coerceSettingValue(field, decodeValue(entry.valueJson))
    if (coerced !== undefined) {
      out[field.id] = coerced
    }
  }
  return out
}

export function sanitizeThemeSectionsFromAi(
  definition: ThemeDefinition,
  existingSections: readonly ThemeSection[],
  proposed: z.infer<typeof sectionEditSchema>[],
): ThemeSection[] {
  const existingById = new Map(existingSections.map((s) => [s.id, s]))
  const usedIds = new Set<string>()
  const out: ThemeSection[] = []

  for (const sec of proposed.slice(0, 40)) {
    const secDef = definition.sections[sec.type]
    if (!secDef) continue

    const prev = existingById.get(sec.id)
    let id = VALID_ID.test(sec.id) && !usedIds.has(sec.id) ? sec.id : makeId('s')
    if (usedIds.has(id)) id = makeId('s')
    usedIds.add(id)

    const baseSettings = prev && prev.type === sec.type ? prev.settings : {}
    const settings = sanitizeSettingsMap(secDef.settings, sec.settings, baseSettings)

    const blockTypes = Object.keys(secDef.blocks)
    let blocks: ThemeBlock[] | undefined
    if (blockTypes.length > 0) {
      const prevBlocks = new Map((prev?.blocks ?? []).map((b) => [b.id, b]))
      const usedBlockIds = new Set<string>()
      const maxBlocks = secDef.max_blocks ?? MAX_SECTION_BLOCKS
      const perTypeCount = new Map<string, number>()
      blocks = []

      for (const blk of sec.blocks) {
        if (blocks.length >= maxBlocks) break
        const blkDef = secDef.blocks[blk.type]
        if (!blkDef) continue
        const count = (perTypeCount.get(blk.type) ?? 0) + 1
        if (blkDef.limit !== undefined && count > blkDef.limit) continue
        perTypeCount.set(blk.type, count)

        let bId = VALID_ID.test(blk.id) && !usedBlockIds.has(blk.id) ? blk.id : makeId('b')
        if (usedBlockIds.has(bId)) bId = makeId('b')
        usedBlockIds.add(bId)

        const prevBlk = prevBlocks.get(blk.id)
        const blkBase = prevBlk && prevBlk.type === blk.type ? prevBlk.settings : {}
        blocks.push({
          id: bId,
          type: blk.type,
          ...(blk.disabled ? { disabled: true } : {}),
          settings: sanitizeSettingsMap(blkDef.settings, blk.settings, blkBase),
        })
      }
    }

    out.push({
      id,
      type: sec.type,
      ...(sec.disabled ? { disabled: true } : {}),
      settings,
      ...(blocks && { blocks }),
    })
  }

  return out
}

function summarizeField(f: ThemeSettingField) {
  return {
    id: f.id,
    label: f.label,
    type: f.type,
    ...('options' in f ? { options: f.options.map((o) => o.value) } : {}),
    ...('min' in f ? { min: f.min, max: f.max } : {}),
    ...('language' in f ? { language: f.language } : {}),
  }
}

function summarizeDefinition(definition: ThemeDefinition) {
  return {
    globalSettings: definition.settings.map(summarizeField),
    sections: Object.fromEntries(
      Object.entries(definition.sections).map(([type, sec]) => [
        type,
        {
          name: sec.name,
          ...(sec.group ? { group: sec.group } : {}),
          settings: sec.settings.map(summarizeField),
          blocks: Object.fromEntries(
            Object.entries(sec.blocks).map(([bType, blk]) => [
              bType,
              { name: blk.name, ...(blk.limit ? { limit: blk.limit } : {}), settings: blk.settings.map(summarizeField) },
            ]),
          ),
        },
      ]),
    ),
  }
}

async function loadShopThemeContext(shopId: string, conn: Conn) {
  const [[shop], collections, products, menus, pages, recentFiles] = await Promise.all([
    conn.select({ name: shops.name, currency: shops.currency }).from(shops).where(eq(shops.id, shopId)),
    conn
      .select({ handle: collectionsTable.slug, title: collectionsTable.title })
      .from(collectionsTable)
      .where(eq(collectionsTable.shopId, shopId))
      .orderBy(asc(collectionsTable.createdAt))
      .limit(30),
    conn
      .select({ id: productsTable.id, handle: productsTable.slug, title: productsTable.title })
      .from(productsTable)
      .where(eq(productsTable.shopId, shopId))
      .orderBy(desc(productsTable.createdAt))
      .limit(25),
    conn
      .select({ handle: menusTable.handle, title: menusTable.title })
      .from(menusTable)
      .where(eq(menusTable.shopId, shopId))
      .limit(10),
    conn
      .select({ handle: pagesTable.handle, title: pagesTable.title })
      .from(pagesTable)
      .where(eq(pagesTable.shopId, shopId))
      .limit(15),
    fileService.list(shopId, { limit: 12, offset: 0 }, conn),
  ])

  const firstImages = products.length
    ? await conn
        .select({ productId: productImages.productId, url: productImages.url })
        .from(productImages)
        .where(eq(productImages.position, 0))
        .limit(50)
    : []
  const imgByProduct = new Map(firstImages.map((i) => [i.productId, i.url]))

  return {
    shopName: shop?.name ?? 'Shop',
    currency: shop?.currency ?? 'USD',
    collections,
    products: products.map((p) => ({
      handle: p.handle,
      title: p.title,
      imageUrl: imgByProduct.get(p.id) ?? null,
    })),
    menus,
    pages,
    recentMediaUrls: recentFiles.map((f) => ({ filename: f.filename, url: f.url })),
  }
}

export async function editPage(
  shopId: string,
  input: z.infer<typeof aiThemeEditPageInput>,
  userId: string | null | undefined,
  conn: Conn,
) {
  const textAi = await builtin.active(shopId, conn)
  if (!textAi) {
    throw new AiError('CAPABILITY_UNAVAILABLE', 'Turn on AI in Settings → AI first.')
  }

  const context = await loadShopThemeContext(shopId, conn)
  const currentPageSections =
    input.document.pages[input.pageKey]?.sections ?? input.definition.pages[input.pageKey]?.sections ?? []
  const currentStaticSections =
    input.document.pages[THEME_STATIC_PAGE]?.sections ?? input.definition.pages[THEME_STATIC_PAGE]?.sections ?? []

  const id = randomUUID()
  const started = Date.now()

  const promptText =
    `Shop: ${context.shopName} (${context.currency})\n` +
    (textAi.brandVoice ? `Brand voice: ${textAi.brandVoice}\n` : '') +
    `Target page being edited: "${input.pageKey}"\n\n` +
    `Merchant instructions:\n${input.instructions}\n\n` +
    (input.referenceImageUrl
      ? `A reference screenshot/sketch is attached: replicate its visual hierarchy, section sequence, mood and color palette using the theme's available sections (or custom HTML/code sections where needed).\n\n`
      : '') +
    `Rules:\n` +
    `1. Use ONLY section types, block types and setting ids declared in ThemeSchema below.\n` +
    `2. Every setting entry's valueJson MUST be a valid JSON literal (e.g. "\"Shop Now\"", "true", "80", "\"#1e3a2f\"").\n` +
    `3. When linking collections, products, menus or images, prefer real handles and URLs from ShopCatalog below; preserve existing image URLs unless asked to change them.\n` +
    `4. If the merchant asks for a custom component not covered by standard sections (e.g. countdown flash-sale bar, trust badge strip, comparison table) and ThemeSchema has a section with a "code" (html) setting, add that section and write clean, responsive semantic HTML + inline/scoped CSS inside it.\n` +
    `5. Keep existing sections that the merchant did not ask to remove or replace, updating or reordering as requested.\n\n` +
    `ShopCatalog:\n${JSON.stringify(context)}\n\n` +
    `ThemeSchema:\n${JSON.stringify(summarizeDefinition(input.definition))}\n\n` +
    `Current Global Settings:\n${JSON.stringify(input.document.settings)}\n\n` +
    `Current Global (Header/Announcement/Footer) Sections:\n${JSON.stringify(currentStaticSections)}\n\n` +
    `Current "${input.pageKey}" Page Sections:\n${JSON.stringify(currentPageSections)}`

  let aiResult: z.infer<typeof pageEditResponseSchema>
  let usage: { model?: string; inputTokens?: number; outputTokens?: number } | undefined
  try {
    const res = await textAi.runStructured({
      name: 'theme_edit_page',
      system:
        'You are an expert DTC e-commerce storefront designer and theme architect. You modify structured theme documents accurately, cleanly and persuasively.',
      schema: pageEditResponseSchema,
      text: promptText,
      maxTokens: 12_000,
      images: input.referenceImageUrl ? [input.referenceImageUrl] : [],
    })
    aiResult = res.output
    usage = res.usage
  } catch (error) {
    const errorMessage = message(error).slice(0, 500)
    await conn.insert(aiGenerations).values({
      id,
      shopId,
      appId: null,
      capability: 'theme.edit_page',
      subjectType: 'theme',
      subjectId: input.themeId,
      input: { pageKey: input.pageKey, instructions: input.instructions },
      status: 'failed',
      errorMessage,
      userId: userId ?? null,
      durationMs: Date.now() - started,
    })
    throw new AiError('PROVIDER_FAILED', `Could not edit theme page: ${errorMessage}`)
  }

  const nextSettings = sanitizeSettingsMap(
    input.definition.settings,
    aiResult.globalSettingsPatch,
    input.document.settings,
  )
  const nextPageSections = sanitizeThemeSectionsFromAi(input.definition, currentPageSections, aiResult.pageSections)

  const nextPages: ThemeDocument['pages'] = {
    ...input.document.pages,
    [input.pageKey]: { sections: nextPageSections.length > 0 ? nextPageSections : currentPageSections },
  }

  if (aiResult.updateGlobalSections && aiResult.globalSections.length > 0 && THEME_STATIC_PAGE in input.definition.pages) {
    const sanitizedGlobal = sanitizeThemeSectionsFromAi(
      input.definition,
      currentStaticSections,
      aiResult.globalSections,
    )
    if (sanitizedGlobal.length > 0) {
      nextPages[THEME_STATIC_PAGE] = { sections: sanitizedGlobal }
    }
  }

  const nextDocument = resolveDocument(input.definition, {
    ...(input.document.preset && { preset: input.document.preset }),
    settings: nextSettings,
    pages: nextPages,
  })

  await conn.insert(aiGenerations).values({
    id,
    shopId,
    appId: null,
    capability: 'theme.edit_page',
    subjectType: 'theme',
    subjectId: input.themeId,
    input: { pageKey: input.pageKey, instructions: input.instructions },
    output: { summary: aiResult.summary, sectionsCount: nextPageSections.length },
    usage: usage ?? null,
    status: 'succeeded',
    userId: userId ?? null,
    durationMs: Date.now() - started,
  })

  return {
    generationId: id,
    document: nextDocument,
    summary: aiResult.summary,
  }
}

const codeEditResponseSchema = z.object({
  source: z.string().describe('Complete updated source code for the theme file (.liquid, .css, .js or .json)'),
  summary: z.string().describe('Concise one-sentence summary of the code changes made'),
})

export async function editCode(
  shopId: string,
  input: z.infer<typeof aiThemeEditCodeInput>,
  userId: string | null | undefined,
  conn: Conn,
) {
  const textAi = await builtin.active(shopId, conn)
  if (!textAi) {
    throw new AiError('CAPABILITY_UNAVAILABLE', 'Turn on AI in Settings → AI first.')
  }

  const id = randomUUID()
  const started = Date.now()

  const askCode = async (syntaxErrorHint?: string) => {
    const promptText =
      `Theme file path: ${input.path}\n` +
      (textAi.brandVoice ? `Shop brand voice: ${textAi.brandVoice}\n` : '') +
      `Merchant instructions:\n${input.instructions}\n\n` +
      (syntaxErrorHint
        ? `CRITICAL FIX REQUIRED: Your previous output failed syntax validation with "${syntaxErrorHint}". Fix that syntax error and return valid source.\n\n`
        : '') +
      `Guidelines:\n` +
      `- Return the COMPLETE updated file content (never truncate with "...").\n` +
      `- For .liquid files, use valid LiquidJS tags/filters (e.g. {%- if ... -%}, {{ section.settings.* }}, {{ product.url }}, {{ image | image_url: width: 1200 }}). Every {% if %}, {% for %}, {% capture %} MUST be properly closed.\n` +
      `- Keep responsive mobile-first styling clean and accessible.\n\n` +
      `Current file source:\n\`\`\`\n${input.currentSource}\n\`\`\``

    return textAi.runStructured({
      name: 'theme_edit_code',
      system: 'You are an expert Liquid, CSS and storefront theme engineer for ShopNex.',
      schema: codeEditResponseSchema,
      text: promptText,
      maxTokens: 12_000,
      images: input.referenceImageUrl ? [input.referenceImageUrl] : [],
    })
  }

  let output: z.infer<typeof codeEditResponseSchema>
  let usage: { model?: string; inputTokens?: number; outputTokens?: number } | undefined
  try {
    const first = await askCode()
    output = first.output
    usage = first.usage

    let problem = checkThemeFile(input.path, output.source)
    if (problem) {
      // Self-healing retry with exact Liquid/JSON parser line & message
      const retry = await askCode(
        `${problem.message}${problem.line ? ` (line ${String(problem.line)})` : ''}`,
      )
      output = retry.output
      usage = retry.usage
      problem = checkThemeFile(input.path, output.source)
      if (problem) {
        throw new Error(`Generated code has a syntax error: ${problem.message}`)
      }
    }
  } catch (error) {
    const errorMessage = message(error).slice(0, 500)
    await conn.insert(aiGenerations).values({
      id,
      shopId,
      appId: null,
      capability: 'theme.edit_code',
      subjectType: 'theme',
      subjectId: input.themeId,
      input: { path: input.path, instructions: input.instructions },
      status: 'failed',
      errorMessage,
      userId: userId ?? null,
      durationMs: Date.now() - started,
    })
    throw new AiError('PROVIDER_FAILED', `Could not edit theme code: ${errorMessage}`)
  }

  await conn.insert(aiGenerations).values({
    id,
    shopId,
    appId: null,
    capability: 'theme.edit_code',
    subjectType: 'theme',
    subjectId: input.themeId,
    input: { path: input.path, instructions: input.instructions },
    output: { summary: output.summary, bytes: output.source.length },
    usage: usage ?? null,
    status: 'succeeded',
    userId: userId ?? null,
    durationMs: Date.now() - started,
  })

  return {
    generationId: id,
    source: output.source,
    summary: output.summary,
  }
}
