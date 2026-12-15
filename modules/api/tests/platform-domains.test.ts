import assert from 'node:assert/strict'
import { after, before, mock, test } from 'node:test'
import { Resolver } from 'node:dns/promises'
import tls from 'node:tls'
import { EventEmitter } from 'node:events'
import { eq } from 'drizzle-orm'
import { user, shops } from '@shopnex/core/schema'
import { adminAuditLogs, platformDomains, shopDomains } from '@shopnex/tenancy/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.ROOT_DOMAIN = 'bootstrap.example.com'
process.env.SHOPNEX_SECRET = 'platform-domains-tests-0123456789'
process.env.APP_URL = 'http://localhost:3000'
process.env.PLATFORM_PUBLIC_INGRESS = '203.0.113.1'
delete process.env.OPEN_SIGNUP
const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed } = await import('@shopnex/auth')
const { app } = await import('../src')
const { resolveStorefrontShop, getShopById, domainService, platformDomainService } = await import('@shopnex/tenancy')
const { normalizeRootDomain } = await import('../../tenancy/src/domain-checks')
let cookie = ''
let txtRecords: string[][] = []
let actualAddress = '203.0.113.1'
let sslFailure = false
let sslExpiry = new Date(Date.now() + 90 * 86_400_000)

before(async () => {
  await prepareDatabase()
  const { user: created } = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name: 'Domain operator', email: 'domains@example.test', password: 'domain-tests-password' },
    }),
  )
  await db.update(user).set({ role: 'superadmin' }).where(eq(user.id, created.id))
  const signedIn = await auth.api.signInEmail({
    body: { email: created.email, password: 'domain-tests-password' },
    returnHeaders: true,
  })
  cookie = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  await db.insert(shops).values({ id: 'fashion', name: 'Fashion', slug: 'fashion', subdomain: 'fashion' })
  mock.method(Resolver.prototype, 'resolveTxt', async () => txtRecords)
  mock.method(Resolver.prototype, 'resolve4', async () => [actualAddress])
  mock.method(Resolver.prototype, 'resolve6', async () => [])
  mock.method(tls, 'connect', () => {
    const socket = Object.assign(new EventEmitter(), {
      setTimeout: () => socket,
      end: () => {},
      getPeerCertificate: () => ({ valid_to: sslExpiry.toUTCString() }),
    })
    setImmediate(() =>
      sslFailure ? socket.emit('error', new Error('Certificate hostname mismatch')) : socket.emit('secureConnect'),
    )
    return socket as unknown as tls.TLSSocket
  })
})
after(() => {
  mock.restoreAll()
  setImmediate(() => process.exit())
})
const request = (path: string, body?: unknown, session = cookie) =>
  app.request(`http://localhost:3000/api/platform/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { cookie: session, origin: 'http://localhost:3000', 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
const storefront = (host: string) => resolveStorefrontShop(new Headers({ host }))

test('root domain normalization accepts canonical public hosts and rejects paths, IPs and unknown TLDs', () => {
  assert.equal(normalizeRootDomain(' HTTPS://Example.COM.:8443/ '), 'example.com')
  assert.equal(normalizeRootDomain('例子.中国'), 'xn--fsqu00a.xn--fiqs8s')
  for (const value of [
    '127.0.0.1',
    'http://[::1]',
    'example',
    'example.invalid',
    'example.com/path',
    'example.com/a/..',
    'example.com?x=1',
    'example.com#x',
    'ftp://example.com',
    'https://user@example.com',
  ])
    assert.throws(() => normalizeRootDomain(value), { code: 'INVALID_INPUT' }, value)
})

test('Platform domains require TXT verification and confirmation, route from the DB, and keep DNS/SSL independent', async () => {
  assert.equal((await request('domains', undefined, '')).status, 401)
  const initial = (await (await request('domains')).json()) as {
    primary: null
    candidate: { id: string; rootDomain: string; status: string }
  }
  assert.equal(initial.primary, null)
  assert.equal(initial.candidate.rootDomain, 'bootstrap.example.com')
  assert.equal(initial.candidate.status, 'pending')
  assert.equal((await storefront('fashion.bootstrap.example.com')).ok, false)
  const response = await request('domains', { rootDomain: 'https://EXAMPLE.com:8443/' })
  assert.equal(response.status, 200)
  const candidate = (await response.json()) as { id: string; verificationToken: string }
  const repeated = (await (await request('domains', { rootDomain: 'example.com' })).json()) as { id: string }
  assert.equal(repeated.id, candidate.id)
  assert.equal(
    (await request('domains', { rootDomain: 'example.com', makePrimary: true, confirmed: true })).status,
    409,
  )
  const wrongTxt = (await (await request(`domains/${candidate.id}/verify`, {})).json()) as {
    status: string
    verificationError: string
  }
  assert.equal(wrongTxt.status, 'pending')
  assert.ok(wrongTxt.verificationError)
  txtRecords = [[candidate.verificationToken.slice(0, 10), candidate.verificationToken.slice(10)]]
  assert.equal(
    ((await (await request(`domains/${candidate.id}/verify`, {})).json()) as { status: string }).status,
    'verified',
  )
  assert.equal((await request('domains', { rootDomain: 'example.com', makePrimary: true })).status, 400)
  assert.equal(
    (await request('domains', { rootDomain: 'example.com', makePrimary: true, confirmed: true })).status,
    200,
  )
  assert.equal((await storefront('fashion.example.com')).ok, true)
  assert.equal((await getShopById('fashion'))?.storefrontUrl, 'https://fashion.example.com')
  assert.equal((await storefront('platform.example.com')).ok, false)
  await assert.rejects(domainService.addDomain('fashion', 'other.example.com'), { code: 'INVALID_DOMAIN' })
  const dns = (await (await request(`domains/${candidate.id}/dns`, {})).json()) as {
    dnsStatus: string
    sslStatus: string
  }
  assert.deepEqual([dns.dnsStatus, dns.sslStatus], ['valid', 'unchecked'])
  sslFailure = true
  const badSsl = (await (await request(`domains/${candidate.id}/ssl`, {})).json()) as {
    dnsStatus: string
    sslStatus: string
    sslError: string
  }
  assert.deepEqual([badSsl.dnsStatus, badSsl.sslStatus], ['valid', 'failed'])
  assert.match(badSsl.sslError, /hostname mismatch/)
  sslFailure = false
  assert.equal(
    ((await (await request(`domains/${candidate.id}/ssl`, {})).json()) as { sslStatus: string }).sslStatus,
    'valid',
  )
  sslExpiry = new Date(Date.now() + 5 * 86_400_000)
  assert.equal(
    ((await (await request(`domains/${candidate.id}/ssl`, {})).json()) as { sslStatus: string }).sslStatus,
    'expiring',
  )
  actualAddress = '203.0.113.2'
  const mismatch = (await (await request(`domains/${candidate.id}/dns`, {})).json()) as {
    dnsStatus: string
    sslStatus: string
  }
  assert.deepEqual([mismatch.dnsStatus, mismatch.sslStatus], ['failed', 'expiring'])
  delete process.env.PLATFORM_PUBLIC_INGRESS
  const unconfigured = (await (await request(`domains/${candidate.id}/dns`, {})).json()) as {
    dnsResult: { error: string }
  }
  assert.match(unconfigured.dnsResult.error, /not configured/)
  const replacement = (await (await request('domains', { rootDomain: 'example.org' })).json()) as {
    id: string
    verificationToken: string
  }
  txtRecords = [[replacement.verificationToken]]
  await request(`domains/${replacement.id}/verify`, {})
  assert.equal(
    (await request('domains', { rootDomain: 'example.org', makePrimary: true, confirmed: true })).status,
    409,
  )
  assert.equal(
    (
      await request('domains', {
        rootDomain: 'example.org',
        makePrimary: true,
        confirmed: true,
        expectedPrimaryId: candidate.id,
      })
    ).status,
    200,
  )
  assert.equal((await storefront('fashion.example.org')).ok, true)
  // Even a legacy custom-domain row cannot reactivate a disabled platform root.
  await db
    .insert(shopDomains)
    .values({ id: 'old-system-domain', shopId: 'fashion', domain: 'fashion.example.com', verifiedAt: new Date() })
  assert.equal((await storefront('fashion.example.com')).ok, false)
  assert.equal((await getShopById('fashion'))?.storefrontUrl, 'https://fashion.example.org')
  assert.equal((await platformDomainService.primaryRootDomain())?.host, 'example.org')
  assert.equal((await db.select().from(platformDomains).where(eq(platformDomains.isPrimary, true))).length, 1)
  const audit = await db.select().from(adminAuditLogs)
  assert.equal(audit.filter((entry) => entry.action === 'domain.primary').length, 2)
  assert.ok(!JSON.stringify(audit).includes(candidate.verificationToken))
})
