import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { activeTenantCondition, shops, tenants, user as userTable } from '@shopnex/core/schema'
import { adminAuditLogs } from '@shopnex/tenancy/schema'
import { getShopById, tenantService, TenantError, type AdminTenant } from '@shopnex/tenancy'
import { platformImpersonationGrants, session as sessionTable } from './auth.schema'
import { isSuperAdmin } from './roles'

export const IMPERSONATION_COOKIE = 'shopnex.platform-impersonation'
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
interface ActorSession {
  session: { id: string; expiresAt: Date }
  user: { id: string; role?: string | null }
}
type Grant = typeof platformImpersonationGrants.$inferSelect

export function impersonationToken(headers: Headers) {
  const entry = headers
    .get('cookie')
    ?.split(';')
    .find((part) => part.trim().startsWith(`${IMPERSONATION_COOKIE}=`))
  return entry === undefined ? null : entry.trim().slice(IMPERSONATION_COOKIE.length + 1)
}

/** Strips the shop-scoped impersonation marker so Platform Console requests on the same host are never downgraded. */
export function withoutImpersonationCookie(headers: Headers) {
  const cookie = headers.get('cookie')
  if (!cookie?.includes(IMPERSONATION_COOKIE)) return headers
  const filtered = cookie
    .split(';')
    .filter((part) => !part.trim().startsWith(`${IMPERSONATION_COOKIE}=`))
    .join(';')
    .trim()
  const next = new Headers(headers)
  if (filtered) next.set('cookie', filtered)
  else next.delete('cookie')
  return next
}

export function requireImpersonationOrigin(headers: Headers, app: 'platform' | 'admin') {
  const configured = app === 'platform' ? process.env.PLATFORM_URL : process.env.APP_URL
  if (!configured) throw new TenantError('CONFLICT', `Configure the ${app} public URL first`)
  const origin = new URL(configured).origin
  if (headers.get('origin') !== origin) throw new TenantError('FORBIDDEN', 'Invalid impersonation origin')
  return origin
}

async function audit(conn: Conn, grant: Grant, action: string, reason?: string) {
  await conn.insert(adminAuditLogs).values({
    id: randomUUID(),
    actorUserId: grant.actorUserId,
    tenantId: grant.tenantId,
    shopId: grant.shopId,
    action: `impersonation.${action}`,
    resourceType: 'impersonation',
    resourceId: grant.id,
    metadataJson: { sourceApp: grant.sourceApp, ...(reason ? { reason } : {}) },
  })
}

async function activeTarget(conn: Conn, tenantId: string, shopId: string) {
  const [target] = await conn
    .select({ id: shops.id, expiresAt: tenants.expiresAt })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(and(eq(shops.id, shopId), eq(shops.tenantId, tenantId), activeTenantCondition()))
  return target ?? null
}

export async function createImpersonation(
  actor: ActorSession,
  headers: Headers,
  input: { tenantId: string; shopId: string },
) {
  const sourceOrigin = requireImpersonationOrigin(headers, 'platform')
  if (impersonationToken(headers) !== null || !isSuperAdmin(actor.user))
    throw new TenantError('FORBIDDEN', 'Platform session required')
  const token = secret()
  return db.transaction(async (tx) => {
    await tenantService.requirePlatformAdmin(actor.user.id, tx)
    if (!(await activeTarget(tx, input.tenantId, input.shopId)))
      throw new TenantError('NOT_FOUND', 'Active tenant shop not found')
    const [grant] = await tx
      .insert(platformImpersonationGrants)
      .values({
        id: randomUUID(),
        tokenHash: hash(token),
        actorUserId: actor.user.id,
        sourceSessionId: actor.session.id,
        ...input,
        sourceOrigin,
        expiresAt: new Date(Math.min(Date.now() + 60_000, actor.session.expiresAt.getTime())),
      })
      .returning()
    if (!grant) throw new Error('Impersonation grant was not created')
    await audit(tx, grant, 'create')
    return { id: grant.id, token, expiresAt: grant.expiresAt }
  })
}

async function activeSourceActor(conn: Conn, grant: Pick<Grant, 'actorUserId' | 'sourceSessionId'>) {
  const [row] = await conn
    .select({ session: sessionTable, user: userTable })
    .from(sessionTable)
    .innerJoin(userTable, eq(userTable.id, sessionTable.userId))
    .where(
      and(
        eq(sessionTable.id, grant.sourceSessionId),
        eq(userTable.id, grant.actorUserId),
        gt(sessionTable.expiresAt, new Date()),
      ),
    )
  if (!row || row.user.banned || row.user.mustChangePassword || !isSuperAdmin(row.user)) return null
  return row
}

