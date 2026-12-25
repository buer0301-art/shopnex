import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, getTableColumns, gt, ilike, inArray, isNotNull, lte, or, sql } from 'drizzle-orm'
import {
  DEFAULT_TENANT_ID,
  TENANT_EXPIRING_SOON_MS,
  activeTenantCondition,
  isTenantExpired,
  resolveNextTenantExpiry,
  shops,
  tenants,
  user,
  type TenantRenewMode,
  type TenantStatus,
  type TenantValidityPeriod,
  type ShopStatus,
} from '@shopnex/core/schema'
import { db, type Conn } from '@shopnex/db'
import type { TenantListFilter } from './platform.contract'
import { adminAuditLogs, shopMembers, tenantMembers, type ShopRole } from './tenancy.schema'
import { TenantError } from './tenancy.errors'
import { withStorefrontUrl } from './shops'
import { isMultiTenant } from './config'
import { likePattern } from './platform'
import { invalidateStorefrontResolutionCache } from './resolution-cache'
import { allocateShopSubdomain, createShop } from './provisioning'
import { applyTemplateForNewShop } from './shop-templates'

type TenantRole = typeof tenantMembers.$inferSelect.role
type Paging = { limit: number; offset: number; search?: string; status?: TenantListFilter }

export function tenantFilterCondition(status?: TenantListFilter, now = new Date()) {
  if (!status) return undefined
  if (status === 'active') return activeTenantCondition(now)
  if (status === 'expiring') {
    return and(
      eq(tenants.status, 'active'),
      isNotNull(tenants.expiresAt),
      gt(tenants.expiresAt, now),
      lte(tenants.expiresAt, new Date(now.getTime() + TENANT_EXPIRING_SOON_MS)),
    )
  }
  if (status === 'expired') {
    return and(eq(tenants.status, 'active'), isNotNull(tenants.expiresAt), lte(tenants.expiresAt, now))
  }
  return eq(tenants.status, status)
}

export async function requirePlatformAdmin(actorUserId: string, conn: Conn = db) {
  const [actor] = await conn.select({ role: user.role, banned: user.banned }).from(user).where(eq(user.id, actorUserId))
  if (actor?.role !== 'superadmin' || actor.banned) throw new TenantError('FORBIDDEN', 'Superadmin required')
}

// Platform assistance never substitutes for an administrator membership in the tenant console.
export async function requireActiveManager(actorUserId: string, tenantId: string, tx: Conn = db, lock = false) {
  const query = tx.select().from(tenants).where(eq(tenants.id, tenantId))
  const [tenant] = await (lock ? query.for('update') : query)
  if (!tenant || tenant.status !== 'active' || isTenantExpired(tenant)) {
    throw new TenantError('FORBIDDEN', 'Tenant is unavailable')
  }
  const [actor] = await tx.select({ role: user.role, banned: user.banned, tenantRole: tenantMembers.role })
    .from(user)
    .leftJoin(tenantMembers, and(eq(tenantMembers.userId, user.id), eq(tenantMembers.tenantId, tenantId)))
    .where(eq(user.id, actorUserId))
  const singleOwner = !isMultiTenant && tenantId === DEFAULT_TENANT_ID && actor?.role === 'superadmin'
  if (!actor || actor.banned || (!singleOwner && actor.tenantRole !== 'owner' && actor.tenantRole !== 'admin'))
    throw new TenantError('FORBIDDEN', 'Tenant owner or admin required')
  return tenant
}

export async function managedShops(actorUserId: string, tenantId: string) {
  const tenant = await requireActiveManager(actorUserId, tenantId)
  const items = await db.select().from(shops).where(eq(shops.tenantId, tenantId)).orderBy(asc(shops.createdAt), asc(shops.id))
  return { maxShops: tenant.maxShops, items: await Promise.all(items.map((item) => withStorefrontUrl(item))) }
}

