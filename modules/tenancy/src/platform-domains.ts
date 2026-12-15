import { randomUUID } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db, type Conn, withAdvisoryLock } from '@shopnex/db'
import { ROOT_DOMAIN } from './config'
import { adminAuditLogs, platformDomains } from './tenancy.schema'
import { TenantError } from './tenancy.errors'
import { requirePlatformAdmin } from './tenant-management'
import { challengeHost } from './domains'
import { isUnderRoot, resolvePrimaryRootDomain, type RootDomain } from './subdomains'
import { checkWildcardDns, checkWildcardSsl, lookupPlatformTxt, normalizeRootDomain } from './domain-checks'

const DOMAIN_LOCK = 1937007985

// The environment supplies only the first pending configuration. It never opens storefront routing.
async function seedRootDomain(conn: Conn) {
  if (!ROOT_DOMAIN) return
  await conn.execute(sql`insert into platform_domains (id, root_domain)
    select ${randomUUID()}, ${ROOT_DOMAIN.host}
    where not exists (select 1 from platform_domains)
    on conflict do nothing`)
}

export async function configuredDomains(conn: Conn = db) {
  await seedRootDomain(conn)
  return conn.select().from(platformDomains).orderBy(desc(platformDomains.createdAt), desc(platformDomains.id))
}

export async function primaryRootDomain(conn: Conn = db): Promise<RootDomain | null> {
  const rows = await configuredDomains(conn)
  const primary = rows.find((row) => row.isPrimary && row.status === 'verified')
  return primary ? resolvePrimaryRootDomain(primary.rootDomain) : null
}

export async function isPlatformHost(host: string, conn: Conn = db) {
  return (await configuredDomains(conn)).some((row) =>
    isUnderRoot(host, { host: row.rootDomain, port: '', protocol: 'https' }),
  )
}

export async function getDomains() {
  const rows = await configuredDomains()
  return {
    primary: rows.find((row) => row.isPrimary) ?? null,
    candidate: rows.find((row) => row.status === 'pending' || (row.status === 'verified' && !row.isPrimary)) ?? null,
    publicIngress: process.env.PLATFORM_PUBLIC_INGRESS?.trim() || null,
  }
}

async function getDomain(id: string, conn: Conn = db) {
  const [domain] = await conn.select().from(platformDomains).where(eq(platformDomains.id, id))
  if (!domain) throw new TenantError('NOT_FOUND', 'Platform domain not found')
  return domain
}

async function audit(
  conn: Conn,
  actorUserId: string,
  id: string,
  action: string,
  metadataJson: Record<string, unknown>,
) {
  await conn.insert(adminAuditLogs).values({
    id: randomUUID(),
    actorUserId,
    action,
    resourceType: 'platform_domain',
    resourceId: id,
    metadataJson,
  })
}

export async function configureDomain(
  actorUserId: string,
  input: {
    rootDomain: string
    makePrimary: boolean
    confirmed: boolean
    expectedPrimaryId: string | null
  },
) {
  const rootDomain = normalizeRootDomain(input.rootDomain)
  return withAdvisoryLock(DOMAIN_LOCK, () =>
    db.transaction(async (tx) => {
      await requirePlatformAdmin(actorUserId, tx)
      const rows = await configuredDomains(tx)
      const primary = rows.find((row) => row.isPrimary)
      const existing = rows.find((row) => row.rootDomain === rootDomain)
      if (input.makePrimary) {
        if (existing?.isPrimary) return existing
        if (!input.confirmed) throw new TenantError('INVALID_INPUT', 'Confirm the primary domain change')
        if ((primary?.id ?? null) !== input.expectedPrimaryId)
          throw new TenantError('CONFLICT', 'Primary domain changed. Refresh and confirm again.')
        if (existing?.status !== 'verified') throw new TenantError('CONFLICT', 'Verify the root domain first')
        if (primary)
          await tx
            .update(platformDomains)
            .set({ isPrimary: false, status: 'disabled', updatedAt: new Date() })
            .where(eq(platformDomains.id, primary.id))
        const [updated] = await tx
          .update(platformDomains)
          .set({ isPrimary: true, updatedAt: new Date() })
          .where(eq(platformDomains.id, existing.id))
          .returning()
        await audit(tx, actorUserId, existing.id, 'domain.primary', {
          rootDomain,
          previousRootDomain: primary?.rootDomain ?? null,
        })
        return updated!
      }
      if (existing && existing.status !== 'disabled') return existing
      // P0 has one current domain and one replacement being verified.
      await tx
        .update(platformDomains)
        .set({ status: 'disabled', updatedAt: new Date() })
        .where(and(eq(platformDomains.isPrimary, false), sql`${platformDomains.status} <> 'disabled'`))
      const [domain] = await tx
        .insert(platformDomains)
        .values({ id: randomUUID(), rootDomain })
        .onConflictDoUpdate({
          target: platformDomains.rootDomain,
          set: {
            status: 'pending',
            verificationToken: randomUUID(),
            verifiedAt: null,
            verificationError: null,
            dnsStatus: 'unchecked',
            dnsResult: null,
            dnsCheckedAt: null,
            sslStatus: 'unchecked',
            sslCheckedAt: null,
            sslExpiresAt: null,
            sslError: null,
            updatedAt: new Date(),
          },
        })
        .returning()
      await audit(tx, actorUserId, domain!.id, 'domain.configure', { rootDomain })
      return domain!
    }),
  )
}

