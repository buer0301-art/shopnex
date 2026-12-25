import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  areStringSetsEqual,
  areVariantsStateEqual,
  createDefaultVariant,
  sameOptionStructure,
  slugifyPreview,
  syncVariantsWithOptions,
  validateOptionsAndVariants,
} from '../src/screens/products/product-variants-model'

describe('slugifyPreview', () => {
  test('derives clean url handles and falls back to product', () => {
    assert.equal(slugifyPreview('Organic Cotton T-Shirt!'), 'organic-cotton-t-shirt')
    assert.equal(slugifyPreview('Café Latte 250g'), 'cafe-latte-250g')
    assert.equal(slugifyPreview('   '), 'product')
  })
})

describe('syncVariantsWithOptions', () => {
  test('builds cartesian combinations and preserves existing variant fields', () => {
    const initial = [
      {
        id: 'v-1',
        title: 'S / Red',
        options: { Size: 'S', Color: 'Red' },
        priceCents: 2500,
        compareAtPriceCents: 3000,
        sku: 'TEE-S-RED',
        inventoryQuantity: 12,
        imageUrl: 'https://cdn.example.com/red.png',
      },
    ]

    const next = syncVariantsWithOptions(
      [
        { name: 'Size', values: ['S', 'M'] },
        { name: 'Color', values: ['Red', 'Blue'] },
      ],
      initial,
    )

    assert.equal(next.length, 4)
    assert.equal(next[0]!.id, 'v-1')
    assert.equal(next[0]!.sku, 'TEE-S-RED')
    assert.equal(next[0]!.inventoryQuantity, 12)
    assert.equal(next[0]!.imageUrl, 'https://cdn.example.com/red.png')

    // Newly generated combinations inherit template price and clear SKU
    assert.equal(next[1]!.title, 'S / Blue')
    assert.equal(next[1]!.priceCents, 2500)
    assert.equal(next[1]!.sku, null)
  })

  test('falls back to a single default variant when all options are cleared', () => {
    const next = syncVariantsWithOptions([], [
      {
        id: 'v-1',
        title: 'S',
        options: { Size: 'S' },
        priceCents: 1999,
        compareAtPriceCents: null,
        sku: 'SKU-1',
        inventoryQuantity: 5,
        imageUrl: null,
      },
    ])

    assert.equal(next.length, 1)
    assert.deepEqual(next[0]!.options, {})
    assert.equal(next[0]!.priceCents, 1999)
    assert.equal(next[0]!.inventoryQuantity, 5)
  })
})

describe('validateOptionsAndVariants', () => {
  test('accepts a valid single-variant product with SKU and inventory', () => {
    const result = validateOptionsAndVariants([], [
      {
        ...createDefaultVariant(1999),
        compareAtPriceCents: 2499,
        sku: 'MUG-01',
        inventoryQuantity: 20,
      },
    ])
    assert.equal(result.error, undefined)
    assert.deepEqual(result.payload, {
      options: [],
      variants: [
        {
          priceCents: 1999,
          compareAtPriceCents: 2499,
          sku: 'MUG-01',
          inventoryQuantity: 20,
          imageUrl: null,
        },
      ],
    })
  })

  test('rejects missing price, duplicate option names, and duplicate SKUs', () => {
    const noPrice = validateOptionsAndVariants([], [createDefaultVariant(null)])
    assert.match(noPrice.error ?? '', /valid price/i)

    const dupOption = validateOptionsAndVariants(
      [
        { name: 'Size', values: ['S'] },
        { name: 'size', values: ['M'] },
      ],
      [createDefaultVariant(1000)],
    )
    assert.match(dupOption.error ?? '', /same name/i)

    const dupSku = validateOptionsAndVariants(
      [{ name: 'Size', values: ['S', 'M'] }],
      [
        { ...createDefaultVariant(1000), title: 'S', options: { Size: 'S' }, sku: 'SAME' },
        { ...createDefaultVariant(1000), title: 'M', options: { Size: 'M' }, sku: 'SAME' },
      ],
    )
    assert.match(dupSku.error ?? '', /Duplicate SKU/)
  })
})

describe('variant state comparison helpers', () => {
  test('distinguishes structural changes from inline field edits', () => {
    const options = [{ name: 'Size', values: ['S', 'M'] }]
    const before = syncVariantsWithOptions(options, [createDefaultVariant(1000)])
    const priceEdited = before.map((v, i) => (i === 0 ? { ...v, priceCents: 1200 } : v))

    assert.equal(sameOptionStructure(options, options, before, priceEdited), true)
    assert.equal(areVariantsStateEqual(options, before, options, priceEdited), false)
    assert.equal(areVariantsStateEqual(options, before, options, before), true)
    assert.equal(areStringSetsEqual(['a', 'b'], ['b', 'a']), true)
    assert.equal(areStringSetsEqual(['a', 'b'], ['a']), false)
  })
})
