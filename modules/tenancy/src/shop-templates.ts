import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, asc, count, desc, eq, ilike, or, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { sanitizeHtml } from '@shopnex/catalog'
import { channelService } from '@shopnex/channels'
import { activeTenantCondition, shops, tenants } from '@shopnex/core/schema'
import { all, db, type Conn } from '@shopnex/db'
import {
  THEME_DEFINITION_PATH,
  ThemeDefinition,
  ThemeDocument,
  defaultDocument,
  parseThemeManifest,
  withoutCodeSettings,
} from '@shopnex/storefront-sdk/theme'
import * as cloudflareCache from './cloudflare-cache'
import { log } from './log'
import { likePattern } from './platform'
import { invalidateStorefrontResolutionCache } from './resolution-cache'
import type {
  merchantTemplateItemOutput,
  platformTemplateApplyInput,
  platformTemplateBundleSchema,
  platformTemplateCreateInput,
  platformTemplateDetailOutput,
  platformTemplateImportInput,
  platformTemplateListInput,
  platformTemplateListItemOutput,
  platformTemplateSyncShopInput,
  platformTemplateUpdateInput,
  shopTemplateApplyOptionsSchema,
  shopTemplateExtractOptionsSchema,
} from './shop-templates.contract'
import { shopTemplatePayloadSchema } from './shop-templates.contract'
import { withStorefrontUrl } from './shops'
import { TenantError } from './tenancy.errors'
import {
  adminAuditLogs,
  shopTemplates,
  type ShopTemplate,
  type ShopTemplateCategory,
  type ShopTemplateMenuItemSnapshot,
  type ShopTemplatePayload,
  type ShopTemplateStatus,
} from './tenancy.schema'
import { requirePlatformAdmin } from './tenant-management'

export interface DiscoveredBuiltinTheme {
  id: string
  name: string
  screenshotPath: string | null
  definition: ThemeDefinition | null
}

const DEFAULT_CATEGORY_BY_THEME: Record<string, ShopTemplateCategory> = {
  'ks-bootshop': 'general',
  storeplate: 'general',
  maison: 'fashion',
  shopco: 'fashion',
  hydrogen: 'general',
  nagai: 'beauty',
  catozo: 'home',
  deyla: 'jewelry',
  giaros: 'home',
  hawki: 'electronics',
  campee: 'outdoor',
  layla: 'beauty',
  sabujcha: 'food',
}

const BUILTIN_ID_PREFIX = 'builtin:'
const BUILTIN_SYNC_TTL_MS = 30_000

let lastBuiltinSyncAt = 0
let cachedDiskThemes: DiscoveredBuiltinTheme[] | null = null

export function resetBuiltinTemplateSyncCache() {
  lastBuiltinSyncAt = 0
  cachedDiskThemes = null
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

function resolveThemesDirectory(): string | null {
  const candidates = [
    process.env.SHOPNEX_THEMES_DIR,
    fileURLToPath(new URL('../../../templates/storefront/themes', import.meta.url)),
    join(process.cwd(), 'templates/storefront/themes'),
    join(process.cwd(), '../../templates/storefront/themes'),
  ].filter((dir): dir is string => Boolean(dir))
  return candidates.find((dir) => existsSync(join(dir, 'index.json'))) ?? null
}

function readBuiltinThemesFromDisk(): DiscoveredBuiltinTheme[] {
  if (cachedDiskThemes) return cachedDiskThemes
  const themesDir = resolveThemesDirectory()
  if (!themesDir) return []
  try {
    const indexJson = JSON.parse(readFileSync(join(themesDir, 'index.json'), 'utf8')) as { themes?: unknown }
    if (!Array.isArray(indexJson.themes)) return []
    const items: DiscoveredBuiltinTheme[] = []
    for (const rawId of indexJson.themes) {
      if (typeof rawId !== 'string' || !rawId.trim()) continue
      const id = rawId.trim()
      const themeFile = join(themesDir, id, 'theme.json')
      if (!existsSync(themeFile)) continue
      try {
        const parsed = ThemeDefinition.safeParse(JSON.parse(readFileSync(themeFile, 'utf8')))
        if (!parsed.success) continue
        const definition = parsed.data
        const screenshotPath =
          definition.screenshot ??
          (existsSync(join(themesDir, id, 'assets/screenshot.jpg')) ? `/shopnex/assets/${id}/screenshot.jpg` : null)
        items.push({
          id,
          name: definition.name,
          screenshotPath,
          definition,
        })
      } catch {
        // Skip malformed individual theme.json files
      }
    }
    cachedDiskThemes = items
    return items
  } catch {
    return []
  }
}

function configuredStorefrontBaseUrl(): string | null {
  const raw = process.env.STOREFRONT_URL?.trim().replace(/\/$/, '')
  return raw || null
}

async function resolvePlatformStorefrontOrigin(conn: Conn): Promise<string | null> {
  const configured = configuredStorefrontBaseUrl()
  if (configured) return configured
  const [firstActiveShop] = await conn
    .select({ shop: shops })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(activeTenantCondition())
    .orderBy(asc(shops.createdAt))
    .limit(1)
  if (!firstActiveShop) return null
  const resolved = await withStorefrontUrl(firstActiveShop.shop, conn)
  return resolved.storefrontUrl ?? null
}

function resolveAssetUrl(pathOrUrl: string | null | undefined, storefrontBase: string | null): string | null {
  const clean = pathOrUrl?.trim()
  if (!clean) return null
  if (/^https?:\/\//i.test(clean)) return clean
  if (clean.startsWith('/') && storefrontBase) {
    try {
      return new URL(clean, storefrontBase).toString()
    } catch {
      return clean
    }
  }
  return clean
}

export async function discoverBuiltinThemes(forceNetwork = false): Promise<DiscoveredBuiltinTheme[]> {
  const diskThemes = readBuiltinThemesFromDisk()
  const storefrontBase = configuredStorefrontBaseUrl()
  if (!forceNetwork && diskThemes.length > 0) {
    return diskThemes
  }
  if (storefrontBase) {
    try {
      const res = await fetch(new URL(THEME_DEFINITION_PATH, storefrontBase), {
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      })
      if (res.ok) {
        const parsed = parseThemeManifest(await res.json())
        if (parsed.success && parsed.themes.length > 0) {
          return parsed.themes.map((def) => ({
            id: def.id,
            name: def.name,
            screenshotPath: def.screenshot ?? `/shopnex/assets/${def.id}/screenshot.jpg`,
            definition: def,
          }))
        }
      }
    } catch {
      // Fall back to disk discovery when storefront is offline
    }
  }
  return diskThemes
}

function slugifyTemplate(input: string): string {
  const base = input
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 52)
    .replace(/-+$/g, '')
  if (!base) return `template-${randomUUID().slice(0, 8)}`
  return /^[a-z0-9]/.test(base) ? base : `t-${base}`
}

async function allocateUniqueSlug(desired: string, conn: Conn, excludeId?: string): Promise<string> {
  const base = slugifyTemplate(desired)
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? base : `${base.slice(0, 56)}-${n}`
    const [taken] = await conn
      .select({ id: shopTemplates.id })
      .from(shopTemplates)
      .where(eq(shopTemplates.slug, candidate))
    if (!taken || taken.id === excludeId) return candidate
  }
  return `${base.slice(0, 48)}-${randomUUID().slice(0, 8)}`
}