export async function createTenantShop(
  actorUserId: string,
  tenantId: string,
  input: {
    requestId: string
    name: string
    currency: string
    subdomain?: string
    clone?: { sourceShopId: string }
    templateId?: string | null
  },
  copy?: (tx: Conn, sourceShopId: string, newShopId: string) => Promise<void>,
) {
  if (!isMultiTenant) throw new TenantError('FORBIDDEN', 'Multiple shops are disabled')
  return db.transaction(async (tx) => {
    // Serialize quota checks with all other shop creations and quota changes for this tenant.
    const tenant = await requireActiveManager(actorUserId, tenantId, tx, true)
    const [existing] = await tx.select().from(shops).where(eq(shops.id, input.requestId))
    if (existing) {
      if (existing.tenantId !== tenantId) throw new TenantError('CONFLICT', 'Request already used for another tenant')
      return existing
    }
    if ((await tx.$count(shops, eq(shops.tenantId, tenantId))) >= tenant.maxShops)
      throw new TenantError('CONFLICT', 'Shop limit reached')
    if (input.clone) {
      const [source] = await tx.select({ id: shops.id }).from(shops)
        .where(and(eq(shops.id, input.clone.sourceShopId), eq(shops.tenantId, tenantId))).for('share')
      if (!source || !copy) throw new TenantError('INVALID_INPUT', 'Choose a shop in this tenant')
    }
    const subdomain = await allocateShopSubdomain(input.name, input.requestId, input.subdomain, tx)
    const shop = await createShop({ name: input.name, currency: input.currency, id: input.requestId, tenantId, subdomain, ownerId: actorUserId }, tx)
    let appliedTemplateId: string | null = null
    if (input.clone && copy) {
      await copy(tx, input.clone.sourceShopId, shop.id)
    } else {
      appliedTemplateId = await applyTemplateForNewShop(tx, shop.id, input.templateId)
    }
    await recordTenantAudit(tx, actorUserId, tenantId, 'tenant.shop.create', {
      shopId: shop.id,
      ownerUserId: actorUserId,
      clone: input.clone,
      ...(appliedTemplateId ? { templateId: appliedTemplateId } : {}),
    })
    invalidateStorefrontResolutionCache()
    return appliedTemplateId ? { ...shop, templateId: appliedTemplateId } : shop
  })
}

export async function changeShopStatus(actorUserId: string, tenantId: string, shopId: string, status: ShopStatus) {
  return db.transaction(async (tx) => {
    await requireActiveManager(actorUserId, tenantId, tx, true)
    const [shop] = await tx.update(shops).set({ status })
      .where(and(eq(shops.id, shopId), eq(shops.tenantId, tenantId))).returning()
    if (!shop) throw new TenantError('NOT_FOUND', 'Tenant shop not found')
    await recordTenantAudit(tx, actorUserId, tenantId, 'tenant.shop.status', { shopId, status })
    invalidateStorefrontResolutionCache()
    return shop
  })
}

export async function getTenant(id: string, conn: Conn = db) {
  const [tenant] = await conn.select().from(tenants).where(eq(tenants.id, id))
  if (!tenant) throw new TenantError('NOT_FOUND', 'Tenant not found')
  return tenant
}

export async function requireTenantManager(actorUserId: string, tenantId: string, conn: Conn = db) {
  const [actor] = await conn.select().from(user).where(eq(user.id, actorUserId))
  if (!actor || actor.banned) throw new TenantError('FORBIDDEN', 'Active account required')
  if (actor.role === 'superadmin') return
  const [member] = await conn
    .select({ role: tenantMembers.role })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, actorUserId), activeTenantCondition()),
    )
  if (!member || member.role === 'member') throw new TenantError('FORBIDDEN', 'Tenant owner or admin required')
}

export async function listTenants(input: Paging) {
  const term = input.search ? likePattern(input.search) : undefined
  const where = and(
    term ? or(ilike(tenants.name, term), ilike(tenants.slug, term)) : undefined,
    tenantFilterCondition(input.status),
  )
  const [items, [total]] = await Promise.all([
    db
      .select({
        ...getTableColumns(tenants),
        shopsCount: sql<number>`(select count(*)::int from shops s where s.tenant_id = tenants.id)`,
        membersCount: sql<number>`(select count(*)::int from tenant_members tm where tm.tenant_id = tenants.id)`,
      })
      .from(tenants)
      .where(where)
      .orderBy(desc(tenants.createdAt), asc(tenants.id))
      .limit(input.limit)
      .offset(input.offset),
    db.select({ value: count() }).from(tenants).where(where),
  ])
  return { items, total: total?.value ?? 0 }
}

