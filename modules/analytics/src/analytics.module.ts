import { defineModule } from '@shopnex/kit'
import './analytics.hooks'
import { analytics, tracking } from './analytics.router'
import { shopTrackingSettings, storefrontEvents } from './analytics.schema'

export const analyticsModule = defineModule({
  name: 'analytics',
  dependsOn: ['cart', 'catalog', 'core', 'db', 'orders', 'rpc', 'storefront-sdk'],
  tables: { storefrontEvents, shopTrackingSettings },
  router: { analytics, tracking },
})