export function computeTemplateStats(payload: ShopTemplatePayload | null | undefined) {
  const p = payload ?? {}
  const customFilesCount = p.theme?.files ? Object.keys(p.theme.files).length : 0
  const hasCustomTheme = Boolean(
    (p.theme?.document &&
      (Object.keys(p.theme.document.settings).length > 0 || Object.keys(p.theme.document.pages).length > 0)) ||
      customFilesCount > 0,
  )
  return {
    hasCustomTheme,
    customFilesCount,
    productsCount: p.products?.length ?? 0,
    collectionsCount: p.collections?.length ?? 0,
    customFieldsCount: p.customFields?.length ?? 0,
    pagesCount: p.pages?.length ?? 0,
    menusCount: p.menus?.length ?? 0,
  }
}

export async function ensureBuiltinTemplates(conn: Conn = db, options?: { force?: boolean }): Promise<DiscoveredBuiltinTheme[]> {
  const now = Date.now()
  const discovered = await discoverBuiltinThemes(Boolean(options?.force))
  if (!options?.force && conn === db && now - lastBuiltinSyncAt < BUILTIN_SYNC_TTL_MS) {
    return discovered
  }

  const existing = await conn
    .select({
      id: shopTemplates.id,
      slug: shopTemplates.slug,
      status: shopTemplates.status,
      isDefault: shopTemplates.isDefault,
      sortOrder: shopTemplates.sortOrder,
    })
    .from(shopTemplates)

  const existingIds = new Set(existing.map((r) => r.id))
  const existingSlugs = new Set(existing.map((r) => r.slug))

  for (let i = 0; i < discovered.length; i++) {
    const theme = discovered[i]!
    const builtinId = `${BUILTIN_ID_PREFIX}${theme.id}`
    if (existingIds.has(builtinId)) continue
    const slug = existingSlugs.has(theme.id) ? `builtin-${theme.id}` : theme.id
    existingSlugs.add(slug)
    await conn
      .insert(shopTemplates)
      .values({
        id: builtinId,
        slug,
        source: 'builtin',
        baseThemeId: theme.id,
        name: theme.name,
        category: DEFAULT_CATEGORY_BY_THEME[theme.id] ?? 'general',
        description: '',
        screenshotUrl: null,
        previewUrl: null,
        status: 'active',
        isDefault: false,
        sortOrder: (i + 1) * 10,
        payload: {},
      })
      .onConflictDoNothing()
  }

  const [currentDefault] = await conn
    .select({ id: shopTemplates.id })
    .from(shopTemplates)
    .where(and(eq(shopTemplates.isDefault, true), eq(shopTemplates.status, 'active')))
    .limit(1)

  if (!currentDefault) {
    await conn.update(shopTemplates).set({ isDefault: false }).where(eq(shopTemplates.isDefault, true))
    const [firstActive] = await conn
      .select({ id: shopTemplates.id })
      .from(shopTemplates)
      .where(eq(shopTemplates.status, 'active'))
      .orderBy(asc(shopTemplates.sortOrder), asc(shopTemplates.createdAt), asc(shopTemplates.id))
      .limit(1)
    if (firstActive) {
      await conn
        .update(shopTemplates)
        .set({ isDefault: true })
        .where(and(eq(shopTemplates.id, firstActive.id), eq(shopTemplates.status, 'active')))
    }
  }

  if (conn === db) {
    lastBuiltinSyncAt = now
  }
  return discovered
}

async function recordTemplateAudit(
  conn: Conn,
  actorUserId: string,
  action: string,
  resourceId: string,
  metadataJson: Record<string, unknown> = {},
  shopId?: string,
) {
  await conn.insert(adminAuditLogs).values({
    id: randomUUID(),
    actorUserId,
    action,
    resourceType: 'shop_template',
    resourceId,
    ...(shopId ? { shopId } : {}),
    metadataJson,
  })
}

interface RawTemplateViewRow {
  template: ShopTemplate
  sourceShopName: string | null
  shopsCount: number
  liveThemeShopsCount: number
}

function toListItemView(
  row: RawTemplateViewRow,
  builtinById: Map<string, DiscoveredBuiltinTheme>,
  sourceStorefrontUrl: string | null,
  platformStorefrontOrigin: string | null,
): z.infer<typeof platformTemplateListItemOutput> {
  const { template } = row
  const builtin = builtinById.get(template.baseThemeId)
  const customScreenshotUrl = template.screenshotUrl?.trim() || null
  const fallbackScreenshot = builtin?.screenshotPath ?? null
  const screenshotUrl = resolveAssetUrl(
    customScreenshotUrl ?? fallbackScreenshot,
    sourceStorefrontUrl ?? platformStorefrontOrigin,
  )

  const customPreviewUrl = template.previewUrl?.trim() || null
  const previewUrl = customPreviewUrl ?? sourceStorefrontUrl ?? platformStorefrontOrigin ?? null

  return {
    id: template.id,
    slug: template.slug,
    source: template.source,
    baseThemeId: template.baseThemeId,
    name: template.name,
    category: template.category,
    description: template.description,
    screenshotUrl,
    customScreenshotUrl,
    previewUrl,
    customPreviewUrl,
    sourceShopId: template.sourceShopId,
    sourceShopName: row.sourceShopName,
    status: template.status,
    isDefault: template.isDefault,
    sortOrder: template.sortOrder,
    shopsCount: row.shopsCount,
    liveThemeShopsCount: row.liveThemeShopsCount,
    stats: computeTemplateStats(template.payload),
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  }
}

async function loadSourceShopUrls(shopIds: string[], conn: Conn): Promise<Map<string, string | null>> {
  const unique = [...new Set(shopIds.filter(Boolean))]
  const map = new Map<string, string | null>()
  if (unique.length === 0) return map
  for (const id of unique) {
    const [shop] = await conn.select().from(shops).where(eq(shops.id, id))
    if (shop) {
      const resolved = await withStorefrontUrl(shop, conn)
      map.set(id, resolved.storefrontUrl ?? null)
    }
  }
  return map
}

export async function listPlatformTemplates(input: z.infer<typeof platformTemplateListInput>, conn: Conn = db) {
  const discovered = await ensureBuiltinTemplates(conn)
  const builtinById = new Map(discovered.map((t) => [t.id, t]))
  const platformStorefrontOrigin = await resolvePlatformStorefrontOrigin(conn)

  const term = input.search?.trim() ? likePattern(input.search.trim()) : undefined
  const where = and(
    term
      ? or(
          ilike(shopTemplates.name, term),
          ilike(shopTemplates.slug, term),
          ilike(shopTemplates.baseThemeId, term),
          ilike(shopTemplates.description, term),
        )
      : undefined,
    input.status ? eq(shopTemplates.status, input.status) : undefined,
    input.source ? eq(shopTemplates.source, input.source) : undefined,
    input.category ? eq(shopTemplates.category, input.category) : undefined,
  )

  const [rows, [totalRow]] = await all(conn, [
    () =>
      conn
        .select({
          template: shopTemplates,
          sourceShopName: sql<string | null>`(select s.name from shops s where s.id = "shop_templates"."source_shop_id")`,
          shopsCount: sql<number>`(select count(*)::int from shops s where s.template_id = "shop_templates"."id")`,
          liveThemeShopsCount: sql<number>`(select count(distinct st.shop_id)::int from shop_themes st where st.theme_id = "shop_templates"."base_theme_id" and st.role = 'live')`,
        })
        .from(shopTemplates)
        .where(where)
        .orderBy(
          desc(shopTemplates.isDefault),
          asc(shopTemplates.sortOrder),
          asc(shopTemplates.createdAt),
          asc(shopTemplates.id),
        )
        .limit(input.limit)
        .offset(input.offset),
    () => conn.select({ value: count() }).from(shopTemplates).where(where),
  ])

  const sourceShopUrls = await loadSourceShopUrls(
    rows.map((r) => r.template.sourceShopId).filter((id): id is string => Boolean(id)),
    conn,
  )

  return {
    items: rows.map((row) =>
      toListItemView(
        row,
        builtinById,
        row.template.sourceShopId ? (sourceShopUrls.get(row.template.sourceShopId) ?? null) : null,
        platformStorefrontOrigin,
      ),
    ),
    total: totalRow?.value ?? 0,
    builtinThemes: discovered.map((t) => ({
      id: t.id,
      name: t.name,
      screenshotUrl: resolveAssetUrl(t.screenshotPath, platformStorefrontOrigin),
    })),
  }
}

