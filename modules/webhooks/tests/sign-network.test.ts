// What receivers verify (Standard Webhooks signing) and what keeps a merchant's URL away from the platform's own network.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, test } from 'node:test'
import { assertPublicHost, publicFetch, storefrontFetch } from '../src/network'
import { generateSecret, sign, signedHeaders } from '../src/sign'

describe('signing', () => {
  test('a secret is whsec_ and 24 random bytes in base64, and no two are the same', () => {
    const a = generateSecret()
    assert.match(a, /^whsec_[A-Za-z0-9+/]{32}$/)
    assert.equal(Buffer.from(a.slice(6), 'base64').length, 24)
    assert.notEqual(a, generateSecret())
  })

  test('the signature is HMAC-SHA256 over "id.timestamp.body", keyed with the secret’s bytes, as v1,<base64>', () => {
    const secret = 'whsec_' + Buffer.from('0123456789abcdef').toString('base64')
    const expected =
      'v1,' + createHmac('sha256', Buffer.from('0123456789abcdef')).update('msg_1.1700000000.{"a":1}').digest('base64')
    assert.equal(sign(secret, 'msg_1', 1_700_000_000, '{"a":1}'), expected)
    assert.notEqual(sign(secret, 'msg_1', 1_700_000_000, '{"a":2}'), expected, 'the body is signed')
    assert.notEqual(sign(secret, 'msg_2', 1_700_000_000, '{"a":1}'), expected, 'the id is signed')
    assert.notEqual(sign(secret, 'msg_1', 1_700_000_001, '{"a":1}'), expected, 'the timestamp is signed')
  })

  test('headers carry the id, the timestamp in seconds and the signature of that timestamp', () => {
    const secret = generateSecret()
    const now = new Date('2026-03-01T10:00:00.900Z')
    const headers = signedHeaders(secret, 'del_1', '{"x":true}', now)
    const timestamp = Math.floor(now.getTime() / 1000)
    assert.equal(headers['webhook-id'], 'del_1')
    assert.equal(headers['webhook-timestamp'], String(timestamp))
    assert.equal(headers['webhook-signature'], sign(secret, 'del_1', timestamp, '{"x":true}'))
    assert.equal(headers['content-type'], 'application/json')
    assert.equal(headers['user-agent'], 'Shopnex-Webhooks/1.0')
  })

  test('a retry signs a new timestamp, so its signature differs while the id stays', () => {
    const secret = generateSecret()
    const first = signedHeaders(secret, 'del_1', 'b', new Date(1_700_000_000_000))
    const retry = signedHeaders(secret, 'del_1', 'b', new Date(1_700_000_060_000))
    assert.equal(first['webhook-id'], retry['webhook-id'])
    assert.notEqual(first['webhook-signature'], retry['webhook-signature'])
  })
})

describe('assertPublicHost', () => {
  const refused = (host: string) => assertPublicHost(new URL(`http://${host}/hook`))

  test('refuses loopback, private, link-local (cloud metadata) and carrier-grade addresses', async () => {
    for (const host of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.5',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
    ])
      await assert.rejects(refused(host), /private network address/, host)
  })

  test('refuses the same in IPv6, including dotted and hex IPv4-mapped, compatible, NAT64 and 6to4 forms', async () => {
    for (const host of [
      '[::1]',
      '[fc00::1]',
      '[fe80::1]',
      '[::ffff:127.0.0.1]',
      '[::ffff:10.0.0.1]',
      '[::ffff:a9fe:a9fe]',
      '[::ffff:7f00:1]',
      '[::a9fe:a9fe]',
      '[64:ff9b::a00:1]',
      '[2002:7f00:1::]',
    ])
      await assert.rejects(refused(host), /private network address/, host)
  })

  test('refuses a name that resolves to one', async () => {
    await assert.rejects(refused('localhost'), /private network address/)
  })

  test('lets a public address through', async () => {
    await refused('8.8.8.8')
    await refused('[2606:4700:4700::1111]')
    await refused('172.32.0.1')
  })

  test('blocks 198.18.0.0/15 by default and allows it only when ALLOW_FAKE_IP_PROXY=true', async () => {
    const prev = process.env.ALLOW_FAKE_IP_PROXY
    delete process.env.ALLOW_FAKE_IP_PROXY
    try {
      await assert.rejects(refused('198.18.1.217'), /private network address/)
      process.env.ALLOW_FAKE_IP_PROXY = 'true'
      await refused('198.18.1.217')
      await assert.rejects(refused('127.0.0.1'), /private network address/)
      await assert.rejects(refused('169.254.169.254'), /private network address/)
    } finally {
      if (prev === undefined) delete process.env.ALLOW_FAKE_IP_PROXY
      else process.env.ALLOW_FAKE_IP_PROXY = prev
    }
  })
})

describe('publicFetch', () => {
  test('refuses a private address, whether typed as an address or a name that resolves to one', async () => {
    await assert.rejects(publicFetch('http://127.0.0.1:9/'), /private network/)
    await assert.rejects(publicFetch('http://[::1]:9/'), /private network/)
    await assert.rejects(publicFetch('http://169.254.169.254/latest/meta-data'), /private network/)
    await assert.rejects(publicFetch('http://localhost:9/'), /private network/)
  })

  test('only http and https', async () => {
    await assert.rejects(publicFetch('file:///etc/passwd'), /not supported/)
  })
})

describe('storefrontFetch', () => {
  test('still blocks untrusted private custom domains in multi-tenant mode while allowing operator ROOT_DOMAIN subdomains', async () => {
    const prevMode = process.env.TENANCY_MODE
    const prevRoot = process.env.ROOT_DOMAIN
    const prevStorefront = process.env.STOREFRONT_URL
    try {
      process.env.TENANCY_MODE = 'multi'
      process.env.ROOT_DOMAIN = 'http://lvh.me:4321'
      process.env.STOREFRONT_URL = 'http://localhost:4321'

      // Untrusted private host must still be rejected by SSRF protection
      await assert.rejects(storefrontFetch('http://127.0.0.1:4321/shopnex/themes.json'), /private network/)
      // Wrong port on ROOT_DOMAIN must still be rejected
      await assert.rejects(storefrontFetch('http://my-shop.lvh.me:9999/shopnex/themes.json'), /private network/)
      // Matching ROOT_DOMAIN subdomain bypasses publicFetch private-IP block (fails only with connection error if port closed)
      const originalFetch = globalThis.fetch
      let fetchedUrl = ''
      globalThis.fetch = (async (input: string | URL | Request) => {
        fetchedUrl = String(input)
        return new Response('{"ok":true}', { status: 200 })
      }) as typeof fetch
      try {
        const res = await storefrontFetch('http://my-shop.lvh.me:4321/shopnex/themes.json')
        assert.equal(res.status, 200)
        assert.equal(fetchedUrl, 'http://my-shop.lvh.me:4321/shopnex/themes.json')
      } finally {
        globalThis.fetch = originalFetch
      }
    } finally {
      if (prevMode === undefined) delete process.env.TENANCY_MODE
      else process.env.TENANCY_MODE = prevMode
      if (prevRoot === undefined) delete process.env.ROOT_DOMAIN
      else process.env.ROOT_DOMAIN = prevRoot
      if (prevStorefront === undefined) delete process.env.STOREFRONT_URL
      else process.env.STOREFRONT_URL = prevStorefront
    }
  })
})
