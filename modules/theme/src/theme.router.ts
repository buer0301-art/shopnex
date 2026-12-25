import { ORPCError } from '@orpc/server'
import {
  MAX_THEME_FILES,
  MAX_THEME_FILE_BYTES,
  THEME_DEFINITION_PATH,
  THEME_PREVIEW_PARAM,
  ThemeDocument,
  ThemeFilePath,
  ThemeSource,
  defaultDocument,
  parseThemeManifest,
  themeSourcePath,
  withoutCodeSettings,
} from '@shopnex/storefront-sdk/theme'
import { db } from '@shopnex/db'
import { DraftConflictError } from '@shopnex/drafts'
import { bindConn } from '@shopnex/kit'
import { createProcedures } from '@shopnex/rpc'
import { shopTemplateService } from '@shopnex/tenancy'
import { merchantTemplateListOutput } from '@shopnex/tenancy/contract'
import { storefrontFetch } from '@shopnex/webhooks/network'
import sanitize from 'sanitize-html'
import { z } from 'zod'
import { checkThemeFile } from './code'
import { createPreviewToken } from './preview'
import * as themeLibrary from './themes'
import type { ShopTheme } from './theme.schema'
import {
  idOutput,
  previewTokenOutput,
  publishedAtOutput,
  revOutput,
  themeDetailOutput,
  themeDraftOutput,
  themeFilesOutput,
  themePublishCodeOutput,
  themeRestoreOutput,
  themeRevisionSummaryOutput,
  themeRowOutput,
  themeStoreOutput,
  themeSummaryOutput,
  updatedAtOutput,
} from './theme.contract'

// The routes run on the shared connection; the service takes it as its last argument, so a caller in a transaction can pass its own
const themeService = bindConn(themeLibrary, db)

// Staff have all scopes; API tokens and apps need read_themes / write_themes.
const { scoped } = createProcedures()
const read = scoped('read_themes')
const write = scoped('write_themes')

const id = z.object({ id: z.uuid() })
const themeId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const name = z.string().trim().min(1).max(100)
// A homepage with dozens of sections is a few KB; this only stops abuse
const MAX_DOCUMENT_BYTES = 256 * 1024

const document = ThemeDocument.refine((d) => Buffer.byteLength(JSON.stringify(d)) <= MAX_DOCUMENT_BYTES, {
  message: 'The theme document is too large',
})

const found = <T>(row: T | null) => {
  if (!row) throw new ORPCError('NOT_FOUND')
  return row
}

// The theme the shop's storefront includes with this id: its definition, from what it serves at
// THEME_DEFINITION_PATH (the admin's theme pages read the same)
async function storefrontTheme(storefrontUrl: string | null, themeId: string) {
  if (!storefrontUrl) {
    throw new ORPCError('PRECONDITION_FAILED', { message: 'Set your storefront URL under Settings first' })
  }
  const unreachable = () =>
    new ORPCError('PRECONDITION_FAILED', { message: 'Your storefront can’t be reached. Is it running?' })
  let json: unknown
  try {
    const res = await storefrontFetch(new URL(THEME_DEFINITION_PATH, storefrontUrl), {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw unreachable()
    json = await res.json()
  } catch {
    throw unreachable()
  }
  const parsed = parseThemeManifest(json)
  const definition = parsed.success ? parsed.themes.find((d) => d.id === themeId) : undefined
  if (!definition) {
    throw new ORPCError('CONFLICT', { message: `Your storefront doesn’t include the ${themeId} theme` })
  }
  return definition
}

// The theme's original Liquid files, from the storefront (it wants a preview token for a copy of the theme)
async function storefrontSource(storefrontUrl: string | null, shopId: string, copy: ShopTheme) {
  if (!storefrontUrl) {
    throw new ORPCError('PRECONDITION_FAILED', { message: 'Set your storefront URL under Settings first' })
  }
  const url = new URL(themeSourcePath(copy.themeId), storefrontUrl)
  url.searchParams.set(THEME_PREVIEW_PARAM, createPreviewToken(shopId, copy.id).token)
  let res: Response
  try {
    res = await storefrontFetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      maxBodyBytes: 4 * 1024 * 1024,
    })
  } catch {
    throw new ORPCError('PRECONDITION_FAILED', { message: 'Your storefront can’t be reached. Is it running?' })
  }
  if (res.status === 404) {
    throw new ORPCError('CONFLICT', {
      message: `Your storefront doesn’t include the ${copy.themeId} theme’s code, so it can’t be edited here`,
    })
  }
  const parsed = res.ok ? ThemeSource.safeParse(await res.json().catch(() => null)) : null
  if (!parsed?.success) {
    throw new ORPCError('PRECONDITION_FAILED', {
      message: `Your storefront answered ${String(res.status)} for its code`,
    })
  }
  return parsed.data.files
}