export async function consumeImpersonation(actor: ActorSession | null, headers: Headers, token: string) {
  // A failed attempt must commit its audit while leaving a valid grant available to its owner.
  const result = await db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(platformImpersonationGrants)
      .where(eq(platformImpersonationGrants.tokenHash, hash(token)))
      .for('update')
    if (!grant) {
      if (actor) {
        await tx.insert(adminAuditLogs).values({
          id: randomUUID(),
          actorUserId: actor.user.id,
          action: 'impersonation.failure',
          resourceType: 'impersonation',
          resourceId: 'unknown',
          metadataJson: { reason: 'unknown_credential' },
        })
      }
      return null
    }
    let reason: string | null = null
    const source = await activeSourceActor(tx, grant)
    try {
      requireImpersonationOrigin(headers, 'admin')
      await tenantService.requirePlatformAdmin(grant.actorUserId, tx)
    } catch (error) {
      if (!(error instanceof TenantError)) throw error
      reason = 'invalid_origin_or_actor'
    }
    if (!source) reason ??= 'invalid_origin_or_actor'
    if (
      (actor && (grant.actorUserId !== actor.user.id || grant.sourceSessionId !== actor.session.id)) ||
      grant.sourceApp !== 'platform' ||
      grant.sourceOrigin !== (process.env.PLATFORM_URL ? new URL(process.env.PLATFORM_URL).origin : null)
    )
      reason = 'source_mismatch'
    if (grant.consumedAt || grant.revokedAt || grant.expiresAt.getTime() <= Date.now()) reason = 'expired_or_used'
    if (!(await activeTarget(tx, grant.tenantId, grant.shopId))) reason = 'inactive_target'
    if (reason || !source) {
      await audit(tx, grant, 'failure', reason ?? 'invalid_origin_or_actor')
      return null
    }
    const sessionToken = secret()
    const sessionExpiresAt = new Date(Math.min(Date.now() + 15 * 60_000, source.session.expiresAt.getTime()))
    await tx
      .update(platformImpersonationGrants)
      .set({
        consumedAt: new Date(),
        sessionTokenHash: hash(sessionToken),
        sessionExpiresAt,
      })
      .where(eq(platformImpersonationGrants.id, grant.id))
    await audit(tx, grant, 'success')
    return { sessionToken, expiresAt: sessionExpiresAt, shopId: grant.shopId }
  })
  if (!result) throw new TenantError('FORBIDDEN', 'Invalid or expired impersonation credential')
  return result
}

export async function resolveImpersonation(actor: ActorSession | null, token: string) {
  if (!token) return null
  const [grant] = await db
    .select()
    .from(platformImpersonationGrants)
    .where(
      and(
        eq(platformImpersonationGrants.sessionTokenHash, hash(token)),
        isNull(platformImpersonationGrants.revokedAt),
        gt(platformImpersonationGrants.sessionExpiresAt, new Date()),
      ),
    )
  if (!grant?.sessionExpiresAt) return null
  if (actor && (actor.user.id !== grant.actorUserId || actor.session.id !== grant.sourceSessionId)) return null
  const source = await activeSourceActor(db, grant)
  if (!source || !(await activeTarget(db, grant.tenantId, grant.shopId))) return null
  return {
    impersonation: { id: grant.id, tenantId: grant.tenantId, shopId: grant.shopId, expiresAt: grant.sessionExpiresAt },
    session: source.session,
    user: source.user,
  }
}

export async function revokeImpersonation(actor: ActorSession, id: string) {
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(platformImpersonationGrants)
      .where(and(eq(platformImpersonationGrants.id, id), eq(platformImpersonationGrants.actorUserId, actor.user.id)))
      .for('update')
    if (!grant) throw new TenantError('NOT_FOUND', 'Impersonation not found')
    if (!grant.revokedAt) {
      await tx
        .update(platformImpersonationGrants)
        .set({ revokedAt: new Date() })
        .where(eq(platformImpersonationGrants.id, id))
      await audit(tx, grant, 'exit')
    }
    return { ok: true }
  })
}

export async function resolveImpersonatedShop(input: {
  shopId: string
  tenantId: string
}): Promise<AdminTenant | null> {
  const shop = await getShopById(input.shopId)
  const target = shop?.tenantId === input.tenantId ? await activeTarget(db, input.tenantId, input.shopId) : null
  if (!shop || !target) return null
  return { shop, role: 'owner', tenantRole: null, superAdmin: false, tenantExpiresAt: target.expiresAt }
}

export async function revokeCurrentImpersonation(actor: ActorSession | null, token: string) {
  if (!token) return
  const [grant] = await db
    .select({
      id: platformImpersonationGrants.id,
      actorUserId: platformImpersonationGrants.actorUserId,
      sourceSessionId: platformImpersonationGrants.sourceSessionId,
    })
    .from(platformImpersonationGrants)
    .where(eq(platformImpersonationGrants.sessionTokenHash, hash(token)))
  if (!grant) return
  if (actor && (actor.user.id !== grant.actorUserId || actor.session.id !== grant.sourceSessionId)) return
  await revokeImpersonation(
    actor ?? {
      user: { id: grant.actorUserId, role: 'superadmin' },
      session: { id: grant.sourceSessionId, expiresAt: new Date(Date.now() + 60_000) },
    },
    grant.id,
  )
}
