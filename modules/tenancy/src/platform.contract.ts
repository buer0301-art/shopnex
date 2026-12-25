import { z } from 'zod'
import { createSelectSchema } from 'drizzle-zod'
import {
  shops,
  tenants,
  TENANT_RENEW_MODES,
  TENANT_STATUSES,
  TENANT_VALIDITY_PERIODS,
  SHOP_STATUSES,
} from '@shopnex/core/schema'
import {
  DOMAIN_SSL_MODES,
  PLATFORM_DOMAIN_SSL_STATUSES,
  TENANT_ROLES,
  SHOP_ROLES,
  STAFF_ROLES,
  tenantMembers,
  adminAuditLogs,
  platformDomains,
} from './tenancy.schema'

export const platformListInput = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(200).optional(),
})
export const TENANT_LIST_FILTERS = ['active', 'expiring', 'expired', 'suspended', 'archived'] as const
export type TenantListFilter = (typeof TENANT_LIST_FILTERS)[number]

export const tenantListInput = platformListInput.extend({ status: z.enum(TENANT_LIST_FILTERS).optional() })
export const tenantIdInput = z.object({ tenantId: z.string().min(1) })
export const tenantOutput = createSelectSchema(tenants, { status: () => z.enum(TENANT_STATUSES) })
export const tenantRenewInput = tenantIdInput.extend({
  validityPeriod: z.enum(TENANT_VALIDITY_PERIODS),
  mode: z.enum(TENANT_RENEW_MODES).default('extend'),
  note: z.string().trim().max(300).optional(),
})
export const tenantListItemOutput = tenantOutput.extend({
  shopsCount: z.number().int(),
  membersCount: z.number().int(),
})
export const tenantListOutput = z.object({ items: z.array(tenantListItemOutput), total: z.number().int() })
export const maxShopsInput = z.number().int().min(1).max(2147483647)
export const tenantNameInput = tenantIdInput.extend({ name: z.string().trim().min(1).max(100), maxShops: maxShopsInput.optional() })
export const tenantShopOutput = createSelectSchema(shops, { status: () => z.enum(SHOP_STATUSES) })
export const managedShopsOutput = z.object({ maxShops: z.number().int(), items: z.array(tenantShopOutput) })
export const shopStatusInput = tenantIdInput.extend({ shopId: z.string().min(1), status: z.enum(SHOP_STATUSES) })
export const tenantShopListOutput = z.object({ items: z.array(tenantShopOutput), total: z.number().int() })
export const tenantMemberOutput = createSelectSchema(tenantMembers, { role: () => z.enum(TENANT_ROLES) })
export const tenantMemberListOutput = z.object({
  items: z.array(tenantMemberOutput.extend({ name: z.string(), email: z.string() })),
  total: z.number().int(),
})
export const tenantMemberIdInput = tenantIdInput.extend({ userId: z.string().min(1) })
export const tenantMemberInput = tenantMemberIdInput.extend({ role: z.enum(TENANT_ROLES) })
const identityInput = tenantIdInput.extend({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().pipe(z.email()) })
export const tenantAdminInput = identityInput.extend({ role: z.enum(['owner', 'admin']) })
const staffAccess = z.array(z.object({ shopId: z.string().min(1), role: z.enum(STAFF_ROLES) })).min(1)
export const staffCreateInput = identityInput.extend({ access: staffAccess })
export const staffAccessInput = tenantMemberIdInput.extend({ access: staffAccess })
export const directMemberOutput = z.object({
  member: tenantMemberOutput,
  temporaryPassword: z.string().nullable(),
  accountCreated: z.boolean(),
})
export const tenantShopAccessInput = tenantMemberIdInput.extend({
  shopId: z.string().min(1),
  role: z.enum(SHOP_ROLES).nullable(),
})
export const tenantAuditOutput = z.object({
  items: z.array(createSelectSchema(adminAuditLogs)),
  total: z.number().int(),
})

