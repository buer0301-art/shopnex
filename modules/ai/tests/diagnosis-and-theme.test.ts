// Unit tests for AI Store Diagnosis (deterministic SQL store scanner & baseline health scoring) and AI Theme Page
// Builder sanitization (filtering hallucinated sections/settings, clamping ranges, sanitizing HTML).
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { productImages } from '@shopnex/catalog/schema'
import { paymentMethods } from '@shopnex/payments/schema'
import { shippingRates } from '@shopnex/cart/schema'
import type { ThemeDefinition } from '@shopnex/storefront-sdk/theme'

const { db, SHOP } = fx
const { aiDiagnosisService } = await import('../src')
const { sanitizeThemeSectionsFromAi } = await import('../src/theme-builder')

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

describe('AI store diagnosis scanner & scoring', () => {
  test('detects weak titles, missing SEO, missing image alt, missing trust pages and checkout blockers accurately', async () => {
    const prod = await fx.product({
      title: '2026 Hot Sale Shirt',
      description: 'Short',
      status: 'active',
    })
    await db.insert(productImages).values({
      productId: prod.id,
      url: 'https://example.com/shirt.jpg',
      alt: null,
      position: 0,
    })

    const initial = await aiDiagnosisService.latest(SHOP, db)
    assert.equal(initial.facts.activeProductsCount, 1)
    assert.equal(initial.facts.weakTitleProducts.length, 1)
    assert.equal(initial.facts.thinDescriptionProducts.length, 1)
    assert.equal(initial.facts.missingSeoProducts.length, 1)
    assert.equal(initial.facts.missingAltImagesCount, 1)
    assert.ok(initial.facts.missingTrustPages.includes('shipping'))
    assert.ok(initial.facts.missingTrustPages.includes('returns'))
    assert.equal(initial.facts.hasActivePaymentMethod, false)
    assert.equal(initial.facts.hasActiveShipping, false)

    // Fix trust pages, payments and shipping → trust & overall scores jump deterministically
    await fx.page({ title: 'Shipping Policy', handle: 'shipping', bodyHtml: '<p>Fast shipping</p>', publishedAt: new Date() })
    await fx.page({ title: 'Returns & Refunds', handle: 'returns', bodyHtml: '<p>30 day returns</p>', publishedAt: new Date() })
    const [pm] = await db.insert(paymentMethods).values({
      shopId: SHOP,
      provider: 'manual',
      name: 'Bank Transfer',
      active: true,
      ready: true,
    }).returning()
    const [sr] = await db.insert(shippingRates).values({
      shopId: SHOP,
      name: 'Standard Shipping',
      priceCents: 500,
      active: true,
    }).returning()

    try {
      const improved = await aiDiagnosisService.latest(SHOP, db)
      assert.equal(improved.facts.hasActivePaymentMethod, true)
      assert.equal(improved.facts.hasActiveShipping, true)
      assert.ok(!improved.facts.missingTrustPages.includes('shipping'))
      assert.ok(!improved.facts.missingTrustPages.includes('returns'))
      assert.ok(improved.baselineScores.trust > initial.baselineScores.trust)
      assert.ok(improved.baselineScores.overall > initial.baselineScores.overall)
    } finally {
      const { eq } = await import('drizzle-orm')
      if (pm) await db.delete(paymentMethods).where(eq(paymentMethods.id, pm.id))
      if (sr) await db.delete(shippingRates).where(eq(shippingRates.id, sr.id))
    }
  })
})

describe('AI theme page builder sanitization', () => {
  const sampleDef: ThemeDefinition = {
    id: 'test-theme',
    name: 'Test Theme',
    removed: [],
    presets: {},
    settings: [],
    pages: {
      home: { name: 'Home', sections: [] },
    },
    sections: {
      hero: {
        name: 'Hero',
        settings: [
          { id: 'heading', label: 'Heading', type: 'text' },
          { id: 'body', label: 'Body', type: 'richtext' },
          { id: 'accent', label: 'Accent', type: 'color' },
          { id: 'padding', label: 'Padding', type: 'range', min: 10, max: 100, step: 5 },
        ],
        blocks: {
          badge: {
            name: 'Badge',
            limit: 2,
            settings: [{ id: 'label', label: 'Label', type: 'text' }],
          },
        },
      },
    },
  }

  test('drops unknown sections/settings, sanitizes richtext HTML, clamps ranges and enforces block limits', () => {
    const cleaned = sanitizeThemeSectionsFromAi(sampleDef, [], [
      {
        id: 'hallucinated',
        type: 'non_existent_section',
        disabled: false,
        settings: [],
        blocks: [],
      },
      {
        id: 's12345678',
        type: 'hero',
        disabled: false,
        settings: [
          { id: 'heading', valueJson: '"Winter Collection"' },
          { id: 'body', valueJson: '"<script>alert(1)</script><p>Warm layers</p>"' },
          { id: 'accent', valueJson: '"#1f3a2e"' },
          { id: 'padding', valueJson: '250' },
          { id: 'unknown_field', valueJson: '"ignored"' },
        ],
        blocks: [
          { id: 'b1', type: 'badge', disabled: false, settings: [{ id: 'label', valueJson: '"Free Shipping"' }] },
          { id: 'b2', type: 'badge', disabled: false, settings: [{ id: 'label', valueJson: '"30-Day Returns"' }] },
          { id: 'b3', type: 'badge', disabled: false, settings: [{ id: 'label', valueJson: '"Over limit"' }] },
        ],
      },
    ])

    assert.equal(cleaned.length, 1)
    const hero = cleaned[0]!
    assert.equal(hero.type, 'hero')
    assert.equal(hero.settings.heading, 'Winter Collection')
    assert.equal(hero.settings.body, '<p>Warm layers</p>')
    assert.equal(hero.settings.accent, '#1f3a2e')
    assert.equal(hero.settings.padding, 100)
    assert.equal('unknown_field' in hero.settings, false)
    assert.equal(hero.blocks?.length, 2)
  })
})
