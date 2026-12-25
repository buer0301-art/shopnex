import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'edge-cache-invalidation-test-secret-0123'
process.env.APP_URL = 'http://localhost:3000'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()

const { shops } = await import('@shopnex/core/schema')
const { shopDomains } = await import('@shopnex/tenancy/schema')
const {
  cloudflareCache,
  cloudflareSaas,
  configureResolutionCacheForTests,
  domainService,
  resolveStorefrontShop,
} = await import('@shopnex/tenancy')
const { tagsForShopMutation } = await import('../src/orpc')

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({
    id: 'edge-shop',
    name: 'Edge Shop',
    slug: 'edge-shop',
    subdomain: 'edge-shop',
  })
})

after(() => {
  configureResolutionCacheForTests({ ttlMs: null })
  cloudflareSaas.setCloudflareFetchForTests(null)
  delete process.env.CLOUDFLARE_ZONE_ID
  delete process.env.CLOUDFLARE_API_TOKEN
  setImmediate(() => process.exit())
})

describe('edge cache tag routing & debounced batch purging', () => {
  test('maps live mutations to granular tags while skipping theme editor draft autosaves', () => {
    assert.deepEqual(tagsForShopMutation('s1', '/admin/products/{id}', ['admin', 'products', 'update']), ['catalog-s1'])
    assert.deepEqual(tagsForShopMutation('s1', '/admin/themes/{id}/publish', ['admin', 'themes', 'publish']), [
      'theme-s1',
    ])
    assert.deepEqual(tagsForShopMutation('s1', '/admin/themes/{id}/draft', ['admin', 'themes', 'saveDraft']), [])
    assert.deepEqual(tagsForShopMutation('s1', '/admin/menus/{id}', ['admin', 'menus', 'update']), ['content-s1'])
    assert.deepEqual(tagsForShopMutation('s1', '/admin/shop', ['admin', 'shop', 'update']), ['shop-s1'])
  })

  test('deduplicates rapid tag purges into a single Cloudflare purge_cache API call', async () => {
    process.env.CLOUDFLARE_ZONE_ID = 'zone-edge-1'
    process.env.CLOUDFLARE_API_TOKEN = 'token-edge-1'

    const batches: string[][] = []
    cloudflareSaas.setCloudflareFetchForTests((async (input, init) => {
      const url = String(input)
      if (url.endsWith('/purge_cache') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { tags: string[] }
        batches.push(body.tags)
        return new Response(JSON.stringify({ success: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 })
    }) as typeof fetch)

    cloudflareCache.setEdgeCacheDebounceForTests(30)
    cloudflareCache.purgeEdgeCacheTags(['catalog-edge-shop', 'theme-edge-shop'])
    cloudflareCache.purgeEdgeCacheTags(['catalog-edge-shop', 'content-edge-shop'])
    cloudflareCache.purgeEdgeCacheTags(['shop-edge-shop'])

    const count = await cloudflareCache.flushEdgeCachePurges()
    assert.equal(count, 4)
    assert.equal(batches.length, 1)
    assert.deepEqual(batches[0]!.sort(), [
      'catalog-edge-shop',
      'content-edge-shop',
      'shop-edge-shop',
      'theme-edge-shop',
    ])
  })
})

describe('storefront host resolution LRU cache', () => {
  test('serves repeated host lookups from LRU and invalidates immediately when domains change', async () => {
    configureResolutionCacheForTests({ ttlMs: 30_000 })

    // Initially unmapped host caches miss
    const beforeVerify = await resolveStorefrontShop(new Headers({ host: 'fast.brand.test' }))
    assert.equal(beforeVerify.ok, false)

    // Inserting a verified domain via domainService invalidates LRU immediately
    await db.insert(shopDomains).values({
      id: 'dom-fast-1',
      shopId: 'edge-shop',
      domain: 'fast.brand.test',
      verifiedAt: new Date(),
    })
    // Still cached as miss before invalidation
    assert.equal((await resolveStorefrontShop(new Headers({ host: 'fast.brand.test' }))).ok, false)

    // Removing or updating domains invalidates immediately; test explicit invalidation via makePrimary
    await domainService.makePrimary('edge-shop', 'dom-fast-1')
    const afterPrimary = await resolveStorefrontShop(new Headers({ host: 'fast.brand.test' }))
    assert.equal(afterPrimary.ok, true)
    if (afterPrimary.ok) {
      assert.equal(afterPrimary.shop.id, 'edge-shop')
    }
  })
})
