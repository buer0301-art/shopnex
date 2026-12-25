// Storefront domains (multi mode): a shop claims a host, proves control via DNS TXT or Cloudflare for SaaS CNAME/ALIAS,
// and gets automatic edge/origin SSL renewal or imports its own custom PEM certificate.
import { randomUUID } from 'node:crypto'
import { Resolver, resolveTxt } from 'node:dns/promises'
import { shops, tenants } from '@shopnex/core/schema'
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '@shopnex/db'
import {
  removeCustomCertificateByShopDomain,
  sslValidityStatus,
  syncCertificatesToGateway,
  upsertCustomCertificate,
  validateAndParseCertificate,
} from './certificates'
import {
  deleteCustomHostname,
  getCustomHostname,
  isCloudflareCustomCertEnabled,
  isCloudflareSaasConfigured,
  registerCustomHostname,
  updateCustomHostnameSsl,
  type CloudflareHostnameState,
} from './cloudflare-saas'
import { probeHostSsl } from './domain-checks'
import { isPlatformHost, primaryPlatformDomainRecord, primaryRootDomain } from './platform-domains'
import { getEffectiveEdgeSettings } from './platform-settings'
import { invalidateStorefrontResolutionCache } from './resolution-cache'
import { subdomainSlug } from './subdomains'
import { DomainError } from './tenancy.errors'
import { domainCertificates, shopDomains, type ShopDomain } from './tenancy.schema'

export { DomainError, type DomainErrorCode } from './tenancy.errors'

export const MAX_DOMAINS_PER_SHOP = 20

// The record the shop adds at its DNS provider: _shopnex-challenge.<domain> TXT <token>
export const challengeHost = (domain: string) => `_shopnex-challenge.${domain}`

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

export async function ingressTargets() {
  const settings = await getEffectiveEdgeSettings()
  return {
    edgeIngress: settings.publicIngress,
    directIngress: settings.directIngress,
    cloudflareEnabled: Boolean(settings.cloudflareZoneId && settings.cloudflareApiToken),
    cloudflareCustomCertEnabled: settings.cloudflareCustomCertEnabled,
  }
}

// Accepts what people paste ("https://Shop.Acme.com/"), returns the bare lowercase host. Throws on anything that
// isn't a public-looking hostname: IPs, single labels, ports and paths are rejected.
export function normalizeDomain(input: string) {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '')
  const labels = host.split('.')
  const valid =
    host.length <= 253 &&
    labels.length >= 2 &&
    labels.every((l) => LABEL.test(l)) &&
    !/^\d+$/.test(labels[labels.length - 1]!) // all-numeric TLD: an IP address
  if (!valid) throw new DomainError('INVALID_DOMAIN', 'Enter a domain like shop.example.com')
  return host
}

