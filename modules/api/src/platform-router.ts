import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { addDirectMember, resetStaffPassword, createTenant, createImpersonation, revokeImpersonation, isSuperAdmin, resetUserPassword, setUserBanned } from '@shopnex/auth'
import { impersonationCreateInput, impersonationCreatedOutput, impersonationRevokeInput } from '@shopnex/auth/contract'
import { cloneShop } from './clone-shop'
import { teamService, tenantService, platformService, platformDomainService } from '@shopnex/tenancy'
import {
  platformListInput,
  tenantListInput,
  tenantIdInput,
  tenantOutput,
  tenantListOutput,
  tenantNameInput,
  tenantShopListOutput,
  tenantMemberOutput,
  tenantMemberListOutput,
  tenantMemberIdInput,
  tenantMemberInput,
  tenantAdminInput,
  directMemberOutput,
  staffCreateInput,
  staffAccessInput,
  shopStatusInput,
  tenantShopOutput,
  managedShopsOutput,
  deletedOutput,
  tenantShopAccessInput,
  tenantAuditOutput,
  tenantCreateInput,
  tenantCreatedOutput,
  tenantShopCreateInput,
  platformOverviewOutput,
  platformShopListOutput,
  platformUserListInput,
  platformUserOutput,
  platformUserDetailOutput,
  platformUserIdInput,
  platformUserBanInput,
  platformDomainOutput,
  platformDomainsOutput,
  platformDomainIdInput,
  platformDomainConfigureInput,
} from '@shopnex/tenancy/contract'
import { authed } from './orpc'

// Platform administration must remain available even when every tenant is suspended.
const platformOnly = authed.use(({ context, next }) => {
  if (!isSuperAdmin(context.user)) throw new ORPCError('FORBIDDEN', { message: 'Superadmin required' })
  return next()
})

