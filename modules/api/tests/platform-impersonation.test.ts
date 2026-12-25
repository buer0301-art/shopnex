import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { shops, tenants, user } from '@shopnex/core/schema'
import { adminAuditLogs } from '@shopnex/tenancy/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'platform-impersonation-tests-0123456789'
process.env.APP_URL = 'http://localhost:3000'
process.env.PLATFORM_URL = 'http://localhost:3100'
delete process.env.OPEN_SIGNUP
const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed, getAdminSession, setActiveShop } = await import('@shopnex/auth')
const { platformImpersonationGrants } = await import('@shopnex/auth/schema')
const { app, platformApp } = await import('../src')
let cookie = ''
let otherCookie = ''
let actorId = ''

async function signIn(email: string) {
  const result = await auth.api.signInEmail({ body: { email, password: 'impersonation-test-password' }, returnHeaders: true })
  return result.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
}
before(async () => {
  await prepareDatabase()
  for (const role of ['superadmin', 'user']) {
    const result = await withSignUpAllowed(() => auth.api.signUpEmail({
      body: { name: role, email: `${role}@example.test`, password: 'impersonation-test-password' },
    }))
    await db.update(user).set({ role }).where(eq(user.id, result.user.id))
    if (role === 'superadmin') actorId = result.user.id
  }
  cookie = await signIn('superadmin@example.test')
  otherCookie = await signIn('user@example.test')
  await db.insert(tenants).values({ id: 'target', slug: 'target', name: 'Target tenant' })
  await db.insert(shops).values([
    { id: 'target-shop', tenantId: 'target', slug: 'target-shop', subdomain: 'target-shop', name: 'Target shop' },
    { id: 'another-shop', tenantId: 'target', slug: 'another-shop', subdomain: 'another-shop', name: 'Another shop' },
  ])
})
after(() => { setImmediate(() => process.exit()) })

function request(path: string, options: { cookie?: string; origin?: string; body?: unknown } = {}) {
  return app.request(`http://localhost:3000/api/${path}`, {
    method: options.body === undefined ? 'GET' : 'POST',
    headers: { cookie: options.cookie ?? cookie, origin: options.origin ?? 'http://localhost:3000', 'content-type': 'application/json' },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
}
async function create() {
  const response = await request('platform/impersonation', {
    origin: process.env.PLATFORM_URL, body: { tenantId: 'target', shopId: 'target-shop' },
  })
  assert.equal(response.status, 200, await response.clone().text())
  return await response.json() as { id: string; token: string }
}
const consume = (token: string, options: { cookie?: string; origin?: string } = {}) =>
  request('auth/platform-impersonation/consume', { ...options, body: { token } })

test('one-time Platform impersonation binds actor, session, origin and target and audits exit', async () => {
  assert.equal((await request('platform/impersonation', { cookie: otherCookie, origin: process.env.PLATFORM_URL,
    body: { tenantId: 'target', shopId: 'target-shop' } })).status, 403)
  assert.equal((await request('platform/impersonation', { body: { tenantId: 'target', shopId: 'target-shop' } })).status, 403)
  assert.equal((await request('v1/admin/shop')).status, 403)
  const actor = await auth.api.getSession({ headers: new Headers({ cookie }) })
  assert.ok(actor)
  assert.equal(await setActiveShop({ userId: actorId, sessionId: actor.session.id, superAdmin: true, shopId: 'target-shop' }), false)
  const grant = await create()
  assert.equal((await consume(grant.token, { cookie: otherCookie })).status, 403)
  const secondSession = await signIn('superadmin@example.test')
  assert.equal((await consume(grant.token, { cookie: secondSession })).status, 403)
  assert.equal((await consume(grant.token, { origin: process.env.PLATFORM_URL })).status, 403)
  const responses = await Promise.all([consume(grant.token), consume(grant.token)])
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 403])
  const consumed = responses.find((response) => response.status === 200)!
  const marker = consumed.headers.getSetCookie().find((value) => value.startsWith('shopnex.platform-impersonation='))!
  assert.match(marker, /HttpOnly/i)
  assert.match(marker, /SameSite=Lax/i)
  const impersonatedCookie = `${cookie}; ${marker.split(';')[0]}`
  const current = await getAdminSession(new Headers({ cookie: impersonatedCookie }))
  assert.equal(current?.user.role, 'user')
  assert.equal(current?.session.platformImpersonation?.shopId, 'target-shop')
  const shopResponse = await request('v1/admin/shop', { cookie: impersonatedCookie })
  assert.equal(shopResponse.status, 200)
  assert.equal(((await shopResponse.json()) as { id: string }).id, 'target-shop')
  assert.equal((await request('platform/tenants', { cookie: impersonatedCookie })).status, 403)
  assert.equal((await request('v1/admin/tenants/target/members', { cookie: impersonatedCookie })).status, 403)
  assert.equal((await request('auth/admin/set-role', { cookie: impersonatedCookie,
    body: { userId: actorId, role: 'user' } })).status, 403)
  assert.equal((await request('platform/tenants')).status, 200)
  await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, 'target'))
  assert.equal((await request('v1/admin/shop', { cookie: impersonatedCookie })).status, 401)
  const stopped = await request('auth/platform-impersonation/stop', { cookie: impersonatedCookie, body: {} })
  assert.equal(stopped.status, 200)
  assert.match(stopped.headers.getSetCookie().join(';'), /Max-Age=0/i)
  await db.update(tenants).set({ status: 'active' }).where(eq(tenants.id, 'target'))
  assert.equal((await request('v1/admin/shop', { cookie: impersonatedCookie })).status, 401)
  assert.equal((await db.select().from(user).where(eq(user.id, actorId)))[0]?.role, 'superadmin')
  const entries = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.resourceId, grant.id))
  assert.deepEqual(entries.map((entry) => entry.action), [
    'impersonation.create', 'impersonation.failure', 'impersonation.failure',
    'impersonation.failure', 'impersonation.success', 'impersonation.failure', 'impersonation.exit',
  ])
  assert.ok(!JSON.stringify(entries).includes(grant.token))
})

