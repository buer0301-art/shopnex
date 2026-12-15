import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { DEFAULT_TENANT_ID, shops, tenants, user, type Shop } from '@shopnex/core/schema'
import { db, type Conn } from '@shopnex/db'
import { adminAuditLogs, tenantMembers } from './tenancy.schema'
import { StaffError } from './tenancy.errors'

export async function isTenantActive(shop: Pick<Shop, 'tenantId'>, conn: Conn = db) {
  const [tenant] = await conn.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, shop.tenantId))
  return tenant?.status === 'active'
}

export async function isShopActive(shop: Pick<Shop, 'tenantId' | 'status'>, conn: Conn = db) {
  return shop.status === 'active' && (await isTenantActive(shop, conn))
}

// Used by internal provisioning and first-run setup before the shop grant is written.
export async function ensureShopTenantMember(shopId: string, userId: string, conn: Conn = db) {
  const [shop] = await conn.select().from(shops).where(eq(shops.id, shopId))
  if (!shop || !(await isTenantActive(shop, conn))) throw new StaffError('FORBIDDEN', 'Tenant is unavailable')
  await conn.insert(tenantMembers).values({ id: randomUUID(), tenantId: shop.tenantId, userId }).onConflictDoNothing()
}

// Staff grants require a tenant membership established by the platform or tenant administrators.
export async function hasShopTenantMembership(shopId: string, userId: string) {
  const [member] = await db
    .select({ id: tenantMembers.id })
    .from(tenantMembers)
    .innerJoin(shops, eq(shops.tenantId, tenantMembers.tenantId))
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(and(eq(shops.id, shopId), eq(tenantMembers.userId, userId), eq(tenants.status, 'active')))
  return Boolean(member)
}

// Migration follow-up. A platform operator chooses the owner explicitly, without adding any shop grants.
export async function assignDefaultTenantOwner(actorUserId: string, ownerUserId: string) {
  return db.transaction(async (tx) => {
    const [actor] = await tx.select().from(user).where(eq(user.id, actorUserId)).for('update')
    if (actor?.role !== 'superadmin' || actor.banned) throw new StaffError('FORBIDDEN', 'Superadmin required')
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, DEFAULT_TENANT_ID)).for('update')
    if (!tenant) throw new StaffError('NOT_FOUND', 'Default tenant not found')
    const [owner] = await tx.select().from(user).where(eq(user.id, ownerUserId))
    if (!owner || owner.banned) throw new StaffError('NOT_FOUND', 'Active owner account not found')
    const [existing] = await tx
      .select()
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenant.id), eq(tenantMembers.userId, ownerUserId)))
    if (existing?.role === 'owner') return existing
    const [member] = await tx
      .insert(tenantMembers)
      .values({
        id: randomUUID(),
        tenantId: tenant.id,
        userId: ownerUserId,
        role: 'owner',
      })
      .onConflictDoUpdate({
        target: [tenantMembers.tenantId, tenantMembers.userId],
        set: { role: 'owner', updatedAt: new Date() },
      })
      .returning()
    await tx.insert(adminAuditLogs).values({
      id: randomUUID(),
      actorUserId,
      action: 'tenant.assignOwner',
      resourceType: 'tenant',
      resourceId: tenant.id,
      tenantId: tenant.id,
      metadataJson: { ownerUserId },
    })
    return member!
  })
}
