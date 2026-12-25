import {
  THEME_DEFINITION_PATH,
  defaultDocument,
  parseThemeManifest,
  type ThemeDefinition,
  type ThemeDocument,
} from '@shopnex/storefront-sdk/theme'
import { orNotFound } from '@/lib/not-found'
import { serverClient } from '@/lib/orpc.server'
import { adminFn } from '@/lib/server-fn'
import type { PreviewCatalog } from './preview-pages'

export type Storefront = {
  url: string
  themes: {
    id: string
    name: string
    defaults: ThemeDocument
    definition: ThemeDefinition
    /** The theme's picture, a full URL on the storefront */
    screenshot: string | null
  }[]
}
export type StorefrontResult = { storefront: Storefront | null; storefrontError: string | null }
async function loadPreviewCatalog(storefrontUrl: string | null): Promise<PreviewCatalog> {
  if (!storefrontUrl) return { products: [], collections: [], pages: [] }
  try {
    const response = await fetch(new URL('/shopnex/preview-pages.json', storefrontUrl), {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (response.ok) return (await response.json()) as PreviewCatalog
  } catch {
    // The editor can still preview standard storefront routes without catalog data.
  }
  return { products: [], collections: [], pages: [] }
}

// The URL is the shop's own saved setting, never an input: fetching a caller's URL would be an open proxy (SSRF)
async function fetchStorefront(storefrontUrl: string | null): Promise<StorefrontResult> {
  if (!storefrontUrl)
    return {
      storefront: null,
      storefrontError: 'Set your Storefront URL under Settings, or STOREFRONT_URL in .env.',
    }
  const url = new URL(THEME_DEFINITION_PATH, storefrontUrl)
  let themes
  try {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!response.ok) return { storefront: null, storefrontError: `${url} answered ${response.status}` }
    const parsed = parseThemeManifest(await response.json())
    if (!parsed.success)
      return {
        storefront: null,
        storefrontError: `${url} isn't a valid theme manifest: ${parsed.error.issues[0]?.message}`,
      }
    themes = parsed.themes
  } catch {
    return { storefront: null, storefrontError: `Could not reach ${url}. Is the storefront running?` }
  }
  const documents = themes.map((definition) => ({
    id: definition.id,
    name: definition.name,
    defaults: defaultDocument(definition),
    definition,
    screenshot: definition.screenshot ? new URL(definition.screenshot, storefrontUrl).toString() : null,
  }))
  return { storefront: { url: storefrontUrl, themes: documents }, storefrontError: null }
}

// Makes sure the shop has an initial live theme when its library is completely empty, preferring the platform's
// active default template when included by the storefront.
async function ensureFirstTheme(client: typeof serverClient, result: StorefrontResult) {
  const storefrontThemes = result.storefront?.themes
  if (!storefrontThemes?.length) return
  const existing = await client.admin.themes.list()
  if (existing.length > 0) return
  const activeTemplates = await client.admin.themes.templates().catch(() => [])
  const defaultTemplate = activeTemplates.find((tpl) => tpl.isDefault) ?? activeTemplates[0]
  if (defaultTemplate && storefrontThemes.some((th) => th.id === defaultTemplate.baseThemeId)) {
    const base = storefrontThemes.find((th) => th.id === defaultTemplate.baseThemeId)
    await client.admin.themes.addFromTemplate({
      id: defaultTemplate.id,
      name: defaultTemplate.name,
      document: base?.defaults,
    })
    return
  }
  const firstEnabled = storefrontThemes.find(
    (th) => activeTemplates.length === 0 || activeTemplates.some((tpl) => tpl.baseThemeId === th.id),
  )
  if (firstEnabled) {
    await client.admin.themes.ensure({
      themeId: firstEnabled.id,
      name: firstEnabled.name,
      document: firstEnabled.defaults,
    })
  }
}

export const loadStorefront = adminFn.handler(async ({ context }) => {
  const result = await fetchStorefront(context.shop.storefrontUrl)
  await ensureFirstTheme(serverClient, result)
  return result
})

export const loadThemeEditor = adminFn
  .validator((input: { id: string }) => ({ id: input.id }))
  .handler(async ({ data, context }) => {
    const theme = await orNotFound(serverClient.admin.themes.get({ id: data.id }))
    const storefront = await fetchStorefront(context.shop.storefrontUrl)
    await ensureFirstTheme(serverClient, storefront)
    const definition = storefront.storefront?.themes.find((item) => item.id === theme.themeId)?.definition
    const previewCatalog = await loadPreviewCatalog(storefront.storefront?.url ?? null)
    return { theme, storefront, definition: definition ?? null, previewCatalog }
  })

export const loadThemeCode = adminFn
  .validator((input: { id: string }) => ({ id: input.id }))
  .handler(async ({ data, context }) => {
    const { draft, published: __, ...theme } = await orNotFound(serverClient.admin.themes.get({ id: data.id }))
    const result = await fetchStorefront(context.shop.storefrontUrl)
    await ensureFirstTheme(serverClient, result)
    const { storefront } = result
    const definition = storefront?.themes.find((item) => item.id === theme.themeId)?.definition
    const previewCatalog = await loadPreviewCatalog(storefront?.url ?? null)
    // Which sections each page has and where it previews, so the code editor can point the preview at one
    const pageIds = new Set([...Object.keys(definition?.pages ?? {}), ...Object.keys(draft.pages)])
    const pages = [...pageIds].map((page) => ({
      path: definition?.pages[page]?.path ?? (page === 'home' ? '/' : null),
      sections: (draft.pages[page]?.sections ?? definition?.pages[page]?.sections ?? []).map((s) => ({
        id: s.id,
        type: s.type,
      })),
    }))
    return { ...theme, pages, definition: definition ?? null, previewCatalog }
  })