// A library entry without its documents and code (`list` entries also say whether the draft differs)
const summary = ({ shopId: _, draft: __, published: ___, files: ____, ...entry }: ShopTheme) => entry

const CODE_SECTION_TYPES = new Set(['custom_html', 'custom_liquid', 'custom-html', 'custom-liquid'])
const CODE_SETTING_IDS = new Set(['custom_css', 'custom_html', 'head_code', 'head_html', 'html', 'code'])

function sanitizeSettingMap(values: ThemeDocument['settings']): ThemeDocument['settings'] {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => !CODE_SETTING_IDS.has(key))
      .map(([key, value]) => {
        if (typeof value === 'string' && /<[a-z!/?]/i.test(value)) {
          return [
            key,
            sanitize(value, {
              allowedTags: [...sanitize.defaults.allowedTags, 'img'],
              allowedAttributes: { ...sanitize.defaults.allowedAttributes, img: ['src', 'alt', 'width', 'height'] },
              allowedSchemes: ['http', 'https', 'mailto'],
            }).trim(),
          ] as const
        }
        return [key, value] as const
      }),
  )
}

function sanitizeUntypedThemeDocument(doc: ThemeDocument): ThemeDocument {
  return {
    ...doc,
    settings: sanitizeSettingMap(doc.settings),
    pages: Object.fromEntries(
      Object.entries(doc.pages).map(([pageId, page]) => [
        pageId,
        {
          sections: page.sections
            .filter((section) => !CODE_SECTION_TYPES.has(section.type))
            .map((section) => ({
              ...section,
              settings: sanitizeSettingMap(section.settings),
              ...(section.blocks && {
                blocks: section.blocks.map((block) => ({
                  ...block,
                  settings: sanitizeSettingMap(block.settings),
                })),
              }),
            })),
        },
      ]),
    ),
  }
}

