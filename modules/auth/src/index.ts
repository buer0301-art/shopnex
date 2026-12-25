import { betterAuth, type BetterAuthOptions, type GenericEndpointContext } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin, oneTap, organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, userAc } from 'better-auth/plugins/admin/access'
import { db } from '@shopnex/db'
import { and, eq, inArray } from 'drizzle-orm'
import { sessionSecret } from '@shopnex/db/secrets'
import { canActInShop, hasShopTenantMembership, isMultiTenant, isOpenSignup, resolveAdminShop } from '@shopnex/tenancy'
import { platformImpersonation } from './impersonation-plugin'
import {
  EXTENSION_SHOP_HEADER,
  EXTENSION_TOKEN_HEADER,
  ExtensionAuthError,
  hasExtensionTokenHeader,
  listExtensionShops,
  resolveExtensionSession,
  revokeExtensionSession,
  signInExtensionWith,
} from './extension'
import {
  impersonationToken,
  resolveImpersonation,
  resolveImpersonatedShop,
  withoutImpersonationCookie,
} from './impersonation'
import { isSuperAdmin } from './roles'
import type { SocialProvider } from './providers'
import { account, session, verification } from './auth.schema'
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx } from 'better-auth/api'
import { assertSignUpAllowed, assertSignUpMatchesIntent, createShopForNewAccount } from './sign-up-policy'
import { INTENT_HEADER, isSignInIntent, type SignInIntent } from './intent'
import { SIGNUP_LIMIT_MESSAGE, checkSignupRate, clientIpHeaders } from './signup-limit'
import { SUPER_ADMIN_ROLE } from './roles'
import { shopInvitations, shopMembers, tenantMembers } from '@shopnex/tenancy/schema'
import { activeTenantCondition, shops as shopsTable, tenants, user as userTable } from '@shopnex/core/schema'

// A provider is enabled only when both its credentials are set. disableImplicitSignUp: a first-time visitor gets an
// account only when the page says so (requestSignUp), so the login page never creates one by accident.
// OAuth callback URL to register: {APP_URL}/api/auth/callback/{provider}
// Platform access control: superadmin gets every admin-plugin permission, regular users none
const ac = createAccessControl(defaultStatements)

const socialProviders = {
  ...(process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET && {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        disableImplicitSignUp: true,
      },
    }),
  ...(process.env.GITHUB_CLIENT_ID &&
    process.env.GITHUB_CLIENT_SECRET && {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        disableImplicitSignUp: true,
      },
    }),
} satisfies BetterAuthOptions['socialProviders']

// Public by design (it is in every Google sign-in URL); the browser needs it to show the One Tap prompt
export const googleClientId =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? process.env.GOOGLE_CLIENT_ID : null

export const enabledSocialProviders = Object.keys(socialProviders) as SocialProvider[]

// The public origin. Left out when APP_URL is unset or empty (a docker compose variable that is not set is an empty
// string): Better Auth then reads the old BETTER_AUTH_URL itself, or works it out from the request.
// Session cookies are strictly host-only (no crossSubDomainCookies) so tenant storefront subdomains never receive them.
const baseURL = process.env.APP_URL

// What the page said it was doing: One Tap sends headers, the redirect flow carries the same in its OAuth state
async function requestedIntent(ctx: { request?: Request; headers?: Headers } | null) {
  const headers = ctx?.request?.headers ?? ctx?.headers
  const fromHeader = headers?.get(INTENT_HEADER)
  if (isSignInIntent(fromHeader)) return { kind: fromHeader }
  const state = await getOAuthState<{ intent?: unknown }>().catch(() => null)
  const kind: SignInIntent | undefined = isSignInIntent(state?.intent) ? state.intent : undefined
  return { kind }
}

// Only these reads are public. The full organization response would expose legacy invitations.
const OPEN_ORGANIZATION_ROUTES = new Set([
  '/organization/list-members',
  '/organization/get-active-member',
  '/organization/get-active-member-role',
  '/organization/get-organization',
  '/organization/list',
  '/organization/check-slug',
  '/organization/has-permission',
])

