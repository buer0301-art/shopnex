import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { normalizeInstanceUrl } from '../src/api/client'
import { extract1688Detail } from '../src/content/extractors/alibaba1688'
import { extractAliExpressDetail } from '../src/content/extractors/aliexpress'
import { parseShopifyProductPayload } from '../src/content/extractors/shopify'
import {
  detectCurrency,
  normalizeHighResImageUrl,
  parsePriceNumber,
} from '../src/content/extractors/utils'
import { applyPricingRule, buildCreateProductPayload } from '../src/shared/pricing'
import type { ExtractedProduct } from '../src/shared/types'

function createMinimalDocumentStub(title = 'Stub Page'): Document {
  return {
    title,
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as Document
}

describe('instance URL & image / price utilities', () => {
  test('normalizes admin and localhost URLs to clean origins', () => {
    assert.equal(normalizeInstanceUrl('https://admin.shopnex.ai/admin/products?page=2'), 'https://admin.shopnex.ai')
    assert.equal(normalizeInstanceUrl('localhost:3000/admin'), 'http://localhost:3000')
    assert.equal(normalizeInstanceUrl('myshop.example.com'), 'https://myshop.example.com')
  })

  test('restores full-resolution image URLs for 1688, AliExpress and Shopify CDNs', () => {
    assert.equal(
      normalizeHighResImageUrl('https://cbu01.alicdn.com/img/ibank/O1CN01abc_123.60x60.jpg', '1688'),
      'https://cbu01.alicdn.com/img/ibank/O1CN01abc_123.jpg',
    )
    assert.equal(
      normalizeHighResImageUrl('https://ae01.alicdn.com/kf/S987654321.jpg_220x220xz.jpg_.webp', 'aliexpress'),
      'https://ae01.alicdn.com/kf/S987654321.jpg',
    )
    assert.equal(
      normalizeHighResImageUrl('https://cdn.shopify.com/s/files/1/0001/products/mug_300x300.jpg?v=12&width=400', 'shopify'),
      'https://cdn.shopify.com/s/files/1/0001/products/mug.jpg?v=12',
    )
  })

  test('parses localized currency numbers accurately', () => {
    assert.equal(parsePriceNumber('US $1,249.50'), 1249.5)
    assert.equal(parsePriceNumber('¥ 38.80 - 45.00'), 38.8)
    assert.equal(parsePriceNumber('€29,90'), 29.9)
    assert.equal(detectCurrency('¥ 38.80'), 'CNY')
    assert.equal(detectCurrency('€29,90'), 'EUR')
  })
})

describe('Shopify product JSON extractor', () => {
  test('parses multi-option variants, variant images and cleans default single-variant options', () => {
    const multi = parseShopifyProductPayload(
      {
        title: 'Linen Travel Shirt',
        body_html: '<p>Breathable summer shirt</p><script>alert(1)</script>',
        vendor: 'Nordic Loom',
        product_type: 'Apparel',
        tags: 'summer, linen',
        images: [
          { id: 101, src: 'https://cdn.shopify.com/s/files/1/shirt-white_400x400.jpg', variant_ids: [1] },
          { id: 102, src: 'https://cdn.shopify.com/s/files/1/shirt-navy_400x400.jpg', variant_ids: [2] },
        ],
        options: [
          { name: 'Color', values: ['White', 'Navy'] },
          { name: 'Size', values: ['M'] },
        ],
        variants: [
          { id: 1, sku: 'SHIRT-W-M', price: '59.00', compare_at_price: '79.00', option1: 'White', option2: 'M' },
          { id: 2, sku: 'SHIRT-N-M', price: '62.00', compare_at_price: null, option1: 'Navy', option2: 'M' },
        ],
      },
      'https://demo.myshopify.com/products/linen-travel-shirt',
    )

    assert.equal(multi.title, 'Linen Travel Shirt')
    assert.equal(multi.options.length, 2)
    assert.equal(multi.variants.length, 2)
    assert.equal(multi.variants[0]?.price, 59)
    assert.equal(multi.variants[0]?.compareAtPrice, 79)
    assert.equal(multi.variants[0]?.imageUrl, 'https://cdn.shopify.com/s/files/1/shirt-white.jpg')
    assert.ok(!multi.descriptionHtml.includes('<script>'))

    // Single default variant collapses to simple product
    const simple = parseShopifyProductPayload(
      {
        title: 'Ceramic Pour-Over Dripper',
        options: [{ name: 'Title', values: ['Default Title'] }],
        variants: [{ id: 9, price: '24.50', option1: 'Default Title' }],
      },
      'https://demo.myshopify.com/products/dripper',
    )
    assert.equal(simple.options.length, 0)
    assert.equal(simple.variants.length, 0)
    assert.equal(simple.price, 24.5)
  })
})

describe('Pricing & ShopNex Catalog contract sanitizer', () => {
  test('converts currency pricing, remaps transferred images, deduplicates variants and attaches source_url', () => {
    const rule = { multiplier: 0.35, fixedAddition: 2, roundTo99: true }
    // 100 * 0.35 + 2 = 37 -> roundTo99 -> 37.99
    assert.equal(applyPricingRule(100, rule), 37.99)

    const longVal = 'Extra Long Variant Specification Name Exceeding Sixty Characters Limit Easily'
    const product: ExtractedProduct = {
      sourceUrl: 'https://detail.1688.com/offer/88990011.html',
      sourcePlatform: '1688',
      title: '1688 Portable Espresso Machine',
      descriptionHtml: '<p><img src="https://cbu01.alicdn.com/detail-1.jpg" /></p>',
      vendor: 'Ningbo Factory',
      currency: 'CNY',
      price: 100,
      images: [
        { url: 'https://cbu01.alicdn.com/main-1.jpg', selected: true },
        { url: 'https://cbu01.alicdn.com/main-2.jpg', selected: false },
      ],
      options: [{ name: 'Color', values: [longVal] }],
      variants: [
        { sku: 'SKU-1', price: 100, imageUrl: 'https://cbu01.alicdn.com/main-1.jpg', options: { Color: longVal } },
        // Duplicate colliding option value after 60-char truncation must be deduplicated
        { sku: 'SKU-1', price: 110, options: { Color: longVal } },
      ],
      tags: ['coffee'],
    }

    const remap = new Map([
      ['https://cbu01.alicdn.com/main-1.jpg', 'https://shop.example.com/api/files/shop-b/new-main-1.jpg'],
      ['https://cbu01.alicdn.com/detail-1.jpg', 'https://shop.example.com/api/files/shop-b/new-detail-1.jpg'],
    ])

    const payload = buildCreateProductPayload(product, {
      status: 'draft',
      pricing: rule,
      saveSourceUrl: true,
      availableCustomFields: new Set(['source_url', 'source_platform']),
      imageUrlRemap: remap,
    })

    // Multi-variant payload must NOT set top-level priceCents (per @shopnex/catalog contract refine rule)
    assert.equal(payload.priceCents, undefined)
    assert.equal(payload.images?.length, 1)
    assert.equal(payload.images?.[0]?.url, 'https://shop.example.com/api/files/shop-b/new-main-1.jpg')
    assert.ok(payload.descriptionHtml?.includes('https://shop.example.com/api/files/shop-b/new-detail-1.jpg'))
    assert.equal(payload.variants?.length, 1)
    assert.equal(payload.variants?.[0]?.priceCents, 3799)
    assert.ok((payload.options?.[0]?.values[0]?.length ?? 999) <= 60)
    assert.equal(payload.customFields?.source_url, 'https://detail.1688.com/offer/88990011.html')
    assert.equal(payload.customFields?.source_platform, '1688')
  })
})

describe('1688 & AliExpress bridge extractors', () => {
  test('extracts 1688 tier prices, high-res gallery and multi-dimension SKU matrix', () => {
    const doc = createMinimalDocumentStub('1688 Offer')
    const extracted = extract1688Detail(doc, new URL('https://detail.1688.com/offer/77665544.html'), {
      capturedAt: Date.now(),
      alibaba1688: {
        globalData: {
          tempModel: {
            offerTitle: '跨境热销不锈钢保温杯车载随行杯',
            companyName: '永康市某保温杯厂',
          },
          images: [
            { fullPathImageURI: 'https://cbu01.alicdn.com/img/ibank/cup-main.60x60.jpg' },
          ],
          orderParamModel: {
            orderParam: {
               sellPrice: '18.5',
              priceRange: [
                [2, '19.80'],
                [50, '16.50'],
              ],
            },
          },
          skuModel: {
            skuProps: [
              {
                prop: '颜色',
                value: [
                  { name: '磨砂黑', imageUrl: 'https://cbu01.alicdn.com/img/ibank/cup-black.60x60.jpg' },
                  { name: '极地白' },
                ],
              },
              {
                prop: '容量',
                value: [{ name: '500ml' }],
              },
            ],
            skuInfoMap: {
              '磨砂黑&gt;500ml': { skuId: '1001', price: '19.80', discountPrice: '18.50', canBookCount: 800 },
              '极地白&gt;500ml': { skuId: '1002', price: '19.80', canBookCount: 650 },
            },
          },
        },
      },
    })

    assert.equal(extracted.title, '跨境热销不锈钢保温杯车载随行杯')
    assert.equal(extracted.vendor, '永康市某保温杯厂')
    assert.equal(extracted.currency, 'CNY')
    assert.equal(extracted.price, 16.5)
    assert.equal(extracted.options.length, 2)
    assert.equal(extracted.variants.length, 2)
    assert.equal(extracted.variants[0]?.price, 18.5)
    assert.equal(extracted.variants[0]?.imageUrl, 'https://cbu01.alicdn.com/img/ibank/cup-black.jpg')
  })

  test('extracts AliExpress SKU properties, active discount prices and high-res images', () => {
    const doc = createMinimalDocumentStub('AliExpress Item')
    const extracted = extractAliExpressDetail(doc, new URL('https://www.aliexpress.com/item/100500998877.html'), {
      capturedAt: Date.now(),
      aliexpress: {
        runParamsData: {
          productInfoComponent: { subject: 'Wireless Mechanical Keyboard 75% Gasket' },
          sellerComponent: { storeName: 'KeyGear Official Store' },
          imageComponent: {
            imagePathList: ['https://ae01.alicdn.com/kf/Skeyboard1.jpg_220x220xz.jpg_.webp'],
          },
          priceComponent: {
            discountPrice: { minActivityAmount: { value: 42.9, currency: 'USD' } },
            origPrice: { minAmount: { value: 65.0, currency: 'USD' } },
          },
          skuComponent: {
            productSKUPropertyList: [
              {
                skuPropertyId: 14,
                skuPropertyName: 'Switch',
                skuPropertyValues: [
                  {
                    propertyValueId: 101,
                    propertyValueDisplayName: 'Linear Red',
                    skuPropertyImagePath: 'https://ae01.alicdn.com/kf/Sred.jpg_50x50.jpg_.webp',
                  },
                  {
                    propertyValueId: 102,
                    propertyValueDisplayName: 'Tactile Brown',
                  },
                ],
              },
            ],
          },
           inventoryComponent: {
            skuPriceList: [
              {
                skuIdStr: 'ae-sku-red',
                skuPropIds: '101',
                skuVal: {
                  skuActivityAmount: { value: 42.9, currency: 'USD' },
                  skuAmount: { value: 65.0, currency: 'USD' },
                  availQuantity: 120,
                },
              },
              {
                skuIdStr: 'ae-sku-brown',
                skuPropIds: '102',
                skuVal: {
                  skuActivityAmount: { value: 44.9, currency: 'USD' },
                  skuAmount: { value: 65.0, currency: 'USD' },
                  availQuantity: 85,
                },
              },
            ],
          },
        },
      },
    })

    assert.equal(extracted.title, 'Wireless Mechanical Keyboard 75% Gasket')
    assert.equal(extracted.vendor, 'KeyGear Official Store')
    assert.equal(extracted.currency, 'USD')
    assert.equal(extracted.price, 42.9)
    assert.equal(extracted.compareAtPrice, 65)
    assert.equal(extracted.variants.length, 2)
    assert.equal(extracted.variants[0]?.imageUrl, 'https://ae01.alicdn.com/kf/Sred.jpg')
    assert.equal(extracted.images[0]?.url, 'https://ae01.alicdn.com/kf/Skeyboard1.jpg')
  })
})