export async function getPlatformTemplate(id: string, conn: Conn = db): Promise<z.infer<typeof platformTemplateDetailOutput>> {
  const discovered = await ensureBuiltinTemplates(conn)
  const builtinById = new Map(discovered.map((t) => [t.id, t]))
  const platformStorefrontOrigin = await resolvePlatformStorefrontOrigin(conn)

  const [row] = await conn
    .select({
      template: shopTemplates,
      sourceShopName: sql<string | null>`(select s.name from shops s where s.id = "shop_templates"."source_shop_id")`,
      shopsCount: sql<number>`(select count(*)::int from shops s where s.template_id = "shop_templates"."id")`,
      liveThemeShopsCount: sql<number>`(select count(distinct st.shop_id)::int from shop_themes st where st.theme_id = "shop_templates"."base_theme_id" and st.role = 'live')`,
    })
    .from(shopTemplates)
    .where(eq(shopTemplates.id, id))

  if (!row) throw new TenantError('NOT_FOUND', 'Shop template not found')

  const sourceUrls = row.template.sourceShopId ? await loadSourceShopUrls([row.template.sourceShopId], conn) : new Map<string, string | null>()
  const baseView = toListItemView(
    row,
    builtinById,
    row.template.sourceShopId ? (sourceUrls.get(row.template.sourceShopId) ?? null) : null,
    platformStorefrontOrigin,
  )
  const parsedPayload = shopTemplatePayloadSchema.safeParse(row.template.payload ?? {})
  return {
    ...baseView,
    payload: parsedPayload.success ? parsedPayload.data : {},
  }
}

export async function listActiveMerchantTemplates(conn: Conn = db): Promise<Array<z.infer<typeof merchantTemplateItemOutput>>> {
  const discovered = await ensureBuiltinTemplates(conn)
  const builtinById = new Map(discovered.map((t) => [t.id, t]))
  const platformStorefrontOrigin = await resolvePlatformStorefrontOrigin(conn)

  const rows = await conn
    .select()
    .from(shopTemplates)
    .where(eq(shopTemplates.status, 'active'))
    .orderBy(desc(shopTemplates.isDefault), asc(shopTemplates.sortOrder), asc(shopTemplates.createdAt), asc(shopTemplates.id))

  const sourceShopUrls = await loadSourceShopUrls(
    rows.map((r) => r.sourceShopId).filter((id): id is string => Boolean(id)),
    conn,
  )

  return rows.map((template) => {
    const builtin = builtinById.get(template.baseThemeId)
    const sourceUrl = template.sourceShopId ? (sourceShopUrls.get(template.sourceShopId) ?? null) : null
    const customScreenshot = template.screenshotUrl?.trim() || null
    const screenshotUrl = resolveAssetUrl(
      customScreenshot ?? builtin?.screenshotPath ?? null,
      sourceUrl ?? platformStorefrontOrigin,
    )
    const previewUrl = (template.previewUrl?.trim() || null) ?? sourceUrl ?? platformStorefrontOrigin ?? null
    return {
      id: template.id,
      slug: template.slug,
      source: template.source,
      baseThemeId: template.baseThemeId,
      name: template.name,
      category: template.category,
      description: template.description,
      screenshotUrl,
      previewUrl,
      isDefault: template.isDefault,
      sortOrder: template.sortOrder,
      stats: computeTemplateStats(template.payload),
    }
  })
}

export async function getDefaultActiveTemplate(conn: Conn = db): Promise<ShopTemplate | null> {
  await ensureBuiltinTemplates(conn)
  const [defaultRow] = await conn
    .select()
    .from(shopTemplates)
    .where(and(eq(shopTemplates.isDefault, true), eq(shopTemplates.status, 'active')))
    .limit(1)
  if (defaultRow) return defaultRow
  const [fallback] = await conn
    .select()
    .from(shopTemplates)
    .where(eq(shopTemplates.status, 'active'))
    .orderBy(asc(shopTemplates.sortOrder), asc(shopTemplates.createdAt), asc(shopTemplates.id))
    .limit(1)
  return fallback ?? null
}

export async function getActiveTemplateById(id: string, conn: Conn = db): Promise<ShopTemplate | null> {
  await ensureBuiltinTemplates(conn)
  const [row] = await conn
    .select()
    .from(shopTemplates)
    .where(and(eq(shopTemplates.id, id), eq(shopTemplates.status, 'active')))
    .limit(1)
  return row ?? null
}

export async function isBuiltinThemeEnabled(themeId: string, conn: Conn = db): Promise<boolean> {
  await ensureBuiltinTemplates(conn)
  const [builtin] = await conn
    .select({ status: shopTemplates.status })
    .from(shopTemplates)
    .where(eq(shopTemplates.id, `${BUILTIN_ID_PREFIX}${themeId}`))
    .limit(1)
  if (!builtin) return true
  return builtin.status === 'active'
}

interface RawShopThemeRow {
  theme_id: string
  draft: ThemeDocument
  published: ThemeDocument | null
  files: Record<string, string>
  role: string
}

interface RawCustomFieldRow {
  resource: 'product' | 'order' | 'customer'
  key: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'choice' | 'file'
  options: string[] | null
  storefront: boolean
  position: number
}

interface RawCollectionRow {
  id: string
  slug: string
  title: string
  description: string | null
  description_html: string | null
  image_url: string | null
  seo_title: string | null
  seo_description: string | null
}

interface RawProductRow {
  id: string
  slug: string
  title: string
  status: string
  description: string | null
  description_html: string | null
  vendor: string
  product_type: string
  is_gift_card: boolean
  tags: string[] | null
  seo_title: string | null
  seo_description: string | null
  custom_fields: Record<string, string | number | boolean> | null
  price_cents: number
}

interface RawOptionRow {
  id: string
  product_id: string
  name: string
  position: number
}

interface RawOptionValueRow {
  id: string
  option_id: string
  value: string
  position: number
}

interface RawImageRow {
  product_id: string
  url: string
  alt: string | null
  position: number
}

interface RawVariantRow {
  id: string
  product_id: string
  options_key: string
  title: string
  sku: string | null
  price_cents: number
  compare_at_price_cents: number | null
  inventory_quantity: number | null
  image_url: string | null
  position: number
}

interface RawVariantSelectionRow {
  variant_id: string
  option_name: string
  option_value: string
}

interface RawProductCollectionRow {
  product_id: string
  collection_slug: string
}

interface RawPageRow {
  id: string
  handle: string
  title: string
  body_html: string
  seo_title: string | null
  seo_description: string | null
  published_at: Date | string | null
}

interface StoredMenuNode {
  id: string
  title: string
  type: 'frontpage' | 'catalog' | 'collection' | 'product' | 'page' | 'search' | 'http'
  resourceId?: string | null
  url?: string | null
  items?: StoredMenuNode[]
}

