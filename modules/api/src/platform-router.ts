import { randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { addDirectMember, resetStaffPassword, createTenant, createImpersonation, revokeImpersonation, isSuperAdmin, resetUserPassword, setUserBanned } from '@shopnex/auth'
import { impersonationCreateInput, impersonationCreatedOutput, impersonationRevokeInput } from '@shopnex/auth/contract'
import { db } from '@shopnex/db'
import { platformEmailService } from '@shopnex/email'
import {
  platformEmailInput,
  platformEmailSettingsOutput,
  smtpInput,
  testResultOutput,
} from '@shopnex/email/contract'
import { platformStorageService } from '@shopnex/files'
import { cloneShop } from './clone-shop'
import {
  TENANCY_MODE,
  cloudflareSaas,
  isOpenSignup,
  platformDomainService,
  platformService,
  platformSettingsService,
  shopTemplateService,
  teamService,
  tenantService,
} from '@shopnex/tenancy'
import { adminAuditLogs } from '@shopnex/tenancy/schema'
import {
  platformListInput,
  tenantListInput,
  tenantIdInput,
  tenantOutput,
  tenantListOutput,
  tenantNameInput,
  tenantRenewInput,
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
  platformDomainSslConfigureInput,
  platformEdgeSettingsInput,
  platformEdgeSettingsOutput,
  platformCloudflareTestInput,
  platformCloudflareTestOutput,
  platformOriginTlsInput,
  platformS3Input,
  platformStorageInput,
  platformStorageOutput,
  platformStorageTestOutput,
  platformSystemSettingsOutput,
  platformTemplateListInput,
  platformTemplateListOutput,
  platformTemplateIdInput,
  platformTemplateDetailOutput,
  platformTemplateCreateInput,
  platformTemplateUpdateInput,
  platformTemplateStatusInput,
  platformTemplateSyncShopInput,
  platformTemplateApplyInput,
  platformTemplateApplyOutput,
  platformTemplateBundleSchema,
  platformTemplateImportInput,
  merchantTemplateListOutput,
} from '@shopnex/tenancy/contract'
import { authed } from './orpc'

// Platform administration must remain available even when every tenant is suspended.
const platformOnly = authed.use(({ context, next }) => {
  if (!isSuperAdmin(context.user)) throw new ORPCError('FORBIDDEN', { message: 'Superadmin required' })
  return next()
})

const keepSavedSecret = (secret: string | undefined) => (secret === '' ? undefined : secret)

function toEdgeSettingsView(edge: platformSettingsService.EffectiveEdgeSettings) {
  return {
    publicIngress: edge.publicIngress,
    publicIngressSource: edge.publicIngressSource,
    envPublicIngress: edge.envPublicIngress,
    directIngress: edge.directIngress,
    directIngressSource: edge.directIngressSource,
    envDirectIngress: edge.envDirectIngress,
    cloudflareZoneId: edge.cloudflareZoneId,
    cloudflareZoneIdSource: edge.cloudflareZoneIdSource,
    envCloudflareZoneId: edge.envCloudflareZoneId,
    hasCloudflareApiToken: edge.hasCloudflareApiToken,
    hasDatabaseCloudflareApiToken: edge.hasDatabaseCloudflareApiToken,
    cloudflareApiTokenSource: edge.cloudflareApiTokenSource,
    cloudflareCustomCertEnabled: edge.cloudflareCustomCertEnabled,
    cloudflareCustomCertSource: edge.cloudflareCustomCertSource,
    cloudflareReady: Boolean(edge.cloudflareZoneId && edge.hasCloudflareApiToken),
    originTls: edge.originTls,
    updatedAt: edge.updatedAt,
  }
}

function readRuntimeSettingsView() {
  return {
    tenancyMode: TENANCY_MODE,
    openSignup: isOpenSignup,
    appUrl: process.env.APP_URL?.trim() || null,
    platformUrl: process.env.PLATFORM_URL?.trim() || null,
    clientIpHeader: process.env.CLIENT_IP_HEADER?.trim() || 'x-forwarded-for',
    certsDir: process.env.CERTS_DIR?.trim() || '.data/certs',
    filesDir: process.env.FILES_DIR?.trim() || '.data/files',
  }
}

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
    configureSsl: platformOnly
      .route({ method: 'POST', path: '/platform/domains/{id}/ssl/configure' })
      .input(platformDomainSslConfigureInput)
      .output(platformDomainOutput)
      .handler(({ input, context }) => platformDomainService.configureSsl(context.user.id, input)),
  },
  settings: {
    get: platformOnly
      .route({ method: 'GET', path: '/platform/settings/system' })
      .output(platformSystemSettingsOutput.extend({ email: platformEmailSettingsOutput }))
      .handler(async () => {
        const [edge, storage, email] = await Promise.all([
          platformSettingsService.getEffectiveEdgeSettings(),
          platformStorageService.getPlatformStorageSettings(),
          platformEmailService.getPlatformEmailSettings(db),
        ])
        return {
          edge: toEdgeSettingsView(edge),
          storage,
          email,
          runtime: readRuntimeSettingsView(),
        }
      }),
    updateEdge: platformOnly
      .route({ method: 'PUT', path: '/platform/settings/edge' })
      .input(platformEdgeSettingsInput)
      .output(platformEdgeSettingsOutput)
      .handler(async ({ input, context }) => {
        const updated = await platformSettingsService.updateEdgeSettings(context.user.id, {
          ...input,
          cloudflareApiToken: keepSavedSecret(input.cloudflareApiToken),
        })
        return toEdgeSettingsView(updated)
      }),
    testCloudflare: platformOnly
      .route({ method: 'POST', path: '/platform/settings/cloudflare/test' })
      .input(platformCloudflareTestInput)
      .output(platformCloudflareTestOutput)
      .handler(({ input, context }) =>
        cloudflareSaas.testCloudflareConnection(context.user.id, {
          zoneId: input.zoneId,
          apiToken: keepSavedSecret(input.apiToken),
        }),
      ),
    updateOriginTls: platformOnly
      .route({ method: 'PUT', path: '/platform/settings/origin-tls' })
      .input(platformOriginTlsInput)
      .output(platformEdgeSettingsOutput)
      .handler(async ({ input, context }) => {
        const updated = await platformSettingsService.updateOriginTlsCertificate(context.user.id, input)
        return toEdgeSettingsView(updated)
      }),
    updateStorage: platformOnly
      .route({ method: 'PUT', path: '/platform/settings/storage' })
      .input(platformStorageInput)
      .output(platformStorageOutput)
      .handler(async ({ input, context }) => {
        await tenantService.requirePlatformAdmin(context.user.id)
        const result =
          input.provider === 'local'
            ? await platformStorageService.usePlatformLocal()
            : await platformStorageService.usePlatformS3({
                ...input.s3,
                secretAccessKey: keepSavedSecret(input.s3.secretAccessKey),
              })
        await db.insert(adminAuditLogs).values({
          id: randomUUID(),
          actorUserId: context.user.id,
          action: 'settings.storage.update',
          resourceType: 'platform_storage',
          resourceId: 'default',
          metadataJson:
            input.provider === 'local'
              ? { provider: 'local' }
              : {
                  provider: 's3',
                  preset: input.s3.preset,
                  endpoint: input.s3.endpoint,
                  bucket: input.s3.bucket,
                  publicUrl: input.s3.publicUrl,
                },
        })
        return result
      }),
    testStorage: platformOnly
      .route({ method: 'POST', path: '/platform/settings/storage/test' })
      .input(platformS3Input)
      .output(platformStorageTestOutput)
      .handler(async ({ input, context }) => {
        await tenantService.requirePlatformAdmin(context.user.id)
        return platformStorageService.testPlatformStorage({
          ...input,
          secretAccessKey: keepSavedSecret(input.secretAccessKey),
        })
      }),
    updateEmail: platformOnly
      .route({ method: 'PUT', path: '/platform/settings/email' })
      .input(platformEmailInput)
      .output(platformEmailSettingsOutput)
      .handler(async ({ input, context }) => {
        await tenantService.requirePlatformAdmin(context.user.id)
        const result =
          input.provider === 'off'
            ? await platformEmailService.turnOffPlatformEmail(db)
            : await platformEmailService.usePlatformSmtp(
                {
                  ...input.smtp,
                  password: keepSavedSecret(input.smtp.password),
                },
                db,
              )
        await db.insert(adminAuditLogs).values({
          id: randomUUID(),
          actorUserId: context.user.id,
          action: 'settings.email.update',
          resourceType: 'platform_email',
          resourceId: 'default',
          metadataJson:
            input.provider === 'off'
              ? { provider: 'off' }
              : {
                  provider: 'smtp',
                  preset: input.smtp.preset,
                  host: input.smtp.host,
                  port: input.smtp.port,
                  fromEmail: input.smtp.fromEmail,
                },
        })
        return result
      }),
    testEmail: platformOnly
      .route({ method: 'POST', path: '/platform/settings/email/test' })
      .input(smtpInput)
      .output(testResultOutput)
      .handler(async ({ input, context }) => {
        await tenantService.requirePlatformAdmin(context.user.id)
        return platformEmailService.testPlatformEmail(
          {
            ...input,
            password: keepSavedSecret(input.password),
          },
          context.user.email,
          db,
        )
      }),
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
  templates: {
    list: platformOnly
      .route({ method: 'GET', path: '/platform/templates' })
      .input(platformTemplateListInput)
      .output(platformTemplateListOutput)
      .handler(({ input }) => shopTemplateService.listPlatformTemplates(input)),
    get: platformOnly
      .route({ method: 'GET', path: '/platform/templates/{id}' })
      .input(platformTemplateIdInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input }) => shopTemplateService.getPlatformTemplate(input.id)),
    syncBuiltin: platformOnly
      .route({ method: 'POST', path: '/platform/templates/sync-builtin' })
      .output(platformTemplateListOutput)
      .handler(({ context }) => shopTemplateService.syncBuiltinPlatformTemplates(context.user.id)),
    create: platformOnly
      .route({ method: 'POST', path: '/platform/templates' })
      .input(platformTemplateCreateInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) => shopTemplateService.createPlatformTemplate(context.user.id, input)),
    import: platformOnly
      .route({ method: 'POST', path: '/platform/templates/import' })
      .input(platformTemplateImportInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) => shopTemplateService.importPlatformTemplateBundle(context.user.id, input)),
    export: platformOnly
      .route({ method: 'GET', path: '/platform/templates/{id}/export' })
      .input(platformTemplateIdInput)
      .output(platformTemplateBundleSchema)
      .handler(({ input, context }) => shopTemplateService.exportPlatformTemplateBundle(context.user.id, input.id)),
    update: platformOnly
      .route({ method: 'PATCH', path: '/platform/templates/{id}' })
      .input(platformTemplateUpdateInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) => shopTemplateService.updatePlatformTemplate(context.user.id, input)),
    setStatus: platformOnly
      .route({ method: 'POST', path: '/platform/templates/{id}/status' })
      .input(platformTemplateStatusInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) =>
        shopTemplateService.setPlatformTemplateStatus(context.user.id, input.id, input.status),
      ),
    setDefault: platformOnly
      .route({ method: 'POST', path: '/platform/templates/{id}/default' })
      .input(platformTemplateIdInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) => shopTemplateService.setDefaultPlatformTemplate(context.user.id, input.id)),
    syncFromShop: platformOnly
      .route({ method: 'POST', path: '/platform/templates/{id}/sync-shop' })
      .input(platformTemplateSyncShopInput)
      .output(platformTemplateDetailOutput)
      .handler(({ input, context }) => shopTemplateService.syncPlatformTemplateFromShop(context.user.id, input)),
    apply: platformOnly
      .route({ method: 'POST', path: '/platform/templates/{id}/apply' })
      .input(platformTemplateApplyInput)
      .output(platformTemplateApplyOutput)
      .handler(({ input, context }) => shopTemplateService.applyPlatformTemplateToShop(context.user.id, input)),
    delete: platformOnly
      .route({ method: 'DELETE', path: '/platform/templates/{id}' })
      .input(platformTemplateIdInput)
      .output(deletedOutput)
      .handler(({ input, context }) => shopTemplateService.deletePlatformTemplate(context.user.id, input.id)),
  },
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
    renew: platformOnly
      .route({ method: 'POST', path: '/platform/tenants/{tenantId}/renew' })
      .input(tenantRenewInput)
      .output(tenantOutput)
      .handler(({ input, context }) => tenantService.renewTenant(context.user.id, input)),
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
  templates: tenantManager
    .route({ method: 'GET', path: '/admin/tenants/templates' })
    .output(merchantTemplateListOutput)
    .handler(() => shopTemplateService.listActiveMerchantTemplates()),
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
