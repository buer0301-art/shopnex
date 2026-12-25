import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Resolver } from 'node:dns/promises'
import { after, before, beforeEach, describe, mock, test } from 'node:test'
import { eq } from 'drizzle-orm'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'ssl-certificates-test-secret-0123456789'
process.env.APP_URL = 'https://admin.platform.test'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()

const { shops, user } = await import('@shopnex/core/schema')
const { adminAuditLogs, domainCertificates, platformDomains, shopDomains } = await import('../src/tenancy.schema')
const {
  certificateService,
  cloudflareSaas,
  domainService,
  DomainError,
  platformDomainService,
  sweepCertificateExpirations,
  syncPendingCloudflareDomains,
  TenantError,
} = await import('../src')

// ── Minimal RFC 5280 X.509 v3 DER certificate builder for deterministic tests ──

function derLength(len: number): Buffer {
  if (len < 128) return Buffer.from([len])
  const bytes: number[] = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

const derSeq = (...items: Buffer[]) => derTag(0x30, Buffer.concat(items))
const derSet = (...items: Buffer[]) => derTag(0x31, Buffer.concat(items))
const derOid = (bytes: number[]) => derTag(0x06, Buffer.from(bytes))
const derUtf8 = (text: string) => derTag(0x0c, Buffer.from(text, 'utf8'))
const derOctet = (buf: Buffer) => derTag(0x04, buf)

function derGeneralizedTime(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  return derTag(0x18, Buffer.from(iso, 'ascii'))
}

function derName(cn: string, org?: string): Buffer {
  const rdns: Buffer[] = []
  if (org) {
    // OID 2.5.4.10 (organizationName)
    rdns.push(derSet(derSeq(derOid([0x55, 0x04, 0x0a]), derUtf8(org))))
  }
  // OID 2.5.4.3 (commonName)
  rdns.push(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8(cn))))
  return derSeq(...rdns)
}

