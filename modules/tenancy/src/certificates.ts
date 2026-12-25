import { X509Certificate, createPrivateKey, createPublicKey, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { log } from './log'
import { DomainError } from './tenancy.errors'
import { domainCertificates, platformDomains, platformSettings, shopDomains, type DomainCertificate } from './tenancy.schema'

export const EXPIRING_WINDOW_MS = 30 * 86_400_000

const PEM_CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

export interface ParsedCertificate {
  normalizedCertPem: string
  normalizedKeyPem: string
  issuer: string | null
  subjectAltNames: string[]
  validFrom: Date
  expiresAt: Date
  status: 'valid' | 'expiring'
}

export function sslValidityStatus(expiresAt: Date, now = Date.now()): 'valid' | 'expiring' | 'failed' {
  const remaining = expiresAt.getTime() - now
  if (remaining <= 0) return 'failed'
  return remaining < EXPIRING_WINDOW_MS ? 'expiring' : 'valid'
}

function parseDistinguishedField(dn: string, key: string): string | null {
  for (const line of dn.split(/(?<!\\)(?:\r?\n|,)/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith(`${key}=`)) {
      const value = trimmed
        .slice(key.length + 1)
        .replace(/\\([,=+<>#;\\"])/g, '$1')
        .trim()
      if (value) return value
    }
  }
  return null
}

function extractDnsNames(cert: X509Certificate): string[] {
  const names = new Set<string>()
  if (cert.subjectAltName) {
    for (const entry of cert.subjectAltName.split(',')) {
      const trimmed = entry.trim()
      if (trimmed.toUpperCase().startsWith('DNS:')) {
        const host = trimmed.slice(4).trim().toLowerCase().replace(/\.$/, '')
        if (host) names.add(host)
      }
    }
  }
  if (names.size === 0) {
    const cn = parseDistinguishedField(cert.subject, 'CN')?.toLowerCase().replace(/\.$/, '')
    if (cn) names.add(cn)
  }
  return [...names]
}

export function extractCertificateDnsNames(certificatePem: string): string[] {
  const firstBlock = certificatePem.trim().match(PEM_CERT_BLOCK)?.[0]
  if (!firstBlock) return []
  try {
    return extractDnsNames(new X509Certificate(firstBlock))
  } catch {
    return []
  }
}

/**
 * RFC 6125 hostname matching:
 * - exact match (`example.com` === `example.com`, `*.example.com` === `*.example.com`)
 * - single-label leftmost wildcard (`*.example.com` matches `shop.example.com`, never `example.com` or `a.b.example.com`)
 */
export function certificateCoversHost(patterns: readonly string[], requiredHost: string): boolean {
  const target = requiredHost.trim().toLowerCase().replace(/\.$/, '')
  if (!target) return false
  for (const raw of patterns) {
    const pattern = raw.trim().toLowerCase().replace(/\.$/, '')
    if (pattern === target) return true
    if (pattern.startsWith('*.') && !target.startsWith('*.')) {
      const suffix = pattern.slice(2)
      if (!suffix.includes('.')) continue
      const dot = target.indexOf('.')
      if (dot > 0 && target.slice(dot + 1) === suffix) return true
    }
  }
  return false
}

export function validateAndParseCertificate(input: {
  certificatePem: string
  privateKeyPem: string
  requiredHosts: readonly string[]
}): ParsedCertificate {
  const blocks = input.certificatePem.trim().match(PEM_CERT_BLOCK)
  if (!blocks || blocks.length === 0) {
    throw new DomainError('INVALID_CERTIFICATE', 'Provide a valid PEM certificate chain')
  }

  const certs: X509Certificate[] = []
  for (const block of blocks) {
    try {
      certs.push(new X509Certificate(block))
    } catch {
      throw new DomainError('INVALID_CERTIFICATE', 'Certificate contains an invalid X.509 PEM block')
    }
  }

  for (let i = 0; i < certs.length - 1; i++) {
    if (!certs[i]!.checkIssued(certs[i + 1]!)) {
      throw new DomainError('INVALID_CERTIFICATE', 'Certificate chain order is invalid (leaf must come first)')
    }
  }

  const leaf = certs[0]!
  let normalizedKeyPem: string
  try {
    const privateKey = createPrivateKey(input.privateKeyPem.trim())
    const certSpki = leaf.publicKey.export({ type: 'spki', format: 'der' })
    const keySpki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
    if (!certSpki.equals(keySpki)) {
      throw new DomainError('INVALID_CERTIFICATE', 'Certificate and private key do not match')
    }
    normalizedKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  } catch (error) {
    if (error instanceof DomainError) throw error
    throw new DomainError('INVALID_CERTIFICATE', 'Provide a valid PEM private key')
  }

  const validFrom = new Date(leaf.validFrom)
  const expiresAt = new Date(leaf.validTo)
  if (Number.isNaN(validFrom.getTime()) || Number.isNaN(expiresAt.getTime())) {
    throw new DomainError('INVALID_CERTIFICATE', 'Certificate validity dates could not be read')
  }
  if (expiresAt.getTime() <= Date.now()) {
    throw new DomainError('INVALID_CERTIFICATE', 'Certificate has already expired')
  }

  const subjectAltNames = extractDnsNames(leaf)
  for (const host of input.requiredHosts) {
    if (!certificateCoversHost(subjectAltNames, host)) {
      throw new DomainError('INVALID_CERTIFICATE', `Certificate does not cover ${host}`)
    }
  }

  const issuer = parseDistinguishedField(leaf.issuer, 'O') ?? parseDistinguishedField(leaf.issuer, 'CN')
  const normalizedCertPem = blocks.map((b) => b.trim()).join('\n') + '\n'
  const status = sslValidityStatus(expiresAt) === 'expiring' ? 'expiring' : 'valid'

  return {
    normalizedCertPem,
    normalizedKeyPem,
    issuer,
    subjectAltNames,
    validFrom,
    expiresAt,
    status,
  }
}

export async function upsertCustomCertificate(
  target:
    | { kind: 'shop'; shopDomainId: string; hostname: string }
    | { kind: 'platform'; platformDomainId: string; hostname: string },
  parsed: ParsedCertificate,
  conn: Conn = db,
): Promise<DomainCertificate> {
  const encryptedKey = encryptSecret(parsed.normalizedKeyPem)
  const now = new Date()
  const [existing] = await conn
    .select({ id: domainCertificates.id })
    .from(domainCertificates)
    .where(eq(domainCertificates.hostname, target.hostname))

  if (existing) {
    const [updated] = await conn
      .update(domainCertificates)
      .set({
        shopDomainId: target.kind === 'shop' ? target.shopDomainId : null,
        platformDomainId: target.kind === 'platform' ? target.platformDomainId : null,
        certificatePem: parsed.normalizedCertPem,
        privateKeyEncrypted: encryptedKey,
        issuer: parsed.issuer,
        subjectAltNames: parsed.subjectAltNames,
        validFrom: parsed.validFrom,
        expiresAt: parsed.expiresAt,
        updatedAt: now,
      })
      .where(eq(domainCertificates.id, existing.id))
      .returning()
    return updated!
  }

  const [inserted] = await conn
    .insert(domainCertificates)
    .values({
      id: randomUUID(),
      hostname: target.hostname,
      shopDomainId: target.kind === 'shop' ? target.shopDomainId : null,
      platformDomainId: target.kind === 'platform' ? target.platformDomainId : null,
      certificatePem: parsed.normalizedCertPem,
      privateKeyEncrypted: encryptedKey,
      issuer: parsed.issuer,
      subjectAltNames: parsed.subjectAltNames,
      validFrom: parsed.validFrom,
      expiresAt: parsed.expiresAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return inserted!
}

export async function removeCustomCertificateByShopDomain(shopDomainId: string, conn: Conn = db) {
  await conn.delete(domainCertificates).where(eq(domainCertificates.shopDomainId, shopDomainId))
}

export async function removeCustomCertificateByPlatformDomain(platformDomainId: string, conn: Conn = db) {
  await conn.delete(domainCertificates).where(eq(domainCertificates.platformDomainId, platformDomainId))
}

export function resolveCertsDir(): string | null {
  const configured = process.env.CERTS_DIR?.trim()
  if (configured) return resolve(configured)
  if (process.env.DATABASE_URL?.startsWith('pglite:')) return null
  return resolve('.data/certs')
}

async function atomicWrite(path: string, content: string, mode = 0o600) {
  const temp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  await writeFile(temp, content, { mode })
  await rename(temp, path)
}

function safeFileId(id: string) {
  return id.replace(/[^a-zA-Z0-9_-]/g, '')
}

function escapeCaddyString(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export async function reloadLocalCaddy(): Promise<boolean> {
  const adminUrl = process.env.CADDY_ADMIN_URL?.trim()
  const caddyfilePath = process.env.CADDYFILE_PATH?.trim()
  if (!adminUrl || !caddyfilePath) return false
  try {
    const config = await readFile(caddyfilePath, 'utf8')
    const res = await fetch(`${adminUrl.replace(/\/$/, '')}/load`, {
      method: 'POST',
      headers: { 'content-type': 'text/caddyfile' },
      body: config,
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      log.warn({ status: res.status, detail }, 'Caddy reload returned non-OK status')
      return false
    }
    return true
  } catch {
    // Local dev or external reverse proxy where internal Caddy admin is not running
    return false
  }
}

/**
 * Materializes all active custom certificates from PostgreSQL onto disk (`CERTS_DIR`)
 * and generates Caddy configuration fragments, then hot-reloads the local Caddy gateway if running.
 */
export async function syncCertificatesToGateway(conn: Conn = db): Promise<{ written: number; reloaded: boolean }> {
  const certsDir = resolveCertsDir()
  if (!certsDir) return { written: 0, reloaded: false }

  await mkdir(certsDir, { recursive: true, mode: 0o700 })
  const rows = await conn.select().from(domainCertificates)

  // Verify ownership/active state for shop & platform certificates before mounting
  const verifiedShopRows = await conn
    .select({ id: shopDomains.id, verifiedAt: shopDomains.verifiedAt, sslMode: shopDomains.sslMode })
    .from(shopDomains)
  const activeShopIds = new Set(
    verifiedShopRows.filter((r) => r.verifiedAt !== null && r.sslMode === 'custom').map((r) => r.id),
  )

  const verifiedPlatformRows = await conn
    .select({ id: platformDomains.id, status: platformDomains.status, sslMode: platformDomains.sslMode })
    .from(platformDomains)
  const activePlatformIds = new Set(
    verifiedPlatformRows.filter((r) => r.status === 'verified' && r.sslMode === 'custom').map((r) => r.id),
  )

  const keepFiles = new Set<string>()
  const shopBlocks: string[] = []
  const platformTlsLines: string[] = []
  let written = 0

  for (const row of rows) {
    const isShopActive = row.shopDomainId !== null && activeShopIds.has(row.shopDomainId)
    const isPlatformActive = row.platformDomainId !== null && activePlatformIds.has(row.platformDomainId)
    if (!isShopActive && !isPlatformActive) continue
    if (row.expiresAt.getTime() <= Date.now()) continue

    let plainKey: string
    try {
      plainKey = decryptSecret(row.privateKeyEncrypted)
    } catch (err) {
      log.error({ err, certId: row.id, hostname: row.hostname }, 'could not decrypt custom certificate private key')
      continue
    }

    const base = safeFileId(row.id)
    if (!base) continue
    const certName = `cert-${base}.pem`
    const keyName = `cert-${base}.key`
    const certPath = join(certsDir, certName)
    const keyPath = join(certsDir, keyName)

    await atomicWrite(certPath, row.certificatePem, 0o600)
    await atomicWrite(keyPath, plainKey, 0o600)
    keepFiles.add(certName)
    keepFiles.add(keyName)
    written++

    if (isShopActive && /^[a-z0-9.-]+$/.test(row.hostname)) {
      shopBlocks.push(
        `https://${row.hostname} {\n\ttls "${escapeCaddyString(certPath)}" "${escapeCaddyString(keyPath)}"\n\timport shop_origin\n}`,
      )
    } else if (isPlatformActive) {
      platformTlsLines.push(`tls "${escapeCaddyString(certPath)}" "${escapeCaddyString(keyPath)}"`)
    }
  }

  // Origin TLS certificate configured in Platform → Settings (e.g. Cloudflare 15-year Origin CA cert)
  if (platformTlsLines.length === 0) {
    const [settingsRow] = await conn.select().from(platformSettings).where(eq(platformSettings.id, 'default'))
    if (
      settingsRow?.originCertPem &&
      settingsRow.originKeyEncrypted &&
      (!settingsRow.originCertExpiresAt || settingsRow.originCertExpiresAt.getTime() > Date.now())
    ) {
      try {
        const plainOriginKey = decryptSecret(settingsRow.originKeyEncrypted)
        const certName = 'cert-origin-tls.pem'
        const keyName = 'cert-origin-tls.key'
        const certPath = join(certsDir, certName)
        const keyPath = join(certsDir, keyName)
        await atomicWrite(certPath, settingsRow.originCertPem, 0o600)
        await atomicWrite(keyPath, plainOriginKey, 0o600)
        keepFiles.add(certName)
        keepFiles.add(keyName)
        written++
        platformTlsLines.push(`tls "${escapeCaddyString(certPath)}" "${escapeCaddyString(keyPath)}"`)
      } catch (err) {
        log.error({ err }, 'could not decrypt origin TLS private key from platform_settings')
      }
    }
  }

  const shopSnippet = 'shop-custom-tls-active.caddy'
  const platformSnippet = 'platform-custom-tls-active.caddy'

  if (shopBlocks.length > 0) {
    await atomicWrite(join(certsDir, shopSnippet), shopBlocks.join('\n\n') + '\n', 0o600)
    keepFiles.add(shopSnippet)
  }
  if (platformTlsLines.length > 0) {
    await atomicWrite(join(certsDir, platformSnippet), platformTlsLines[0]! + '\n', 0o600)
    keepFiles.add(platformSnippet)
  }

  const existing = await readdir(certsDir).catch(() => [] as string[])
  for (const file of existing) {
    if (
      (file.startsWith('cert-') || file === shopSnippet || file === platformSnippet) &&
      !keepFiles.has(file)
    ) {
      await rm(join(certsDir, file), { force: true }).catch(() => undefined)
    }
  }

  const reloaded = await reloadLocalCaddy()
  return { written, reloaded }
}
