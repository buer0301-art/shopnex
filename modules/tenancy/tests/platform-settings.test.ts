import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'platform-settings-test-secret-0123456789'
process.env.APP_URL = 'https://admin.platform.test'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()

const { user } = await import('@shopnex/core/schema')
const { adminAuditLogs, platformSettings } = await import('../src/tenancy.schema')
const {
  cloudflareCache,
  cloudflareSaas,
  domainService,
  invalidateEdgeSettingsCache,
  platformDomainsOutput,
  platformDomainService,
  platformSettingsService,
  TenantError,
} = await import('../src').then(async (m) => ({
  ...m,
  platformDomainsOutput: (await import('../src/platform.contract')).platformDomainsOutput,
}))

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

const derTag = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
const derSeq = (...items: Buffer[]) => derTag(0x30, Buffer.concat(items))
const derSet = (...items: Buffer[]) => derTag(0x31, Buffer.concat(items))
const derOid = (bytes: number[]) => derTag(0x06, Buffer.from(bytes))
const derUtf8 = (text: string) => derTag(0x0c, Buffer.from(text, 'utf8'))
const derOctet = (buf: Buffer) => derTag(0x04, buf)

function derGeneralizedTime(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  return derTag(0x18, Buffer.from(iso, 'ascii'))
}

function derName(cn: string, org: string): Buffer {
  return derSeq(
    derSet(derSeq(derOid([0x55, 0x04, 0x0a]), derUtf8(org))),
    derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8(cn))),
  )
}

function generateOriginCert(dnsNames: string[]) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const notBefore = new Date(Date.now() - 60_000)
  const notAfter = new Date(Date.now() + 15 * 365 * 86_400_000)
  const sigAlg = derSeq(derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]))
  const serialBytes = randomBytes(8)
  serialBytes[0]! &= 0x7f
  if (serialBytes[0] === 0) serialBytes[0] = 1
  const serial = derTag(0x02, serialBytes)
  const version = derTag(0xa0, derTag(0x02, Buffer.from([0x02])))
  const validity = derSeq(derGeneralizedTime(notBefore), derGeneralizedTime(notAfter))
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const generalNames = derSeq(...dnsNames.map((name) => derTag(0x82, Buffer.from(name, 'ascii'))))
  const sanExt = derSeq(derOid([0x55, 0x1d, 0x11]), derOctet(generalNames))
  const extensions = derTag(0xa3, derSeq(sanExt))
  const tbs = derSeq(
    version,
    serial,
    sigAlg,
    derName('Cloudflare Origin SSL Certificate Authority', 'CloudFlare, Inc.'),
    validity,
    derName(dnsNames[0] ?? 'origin.test', 'ShopNex'),
    spki,
    extensions,
  )
  const signature = sign('sha256', tbs, privateKey)
  const sigBitString = derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]))
  const certDer = derSeq(tbs, sigAlg, sigBitString)
  const lines = certDer.toString('base64').match(/.{1,64}/g) ?? []
  return {
    certificatePem: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}

const superAdminId = 'super-admin-settings'
const regularUserId = 'regular-user-settings'

before(async () => {
  await prepareDatabase()
  await db.insert(user).values([
    {
      id: superAdminId,
      name: 'Platform Admin',
      email: 'super-settings@example.test',
      emailVerified: true,
      role: 'superadmin',
    },
    {
      id: regularUserId,
      name: 'Merchant User',
      email: 'merchant-settings@example.test',
      emailVerified: true,
      role: 'user',
    },
  ])
})

beforeEach(async () => {
  await db.delete(platformSettings)
  await db.delete(adminAuditLogs)
  invalidateEdgeSettingsCache()
  cloudflareSaas.setCloudflareFetchForTests(null)
  delete process.env.PLATFORM_PUBLIC_INGRESS
  delete process.env.DIRECT_PUBLIC_INGRESS
  delete process.env.CLOUDFLARE_ZONE_ID
  delete process.env.CLOUDFLARE_API_TOKEN
  delete process.env.CLOUDFLARE_CUSTOM_CERT_ENABLED
  delete process.env.CERTS_DIR
  delete process.env.CADDY_ADMIN_URL
  delete process.env.CADDYFILE_PATH
})

after(() => {
  cloudflareSaas.setCloudflareFetchForTests(null)
})

