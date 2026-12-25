// The tables every module points at: user (the account), shops, apps (the registry) and api_tokens, with the scopes a token can
// hold. They belong to no single module: a table of any module may reference them, and none of them may reference a module. So this
// package imports nothing from the modules or from @shopnex/db, only drizzle-orm.
// `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one history in modules/db/migrations.
//
// Shops are Better Auth "organizations" (organization plugin, renamed via modelName): TS keys must match Better Auth field
// names, DB columns use shop_* naming.
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgTable, text, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'

export const TENANT_STATUSES = ['active', 'suspended', 'archived'] as const
export type TenantStatus = (typeof TENANT_STATUSES)[number]
export const TENANT_DURATION_PERIODS = [
  '15d',
  '1m',
  '2m',
  '3m',
  '4m',
  '5m',
  '6m',
  '1y',
  '2y',
  '3y',
  '4y',
  '5y',
] as const
export type TenantDurationPeriod = (typeof TENANT_DURATION_PERIODS)[number]
export const TENANT_VALIDITY_PERIODS = [...TENANT_DURATION_PERIODS, 'permanent'] as const
export type TenantValidityPeriod = (typeof TENANT_VALIDITY_PERIODS)[number]
export const TENANT_RENEW_MODES = ['extend', 'reset'] as const
export type TenantRenewMode = (typeof TENANT_RENEW_MODES)[number]
export const TENANT_EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000

function addCalendarMonthsUtc(base: Date, months: number): Date {
  const totalMonths = base.getUTCFullYear() * 12 + base.getUTCMonth() + months
  const year = Math.floor(totalMonths / 12)
  const month = totalMonths % 12
  const maxDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(base.getUTCDate(), maxDay)
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds(),
    ),
  )
}

export function addTenantValidityPeriod(base: Date, period: TenantValidityPeriod): Date | null {
  if (period === 'permanent') return null
  if (period === '15d') return new Date(base.getTime() + 15 * 24 * 60 * 60 * 1000)
  if (period.endsWith('m')) return addCalendarMonthsUtc(base, Number.parseInt(period.slice(0, -1), 10))
  return addCalendarMonthsUtc(base, Number.parseInt(period.slice(0, -1), 10) * 12)
}

export function resolveNextTenantExpiry(
  currentExpiresAt: Date | null,
  period: TenantValidityPeriod,
  mode: TenantRenewMode = 'extend',
  now = new Date(),
): Date | null {
  if (period === 'permanent') return null
  const anchor =
    mode === 'extend' && currentExpiresAt !== null && currentExpiresAt.getTime() > now.getTime()
      ? currentExpiresAt
      : now
  return addTenantValidityPeriod(anchor, period)
}

export function isTenantExpired(tenant: { expiresAt?: Date | null }, now = new Date()): boolean {
  return tenant.expiresAt != null && tenant.expiresAt.getTime() <= now.getTime()
}

export function isTenantExpiringSoon(
  tenant: { status?: TenantStatus; expiresAt?: Date | null },
  now = new Date(),
): boolean {
  if (tenant.status && tenant.status !== 'active') return false
  if (!tenant.expiresAt) return false
  const remaining = tenant.expiresAt.getTime() - now.getTime()
  return remaining > 0 && remaining <= TENANT_EXPIRING_SOON_MS
}

export const SHOP_STATUSES = ['active', 'paused'] as const
export type ShopStatus = (typeof SHOP_STATUSES)[number]
export const DEFAULT_TENANT_ID = 'default'

// Foundation table because shops and other modules reference the tenant directly.
export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    maxShops: integer('max_shops').notNull().default(5),
    status: text('status').$type<TenantStatus>().notNull().default('active'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    suspendedAt: timestamp('suspended_at'),
    archivedAt: timestamp('archived_at'),
  },
  (t) => [check('tenants_max_shops_check', sql`${t.maxShops} >= 1`), check('tenants_status_check', sql`${t.status} in ('active', 'suspended', 'archived')`)],
)

