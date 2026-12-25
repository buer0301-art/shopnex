// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations. `shops` and `api_tokens` are @shopnex/core's, with the other foundation tables
// (shops, user, apps, api_tokens): every module points at them. Shops are Better Auth "organizations" (organization plugin,
// renamed via modelName); TS keys must match Better Auth field names, DB columns use shop_* naming.
import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { shops, tenants, user } from '@shopnex/core/schema'

export const TENANT_ROLES = ['owner', 'admin', 'member'] as const
export type TenantRole = (typeof TENANT_ROLES)[number]

export const DOMAIN_SSL_MODES = ['auto', 'custom'] as const
export type DomainSslMode = (typeof DOMAIN_SSL_MODES)[number]

export const SHOP_DOMAIN_SSL_STATUSES = ['pending', 'valid', 'expiring', 'failed'] as const
export type ShopDomainSslStatus = (typeof SHOP_DOMAIN_SSL_STATUSES)[number]

export const PLATFORM_DOMAIN_SSL_STATUSES = ['unchecked', 'pending', 'valid', 'expiring', 'failed'] as const
export type PlatformDomainSslStatus = (typeof PLATFORM_DOMAIN_SSL_STATUSES)[number]

export type SslValidationRecord = {
  type: 'TXT' | 'CNAME' | 'HTTP'
  name: string
  value: string
  purpose?: 'ownership' | 'ssl'
}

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
    sslMode: text('ssl_mode').$type<DomainSslMode>().notNull().default('auto'),
    sslAutoRenew: boolean('ssl_auto_renew').notNull().default(true),
    sslStatus: text('ssl_status').$type<PlatformDomainSslStatus>().notNull().default('unchecked'),
    sslIssuer: text('ssl_issuer'),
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
    check('platform_domains_ssl_mode_check', sql`${t.sslMode} in ('auto', 'custom')`),
    check('platform_domains_ssl_status_check', sql`${t.sslStatus} in ('unchecked', 'pending', 'valid', 'expiring', 'failed')`),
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
  sslMode: text('ssl_mode').$type<DomainSslMode>().notNull().default('auto'),
  sslAutoRenew: boolean('ssl_auto_renew').notNull().default(true),
  sslStatus: text('ssl_status').$type<ShopDomainSslStatus>().notNull().default('pending'),
  sslIssuer: text('ssl_issuer'),
  sslExpiresAt: timestamp('ssl_expires_at'),
  sslCheckedAt: timestamp('ssl_checked_at'),
  sslError: text('ssl_error'),
  cfHostnameId: text('cf_hostname_id'),
  sslValidationRecords: jsonb('ssl_validation_records')
    .$type<SslValidationRecord[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('shop_domains_primary_idx').on(t.shopId).where(sql`${t.isPrimary} = true`),
  check('shop_domains_primary_verified_check', sql`not ${t.isPrimary} or ${t.verifiedAt} is not null`),
  check('shop_domains_ssl_mode_check', sql`${t.sslMode} in ('auto', 'custom')`),
  check('shop_domains_ssl_status_check', sql`${t.sslStatus} in ('pending', 'valid', 'expiring', 'failed')`),
])

export type ShopDomain = typeof shopDomains.$inferSelect

export const domainCertificates = pgTable(
  'domain_certificates',
  {
    id: text('id').primaryKey(),
    hostname: text('hostname').notNull().unique(),
    shopDomainId: text('shop_domain_id').references(() => shopDomains.id, { onDelete: 'cascade' }),
    platformDomainId: text('platform_domain_id').references(() => platformDomains.id, { onDelete: 'cascade' }),
    certificatePem: text('certificate_pem').notNull(),
    privateKeyEncrypted: text('private_key_encrypted').notNull(),
    issuer: text('issuer'),
    subjectAltNames: jsonb('subject_alt_names')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    validFrom: timestamp('valid_from').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('domain_certificates_shop_domain_idx').on(t.shopDomainId),
    index('domain_certificates_platform_domain_idx').on(t.platformDomainId),
    index('domain_certificates_expires_idx').on(t.expiresAt),
  ],
)

export type DomainCertificate = typeof domainCertificates.$inferSelect