// Theme library (Online store → Themes) and its editor. Each theme is a copy the merchant customizes; one
// is live. Staff only for now; read_themes / write_themes scopes for apps can come later.
export const themes = {
  list: read
    .route({ method: 'GET', path: '/admin/themes' })
    .output(z.array(themeSummaryOutput))
    .handler(({ context }) => themeService.list(context.shop.id)),
  get: read
    .route({ method: 'GET', path: '/admin/themes/{id}' })
    .output(themeDetailOutput)
    .input(id)
    .handler(async ({ input, context }) => {
      const { files: _, ...theme } = found(await themeService.get(context.shop.id, input.id))
      return theme
    }),
  // Edit code: the theme's own Liquid files (from the storefront) and the copy's edits of them, drafts included
  // (`edited`; `changed` are the paths not yet published). A path in `edited` but not `original` is a snippet
  // the merchant added. `rev` is the draft's, to say which one is being published.
  files: read
    .route({ method: 'GET', path: '/admin/themes/{id}/files' })
    .output(themeFilesOutput)
    .input(id)
    .handler(async ({ input, context }) => {
      const copy = found(await themeService.get(context.shop.id, input.id))
      const original = await storefrontSource(context.shop.storefrontUrl, context.shop.id, copy)
      const { files, changed, rev } = await themeService.codeDraft(context.shop.id, copy)
      return { original, edited: files, changed, rev }
    }),
  // Autosaves one file to the draft (a null source puts the theme's own back). Liquid that doesn't parse is
  // refused with where it went wrong.
  saveFile: write
    .route({ method: 'PUT', path: '/admin/themes/{id}/files' })
    .output(revOutput)
    .input(
      id.extend({
        path: ThemeFilePath,
        source: z
          .string()
          .refine((s) => Buffer.byteLength(s) <= MAX_THEME_FILE_BYTES, { message: 'The file is too large' })
          .nullable(),
      }),
    )
    .handler(async ({ input, context }) => {
      const copy = found(await themeService.get(context.shop.id, input.id))
      if (input.source !== null) {
        const { files } = await themeService.codeDraft(context.shop.id, copy)
        if (!(input.path in files) && Object.keys(files).length >= MAX_THEME_FILES) {
          throw new ORPCError('BAD_REQUEST', {
            message: `A theme can have at most ${String(MAX_THEME_FILES)} edited files`,
          })
        }
        const problem = checkThemeFile(input.path, input.source)
        if (problem) {
          throw new ORPCError('BAD_REQUEST', {
            message: input.path.endsWith('.json') ? `JSON error: ${problem.message}` : `Liquid error: ${problem.message}`,
            data: problem,
          })
        }
      }
      return found(await themeService.saveFile(context.shop.id, input.id, input.path, input.source))
    }),
  // Back to the theme's own file, or deletes an added snippet, in the draft
  deleteFile: write
    .route({ method: 'DELETE', path: '/admin/themes/{id}/files' })
    .output(revOutput)
    .input(id.extend({ path: ThemeFilePath }))
    .handler(async ({ input, context }) =>
      found(await themeService.saveFile(context.shop.id, input.id, input.path, null)),
    ),
  // The code draft goes live when this copy is (buyers get it right away on the live theme). The design
  // draft isn't touched, and this never changes which theme is live. `rev`: the draft the editor saw.
  publishCode: write
    .route({ method: 'POST', path: '/admin/themes/{id}/files/publish' })
    .output(themePublishCodeOutput)
    .input(id.extend({ rev: z.number().int().nonnegative().optional() }))
    .handler(async ({ input, context }) => {
      try {
        return found(await themeService.publishCode(context.shop.id, input.id, input.rev))
      } catch (error) {
        if (error instanceof DraftConflictError) throw new ORPCError('CONFLICT', { message: error.message })
        throw error
      }
    }),
  // Throws the unpublished code edits away
  discardCode: write
    .route({ method: 'POST', path: '/admin/themes/{id}/files/discard' })
    .output(revOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await themeService.discardCode(context.shop.id, input.id))),
  // Adds a copy of the storefront's theme when the library has none (the first one goes live). Null: one exists.
  ensure: write
    .route({ method: 'POST', path: '/admin/themes/ensure' })
    .output(themeRowOutput)
    .input(z.object({ themeId, name, document }))
    .handler(async ({ input, context }) => {
      if (!(await shopTemplateService.isBuiltinThemeEnabled(input.themeId))) {
        return null
      }
      const row = await themeService.ensure(context.shop.id, {
        themeId: input.themeId,
        name: input.name,
        draft: input.document,
      })
      return row && summary(row)
    }),
  // Adds another copy of a theme, starting from the document it is given (the theme's defaults): a fresh start next to the
  // copies the shop already has. It goes live only when the shop has no theme at all.
  add: write
    .route({ method: 'POST', path: '/admin/themes' })
    .output(themeRowOutput.unwrap())
    .input(z.object({ themeId, name, document }))
    .handler(async ({ input, context }) => {
      if (!(await shopTemplateService.isBuiltinThemeEnabled(input.themeId))) {
        throw new ORPCError('FORBIDDEN', { message: 'This theme template is currently disabled by the platform' })
      }
      return summary(
        await themeService.create(context.shop.id, { themeId: input.themeId, name: input.name, draft: input.document }),
      )
    }),
  // Platform-managed active shop templates (built-in themes and custom full-shop presets)
  templates: read
    .route({ method: 'GET', path: '/admin/themes/templates' })
    .output(merchantTemplateListOutput)
    .handler(() => shopTemplateService.listActiveMerchantTemplates()),
  // Adds a copy of an active platform shop template into the shop's theme library
  addFromTemplate: write
    .route({ method: 'POST', path: '/admin/themes/templates/{id}' })
    .output(themeRowOutput.unwrap())
    .input(z.object({ id: z.string().min(1).max(120), name: name.optional(), document: document.optional() }))
    .handler(async ({ input, context }) => {
      const tpl = found(await shopTemplateService.getActiveTemplateById(input.id))
      let draft: ThemeDocument
      if (tpl.payload.theme?.document) {
        draft = ThemeDocument.parse(tpl.payload.theme.document)
      } else if (input.document) {
        draft = input.document
      } else if (context.shop.storefrontUrl) {
        const definition = await storefrontTheme(context.shop.storefrontUrl, tpl.baseThemeId)
        draft = defaultDocument(definition)
      } else {
        const discovered = await shopTemplateService.discoverBuiltinThemes()
        const def = discovered.find((d) => d.id === tpl.baseThemeId)?.definition
        draft = def ? defaultDocument(def) : { settings: {}, pages: {} }
      }
      const files = tpl.payload.theme?.files ?? {}
      const filesVersion = Object.keys(files).length > 0 ? 1 : 0
      const row = await themeService.create(context.shop.id, {
        themeId: tpl.baseThemeId,
        name: input.name ?? tpl.name,
        draft,
        files,
        filesVersion,
      })
      return summary(row)
    }),
  // The Theme Store: styles from the connected marketplace, for themes storefronts include
  store: read
    .route({ method: 'GET', path: '/admin/themes/store' })
    .output(themeStoreOutput)
    .handler(() => themeService.listStore()),
  // A copy of a Theme Store style, ready to customize. Its `code` settings (custom CSS/HTML) are dropped:
  // a marketplace style never ships code.
  addFromStore: write
    .route({ method: 'POST', path: '/admin/themes/store/{id}' })
    .output(themeRowOutput.unwrap())
    .input(id)
    .handler(async ({ input, context }) => {
      const style = found(await themeService.getStoreTheme(input.id))
      const definition = await storefrontTheme(context.shop.storefrontUrl, style.baseThemeId)
      const draft = withoutCodeSettings(definition, ThemeDocument.parse(style.document))
      const row = await themeService.create(context.shop.id, {
        themeId: style.baseThemeId,
        name: style.name,
        draft,
        marketplaceThemeId: style.id,
      })
      return summary(row)
    }),
  rename: write
    .route({ method: 'PATCH', path: '/admin/themes/{id}' })
    .output(themeRowOutput.unwrap())
    .input(id.extend({ name }))
    .handler(async ({ input, context }) =>
      summary(found(await themeService.rename(context.shop.id, input.id, input.name))),
    ),
  duplicate: write
    .route({ method: 'POST', path: '/admin/themes/{id}/duplicate' })
    .output(themeRowOutput.unwrap())
    .input(id.extend({ name: name.optional() }))
    .handler(async ({ input, context }) =>
      summary(found(await themeService.duplicate(context.shop.id, input.id, input.name))),
    ),
  delete: write
    .route({ method: 'DELETE', path: '/admin/themes/{id}' })
    .output(idOutput)
    .input(id)
    .handler(async ({ input, context }) => {
      const row = found(await themeService.get(context.shop.id, input.id))
      if (row.role === 'live') {
        throw new ORPCError('CONFLICT', { message: 'The live theme can’t be deleted. Publish another theme first.' })
      }
      return found(await themeService.remove(context.shop.id, input.id))
    }),
  saveDraft: write
    .route({ method: 'PUT', path: '/admin/themes/{id}/draft' })
    .output(updatedAtOutput)
    .input(id.extend({ document }))
    .handler(async ({ input, context }) => {
      const row = found(await themeService.saveDraft(context.shop.id, input.id, input.document))
      return { updatedAt: row.updatedAt }
    }),
  // The draft goes live and this copy replaces the shop's live theme
  publish: write
    .route({ method: 'POST', path: '/admin/themes/{id}/publish' })
    .output(publishedAtOutput)
    .input(id.extend({ note: z.string().trim().max(200).optional() }))
    .handler(async ({ input, context }) => {
      const row = found(
        await themeLibrary.publish(context.shop.id, input.id, db, {
          publishedBy: context.userId,
          note: input.note ?? null,
        }),
      )
      if (!row.publishedAt) throw new Error('A published theme has no publish date')
      return { publishedAt: row.publishedAt }
    }),
  revisions: read
    .route({ method: 'GET', path: '/admin/themes/{id}/revisions' })
    .output(z.array(themeRevisionSummaryOutput))
    .input(id)
    .handler(async ({ input, context }) => {
      found(await themeService.get(context.shop.id, input.id))
      return themeService.listRevisions(context.shop.id, input.id)
    }),
  restoreRevision: write
    .route({ method: 'POST', path: '/admin/themes/{id}/revisions/{revisionId}/restore' })
    .output(themeRestoreOutput)
    .input(id.extend({ revisionId: z.uuid(), publish: z.boolean().optional() }))
    .handler(async ({ input, context }) => {
      const row = found(
        await themeLibrary.restoreRevision(
          context.shop.id,
          input.id,
          input.revisionId,
          { publish: input.publish, publishedBy: context.userId },
          db,
        ),
      )
      return { draft: row.draft, publishedAt: row.publishedAt, updatedAt: row.updatedAt }
    }),
  // Imports a ThemeDocument JSON into the copy's draft; strips `code` settings strictly (fail-closed if storefront is configured)
  importSettings: write
    .route({ method: 'POST', path: '/admin/themes/{id}/import' })
    .output(themeDraftOutput)
    .input(id.extend({ document }))
    .handler(async ({ input, context }) => {
      const copy = found(await themeService.get(context.shop.id, input.id))
      let safeDoc: ThemeDocument
      if (context.shop.storefrontUrl) {
        const definition = await storefrontTheme(context.shop.storefrontUrl, copy.themeId)
        safeDoc = withoutCodeSettings(definition, input.document)
      } else {
        safeDoc = sanitizeUntypedThemeDocument(input.document)
      }
      const row = found(await themeService.saveDraft(context.shop.id, input.id, safeDoc))
      return { draft: row.draft, updatedAt: row.updatedAt }
    }),
  discardDraft: write
    .route({ method: 'POST', path: '/admin/themes/{id}/discard' })
    .output(themeDraftOutput)
    .input(id)
    .handler(async ({ input, context }) => {
      const row = await themeService.discardDraft(context.shop.id, input.id)
      if (!row) throw new ORPCError('NOT_FOUND', { message: 'This theme was never published' })
      return { draft: row.draft, updatedAt: row.updatedAt }
    }),
  // For the editor's preview iframe (default 1 hour) or a shareable draft preview link (up to 14 days)
  previewToken: read
    .route({ method: 'POST', path: '/admin/themes/{id}/preview-token' })
    .output(previewTokenOutput)
    .input(id.extend({ ttlHours: z.number().int().min(1).max(336).optional() }))
    .handler(async ({ input, context }) => {
      found(await themeService.get(context.shop.id, input.id))
      const ttlSeconds = input.ttlHours ? input.ttlHours * 3600 : undefined
      return createPreviewToken(context.shop.id, input.id, Date.now(), ttlSeconds)
    }),
}