// The admin's own host serves the dashboard and hosted checkout: no shop may claim it
function appHost() {
  try {
    return new URL(process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').hostname
  } catch {
    return null
  }
}

export async function listDomains(shopId: string) {
  return db.select().from(shopDomains).where(eq(shopDomains.shopId, shopId)).orderBy(asc(shopDomains.createdAt))
}

async function applyCloudflareState(rowId: string, state: CloudflareHostnameState, markVerified = false): Promise<ShopDomain> {
  const now = new Date()
  const [updated] = await db
    .update(shopDomains)
    .set({
      cfHostnameId: state.cfHostnameId,
      sslStatus: state.sslStatus,
      sslIssuer: state.sslIssuer,
      sslExpiresAt: state.sslExpiresAt,
      sslError: state.sslError,
      sslValidationRecords: state.validationRecords,
      sslCheckedAt: now,
      updatedAt: now,
      ...(markVerified || state.hostnameActive ? { verifiedAt: now } : {}),
    })
    .where(eq(shopDomains.id, rowId))
    .returning()
  return updated!
}

async function insertSingleDomain(shopId: string, domain: string): Promise<ShopDomain> {
  if (await isPlatformHost(domain)) {
    throw new DomainError('INVALID_DOMAIN', 'Addresses under a platform domain are assigned to shops automatically')
  }
  if (domain === appHost()) throw new DomainError('DOMAIN_TAKEN', 'This is the address of the admin itself')

  let staleCfHostnameId: string | null = null
  const created = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(shopDomains).where(eq(shopDomains.domain, domain))
    if (existing) {
      if (existing.shopId === shopId) throw new DomainError('DOMAIN_TAKEN', 'You already added this domain')
      // Another shop's claim that was never verified carries no rights; only a verified one blocks
      if (existing.verifiedAt) throw new DomainError('DOMAIN_TAKEN', 'This domain is used by another shop')
      staleCfHostnameId = existing.cfHostnameId ?? null
      await tx.delete(shopDomains).where(eq(shopDomains.id, existing.id))
    }
    const count = await tx.$count(shopDomains, eq(shopDomains.shopId, shopId))
    if (count >= MAX_DOMAINS_PER_SHOP) {
      throw new DomainError('INVALID_DOMAIN', `A shop can have up to ${MAX_DOMAINS_PER_SHOP} domains`)
    }
    const [row] = await tx.insert(shopDomains).values({ id: randomUUID(), shopId, domain }).returning()
    return row!
  })

  if (staleCfHostnameId) {
    await deleteCustomHostname(staleCfHostnameId)
  }

  if (await isCloudflareSaasConfigured()) {
    try {
      const cfState = await registerCustomHostname(domain)
      if (cfState) return await applyCloudflareState(created.id, cfState)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Cloudflare registration pending'
      const [withErr] = await db
        .update(shopDomains)
        .set({ sslError: message, updatedAt: new Date() })
        .where(eq(shopDomains.id, created.id))
        .returning()
      if (withErr) return withErr
    }
  }

  return created
}

export async function addDomain(shopId: string, input: string, opts?: { includeWww?: boolean }) {
  const domain = normalizeDomain(input)
  const created = await insertSingleDomain(shopId, domain)

  if (opts?.includeWww && !domain.startsWith('www.')) {
    const companion = `www.${domain}`
    if (companion.length <= 253) {
      await insertSingleDomain(shopId, companion).catch(() => null)
    }
  }

  return created
}

export async function removeDomain(shopId: string, id: string) {
  const [row] = await db
    .select()
    .from(shopDomains)
    .where(and(eq(shopDomains.id, id), eq(shopDomains.shopId, shopId)))
  if (!row) throw new DomainError('DOMAIN_NOT_FOUND', 'Domain not found')

  await db.delete(shopDomains).where(and(eq(shopDomains.id, id), eq(shopDomains.shopId, shopId)))
  invalidateStorefrontResolutionCache()

  if (row.cfHostnameId) {
    await deleteCustomHostname(row.cfHostnameId)
  }
  if (row.sslMode === 'custom') {
    await syncCertificatesToGateway()
  }
}

// Public resolvers first: the answer should be what the internet sees, not a local resolver's cache
const PUBLIC_DNS = ['1.1.1.1', '8.8.8.8']

async function lookupTxt(name: string) {
  const attempts = [
    () => {
      const resolver = new Resolver({ timeout: 3000, tries: 1 })
      resolver.setServers(PUBLIC_DNS)
      return resolver.resolveTxt(name)
    },
    () => resolveTxt(name),
  ]
  for (const attempt of attempts) {
    const records = await attempt().catch(() => [] as string[][])
    if (records.length > 0) return records
  }
  return []
}

