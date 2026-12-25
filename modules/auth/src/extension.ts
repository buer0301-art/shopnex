import { APIError } from 'better-auth/api'
import { and, asc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { activeTenantCondition, shops, tenants, user as userTable, type Shop } from '@shopnex/core/schema'
import { db } from '@shopnex/db'
import { defineError } from '@shopnex/kit'
import { isMultiTenant, resolveAdminShop, withStorefrontUrl, type ShopRole } from '@shopnex/tenancy'
import { shopMembers, tenantMembers } from '@shopnex/tenancy/schema'
import { session as sessionTable } from './auth.schema'
import { isSuperAdmin } from './roles'
import { clientIpHeaders } from './signup-limit'

export const EXTENSION_TOKEN_HEADER = 'x-extension-token'
export const EXTENSION_SHOP_HEADER = 'x-shop-id'

export interface ExtensionResolvedSession {
  session: typeof sessionTable.$inferSelect & {
    platformImpersonation: null
    requestedShopId: string | null
  }
  user: typeof userTable.$inferSelect
}

export interface EmailSignInApi {
  signInEmail(args: {
    body: { email: string; password: string }
    headers: Headers
  }): Promise<{ token: string }>
}

export const ExtensionAuthError = defineError('ExtensionAuthError', {
  INVALID_CREDENTIALS: 'UNAUTHORIZED',
  ACCOUNT_BANNED: 'FORBIDDEN',
  PASSWORD_CHANGE_REQUIRED: 'FORBIDDEN',
})

export interface ExtensionShopSummary {
  id: string
  name: string
  slug: string
  subdomain: string
  currency: string
  language: string
  status: Shop['status']
  storefrontUrl: string | null
  tenantId: string
  tenantName: string
  role: ShopRole
}

function isUserBanned(account: { banned?: boolean | null; banExpires?: Date | null }, now = new Date()): boolean {
  if (!account.banned) return false
  return !account.banExpires || account.banExpires.getTime() > now.getTime()
}

export function hasExtensionTokenHeader(headers: Headers): boolean {
  return headers.has(EXTENSION_TOKEN_HEADER)
}

export function extensionToken(headers: Headers): string | null {
  const raw = headers.get(EXTENSION_TOKEN_HEADER)?.trim() ?? ''
  return raw.length > 0 ? raw : null
}

function forwardSignInHeaders(source: Headers): Headers {
  const forwarded = new Headers()
  const ua = source.get('user-agent')
  if (ua) forwarded.set('user-agent', ua)
  const xff = source.get('x-forwarded-for')
  if (xff) forwarded.set('x-forwarded-for', xff)
  if (process.env.CLIENT_IP_HEADER) {
    for (const name of clientIpHeaders()) {
      const val = source.get(name)
      if (val) forwarded.set(name, val)
    }
  }
  return forwarded
}

export async function resolveExtensionSession(headers: Headers): Promise<ExtensionResolvedSession | null> {
  const token = extensionToken(headers)
  if (!token) return null
  const now = new Date()
  const [row] = await db
    .select({ session: sessionTable, user: userTable })
    .from(sessionTable)
    .innerJoin(userTable, eq(userTable.id, sessionTable.userId))
    .where(and(eq(sessionTable.token, token), gt(sessionTable.expiresAt, now)))
    .limit(1)
  if (!row || isUserBanned(row.user, now)) return null

  const hasShopHeader = headers.has(EXTENSION_SHOP_HEADER)
  const requestedShopId = hasShopHeader ? (headers.get(EXTENSION_SHOP_HEADER)?.trim() ?? '') : null

  return {
    session: {
      ...row.session,
      platformImpersonation: null,
      requestedShopId,
    },
    user: row.user,
  }
}

export async function listExtensionShops(actor: { id: string; role?: string | null }): Promise<ExtensionShopSummary[]> {
  if (!isMultiTenant) {
    const resolved = await resolveAdminShop({ userId: actor.id, superAdmin: isSuperAdmin(actor) })
    if (!resolved) return []
    const [tenant] = await db
      .select({ name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, resolved.shop.tenantId))
      .limit(1)
    const hydrated = await withStorefrontUrl(resolved.shop)
    return [
      {
        id: hydrated.id,
        name: hydrated.name,
        slug: hydrated.slug,
        subdomain: hydrated.subdomain,
        currency: hydrated.currency,
        language: hydrated.language,
        status: hydrated.status,
        storefrontUrl: hydrated.storefrontUrl,
        tenantId: hydrated.tenantId,
        tenantName: tenant?.name ?? 'Default',
        role: resolved.role,
      },
    ]
  }

  const hasAccess = or(inArray(tenantMembers.role, ['owner', 'admin']), isNotNull(shopMembers.id))
  const rows = await db
    .select({
      shop: shops,
      tenantName: tenants.name,
      role: sql<ShopRole>`case when ${tenantMembers.role} = 'owner' or ${shopMembers.role} = 'owner' then 'owner'
        when ${tenantMembers.role} = 'admin' then 'admin' else ${shopMembers.role} end`,
    })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .innerJoin(tenantMembers, and(eq(tenantMembers.tenantId, shops.tenantId), eq(tenantMembers.userId, actor.id)))
    .leftJoin(shopMembers, and(eq(shopMembers.organizationId, shops.id), eq(shopMembers.userId, actor.id)))
    .where(and(activeTenantCondition(), hasAccess))
    .orderBy(asc(tenants.name), asc(shops.name), asc(shops.id))
    .limit(100)

  return Promise.all(
    rows.map(async (row) => {
      const hydrated = await withStorefrontUrl(row.shop)
      return {
        id: hydrated.id,
        name: hydrated.name,
        slug: hydrated.slug,
        subdomain: hydrated.subdomain,
        currency: hydrated.currency,
        language: hydrated.language,
        status: hydrated.status,
        storefrontUrl: hydrated.storefrontUrl,
        tenantId: hydrated.tenantId,
        tenantName: row.tenantName,
        role: row.role,
      }
    }),
  )
}

export async function signInExtensionWith(
  authApi: EmailSignInApi,
  input: { email: string; password: string },
  requestHeaders: Headers,
) {
  let signedIn: { token: string }
  try {
    signedIn = await authApi.signInEmail({
      body: { email: input.email, password: input.password },
      headers: forwardSignInHeaders(requestHeaders),
    })
  } catch (error) {
    if (error instanceof APIError) {
      const msg = error.message.toLowerCase()
      if (msg.includes('ban')) {
        throw new ExtensionAuthError('ACCOUNT_BANNED', 'This account has been suspended')
      }
    }
    throw new ExtensionAuthError('INVALID_CREDENTIALS', 'Invalid email or password')
  }

  const [row] = await db
    .select({ session: sessionTable, user: userTable })
    .from(sessionTable)
    .innerJoin(userTable, eq(userTable.id, sessionTable.userId))
    .where(eq(sessionTable.token, signedIn.token))
    .limit(1)

  if (!row) {
    throw new ExtensionAuthError('INVALID_CREDENTIALS', 'Invalid email or password')
  }

  if (isUserBanned(row.user)) {
    await db.delete(sessionTable).where(eq(sessionTable.id, row.session.id))
    throw new ExtensionAuthError('ACCOUNT_BANNED', 'This account has been suspended')
  }

  if (row.user.mustChangePassword) {
    await db.delete(sessionTable).where(eq(sessionTable.id, row.session.id))
    throw new ExtensionAuthError('PASSWORD_CHANGE_REQUIRED', 'Change your temporary password in the admin first')
  }

  const availableShops = await listExtensionShops(row.user)
  return {
    token: signedIn.token,
    expiresAt: row.session.expiresAt,
    user: {
      id: row.user.id,
      name: row.user.name,
      email: row.user.email,
      image: row.user.image ?? null,
    },
    shops: availableShops,
  }
}

export async function revokeExtensionSession(headers: Headers): Promise<{ ok: boolean }> {
  const token = extensionToken(headers)
  if (!token) return { ok: false }
  const deleted = await db
    .delete(sessionTable)
    .where(eq(sessionTable.token, token))
    .returning({ id: sessionTable.id })
  return { ok: deleted.length > 0 }
}