export const activeTenantCondition = (now = new Date()) =>
  and(eq(tenants.status, 'active'), or(isNull(tenants.expiresAt), gt(tenants.expiresAt, now)))

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  // admin plugin: platform role ('superadmin' | 'user') and bans
  role: text('role').default('user'),
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  adminLocale: text('admin_locale', { enum: ['en', 'zh-CN'] }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const CHECKOUT_FIELD_RULES = ['hidden', 'optional', 'required'] as const
export type CheckoutFieldRule = (typeof CHECKOUT_FIELD_RULES)[number]

export const shops = pgTable('shops', {
  status: text('status').$type<ShopStatus>().notNull().default('active'),
  id: text('id').primaryKey(),
  tenantId: text('tenant_id')
    .notNull()
    .default(DEFAULT_TENANT_ID)
    .references(() => tenants.id),
  subdomain: text('subdomain')
    .notNull()
    .unique()
    .default(sql`'shop-' || replace(gen_random_uuid()::text, '-', '')`),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  logo: text('logo'),
  metadata: text('metadata'),
  // ISO 4217; all prices in this shop are in this currency. Not a Better Auth field —
  // organizations created through Better Auth get the DB default.
  currency: text('currency').notNull().default('USD'),
  // The language of this shop's storefront, a BCP 47 tag (en, fr, pt-BR). It decides how prices and dates are formatted,
  // the page's lang attribute, and (as themes gain locale files) which text a theme shows. Default English.
  language: text('language').notNull().default('en'),
  // Where the storefront lives (e.g. https://shop.acme.com): checkout links back to it
  storefrontUrl: text('storefront_url'),
  // Homepage <title> and meta description (Shopify: Online store → Preferences); null = shop name, none
  seoTitle: text('seo_title'),
  seoDescription: text('seo_description'),
  // Next order number (Shopify-style #1001, #1002…); taken under a row lock when an order is created
  nextOrderNumber: integer('next_order_number').notNull().default(1001),
  // Shopify taxesIncluded: prices already contain tax (EU/UK style); tax is extracted, not added
  taxesIncluded: boolean('taxes_included').notNull().default(false),
  // Shopify "Charge tax on shipping rates"
  taxShipping: boolean('tax_shipping').notNull().default(false),
  // Hours after which an unpaid order with no payment attempt open (bank transfer, or a payments app that was
  // unreachable at checkout) is cancelled and its stock put back on sale. null = never: the merchant cancels by hand.
  unpaidOrderExpiryHours: integer('unpaid_order_expiry_hours'),
  // Who issues the invoices (Settings → General → Business details): the legal name (the shop name when empty), a
  // postal address (one line per row) and the VAT or tax number. An EU invoice has to carry all three.
  legalName: text('legal_name'),
  businessAddress: text('business_address'),
  taxId: text('tax_id'),
  // Settings -> General -> Cookie banner. The storefront asks visitors before it runs scripts a merchant marked as needing
  // consent (analytics, marketing). Off: nothing is asked and those scripts run. The default storefront sets no such
  // cookies itself, so this only matters once scripts are added.
  cookieBanner: boolean('cookie_banner').notNull().default(false),
  // Settings -> General -> Customer accounts. Off: the storefront has no sign-in or account pages and its themes show no
  // Account link (checkout stays as a guest). A store that never had accounts is imported with this off.
  customerAccounts: boolean('customer_accounts').notNull().default(true),
  // Settings -> General -> Ship-to countries: ISO 3166-1 alpha-2 codes the shop sells to. Empty (the default) = one
  // market, no choice for the visitor. Two or more: the storefront can offer a country picker (a theme setting turns it on).
  shipToCountries: text('ship_to_countries')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  // Settings -> General -> Checkout fields (Shopify: Settings → Checkout → Customer information). The buyer's phone,
  // company and second address line at checkout: hidden, optional (behind "+ Add", the default) or required. Required
  // is enforced by the server too, so the Storefront API's complete refuses an order without it.
  checkoutPhone: text('checkout_phone').$type<CheckoutFieldRule>().notNull().default('optional'),
  checkoutCompany: text('checkout_company').$type<CheckoutFieldRule>().notNull().default('optional'),
  checkoutAddress2: text('checkout_address2').$type<CheckoutFieldRule>().notNull().default('optional'),
  // Optional platform shop template id this shop was initialized or provisioned from (no FK to avoid circular dependency with shop_templates.source_shop_id)
  templateId: text('template_id'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [check('shops_status_check', sql`${t.status} in ('active', 'paused')`), index('shops_tenant_idx').on(t.tenantId)])

export type Shop = typeof shops.$inferSelect

// Admin API scopes. write_* includes read_*. Staff-only areas (settings, staff, keys, tokens) have no scope:
// tokens can never reach them.
export const API_SCOPES = [
  'read_products',
  'write_products',
  'read_orders',
  'read_analytics',
  'write_orders',
  'read_customers',
  'write_customers',
  'read_discounts',
  'write_discounts',
  'read_gift_cards',
  'write_gift_cards',
  // Sales channels and what's published on them
  'read_publications',
  'write_publications',
  // Payments apps: resolve / reject the payment and refund sessions sent to them
  'read_payment_sessions',
  'write_payment_sessions',
  // AI apps: register the AI capabilities they provide (product descriptions, SEO…)
  'read_ai_capabilities',
  'write_ai_capabilities',
  // Carrier services: apps that quote shipping rates at checkout
  'read_shipping',
  'write_shipping',
  // Apps that email the shop's customers (review requests…) from the shop's own address, with its email settings
  'write_email',
  // Apps that add a script to the shop's online store (a reviews widget, a chat button…)
  'write_storefront',
  // The languages a shop publishes and the translations of its store content (translation apps)
  'read_translations',
  'write_translations',
  // Online store themes: design documents, Liquid files and revisions
  'read_themes',
  'write_themes',
] as const
export type ApiScope = (typeof API_SCOPES)[number]

// What each scope allows. The docs table is generated from this (apps/docs/scripts/generate-reference.ts), and
// being a Record, a new scope without a description fails typecheck.
export const API_SCOPE_DESCRIPTIONS: Record<ApiScope, string> = {
  read_products: 'Products, variants and collections',
  write_products: 'Products, variants and collections',
  read_orders: 'Orders',
  read_analytics: 'Read storefront traffic, funnel and behavior analytics',
  write_orders: 'Orders',
  read_customers: 'Customers',
  write_customers: 'Customers',
  read_discounts: 'Discounts',
  write_discounts: 'Discounts',
  read_gift_cards: 'Gift cards',
  write_gift_cards: 'Gift cards',
  read_publications: 'What is published on each sales channel',
  write_publications: 'What is published on each sales channel',
  read_payment_sessions: 'Payment and refund sessions sent to a payments app (apps only)',
  write_payment_sessions: 'Payment and refund sessions sent to a payments app (apps only)',
  read_ai_capabilities: 'The AI capabilities an app provides (apps only)',
  write_ai_capabilities: 'The AI capabilities an app provides (apps only)',
  read_shipping: 'Carrier services (apps only)',
  write_shipping: 'Register a carrier service (apps only)',
  write_email: "Send email to the shop's customers from the shop's address (apps only)",
  write_storefront: "Load the app's script on the shop's online store (apps only)",
  read_translations: 'The published languages and the translations of products, collections and pages',
  write_translations: 'The published languages and the translations of products, collections and pages',
  read_themes: 'Online store themes, drafts, code files and revision history',
  write_themes: 'Customize, publish, roll back and edit code of online store themes',
}

// custom: registered within a tenant (private apps). marketplace: synced from the connected marketplace,
// read-only here (the vendor edits it there). bundled: ships with this install and registers itself at startup,
// so it is not edited or deleted here either.
export const APP_SOURCES = ['custom', 'marketplace', 'bundled'] as const
export type AppSource = (typeof APP_SOURCES)[number]

export const apps = pgTable('apps', {
  tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  id: uuid('id').primaryKey().defaultRandom(),
  source: text('source').$type<AppSource>().notNull().default('custom'),
  // The app's id on the marketplace (marketplace apps only)
  marketplaceAppId: uuid('marketplace_app_id').unique(),
  name: text('name').notNull(),
  // Marketplace listing details (null for custom apps)
  tagline: text('tagline'),
  developerName: text('developer_name'),
  listingUrl: text('listing_url'),
  // No longer in the marketplace catalog: can't be installed anymore; existing installs keep working
  delistedAt: timestamp('delisted_at', { withTimezone: true }),
  description: text('description'),
  iconUrl: text('icon_url'),
  // Where "Open app" in the admin goes (the app's own UI)
  appUrl: text('app_url').notNull(),
  // OAuth redirect_uri must match one of these exactly. None: the app is installed in the admin (managed
  // install) and gets tokens with the token exchange / client credentials grants
  redirectUrls: text('redirect_urls').array().notNull(),
  // The most an installation can be granted; the authorize request may ask for fewer
  scopes: text('scopes').array().$type<ApiScope[]>().notNull(),
  // Public identifier (app_…)
  clientId: text('client_id').notNull().unique(),
  // Ed25519 public key (base64url): checks the app's client assertions. The private key never reaches us.
  publicKey: text('public_key'),
  createdById: text('created_by_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export type App = typeof apps.$inferSelect

// Secret admin API tokens (Authorization: Bearer sk_…) for apps and integrations, scoped to one shop.
// Only a SHA-256 hash is stored: the token is shown once, when it's created.
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    scopes: text('scopes').array().$type<ApiScope[]>().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    // Start of the token (e.g. sk_Ab12Cd), so staff can tell tokens apart
    tokenPrefix: text('token_prefix').notNull(),
    createdById: text('created_by_id').references(() => user.id, { onDelete: 'set null' }),
    // Set for an app installation's token (managed under Apps, not Settings → API tokens)
    appId: uuid('app_id').references((): AnyPgColumn => apps.id, { onDelete: 'cascade' }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('api_tokens_shop_idx').on(t.shopId)],
)

export type ApiToken = typeof apiTokens.$inferSelect
