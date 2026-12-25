import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import * as service from './analytics'
import {
  behaviorOutput,
  funnelOutput,
  periodInput,
  productReportInput,
  productsOutput,
  purgeOutput,
  searchReportInput,
  searchesOutput,
  sourcesOutput,
  trackingSettings,
} from './analytics.contract'

const { scoped, shopManager } = createProcedures()
const read = scoped('read_analytics')

export const analytics = {
  behavior: read
    .route({ method: 'GET', path: '/admin/analytics/behavior' })
    .input(periodInput)
    .output(behaviorOutput)
    .handler(({ input, context }) => service.behavior(context.shop.id, input, db)),
  funnel: read
    .route({ method: 'GET', path: '/admin/analytics/funnel' })
    .input(periodInput)
    .output(funnelOutput)
    .handler(({ input, context }) => service.funnel(context.shop.id, input, db)),
  products: read
    .route({ method: 'GET', path: '/admin/analytics/products' })
    .input(productReportInput)
    .output(productsOutput)
    .handler(({ input, context }) => service.productReport(context.shop.id, input, db)),
  sources: read
    .route({ method: 'GET', path: '/admin/analytics/sources' })
    .input(periodInput)
    .output(sourcesOutput)
    .handler(({ input, context }) => service.sources(context.shop.id, input, db)),
  searches: read
    .route({ method: 'GET', path: '/admin/analytics/searches' })
    .input(searchReportInput)
    .output(searchesOutput)
    .handler(({ input, context }) => service.searches(context.shop.id, input, db)),
  purge: shopManager
    .route({ method: 'POST', path: '/admin/analytics/purge' })
    .output(purgeOutput)
    .handler(({ context }) => service.purge(context.shop.id, db)),
}

export const tracking = {
  settings: read
    .route({ method: 'GET', path: '/admin/tracking/settings' })
    .output(trackingSettings)
    .handler(({ context }) => service.settings(context.shop.id, db)),
  update: shopManager
    .route({ method: 'PUT', path: '/admin/tracking/settings' })
    .input(trackingSettings)
    .output(trackingSettings)
    .handler(({ input, context }) => service.updateSettings(context.shop.id, input, db)),
}
