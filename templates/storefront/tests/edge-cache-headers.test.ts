import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { pageCacheHeaders, type ThemePage } from '../src/core/theme'

describe('pageCacheHeaders', () => {
  test('emits edge SWR cache headers and granular Cache-Tags for public pages', () => {
    const homeHeaders = pageCacheHeaders({ template: 'index' }, 'shop_1', false, new URL('https://brand.com/'))
    assert.equal(homeHeaders['cache-control'], 'public, max-age=0, must-revalidate')
    assert.equal(homeHeaders['cdn-cache-control'], 'public, s-maxage=600, stale-while-revalidate=86400')
    assert.equal(homeHeaders['cache-tag'], 'shop-shop_1,theme-shop_1,content-shop_1,catalog-shop_1')
    assert.equal(homeHeaders['surrogate-key'], 'shop-shop_1 theme-shop_1 content-shop_1 catalog-shop_1')

    const productPage = {
      template: 'product',
      product: { handle: 'silk-coat' },
    } as unknown as ThemePage
    const prodHeaders = pageCacheHeaders(
      productPage,
      'shop_1',
      false,
      new URL('https://brand.com/products/silk-coat'),
    )
    assert.ok(prodHeaders['cache-tag']?.includes('product-shop_1-silk-coat'))
    assert.ok(prodHeaders['cache-tag']?.includes('catalog-shop_1'))
  })

  test('disables edge caching for theme previews, customer account pages and 404s', () => {
    const previewHeaders = pageCacheHeaders(
      { template: 'index' },
      'shop_1',
      true,
      new URL('https://brand.com/?shopnex_preview=tok'),
    )
    assert.equal(previewHeaders['cache-control'], 'private, no-store')
    assert.equal(previewHeaders['cdn-cache-control'], 'no-store')
    assert.equal(previewHeaders['cache-tag'], undefined)

    const accountPage = {
      template: 'account',
      build: () => ({ title: 'Account', html: '<div/>' }),
    } as ThemePage
    const accountHeaders = pageCacheHeaders(accountPage, 'shop_1', false, new URL('https://brand.com/account'))
    assert.equal(accountHeaders['cache-control'], 'private, no-store')
    assert.equal(accountHeaders['cdn-cache-control'], 'no-store')

    const notFoundHeaders = pageCacheHeaders({ template: '404' }, 'shop_1', false, new URL('https://brand.com/missing'))
    assert.equal(notFoundHeaders['cdn-cache-control'], 'no-store')
  })
})
