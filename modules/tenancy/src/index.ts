export { DEFAULT_SHOP_ID, ROOT_DOMAIN, TENANCY_MODE, isMultiTenant, isOpenSignup, type TenancyMode } from './config'
export {
  PUBLISHABLE_KEY_HEADER,
  resolveAdminShop,
  resolveStorefrontShop,
  type AdminTenant,
  type ShopRole,
  type StorefrontResolution,
} from './resolve'
export {
  API_TOKEN_PREFIX,
  createApiToken,
  listApiTokens,
  mintToken,
  publicFields as publicTokenFields,
  resolveApiToken,
  touchToken,
  revokeApiToken,
  revokeTokenById,
} from './api-tokens'
export { API_SCOPES, type ApiScope, type ApiToken } from '@shopnex/core/schema'
export {
  addMember,
  ensureDefaultShop,
  getFirstMembership,
  getEffectiveShopRole,
  canActInShop,
  getShopById,
  hostedCheckoutUrl,
  listSwitchableShops,
  updateShop,
  withStorefrontUrl,
} from './shops'
export { createShop, createPersonalTenant, allocateShopSubdomain, nameSlug, NEW_SHOP_NAME } from './provisioning'
export * as staffService from './staff'
export { StaffError, type StaffErrorCode } from './staff'
export * as platformService from './platform'
export * as domainService from './domains'
export { DomainError, challengeHost, type DomainErrorCode } from './domains'
export { RESERVED_SLUGS, isSubdomainSlug, subdomainSlug, subdomainUrl, type RootDomain } from './subdomains'
export {
  assignDefaultTenantOwner,
  getTenantAccess,
  hasShopTenantMembership,
  isShopActive,
  isTenantActive,
  listExpiredUserTenants,
} from './tenants'
export { DEFAULT_TENANT_ID, TENANT_STATUSES, type TenantStatus } from '@shopnex/core/schema'
export * as tenantService from './tenant-management'
export { TenantError } from './tenancy.errors'
export * as platformDomainService from './platform-domains'
export * as platformSettingsService from './platform-settings'
export { invalidateEdgeSettingsCache } from './platform-settings'
export * as certificateService from './certificates'
export * as cloudflareSaas from './cloudflare-saas'
export * as cloudflareCache from './cloudflare-cache'
export {
  configureResolutionCacheForTests,
  invalidateStorefrontResolutionCache,
} from './resolution-cache'
export { startSslWorker, sweepCertificateExpirations, syncPendingCloudflareDomains } from './ssl-worker'

export * as teamService from './tenant-team'
export type { StaffAccess } from './tenant-team'
export * as shopTemplateService from './shop-templates'
