import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, ORPCError } from '@orpc/server'
import { shops, type ApiScope } from '@shopnex/core/schema'
import { hasScope } from '@shopnex/core/scopes'
import { eq } from 'drizzle-orm'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
const { db, prepareDatabase } = await import('@shopnex/db')
const { configureRpc } = await import('@shopnex/rpc')
const { analytics, tracking } = await import('../src/analytics.router')

let role: 'owner' | 'member' = 'member'
let scopes: ApiScope[] = []
const staff = { context: { headers: new Headers() } }
const token = { context: { headers: new Headers({ authorization: 'Bearer sk_test' }) } }
const config = {
  firstPartyEnabled: true,
  retentionDays: 180,
  ga4MeasurementId: 'G-ABCDEF',
  metaPixelId: null,
  tiktokPixelId: null,
} as const
const status = (expected: number) => (error: unknown) => error instanceof ORPCError && error.status === expected

before(async () => {
  await prepareDatabase()
  const [shop] = await db.select().from(shops).where(eq(shops.id, 'default'))
  configureRpc({
    session: async () => ({
      session: { activeOrganizationId: shop!.id },
      user: { id: 'staff', email: 'staff@example.test' },
    }),
    adminShop: async () => ({ shop: shop!, role, superAdmin: false }),
    token: async () => ({ shop: shop!, token: { scopes, appId: null } as never }),
    hasScope,
  })
})
after(() => setImmediate(() => process.exit()))

test('members can read but only shop managers can save or purge, and Pixel IDs are validated', async () => {
  assert.equal((await call(tracking.settings, undefined, staff)).retentionDays, 180)
  await assert.rejects(call(tracking.update, config, staff), status(403))
  await assert.rejects(call(analytics.purge, undefined, staff), status(403))
  role = 'owner'
  await assert.rejects(call(tracking.update, { ...config, ga4MeasurementId: '<script>' }, staff), status(400))
  assert.deepEqual(await call(tracking.update, config, staff), config)
  assert.deepEqual(await call(analytics.purge, undefined, staff), { deleted: 0 })
})

test('API token reads require read_analytics', async () => {
  scopes = ['read_orders']
  await assert.rejects(call(analytics.behavior, { days: 7 }, token), status(403))
  scopes = ['read_analytics']
  assert.equal((await call(analytics.behavior, { days: 7 }, token)).pageViews, 0)
})
