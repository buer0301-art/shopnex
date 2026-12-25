import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { shops, tenants, user } from '@shopnex/core/schema'
import { shopMembers, tenantMembers } from '@shopnex/tenancy/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'extension-auth-tests-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'
delete process.env.OPEN_SIGNUP

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed, setActiveShop } = await import('@shopnex/auth')
const { app } = await import('../src')

const PASSWORD = 'extension-test-password'
const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'

// Minimal valid 1x1 transparent PNG
const ONE_BY_ONE_PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
)

let merchantId = ''
let webCookie = ''

before(async () => {
  await prepareDatabase()

  const created = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name: 'Merchant Owner', email: 'merchant@example.test', password: PASSWORD },
    }),
  )
  merchantId = created.user.id

  // Create a multi-shop tenant owned by merchant@example.test
  await db.insert(tenants).values([
    { id: 'tenant-main', slug: 'tenant-main', name: 'Main Merchant Tenant' },
    { id: 'tenant-other', slug: 'tenant-other', name: 'Other Tenant' },
  ])

  await db.insert(tenantMembers).values({
    id: 'tm-main-owner',
    tenantId: 'tenant-main',
    userId: merchantId,
    role: 'owner',
  })

  await db.insert(shops).values([
    {
      id: 'shop-alpha',
      tenantId: 'tenant-main',
      slug: 'shop-alpha',
      subdomain: 'shop-alpha',
      name: 'Alpha Store',
      currency: 'USD',
    },
    {
      id: 'shop-beta',
      tenantId: 'tenant-main',
      slug: 'shop-beta',
      subdomain: 'shop-beta',
      name: 'Beta Europe',
      currency: 'EUR',
    },
    {
      id: 'shop-outsider',
      tenantId: 'tenant-other',
      slug: 'shop-outsider',
      subdomain: 'shop-outsider',
      name: 'Outsider Store',
      currency: 'GBP',
    },
  ])

  await db.insert(shopMembers).values([
    { id: 'sm-alpha', organizationId: 'shop-alpha', userId: merchantId, role: 'owner' },
    { id: 'sm-beta', organizationId: 'shop-beta', userId: merchantId, role: 'owner' },
  ])

  // Also establish a regular browser cookie session pinned to shop-alpha
  const webLogin = await auth.api.signInEmail({
    body: { email: 'merchant@example.test', password: PASSWORD },
    returnHeaders: true,
  })
  webCookie = webLogin.headers
    .getSetCookie()
    .map((v) => v.split(';')[0])
    .join('; ')
  const webSession = await auth.api.getSession({ headers: new Headers({ cookie: webCookie }) })
  assert.ok(webSession)
  await setActiveShop({
    sessionId: webSession.session.id,
    userId: merchantId,
    superAdmin: false,
    shopId: 'shop-alpha',
  })
})

after(() => {
  setImmediate(() => process.exit())
})

test('CORS preflight permits chrome-extension origin and custom extension headers', async () => {
  const res = await app.request('http://localhost:3000/api/v1/admin/products', {
    method: 'OPTIONS',
    headers: {
      origin: EXT_ORIGIN,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, x-extension-token, x-shop-id',
    },
  })
  assert.equal(res.status, 204)
  const allowHeaders = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase()
  assert.match(allowHeaders, /x-extension-token/)
  assert.match(allowHeaders, /x-shop-id/)
})