// Singleton row ('default') holding platform-wide edge, Cloudflare for SaaS and Origin TLS configuration
// managed from Platform → Settings. Unset columns fall back to environment variables.
export const platformSettings = pgTable(
  'platform_settings',
  {
    id: text('id').primaryKey().default('default'),
    publicIngress: text('public_ingress'),
    directIngress: text('direct_ingress'),
    cloudflareZoneId: text('cloudflare_zone_id'),
    cloudflareApiTokenEncrypted: text('cloudflare_api_token_encrypted'),
    cloudflareCustomCertEnabled: boolean('cloudflare_custom_cert_enabled'),
    originCertPem: text('origin_cert_pem'),
    originKeyEncrypted: text('origin_key_encrypted'),
    originCertIssuer: text('origin_cert_issuer'),
    originCertExpiresAt: timestamp('origin_cert_expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [check('platform_settings_singleton_check', sql`${t.id} = 'default'`)],
)

export type PlatformSettings = typeof platformSettings.$inferSelect

export const SHOP_TEMPLATE_SOURCES = ['builtin', 'custom'] as const
export type ShopTemplateSource = (typeof SHOP_TEMPLATE_SOURCES)[number]

export const SHOP_TEMPLATE_STATUSES = ['active', 'disabled'] as const
export type ShopTemplateStatus = (typeof SHOP_TEMPLATE_STATUSES)[number]

export const SHOP_TEMPLATE_CATEGORIES = [
  'general',
  'fashion',
  'beauty',
  'home',
  'electronics',
  'food',
  'outdoor',
  'jewelry',
] as const
export type ShopTemplateCategory = (typeof SHOP_TEMPLATE_CATEGORIES)[number]

export interface ShopTemplateMenuItemSnapshot {
  id: string
  title: string
  type: 'frontpage' | 'catalog' | 'collection' | 'product' | 'page' | 'search' | 'http'
  resourceSlug?: string | null
  url?: string | null
  items: ShopTemplateMenuItemSnapshot[]
}

export interface ShopTemplatePayload {
  theme?: {
    document?: {
      preset?: string
      settings: Record<string, string | number | boolean | null | string[]>
      pages: Record<
        string,
        {
          sections: Array<{
            id: string
            type: string
            disabled?: boolean
            settings: Record<string, string | number | boolean | null | string[]>
            blocks?: Array<{
              id: string
              type: string
              disabled?: boolean
              settings: Record<string, string | number | boolean | null | string[]>
            }>
          }>
        }
      >
    }
    files?: Record<string, string>
  }
  customFields?: Array<{
    resource: 'product' | 'order' | 'customer'
    key: string
    label: string
    type: 'text' | 'number' | 'boolean' | 'choice' | 'file'
    options: string[]
    storefront: boolean
    position: number
  }>
  collections?: Array<{
    slug: string
    title: string
    description?: string | null
    descriptionHtml?: string | null
    imageUrl?: string | null
    seoTitle?: string | null
    seoDescription?: string | null
  }>
  products?: Array<{
    slug: string
    title: string
    status?: 'draft' | 'active'
    description?: string | null
    descriptionHtml?: string | null
    vendor?: string
    productType?: string
    isGiftCard?: boolean
    tags?: string[]
    seoTitle?: string | null
    seoDescription?: string | null
    customFields?: Record<string, string | number | boolean>
    priceCents: number
    collectionSlugs?: string[]
    options?: Array<{
      name: string
      position: number
      values: string[]
    }>
    images?: Array<{
      url: string
      alt?: string | null
      position: number
    }>
    variants?: Array<{
      optionsKey: string
      title: string
      sku?: string | null
      priceCents: number
      compareAtPriceCents?: number | null
      inventoryQuantity?: number | null
      imageUrl?: string | null
      position: number
      selectedOptions?: Array<{ optionName: string; value: string }>
    }>
  }>
  pages?: Array<{
    handle: string
    title: string
    bodyHtml: string
    seoTitle?: string | null
    seoDescription?: string | null
    published: boolean
  }>
  menus?: Array<{
    handle: string
    title: string
    items: ShopTemplateMenuItemSnapshot[]
  }>
}

export const shopTemplates = pgTable(
  'shop_templates',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    source: text('source').$type<ShopTemplateSource>().notNull().default('custom'),
    baseThemeId: text('base_theme_id').notNull(),
    name: text('name').notNull(),
    category: text('category').$type<ShopTemplateCategory>().notNull().default('general'),
    description: text('description').notNull().default(''),
    screenshotUrl: text('screenshot_url'),
    previewUrl: text('preview_url'),
    sourceShopId: text('source_shop_id').references(() => shops.id, { onDelete: 'set null' }),
    status: text('status').$type<ShopTemplateStatus>().notNull().default('active'),
    isDefault: boolean('is_default').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(100),
    payload: jsonb('payload')
      .$type<ShopTemplatePayload>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('shop_templates_default_idx')
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    index('shop_templates_status_sort_idx').on(t.status, t.sortOrder),
    check('shop_templates_source_check', sql`${t.source} in ('builtin', 'custom')`),
    check('shop_templates_status_check', sql`${t.status} in ('active', 'disabled')`),
    check('shop_templates_default_active_check', sql`not ${t.isDefault} or ${t.status} = 'active'`),
  ],
)

export type ShopTemplate = typeof shopTemplates.$inferSelect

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
