// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations. `shops` and `api_tokens` are @shopnex/core's, with the other foundation tables
// (shops, user, apps, api_tokens): every module points at them. Shops are Better Auth "organizations" (organization plugin,
// renamed via modelName); TS keys must match Better Auth field names, DB columns use shop_* naming.
import { sql } from 'drizzle-orm'
import { boolean, check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { shops, tenants, user } from '@shopnex/core/schema'

export const TENANT_ROLES = ['owner', 'admin', 'member'] as const
export type TenantRole = (typeof TENANT_ROLES)[number]

export const tenantMembers = pgTable(
  'tenant_members',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<TenantRole>().notNull().default('member'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('tenant_members_user_idx').on(t.userId),
    uniqueIndex('tenant_members_tenant_user_idx').on(t.tenantId, t.userId),
    check('tenant_members_role_check', sql`${t.role} in ('owner', 'admin', 'member')`),
  ],
)

export const platformDomains = pgTable(
  'platform_domains',
  {
    id: text('id').primaryKey(),
    rootDomain: text('root_domain').notNull().unique(),
    status: text('status').$type<'pending' | 'verified' | 'disabled'>().notNull().default('pending'),
    isPrimary: boolean('is_primary').notNull().default(false),
    verificationToken: text('verification_token')
      .notNull()
      .default(sql`gen_random_uuid()::text`),
    verifiedAt: timestamp('verified_at'),
    sslCheckedAt: timestamp('ssl_checked_at'),
    verificationError: text('verification_error'),
    dnsCheckedAt: timestamp('dns_checked_at'),
    dnsStatus: text('dns_status').$type<'unchecked' | 'valid' | 'failed'>().notNull().default('unchecked'),
    dnsResult: jsonb('dns_result').$type<{ host: string; expected: string[]; actual: string[]; error: string | null }>(),
    sslStatus: text('ssl_status').$type<'unchecked' | 'valid' | 'expiring' | 'failed'>().notNull().default('unchecked'),
    sslExpiresAt: timestamp('ssl_expires_at'),
    sslError: text('ssl_error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('platform_domains_primary_idx')
      .on(t.isPrimary)
      .where(sql`${t.isPrimary} = true`),
    check('platform_domains_status_check', sql`${t.status} in ('pending', 'verified', 'disabled')`),
    check('platform_domains_primary_verified_check', sql`not ${t.isPrimary} or ${t.status} = 'verified'`),
    check('platform_domains_dns_status_check', sql`${t.dnsStatus} in ('unchecked', 'valid', 'failed')`),
    check('platform_domains_ssl_status_check', sql`${t.sslStatus} in ('unchecked', 'valid', 'expiring', 'failed')`),
  ],
)

export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: text('id').primaryKey(),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    tenantId: text('tenant_id').references(() => tenants.id),
    shopId: text('shop_id').references(() => shops.id),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('admin_audit_logs_tenant_created_idx').on(t.tenantId, t.createdAt)],
)

export const shopMembers = pgTable(
  'shop_members',
  {
    id: text('id').primaryKey(),
    organizationId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('shop_members_shop_user_idx').on(t.organizationId, t.userId)],
)

export const shopInvitations = pgTable('shop_invitations', {
  id: text('id').primaryKey(),
  organizationId: text('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role'),
  teamId: text('team_id'),
  status: text('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  inviterId: text('inviter_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

// Storefront host → shop (multi mode). e.g. acme.shopnex.com, shop.acme.com
// Only verified domains resolve: the shop proves it controls the host with a DNS TXT record holding the token.
export const shopDomains = pgTable('shop_domains', {
  isPrimary: boolean('is_primary').notNull().default(false),
  id: text('id').primaryKey(),
  shopId: text('shop_id')
    .notNull()
    .references(() => shops.id, { onDelete: 'cascade' }),
  domain: text('domain').notNull().unique(),
  verificationToken: text('verification_token')
    .notNull()
    .default(sql`gen_random_uuid()::text`),
  verifiedAt: timestamp('verified_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('shop_domains_primary_idx').on(t.shopId).where(sql`${t.isPrimary} = true`),
  check('shop_domains_primary_verified_check', sql`not ${t.isPrimary} or ${t.verifiedAt} is not null`),
])

export type ShopDomain = typeof shopDomains.$inferSelect

// Roles staff can be given. 'owner' exists but isn't handed out.
export const STAFF_ROLES = ['admin', 'member'] as const
export type StaffRole = (typeof STAFF_ROLES)[number]

// Every role a member can have in a shop. 'owner' is the first account to join it and can't be changed from Staff.
export const SHOP_ROLES = ['owner', 'admin', 'member'] as const
export type ShopRole = (typeof SHOP_ROLES)[number]
// The docs' roles table is generated from this; a new role without a description fails typecheck.
export const SHOP_ROLE_DESCRIPTIONS: Record<ShopRole, string> = {
  owner: 'Full access to this shop. Tenant owners and administrators manage the team across shops.',
  admin:
    'Manages API tokens, webhooks, storefront keys and shop settings. Team management requires a tenant owner or administrator.',
  member: 'Works with products, orders and customers. Cannot manage API tokens, webhooks or storefront keys.',
}
export type ShopMember = typeof shopMembers.$inferSelect
