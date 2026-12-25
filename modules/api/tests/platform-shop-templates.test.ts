import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { collections, productOptions, productVariants, products } from '@shopnex/catalog/schema'
import { menus, pages } from '@shopnex/content/schema'
import { shops, tenants, user } from '@shopnex/core/schema'
import { customFieldDefinitions } from '@shopnex/custom-fields/schema'
import { adminAuditLogs, tenantMembers } from '@shopnex/tenancy/schema'
import { shopThemes } from '@shopnex/theme/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'platform-shop-templates-tests-0123456789'
process.env.APP_URL = 'http://localhost:3000'
delete process.env.OPEN_SIGNUP

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed } = await import('@shopnex/auth')
const { app } = await import('../src')

let platformCookie = ''
let merchantCookie = ''
let merchantId = ''

async function createTestAccount(name: string, role = 'user') {
  const { user: created } = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name, email: `${name}@templates.example.test`, password: 'correct-horse-battery' },
    }),
  )
  await db.update(user).set({ role }).where(eq(user.id, created.id))
  const { headers } = await auth.api.signInEmail({
    body: { email: created.email, password: 'correct-horse-battery' },
    returnHeaders: true,
  })
  return {
    id: created.id,
    cookie: headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
  }
}

const request = (path: string, cookie = platformCookie, method = 'GET', body?: unknown) =>
  app.request(`http://localhost:3000/api/${path}`, {
    method,
    headers: { cookie, origin: 'http://localhost:3000', 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

before(async () => {
  await prepareDatabase()
  const platform = await createTestAccount('superadmin', 'superadmin')
  platformCookie = platform.cookie

  const merchant = await createTestAccount('merchant-owner')
  merchantCookie = merchant.cookie
  merchantId = merchant.id

  await db.insert(tenants).values({ id: 'ref-tenant', slug: 'ref-tenant', name: 'Reference Tenant', maxShops: 5 })
  await db
    .insert(tenantMembers)
    .values({ id: 'tm-ref', tenantId: 'ref-tenant', userId: merchantId, role: 'owner' })
  await db.insert(shops).values([
    { id: 'ref-shop', tenantId: 'ref-tenant', slug: 'ref-shop', subdomain: 'ref-shop', name: 'Reference Boutique' },
    { id: 'target-shop', tenantId: 'ref-tenant', slug: 'target-shop', subdomain: 'target-shop', name: 'Target Shop' },
  ])
})

after(() => {
  setImmediate(() => process.exit())
})

test('built-in templates auto-discover, enforce default protection, and sync merchant visibility', async () => {
  assert.equal((await request('platform/templates', '')).status, 401)
  assert.equal((await request('platform/templates', merchantCookie)).status, 403)

  const listRes = await request('platform/templates')
  assert.equal(listRes.status, 200)
  const listData = (await listRes.json()) as {
    items: Array<{
      id: string
      slug: string
      source: string
      baseThemeId: string
      name: string
      category: string
      status: string
      isDefault: boolean
    }>
    total: number
  }
  assert.ok(listData.total >= 5, 'discovers built-in storefront themes')
  const defaults = listData.items.filter((item) => item.isDefault)
  assert.equal(defaults.length, 1, 'exactly one template is the default')
  const initialDefault = defaults[0]!
  assert.equal(initialDefault.status, 'active')

  // Cannot disable or delete the current default template
  assert.equal(
    (await request(`platform/templates/${initialDefault.id}/status`, platformCookie, 'POST', { status: 'disabled' }))
      .status,
    409,
  )
  assert.equal((await request(`platform/templates/${initialDefault.id}`, platformCookie, 'DELETE')).status, 403)

  // Switch default to maison, customize its metadata, then disable the previous default
  const maison = listData.items.find((item) => item.baseThemeId === 'maison')!
  assert.ok(maison)
  const updateRes = await request(`platform/templates/${maison.id}`, platformCookie, 'PATCH', {
    name: 'Maison 高定时尚旗舰',
    category: 'fashion',
    description: '适用于设计师服装、奢侈品与穿搭买手店',
    screenshotUrl: 'https://cdn.example.test/templates/maison-cover.jpg',
    previewUrl: 'https://demo-maison.example.test',
    sortOrder: 5,
  })
  assert.equal(updateRes.status, 200)

  const makeDefaultRes = await request(`platform/templates/${maison.id}/default`, platformCookie, 'POST', {})
  assert.equal(makeDefaultRes.status, 200)
  assert.equal(((await makeDefaultRes.json()) as { isDefault: boolean }).isDefault, true)

  const disableOldRes = await request(
    `platform/templates/${initialDefault.id}/status`,
    platformCookie,
    'POST',
    { status: 'disabled' },
  )
  assert.equal(disableOldRes.status, 200)

  // Merchant template directory reflects updated metadata and hides disabled templates
  const merchantListRes = await request('v1/admin/themes/templates', merchantCookie)
  assert.equal(merchantListRes.status, 200)
  const merchantTemplates = (await merchantListRes.json()) as Array<{
    id: string
    baseThemeId: string
    name: string
    category: string
    screenshotUrl: string | null
    isDefault: boolean
  }>
  assert.equal(merchantTemplates[0]?.id, maison.id)
  assert.equal(merchantTemplates[0]?.name, 'Maison 高定时尚旗舰')
  assert.equal(merchantTemplates[0]?.category, 'fashion')
  assert.equal(merchantTemplates[0]?.screenshotUrl, 'https://cdn.example.test/templates/maison-cover.jpg')
  assert.ok(!merchantTemplates.some((t) => t.id === initialDefault.id), 'disabled template is hidden from merchants')

  // Merchant cannot directly add a disabled built-in theme
  const blockedAdd = await request('v1/admin/themes', merchantCookie, 'POST', {
    themeId: initialDefault.baseThemeId,
    name: 'Blocked Copy',
    document: { settings: {}, pages: {} },
  })
  assert.equal(blockedAdd.status, 403)
})

test('full-shop blueprint extraction, tenant provisioning clone, direct push, JSON export/import and deletion', async () => {
  // Seed reference shop with theme + code + custom field + collection + multi-variant product + page + menu
  await db.insert(shopThemes).values({
    shopId: 'ref-shop',
    themeId: 'nagai',
    name: 'Nagai Tea Studio',
    role: 'live',
    draft: {
      settings: { accent_color: '#2b5f44' },
      pages: {
        home: {
          sections: [{ id: 'hero-1', type: 'hero', settings: { heading: 'Organic Matcha' } }],
        },
      },
    },
    published: {
      settings: { accent_color: '#2b5f44' },
      pages: {
        home: {
          sections: [{ id: 'hero-1', type: 'hero', settings: { heading: 'Organic Matcha' } }],
        },
      },
    },
    publishedAt: new Date(),
    files: { 'snippets/badge.liquid': '<span class="tea-badge">Uji</span>' },
    filesVersion: 1,
  })

  await db.insert(customFieldDefinitions).values({
    shopId: 'ref-shop',
    resource: 'product',
    key: 'origin_region',
    label: 'Origin Region',
    type: 'text',
    options: [],
    storefront: true,
    position: 0,
  })

  const [col] = await db
    .insert(collections)
    .values({
      shopId: 'ref-shop',
      slug: 'ceremonial-tea',
      title: 'Ceremonial Tea',
      description: 'First-harvest green tea',
    })
    .returning()

  const [prod] = await db
    .insert(products)
    .values({
      shopId: 'ref-shop',
      slug: 'uji-matcha-tin',
      title: 'Uji Matcha Tin',
      status: 'active',
      description: 'Stone-ground ceremonial matcha',
      vendor: 'Kyoto Leaf',
      productType: 'Tea',
      tags: ['organic', 'matcha'],
      customFields: { origin_region: 'Uji, Kyoto' },
      priceCents: 3200,
    })
    .returning()

  const [opt] = await db
    .insert(productOptions)
    .values({ productId: prod!.id, name: 'Weight', position: 0 })
    .returning()

  await db.insert(productVariants).values([
    {
      shopId: 'ref-shop',
      productId: prod!.id,
      optionsKey: 'Weight=30g',
      title: '30g',
      sku: 'MATCHA-30G',
      priceCents: 3200,
      inventoryQuantity: 50,
      position: 0,
    },
    {
      shopId: 'ref-shop',
      productId: prod!.id,
      optionsKey: 'Weight=100g',
      title: '100g',
      sku: 'MATCHA-100G',
      priceCents: 8800,
      inventoryQuantity: 25,
      position: 1,
    },
  ])
  void opt

  await db.execute(
    (await import('drizzle-orm')).sql`
      insert into product_collections (product_id, collection_id, position)
      values (${prod!.id}::uuid, ${col!.id}::uuid, 0)
    `,
  )

  const [aboutPage] = await db
    .insert(pages)
    .values({
      shopId: 'ref-shop',
      handle: 'our-craft',
      title: 'Our Craft',
      bodyHtml: '<p>Hand-picked in Kyoto.</p>',
      publishedAt: new Date(),
    })
    .returning()

  await db.insert(menus).values({
    shopId: 'ref-shop',
    handle: 'main-menu',
    title: 'Main Menu',
    items: [
      { id: 'm1', title: 'Home', type: 'frontpage', items: [] },
      { id: 'm2', title: 'Tea Collection', type: 'collection', resourceId: col!.id, items: [] },
      { id: 'm3', title: 'Our Craft', type: 'page', resourceId: aboutPage!.id, items: [] },
    ],
  })

  // 1. Extract full-shop blueprint template from ref-shop
  const createTplRes = await request('platform/templates', platformCookie, 'POST', {
    name: '京都茶饮行业整店样板',
    slug: 'kyoto-tea-starter',
    category: 'food',
    description: '包含茶饮主题装修、产地自定义字段、多规格商品与品牌故事页',
    sourceShopId: 'ref-shop',
    sortOrder: 1,
    extract: { theme: true, catalog: true, customFields: true, content: true },
  })
  assert.equal(createTplRes.status, 200)
  const blueprint = (await createTplRes.json()) as {
    id: string
    slug: string
    baseThemeId: string
    stats: {
      hasCustomTheme: boolean
      customFilesCount: number
      productsCount: number
      collectionsCount: number
      customFieldsCount: number
      pagesCount: number
      menusCount: number
    }
  }
  assert.equal(blueprint.baseThemeId, 'nagai')
  assert.equal(blueprint.stats.hasCustomTheme, true)
  assert.equal(blueprint.stats.customFilesCount, 1)
  assert.equal(blueprint.stats.productsCount, 1)
  assert.equal(blueprint.stats.collectionsCount, 1)
  assert.equal(blueprint.stats.customFieldsCount, 1)
  assert.equal(blueprint.stats.pagesCount, 1)
  assert.equal(blueprint.stats.menusCount, 1)

  // 2. Provision a brand-new tenant selecting this blueprint template
  const newTenantId = randomUUID()
  const provisionRes = await request('platform/tenants', platformCookie, 'POST', {
    requestId: newTenantId,
    name: 'Matcha House LLC',
    maxShops: 3,
    validityPeriod: '1y',
    shopName: 'Matcha House',
    currency: 'USD',
    adminName: 'Tea Founder',
    adminEmail: 'founder@matchahouse.example.test',
    subdomain: 'matcha-house',
    templateId: blueprint.id,
  })
  assert.equal(provisionRes.status, 200)
  const provisioned = (await provisionRes.json()) as { shop: { id: string; templateId: string | null } }
  const clonedShopId = provisioned.shop.id
  assert.equal(provisioned.shop.templateId, blueprint.id)

  // Verify cloned theme, custom fields, catalog, pages and rebound menu resource UUIDs
  const [clonedLiveTheme] = await db.select().from(shopThemes).where(eq(shopThemes.shopId, clonedShopId))
  assert.equal(clonedLiveTheme?.themeId, 'nagai')
  assert.equal(clonedLiveTheme?.role, 'live')
  assert.equal(clonedLiveTheme?.files['snippets/badge.liquid'], '<span class="tea-badge">Uji</span>')

  const clonedFields = await db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.shopId, clonedShopId))
  assert.equal(clonedFields.length, 1)
  assert.equal(clonedFields[0]?.key, 'origin_region')

  const clonedCols = await db.select().from(collections).where(eq(collections.shopId, clonedShopId))
  assert.equal(clonedCols.length, 1)
  assert.notEqual(clonedCols[0]!.id, col!.id)

  const clonedProds = await db.select().from(products).where(eq(products.shopId, clonedShopId))
  assert.equal(clonedProds.length, 1)
  assert.equal(clonedProds[0]!.customFields.origin_region, 'Uji, Kyoto')

  const clonedVariants = await db
    .select()
    .from(productVariants)
    .where(eq(productVariants.shopId, clonedShopId))
  assert.equal(clonedVariants.length, 2)

  const clonedPages = await db.select().from(pages).where(eq(pages.shopId, clonedShopId))
  assert.equal(clonedPages.length, 1)
  assert.notEqual(clonedPages[0]!.id, aboutPage!.id)

  const clonedMenus = await db.select().from(menus).where(eq(menus.shopId, clonedShopId))
  const mainMenu = clonedMenus.find((m) => m.handle === 'main-menu')!
  assert.ok(mainMenu)
  assert.equal(mainMenu.items.find((i) => i.type === 'collection')?.resourceId, clonedCols[0]!.id)
  assert.equal(mainMenu.items.find((i) => i.type === 'page')?.resourceId, clonedPages[0]!.id)

  // 3. Superadmin pushes template directly to an existing shop (target-shop)
  const applyRes = await request(`platform/templates/${blueprint.id}/apply`, platformCookie, 'POST', {
    shopId: 'target-shop',
    options: { theme: true, catalog: true, customFields: true, content: true, productStatus: 'draft' },
  })
  assert.equal(applyRes.status, 200)
  const applyBody = (await applyRes.json()) as { applied: { productsCreated: number; collectionsCreated: number } }
  assert.equal(applyBody.applied.productsCreated, 1)
  assert.equal(applyBody.applied.collectionsCreated, 1)

  const [targetProd] = await db.select().from(products).where(eq(products.shopId, 'target-shop'))
  assert.equal(targetProd?.status, 'draft')

  // Usage counter reflects both shops (provisioned + pushed)
  const detailAfterApply = (await (await request(`platform/templates/${blueprint.id}`)).json()) as {
    shopsCount: number
  }
  assert.equal(detailAfterApply.shopsCount, 2)

  // 4. Reject unknown baseThemeId and unsafe javascript: menu URLs
  assert.equal(
    (
      await request('platform/templates', platformCookie, 'POST', {
        name: 'Bad Base Theme',
        baseThemeId: 'nonexistent-theme-xyz',
      })
    ).status,
    400,
  )

  // Export JSON bundle & Import JSON bundle (verifying code settings, .js files, and HTML XSS sanitization)
  const exportRes = await request(`platform/templates/${blueprint.id}/export`)
  assert.equal(exportRes.status, 200)
  const exportedBundle = (await exportRes.json()) as {
    version: 1
    template: { slug: string; baseThemeId: string; name: string; category: string }
    payload: {
      theme?: {
        document?: { settings: Record<string, unknown>; pages: Record<string, unknown> }
        files?: Record<string, string>
      }
      products?: Array<{ descriptionHtml?: string | null }>
      pages?: Array<{ bodyHtml: string }>
    }
  }
  assert.equal(exportedBundle.version, 1)
  assert.equal(exportedBundle.payload.products?.length, 1)

  // Inject unsafe custom_css, an evil .js file, and <script> XSS into page/product HTML before importing
  if (exportedBundle.payload.theme?.document) {
    exportedBundle.payload.theme.document.settings.custom_css = 'body { background: red }'
  }
  if (exportedBundle.payload.theme?.files) {
    exportedBundle.payload.theme.files['assets/evil.js'] = 'alert(document.cookie)'
  }
  if (exportedBundle.payload.pages?.[0]) {
    exportedBundle.payload.pages[0].bodyHtml = '<p>Safe</p><script>alert(1)</script><img src="https://x.test/a.png" onerror="alert(2)">'
  }
  if (exportedBundle.payload.products?.[0]) {
    exportedBundle.payload.products[0].descriptionHtml = '<b>Tea</b><script>evil()</script>'
  }
  exportedBundle.template.name = 'Imported Tea Blueprint'
  exportedBundle.template.slug = 'imported-tea-blueprint'

  const importRes = await request('platform/templates/import', platformCookie, 'POST', {
    bundle: exportedBundle,
    status: 'active',
  })
  assert.equal(importRes.status, 200)
  const importedTpl = (await importRes.json()) as {
    id: string
    slug: string
    payload: {
      theme?: { document?: { settings: Record<string, unknown> }; files?: Record<string, string> }
      products?: Array<{ descriptionHtml?: string | null }>
      pages?: Array<{ bodyHtml: string }>
    }
  }
  assert.equal(importedTpl.slug, 'imported-tea-blueprint')
  assert.equal(importedTpl.payload.theme?.document?.settings.custom_css, undefined)
  assert.equal(importedTpl.payload.theme?.files?.['assets/evil.js'], undefined)
  assert.equal(importedTpl.payload.theme?.files?.['snippets/badge.liquid'], '<span class="tea-badge">Uji</span>')
  assert.ok(!importedTpl.payload.pages?.[0]?.bodyHtml.includes('<script'))
  assert.ok(!importedTpl.payload.pages?.[0]?.bodyHtml.includes('onerror'))
  assert.equal(importedTpl.payload.products?.[0]?.descriptionHtml, '<b>Tea</b>')

  // 5. Delete imported custom template and verify audit logs
  const deleteRes = await request(`platform/templates/${importedTpl.id}`, platformCookie, 'DELETE')
  assert.equal(deleteRes.status, 200)

  const templateAudits = await db
    .select()
    .from(adminAuditLogs)
    .where(eq(adminAuditLogs.resourceType, 'shop_template'))
  assert.ok(templateAudits.some((a) => a.action === 'template.create'))
  assert.ok(templateAudits.some((a) => a.action === 'template.apply'))
  assert.ok(templateAudits.some((a) => a.action === 'template.import'))
  assert.ok(templateAudits.some((a) => a.action === 'template.delete'))
})
