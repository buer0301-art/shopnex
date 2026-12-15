import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { shops, tenants } from '@shopnex/core/schema'
import { adminAuditLogs } from '@shopnex/tenancy/schema'
import { getShopById, tenantService, TenantError, type AdminTenant } from '@shopnex/tenancy'
import { platformImpersonationGrants } from './auth.schema'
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
    .select({ id: shops.id })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(and(eq(shops.id, shopId), eq(shops.tenantId, tenantId), eq(tenants.status, 'active')))
  return !!target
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

export async function consumeImpersonation(actor: ActorSession, headers: Headers, token: string) {
  // A failed attempt must commit its audit while leaving a valid grant available to its owner.
  const result = await db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(platformImpersonationGrants)
      .where(eq(platformImpersonationGrants.tokenHash, hash(token)))
      .for('update')
    if (!grant) {
      await tx.insert(adminAuditLogs).values({
        id: randomUUID(), actorUserId: actor.user.id, action: 'impersonation.failure',
        resourceType: 'impersonation', resourceId: 'unknown', metadataJson: { reason: 'unknown_credential' },
      })
      return null
    }
    let reason: string | null = null
    try {
      requireImpersonationOrigin(headers, 'admin')
      await tenantService.requirePlatformAdmin(actor.user.id, tx)
    } catch (error) {
      if (!(error instanceof TenantError)) throw error
      reason = 'invalid_origin_or_actor'
    }
    if (
      grant.actorUserId !== actor.user.id ||
      grant.sourceSessionId !== actor.session.id ||
      grant.sourceApp !== 'platform' ||
      grant.sourceOrigin !== (process.env.PLATFORM_URL ? new URL(process.env.PLATFORM_URL).origin : null)
    )
      reason = 'source_mismatch'
    if (grant.consumedAt || grant.revokedAt || grant.expiresAt.getTime() <= Date.now()) reason = 'expired_or_used'
    if (!(await activeTarget(tx, grant.tenantId, grant.shopId))) reason = 'inactive_target'
    if (reason) {
      await audit(tx, grant, 'failure', reason)
      return null
    }
    const sessionToken = secret()
    const sessionExpiresAt = new Date(Math.min(Date.now() + 15 * 60_000, actor.session.expiresAt.getTime()))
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

export async function resolveImpersonation(actor: ActorSession, token: string) {
  if (!isSuperAdmin(actor.user)) return null
  const [grant] = await db
    .select()
    .from(platformImpersonationGrants)
    .where(
      and(
        eq(platformImpersonationGrants.sessionTokenHash, hash(token)),
        eq(platformImpersonationGrants.actorUserId, actor.user.id),
        eq(platformImpersonationGrants.sourceSessionId, actor.session.id),
        isNull(platformImpersonationGrants.revokedAt),
        gt(platformImpersonationGrants.sessionExpiresAt, new Date()),
      ),
    )
  if (!grant?.sessionExpiresAt || !(await activeTarget(db, grant.tenantId, grant.shopId))) return null
  return { id: grant.id, tenantId: grant.tenantId, shopId: grant.shopId, expiresAt: grant.sessionExpiresAt }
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
  if (shop?.tenantId !== input.tenantId || !(await activeTarget(db, input.tenantId, input.shopId))) return null
  return { shop, role: 'owner', tenantRole: null, superAdmin: false }
}

export async function revokeCurrentImpersonation(actor: ActorSession, token: string) {
  const [grant] = await db
    .select({ id: platformImpersonationGrants.id })
    .from(platformImpersonationGrants)
    .where(
      and(
        eq(platformImpersonationGrants.sessionTokenHash, hash(token)),
        eq(platformImpersonationGrants.sourceSessionId, actor.session.id),
        eq(platformImpersonationGrants.actorUserId, actor.user.id),
      ),
    )
  if (grant) await revokeImpersonation(actor, grant.id)
}