export const platform = {
  impersonation: {
    create: platformOnly
      .route({ method: 'POST', path: '/platform/impersonation' })
      .input(impersonationCreateInput)
      .output(impersonationCreatedOutput)
      .handler(({ input, context }) => createImpersonation(context, context.headers, input)),
    revoke: platformOnly
      .route({ method: 'POST', path: '/platform/impersonation/{id}/revoke' })
      .input(impersonationRevokeInput)
      .output(z.object({ ok: z.boolean() }))
      .handler(({ input, context }) => revokeImpersonation(context, input.id)),
  },
  domains: {
    get: platformOnly
      .route({ method: 'GET', path: '/platform/domains' })
      .output(platformDomainsOutput)
      .handler(() => platformDomainService.getDomains()),
    configure: platformOnly
      .route({ method: 'POST', path: '/platform/domains' })
      .input(platformDomainConfigureInput)
      .output(platformDomainOutput)
      .handler(({ input, context }) => platformDomainService.configureDomain(context.user.id, input)),
    verify: platformOnly
      .route({ method: 'POST', path: '/platform/domains/{id}/verify' })
      .input(platformDomainIdInput)
      .output(platformDomainOutput)
      .handler(({ input, context }) => platformDomainService.verifyDomain(context.user.id, input.id)),
    checkDns: platformOnly
      .route({ method: 'POST', path: '/platform/domains/{id}/dns' })
      .input(platformDomainIdInput)
      .output(platformDomainOutput)
      .handler(({ input, context }) => platformDomainService.checkDns(context.user.id, input.id)),
    checkSsl: platformOnly
      .route({ method: 'POST', path: '/platform/domains/{id}/ssl' })
      .input(platformDomainIdInput)
      .output(platformDomainOutput)
      .handler(({ input, context }) => platformDomainService.checkSsl(context.user.id, input.id)),
  },
  overview: platformOnly
    .route({ method: 'GET', path: '/platform' })
    .output(platformOverviewOutput)
    .handler(() => platformService.overview()),
  shops: platformOnly
    .route({ method: 'GET', path: '/platform/shops' })
    .input(tenantListInput)
    .output(platformShopListOutput)
    .handler(({ input }) => platformService.listShops(input)),
  tenants: {
    create: platformOnly
      .route({ method: 'POST', path: '/platform/tenants' })
      .input(tenantCreateInput)
      .output(tenantCreatedOutput)
      .handler(({ input, context }) => createTenant(context.user.id, input)),
    list: platformOnly
      .route({ method: 'GET', path: '/platform/tenants' })
      .input(tenantListInput)
      .output(tenantListOutput)
      .handler(({ input }) => tenantService.listTenants(input)),
    get: platformOnly
      .route({ method: 'GET', path: '/platform/tenants/{tenantId}' })
      .input(tenantIdInput)
      .output(tenantOutput)
      .handler(({ input }) => tenantService.getTenant(input.tenantId)),
    update: platformOnly
      .route({ method: 'PATCH', path: '/platform/tenants/{tenantId}' })
      .input(tenantNameInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.updateTenant(context.user.id, input.tenantId, input.name, input.maxShops)),
    suspend: platformOnly
      .route({ method: 'POST', path: '/platform/tenants/{tenantId}/suspend' })
      .input(tenantIdInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.changeTenantStatus(context.user.id, input.tenantId, 'suspend')),
    resume: platformOnly
      .route({ method: 'POST', path: '/platform/tenants/{tenantId}/resume' })
      .input(tenantIdInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.changeTenantStatus(context.user.id, input.tenantId, 'resume')),
    archive: platformOnly
      .route({ method: 'POST', path: '/platform/tenants/{tenantId}/archive' })
      .input(tenantIdInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.changeTenantStatus(context.user.id, input.tenantId, 'archive')),
    restore: platformOnly
      .route({ method: 'POST', path: '/platform/tenants/{tenantId}/restore' })
      .input(tenantIdInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.changeTenantStatus(context.user.id, input.tenantId, 'restore')),
    shops: {
      list: platformOnly
        .route({ method: 'GET', path: '/platform/tenants/{tenantId}/shops' })
        .input(platformListInput.extend(tenantIdInput.shape))
        .output(tenantShopListOutput)
        .handler(({ input }) => tenantService.listTenantShops(input.tenantId, input)),
    },
    members: {
      list: platformOnly
        .route({ method: 'GET', path: '/platform/tenants/{tenantId}/members' })
        .input(platformListInput.extend(tenantIdInput.shape))
        .output(tenantMemberListOutput)
        .handler(({ input, context }) => tenantService.listTenantMembers(context.user.id, input.tenantId, input)),
      add: platformOnly
        .route({ method: 'POST', path: '/platform/tenants/{tenantId}/members' })
        .input(tenantAdminInput)
        .output(directMemberOutput)
        .handler(({ input, context }) => addDirectMember(context.user.id, input.tenantId, input)),
      updateRole: platformOnly
        .route({ method: 'PATCH', path: '/platform/tenants/{tenantId}/members/{userId}' })
        .input(tenantMemberInput)
        .output(tenantMemberOutput)
        .handler(({ input, context }) =>
          tenantService.changeTenantMember(context.user.id, input.tenantId, input.userId, input.role),
        ),
      remove: platformOnly
        .route({ method: 'DELETE', path: '/platform/tenants/{tenantId}/members/{userId}' })
        .input(tenantMemberIdInput)
        .output(tenantMemberOutput)
        .handler(({ input, context }) =>
          tenantService.changeTenantMember(context.user.id, input.tenantId, input.userId, null),
        ),
    },
    shopAccess: platformOnly
      .route({ method: 'PUT', path: '/platform/tenants/{tenantId}/shops/{shopId}/members/{userId}' })
      .input(tenantShopAccessInput)
      .output(z.object({ ok: z.boolean() }))
      .handler(({ input, context }) =>
        tenantService.grantShopAccess(context.user.id, input.tenantId, input.shopId, input.userId, input.role),
      ),
    audit: platformOnly
      .route({ method: 'GET', path: '/platform/tenants/{tenantId}/audit' })
      .input(platformListInput.extend(tenantIdInput.shape))
      .output(tenantAuditOutput)
      .handler(({ input }) => tenantService.listTenantAudit(input.tenantId, input)),
  },
  users: {
    get: platformOnly
      .route({ method: 'GET', path: '/platform/users/{userId}' })
      .input(platformUserIdInput)
      .output(platformUserDetailOutput)
      .handler(({ input }) => platformService.getUser(input.userId)),
    ban: platformOnly
      .route({ method: 'POST', path: '/platform/users/{userId}/ban' })
      .input(platformUserBanInput)
      .output(platformUserDetailOutput)
      .handler(({ input, context }) => setUserBanned(context.user.id, input.userId, true, input.reason)),
    unban: platformOnly
      .route({ method: 'POST', path: '/platform/users/{userId}/unban' })
      .input(platformUserIdInput)
      .output(platformUserDetailOutput)
      .handler(({ input, context }) => setUserBanned(context.user.id, input.userId, false)),
    resetPassword: platformOnly
      .route({ method: 'POST', path: '/platform/users/{userId}/reset-password' })
      .input(platformUserIdInput)
      .output(z.object({ user: platformUserDetailOutput, temporaryPassword: z.string() }))
      .handler(({ input, context }) => resetUserPassword(context.user.id, input.userId)),
    list: platformOnly
      .route({ method: 'GET', path: '/platform/users' })
      .input(platformUserListInput)
      .output(z.object({ items: z.array(platformUserOutput), total: z.number().int() }))
      .handler(({ input }) => platformService.listUsers(input)),
  },
}

