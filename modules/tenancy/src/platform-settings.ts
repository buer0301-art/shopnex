import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { eq } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import {
  extractCertificateDnsNames,
  sslValidityStatus,
  syncCertificatesToGateway,
  validateAndParseCertificate,
} from './certificates'
import { log } from './log'
import { DomainError, TenantError } from './tenancy.errors'
import { adminAuditLogs, platformSettings, type PlatformSettings } from './tenancy.schema'
import { requirePlatformAdmin } from './tenant-management'

export type ConfigValueSource = 'database' | 'env' | 'unset'

export interface EffectiveOriginTlsInfo {
  configured: boolean
  source: 'database' | 'unset'
  issuer: string | null
  expiresAt: Date | null
  status: 'valid' | 'expiring' | 'failed' | null
  subjectAltNames: string[]
}

export interface EffectiveEdgeSettings {
  publicIngress: string | null
  publicIngressSource: ConfigValueSource
  envPublicIngress: string | null
  directIngress: string | null
  directIngressSource: ConfigValueSource
  envDirectIngress: string | null
  cloudflareZoneId: string | null
  cloudflareZoneIdSource: ConfigValueSource
  envCloudflareZoneId: string | null
  cloudflareApiToken: string | null
  hasCloudflareApiToken: boolean
  hasDatabaseCloudflareApiToken: boolean
  cloudflareApiTokenSource: ConfigValueSource
  cloudflareCustomCertEnabled: boolean
  cloudflareCustomCertSource: ConfigValueSource
  originTls: EffectiveOriginTlsInfo
  updatedAt: Date | null
}

const CACHE_TTL_MS = 30_000
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
const ZONE_ID_PATTERN = /^[a-zA-Z0-9_-]{6,64}$/

let cachedRow: PlatformSettings | null | undefined
let cachedAt = 0

export function invalidateEdgeSettingsCache(nextRow?: PlatformSettings | null) {
  if (nextRow !== undefined) {
    cachedRow = nextRow
    cachedAt = Date.now()
  } else {
    cachedRow = undefined
    cachedAt = 0
  }
}

async function loadSettingsRow(conn: Conn = db): Promise<PlatformSettings | null> {
  const now = Date.now()
  if (conn === db && cachedRow !== undefined && now - cachedAt < CACHE_TTL_MS) {
    return cachedRow
  }
  const [row] = await conn.select().from(platformSettings).where(eq(platformSettings.id, 'default'))
  const resolved = row ?? null
  if (conn === db) {
    cachedRow = resolved
    cachedAt = now
  }
  return resolved
}

export function mayHaveCloudflareCredentialsSync(): boolean {
  if (cachedRow === undefined) return true
  const hasZone = Boolean(cachedRow?.cloudflareZoneId?.trim() || process.env.CLOUDFLARE_ZONE_ID?.trim())
  const hasToken = Boolean(cachedRow?.cloudflareApiTokenEncrypted || process.env.CLOUDFLARE_API_TOKEN?.trim())
  return hasZone && hasToken
}

function resolveTextSetting(
  dbValue: string | null | undefined,
  envValue: string | undefined,
): { value: string | null; source: ConfigValueSource; envFallback: string | null } {
  const cleanDb = dbValue?.trim() || null
  const cleanEnv = envValue?.trim() || null
  if (cleanDb) return { value: cleanDb, source: 'database', envFallback: cleanEnv }
  if (cleanEnv) return { value: cleanEnv, source: 'env', envFallback: cleanEnv }
  return { value: null, source: 'unset', envFallback: null }
}