export const tenantCreatedOutput = z.object({
  tenant: tenantOutput,
  shop: createSelectSchema(shops),
  temporaryPassword: z.string().nullable(),
  created: z.boolean(),
  accountCreated: z.boolean(),
})

export const platformOverviewOutput = z.object({
  shops: z.number().int(),
  users: z.number().int(),
  newShops: z.number().int(),
  newUsers: z.number().int(),
  recentDays: z.number().int(),
  activeTenants: z.number().int(),
  expiringTenants: z.number().int(),
  expiredTenants: z.number().int(),
  pendingDomains: z.number().int(),
})
export const platformShopListOutput = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      subdomain: z.string(),
      tenantId: z.string(),
      tenantName: z.string(),
      status: z.enum(TENANT_STATUSES),
      tenantExpiresAt: z.date().nullable(),
      shopStatus: z.enum(SHOP_STATUSES),
      currency: z.string(),
      createdAt: z.date(),
      members: z.number().int(),
      orders: z.number().int(),
      ownerEmail: z.string().nullable(),
    }),
  ),
  total: z.number().int(),
})
export const platformUserListInput = platformListInput.extend({ status: z.enum(['active', 'banned']).optional() })
export const platformUserOutput = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string().nullable(),
  banned: z.boolean().nullable(),
  createdAt: z.date(),
  shops: z.number().int(),
})
export const platformUserDetailOutput = platformUserOutput.extend({
  banReason: z.string().nullable(),
  banExpires: z.date().nullable(),
  tenants: z.number().int(),
})
export const platformUserIdInput = z.object({ userId: z.string().min(1) })
export const platformUserBanInput = platformUserIdInput.extend({ reason: z.string().trim().min(1).max(500) })

export const platformDomainOutput = createSelectSchema(platformDomains, {
  status: () => z.enum(['pending', 'verified', 'disabled']),
  dnsStatus: () => z.enum(['unchecked', 'valid', 'failed']),
  sslMode: () => z.enum(DOMAIN_SSL_MODES),
  sslStatus: () => z.enum(PLATFORM_DOMAIN_SSL_STATUSES),
  dnsResult: () =>
    z
      .object({
        host: z.string(),
        expected: z.array(z.string()),
        actual: z.array(z.string()),
        error: z.string().nullable(),
      })
      .nullable(),
})
export const platformDomainsOutput = z.object({
  primary: platformDomainOutput.nullable(),
  candidate: platformDomainOutput.nullable(),
  publicIngress: z.string().nullable(),
  directIngress: z.string().nullable(),
  cloudflareEnabled: z.boolean(),
})
export const platformDomainIdInput = z.object({ id: z.string().min(1) })
export const platformDomainConfigureInput = z.object({
  rootDomain: z.string().trim().min(1).max(300),
  makePrimary: z.boolean().default(false),
  confirmed: z.boolean().default(false),
  expectedPrimaryId: z.string().nullable().default(null),
})
export const platformDomainSslConfigureInput = z.discriminatedUnion('mode', [
  z.object({
    id: z.string().min(1),
    mode: z.literal('auto'),
    autoRenew: z.boolean().default(true),
  }),
  z.object({
    id: z.string().min(1),
    mode: z.literal('custom'),
    certificatePem: z.string().trim().min(1, 'Paste or upload a PEM certificate').max(100_000),
    privateKeyPem: z.string().trim().min(1, 'Paste or upload a PEM private key').max(50_000),
  }),
])

export const PLATFORM_S3_PRESETS = ['aws', 'r2', 'spaces', 'b2', 'minio', 'other'] as const
export type PlatformS3Preset = (typeof PLATFORM_S3_PRESETS)[number]

export const configValueSourceSchema = z.enum(['database', 'env', 'unset'])

