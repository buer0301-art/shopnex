import { defineModule } from '@shopnex/kit'
import { apiTokens, domains, platform, shop, staff } from './tenancy.router'
import {
  adminAuditLogs,
  domainCertificates,
  platformDomains,
  platformSettings,
  shopDomains,
  shopInvitations,
  shopMembers,
  shopTemplates,
  tenantMembers,
} from './tenancy.schema'

export const tenancyModule = defineModule({
  name: 'tenancy',
  dependsOn: ['catalog', 'channels', 'content', 'core', 'db', 'languages', 'rpc', 'storefront-sdk', 'webhooks'],
  tables: {
    tenantMembers,
    platformDomains,
    platformSettings,
    adminAuditLogs,
    shopMembers,
    shopInvitations,
    shopDomains,
    domainCertificates,
    shopTemplates,
  },
  router: { shop, staff, domains, apiTokens, platform },
})
