// The shapes of this module's API: what the Settings → Shop, Staff, Domains and API tokens routes take and answer. Plain Zod,
// no oRPC or server code.
import { createInsertSchema, createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { maxShopsInput } from './platform.contract'
import { DOMAIN_SSL_MODES, SHOP_DOMAIN_SSL_STATUSES, TENANT_ROLES, shopDomains } from './tenancy.schema'
import { API_SCOPES, CHECKOUT_FIELD_RULES, TENANT_VALIDITY_PERIODS, apiTokens, shops } from '@shopnex/core/schema'
import { canonicalLanguage } from '@shopnex/languages/contract'
import { isSubdomainSlug } from './subdomains'

const scopes = z.array(z.enum(API_SCOPES))

// ISO 4217 codes the runtime knows how to format (Node and browsers agree on this list)
export const CURRENCY_CODES: readonly string[] = Intl.supportedValuesOf('currency')

export const shopInput = createInsertSchema(shops, {
  name: (s) => s.trim().min(1).max(100),
  // Prices are stored in the shop's currency; existing orders keep the currency they were placed in
  currency: () => z.string().refine((c) => CURRENCY_CODES.includes(c), 'Choose a currency'),
  // A BCP 47 tag (en, fr, pt-BR); stored in its canonical form
  language: () =>
    z.string().refine((l) => canonicalLanguage(l) !== null, 'Use a language code such as en, fr or pt-BR'),
  // Checkout's "Continue shopping" link
  storefrontUrl: () => z.url({ protocol: /^https?$/ }).max(500),
  // The homepage's <title> and meta description; empty = the shop name, none
  seoTitle: (s) => s.trim().max(200),
  seoDescription: (s) => s.trim().max(500),
  // Hours until an unpaid order nobody is paying is cancelled and restocked; null = never (up to a year)
  unpaidOrderExpiryHours: () => z.number().int().min(1).max(8760).nullable(),
  // Printed on invoices; empty = not set (the invoice falls back to the shop name and says what is missing)
  legalName: (s) => s.trim().max(150),
  businessAddress: (s) => s.trim().max(500),
  taxId: (s) => s.trim().max(50),
  // ISO 3166-1 alpha-2, upper case
  shipToCountries: () => z.array(z.string().regex(/^[A-Z]{2}$/)).max(250),
  // Checkout fields: hidden, optional (the default) or required
  checkoutPhone: () => z.enum(CHECKOUT_FIELD_RULES),
  checkoutCompany: () => z.enum(CHECKOUT_FIELD_RULES),
  checkoutAddress2: () => z.enum(CHECKOUT_FIELD_RULES),
}).pick({
  name: true,
  currency: true,
  language: true,
  storefrontUrl: true,
  seoTitle: true,
  seoDescription: true,
  taxesIncluded: true,
  taxShipping: true,
  unpaidOrderExpiryHours: true,
  legalName: true,
  businessAddress: true,
  taxId: true,
  cookieBanner: true,
  customerAccounts: true,
  shipToCountries: true,
  checkoutPhone: true,
  checkoutCompany: true,
  checkoutAddress2: true,
})

export const shopOutput = createSelectSchema(shops).extend({
  checkoutPhone: z.enum(CHECKOUT_FIELD_RULES),
  checkoutCompany: z.enum(CHECKOUT_FIELD_RULES),
  checkoutAddress2: z.enum(CHECKOUT_FIELD_RULES),
  /** True when the Storefront URL is derived from the shop's domains and can't be set (multi-tenant mode) */
  storefrontUrlManaged: z.boolean(),
})

export const staffListOutput = z.object({
  members: z.array(z.object({
    userId: z.string(), name: z.string(), email: z.string(), role: z.enum(TENANT_ROLES), canResetPassword: z.boolean(),
    access: z.array(z.object({ shopId: z.string(), role: z.string() })),
  })),
})

// Settings → Domains. Normalised (scheme, path, case) and validated by the tenancy module.
export const domainInput = z.object({
  domain: z.string().trim().min(1).max(300),
  includeWww: z.boolean().optional(),
})

export const sslValidationRecordSchema = z.object({
  type: z.enum(['TXT', 'CNAME', 'HTTP']),
  name: z.string(),
  value: z.string(),
  purpose: z.enum(['ownership', 'ssl']).optional(),
})

const domainOutput = createSelectSchema(shopDomains)
  .pick({
    id: true,
    domain: true,
    isPrimary: true,
    verifiedAt: true,
    sslAutoRenew: true,
    sslIssuer: true,
    sslExpiresAt: true,
    sslCheckedAt: true,
    sslError: true,
    createdAt: true,
  })
  .extend({
    /** verifiedAt is set */
    verified: z.boolean(),
    sslMode: z.enum(DOMAIN_SSL_MODES),
    sslStatus: z.enum(SHOP_DOMAIN_SSL_STATUSES),
    sslValidationRecords: z.array(sslValidationRecordSchema),
    /** The DNS record that proves ownership */
    record: z.object({ type: z.literal('TXT'), name: z.string(), value: z.string() }),
  })
export const domainsListOutput = z.object({
  routing: z.boolean(),
  edgeIngress: z.string().nullable(),
  directIngress: z.string().nullable(),
  cloudflareEnabled: z.boolean(),
  cloudflareCustomCertEnabled: z.boolean(),
  domains: z.array(domainOutput),
})
export const domainVerifiedOutput = z.object({ verified: z.boolean(), domain: domainOutput })
export const domainCreatedOutput = domainOutput

export const domainSslConfigureInput = z.discriminatedUnion('mode', [
  z.object({
    id: z.uuid(),
    mode: z.literal('auto'),
    autoRenew: z.boolean().default(true),
  }),
  z.object({
    id: z.uuid(),
    mode: z.literal('custom'),
    certificatePem: z.string().trim().min(1, 'Paste or upload a PEM certificate').max(100_000),
    privateKeyPem: z.string().trim().min(1, 'Paste or upload a PEM private key').max(50_000),
  }),
])

// Settings → API tokens
export const apiTokenInput = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Grant at least one permission'),
})

