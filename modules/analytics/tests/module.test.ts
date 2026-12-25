import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { analyticsModule } = await import('../src/analytics.module')
const { storefrontEvents, shopTrackingSettings } = await import('../src/analytics.schema')

test('the analytics module owns its tables and mounts separate report and settings groups', () => {
  assert.equal(analyticsModule.name, 'analytics')
  assert.deepEqual(analyticsModule.tables, { storefrontEvents, shopTrackingSettings })
  assert.deepEqual(Object.keys(analyticsModule.router.analytics).sort(), [
    'behavior',
    'funnel',
    'products',
    'purge',
    'searches',
    'sources',
  ])
  assert.deepEqual(Object.keys(analyticsModule.router.tracking).sort(), ['settings', 'update'])
})