// Looks up the TXT record (or active Cloudflare Custom Hostname CNAME/ALIAS).
// A missing record comes back as `verified: false` rather than an error.
export async function verifyDomain(shopId: string, id: string) {
  const [row] = await db
    .select()
    .from(shopDomains)
    .where(and(eq(shopDomains.id, id), eq(shopDomains.shopId, shopId)))
  if (!row) throw new DomainError('DOMAIN_NOT_FOUND', 'Domain not found')
  if (row.verifiedAt) return { domain: row, verified: true }

  const records = await lookupTxt(challengeHost(row.domain))
  const txtFound = records.some((chunks) => chunks.join('').trim() === row.verificationToken)

  let cfState: CloudflareHostnameState | null = null
  if (!txtFound && (await isCloudflareSaasConfigured())) {
    try {
      cfState = row.cfHostnameId
        ? await getCustomHostname(row.cfHostnameId)
        : await registerCustomHostname(row.domain)
    } catch {
      cfState = null
    }
  }

  if (!txtFound && !cfState?.hostnameActive) {
    if (cfState) {
      const refreshed = await applyCloudflareState(row.id, cfState, false)
      return { domain: refreshed, verified: false }
    }
    return { domain: row, verified: false }
  }

  if (cfState) {
    const updated = await applyCloudflareState(row.id, cfState, true)
    invalidateStorefrontResolutionCache()
    return { domain: updated, verified: true }
  }

  const now = new Date()
  const [updated] = await db
    .update(shopDomains)
    .set({ verifiedAt: now, updatedAt: now })
    .where(and(eq(shopDomains.id, row.id), isNull(shopDomains.verifiedAt)))
    .returning()
  invalidateStorefrontResolutionCache()
  return { domain: updated ?? { ...row, verifiedAt: now }, verified: true }
}

export type ConfigureShopDomainSslInput =
  | { mode: 'auto'; autoRenew?: boolean }
  | { mode: 'custom'; certificatePem: string; privateKeyPem: string }