export async function getEffectiveEdgeSettings(conn: Conn = db): Promise<EffectiveEdgeSettings> {
  const row = await loadSettingsRow(conn)

  const publicIngress = resolveTextSetting(row?.publicIngress, process.env.PLATFORM_PUBLIC_INGRESS)
  const directIngress = resolveTextSetting(row?.directIngress, process.env.DIRECT_PUBLIC_INGRESS)
  const zoneId = resolveTextSetting(row?.cloudflareZoneId, process.env.CLOUDFLARE_ZONE_ID)

  let cloudflareApiToken: string | null = null
  let cloudflareApiTokenSource: ConfigValueSource = 'unset'
  let hasDatabaseCloudflareApiToken = false

  if (row?.cloudflareApiTokenEncrypted) {
    try {
      cloudflareApiToken = decryptSecret(row.cloudflareApiTokenEncrypted)
      cloudflareApiTokenSource = 'database'
      hasDatabaseCloudflareApiToken = true
    } catch (err) {
      log.error({ err }, 'could not decrypt Cloudflare API token from platform_settings')
    }
  }
  if (!cloudflareApiToken) {
    const envToken = process.env.CLOUDFLARE_API_TOKEN?.trim() || null
    if (envToken) {
      cloudflareApiToken = envToken
      cloudflareApiTokenSource = 'env'
    }
  }

  let cloudflareCustomCertEnabled = false
  let cloudflareCustomCertSource: ConfigValueSource = 'unset'
  if (row?.cloudflareCustomCertEnabled !== null && row?.cloudflareCustomCertEnabled !== undefined) {
    cloudflareCustomCertEnabled = row.cloudflareCustomCertEnabled
    cloudflareCustomCertSource = 'database'
  } else if (
    process.env.CLOUDFLARE_CUSTOM_CERT_ENABLED !== undefined &&
    process.env.CLOUDFLARE_CUSTOM_CERT_ENABLED.trim() !== ''
  ) {
    cloudflareCustomCertEnabled = process.env.CLOUDFLARE_CUSTOM_CERT_ENABLED === 'true'
    cloudflareCustomCertSource = 'env'
  }

  let originTls: EffectiveOriginTlsInfo = {
    configured: false,
    source: 'unset',
    issuer: null,
    expiresAt: null,
    status: null,
    subjectAltNames: [],
  }
  if (row?.originCertPem && row.originKeyEncrypted) {
    originTls = {
      configured: true,
      source: 'database',
      issuer: row.originCertIssuer ?? null,
      expiresAt: row.originCertExpiresAt ?? null,
      status: row.originCertExpiresAt ? sslValidityStatus(row.originCertExpiresAt) : 'valid',
      subjectAltNames: extractCertificateDnsNames(row.originCertPem),
    }
  }

  return {
    publicIngress: publicIngress.value,
    publicIngressSource: publicIngress.source,
    envPublicIngress: publicIngress.envFallback,
    directIngress: directIngress.value,
    directIngressSource: directIngress.source,
    envDirectIngress: directIngress.envFallback,
    cloudflareZoneId: zoneId.value,
    cloudflareZoneIdSource: zoneId.source,
    envCloudflareZoneId: zoneId.envFallback,
    cloudflareApiToken,
    hasCloudflareApiToken: cloudflareApiToken !== null,
    hasDatabaseCloudflareApiToken,
    cloudflareApiTokenSource,
    cloudflareCustomCertEnabled,
    cloudflareCustomCertSource,
    originTls,
    updatedAt: row?.updatedAt ?? null,
  }
}

export function normalizeIngressHost(input: string | null | undefined, fieldName: string): string | null {
  const trimmed = input?.trim() ?? ''
  if (!trimmed) return null
  const stripped = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/^\[|\]$/g, '')
    .trim()
  if (!stripped) return null

  if (isIP(stripped) !== 0) {
    return stripped.toLowerCase()
  }

  const host = stripped.toLowerCase().replace(/\.$/, '')
  const labels = host.split('.')
  const validHost =
    host.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) => HOST_LABEL.test(label)) &&
    !/^\d+$/.test(labels[labels.length - 1]!)
  if (!validHost) {
    throw new TenantError('INVALID_INPUT', `Enter a valid hostname or IP address for ${fieldName}`)
  }
  return host
}

function normalizeZoneId(input: string | null | undefined): string | null {
  const trimmed = input?.trim() ?? ''
  if (!trimmed) return null
  if (!ZONE_ID_PATTERN.test(trimmed)) {
    throw new TenantError('INVALID_INPUT', 'Enter a valid Cloudflare Zone ID')
  }
  return trimmed
}

async function recordSettingsAudit(
  conn: Conn,
  actorUserId: string,
  action: string,
  metadataJson: Record<string, unknown>,
) {
  await conn.insert(adminAuditLogs).values({
    id: randomUUID(),
    actorUserId,
    action,
    resourceType: 'platform_settings',
    resourceId: 'default',
    metadataJson,
  })
}

export interface UpdateEdgeSettingsInput {
  publicIngress?: string | null
  directIngress?: string | null
  cloudflareZoneId?: string | null
  cloudflareApiToken?: string
  clearCloudflareApiToken?: boolean
  cloudflareCustomCertEnabled?: boolean | null
}