interface RawMenuRow {
  handle: string
  title: string
  items: StoredMenuNode[] | null
}

export async function extractShopPayload(
  shopId: string,
  options: z.infer<typeof shopTemplateExtractOptionsSchema>,
  conn: Conn = db,
): Promise<{ baseThemeId: string | null; payload: ShopTemplatePayload }> {
  const [shopRow] = await conn.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId))
  if (!shopRow) throw new TenantError('NOT_FOUND', 'Source shop not found')

  const payload: ShopTemplatePayload = {}
  let detectedThemeId: string | null = null

  const themeRows = rowsOf<RawShopThemeRow>(
    await conn.execute(sql`
      select theme_id, draft, published, files, role
      from shop_themes
      where shop_id = ${shopId}
      order by (role = 'live') desc, updated_at desc
      limit 1
    `),
  )
  const topTheme = themeRows[0]
  if (topTheme) {
    detectedThemeId = topTheme.theme_id
    if (options.theme) {
      const rawDoc = topTheme.published ?? topTheme.draft
      const parsedDoc = ThemeDocument.safeParse(rawDoc)
      const cleanFiles: Record<string, string> = {}
      for (const [filePath, source] of Object.entries(topTheme.files ?? {})) {
        if (typeof source === 'string') cleanFiles[filePath] = source
      }
      payload.theme = {
        ...(parsedDoc.success ? { document: parsedDoc.data } : {}),
        ...(Object.keys(cleanFiles).length > 0 ? { files: cleanFiles } : {}),
      }
    }
  }

  if (options.customFields) {
    const fieldRows = rowsOf<RawCustomFieldRow>(
      await conn.execute(sql`
        select resource, key, label, type, options, storefront, position
        from custom_field_definitions
        where shop_id = ${shopId}
        order by resource asc, position asc, key asc
      `),
    )
    payload.customFields = fieldRows.map((f) => ({
      resource: f.resource,
      key: f.key,
      label: f.label,
      type: f.type,
      options: Array.isArray(f.options) ? f.options : [],
      storefront: Boolean(f.storefront),
      position: Number(f.position ?? 0),
    }))
  }

  const collectionSlugById = new Map<string, string>()
  const productSlugById = new Map<string, string>()
  const pageHandleById = new Map<string, string>()

  const allCollections = rowsOf<RawCollectionRow>(
    await conn.execute(sql`
      select id, slug, title, description, description_html, image_url, seo_title, seo_description
      from collections
      where shop_id = ${shopId}
      order by created_at asc, slug asc
    `),
  )
  for (const col of allCollections) collectionSlugById.set(col.id, col.slug)

  if (options.catalog) {
    payload.collections = allCollections.map((c) => ({
      slug: c.slug,
      title: c.title,
      description: c.description,
      descriptionHtml: c.description_html,
      imageUrl: c.image_url,
      seoTitle: c.seo_title,
      seoDescription: c.seo_description,
    }))

    const productRows = rowsOf<RawProductRow>(
      await conn.execute(sql`
        select id, slug, title, status, description, description_html, vendor, product_type,
               is_gift_card, tags, seo_title, seo_description, custom_fields, price_cents
        from products
        where shop_id = ${shopId} and status <> 'archived'
        order by created_at asc, slug asc
        limit 500
      `),
    )
    for (const p of productRows) productSlugById.set(p.id, p.slug)

    if (productRows.length > 0) {
      const idFragments = sql.join(
        productRows.map((p) => sql`${p.id}::uuid`),
        sql`, `,
      )
      const optionRows = rowsOf<RawOptionRow>(
        await conn.execute(sql`
          select o.id, o.product_id, o.name, o.position
          from product_options o
          where o.product_id in (${idFragments})
          order by o.position asc
        `),
      )
      const optionValueRows = rowsOf<RawOptionValueRow>(
        await conn.execute(sql`
          select ov.id, ov.option_id, ov.value, ov.position
          from product_option_values ov
          inner join product_options o on o.id = ov.option_id
          where o.product_id in (${idFragments})
          order by ov.position asc
        `),
      )
      const imageRows = rowsOf<RawImageRow>(
        await conn.execute(sql`
          select i.product_id, i.url, i.alt, i.position
          from product_images i
          where i.product_id in (${idFragments})
          order by i.position asc
        `),
      )
      const variantRows = rowsOf<RawVariantRow>(
        await conn.execute(sql`
          select v.id, v.product_id, v.options_key, v.title, v.sku, v.price_cents,
                 v.compare_at_price_cents, v.inventory_quantity, v.image_url, v.position
          from product_variants v
          where v.shop_id = ${shopId} and v.product_id in (${idFragments})
          order by v.position asc
        `),
      )
      const variantSelections = rowsOf<RawVariantSelectionRow>(
        await conn.execute(sql`
          select vov.variant_id, o.name as option_name, ov.value as option_value
          from variant_option_values vov
          inner join product_variants v on v.id = vov.variant_id
          inner join product_option_values ov on ov.id = vov.option_value_id
          inner join product_options o on o.id = ov.option_id
          where v.shop_id = ${shopId} and v.product_id in (${idFragments})
          order by o.position asc
        `),
      )
      const productCollectionRows = rowsOf<RawProductCollectionRow>(
        await conn.execute(sql`
          select pc.product_id, c.slug as collection_slug
          from product_collections pc
          inner join collections c on c.id = pc.collection_id
          where c.shop_id = ${shopId} and pc.product_id in (${idFragments})
          order by pc.position asc
        `),
      )

      const valuesByOption = new Map<string, string[]>()
      for (const ov of optionValueRows) {
        const arr = valuesByOption.get(ov.option_id) ?? []
        arr.push(ov.value)
        valuesByOption.set(ov.option_id, arr)
      }

      const optionsByProduct = new Map<string, Array<{ name: string; position: number; values: string[] }>>()
      for (const opt of optionRows) {
        const arr = optionsByProduct.get(opt.product_id) ?? []
        arr.push({
          name: opt.name,
          position: Number(opt.position ?? 0),
          values: valuesByOption.get(opt.id) ?? [],
        })
        optionsByProduct.set(opt.product_id, arr)
      }

      const imagesByProduct = new Map<string, Array<{ url: string; alt: string | null; position: number }>>()
      for (const img of imageRows) {
        const arr = imagesByProduct.get(img.product_id) ?? []
        arr.push({ url: img.url, alt: img.alt, position: Number(img.position ?? 0) })
        imagesByProduct.set(img.product_id, arr)
      }

      const selectionsByVariant = new Map<string, Array<{ optionName: string; value: string }>>()
      for (const sel of variantSelections) {
        const arr = selectionsByVariant.get(sel.variant_id) ?? []
        arr.push({ optionName: sel.option_name, value: sel.option_value })
        selectionsByVariant.set(sel.variant_id, arr)
      }

      const variantsByProduct = new Map<
        string,
        NonNullable<ShopTemplatePayload['products']>[number]['variants']
      >()
      for (const v of variantRows) {
        const arr = variantsByProduct.get(v.product_id) ?? []
        arr.push({
          optionsKey: v.options_key,
          title: v.title,
          sku: v.sku,
          priceCents: Number(v.price_cents),
          compareAtPriceCents: v.compare_at_price_cents !== null ? Number(v.compare_at_price_cents) : null,
          inventoryQuantity: v.inventory_quantity !== null ? Number(v.inventory_quantity) : null,
          imageUrl: v.image_url,
          position: Number(v.position ?? 0),
          selectedOptions: selectionsByVariant.get(v.id) ?? [],
        })
        variantsByProduct.set(v.product_id, arr)
      }

      const collectionsByProduct = new Map<string, string[]>()
      for (const pc of productCollectionRows) {
        const arr = collectionsByProduct.get(pc.product_id) ?? []
        arr.push(pc.collection_slug)
        collectionsByProduct.set(pc.product_id, arr)
      }

      payload.products = productRows.map((p) => ({
        slug: p.slug,
        title: p.title,
        status: p.status === 'draft' ? 'draft' : 'active',
        description: p.description,
        descriptionHtml: p.description_html,
        vendor: p.vendor,
        productType: p.product_type,
        isGiftCard: Boolean(p.is_gift_card),
        tags: Array.isArray(p.tags) ? p.tags : [],
        seoTitle: p.seo_title,
        seoDescription: p.seo_description,
        customFields: p.custom_fields ?? {},
        priceCents: Number(p.price_cents),
        collectionSlugs: collectionsByProduct.get(p.id) ?? [],
        options: optionsByProduct.get(p.id) ?? [],
        images: imagesByProduct.get(p.id) ?? [],
        variants: variantsByProduct.get(p.id) ?? [],
      }))
    } else {
      payload.products = []
    }
  } else {
    const productIds = rowsOf<{ id: string; slug: string }>(
      await conn.execute(sql`select id, slug from products where shop_id = ${shopId}`),
    )
    for (const p of productIds) productSlugById.set(p.id, p.slug)
  }

  const pageRows = rowsOf<RawPageRow>(
    await conn.execute(sql`
      select id, handle, title, body_html, seo_title, seo_description, published_at
      from pages
      where shop_id = ${shopId}
      order by created_at asc, handle asc
    `),
  )
  for (const pg of pageRows) pageHandleById.set(pg.id, pg.handle)

  if (options.content) {
    payload.pages = pageRows.map((pg) => ({
      handle: pg.handle,
      title: pg.title,
      bodyHtml: pg.body_html,
      seoTitle: pg.seo_title,
      seoDescription: pg.seo_description,
      published: pg.published_at !== null,
    }))

    const menuRows = rowsOf<RawMenuRow>(
      await conn.execute(sql`
        select handle, title, items
        from menus
        where shop_id = ${shopId}
        order by created_at asc, handle asc
      `),
    )

    const mapMenuItem = (item: StoredMenuNode): ShopTemplateMenuItemSnapshot => {
      let resourceSlug: string | null = null
      if (item.resourceId) {
        if (item.type === 'collection') resourceSlug = collectionSlugById.get(item.resourceId) ?? null
        else if (item.type === 'product') resourceSlug = productSlugById.get(item.resourceId) ?? null
        else if (item.type === 'page') resourceSlug = pageHandleById.get(item.resourceId) ?? null
      }
      return {
        id: item.id,
        title: item.title,
        type: item.type,
        ...(resourceSlug ? { resourceSlug } : {}),
        ...(item.url ? { url: item.url } : {}),
        items: Array.isArray(item.items) ? item.items.map(mapMenuItem) : [],
      }
    }

    payload.menus = menuRows.map((m) => ({
      handle: m.handle,
      title: m.title,
      items: Array.isArray(m.items) ? m.items.map(mapMenuItem) : [],
    }))
  }

  return { baseThemeId: detectedThemeId, payload }
}