export async function recordTenantAudit(
  conn: Conn,
  actorUserId: string,
  tenantId: string,
  action: string,
  metadataJson: Record<string, unknown> = {},
) {
  await conn.insert(adminAuditLogs).values({
    id: randomUUID(),
    actorUserId,
    tenantId,
    action,
    resourceType: 'tenant',
    resourceId: tenantId,
    metadataJson,
  })
}

export async function updateTenant(actorUserId: string, id: string, name: string, maxShops?: number) {
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, id)).for('update')
    const tenant = await getTenant(id, tx)
    if (tenant.name === name && (maxShops === undefined || tenant.maxShops === maxShops)) return tenant
    const [updated] = await tx
      .update(tenants)
      .set({ name, maxShops, updatedAt: new Date() })
      .where(eq(tenants.id, id))
      .returning()
    await recordTenantAudit(tx, actorUserId, id, 'tenant.update', { name, maxShops: updated!.maxShops })
    return updated!
  })
}

export async function renewTenant(
  actorUserId: string,
  input: { tenantId: string; validityPeriod: TenantValidityPeriod; mode?: TenantRenewMode; note?: string },
) {
  const mode = input.mode ?? 'extend'
  const note = input.note?.trim() || undefined
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, input.tenantId)).for('update')
    const tenant = await getTenant(input.tenantId, tx)
    if (tenant.status === 'archived') {
      throw new TenantError('CONFLICT', 'Restore the archived tenant before extending validity')
    }
    const now = new Date()
    const expiresAt = resolveNextTenantExpiry(tenant.expiresAt, input.validityPeriod, mode, now)
    const [updated] = await tx
      .update(tenants)
      .set({ expiresAt, updatedAt: now })
      .where(eq(tenants.id, input.tenantId))
      .returning()
    if (!updated) throw new TenantError('NOT_FOUND', 'Tenant not found')
    await recordTenantAudit(tx, actorUserId, input.tenantId, 'tenant.renew', {
      validityPeriod: input.validityPeriod,
      mode,
      previousExpiresAt: tenant.expiresAt ? tenant.expiresAt.toISOString() : null,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      ...(note ? { note } : {}),
    })
    invalidateStorefrontResolutionCache()
    return updated
  })
}

export async function changeTenantStatus(
  actorUserId: string,
  id: string,
  action: 'suspend' | 'resume' | 'archive' | 'restore',
) {
  const target: Record<typeof action, TenantStatus> = {
    suspend: 'suspended',
    resume: 'active',
    archive: 'archived',
    restore: 'active',
  }
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, id)).for('update')
    const tenant = await getTenant(id, tx)
    const status = target[action]
    if (tenant.status === status) return tenant
    if (
      (action === 'resume' && tenant.status !== 'suspended') ||
      (action === 'restore' && tenant.status !== 'archived') ||
      (action === 'suspend' && tenant.status !== 'active')
    )
      throw new TenantError('CONFLICT', 'Tenant status changed. Refresh and try again.')
    const now = new Date()
    const [updated] = await tx
      .update(tenants)
      .set({
        status,
        updatedAt: now,
        suspendedAt: status === 'suspended' ? now : null,
        archivedAt: status === 'archived' ? now : null,
      })
      .where(eq(tenants.id, id))
      .returning()
    await recordTenantAudit(tx, actorUserId, id, `tenant.${action}`, { previousStatus: tenant.status, status })
    invalidateStorefrontResolutionCache()
    return updated!
  })
}

export async function listTenantShops(tenantId: string, input: Paging) {
  await getTenant(tenantId)
  const term = input.search ? likePattern(input.search) : undefined
  const where = and(
    eq(shops.tenantId, tenantId),
    term ? or(ilike(shops.name, term), ilike(shops.subdomain, term)) : undefined,
  )
  const [items, [total]] = await Promise.all([
    db
      .select()
      .from(shops)
      .where(where)
      .orderBy(asc(shops.createdAt), asc(shops.id))
      .limit(input.limit)
      .offset(input.offset),
    db.select({ value: count() }).from(shops).where(where),
  ])
  return { items: await Promise.all(items.map((shop) => withStorefrontUrl(shop))), total: total?.value ?? 0 }
}