test('expired, revoked and forged impersonation credentials fail closed', async () => {
  const expired = await create()
  await db.update(platformImpersonationGrants).set({ expiresAt: new Date(0) }).where(eq(platformImpersonationGrants.id, expired.id))
  assert.equal((await consume(expired.token)).status, 403)
  const revoked = await create()
  assert.equal((await request(`platform/impersonation/${revoked.id}/revoke`, { body: {} })).status, 200)
  assert.equal((await consume(revoked.token)).status, 403)
  assert.equal((await consume('x'.repeat(43))).status, 403)
  assert.equal((await request('v1/admin/shop', { cookie: `${cookie}; shopnex.platform-impersonation=forged` })).status, 401)
  assert.equal((await request('platform/tenants', { cookie: `${cookie}; shopnex.platform-impersonation=` })).status, 401)
})

test('host-only cross-domain impersonation works without shared parent auth cookie, blocks API token backdoors and blocks /api/auth/admin/*', async () => {
  // Direct HTTP calls to Better Auth native /api/auth/admin/* are blocked even for superadmin cookies
  assert.equal(
    (
      await request('auth/admin/set-role', {
        cookie,
        body: { userId: actorId, role: 'superadmin' },
      })
    ).status,
    403,
  )

  // Ticket consumption without any Better Auth session cookie on the admin host
  const grant = await create()
  const consumed = await consume(grant.token, { cookie: '' })
  assert.equal(consumed.status, 200)
  const markerOnly = consumed.headers
    .getSetCookie()
    .find((value) => value.startsWith('shopnex.platform-impersonation='))!
    .split(';')[0]!

  // Impersonation cookie alone authenticates scoped shop access while keeping Platform isolated
  const shopRes = await request('v1/admin/shop', { cookie: markerOnly })
  assert.equal(shopRes.status, 200)
  assert.equal(((await shopRes.json()) as { id: string }).id, 'target-shop')

  // Creating permanent API tokens during impersonation is forbidden
  const tokenRes = await request('v1/admin/api-tokens', {
    cookie: markerOnly,
    body: { name: 'Backdoor', scopes: ['read_products'] },
  })
  assert.equal(tokenRes.status, 403)

  // Stopping impersonation with only the impersonation cookie revokes the grant cleanly
  assert.equal((await request('auth/platform-impersonation/stop', { cookie: markerOnly, body: {} })).status, 200)
  assert.equal((await request('v1/admin/shop', { cookie: markerOnly })).status, 401)
})

test('storefront hosts block auth, platform and cookie-based admin routes while serving storefront and pixel-frame', async () => {
  const sfReq = (path: string, extraHeaders: Record<string, string> = {}) =>
    app.request(`http://target-shop.localhost:3000/api/${path}`, {
      headers: { host: 'target-shop.localhost:3000', cookie, ...extraHeaders },
    })

  assert.equal((await sfReq('auth/get-session')).status, 404)
  assert.equal((await sfReq('platform/tenants')).status, 404)
  assert.equal((await sfReq('v1/admin/shop')).status, 403)
  assert.equal((await sfReq('v1/storefront/pixel-frame')).status, 200)
})

test('platformApp strips impersonation cookie from non-native Request subclasses without throwing', async () => {
  const impersonatedCookie = `${cookie}; shopnex.platform-impersonation=active-token`
  const makeSrvxLikeRequest = (url: string, method: string, bodyText?: string) => {
    const controller = new AbortController()
    const stream =
      bodyText === undefined
        ? null
        : new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(bodyText))
              c.close()
            },
          })
    const fake = Object.create(Request.prototype) as Request
    Object.defineProperties(fake, {
      url: { get: () => url },
      method: { get: () => method },
      headers: {
        get: () =>
          new Headers({
            cookie: impersonatedCookie,
            origin: process.env.PLATFORM_URL!,
            'content-type': 'application/json',
          }),
      },
      signal: { get: () => controller.signal },
      body: { get: () => stream },
    })
    return fake
  }

  const sessionRes = await platformApp.fetch(
    makeSrvxLikeRequest('http://localhost:3100/api/auth/get-session', 'GET'),
  )
  assert.equal(sessionRes.status, 200)

  const rpcRes = await platformApp.fetch(
    makeSrvxLikeRequest('http://localhost:3100/api/rpc/platform/tenants/list', 'POST', JSON.stringify({ json: {} })),
  )
  assert.equal(rpcRes.status, 200, await rpcRes.clone().text())
})
