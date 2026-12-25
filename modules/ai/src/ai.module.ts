import { defineModule } from '@shopnex/kit'
import './ai.hooks'
import { ai, aiAppApi, aiSettings as aiSettingsRoutes } from './ai.router'
import { aiGenerations, aiProviders, aiSettings } from './ai.schema'

export const aiModule = defineModule({
  name: 'ai',
  dependsOn: [
    'analytics',
    'apps',
    'cart',
    'catalog',
    'content',
    'core',
    'db',
    'files',
    'marketplace-sdk',
    'orders',
    'payments',
    'rpc',
    'storefront-sdk',
    'tenancy',
    'theme',
    'webhooks',
  ],
  tables: { aiProviders, aiSettings, aiGenerations },
  router: { ai, aiSettings: aiSettingsRoutes, aiApp: aiAppApi },
})
