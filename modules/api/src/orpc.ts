import { configureRpc, createProcedures } from '@shopnex/rpc'
import { ORPCError } from '@orpc/server'
import { appService } from '@shopnex/apps'
import { getAdminSession, resolveAdminSessionShop } from '@shopnex/auth'
import { hasScope } from '@shopnex/core/scopes'
import { cloudflareCache, resolveApiToken } from '@shopnex/tenancy'

export { createContext, type Context } from '@shopnex/rpc'

export function tagsForShopMutation(shopId: string, routePath: string, rpcPath: readonly string[]): string[] {
  const tags = cloudflareCache.shopCacheTags(shopId)
  const group = rpcPath[0] === 'admin' ? (rpcPath[1] ?? '') : (rpcPath[0] ?? '')

  // Editor draft autosaves & preview token generation do not change the live published storefront
  if (
    routePath.includes('/draft') ||
    routePath.endsWith('/preview') ||
    rpcPath.includes('saveDraft') ||
    rpcPath.includes('preview')
  ) {
    return []
  }

  if (
    routePath.startsWith('/admin/products') ||
    routePath.startsWith('/admin/collections') ||
    routePath.startsWith('/admin/channels') ||
    routePath.startsWith('/admin/discounts') ||
    routePath.startsWith('/admin/store-import') ||
    ['products', 'collections', 'channels', 'discounts', 'storeImport'].includes(group)
  ) {
    return [tags.catalog]
  }

  if (routePath.startsWith('/admin/themes') || group === 'themes') {
    return [tags.theme]
  }

  if (
    routePath.startsWith('/admin/menus') ||
    routePath.startsWith('/admin/pages') ||
    group === 'menus' ||
    group === 'pages'
  ) {
    return [tags.content]
  }

  if (
    routePath.startsWith('/admin/shop') ||
    routePath.startsWith('/admin/languages') ||
    routePath.startsWith('/admin/custom-fields') ||
    routePath.startsWith('/admin/domains') ||
    routePath.startsWith('/admin/tracking') ||
    routePath.startsWith('/admin/storefront-scripts') ||
    ['shop', 'languages', 'customFields', 'domains', 'tracking', 'storefrontScriptsApp'].includes(group)
  ) {
    if (routePath.endsWith('/ssl/check')) return []
    return [tags.shop]
  }

  return []
}

// What rpc needs to recognise a request. Registered here, once, because api is the layer that knows about logins, API
// tokens and shops: rpc itself depends on none of them, so a module below auth or tenancy can have routes too.
declare module '@shopnex/rpc' {
  interface Register {
    session: NonNullable<Awaited<ReturnType<typeof getAdminSession>>>
  }
}

configureRpc({
  session: async (headers) => {
    const session = await getAdminSession(headers)
    if (session?.user.mustChangePassword)
      throw new ORPCError('FORBIDDEN', {
        message: 'Change your temporary password first',
        data: { code: 'PASSWORD_CHANGE_REQUIRED' },
      })
    return session
  },
  adminShop: resolveAdminSessionShop,
  token: async (bearer) => (await resolveApiToken(bearer)) ?? (await appService.resolveAccessToken(bearer)),
  hasScope,
  onShopMutation: ({ shopId, routePath, rpcPath }) => {
    const tags = tagsForShopMutation(shopId, routePath, rpcPath)
    if (tags.length > 0) cloudflareCache.purgeEdgeCacheTags(tags)
  },
})

export const {
  pub,
  authed,
  admin,
  adminOrToken,
  scoped,
  paymentsApp,
  aiApp,
  carrierApp,
  shopManager,
  webhookManager,
  superAdminOnly,
} = createProcedures()