export async function verifyDomain(actorUserId: string, id: string) {
  await requirePlatformAdmin(actorUserId)
  const domain = await getDomain(id)
  if (domain.status === 'disabled') throw new TenantError('CONFLICT', 'Configure this domain before verifying it')
  if (domain.status === 'verified') return domain
  let error: string | null = null
  try {
    const records = await lookupPlatformTxt(challengeHost(domain.rootDomain))
    if (!records.some((chunks) => chunks.join('').trim() === domain.verificationToken))
      error = 'The TXT verification record does not match'
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'TXT lookup failed'
  }
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [updated] = await tx
      .update(platformDomains)
      .set({
        status: error ? 'pending' : 'verified',
        verifiedAt: error ? null : new Date(),
        verificationError: error,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(platformDomains.id, id),
          eq(platformDomains.status, 'pending'),
          eq(platformDomains.verificationToken, domain.verificationToken),
        ),
      )
      .returning()
    if (!updated) return getDomain(id, tx)
    await audit(tx, actorUserId, id, 'domain.verify', { verified: !error, error })
    return updated
  })
}

export async function checkDns(actorUserId: string, id: string) {
  await requirePlatformAdmin(actorUserId)
  const domain = await getDomain(id)
  const result = await checkWildcardDns(domain.rootDomain)
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [updated] = await tx
      .update(platformDomains)
      .set({
        dnsStatus: result.error ? 'failed' : 'valid',
        dnsResult: result,
        dnsCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(platformDomains.id, id), eq(platformDomains.verificationToken, domain.verificationToken),
        eq(platformDomains.status, domain.status)))
      .returning()
    if (!updated) return getDomain(id, tx)
    await audit(tx, actorUserId, id, 'domain.checkDns', { ...result })
    return updated
  })
}

export async function checkSsl(actorUserId: string, id: string) {
  await requirePlatformAdmin(actorUserId)
  const domain = await getDomain(id)
  let expires: Date | null = null
  let error: string | null = null
  try {
    expires = await checkWildcardSsl(domain.rootDomain)
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'SSL check failed'
  }
  const status = !expires ? 'failed' : expires.getTime() - Date.now() < 30 * 86_400_000 ? 'expiring' : 'valid'
  return db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [updated] = await tx
      .update(platformDomains)
      .set({
        sslStatus: status,
        sslCheckedAt: new Date(),
        sslExpiresAt: expires,
        sslError: error,
        updatedAt: new Date(),
      })
      .where(and(eq(platformDomains.id, id), eq(platformDomains.verificationToken, domain.verificationToken),
        eq(platformDomains.status, domain.status)))
      .returning()
    if (!updated) return getDomain(id, tx)
    await audit(tx, actorUserId, id, 'domain.checkSsl', { status, expiresAt: expires?.toISOString() ?? null, error })
    return updated
  })
}