const UNTYPED_CODE_SECTION_TYPES = new Set(['custom_html', 'custom_liquid', 'custom-html', 'custom-liquid'])
const UNTYPED_CODE_SETTING_IDS = new Set(['custom_css', 'custom_html', 'head_code', 'head_html', 'html', 'code'])

function sanitizeUntypedSettingMap(values: ThemeDocument['settings']): ThemeDocument['settings'] {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => !UNTYPED_CODE_SETTING_IDS.has(key))
      .map(([key, value]) => {
        if (typeof value === 'string' && /<[a-z!/?]/i.test(value)) {
          return [key, sanitizeHtml(value)] as const
        }
        return [key, value] as const
      }),
  )
}

function sanitizeUntypedThemeDocument(doc: ThemeDocument): ThemeDocument {
  return {
    ...doc,
    settings: sanitizeUntypedSettingMap(doc.settings),
    pages: Object.fromEntries(
      Object.entries(doc.pages).map(([pageId, page]) => [
        pageId,
        {
          sections: page.sections
            .filter((section) => !UNTYPED_CODE_SECTION_TYPES.has(section.type))
            .map((section) => ({
              ...section,
              settings: sanitizeUntypedSettingMap(section.settings),
              ...(section.blocks && {
                blocks: section.blocks.map((block) => ({
                  ...block,
                  settings: sanitizeUntypedSettingMap(block.settings),
                })),
              }),
            })),
        },
      ]),
    ),
  }
}

function sanitizeExternalPayload(
  payload: ShopTemplatePayload,
  definition: ThemeDefinition | null,
): ShopTemplatePayload {
  const safeTheme = payload.theme
    ? {
        ...(payload.theme.document
          ? {
              document: definition
                ? withoutCodeSettings(definition, payload.theme.document)
                : sanitizeUntypedThemeDocument(payload.theme.document),
            }
          : {}),
        ...(payload.theme.files
          ? {
              files: Object.fromEntries(
                Object.entries(payload.theme.files).filter(([filePath]) => !filePath.endsWith('.js')),
              ),
            }
          : {}),
      }
    : undefined

  return {
    ...payload,
    ...(safeTheme ? { theme: safeTheme } : {}),
    ...(payload.collections
      ? {
          collections: payload.collections.map((col) => ({
            ...col,
            descriptionHtml: col.descriptionHtml ? sanitizeHtml(col.descriptionHtml) : col.descriptionHtml,
          })),
        }
      : {}),
    ...(payload.products
      ? {
          products: payload.products.map((prod) => ({
            ...prod,
            descriptionHtml: prod.descriptionHtml ? sanitizeHtml(prod.descriptionHtml) : prod.descriptionHtml,
          })),
        }
      : {}),
    ...(payload.pages
      ? {
          pages: payload.pages.map((pg) => ({
            ...pg,
            bodyHtml: sanitizeHtml(pg.bodyHtml),
          })),
        }
      : {}),
  }
}

function assertValidBaseThemeId(baseThemeId: string, discovered: DiscoveredBuiltinTheme[]) {
  if (discovered.length > 0 && !discovered.some((t) => t.id === baseThemeId)) {
    throw new TenantError(
      'INVALID_INPUT',
      `Unknown base theme "${baseThemeId}". Available themes: ${discovered.map((t) => t.id).join(', ')}`,
    )
  }
}

