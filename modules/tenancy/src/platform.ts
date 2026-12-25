import { and, count, desc, eq, gte, ilike, or, sql, type SQL } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { activeTenantCondition, shops as shopsTable, tenants, user } from '@shopnex/core/schema'
import type { TenantListFilter } from './platform.contract'
import { platformDomains } from './tenancy.schema'
import { TenantError } from './tenancy.errors'
import { tenantFilterCondition } from './tenant-management'

// Platform-wide numbers for super admins: every shop and user on the install, whatever shop they are acting in.
// Read-only; callers must check the platform role (the API does, with superAdminOnly).
//
// The per-row counts are subqueries written out with table aliases: Drizzle drops table prefixes from columns
// interpolated into a select, so `id` and `shop_id` would resolve to the inner table instead of the listed row.

const RECENT_DAYS = 7

type Paging = { limit: number; offset: number; search?: string }

export const likePattern = (search: string) => `%${search.replace(/[\\%_]/g, '\\$&')}%`

export async function overview(now = new Date()) {
  const since = new Date(now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000)
  const [[shops], [users], [recentShops], [recentUsers]] = await Promise.all([
    db.select({ total: count() }).from(shopsTable),
    db.select({ total: count() }).from(user),
    db.select({ total: count() }).from(shopsTable).where(gte(shopsTable.createdAt, since)),
    db.select({ total: count() }).from(user).where(gte(user.createdAt, since)),
  ])
  const [[activeTenants], [expiringTenants], [expiredTenants], [pendingDomains]] = await Promise.all([
    db.select({ total: count() }).from(tenants).where(activeTenantCondition(now)),
    db.select({ total: count() }).from(tenants).where(tenantFilterCondition('expiring', now)),
    db.select({ total: count() }).from(tenants).where(tenantFilterCondition('expired', now)),
    db.select({ total: count() }).from(platformDomains).where(eq(platformDomains.status, 'pending')),
  ])
  return {
    shops: shops?.total ?? 0,
    users: users?.total ?? 0,
    newShops: recentShops?.total ?? 0,
    newUsers: recentUsers?.total ?? 0,
    recentDays: RECENT_DAYS,
    activeTenants: activeTenants?.total ?? 0,
    expiringTenants: expiringTenants?.total ?? 0,
    expiredTenants: expiredTenants?.total ?? 0,
    pendingDomains: pendingDomains?.total ?? 0,
  }
}

// Newest first. Each row carries its member and order counts and its owner's email.
export async function listShops({ limit, offset, search, status }: Paging & { status?: TenantListFilter }) {
  const where = and(
    search
      ? or(ilike(shopsTable.name, likePattern(search)), ilike(shopsTable.subdomain, likePattern(search)))
      : undefined,
    tenantFilterCondition(status),
  )
  const [items, [counted]] = await Promise.all([
    db
      .select({
        id: shopsTable.id,
        name: shopsTable.name,
        slug: shopsTable.slug,
        subdomain: shopsTable.subdomain,
        tenantId: shopsTable.tenantId,
        tenantName: tenants.name,
        status: tenants.status,
        tenantExpiresAt: tenants.expiresAt,
        shopStatus: shopsTable.status,
        currency: shopsTable.currency,
        createdAt: shopsTable.createdAt,
        members: sql<number>`(select count(*)::int from shop_members sm where sm.shop_id = shops.id)`,
        orders: sql<number>`(select count(*)::int from orders o where o.shop_id = shops.id)`,
        ownerEmail: sql<
          string | null
        >`(select u.email from shop_members sm inner join "user" u on u.id = sm.user_id where sm.shop_id = shops.id and sm.role = 'owner' order by sm.created_at limit 1)`,
      })
      .from(shopsTable)
      .innerJoin(tenants, eq(tenants.id, shopsTable.tenantId))
      .where(where)
      .orderBy(desc(shopsTable.createdAt), desc(shopsTable.id))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(shopsTable).innerJoin(tenants, eq(tenants.id, shopsTable.tenantId)).where(where),
  ])
  return { items, total: counted?.total ?? 0 }
}

// Newest first, which makes page one the latest signups. Each row carries the number of shops the user belongs to.
export async function listUsers({ limit, offset, search, status }: Paging & { status?: 'active' | 'banned' }) {
  const filters: (SQL | undefined)[] = []
  if (search) {
    const pattern = likePattern(search)
    filters.push(or(ilike(user.email, pattern), ilike(user.name, pattern)))
  }
  if (status) filters.push(eq(user.banned, status === 'banned'))
  const where = and(...filters)
  const [items, [counted]] = await Promise.all([
    db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        banned: user.banned,
        createdAt: user.createdAt,
        shops: sql<number>`(select count(*)::int from shop_members sm where sm.user_id = "user".id)`,
      })
      .from(user)
      .where(where)
      .orderBy(desc(user.createdAt), desc(user.id))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(user).where(where),
  ])
  return { items, total: counted?.total ?? 0 }
}

export async function getUser(userId: string) {
  const [found] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      banned: user.banned,
      banReason: user.banReason,
      banExpires: user.banExpires,
      createdAt: user.createdAt,
      shops: sql<number>`(select count(*)::int from shop_members sm where sm.user_id = "user".id)`,
      tenants: sql<number>`(select count(*)::int from tenant_members tm where tm.user_id = "user".id)`,
    })
    .from(user)
    .where(eq(user.id, userId))
  if (!found) throw new TenantError('NOT_FOUND', 'User not found')
  return found
}