function generateTestCert(opts: {
  dnsNames: string[]
  notBefore?: Date
  notAfter?: Date
  org?: string
  issuerKey?: KeyObject
  issuerName?: { cn: string; org?: string }
}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const notBefore = opts.notBefore ?? new Date(Date.now() - 60_000)
  const notAfter = opts.notAfter ?? new Date(Date.now() + 90 * 86_400_000)
  const subjectCn = opts.dnsNames[0] ?? 'example.test'
  const issuerInfo = opts.issuerName ?? { cn: subjectCn, org: opts.org ?? 'Test Trust Services' }
  const signingKey = opts.issuerKey ?? privateKey

  // ecdsa-with-SHA256 (1.2.840.10045.4.3.2)
  const sigAlg = derSeq(derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]))
  const serialBytes = randomBytes(8)
  serialBytes[0]! &= 0x7f
  if (serialBytes[0] === 0) serialBytes[0] = 1
  const serial = derTag(0x02, serialBytes)
  const version = derTag(0xa0, derTag(0x02, Buffer.from([0x02])))
  const validity = derSeq(derGeneralizedTime(notBefore), derGeneralizedTime(notAfter))
  const spki = publicKey.export({ type: 'spki', format: 'der' })

  // SAN extension (OID 2.5.29.17 -> 55 1d 11)
  const generalNames = derSeq(...opts.dnsNames.map((name) => derTag(0x82, Buffer.from(name, 'ascii'))))
  const sanExt = derSeq(derOid([0x55, 0x1d, 0x11]), derOctet(generalNames))
  const extensions = derTag(0xa3, derSeq(sanExt))

  const tbs = derSeq(
    version,
    serial,
    sigAlg,
    derName(issuerInfo.cn, issuerInfo.org),
    validity,
    derName(subjectCn, opts.org),
    spki,
    extensions,
  )

  const signature = sign('sha256', tbs, signingKey)
  const sigBitString = derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]))
  const certDer = derSeq(tbs, sigAlg, sigBitString)
  const lines = certDer.toString('base64').match(/.{1,64}/g) ?? []
  const certificatePem = `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  return { certificatePem, privateKeyPem, publicKey, privateKey }
}

let txtRecords: string[][] = []
let superAdminId = 'super-admin-ssl'
const shopId = 'shop-ssl-test'

before(async () => {
  await prepareDatabase()
  await db.insert(user).values({
    id: superAdminId,
    name: 'Platform Operator',
    email: 'operator-ssl@example.test',
    emailVerified: true,
    role: 'superadmin',
  })
  await db.insert(shops).values({
    id: shopId,
    name: 'Silk Road Store',
    slug: 'silk-road',
    subdomain: 'silk-road',
  })
  mock.method(Resolver.prototype, 'resolveTxt', async () => txtRecords)
})

beforeEach(async () => {
  txtRecords = []
  cloudflareSaas.setCloudflareFetchForTests(null)
  delete process.env.CLOUDFLARE_ZONE_ID
  delete process.env.CLOUDFLARE_API_TOKEN
  delete process.env.CLOUDFLARE_CUSTOM_CERT_ENABLED
  delete process.env.CERTS_DIR
  delete process.env.CADDY_ADMIN_URL
  delete process.env.CADDYFILE_PATH
  await db.delete(domainCertificates)
  await db.delete(shopDomains)
  await db.delete(platformDomains)
  await db.delete(adminAuditLogs)
})

after(() => {
  mock.restoreAll()
})

describe('X.509 certificate validation', () => {
  test('accepts matching PEM certificate chain and private key, and enforces RFC 6125 wildcard boundaries', () => {
    const ca = generateTestCert({ dnsNames: ['ca.example.test'], org: 'Global Root CA' })
    const leaf = generateTestCert({
      dnsNames: ['brand.test', '*.brand.test'],
      issuerKey: ca.privateKey,
      issuerName: { cn: 'ca.example.test', org: 'Global Root CA' },
    })

    const parsed = certificateService.validateAndParseCertificate({
      certificatePem: leaf.certificatePem + ca.certificatePem,
      privateKeyPem: leaf.privateKeyPem,
      requiredHosts: ['brand.test', '*.brand.test', 'shop.brand.test'],
    })

    assert.equal(parsed.issuer, 'Global Root CA')
    assert.equal(parsed.status, 'valid')
    assert.deepEqual(parsed.subjectAltNames, ['brand.test', '*.brand.test'])

    // Reversed chain order (CA before leaf) is rejected
    assert.throws(
      () =>
        certificateService.validateAndParseCertificate({
          certificatePem: ca.certificatePem + leaf.certificatePem,
          privateKeyPem: leaf.privateKeyPem,
          requiredHosts: ['brand.test'],
        }),
      (err) => err instanceof DomainError && err.code === 'INVALID_CERTIFICATE',
    )

    // Wildcard *.brand.test alone does NOT cover bare root brand.test or multi-level a.b.brand.test
    const wildcardOnly = generateTestCert({ dnsNames: ['*.brand.test'] })
    assert.throws(
      () =>
        certificateService.validateAndParseCertificate({
          certificatePem: wildcardOnly.certificatePem,
          privateKeyPem: wildcardOnly.privateKeyPem,
          requiredHosts: ['brand.test'],
        }),
      (err) => err instanceof DomainError && err.code === 'INVALID_CERTIFICATE',
    )
    assert.throws(
      () =>
        certificateService.validateAndParseCertificate({
          certificatePem: wildcardOnly.certificatePem,
          privateKeyPem: wildcardOnly.privateKeyPem,
          requiredHosts: ['a.b.brand.test'],
        }),
      (err) => err instanceof DomainError && err.code === 'INVALID_CERTIFICATE',
    )
  })

  test('rejects mismatched private keys, expired certificates, and flags <30 day certs as expiring', () => {
    const certA = generateTestCert({ dnsNames: ['shop.brand.test'] })
    const certB = generateTestCert({ dnsNames: ['shop.brand.test'] })

    assert.throws(
      () =>
        certificateService.validateAndParseCertificate({
          certificatePem: certA.certificatePem,
          privateKeyPem: certB.privateKeyPem,
          requiredHosts: ['shop.brand.test'],
        }),
      (err) => err instanceof DomainError && err.code === 'INVALID_CERTIFICATE',
    )

    const expired = generateTestCert({
      dnsNames: ['shop.brand.test'],
      notBefore: new Date(Date.now() - 10 * 86_400_000),
      notAfter: new Date(Date.now() - 60_000),
    })
    assert.throws(
      () =>
        certificateService.validateAndParseCertificate({
          certificatePem: expired.certificatePem,
          privateKeyPem: expired.privateKeyPem,
          requiredHosts: ['shop.brand.test'],
        }),
      (err) => err instanceof DomainError && err.code === 'INVALID_CERTIFICATE',
    )

    const soon = generateTestCert({
      dnsNames: ['shop.brand.test'],
      notAfter: new Date(Date.now() + 12 * 86_400_000),
    })
    const parsedSoon = certificateService.validateAndParseCertificate({
      certificatePem: soon.certificatePem,
      privateKeyPem: soon.privateKeyPem,
      requiredHosts: ['shop.brand.test'],
    })
    assert.equal(parsedSoon.status, 'expiring')
  })
})

describe('Cloudflare for SaaS & dual-path domain lifecycle', () => {
  test('pairs root domain with www, registers with Cloudflare for SaaS, and activates SSL via background worker', async () => {
    process.env.CLOUDFLARE_ZONE_ID = 'zone-123'
    process.env.CLOUDFLARE_API_TOKEN = 'cf-token-secret'

    const registered: string[] = []
    let activeNow = false
    const futureExpiry = new Date(Date.now() + 89 * 86_400_000).toISOString()

    cloudflareSaas.setCloudflareFetchForTests((async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'POST' && url.endsWith('/custom_hostnames')) {
        const payload = JSON.parse(String(init?.body)) as { hostname: string }
        registered.push(payload.hostname)
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: `cf-${payload.hostname}`,
              hostname: payload.hostname,
              status: 'pending',
              ownership_verification: {
                type: 'txt',
                name: `_cf-custom-hostname.${payload.hostname}`,
                value: `preverify-${payload.hostname}`,
              },
              ssl: { status: 'pending_validation' },
            },
          }),
          { status: 200 },
        )
      }
      if (method === 'GET' && url.includes('/custom_hostnames/cf-')) {
        const id = decodeURIComponent(url.split('/custom_hostnames/')[1]!)
        const host = id.replace(/^cf-/, '')
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id,
              hostname: host,
              status: activeNow ? 'active' : 'pending',
              ssl: {
                status: activeNow ? 'active' : 'pending_validation',
                certificates: activeNow ? [{ issuer: 'Google Trust Services', expires_on: futureExpiry }] : [],
              },
            },
          }),
          { status: 200 },
        )
      }
      if (method === 'DELETE') {
        return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 })
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 })
    }) as typeof fetch)

    const root = await domainService.addDomain(shopId, 'brand.test', { includeWww: true })
    const all = await domainService.listDomains(shopId)
    assert.deepEqual(
      all.map((d) => d.domain),
      ['brand.test', 'www.brand.test'],
    )
    assert.deepEqual(registered, ['brand.test', 'www.brand.test'])
    assert.equal(root.cfHostnameId, 'cf-brand.test')
    assert.equal(root.sslStatus, 'pending')
    assert.equal(root.sslValidationRecords[0]?.value, 'preverify-brand.test')

    // Once merchant points CNAME/ALIAS, background worker syncs active status & SSL expiry automatically
    activeNow = true
    const synced = await syncPendingCloudflareDomains()
    assert.equal(synced, 2)

    const afterSync = await domainService.listDomains(shopId)
    for (const row of afterSync) {
      assert.ok(row.verifiedAt !== null)
      assert.equal(row.sslStatus, 'valid')
      assert.equal(row.sslIssuer, 'Google Trust Services')
      assert.ok(row.sslExpiresAt !== null)
    }
  })
})

describe('custom certificate security, Caddy hot-reload & platform wildcard SSL', () => {
  test('blocks unverified custom cert import, encrypts private key at rest, writes Caddy files and hot-reloads', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'shopnex-certs-test-'))
    const caddyfilePath = join(tempDir, 'Caddyfile')
    await import('node:fs/promises').then((fs) => fs.writeFile(caddyfilePath, '# mock caddyfile\n'))

    let reloadPayloads: string[] = []
    const mockCaddy = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/load') {
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          reloadPayloads.push(Buffer.concat(chunks).toString('utf8'))
          res.writeHead(200)
          res.end()
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => mockCaddy.listen(0, '127.0.0.1', resolve))
    const addr = mockCaddy.address() as { port: number }

    process.env.CERTS_DIR = join(tempDir, 'certs')
    process.env.CADDYFILE_PATH = caddyfilePath
    process.env.CADDY_ADMIN_URL = `http://127.0.0.1:${addr.port}`

    try {
      const added = await domainService.addDomain(shopId, 'vip.brand.test')
      const cert = generateTestCert({ dnsNames: ['vip.brand.test'], org: 'DigiCert Inc' })

      // Must refuse custom certificate before TXT ownership is proven (anti-hijacking check)
      await assert.rejects(
        domainService.configureDomainSsl(shopId, added.id, {
          mode: 'custom',
          certificatePem: cert.certificatePem,
          privateKeyPem: cert.privateKeyPem,
        }),
        (err) => err instanceof DomainError && err.code === 'DOMAIN_NOT_VERIFIED',
      )

      // Prove ownership via DNS TXT record
      txtRecords = [[added.verificationToken]]
      const configured = await domainService.configureDomainSsl(shopId, added.id, {
        mode: 'custom',
        certificatePem: cert.certificatePem,
        privateKeyPem: cert.privateKeyPem,
      })

      assert.equal(configured.sslMode, 'custom')
      assert.equal(configured.sslStatus, 'valid')
      assert.equal(configured.sslIssuer, 'DigiCert Inc')
      assert.ok(configured.verifiedAt !== null)

      // Private key in PostgreSQL is AES-256-GCM encrypted, never plaintext
      const [stored] = await db.select().from(domainCertificates).where(eq(domainCertificates.shopDomainId, added.id))
      assert.ok(stored)
      assert.ok(stored.privateKeyEncrypted.startsWith('v1.'))
      assert.ok(!stored.privateKeyEncrypted.includes('BEGIN PRIVATE KEY'))

      // On-demand ACME issuance is disabled while custom certificate is active
      assert.equal(await domainService.canIssueCertificate('vip.brand.test'), false)

      // Caddy fragment & PEM files written, and local Caddy admin /load triggered
      const files = await readdir(process.env.CERTS_DIR)
      assert.ok(files.includes('shop-custom-tls-active.caddy'))
      const snippet = await readFile(join(process.env.CERTS_DIR, 'shop-custom-tls-active.caddy'), 'utf8')
      assert.ok(snippet.includes('https://vip.brand.test'))
      assert.ok(reloadPayloads.length >= 1)

      // Expiry sweep transitions status to expiring -> failed as time advances
      const almostExpiryMs = stored.expiresAt.getTime() - 10 * 86_400_000
      await sweepCertificateExpirations(almostExpiryMs)
      const [expiringRow] = await db.select().from(shopDomains).where(eq(shopDomains.id, added.id))
      assert.equal(expiringRow?.sslStatus, 'expiring')

      const pastExpiryMs = stored.expiresAt.getTime() + 60_000
      await sweepCertificateExpirations(pastExpiryMs)
      const [failedRow] = await db.select().from(shopDomains).where(eq(shopDomains.id, added.id))
      assert.equal(failedRow?.sslStatus, 'failed')

      // Switching back to auto mode removes custom cert files and re-enables origin ACME fallback
      await domainService.configureDomainSsl(shopId, added.id, { mode: 'auto', autoRenew: true })
      assert.equal(await domainService.canIssueCertificate('vip.brand.test'), true)
      const filesAfterAuto = await readdir(process.env.CERTS_DIR)
      assert.ok(!filesAfterAuto.includes('shop-custom-tls-active.caddy'))

      // Platform root domain wildcard custom SSL validation & audit logging
      const platform = await platformDomainService.configureDomain(superAdminId, {
        rootDomain: 'platform.example.com',
        makePrimary: false,
        confirmed: false,
        expectedPrimaryId: null,
      })
      txtRecords = [[platform.verificationToken]]
      await platformDomainService.verifyDomain(superAdminId, platform.id)

      // Single-host cert without *.platform.example.com is rejected for platform root
      const singleOnly = generateTestCert({ dnsNames: ['platform.example.com'] })
      await assert.rejects(
        platformDomainService.configureSsl(superAdminId, {
          id: platform.id,
          mode: 'custom',
          certificatePem: singleOnly.certificatePem,
          privateKeyPem: singleOnly.privateKeyPem,
        }),
        (err) => err instanceof TenantError && err.code === 'INVALID_INPUT',
      )

      // Valid wildcard covering both root and *.root succeeds
      const wildcardCert = generateTestCert({
        dnsNames: ['platform.example.com', '*.platform.example.com'],
        org: 'Sectigo Limited',
      })
      const updatedPlatform = await platformDomainService.configureSsl(superAdminId, {
        id: platform.id,
        mode: 'custom',
        certificatePem: wildcardCert.certificatePem,
        privateKeyPem: wildcardCert.privateKeyPem,
      })
      assert.equal(updatedPlatform.sslMode, 'custom')
      assert.equal(updatedPlatform.sslStatus, 'valid')
      assert.equal(updatedPlatform.sslIssuer, 'Sectigo Limited')

      const platformFiles = await readdir(process.env.CERTS_DIR)
      assert.ok(platformFiles.includes('platform-custom-tls-active.caddy'))
      const audits = await db.select().from(adminAuditLogs)
      assert.ok(audits.some((a) => a.action === 'domain.configureSsl'))
    } finally {
      await new Promise<void>((resolve) => mockCaddy.close(() => resolve()))
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
