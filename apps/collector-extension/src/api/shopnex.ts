import type {
  ExtensionAuthState,
  ExtensionShop,
  ExtensionUser,
  ProductPublishStatus,
  ShopCollection,
  ShopRole,
} from '../shared/types'
import { normalizeInstanceUrl, requestShopNex } from './client'

interface LoginApiPayload {
  token: string
  expiresAt: string
  user: ExtensionUser
  shops: ExtensionShop[]
}

interface SessionApiPayload {
  user: ExtensionUser
  shops: ExtensionShop[]
}

interface CustomFieldDefinitionRow {
  id: string
  key: string
  resource: string
  type: string
}

export interface CreateProductInput {
  title: string
  status: ProductPublishStatus
  descriptionHtml?: string
  vendor?: string
  productType?: string
  tags?: string[]
  customFields?: Record<string, string | number | boolean | null>
  priceCents?: number
  images?: { url: string; alt?: string }[]
  options?: { name: string; values: string[] }[]
  variants?: {
    sku?: string
    priceCents: number
    compareAtPriceCents?: number
    inventoryQuantity?: number
    imageUrl?: string
    options?: Record<string, string>
  }[]
}

export interface CreatedProductOutput {
  id: string
  slug: string
  title: string
  status: ProductPublishStatus
}

export interface UploadedFileOutput {
  id: string
  url: string
  filename: string
}

function pickDefaultShopId(shops: ExtensionShop[], previousId?: string | null): string | null {
  if (previousId && shops.some((s) => s.id === previousId)) {
    return previousId
  }
  const firstActive = shops.find((s) => s.status === 'active')
  return firstActive?.id ?? shops[0]?.id ?? null
}

export async function loginToShopNex(
  rawInstanceUrl: string,
  email: string,
  password: string,
): Promise<ExtensionAuthState> {
  const instanceUrl = normalizeInstanceUrl(rawInstanceUrl)
  const payload = await requestShopNex<LoginApiPayload>({
    instanceUrl,
    path: '/extension/login',
    method: 'POST',
    body: { email: email.trim(), password },
  })
  return {
    instanceUrl,
    token: payload.token,
    expiresAt: payload.expiresAt,
    user: payload.user,
    shops: payload.shops,
    selectedShopId: pickDefaultShopId(payload.shops),
  }
}

export async function refreshShopNexSession(current: ExtensionAuthState): Promise<ExtensionAuthState> {
  const payload = await requestShopNex<SessionApiPayload>({
    instanceUrl: current.instanceUrl,
    path: '/extension/session',
    token: current.token,
  })
  return {
    ...current,
    user: payload.user,
    shops: payload.shops,
    selectedShopId: pickDefaultShopId(payload.shops, current.selectedShopId),
  }
}

export async function logoutFromShopNex(current: ExtensionAuthState): Promise<void> {
  await requestShopNex<{ ok: boolean }>({
    instanceUrl: current.instanceUrl,
    path: '/extension/logout',
    method: 'POST',
    token: current.token,
  }).catch(() => undefined)
}

export async function listShopCollections(
  auth: ExtensionAuthState,
  shopId: string,
): Promise<ShopCollection[]> {
  return requestShopNex<ShopCollection[]>({
    instanceUrl: auth.instanceUrl,
    path: '/admin/collections?limit=100&offset=0',
    token: auth.token,
    shopId,
  })
}

const SOURCE_FIELDS = [
  { key: 'source_url', label: 'Source URL' },
  { key: 'source_platform', label: 'Source Platform' },
] as const

const ensuredShopsCache = new Map<string, Set<string>>()

/**
 * Ensures the target shop has private (`storefront: false`) custom field definitions for `source_url` and
 * `source_platform`. Returns the set of field keys actually available on the shop so `member`-role staff
 * never fail product creation when a field hasn't been created by an owner/admin yet.
 */
export async function ensureSourceCustomFields(
  auth: ExtensionAuthState,
  shopId: string,
  role: ShopRole,
): Promise<Set<string>> {
  const cacheKey = `${auth.instanceUrl}|${shopId}`
  const cached = ensuredShopsCache.get(cacheKey)
  if (cached && cached.size === SOURCE_FIELDS.length) {
    return cached
  }

  const existing = await requestShopNex<CustomFieldDefinitionRow[]>({
    instanceUrl: auth.instanceUrl,
    path: '/admin/custom-fields?resource=product',
    token: auth.token,
    shopId,
  })
  const available = new Set(existing.map((f) => f.key))

  if (role === 'owner' || role === 'admin') {
    for (const def of SOURCE_FIELDS) {
      if (available.has(def.key)) continue
      try {
        await requestShopNex<CustomFieldDefinitionRow>({
          instanceUrl: auth.instanceUrl,
          path: '/admin/custom-fields',
          method: 'POST',
          token: auth.token,
          shopId,
          body: {
            resource: 'product',
            key: def.key,
            label: def.label,
            type: 'text',
            storefront: false,
          },
        })
        available.add(def.key)
      } catch {
        // Ignore race condition if created concurrently
      }
    }
  }

  ensuredShopsCache.set(cacheKey, available)
  return available
}

export async function uploadImageToShop(
  auth: ExtensionAuthState,
  shopId: string,
  blob: Blob,
  filename: string,
  alt?: string,
): Promise<UploadedFileOutput> {
  const form = new FormData()
  form.set('file', new File([blob], filename, { type: blob.type || 'image/jpeg' }))
  if (alt) {
    form.set('alt', alt.slice(0, 300))
  }
  return requestShopNex<UploadedFileOutput>({
    instanceUrl: auth.instanceUrl,
    path: '/admin/files',
    method: 'POST',
    token: auth.token,
    shopId,
    formData: form,
    timeoutMs: 40_000,
  })
}

export async function createShopProduct(
  auth: ExtensionAuthState,
  shopId: string,
  input: CreateProductInput,
): Promise<CreatedProductOutput> {
  return requestShopNex<CreatedProductOutput>({
    instanceUrl: auth.instanceUrl,
    path: '/admin/products',
    method: 'POST',
    token: auth.token,
    shopId,
    body: input,
    timeoutMs: 30_000,
  })
}

export async function addProductToCollection(
  auth: ExtensionAuthState,
  shopId: string,
  collectionId: string,
  productId: string,
): Promise<void> {
  await requestShopNex<{ ok: boolean }>({
    instanceUrl: auth.instanceUrl,
    path: `/admin/collections/${encodeURIComponent(collectionId)}/products`,
    method: 'POST',
    token: auth.token,
    shopId,
    body: { id: collectionId, productId },
  })
}
