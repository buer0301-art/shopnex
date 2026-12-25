// Renders Nagai and Catozo's full theme definitions and core templates under strict LiquidJS filters.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ThemeDefinition, defaultDocument, resolveBlocks, resolveSettings } from '@shopnex/storefront-sdk'
import { Context } from 'liquidjs'
import { SafeHtml } from '../src/core/drops'
import { RENDER, createLiquid, type RenderData, type SectionObject } from '../src/core/liquid'

const themesDir = join(import.meta.dirname, '../themes')

function renderThemeHome(id: string) {
  const dir = join(themesDir, id)
  const parsed = ThemeDefinition.safeParse(JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')))
  assert.equal(parsed.success, true, `${id}/theme.json should satisfy ThemeDefinition`)
  const def = parsed.data!
  const doc = defaultDocument(def)
  const liquid = createLiquid(id, dir)

  const toSection = (s: { id: string; type: string; settings: Record<string, unknown>; blocks?: { id: string; type: string; settings: Record<string, unknown> }[] }): SectionObject => {
    const sDef = def.sections[s.type]!
    const blocks = resolveBlocks(sDef, s.blocks).map((b) => ({
      id: b.id,
      type: b.type,
      settings: b.settings,
      shopify_attributes: new SafeHtml(`data-block-id="${b.id}"`),
    }))
    return {
      id: s.id,
      type: s.type,
      settings: resolveSettings(sDef.settings, s.settings),
      blocks,
      block_order: blocks.map((b) => b.id),
    }
  }

  const renderData: RenderData = {
    sections: (pageId) => (doc.pages[pageId]?.sections ?? []).map(toSection),
    section: (name) => {
      const found = (doc.pages.static?.sections ?? []).find((s) => s.id === name || s.type === name)
      return found ? toSection(found) : null
    },
  }

  const sampleProducts = [
    {
      id: 'p1',
      handle: 'sample-one',
      title: 'Sample Item One',
      url: '/products/sample-one',
      vendor: 'Studio',
      price: 4900,
      compare_at_price: 6500,
      price_varies: false,
      available: true,
      has_only_default_variant: true,
      featured_image: null,
      first_available_variant: { id: 'v1', available: true, price: 4900 },
      selected_or_first_available_variant: { id: 'v1', available: true, price: 4900 },
    },
  ]

  const globals = {
    shop: { name: `${def.name} Store`, currency: 'USD', language: 'en' },
    localization: { language: { iso_code: 'en', name: 'English' }, available_languages: [] },
    settings: resolveSettings(def.settings, doc.settings),
    cart: { item_count: 0 },
    collections: Object.assign([], { all: { handle: 'all', title: 'All products', url: '/products', products: sampleProducts } }),
    linklists: {},
    routes: { root_url: '/', account_url: '/account', account_login_url: '/account/login', account_logout_url: '/account/logout' },
    request: { path: '/', origin: 'http://localhost:4321', page_type: 'index', design_mode: false },
    template: { name: 'index' },
    theme: { id, name: def.name, version: def.version ?? null },
    content_for_header: new SafeHtml(''),
    [RENDER]: renderData,
  }

  const ctx = new Context({ page_title: null, page_description: null, page_image: null }, liquid.options, { globals })
  return liquid.renderFile('templates/index', ctx).then((content) => {
    ctx.push({ content_for_layout: new SafeHtml(content) })
    return liquid.renderFile('layout/theme', ctx)
  })
}

describe('First-batch Tailwind v4 bundled themes', () => {
  test('nagai renders its homepage and layout cleanly under strict LiquidJS filters', async () => {
    const html = await renderThemeHome('nagai')
    assert.match(html, /Timeless radiance in every facet/)
    assert.match(html, /Fine Crafted Gold Jewelry/)
    assert.match(html, /Rings &amp; Solitaires/)
    assert.match(html, /From sketch to heirloom/)
    assert.match(html, /\/shopnex\/assets\/nagai\/theme\.css/)
  })

  test('catozo renders its homepage and 2x3 mosaic cleanly under strict LiquidJS filters', async () => {
    const html = await renderThemeHome('catozo')
    assert.match(html, /Accessories For Every Paw/)
    assert.match(html, /We Can Keep Them Happy/)
    assert.match(html, /Handmade Bandanas/)
    assert.match(html, /Wholesome Pet Food Shop/)
    assert.match(html, /Pet Care Journal/)
    assert.match(html, /\/shopnex\/assets\/catozo\/theme\.css/)
  })

  test('deyla renders botanical skincare homepage cleanly under strict LiquidJS filters', async () => {
    const html = await renderThemeHome('deyla')
    assert.match(html, /\/shopnex\/assets\/deyla\/theme\.css/)
    assert.match(html, /Sample Item One/)
  })

  test('giaros renders luxury footwear homepage and countdown section cleanly', async () => {
    const html = await renderThemeHome('giaros')
    assert.match(html, /\/shopnex\/assets\/giaros\/theme\.css/)
    assert.match(html, /data-countdown/)
  })

  test('hawki renders flagship hardware homepage and specs strip cleanly', async () => {
    const html = await renderThemeHome('hawki')
    assert.match(html, /\/shopnex\/assets\/hawki\/theme\.css/)
    assert.match(html, /Sample Item One/)
  })

  test('campee renders outdoor gear homepage, benefits bar, and video banner cleanly', async () => {
    const html = await renderThemeHome('campee')
    assert.match(html, /Pack Light\. Camp Farther\./)
    assert.match(html, /Weatherproof Tested/)
    assert.match(html, /Wake Up Above The Timberline/)
    assert.match(html, /\/shopnex\/assets\/campee\/theme\.css/)
  })

  test('layla renders Nordic furniture homepage and masonry banners cleanly', async () => {
    const html = await renderThemeHome('layla')
    assert.match(html, /Quiet Form For Modern Spaces/)
    assert.match(html, /Sculptural Pendants/)
    assert.match(html, /Kiln-Dried European Oak/)
    assert.match(html, /\/shopnex\/assets\/layla\/theme\.css/)
  })

  test('sabujcha renders organic tea homepage and origin highlights cleanly', async () => {
    const html = await renderThemeHome('sabujcha')
    assert.match(html, /Pure Shade-Grown Ceremonial Matcha/)
    assert.match(html, /Ceremonial Matcha/)
    assert.match(html, /From Morning Mist To Quiet Cup/)
    assert.match(html, /\/shopnex\/assets\/sabujcha\/theme\.css/)
  })
})