const ORGANIZATION_SHOP_ROUTES = new Set([
  '/organization/list-members',
  '/organization/get-active-member',
  '/organization/get-active-member-role',
  '/organization/get-organization',
  '/organization/has-permission',
])

const ORGANIZATION_SLUG_ROUTES = new Set([
  '/organization/get-organization',
  '/organization/list-members',
  '/organization/get-active-member-role',
])

async function requireTenantMember(shopId: string, userId: string) {
  if (!(await hasShopTenantMembership(shopId, userId)))
    throw new APIError('FORBIDDEN', { message: 'Active tenant membership required' })
}

async function requireOrganizationShopAccess(ctx: GenericEndpointContext) {
  const session = await getSessionFromCtx(ctx)
  if (!session) return
  // Match each plugin route's target source so ignored parameters cannot bypass the tenant check.
  const input = (ctx.path === '/organization/has-permission' ? ctx.body : ctx.query) as
    Record<string, unknown> | undefined
  let shopId: unknown = session.session.activeOrganizationId
  if (ctx.path !== '/organization/get-active-member' && input?.organizationId) shopId = input.organizationId
  const slug = input?.organizationSlug
  let target = typeof shopId === 'string' ? shopId : null
  if (ORGANIZATION_SLUG_ROUTES.has(ctx.path) && typeof slug === 'string' && slug) {
    const [shop] = await db.select({ id: shopsTable.id }).from(shopsTable).where(eq(shopsTable.slug, slug))
    target = shop?.id ?? null
  }
  if (target && !(await canActInShop({ userId: session.user.id, shopId: target, superAdmin: false })))
    throw new APIError('FORBIDDEN', { message: 'Shop access denied' })
}

const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  '/get-session',
  '/sign-out',
  '/change-password',
  '/sign-in/email',
  '/sign-up/email',
  '/one-tap/callback',
  '/platform-impersonation/stop',
])

async function requirePasswordChanged(ctx: GenericEndpointContext) {
  if (PASSWORD_CHANGE_ALLOWED_PATHS.has(ctx.path) || ctx.path.startsWith('/callback/')) return
  const current = await getSessionFromCtx(ctx)
  if (current?.user.mustChangePassword === true)
    throw new APIError('FORBIDDEN', {
      message: 'Change your temporary password first',
      code: 'PASSWORD_CHANGE_REQUIRED',
    })
}

async function preparePasswordChange(ctx: GenericEndpointContext) {
  const current = await getSessionFromCtx(ctx)
  if (current?.user.mustChangePassword !== true) return
  const body = ctx.body as Record<string, unknown>
  if (body.currentPassword === body.newPassword) throw new APIError('BAD_REQUEST', { message: 'Choose a new password' })
  body.revokeOtherSessions = true
}