export async function listTenantMembers(actorUserId: string, tenantId: string, input: Paging) {
  await requireTenantManager(actorUserId, tenantId)
  const term = input.search ? likePattern(input.search) : undefined
  const where = and(
    eq(tenantMembers.tenantId, tenantId),
    term ? or(ilike(user.name, term), ilike(user.email, term)) : undefined,
  )
  const [items, [total]] = await Promise.all([
    db
      .select({ member: tenantMembers, name: user.name, email: user.email })
      .from(tenantMembers)
      .innerJoin(user, eq(user.id, tenantMembers.userId))
      .where(where)
      .orderBy(asc(tenantMembers.createdAt), asc(tenantMembers.id))
      .limit(input.limit)
      .offset(input.offset),
    db.select({ value: count() }).from(tenantMembers).innerJoin(user, eq(user.id, tenantMembers.userId)).where(where),
  ])
  return { items: items.map(({ member, ...details }) => ({ ...member, ...details })), total: total?.value ?? 0 }
}

export async function changeTenantMember(
  actorUserId: string,
  tenantId: string,
  userId: string,
  role: TenantRole | null,
) {
  return db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('update')
    await getTenant(tenantId, tx)
    await requirePlatformAdmin(actorUserId, tx)
    const where = and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId))
    const [member] = await tx.select().from(tenantMembers).where(where)
    if (!member) throw new TenantError('NOT_FOUND', 'Tenant member not found')
    if (member.role === role) return member
    if (member.role === 'owner') {
      const [owners] = await tx
        .select({ value: count() })
        .from(tenantMembers)
        .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, 'owner')))
      if ((owners?.value ?? 0) <= 1) throw new TenantError('CONFLICT', 'The last tenant owner must be retained')
    }
    if (role === null) {
      const shopIds = tx.select({ id: shops.id }).from(shops).where(eq(shops.tenantId, tenantId))
      await tx
        .delete(shopMembers)
        .where(and(eq(shopMembers.userId, userId), inArray(shopMembers.organizationId, shopIds)))
      await tx.delete(tenantMembers).where(where)
    } else {
      await tx.update(tenantMembers).set({ role, updatedAt: new Date() }).where(where)
    }
    await recordTenantAudit(
      tx,
      actorUserId,
      tenantId,
      role === null ? 'tenant.member.remove' : 'tenant.member.updateRole',
      { userId, role },
    )
    return { ...member, role: role ?? member.role }
  })
}

export async function grantShopAccess(
  actorUserId: string,
  tenantId: string,
  shopId: string,
  userId: string,
  role: ShopRole | null,
) {
  return db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('update')
    await getTenant(tenantId, tx)
    await requirePlatformAdmin(actorUserId, tx)
    const [shop] = await tx
      .select({ id: shops.id })
      .from(shops)
      .where(and(eq(shops.id, shopId), eq(shops.tenantId, tenantId)))
    if (!shop) throw new TenantError('NOT_FOUND', 'Tenant shop not found')
    const [member] = await tx
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)))
    if (!member) throw new TenantError('FORBIDDEN', 'Add the user to the tenant first')
    const where = and(eq(shopMembers.organizationId, shopId), eq(shopMembers.userId, userId))
    const [existing] = await tx.select().from(shopMembers).where(where)
    if (existing?.role === role || (!existing && role === null)) return { ok: true }
    if (role === null) await tx.delete(shopMembers).where(where)
    else
      await tx
        .insert(shopMembers)
        .values({ id: randomUUID(), organizationId: shopId, userId, role })
        .onConflictDoUpdate({ target: [shopMembers.organizationId, shopMembers.userId], set: { role } })
    await recordTenantAudit(tx, actorUserId, tenantId, 'tenant.shopAccess.update', { shopId, userId, role })
    return { ok: true }
  })
}

export async function listTenantAudit(tenantId: string, input: Paging) {
  const where = eq(adminAuditLogs.tenantId, tenantId)
  const [items, [total]] = await Promise.all([
    db
      .select()
      .from(adminAuditLogs)
      .where(where)
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
      .limit(input.limit)
      .offset(input.offset),
    db.select({ value: count() }).from(adminAuditLogs).where(where),
  ])
  return { items, total: total?.value ?? 0 }
}