test('extension login, multi-shop targeting via X-Shop-Id, file upload, isolation and logout', async () => {
  // 1. Invalid password returns 401
  const badRes = await app.request('http://localhost:3000/api/v1/extension/login', {
    method: 'POST',
    headers: { origin: EXT_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'merchant@example.test', password: 'wrong-password' }),
  })
  assert.equal(badRes.status, 401)

  // 2. Temporary password accounts are refused cleanly with 403
  await db.update(user).set({ mustChangePassword: true }).where(eq(user.id, merchantId))
  const mustChangeRes = await app.request('http://localhost:3000/api/v1/extension/login', {
    method: 'POST',
    headers: { origin: EXT_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'merchant@example.test', password: PASSWORD }),
  })
  assert.equal(mustChangeRes.status, 403)
  await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, merchantId))

  // 3. Valid tenant login from chrome-extension:// origin returns token + accessible shops
  const loginRes = await app.request('http://localhost:3000/api/v1/extension/login', {
    method: 'POST',
    headers: { origin: EXT_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'merchant@example.test', password: PASSWORD }),
  })
  assert.equal(loginRes.status, 200, await loginRes.clone().text())
  const loginData = (await loginRes.json()) as {
    token: string
    user: { id: string; email: string }
    shops: { id: string; name: string; currency: string; tenantId: string }[]
  }
  assert.ok(loginData.token.length > 10)
  assert.equal(loginData.user.id, merchantId)
  const shopIds = loginData.shops.map((s) => s.id)
  assert.ok(shopIds.includes('shop-alpha'))
  assert.ok(shopIds.includes('shop-beta'))
  assert.ok(!shopIds.includes('shop-outsider'))

  // 4. Upload image to shop-beta via X-Shop-Id
  const form = new FormData()
  form.set('file', new File([ONE_BY_ONE_PNG], 'sample.png', { type: 'image/png' }))
  form.set('alt', 'Sample collected image')
  const uploadRes = await app.request('http://localhost:3000/api/v1/admin/files', {
    method: 'POST',
    headers: {
      origin: EXT_ORIGIN,
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-beta',
    },
    body: form,
  })
  assert.equal(uploadRes.status, 200, await uploadRes.clone().text())
  const uploaded = (await uploadRes.json()) as { url: string }
  assert.match(uploaded.url, /shop-beta/)

  // 5. Publish a product specifically into shop-beta while web cookie remains on shop-alpha
  const createBetaRes = await app.request('http://localhost:3000/api/v1/admin/products', {
    method: 'POST',
    headers: {
      origin: EXT_ORIGIN,
      'content-type': 'application/json',
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-beta',
      // Even if the browser sends a cookie for shop-alpha, X-Extension-Token + X-Shop-Id must govern
      cookie: webCookie,
    },
    body: JSON.stringify({
      title: 'Collected Espresso Maker',
      status: 'draft',
      priceCents: 4999,
      images: [{ url: uploaded.url, alt: 'Sample collected image' }],
    }),
  })
  assert.equal(createBetaRes.status, 200, await createBetaRes.clone().text())
  const betaProduct = (await createBetaRes.json()) as { id: string; title: string }
  assert.equal(betaProduct.title, 'Collected Espresso Maker')

  // Verify web session is still untouched on shop-alpha and does NOT contain shop-beta's product
  const webShopRes = await app.request('http://localhost:3000/api/v1/admin/shop', {
    headers: { cookie: webCookie },
  })
  assert.equal(((await webShopRes.json()) as { id: string }).id, 'shop-alpha')

  const alphaProductsRes = await app.request('http://localhost:3000/api/v1/admin/products', {
    headers: {
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-alpha',
    },
  })
  const alphaProducts = (await alphaProductsRes.json()) as { items: { id: string }[] }
  assert.ok(!alphaProducts.items.some((p) => p.id === betaProduct.id))

  const betaProductsRes = await app.request('http://localhost:3000/api/v1/admin/products', {
    headers: {
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-beta',
    },
  })
  const betaProducts = (await betaProductsRes.json()) as { items: { id: string }[] }
  assert.ok(betaProducts.items.some((p) => p.id === betaProduct.id))

  // 6. Cross-tenant X-Shop-Id is strictly forbidden (403)
  const crossTenantRes = await app.request('http://localhost:3000/api/v1/admin/shop', {
    headers: {
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-outsider',
    },
  })
  assert.equal(crossTenantRes.status, 403)

  // 7. Suspending the tenant blocks extension access immediately
  await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, 'tenant-main'))
  const suspendedRes = await app.request('http://localhost:3000/api/v1/admin/shop', {
    headers: {
      'x-extension-token': loginData.token,
      'x-shop-id': 'shop-beta',
    },
  })
  assert.equal(suspendedRes.status, 403)
  await db.update(tenants).set({ status: 'active' }).where(eq(tenants.id, 'tenant-main'))

  // 8. Logout invalidates ONLY the extension token, leaving the web session alive
  const logoutRes = await app.request('http://localhost:3000/api/v1/extension/logout', {
    method: 'POST',
    headers: { 'x-extension-token': loginData.token },
  })
  assert.equal(logoutRes.status, 200)
  assert.deepEqual(await logoutRes.json(), { ok: true })

  const afterLogoutRes = await app.request('http://localhost:3000/api/v1/extension/session', {
    headers: { 'x-extension-token': loginData.token, cookie: webCookie },
  })
  assert.equal(afterLogoutRes.status, 401)

  const webStillAlive = await app.request('http://localhost:3000/api/v1/admin/shop', {
    headers: { cookie: webCookie },
  })
  assert.equal(webStillAlive.status, 200)
})