export const auth = betterAuth({
  basePath: '/api/auth',
  secret: sessionSecret(),
  ...(baseURL && { baseURL }),
  trustedOrigins: [process.env.APP_URL, process.env.PLATFORM_URL].filter((url): url is string => !!url),
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: userTable,
      session,
      account,
      verification,
      shops: shopsTable,
      shopMembers: shopMembers,
      shopInvitations: shopInvitations,
    },
  }),
  emailAndPassword: { enabled: true },
  user: {
    additionalFields: {
      mustChangePassword: { type: 'boolean', defaultValue: false, input: false },
      adminLocale: { type: ['en', 'zh-CN'], required: false, input: false },
    },
  },
  // Better Auth limits sign-in and sign-up requests per address (on in production). CLIENT_IP_HEADER says which header
  // carries the address (cf-connecting-ip behind Cloudflare); open sign-up's hourly caps are in the hook below.
  advanced: {
    ...(process.env.CLIENT_IP_HEADER && { ipAddress: { ipAddressHeaders: clientIpHeaders() } }),
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const headers = ctx.request?.headers ?? ctx.headers
      if (
        headers &&
        impersonationToken(headers) !== null &&
        ctx.path !== '/get-session' &&
        ctx.path !== '/platform-impersonation/stop' &&
        ctx.path !== '/platform-impersonation/consume'
      )
        throw new APIError('FORBIDDEN', { message: 'Exit Platform impersonation first' })
      // Block direct HTTP access to Better Auth's raw admin plugin routes; all platform actions run through audited RPC.
      if (ctx.request && ctx.path.startsWith('/admin/'))
        throw new APIError('FORBIDDEN', { message: 'This is done from Platform' })
      if (ctx.request) await requirePasswordChanged(ctx)
      if (ctx.path === '/change-password') await preparePasswordChange(ctx)
      // Staff and shops are managed through ShopNex's own API (@shopnex/tenancy), not the organization plugin's routes
      // (see OPEN_ORGANIZATION_ROUTES). Server code that calls auth.api directly has no request and is not affected.
      if (ctx.request && ctx.path.startsWith('/organization/') && !OPEN_ORGANIZATION_ROUTES.has(ctx.path))
        throw new APIError('FORBIDDEN', { message: 'This is done from the admin' })
      if (ORGANIZATION_SHOP_ROUTES.has(ctx.path)) await requireOrganizationShopAccess(ctx)
      // Open sign-up: the per address cap (signup-limit.ts). Server calls have no request and are not counted.
      if (isOpenSignup && ctx.path === '/sign-up/email' && ctx.request && !checkSignupRate(ctx.request.headers).ok)
        throw new APIError('TOO_MANY_REQUESTS', { message: SIGNUP_LIMIT_MESSAGE })
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === '/change-password' && ctx.context.returned && !(ctx.context.returned instanceof APIError)) {
        const current = await getSessionFromCtx(ctx)
        if (current)
          await db.update(userTable).set({ mustChangePassword: false }).where(eq(userTable.id, current.user.id))
      }
      if (ctx.path !== '/organization/list' || !Array.isArray(ctx.context.returned)) return
      const session = await getSessionFromCtx(ctx)
      if (!session) return
      const organizations = ctx.context.returned as { id: string }[]
      const allowed = await db
        .select({ id: shopsTable.id })
        .from(shopsTable)
        .innerJoin(tenants, eq(tenants.id, shopsTable.tenantId))
        .innerJoin(tenantMembers, eq(tenantMembers.tenantId, shopsTable.tenantId))
        .where(
          and(
            inArray(
              shopsTable.id,
              organizations.map((shop) => shop.id),
            ),
            activeTenantCondition(),
            eq(tenantMembers.userId, session.user.id),
          ),
        )
      const ids = new Set(allowed.map((shop) => shop.id))
      return ctx.json(organizations.filter((shop) => ids.has(shop.id)))
    }),
  },
  socialProviders,
  databaseHooks: {
    user: {
      create: {
        before: async (_user, ctx) => {
          assertSignUpMatchesIntent(await requestedIntent(ctx))
          assertSignUpAllowed()
        },
        after: async (user) => createShopForNewAccount(user),
      },
    },
  },
  plugins: [
    platformImpersonation(),
    // Google One Tap: the prompt on the login and sign-up pages posts Google's ID token to /one-tap/callback. Goes
    // through the same user hooks as every other sign-up (open sign-up policy, shop creation). Always
    // registered (a conditional entry would lose the plugin types); without Google credentials the callback just fails.
    oneTap(),
    // Staff only: customers are not users here (@shopnex/customers has their own codes and sessions), and there is no
    // bearer or emailOTP plugin, so no token or code a customer holds can become a staff session
    // Platform role on the user: 'superadmin' can access every shop (plus ban/impersonate users)
    admin({
      ac,
      roles: {
        [SUPER_ADMIN_ROLE]: ac.newRole(adminAc.statements),
        user: ac.newRole(userAc.statements),
      },
      adminRoles: [SUPER_ADMIN_ROLE],
      defaultRole: 'user',
    }),
    // Shops = organizations: membership, roles, active shop on the session
    organization({
      allowUserToCreateOrganization: isMultiTenant,
      organizationHooks: {
        beforeAddMember: async ({ member }) => requireTenantMember(member.organizationId, member.userId),
      },
      schema: {
        organization: { modelName: 'shops' },
        member: { modelName: 'shopMembers' },
        invitation: { modelName: 'shopInvitations' },
      },
    }),
  ],
})

