import { db } from '@shopnex/db'
import { channelService, storefrontKeyService } from '@shopnex/channels'
import { isMultiTenant } from './config'
import { isPlatformHost, primaryRootDomain } from './platform-domains'
import {
  getCachedStorefrontResolution,
  invalidateStorefrontResolutionCache,
  setCachedStorefrontResolution,
} from './resolution-cache'
import {
  ensureDefaultShop,
  getFirstMembership,
  getFirstShop,
  getMembership,
  getShopByDomain,
  getShopById,
  getShopBySubdomain,
  withStorefrontUrl,
} from './shops'
import { getTenantAccess, isShopActive } from './tenants'
import { subdomainSlug } from './subdomains'
import { type ShopRole, type TenantRole } from './tenancy.schema'
import { type Shop } from '@shopnex/core/schema'

export type { ShopRole }

// superAdmin: platform super admin acting in this shop (may not be a member; acts as owner)
export type AdminTenant = {
  shop: Shop
  role: ShopRole
  tenantRole: TenantRole | null
  superAdmin: boolean
  tenantExpiresAt: Date | null
}

// x-forwarded-host is client-controllable unless a trusted proxy sets it; fine for public
// storefront reads, but never use it for admin authorization.
function hostOf(headers: Headers) {
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? ''
  return host.split(':')[0]!.toLowerCase()
}

export const PUBLISHABLE_KEY_HEADER = 'x-shopnex-key'

// channelId: what the storefront sees is what's published on this channel
export type StorefrontResolution =
  { ok: true; shop: Shop; channelId: string } | { ok: false; reason: 'invalid_key' | 'shop_not_found' }

// Storefront, in order:
//   1. x-shopnex-key header → that key's shop and channel (external storefronts; an invalid key is an error,
//      never a fallback)
//   2. single mode → default shop
//   3. multi mode  → <slug>.ROOT_DOMAIN, else the shop mapped to the request host (verified domains)
// Without a key the channel is the shop's Online Store.
export async function resolveStorefrontShop(headers: Headers): Promise<StorefrontResolution> {
  const key = headers.get(PUBLISHABLE_KEY_HEADER)
  if (key) {
    const found = await storefrontKeyService.shopByKey(key, db)
    return found && (await isShopActive(found.shop))
      ? { ok: true, shop: await withStorefrontUrl(found.shop), channelId: found.channelId }
      : { ok: false, reason: 'invalid_key' }
  }
  if (!isMultiTenant) {
    const cached = getCachedStorefrontResolution('__single__')
    if (cached) return cached
    const shop = await ensureDefaultShop()
    const res: StorefrontResolution = (await isShopActive(shop))
      ? { ok: true, shop, channelId: (await channelService.getDefault(shop.id, db)).id }
      : { ok: false, reason: 'shop_not_found' }
    setCachedStorefrontResolution('__single__', res)
    return res
  }
  const host = hostOf(headers)
  const cacheKey = `host:${host}`
  const cached = getCachedStorefrontResolution(cacheKey)
  if (cached) return cached

  const root = await primaryRootDomain()
  const slug = root ? subdomainSlug(host, root) : null
  if (!slug && (await isPlatformHost(host))) {
    const miss: StorefrontResolution = { ok: false, reason: 'shop_not_found' }
    setCachedStorefrontResolution(cacheKey, miss)
    return miss
  }
  const shop = slug ? await getShopBySubdomain(slug) : await getShopByDomain(host)
  const res: StorefrontResolution =
    shop && (await isShopActive(shop))
      ? { ok: true, shop, channelId: (await channelService.getDefault(shop.id, db)).id }
      : { ok: false, reason: 'shop_not_found' }
  setCachedStorefrontResolution(cacheKey, res)
  return res
}

export { invalidateStorefrontResolutionCache }

// Admin: single → default shop; multi → session's active shop, else the user's first shop.
// Super admins can act in any shop (falling back to the oldest shop) without membership.
// Returns null when the user isn't a member of that shop.
export async function resolveAdminShop(input: {
  userId: string
  activeShopId?: string | null
  superAdmin?: boolean
}): Promise<AdminTenant | null> {
  let shop: Shop | null
  if (!isMultiTenant) {
    shop = await ensureDefaultShop()
  } else {
    const shopId = input.activeShopId ?? (await getFirstMembership(input.userId))?.organizationId
    shop = shopId ? await getShopById(shopId) : input.superAdmin ? await getFirstShop() : null
  }
  if (!shop) return null
  const access = await getTenantAccess(shop)
  if (!access.active) return null

  if (input.superAdmin) {
    return { shop, role: 'owner', tenantRole: 'owner', superAdmin: true, tenantExpiresAt: access.expiresAt }
  }

  const member = await getMembership(shop.id, input.userId)
  return member
    ? {
        shop,
        role: member.role,
        tenantRole: member.tenantRole,
        superAdmin: false,
        tenantExpiresAt: access.expiresAt,
      }
    : null
}