export const platformEdgeSettingsOutput = z.object({
  publicIngress: z.string().nullable(),
  publicIngressSource: configValueSourceSchema,
  envPublicIngress: z.string().nullable(),
  directIngress: z.string().nullable(),
  directIngressSource: configValueSourceSchema,
  envDirectIngress: z.string().nullable(),
  cloudflareZoneId: z.string().nullable(),
  cloudflareZoneIdSource: configValueSourceSchema,
  envCloudflareZoneId: z.string().nullable(),
  hasCloudflareApiToken: z.boolean(),
  hasDatabaseCloudflareApiToken: z.boolean(),
  cloudflareApiTokenSource: configValueSourceSchema,
  cloudflareCustomCertEnabled: z.boolean(),
  cloudflareCustomCertSource: configValueSourceSchema,
  cloudflareReady: z.boolean(),
  originTls: z.object({
    configured: z.boolean(),
    source: z.enum(['database', 'unset']),
    issuer: z.string().nullable(),
    expiresAt: z.date().nullable(),
    status: z.enum(['valid', 'expiring', 'failed']).nullable(),
    subjectAltNames: z.array(z.string()),
  }),
  updatedAt: z.date().nullable(),
})

export const platformEdgeSettingsInput = z.object({
  publicIngress: z.string().trim().max(300).nullable().optional(),
  directIngress: z.string().trim().max(300).nullable().optional(),
  cloudflareZoneId: z.string().trim().max(100).nullable().optional(),
  cloudflareApiToken: z.string().trim().max(512).optional(),
  clearCloudflareApiToken: z.boolean().optional(),
  cloudflareCustomCertEnabled: z.boolean().nullable().optional(),
})

export const platformCloudflareTestInput = z.object({
  zoneId: z.string().trim().max(100).optional(),
  apiToken: z.string().trim().max(512).optional(),
})

export const platformCloudflareTestOutput = z.object({
  ok: z.boolean(),
  zoneId: z.string().nullable(),
  zoneName: z.string().nullable(),
  zoneStatus: z.string().nullable(),
  customHostnamesAccess: z.boolean(),
  error: z.string().nullable(),
})

export const platformOriginTlsInput = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set'),
    certificatePem: z.string().trim().min(1, 'Paste or upload a PEM certificate').max(100_000),
    privateKeyPem: z.string().trim().min(1, 'Paste or upload a PEM private key').max(50_000),
  }),
  z.object({
    action: z.literal('clear'),
  }),
])

const httpUrl = z.url({ protocol: /^https?$/ }).max(500)

export const platformS3Input = z.object({
  preset: z.enum(PLATFORM_S3_PRESETS),
  endpoint: httpUrl,
  region: z.string().trim().min(1).max(64),
  bucket: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,62}$/, 'Use the bucket name exactly as your provider shows it'),
  accessKeyId: z.string().trim().min(1).max(256),
  secretAccessKey: z.string().trim().max(512).optional(),
  publicUrl: httpUrl,
  forcePathStyle: z.boolean(),
  publicAcl: z.boolean(),
})

export const platformStorageInput = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('local') }),
  z.object({ provider: z.literal('s3'), s3: platformS3Input }),
])

export const platformStorageOutput = z.object({
  provider: z.enum(['s3', 'local']),
  source: configValueSourceSchema,
  s3: z
    .object({
      hasSecret: z.boolean(),
      preset: z.enum(PLATFORM_S3_PRESETS),
      endpoint: z.string(),
      region: z.string(),
      bucket: z.string(),
      accessKeyId: z.string(),
      publicUrl: z.string(),
      forcePathStyle: z.boolean(),
      publicAcl: z.boolean().optional(),
    })
    .nullable(),
})

export const platformStorageTestOutput = z.object({
  ok: z.boolean(),
  steps: z.array(z.object({ step: z.string(), ok: z.boolean(), error: z.string().optional() })),
})

export const platformSystemSettingsOutput = z.object({
  edge: platformEdgeSettingsOutput,
  storage: platformStorageOutput,
  runtime: z.object({
    tenancyMode: z.enum(['single', 'multi']),
    openSignup: z.boolean(),
    appUrl: z.string().nullable(),
    platformUrl: z.string().nullable(),
    clientIpHeader: z.string(),
    certsDir: z.string(),
    filesDir: z.string(),
  }),
})

export * from './shop-templates.contract'
