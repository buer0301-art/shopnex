import { z } from 'zod'
import { createSelectSchema } from 'drizzle-zod'
import { shops, tenants, TENANT_STATUSES, SHOP_STATUSES } from '@shopnex/core/schema'
import { TENANT_ROLES, SHOP_ROLES, STAFF_ROLES, tenantMembers, adminAuditLogs, platformDomains } from './tenancy.schema'

export const platformListInput = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(200).optional(),
})
export const tenantListInput = platformListInput.extend({ status: z.enum(TENANT_STATUSES).optional() })
export const tenantIdInput = z.object({ tenantId: z.string().min(1) })
export const tenantOutput = createSelectSchema(tenants, { status: () => z.enum(TENANT_STATUSES) })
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
  sslStatus: () => z.enum(['unchecked', 'valid', 'expiring', 'failed']),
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
})
export const platformDomainIdInput = z.object({ id: z.string().min(1) })
export const platformDomainConfigureInput = z.object({
  rootDomain: z.string().trim().min(1).max(300),
  makePrimary: z.boolean().default(false),
  confirmed: z.boolean().default(false),
  expectedPrimaryId: z.string().nullable().default(null),
})
