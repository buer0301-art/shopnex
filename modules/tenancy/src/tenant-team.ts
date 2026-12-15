import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { shops, user } from '@shopnex/core/schema'
import { db, type Conn } from '@shopnex/db'
import { shopMembers, tenantMembers, type StaffRole } from './tenancy.schema'
import { TenantError } from './tenancy.errors'
import { requireActiveManager, recordTenantAudit } from './tenant-management'

export type StaffAccess = { shopId: string; role: StaffRole }[]

export async function listTeam(actorId: string, tenantId: string) {
  await requireActiveManager(actorId, tenantId)
  const members = await db
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: tenantMembers.role,
      // Never disclose the names or identifiers of the other tenants.
      canResetPassword: sql<boolean>`${tenantMembers.role} = 'member' and coalesce(${user.role}, 'user') <> 'superadmin'
        and not exists (select 1 from tenant_members other where other.user_id = "user".id and other.tenant_id <> ${tenantId})`,
    })
    .from(tenantMembers)
    .innerJoin(user, eq(user.id, tenantMembers.userId))
    .where(eq(tenantMembers.tenantId, tenantId))
    .orderBy(sql`case ${tenantMembers.role} when 'owner' then 0 when 'admin' then 1 else 2 end`, asc(user.name))
  const grants = await db
    .select({ userId: shopMembers.userId, shopId: shops.id, role: shopMembers.role })
    .from(shopMembers)
    .innerJoin(shops, eq(shops.id, shopMembers.organizationId))
    .where(eq(shops.tenantId, tenantId))
  const byUser = new Map<string, { shopId: string; role: string }[]>()
  for (const { userId, ...grant } of grants) {
    const list = byUser.get(userId) ?? []
    list.push(grant)
    byUser.set(userId, list)
  }
  return { members: members.map((member) => ({ ...member, access: byUser.get(member.userId) ?? [] })) }
}

// All writers first lock the tenant, then the target account. Concurrent grants to another
// tenant and password resets must re-read membership after acquiring the same user lock.
export async function lockEmployee(tx: Conn, actorId: string, tenantId: string, userId: string) {
  await requireActiveManager(actorId, tenantId, tx, true)
  const [target] = await tx.select().from(user).where(eq(user.id, userId)).for('update')
  const [member] = await tx.select().from(tenantMembers)
    .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.tenantId, tenantId)))
  if (!target || !member) throw new TenantError('NOT_FOUND', 'Employee not found')
  if (actorId === userId || member.role !== 'member') throw new TenantError('FORBIDDEN', 'Only shop staff can be managed here')
  return { target, member }
}

export async function assertResetAllowed(tx: Conn, actorId: string, tenantId: string, userId: string) {
  const { target } = await lockEmployee(tx, actorId, tenantId, userId)
  const [other] = await tx.select({ id: tenantMembers.id }).from(tenantMembers)
    .where(and(eq(tenantMembers.userId, userId), ne(tenantMembers.tenantId, tenantId))).limit(1)
  // Suspended tenants may be restored, so their memberships still protect the shared account.
  if (other || target.role === 'superadmin')
    throw new TenantError('FORBIDDEN', 'Shared or platform accounts must change their own password or contact a platform administrator')
}

export async function replaceAccess(tx: Conn, tenantId: string, userId: string, access: StaffAccess) {
  const ids = access.map((grant) => grant.shopId)
  const valid = await tx.$count(shops, and(eq(shops.tenantId, tenantId), inArray(shops.id, ids)))
  if (!ids.length || valid !== ids.length) throw new TenantError('INVALID_INPUT', 'Select distinct shops in this tenant')
  await clearAccess(tx, tenantId, userId)
  await tx.insert(shopMembers).values(access.map(({ shopId, role }) => ({
    id: randomUUID(), organizationId: shopId, userId, role,
  })))
}

async function clearAccess(tx: Conn, tenantId: string, userId: string) {
  const own = tx.select({ id: shops.id }).from(shops).where(eq(shops.tenantId, tenantId))
  await tx.delete(shopMembers).where(and(eq(shopMembers.userId, userId), inArray(shopMembers.organizationId, own)))
}

export async function updateStaff(actorId: string, tenantId: string, userId: string, access: StaffAccess | null) {
  return db.transaction(async (tx) => {
    const { member } = await lockEmployee(tx, actorId, tenantId, userId)
    if (access) await replaceAccess(tx, tenantId, userId, access)
    else {
      await clearAccess(tx, tenantId, userId)
      await tx.delete(tenantMembers).where(eq(tenantMembers.id, member.id))
    }
    await recordTenantAudit(tx, actorId, tenantId, access ? 'staff.access.update' : 'staff.remove', { userId, access })
    return { ok: true }
  })
}