export type Auth = typeof auth

/** Platform Console session lookup: ignores any shop-scoped impersonation marker cookie on the same host. */
export async function getPlatformSession(headers: Headers) {
  return auth.api.getSession({ headers: withoutImpersonationCookie(headers) })
}

export interface PlatformImpersonationMarker {
  id: string
  tenantId: string
  shopId: string
  expiresAt: Date
}

type RawSessionPayload = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>

export interface AdminSession {
  session: Omit<RawSessionPayload['session'], 'activeOrganizationId' | 'ipAddress' | 'userAgent'> & {
    activeOrganizationId?: string | null
    ipAddress?: string | null
    userAgent?: string | null
    platformImpersonation: PlatformImpersonationMarker | null
    requestedShopId?: string | null
  }
  user: Omit<
    RawSessionPayload['user'],
    'image' | 'role' | 'banned' | 'banReason' | 'banExpires' | 'adminLocale'
  > & {
    image?: string | null
    role?: string | null
    banned?: boolean | null
    banReason?: string | null
    banExpires?: Date | null
    adminLocale?: string | null
  }
}

// The marker is checked server-side on every request. An invalid marker never falls back to platform privileges.
export async function getAdminSession(headers: Headers): Promise<AdminSession | null> {
  if (hasExtensionTokenHeader(headers)) {
    return resolveExtensionSession(headers)
  }
  const current = await auth.api.getSession({ headers })
  const token = impersonationToken(headers)
  if (token === null) {
    if (!current) return null
    return {
      session: {
        ...current.session,
        platformImpersonation: null,
      },
      user: current.user,
    }
  }
  const resolved = await resolveImpersonation(current, token)
  if (!resolved) return null
  const baseSession = current?.session ?? resolved.session
  const baseUser = current?.user ?? resolved.user
  return {
    session: {
      ...baseSession,
      platformImpersonation: resolved.impersonation,
      activeOrganizationId: resolved.impersonation.shopId,
    },
    user: { ...baseUser, role: 'user' },
  }
}

export async function resolveAdminSessionShop(current: AdminSession) {
  if (current.user.mustChangePassword) return null
  if (current.session.platformImpersonation) return resolveImpersonatedShop(current.session.platformImpersonation)
  const requested = current.session.requestedShopId
  if (requested !== undefined && requested !== null) {
    if (!requested) return null
    const resolved = await resolveAdminShop({
      userId: current.user.id,
      activeShopId: requested,
      superAdmin: !isMultiTenant && isSuperAdmin(current.user),
    })
    return resolved?.shop.id === requested ? resolved : null
  }
  return resolveAdminShop({
    userId: current.user.id,
    activeShopId: current.session.activeOrganizationId,
    superAdmin: !isMultiTenant && isSuperAdmin(current.user),
  })
}

export function signInExtension(input: { email: string; password: string }, headers: Headers) {
  return signInExtensionWith(auth.api, input, headers)
}

export type Session = typeof auth.$Infer.Session
export type { SocialProvider } from './providers'
export { SUPER_ADMIN_ROLE, isSuperAdmin } from './roles'
export { withSignUpAllowed } from './sign-up-policy'
export { withoutImpersonationCookie } from './impersonation'
export { setActiveShop } from './active-shop'
export { rateLeft, takeRate } from './rate-limit'
export { clientIp } from './signup-limit'
export { createTenant, addDirectMember } from './tenant-provisioning'
export { resetUserPassword, resetStaffPassword, setUserBanned } from './platform-users'
export { createImpersonation, revokeImpersonation, requireImpersonationOrigin, impersonationToken } from './impersonation'
export { getAdminPreferences, updateAdminPreferences } from './preferences'
export {
  EXTENSION_SHOP_HEADER,
  EXTENSION_TOKEN_HEADER,
  ExtensionAuthError,
  listExtensionShops,
  revokeExtensionSession,
}
