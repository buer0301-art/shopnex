import { configureRpc, createProcedures } from '@shopnex/rpc'
import { ORPCError } from '@orpc/server'
import { appService } from '@shopnex/apps'
import { getAdminSession, resolveAdminSessionShop } from '@shopnex/auth'
import { hasScope } from '@shopnex/core/scopes'
import { resolveApiToken } from '@shopnex/tenancy'

export { createContext, type Context } from '@shopnex/rpc'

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