export async function configureDomainSsl(shopId: string, id: string, input: ConfigureShopDomainSslInput): Promise<ShopDomain> {
  const [row] = await db
    .select()
    .from(shopDomains)
    .where(and(eq(shopDomains.id, id), eq(shopDomains.shopId, shopId)))
  if (!row) throw new DomainError('DOMAIN_NOT_FOUND', 'Domain not found')

  if (input.mode === 'auto') {
    const autoRenew = input.autoRenew ?? true
    const wasCustom = row.sslMode === 'custom'
    await removeCustomCertificateByShopDomain(row.id)
    if (wasCustom) await syncCertificatesToGateway()

    const now = new Date()
    let cfState: CloudflareHostnameState | null = null
    if ((await isCloudflareSaasConfigured()) && autoRenew) {
      try {
        cfState = row.cfHostnameId
          ? await updateCustomHostnameSsl(row.cfHostnameId)
          : await registerCustomHostname(row.domain)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Cloudflare SSL update failed'
        const [failed] = await db
          .update(shopDomains)
          .set({
            sslMode: 'auto',
            sslAutoRenew: autoRenew,
            sslStatus: 'pending',
            sslError: message,
            updatedAt: now,
          })
          .where(eq(shopDomains.id, row.id))
          .returning()
        return failed!
      }
    }

    const [updated] = await db
      .update(shopDomains)
      .set({
        sslMode: 'auto',
        sslAutoRenew: autoRenew,
        cfHostnameId: cfState?.cfHostnameId ?? row.cfHostnameId,
        sslStatus: cfState?.sslStatus ?? 'pending',
        sslIssuer: cfState?.sslIssuer ?? null,
        sslExpiresAt: cfState?.sslExpiresAt ?? null,
        sslValidationRecords: cfState?.validationRecords ?? row.sslValidationRecords,
        sslError: cfState?.sslError ?? null,
        sslCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(shopDomains.id, row.id))
      .returning()
    return updated!
  }

  // Custom certificate import: require ownership verification first to prevent domain hijacking
  let verifiedAt = row.verifiedAt
  if (!verifiedAt) {
    const records = await lookupTxt(challengeHost(row.domain))
    const txtFound = records.some((chunks) => chunks.join('').trim() === row.verificationToken)
    if (!txtFound) {
      throw new DomainError(
        'DOMAIN_NOT_VERIFIED',
        'Verify domain ownership with the DNS TXT record before importing a custom certificate',
      )
    }
    verifiedAt = new Date()
  }

  const parsed = validateAndParseCertificate({
    certificatePem: input.certificatePem,
    privateKeyPem: input.privateKeyPem,
    requiredHosts: [row.domain],
  })

  await upsertCustomCertificate({ kind: 'shop', shopDomainId: row.id, hostname: row.domain }, parsed)

  const cfCustomCertReady = (await isCloudflareSaasConfigured()) && (await isCloudflareCustomCertEnabled())
  let cfHostnameId = row.cfHostnameId
  let sslError: string | null = null
  if (cfCustomCertReady) {
    const cfState = cfHostnameId
      ? await updateCustomHostnameSsl(cfHostnameId, {
          certificatePem: parsed.normalizedCertPem,
          privateKeyPem: parsed.normalizedKeyPem,
        })
      : await registerCustomHostname(row.domain, {
          certificatePem: parsed.normalizedCertPem,
          privateKeyPem: parsed.normalizedKeyPem,
        })
    cfHostnameId = cfState?.cfHostnameId ?? cfHostnameId
    sslError = cfState?.sslError ?? null
  }

  const now = new Date()
  const [updated] = await db
    .update(shopDomains)
    .set({
      verifiedAt,
      sslMode: 'custom',
      sslAutoRenew: false,
      cfHostnameId,
      sslStatus: parsed.status,
      sslIssuer: parsed.issuer,
      sslExpiresAt: parsed.expiresAt,
      sslCheckedAt: now,
      sslError,
      updatedAt: now,
    })
    .where(eq(shopDomains.id, row.id))
    .returning()

  if (!cfCustomCertReady) {
    await syncCertificatesToGateway()
  }

  return updated!
}

export async function checkDomainSsl(shopId: string, id: string): Promise<ShopDomain> {
  const [row] = await db
    .select()
    .from(shopDomains)
    .where(and(eq(shopDomains.id, id), eq(shopDomains.shopId, shopId)))
  if (!row) throw new DomainError('DOMAIN_NOT_FOUND', 'Domain not found')

  const now = new Date()

  if (row.sslMode === 'custom') {
    const [cert] = await db.select().from(domainCertificates).where(eq(domainCertificates.shopDomainId, row.id))
    if (!cert) {
      const [missing] = await db
        .update(shopDomains)
        .set({ sslStatus: 'failed', sslError: 'Custom certificate not found', sslCheckedAt: now, updatedAt: now })
        .where(eq(shopDomains.id, row.id))
        .returning()
      return missing!
    }
    const status = sslValidityStatus(cert.expiresAt)
    const [updated] = await db
      .update(shopDomains)
      .set({
        sslStatus: status,
        sslIssuer: cert.issuer,
        sslExpiresAt: cert.expiresAt,
        sslError: status === 'failed' ? 'Custom certificate has expired' : null,
        sslCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(shopDomains.id, row.id))
      .returning()
    await syncCertificatesToGateway()
    return updated!
  }

  // Auto SSL mode: check Cloudflare Custom Hostnames first when configured
  if (await isCloudflareSaasConfigured()) {
    try {
      const cfState = row.cfHostnameId
        ? await getCustomHostname(row.cfHostnameId)
        : await registerCustomHostname(row.domain)
      if (cfState && (cfState.sslStatus === 'valid' || cfState.sslStatus === 'expiring' || cfState.hostnameActive)) {
        return await applyCloudflareState(row.id, cfState)
      }
      if (cfState && !row.verifiedAt) {
        return await applyCloudflareState(row.id, cfState, false)
      }
    } catch (error) {
      if (!row.verifiedAt) {
        const message = error instanceof Error ? error.message : 'Cloudflare SSL check failed'
        const [failed] = await db
          .update(shopDomains)
          .set({ sslError: message, sslCheckedAt: now, updatedAt: now })
          .where(eq(shopDomains.id, row.id))
          .returning()
        return failed!
      }
    }
  }

  // Fallback for verified apex A-record domains or non-Cloudflare installs (origin Caddy on_demand_tls)
  if (!row.verifiedAt) {
    const [unverified] = await db
      .update(shopDomains)
      .set({
        sslStatus: 'pending',
        sslError: 'Verify DNS records first so automatic SSL can be issued',
        sslCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(shopDomains.id, row.id))
      .returning()
    return unverified!
  }

  try {
    const probed = await probeHostSsl(row.domain)
    const status = sslValidityStatus(probed.expiresAt)
    const [updated] = await db
      .update(shopDomains)
      .set({
        sslStatus: status,
        sslIssuer: probed.issuer,
        sslExpiresAt: probed.expiresAt,
        sslError: status === 'failed' ? 'Certificate has expired' : null,
        sslCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(shopDomains.id, row.id))
      .returning()
    return updated!
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'SSL check failed'
    const [updated] = await db
      .update(shopDomains)
      .set({
        sslStatus: 'pending',
        sslError: message,
        sslCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(shopDomains.id, row.id))
      .returning()
    return updated!
  }
}

export async function makePrimary(shopId: string, id: string) {
  return db.transaction(async (tx) => {
    await tx.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId)).for('update')
    const match = and(eq(shopDomains.shopId, shopId), eq(shopDomains.id, id))
    const [domain] = await tx.select().from(shopDomains).where(match).for('update')
    if (!domain) throw new DomainError('DOMAIN_NOT_FOUND', 'Domain not found')
    if (!domain.verifiedAt || (await isPlatformHost(domain.domain, tx)))
      throw new DomainError('INVALID_DOMAIN', 'Select a verified custom domain')
    await tx
      .update(shopDomains)
      .set({ isPrimary: false })
      .where(and(eq(shopDomains.shopId, shopId), eq(shopDomains.isPrimary, true)))
    const [updated] = await tx.update(shopDomains).set({ isPrimary: true, updatedAt: new Date() }).where(match).returning()
    invalidateStorefrontResolutionCache()
    return updated!
  })
}

export async function canIssueCertificate(host: string) {
  const domain = host.toLowerCase()
  if (!domain || domain.length > 253 || !domain.split('.').every((label) => LABEL.test(label))) return false

  // 1. Verified custom shop domain in auto SSL mode (covers traditional apex A-record domains & non-CF installs)
  const [match] = await db
    .select({ id: shops.id, sslMode: shopDomains.sslMode, sslAutoRenew: shopDomains.sslAutoRenew })
    .from(shopDomains)
    .innerJoin(shops, eq(shops.id, shopDomains.shopId))
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(
      and(
        eq(shopDomains.domain, domain),
        isNotNull(shopDomains.verifiedAt),
        eq(shops.status, 'active'),
        eq(tenants.status, 'active'),
      ),
    )
  if (match) {
    return match.sslMode === 'auto' && match.sslAutoRenew && !(await isPlatformHost(domain))
  }

  // 2. Fallback for verified platform root & active shop subdomains (<slug>.<rootDomain>) in auto SSL mode
  const platformRecord = await primaryPlatformDomainRecord()
  if (!platformRecord || platformRecord.sslMode !== 'auto' || !platformRecord.sslAutoRenew) return false
  if (domain === platformRecord.rootDomain) return true

  const root = await primaryRootDomain()
  const slug = root ? subdomainSlug(domain, root) : null
  if (!slug) return false

  const [shopMatch] = await db
    .select({ id: shops.id })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(and(eq(shops.subdomain, slug), eq(shops.status, 'active'), eq(tenants.status, 'active')))
  return Boolean(shopMatch)
}

export async function primaryDomain(shopId: string) {
  const [row] = await db
    .select({ domain: shopDomains.domain })
    .from(shopDomains)
    .where(and(eq(shopDomains.shopId, shopId), eq(shopDomains.isPrimary, true), isNotNull(shopDomains.verifiedAt)))
  return row && !(await isPlatformHost(row.domain)) ? row.domain : null
}