export async function createPlatformTemplate(
  actorUserId: string,
  input: z.infer<typeof platformTemplateCreateInput>,
) {
  const discovered = await ensureBuiltinTemplates(db)
  const builtinById = new Map(discovered.map((t) => [t.id, t]))

  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)

    let payload: ShopTemplatePayload = {}
    let baseThemeId = input.baseThemeId?.trim() || null

    if (input.sourceShopId) {
      const extractOpts = input.extract ?? { theme: true, catalog: true, customFields: true, content: true }
      const extracted = await extractShopPayload(input.sourceShopId, extractOpts, tx)
      payload = extracted.payload
      if (!baseThemeId) baseThemeId = extracted.baseThemeId
    }

    if (!baseThemeId) {
      const defaultTpl = await getDefaultActiveTemplate(tx)
      baseThemeId = defaultTpl?.baseThemeId ?? discovered[0]?.id ?? 'ks-bootshop'
    }

    assertValidBaseThemeId(baseThemeId, discovered)

    if (!input.sourceShopId && input.payload) {
      payload = sanitizeExternalPayload(input.payload, builtinById.get(baseThemeId)?.definition ?? null)
    }

    const id = randomUUID()
    const slug = await allocateUniqueSlug(input.slug ?? input.name, tx)
    const now = new Date()

    await tx.insert(shopTemplates).values({
      id,
      slug,
      source: 'custom',
      baseThemeId,
      name: input.name.trim(),
      category: input.category,
      description: input.description.trim(),
      screenshotUrl: input.screenshotUrl?.trim() || null,
      previewUrl: input.previewUrl?.trim() || null,
      sourceShopId: input.sourceShopId ?? null,
      status: input.status,
      isDefault: false,
      sortOrder: input.sortOrder,
      payload,
      createdAt: now,
      updatedAt: now,
    })

    await recordTemplateAudit(tx, actorUserId, 'template.create', id, {
      slug,
      name: input.name.trim(),
      baseThemeId,
      sourceShopId: input.sourceShopId ?? null,
      category: input.category,
      stats: computeTemplateStats(payload),
    })

    return getPlatformTemplate(id, tx)
  })
}

export async function updatePlatformTemplate(
  actorUserId: string,
  input: z.infer<typeof platformTemplateUpdateInput>,
) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, input.id)).for('update')
    if (!existing) throw new TenantError('NOT_FOUND', 'Shop template not found')

    await tx
      .update(shopTemplates)
      .set({
        name: input.name.trim(),
        category: input.category,
        description: input.description.trim(),
        screenshotUrl: input.screenshotUrl?.trim() || null,
        previewUrl: input.previewUrl?.trim() || null,
        sortOrder: input.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(shopTemplates.id, input.id))

    await recordTemplateAudit(tx, actorUserId, 'template.update', input.id, {
      name: input.name.trim(),
      category: input.category,
      sortOrder: input.sortOrder,
    })

    return getPlatformTemplate(input.id, tx)
  })
}

export async function setPlatformTemplateStatus(
  actorUserId: string,
  id: string,
  status: ShopTemplateStatus,
) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, id)).for('update')
    if (!existing) throw new TenantError('NOT_FOUND', 'Shop template not found')
    if (existing.isDefault && status === 'disabled') {
      throw new TenantError('CONFLICT', 'Set another template as the platform default before disabling this one')
    }
    if (existing.status !== status) {
      await tx
        .update(shopTemplates)
        .set({ status, updatedAt: new Date() })
        .where(eq(shopTemplates.id, id))
      await recordTemplateAudit(tx, actorUserId, 'template.status', id, {
        previousStatus: existing.status,
        status,
      })
    }
    return getPlatformTemplate(id, tx)
  })
}

export async function setDefaultPlatformTemplate(actorUserId: string, id: string) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, id)).for('update')
    if (!existing) throw new TenantError('NOT_FOUND', 'Shop template not found')
    if (existing.status !== 'active') {
      throw new TenantError('CONFLICT', 'Enable this template before setting it as the platform default')
    }
    if (!existing.isDefault) {
      await tx
        .update(shopTemplates)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(eq(shopTemplates.isDefault, true))
      await tx
        .update(shopTemplates)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(eq(shopTemplates.id, id))
      await recordTemplateAudit(tx, actorUserId, 'template.default', id, {
        slug: existing.slug,
        name: existing.name,
      })
    }
    return getPlatformTemplate(id, tx)
  })
}

export async function syncPlatformTemplateFromShop(
  actorUserId: string,
  input: z.infer<typeof platformTemplateSyncShopInput>,
) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, input.id)).for('update')
    if (!existing) throw new TenantError('NOT_FOUND', 'Shop template not found')

    const sourceShopId = input.sourceShopId ?? existing.sourceShopId
    if (!sourceShopId) {
      throw new TenantError('INVALID_INPUT', 'Choose a source shop to sync from')
    }

    const extractOpts = input.extract ?? { theme: true, catalog: true, customFields: true, content: true }
    const extracted = await extractShopPayload(sourceShopId, extractOpts, tx)
    const nextBaseThemeId =
      existing.source === 'builtin' ? existing.baseThemeId : (extracted.baseThemeId ?? existing.baseThemeId)

    await tx
      .update(shopTemplates)
      .set({
        sourceShopId,
        baseThemeId: nextBaseThemeId,
        payload: extracted.payload,
        updatedAt: new Date(),
      })
      .where(eq(shopTemplates.id, input.id))

    await recordTemplateAudit(tx, actorUserId, 'template.sync', input.id, {
      sourceShopId,
      baseThemeId: nextBaseThemeId,
      stats: computeTemplateStats(extracted.payload),
    })

    return getPlatformTemplate(input.id, tx)
  })
}

export async function deletePlatformTemplate(actorUserId: string, id: string) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, id)).for('update')
    if (!existing) throw new TenantError('NOT_FOUND', 'Shop template not found')
    if (existing.source === 'builtin') {
      throw new TenantError('FORBIDDEN', 'Built-in templates cannot be deleted; disable it instead')
    }
    if (existing.isDefault) {
      throw new TenantError('CONFLICT', 'Set another template as the platform default before deleting this one')
    }
    await tx.delete(shopTemplates).where(eq(shopTemplates.id, id))
    await tx.update(shops).set({ templateId: null }).where(eq(shops.templateId, id))
    await recordTemplateAudit(tx, actorUserId, 'template.delete', id, {
      slug: existing.slug,
      name: existing.name,
    })
    return { ok: true }
  })
}

export async function syncBuiltinPlatformTemplates(actorUserId: string) {
  await requirePlatformAdmin(actorUserId)
  resetBuiltinTemplateSyncCache()
  const discovered = await ensureBuiltinTemplates(db, { force: true })
  await recordTemplateAudit(db, actorUserId, 'template.syncBuiltin', 'builtin', {
    count: discovered.length,
    themes: discovered.map((t) => t.id),
  })
  return listPlatformTemplates({ limit: 100, offset: 0 })
}

export async function exportPlatformTemplateBundle(
  actorUserId: string,
  id: string,
): Promise<z.infer<typeof platformTemplateBundleSchema>> {
  await requirePlatformAdmin(actorUserId)
  const detail = await getPlatformTemplate(id)
  return {
    version: 1,
    template: {
      slug: detail.slug,
      baseThemeId: detail.baseThemeId,
      name: detail.name,
      category: detail.category,
      description: detail.description,
      screenshotUrl: detail.customScreenshotUrl,
      previewUrl: detail.customPreviewUrl,
      sortOrder: detail.sortOrder,
    },
    payload: detail.payload,
  }
}

export async function importPlatformTemplateBundle(
  actorUserId: string,
  input: z.infer<typeof platformTemplateImportInput>,
) {
  const discovered = await ensureBuiltinTemplates(db)
  const builtinById = new Map(discovered.map((t) => [t.id, t]))

  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const { template, payload } = input.bundle
    assertValidBaseThemeId(template.baseThemeId, discovered)
    const definition = builtinById.get(template.baseThemeId)?.definition ?? null
    const safePayload = sanitizeExternalPayload(payload, definition)

    const id = randomUUID()
    const slug = await allocateUniqueSlug(template.slug ?? template.name, tx)
    const now = new Date()

    await tx.insert(shopTemplates).values({
      id,
      slug,
      source: 'custom',
      baseThemeId: template.baseThemeId,
      name: template.name.trim(),
      category: template.category ?? 'general',
      description: template.description?.trim() ?? '',
      screenshotUrl: template.screenshotUrl?.trim() || null,
      previewUrl: template.previewUrl?.trim() || null,
      status: input.status,
      isDefault: false,
      sortOrder: template.sortOrder ?? 100,
      payload: safePayload,
      createdAt: now,
      updatedAt: now,
    })

    await recordTemplateAudit(tx, actorUserId, 'template.import', id, {
      slug,
      name: template.name.trim(),
      baseThemeId: template.baseThemeId,
      stats: computeTemplateStats(safePayload),
    })

    return getPlatformTemplate(id, tx)
  })
}