describe('platform edge & Cloudflare database configuration', () => {
  test('overrides .env values immediately, encrypts API token at rest, falls back when cleared, and blocks non-superadmins', async () => {
    process.env.PLATFORM_PUBLIC_INGRESS = 'env-edge.shopnex.test'
    process.env.DIRECT_PUBLIC_INGRESS = '198.51.100.10'
    process.env.CLOUDFLARE_ZONE_ID = 'env_zone_111111'
    process.env.CLOUDFLARE_API_TOKEN = 'env_secret_token'

    const initial = await platformSettingsService.getEffectiveEdgeSettings()
    assert.equal(initial.publicIngress, 'env-edge.shopnex.test')
    assert.equal(initial.publicIngressSource, 'env')
    assert.equal(initial.cloudflareZoneId, 'env_zone_111111')
    assert.equal(initial.cloudflareApiToken, 'env_secret_token')
    assert.equal(initial.cloudflareApiTokenSource, 'env')

    // Non-superadmin cannot modify platform settings
    await assert.rejects(
      () =>
        platformSettingsService.updateEdgeSettings(regularUserId, {
          publicIngress: 'evil.example.com',
        }),
      (err: unknown) => err instanceof TenantError && err.code === 'FORBIDDEN',
    )

    // Superadmin saves DB settings (normalizing pasted https:// URLs)
    const updated = await platformSettingsService.updateEdgeSettings(superAdminId, {
      publicIngress: 'https://Shops.GlobalEdge.com/',
      directIngress: '203.0.113.88',
      cloudflareZoneId: 'db_zone_999999',
      cloudflareApiToken: 'db_top_secret_cf_token',
      cloudflareCustomCertEnabled: true,
    })

    assert.equal(updated.publicIngress, 'shops.globaledge.com')
    assert.equal(updated.publicIngressSource, 'database')
    assert.equal(updated.envPublicIngress, 'env-edge.shopnex.test')
    assert.equal(updated.directIngress, '203.0.113.88')
    assert.equal(updated.cloudflareZoneId, 'db_zone_999999')
    assert.equal(updated.cloudflareApiToken, 'db_top_secret_cf_token')
    assert.equal(updated.cloudflareApiTokenSource, 'database')
    assert.equal(updated.hasDatabaseCloudflareApiToken, true)
    assert.equal(updated.cloudflareCustomCertEnabled, true)

    // Stored token in PostgreSQL must be encrypted ciphertext, never raw plaintext
    const [rawRow] = await db.select().from(platformSettings).where(eq(platformSettings.id, 'default'))
    assert.ok(rawRow?.cloudflareApiTokenEncrypted)
    assert.ok(!rawRow.cloudflareApiTokenEncrypted.includes('db_top_secret_cf_token'))

    // Audit log written without plaintext secret
    const audits = await db.select().from(adminAuditLogs)
    assert.equal(audits.length, 1)
    assert.equal(audits[0]?.action, 'settings.edge.update')
    assert.ok(!JSON.stringify(audits[0]?.metadataJson).includes('db_top_secret_cf_token'))

    // Downstream consumers (merchant ingressTargets, platform getDomains, edge cache purge) immediately use DB values
    const targets = await domainService.ingressTargets()
    assert.equal(targets.edgeIngress, 'shops.globaledge.com')
    assert.equal(targets.directIngress, '203.0.113.88')
    assert.equal(targets.cloudflareEnabled, true)
    assert.equal(targets.cloudflareCustomCertEnabled, true)

    const domainsView = platformDomainsOutput.parse(await platformDomainService.getDomains())
    assert.equal(domainsView.publicIngress, 'shops.globaledge.com')
    assert.equal(domainsView.cloudflareEnabled, true)

    const purgedUrls: Array<{ url: string; auth: string }> = []
    cloudflareSaas.setCloudflareFetchForTests((async (input, init) => {
      purgedUrls.push({
        url: String(input),
        auth: String((init?.headers as Record<string, string>)?.authorization ?? ''),
      })
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }) as typeof fetch)

    cloudflareCache.purgeEdgeCacheTags(['catalog-shop-1'])
    await cloudflareCache.flushEdgeCachePurges()
    assert.equal(purgedUrls.length, 1)
    assert.equal(purgedUrls[0]?.url, 'https://api.cloudflare.com/client/v4/zones/db_zone_999999/purge_cache')
    assert.equal(purgedUrls[0]?.auth, 'Bearer db_top_secret_cf_token')

    // Clearing DB fields falls back cleanly to .env
    const reverted = await platformSettingsService.updateEdgeSettings(superAdminId, {
      publicIngress: '',
      cloudflareZoneId: null,
      clearCloudflareApiToken: true,
    })
    assert.equal(reverted.publicIngress, 'env-edge.shopnex.test')
    assert.equal(reverted.publicIngressSource, 'env')
    assert.equal(reverted.cloudflareZoneId, 'env_zone_111111')
    assert.equal(reverted.cloudflareApiToken, 'env_secret_token')
    assert.equal(reverted.hasDatabaseCloudflareApiToken, false)
  })

  test('verifies Cloudflare API connection for both full Zone read and least-privilege Custom Hostnames tokens', async () => {
    let zoneReadForbidden = false
    cloudflareSaas.setCloudflareFetchForTests((async (input, init) => {
      const url = String(input)
      const auth = String((init?.headers as Record<string, string>)?.authorization ?? '')
      if (auth !== 'Bearer valid_cf_token') {
        return new Response(
          JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }),
          { status: 401 },
        )
      }
      if (url.endsWith('/zones/zone_abc123')) {
        if (zoneReadForbidden) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ code: 9109, message: 'Unauthorized to access zone metadata' }] }),
            { status: 403 },
          )
        }
        return new Response(
          JSON.stringify({ success: true, result: { id: 'zone_abc123', name: 'shopnex.app', status: 'active' } }),
          { status: 200 },
        )
      }
      if (url.includes('/custom_hostnames')) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 })
    }) as typeof fetch)

    const fullOk = await cloudflareSaas.testCloudflareConnection(superAdminId, {
      zoneId: 'zone_abc123',
      apiToken: 'valid_cf_token',
    })
    assert.equal(fullOk.ok, true)
    assert.equal(fullOk.zoneName, 'shopnex.app')
    assert.equal(fullOk.customHostnamesAccess, true)

    // Least-privilege token without Zone:Read still passes when Custom Hostnames API succeeds
    zoneReadForbidden = true
    const leastPrivOk = await cloudflareSaas.testCloudflareConnection(superAdminId, {
      zoneId: 'zone_abc123',
      apiToken: 'valid_cf_token',
    })
    assert.equal(leastPrivOk.ok, true)
    assert.equal(leastPrivOk.zoneName, null)
    assert.equal(leastPrivOk.customHostnamesAccess, true)

    const badToken = await cloudflareSaas.testCloudflareConnection(superAdminId, {
      zoneId: 'zone_abc123',
      apiToken: 'wrong_token',
    })
    assert.equal(badToken.ok, false)
    assert.match(badToken.error ?? '', /Authentication error/)
  })

  test('stores encrypted 15-year Origin TLS certificate, materializes PEM to disk, hot-reloads Caddy, and cleans up on clear', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'shopnex-origin-tls-'))
    const caddyfilePath = join(tempDir, 'Caddyfile')
    await writeFile(caddyfilePath, ':3000 {\n\trespond "ok"\n}\n', 'utf8')

    let reloadLoads = 0
    const caddyAdmin = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/load') {
        reloadLoads++
        res.writeHead(200)
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => caddyAdmin.listen(0, '127.0.0.1', resolve))
    const adminPort = (caddyAdmin.address() as { port: number }).port

    process.env.CERTS_DIR = join(tempDir, 'certs')
    process.env.CADDYFILE_PATH = caddyfilePath
    process.env.CADDY_ADMIN_URL = `http://127.0.0.1:${adminPort}`

    try {
      const certPair = generateOriginCert(['*.shopnex.app', 'shopnex.app'])
      const saved = await platformSettingsService.updateOriginTlsCertificate(superAdminId, {
        action: 'set',
        certificatePem: certPair.certificatePem,
        privateKeyPem: certPair.privateKeyPem,
      })

      assert.equal(saved.originTls.configured, true)
      assert.equal(saved.originTls.issuer, 'CloudFlare, Inc.')
      assert.deepEqual(saved.originTls.subjectAltNames, ['*.shopnex.app', 'shopnex.app'])
      assert.equal(saved.originTls.status, 'valid')
      assert.equal(reloadLoads, 1)

      const [dbRow] = await db.select().from(platformSettings).where(eq(platformSettings.id, 'default'))
      assert.ok(dbRow?.originKeyEncrypted)
      assert.ok(!dbRow.originKeyEncrypted.includes('BEGIN PRIVATE KEY'))

      const filesOnDisk = (await readdir(process.env.CERTS_DIR)).sort()
      assert.deepEqual(filesOnDisk, ['cert-origin-tls.key', 'cert-origin-tls.pem', 'platform-custom-tls-active.caddy'])

      const snippet = await readFile(join(process.env.CERTS_DIR, 'platform-custom-tls-active.caddy'), 'utf8')
      assert.match(snippet, /tls ".*cert-origin-tls\.pem" ".*cert-origin-tls\.key"/)

      // Clearing removes the database key and unmounts the disk PEM & Caddy fragment
      const cleared = await platformSettingsService.updateOriginTlsCertificate(superAdminId, { action: 'clear' })
      assert.equal(cleared.originTls.configured, false)
      assert.equal(reloadLoads, 2)

      const afterClearFiles = await readdir(process.env.CERTS_DIR)
      assert.deepEqual(afterClearFiles, [])
    } finally {
      await new Promise<void>((resolve) => caddyAdmin.close(() => resolve()))
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
