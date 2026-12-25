import { and, asc, eq, isNull, lt, or } from 'drizzle-orm'
import { db, withAdvisoryLock } from '@shopnex/db'
import { sslValidityStatus, syncCertificatesToGateway } from './certificates'
import { getCustomHostname, isCloudflareSaasConfigured, registerCustomHostname } from './cloudflare-saas'
import { log } from './log'
import { domainCertificates, platformDomains, shopDomains } from './tenancy.schema'

const SSL_WORKER_LOCK = 1937007986
const PENDING_SYNC_INTERVAL_MS = 2 * 60_000
const EXPIRY_SWEEP_INTERVAL_MS = 12 * 60 * 60_000
const BATCH_LIMIT = 25

/**
 * Polls pending Cloudflare Custom Hostnames so domains automatically flip to active/valid
 * shortly after merchants configure their DNS CNAME/ALIAS records.
 */
export async function syncPendingCloudflareDomains(): Promise<number> {
  if (!(await isCloudflareSaasConfigured())) return 0

  return withAdvisoryLock(SSL_WORKER_LOCK, async () => {
    const pendingRows = await db
      .select()
      .from(shopDomains)
      .where(
        and(
          eq(shopDomains.sslMode, 'auto'),
          eq(shopDomains.sslAutoRenew, true),
          or(eq(shopDomains.sslStatus, 'pending'), isNull(shopDomains.cfHostnameId)),
        ),
      )
      .orderBy(asc(shopDomains.updatedAt))
      .limit(BATCH_LIMIT)

    let processed = 0
    for (const row of pendingRows) {
      try {
        const state = row.cfHostnameId
          ? await getCustomHostname(row.cfHostnameId)
          : await registerCustomHostname(row.domain)
        if (!state) continue
        const now = new Date()
        await db
          .update(shopDomains)
          .set({
            cfHostnameId: state.cfHostnameId,
            sslStatus: state.sslStatus,
            sslIssuer: state.sslIssuer,
            sslExpiresAt: state.sslExpiresAt,
            sslValidationRecords: state.validationRecords,
            sslError: state.sslError,
            sslCheckedAt: now,
            updatedAt: now,
            ...(state.hostnameActive && !row.verifiedAt ? { verifiedAt: now } : {}),
          })
          .where(eq(shopDomains.id, row.id))
        processed++
      } catch (err) {
        log.warn({ err, domain: row.domain }, 'background Cloudflare SSL sync failed for domain')
      }
    }
    return processed
  })
}

/**
 * Marks custom certificates within 30 days of expiry as `expiring` (or `failed` once expired),
 * refreshes active Cloudflare auto-renewed certificate expiry dates, and keeps gateway PEM files in sync.
 */
export async function sweepCertificateExpirations(nowMs = Date.now()): Promise<{
  shopUpdated: number
  platformUpdated: number
}> {
  return withAdvisoryLock(SSL_WORKER_LOCK, async () => {
    const now = new Date(nowMs)
    let shopUpdated = 0
    let platformUpdated = 0

    // 1. Custom certificates on shop domains
    const customShops = await db.select().from(shopDomains).where(eq(shopDomains.sslMode, 'custom'))
    for (const row of customShops) {
      const [cert] = await db
        .select()
        .from(domainCertificates)
        .where(eq(domainCertificates.shopDomainId, row.id))
      const nextStatus = cert ? sslValidityStatus(cert.expiresAt, nowMs) : 'failed'
      const nextError = !cert
        ? 'Custom certificate not found'
        : nextStatus === 'failed'
          ? 'Custom certificate has expired'
          : null
      if (row.sslStatus !== nextStatus || row.sslError !== nextError) {
        await db
          .update(shopDomains)
          .set({
            sslStatus: nextStatus,
            sslExpiresAt: cert?.expiresAt ?? row.sslExpiresAt,
            sslIssuer: cert?.issuer ?? row.sslIssuer,
            sslError: nextError,
            sslCheckedAt: now,
            updatedAt: now,
          })
          .where(eq(shopDomains.id, row.id))
        shopUpdated++
      }
    }

    // 2. Custom certificates on platform root domains
    const customPlatforms = await db.select().from(platformDomains).where(eq(platformDomains.sslMode, 'custom'))
    for (const row of customPlatforms) {
      const [cert] = await db
        .select()
        .from(domainCertificates)
        .where(eq(domainCertificates.platformDomainId, row.id))
      const nextStatus = cert ? sslValidityStatus(cert.expiresAt, nowMs) : 'failed'
      const nextError = !cert
        ? 'Custom certificate not found'
        : nextStatus === 'failed'
          ? 'Custom certificate has expired'
          : null
      if (row.sslStatus !== nextStatus || row.sslError !== nextError) {
        await db
          .update(platformDomains)
          .set({
            sslStatus: nextStatus,
            sslExpiresAt: cert?.expiresAt ?? row.sslExpiresAt,
            sslIssuer: cert?.issuer ?? row.sslIssuer,
            sslError: nextError,
            sslCheckedAt: now,
            updatedAt: now,
          })
          .where(eq(platformDomains.id, row.id))
        platformUpdated++
      }
    }

    // 3. Refresh renewed expiry dates for active Cloudflare Custom Hostnames checked >12h ago
    if (await isCloudflareSaasConfigured()) {
      const staleCutoff = new Date(nowMs - EXPIRY_SWEEP_INTERVAL_MS)
      const staleAutoRows = await db
        .select()
        .from(shopDomains)
        .where(
          and(
            eq(shopDomains.sslMode, 'auto'),
            eq(shopDomains.sslAutoRenew, true),
            or(isNull(shopDomains.sslCheckedAt), lt(shopDomains.sslCheckedAt, staleCutoff)),
          ),
        )
        .limit(BATCH_LIMIT)

      for (const row of staleAutoRows) {
        if (!row.cfHostnameId) continue
        try {
          const state = await getCustomHostname(row.cfHostnameId)
          if (!state) continue
          await db
            .update(shopDomains)
            .set({
              sslStatus: state.sslStatus,
              sslIssuer: state.sslIssuer,
              sslExpiresAt: state.sslExpiresAt,
              sslError: state.sslError,
              sslCheckedAt: now,
              updatedAt: now,
            })
            .where(eq(shopDomains.id, row.id))
        } catch (err) {
          log.warn({ err, domain: row.domain }, 'failed to refresh renewed Cloudflare SSL expiry')
        }
      }
    }

    await syncCertificatesToGateway()
    return { shopUpdated, platformUpdated }
  })
}

const globalForSsl = globalThis as unknown as {
  shopnexSslPendingTimer?: NodeJS.Timeout
  shopnexSslExpiryTimer?: NodeJS.Timeout
}

export function startSslWorker() {
  if (globalForSsl.shopnexSslPendingTimer) return

  const runPending = () => {
    syncPendingCloudflareDomains().catch((err) => log.error({ err }, 'SSL pending sync worker failed'))
  }
  const runSweep = () => {
    sweepCertificateExpirations().catch((err) => log.error({ err }, 'SSL expiry sweep worker failed'))
  }

  globalForSsl.shopnexSslPendingTimer = setInterval(runPending, PENDING_SYNC_INTERVAL_MS)
  globalForSsl.shopnexSslExpiryTimer = setInterval(runSweep, EXPIRY_SWEEP_INTERVAL_MS)
  globalForSsl.shopnexSslPendingTimer.unref?.()
  globalForSsl.shopnexSslExpiryTimer.unref?.()

  const boot = setTimeout(() => {
    runSweep()
    runPending()
  }, 3_000)
  boot.unref?.()
}