export async function applyTemplateToShopInTx(
  tx: Conn,
  shopId: string,
  template: ShopTemplate,
  rawOptions?: z.infer<typeof shopTemplateApplyOptionsSchema>,
) {
  const options = rawOptions ?? {
    theme: true,
    catalog: true,
    customFields: true,
    content: true,
    productStatus: 'active' as const,
  }

  const [shopRow] = await tx.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId))
  if (!shopRow) throw new TenantError('NOT_FOUND', 'Target shop not found')

  const payload = template.payload ?? {}
  const discovered = readBuiltinThemesFromDisk()
  const builtinDef = discovered.find((t) => t.id === template.baseThemeId)?.definition ?? null

  let themeApplied = false
  let customFieldsCreated = 0
  let collectionsCreated = 0
  let productsCreated = 0
  let pagesUpserted = 0
  let menusUpserted = 0

  const now = new Date()

  if (options.theme) {
    const doc: ThemeDocument =
      payload.theme?.document ??
      (builtinDef ? defaultDocument(builtinDef) : { settings: {}, pages: {} })
    const files: Record<string, string> = payload.theme?.files ?? {}
    const filesVersion = Object.keys(files).length > 0 ? 1 : 0

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shop_themes:${shopId}`}))`)
    await tx.execute(sql`
      update shop_themes
      set role = 'unpublished', updated_at = ${now}
      where shop_id = ${shopId} and role = 'live'
    `)
    await tx.execute(sql`
      insert into shop_themes (
        id, shop_id, theme_id, name, role, draft, published, published_at, files, files_version, created_at, updated_at
      ) values (
        ${randomUUID()}::uuid,
        ${shopId},
        ${template.baseThemeId},
        ${template.name},
        'live',
        ${JSON.stringify(doc)}::jsonb,
        ${JSON.stringify(doc)}::jsonb,
        ${now},
        ${JSON.stringify(files)}::jsonb,
        ${filesVersion},
        ${now},
        ${now}
      )
    `)
    themeApplied = true
  }

  if (options.customFields && payload.customFields?.length) {
    for (const field of payload.customFields) {
      const optionsSql =
        field.options.length > 0
          ? sql`ARRAY[${sql.join(field.options.map((o) => sql`${o}`), sql`, `)}]::text[]`
          : sql`'{}'::text[]`
      const inserted = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into custom_field_definitions (
            id, shop_id, resource, key, label, type, options, storefront, position, created_at, updated_at
          ) values (
            ${randomUUID()}::uuid,
            ${shopId},
            ${field.resource},
            ${field.key},
            ${field.label},
            ${field.type},
            ${optionsSql},
            ${field.storefront},
            ${field.position},
            ${now},
            ${now}
          )
          on conflict (shop_id, resource, key) do nothing
          returning id
        `),
      )
      if (inserted.length > 0) customFieldsCreated++
    }
  }

  const collectionIdBySlug = new Map<string, string>()
  const productIdBySlug = new Map<string, string>()
  const pageIdByHandle = new Map<string, string>()

  const existingCols = rowsOf<{ id: string; slug: string }>(
    await tx.execute(sql`select id, slug from collections where shop_id = ${shopId}`),
  )
  for (const c of existingCols) collectionIdBySlug.set(c.slug, c.id)

  const existingProds = rowsOf<{ id: string; slug: string }>(
    await tx.execute(sql`select id, slug from products where shop_id = ${shopId}`),
  )
  for (const p of existingProds) productIdBySlug.set(p.slug, p.id)

  const existingSkus = new Set(
    rowsOf<{ sku: string }>(
      await tx.execute(sql`select sku from product_variants where shop_id = ${shopId} and sku is not null`),
    ).map((r) => r.sku),
  )

  if (options.catalog && (payload.collections?.length || payload.products?.length)) {
    const defaultChannel = await channelService.getDefault(shopId, tx)

    for (const col of payload.collections ?? []) {
      if (collectionIdBySlug.has(col.slug)) continue
      const colId = randomUUID()
      await tx.execute(sql`
        insert into collections (
          id, shop_id, slug, title, description, description_html, image_url, seo_title, seo_description, created_at, updated_at
        ) values (
          ${colId}::uuid,
          ${shopId},
          ${col.slug},
          ${col.title},
          ${col.description ?? null},
          ${col.descriptionHtml ?? null},
          ${col.imageUrl ?? null},
          ${col.seoTitle ?? null},
          ${col.seoDescription ?? null},
          ${now},
          ${now}
        )
      `)
      collectionIdBySlug.set(col.slug, colId)
      collectionsCreated++

      if (defaultChannel.autoPublish) {
        await tx.execute(sql`
          insert into resource_publications (shop_id, channel_id, resource_type, resource_id)
          values (${shopId}, ${defaultChannel.id}::uuid, 'collection', ${colId}::uuid)
          on conflict do nothing
        `)
      }
    }

    for (const prod of payload.products ?? []) {
      if (productIdBySlug.has(prod.slug)) continue
      const prodId = randomUUID()
      const status = options.productStatus ?? prod.status ?? 'active'
      const tags = prod.tags ?? []
      const tagsSql =
        tags.length > 0
          ? sql`ARRAY[${sql.join(tags.map((tag) => sql`${tag}`), sql`, `)}]::text[]`
          : sql`'{}'::text[]`

      await tx.execute(sql`
        insert into products (
          id, shop_id, slug, title, status, description, description_html, vendor, product_type,
          is_gift_card, tags, seo_title, seo_description, custom_fields, price_cents, created_at, updated_at
        ) values (
          ${prodId}::uuid,
          ${shopId},
          ${prod.slug},
          ${prod.title},
          ${status},
          ${prod.description ?? null},
          ${prod.descriptionHtml ?? null},
          ${prod.vendor ?? ''},
          ${prod.productType ?? ''},
          ${prod.isGiftCard ?? false},
          ${tagsSql},
          ${prod.seoTitle ?? null},
          ${prod.seoDescription ?? null},
          ${JSON.stringify(prod.customFields ?? {})}::jsonb,
          ${prod.priceCents},
          ${now},
          ${now}
        )
      `)
      productIdBySlug.set(prod.slug, prodId)
      productsCreated++

      const optionValueIdMap = new Map<string, string>()
      for (const opt of prod.options ?? []) {
        const optId = randomUUID()
        await tx.execute(sql`
          insert into product_options (id, product_id, name, position)
          values (${optId}::uuid, ${prodId}::uuid, ${opt.name}, ${opt.position})
        `)
        for (let idx = 0; idx < opt.values.length; idx++) {
          const val = opt.values[idx]!
          const valId = randomUUID()
          await tx.execute(sql`
            insert into product_option_values (id, option_id, value, position)
            values (${valId}::uuid, ${optId}::uuid, ${val}, ${idx})
          `)
          optionValueIdMap.set(`${opt.name}:::${val}`, valId)
        }
      }

      for (const img of prod.images ?? []) {
        await tx.execute(sql`
          insert into product_images (id, product_id, url, alt, position)
          values (${randomUUID()}::uuid, ${prodId}::uuid, ${img.url}, ${img.alt ?? null}, ${img.position})
        `)
      }

      const variants =
        prod.variants && prod.variants.length > 0
          ? prod.variants
          : [
              {
                optionsKey: '',
                title: 'Default',
                sku: null,
                priceCents: prod.priceCents,
                compareAtPriceCents: null,
                inventoryQuantity: null,
                imageUrl: prod.images?.[0]?.url ?? null,
                position: 0,
                selectedOptions: [],
              },
            ]

      for (const variant of variants) {
        const varId = randomUUID()
        let safeSku = variant.sku?.trim() || null
        if (safeSku && existingSkus.has(safeSku)) {
          safeSku = null
        } else if (safeSku) {
          existingSkus.add(safeSku)
        }

        await tx.execute(sql`
          insert into product_variants (
            id, shop_id, product_id, options_key, title, sku, price_cents,
            compare_at_price_cents, inventory_quantity, image_url, position, created_at, updated_at
          ) values (
            ${varId}::uuid,
            ${shopId},
            ${prodId}::uuid,
            ${variant.optionsKey},
            ${variant.title},
            ${safeSku},
            ${variant.priceCents},
            ${variant.compareAtPriceCents ?? null},
            ${variant.inventoryQuantity ?? null},
            ${variant.imageUrl ?? null},
            ${variant.position},
            ${now},
            ${now}
          )
        `)

        for (const sel of variant.selectedOptions ?? []) {
          const optionValueId = optionValueIdMap.get(`${sel.optionName}:::${sel.value}`)
          if (optionValueId) {
            await tx.execute(sql`
              insert into variant_option_values (variant_id, option_value_id)
              values (${varId}::uuid, ${optionValueId}::uuid)
              on conflict do nothing
            `)
          }
        }
      }

      const colSlugs = prod.collectionSlugs ?? []
      for (let pos = 0; pos < colSlugs.length; pos++) {
        const colId = collectionIdBySlug.get(colSlugs[pos]!)
        if (colId) {
          await tx.execute(sql`
            insert into product_collections (product_id, collection_id, position)
            values (${prodId}::uuid, ${colId}::uuid, ${pos})
            on conflict do nothing
          `)
        }
      }

      if (defaultChannel.autoPublish) {
        await tx.execute(sql`
          insert into resource_publications (shop_id, channel_id, resource_type, resource_id)
          values (${shopId}, ${defaultChannel.id}::uuid, 'product', ${prodId}::uuid)
          on conflict do nothing
        `)
      }
    }
  }

  const existingPages = rowsOf<{ id: string; handle: string }>(
    await tx.execute(sql`select id, handle from pages where shop_id = ${shopId}`),
  )
  for (const pg of existingPages) pageIdByHandle.set(pg.handle, pg.id)

  if (options.content) {
    for (const pg of payload.pages ?? []) {
      const existingId = pageIdByHandle.get(pg.handle)
      const publishedAt = pg.published ? now : null
      if (existingId) {
        await tx.execute(sql`
          update pages
          set title = ${pg.title},
              body_html = ${pg.bodyHtml},
              seo_title = ${pg.seoTitle ?? null},
              seo_description = ${pg.seoDescription ?? null},
              published_at = ${publishedAt},
              updated_at = ${now}
          where id = ${existingId}::uuid and shop_id = ${shopId}
        `)
      } else {
        const newPageId = randomUUID()
        await tx.execute(sql`
          insert into pages (
            id, shop_id, handle, title, body_html, seo_title, seo_description, published_at, created_at, updated_at
          ) values (
            ${newPageId}::uuid,
            ${shopId},
            ${pg.handle},
            ${pg.title},
            ${pg.bodyHtml},
            ${pg.seoTitle ?? null},
            ${pg.seoDescription ?? null},
            ${publishedAt},
            ${now},
            ${now}
          )
        `)
        pageIdByHandle.set(pg.handle, newPageId)
      }
      pagesUpserted++
    }

    const restoreMenuItem = (item: ShopTemplateMenuItemSnapshot): StoredMenuNode => {
      let resourceId: string | null = null
      if (item.resourceSlug) {
        if (item.type === 'collection') resourceId = collectionIdBySlug.get(item.resourceSlug) ?? null
        else if (item.type === 'product') resourceId = productIdBySlug.get(item.resourceSlug) ?? null
        else if (item.type === 'page') resourceId = pageIdByHandle.get(item.resourceSlug) ?? null
      }
      return {
        id: item.id,
        title: item.title,
        type: item.type,
        ...(resourceId ? { resourceId } : {}),
        ...(item.url ? { url: item.url } : {}),
        items: (item.items ?? []).map(restoreMenuItem),
      }
    }

    for (const menu of payload.menus ?? []) {
      const resolvedItems = menu.items.map(restoreMenuItem)
      await tx.execute(sql`
        insert into menus (id, shop_id, handle, title, items, created_at, updated_at)
        values (
          ${randomUUID()}::uuid,
          ${shopId},
          ${menu.handle},
          ${menu.title},
          ${JSON.stringify(resolvedItems)}::jsonb,
          ${now},
          ${now}
        )
        on conflict (shop_id, handle) do update set
          title = excluded.title,
          items = excluded.items,
          updated_at = excluded.updated_at
      `)
      menusUpserted++
    }
  }

  await tx.update(shops).set({ templateId: template.id }).where(eq(shops.id, shopId))

  return {
    theme: themeApplied,
    collectionsCreated,
    productsCreated,
    customFieldsCreated,
    pagesUpserted,
    menusUpserted,
  }
}

export async function applyTemplateForNewShop(
  tx: Conn,
  shopId: string,
  templateId?: string | null,
) {
  if (templateId === null) return null
  await ensureBuiltinTemplates(tx)
  let template: ShopTemplate | null
  if (templateId !== undefined) {
    const [found] = await tx
      .select()
      .from(shopTemplates)
      .where(and(eq(shopTemplates.id, templateId), eq(shopTemplates.status, 'active')))
      .limit(1)
    if (!found) {
      throw new TenantError('INVALID_INPUT', 'Selected shop template is unavailable or disabled')
    }
    template = found
  } else {
    template = await getDefaultActiveTemplate(tx)
  }
  if (!template) return null
  await applyTemplateToShopInTx(tx, shopId, template)
  return template.id
}

export async function applyPlatformTemplateToShop(
  actorUserId: string,
  input: z.infer<typeof platformTemplateApplyInput>,
) {
  const result = await db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [template] = await tx.select().from(shopTemplates).where(eq(shopTemplates.id, input.id))
    if (!template) throw new TenantError('NOT_FOUND', 'Shop template not found')

    const applied = await applyTemplateToShopInTx(tx, input.shopId, template, input.options)
    await recordTemplateAudit(
      tx,
      actorUserId,
      'template.apply',
      template.id,
      {
        templateSlug: template.slug,
        templateName: template.name,
        targetShopId: input.shopId,
        options: input.options ?? null,
        applied,
      },
      input.shopId,
    )
    return {
      ok: true,
      shopId: input.shopId,
      templateId: template.id,
      applied,
    }
  })

  invalidateStorefrontResolutionCache()
  const tags = cloudflareCache.shopCacheTags(input.shopId)
  cloudflareCache.purgeEdgeCacheTags([tags.shop, tags.theme, tags.catalog, tags.content])
  log.info({ templateId: input.id, shopId: input.shopId }, 'applied platform shop template to shop')
  return result
}