export async function updateEdgeSettings(actorUserId: string, input: UpdateEdgeSettingsInput) {
  const publicIngress = normalizeIngressHost(input.publicIngress, 'edge public ingress')
  const directIngress = normalizeIngressHost(input.directIngress, 'direct origin ingress')
  const cloudflareZoneId = normalizeZoneId(input.cloudflareZoneId)
  const rawNewToken = input.cloudflareApiToken?.trim() || null

  const saved = await db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const [existing] = await tx.select().from(platformSettings).where(eq(platformSettings.id, 'default'))

    let nextTokenEncrypted = existing?.cloudflareApiTokenEncrypted ?? null
    let tokenAction: 'kept' | 'updated' | 'cleared' = 'kept'
    if (input.clearCloudflareApiToken) {
      nextTokenEncrypted = null
      tokenAction = 'cleared'
    } else if (rawNewToken) {
      nextTokenEncrypted = encryptSecret(rawNewToken)
      tokenAction = 'updated'
    }

    const nextCustomCert =
      input.cloudflareCustomCertEnabled === undefined
        ? (existing?.cloudflareCustomCertEnabled ?? null)
        : input.cloudflareCustomCertEnabled

    const now = new Date()
    const [row] = await tx
      .insert(platformSettings)
      .values({
        id: 'default',
        publicIngress,
        directIngress,
        cloudflareZoneId,
        cloudflareApiTokenEncrypted: nextTokenEncrypted,
        cloudflareCustomCertEnabled: nextCustomCert,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: platformSettings.id,
        set: {
          publicIngress,
          directIngress,
          cloudflareZoneId,
          cloudflareApiTokenEncrypted: nextTokenEncrypted,
          cloudflareCustomCertEnabled: nextCustomCert,
          updatedAt: now,
        },
      })
      .returning()

    await recordSettingsAudit(tx, actorUserId, 'settings.edge.update', {
      publicIngress,
      directIngress,
      cloudflareZoneId,
      cloudflareApiToken: tokenAction,
      cloudflareCustomCertEnabled: nextCustomCert,
    })

    return row!
  })

  invalidateEdgeSettingsCache(saved)
  return getEffectiveEdgeSettings()
}

export type UpdateOriginTlsInput =
  | { action: 'set'; certificatePem: string; privateKeyPem: string }
  | { action: 'clear' }

export async function updateOriginTlsCertificate(actorUserId: string, input: UpdateOriginTlsInput) {
  await requirePlatformAdmin(actorUserId)

  if (input.action === 'clear') {
    const saved = await db.transaction(async (tx) => {
      await requirePlatformAdmin(actorUserId, tx)
      const now = new Date()
      const [row] = await tx
        .insert(platformSettings)
        .values({
          id: 'default',
          originCertPem: null,
          originKeyEncrypted: null,
          originCertIssuer: null,
          originCertExpiresAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: platformSettings.id,
          set: {
            originCertPem: null,
            originKeyEncrypted: null,
            originCertIssuer: null,
            originCertExpiresAt: null,
            updatedAt: now,
          },
        })
        .returning()
      await recordSettingsAudit(tx, actorUserId, 'settings.originTls.clear', {})
      return row!
    })
    invalidateEdgeSettingsCache(saved)
    await syncCertificatesToGateway()
    return getEffectiveEdgeSettings()
  }

  let parsed
  try {
    parsed = validateAndParseCertificate({
      certificatePem: input.certificatePem,
      privateKeyPem: input.privateKeyPem,
      requiredHosts: [],
    })
  } catch (error) {
    if (error instanceof DomainError) {
      throw new TenantError('INVALID_INPUT', error.message)
    }
    throw error
  }

  const encryptedKey = encryptSecret(parsed.normalizedKeyPem)
  const saved = await db.transaction(async (tx) => {
    await requirePlatformAdmin(actorUserId, tx)
    const now = new Date()
    const [row] = await tx
      .insert(platformSettings)
      .values({
        id: 'default',
        originCertPem: parsed.normalizedCertPem,
        originKeyEncrypted: encryptedKey,
        originCertIssuer: parsed.issuer,
        originCertExpiresAt: parsed.expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: platformSettings.id,
        set: {
          originCertPem: parsed.normalizedCertPem,
          originKeyEncrypted: encryptedKey,
          originCertIssuer: parsed.issuer,
          originCertExpiresAt: parsed.expiresAt,
          updatedAt: now,
        },
      })
      .returning()

    await recordSettingsAudit(tx, actorUserId, 'settings.originTls.update', {
      issuer: parsed.issuer,
      expiresAt: parsed.expiresAt.toISOString(),
      subjectAltNames: parsed.subjectAltNames,
    })
    return row!
  })

  invalidateEdgeSettingsCache(saved)
  await syncCertificatesToGateway()
  return getEffectiveEdgeSettings()
}