const tenantManager = authed.use(({ context, next }) => {
  if (context.session.platformImpersonation)
    throw new ORPCError('FORBIDDEN', { message: 'Exit Platform impersonation first' })
  return next()
})

export const tenantManagement = {
  shops: {
    list: tenantManager
      .route({ method: 'GET', path: '/admin/tenants/{tenantId}/shops' })
      .input(tenantIdInput)
      .output(managedShopsOutput)
      .handler(({ input, context }) => tenantService.managedShops(context.user.id, input.tenantId)),
    create: tenantManager
      .route({ method: 'POST', path: '/admin/tenants/{tenantId}/shops' })
      .input(tenantShopCreateInput)
      .output(tenantShopOutput)
      .handler(({ input, context }) => {
        const { clone } = input
        return tenantService.createTenantShop(
          context.user.id, input.tenantId, input,
          clone ? (tx, source, destination) => cloneShop(tx, source, destination, clone) : undefined,
        )
      }),
    status: tenantManager
      .route({ method: 'PATCH', path: '/admin/tenants/{tenantId}/shops/{shopId}' })
      .input(shopStatusInput)
      .output(tenantShopOutput)
      .handler(({ input, context }) => tenantService.changeShopStatus(context.user.id, input.tenantId, input.shopId, input.status)),
  },
  members: {
    list: tenantManager
      .route({ method: 'GET', path: '/admin/tenants/{tenantId}/members' })
      .input(platformListInput.extend(tenantIdInput.shape))
      .output(tenantMemberListOutput)
      .handler(async ({ input, context }) => {
        await tenantService.requireActiveManager(context.user.id, input.tenantId)
        return tenantService.listTenantMembers(context.user.id, input.tenantId, input)
      }),
    add: tenantManager
      .route({ method: 'POST', path: '/admin/tenants/{tenantId}/members' })
      .input(staffCreateInput)
      .output(directMemberOutput)
      .handler(({ input, context }) => addDirectMember(context.user.id, input.tenantId, { ...input, role: 'member' })),
    updateAccess: tenantManager
      .route({ method: 'PUT', path: '/admin/tenants/{tenantId}/members/{userId}/shops' })
      .input(staffAccessInput)
      .output(deletedOutput)
      .handler(({ input, context }) => teamService.updateStaff(context.user.id, input.tenantId, input.userId, input.access)),
    resetPassword: tenantManager
      .route({ method: 'POST', path: '/admin/tenants/{tenantId}/members/{userId}/reset-password' })
      .input(tenantMemberIdInput)
      .output(z.object({ temporaryPassword: z.string() }))
      .handler(({ input, context }) => resetStaffPassword(context.user.id, input.tenantId, input.userId)),
    remove: tenantManager
      .route({ method: 'DELETE', path: '/admin/tenants/{tenantId}/members/{userId}' })
      .input(tenantMemberIdInput)
      .output(deletedOutput)
      .handler(({ input, context }) => teamService.updateStaff(context.user.id, input.tenantId, input.userId, null)),
  },
}