export const apiTokenOutput = createSelectSchema(apiTokens, { scopes }).omit({ tokenHash: true })
export const apiTokenCreatedOutput = apiTokenOutput.extend({ token: z.string() })

/** Deleting something: `{ ok: true }` */
export const deletedOutput = z.object({ ok: z.boolean() })
export * from './platform.contract'
export const tenantCreateInput = z.object({
  maxShops: maxShopsInput.default(5),
  validityPeriod: z.enum(TENANT_VALIDITY_PERIODS).optional(),
  requestId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  shopName: z.string().trim().min(1).max(100),
  currency: z.string().refine((code) => CURRENCY_CODES.includes(code), 'Choose a currency'),
  adminName: z.string().trim().min(1).max(100),
  adminEmail: z.email().trim().toLowerCase(),
  subdomain: z.string().refine(isSubdomainSlug, 'Choose a valid shop subdomain').optional(),
  templateId: z.string().min(1).max(120).nullable().optional(),
})
export const tenantShopCreateInput = z.object({
  tenantId: z.string().min(1),
  requestId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  currency: z.string().refine((code) => CURRENCY_CODES.includes(code), 'Choose a currency'),
  clone: z.object({
    sourceShopId: z.string().min(1),
    themes: z.boolean(), fields: z.boolean(), catalog: z.boolean(),
  }).refine((options) => options.themes || options.fields || options.catalog, 'Select at least one item to copy').optional(),
  subdomain: z.string().refine(isSubdomainSlug, 'Choose a valid shop subdomain').optional(),
  templateId: z.string().min(1).max(120).nullable().optional(),
})
