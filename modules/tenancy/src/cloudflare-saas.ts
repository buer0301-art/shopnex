import { sslValidityStatus } from './certificates'
import { log } from './log'
import { getEffectiveEdgeSettings } from './platform-settings'
import { DomainError } from './tenancy.errors'
import type { ShopDomainSslStatus, SslValidationRecord } from './tenancy.schema'
import { requirePlatformAdmin } from './tenant-management'

const CF_API_BASE = 'https://api.cloudflare.com/client/v4'

type FetchFn = typeof fetch
let customFetch: FetchFn | null = null

export function setCloudflareFetchForTests(fn: FetchFn | null) {
  customFetch = fn
}

export function getCloudflareFetch(): FetchFn {
  return customFetch ?? fetch
}

function httpFetch(): FetchFn {
  return getCloudflareFetch()
}

export async function cloudflareCredentials(): Promise<{ zoneId: string; apiToken: string } | null> {
  const settings = await getEffectiveEdgeSettings()
  if (!settings.cloudflareZoneId || !settings.cloudflareApiToken) return null
  return { zoneId: settings.cloudflareZoneId, apiToken: settings.cloudflareApiToken }
}

export async function isCloudflareSaasConfigured(): Promise<boolean> {
  return (await cloudflareCredentials()) !== null
}

export async function isCloudflareCustomCertEnabled(): Promise<boolean> {
  const settings = await getEffectiveEdgeSettings()
  return settings.cloudflareCustomCertEnabled
}

interface CfApiError {
  code?: number
  message?: string
}

interface CfSslValidationRecord {
  txt_name?: string
  txt_value?: string
  http_url?: string
  http_body?: string
}

interface CfSslCertificate {
  issuer?: string
  expires_on?: string
}

interface CfCustomHostname {
  id: string
  hostname: string
  status?: string
  verification_errors?: string[]
  ownership_verification?: {
    type?: string
    name?: string
    value?: string
  }
  ssl?: {
    status?: string
    method?: string
    certificate_authority?: string
    expires_on?: string
    certificates?: CfSslCertificate[]
    validation_records?: CfSslValidationRecord[]
    validation_errors?: Array<{ message?: string }>
  }
}

interface CfEnvelope<T> {
  success: boolean
  errors?: CfApiError[]
  result?: T
}

export interface CloudflareHostnameState {
  cfHostnameId: string
  hostnameActive: boolean
  sslStatus: ShopDomainSslStatus
  sslIssuer: string | null
  sslExpiresAt: Date | null
  sslError: string | null
  validationRecords: SslValidationRecord[]
}

function parseCfState(item: CfCustomHostname): CloudflareHostnameState {
  const records: SslValidationRecord[] = []
  if (item.ownership_verification?.name && item.ownership_verification?.value) {
    records.push({
      type: 'TXT',
      name: item.ownership_verification.name,
      value: item.ownership_verification.value,
      purpose: 'ownership',
    })
  }
  for (const rec of item.ssl?.validation_records ?? []) {
    if (rec.txt_name && rec.txt_value) {
      records.push({ type: 'TXT', name: rec.txt_name, value: rec.txt_value, purpose: 'ssl' })
    } else if (rec.http_url && rec.http_body) {
      records.push({ type: 'HTTP', name: rec.http_url, value: rec.http_body, purpose: 'ssl' })
    }
  }

  const cert = item.ssl?.certificates?.[0]
  const rawExpiry = cert?.expires_on ?? item.ssl?.expires_on
  const parsedExpiry = rawExpiry ? new Date(rawExpiry) : null
  const sslExpiresAt = parsedExpiry && !Number.isNaN(parsedExpiry.getTime()) ? parsedExpiry : null

  const sslRawStatus = item.ssl?.status ?? 'pending_validation'
  const validationErr =
    item.ssl?.validation_errors?.map((e) => e.message).filter(Boolean).join('; ') ||
    item.verification_errors?.filter(Boolean).join('; ') ||
    null

  let sslStatus: ShopDomainSslStatus = 'pending'
  if (sslRawStatus === 'active') {
    sslStatus = sslExpiresAt ? sslValidityStatus(sslExpiresAt) : 'valid'
  } else if (
    sslRawStatus === 'validation_timed_out' ||
    sslRawStatus === 'deleted' ||
    sslRawStatus === 'expired' ||
    item.status === 'blocked'
  ) {
    sslStatus = 'failed'
  }

  const issuer = cert?.issuer ?? item.ssl?.certificate_authority ?? (sslRawStatus === 'active' ? 'Cloudflare Edge CA' : null)

  return {
    cfHostnameId: item.id,
    hostnameActive: item.status === 'active',
    sslStatus,
    sslIssuer: issuer,
    sslExpiresAt,
    sslError: sslStatus === 'valid' ? null : validationErr,
    validationRecords: records,
  }
}

async function cfRequest<T>(
  path: string,
  init: RequestInit,
  creds: { zoneId: string; apiToken: string },
  retries = 1,
): Promise<{ status: number; body: CfEnvelope<T> }> {
  const url = `${CF_API_BASE}/zones/${encodeURIComponent(creds.zoneId)}${path}`
  const res = await httpFetch()(url, {
    ...init,
    headers: {
      authorization: `Bearer ${creds.apiToken}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(10_000),
  })

  // Cloudflare enforces 15 certificates/min rate limit with a short Retry-After window
  if (res.status === 429 && retries > 0) {
    const retryHeader = Number(res.headers.get('retry-after'))
    const delayMs = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(retryHeader * 1000, 3_000) : 1_000
    await new Promise((r) => setTimeout(r, delayMs))
    return cfRequest<T>(path, init, creds, retries - 1)
  }

  const body = (await res.json().catch(() => ({ success: false }))) as CfEnvelope<T>
  return { status: res.status, body }
}

function formatCfError(errors?: CfApiError[], fallback = 'Cloudflare API request failed'): string {
  const message = errors?.map((e) => e.message).filter(Boolean).join('; ')
  return message || fallback
}

export async function findCustomHostnameByName(hostname: string): Promise<CloudflareHostnameState | null> {
  const creds = await cloudflareCredentials()
  if (!creds) return null
  const { body } = await cfRequest<CfCustomHostname[]>(
    `/custom_hostnames?hostname=${encodeURIComponent(hostname)}`,
    { method: 'GET' },
    creds,
  )
  const found = body.success && Array.isArray(body.result) ? body.result[0] : undefined
  return found ? parseCfState(found) : null
}

export async function registerCustomHostname(
  hostname: string,
  customCert?: { certificatePem: string; privateKeyPem: string },
): Promise<CloudflareHostnameState | null> {
  const creds = await cloudflareCredentials()
  if (!creds) return null

  const sslPayload = customCert
    ? {
        type: 'dv',
        custom_certificate: customCert.certificatePem,
        custom_key: customCert.privateKeyPem,
        settings: { min_tls_version: '1.2' },
      }
    : {
        method: 'http',
        type: 'dv',
        settings: { min_tls_version: '1.2' },
      }

  const { status, body } = await cfRequest<CfCustomHostname>(
    '/custom_hostnames',
    {
      method: 'POST',
      body: JSON.stringify({ hostname, ssl: sslPayload }),
    },
    creds,
  )

  if (body.success && body.result) {
    return parseCfState(body.result)
  }

  // Code 1406 / HTTP 409: duplicate custom hostname already registered in this zone
  const isDuplicate = status === 409 || body.errors?.some((e) => e.code === 1406)
  if (isDuplicate) {
    const existing = await findCustomHostnameByName(hostname)
    if (existing) {
      if (customCert) {
        return updateCustomHostnameSsl(existing.cfHostnameId, customCert)
      }
      return existing
    }
  }

  throw new DomainError('SSL_PROVISION_FAILED', formatCfError(body.errors, 'Could not register hostname with Cloudflare'))
}

export async function getCustomHostname(cfHostnameId: string): Promise<CloudflareHostnameState | null> {
  const creds = await cloudflareCredentials()
  if (!creds) return null
  const { status, body } = await cfRequest<CfCustomHostname>(
    `/custom_hostnames/${encodeURIComponent(cfHostnameId)}`,
    { method: 'GET' },
    creds,
  )
  if (status === 404) return null
  if (!body.success || !body.result) {
    throw new DomainError('SSL_PROVISION_FAILED', formatCfError(body.errors, 'Could not query Cloudflare hostname status'))
  }
  return parseCfState(body.result)
}

export async function updateCustomHostnameSsl(
  cfHostnameId: string,
  customCert?: { certificatePem: string; privateKeyPem: string },
): Promise<CloudflareHostnameState | null> {
  const creds = await cloudflareCredentials()
  if (!creds) return null

  const sslPayload = customCert
    ? {
        type: 'dv',
        custom_certificate: customCert.certificatePem,
        custom_key: customCert.privateKeyPem,
        settings: { min_tls_version: '1.2' },
      }
    : {
        method: 'http',
        type: 'dv',
        settings: { min_tls_version: '1.2' },
      }

  const { body } = await cfRequest<CfCustomHostname>(
    `/custom_hostnames/${encodeURIComponent(cfHostnameId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ ssl: sslPayload }),
    },
    creds,
  )

  if (!body.success || !body.result) {
    throw new DomainError('SSL_PROVISION_FAILED', formatCfError(body.errors, 'Could not update Cloudflare SSL configuration'))
  }
  return parseCfState(body.result)
}

export async function deleteCustomHostname(cfHostnameId: string): Promise<void> {
  const creds = await cloudflareCredentials()
  if (!creds) return
  try {
    const { status, body } = await cfRequest<{ id?: string }>(
      `/custom_hostnames/${encodeURIComponent(cfHostnameId)}`,
      { method: 'DELETE' },
      creds,
    )
    if (status !== 404 && !body.success) {
      log.warn({ cfHostnameId, errors: body.errors }, 'could not delete Cloudflare custom hostname')
    }
  } catch (err) {
    log.warn({ err, cfHostnameId }, 'failed to reach Cloudflare while deleting custom hostname')
  }
}

interface CfZoneInfo {
  id?: string
  name?: string
  status?: string
}

export interface CloudflareConnectionTestResult {
  ok: boolean
  zoneId: string | null
  zoneName: string | null
  zoneStatus: string | null
  customHostnamesAccess: boolean
  error: string | null
}

export async function testCloudflareConnection(
  actorUserId: string,
  input: { zoneId?: string; apiToken?: string },
): Promise<CloudflareConnectionTestResult> {
  await requirePlatformAdmin(actorUserId)
  const effective = await getEffectiveEdgeSettings()
  const zoneId = input.zoneId?.trim() || effective.cloudflareZoneId
  const apiToken = input.apiToken?.trim() || effective.cloudflareApiToken

  if (!zoneId || !apiToken) {
    return {
      ok: false,
      zoneId: zoneId ?? null,
      zoneName: null,
      zoneStatus: null,
      customHostnamesAccess: false,
      error: 'Enter both Cloudflare Zone ID and API Token',
    }
  }

  const creds = { zoneId, apiToken }
  let zoneName: string | null = null
  let zoneStatus: string | null = null
  let zoneError: string | null = null

  try {
    const zoneRes = await cfRequest<CfZoneInfo>('', { method: 'GET' }, creds)
    if (zoneRes.body.success && zoneRes.body.result) {
      zoneName = zoneRes.body.result.name ?? null
      zoneStatus = zoneRes.body.result.status ?? null
    } else if (zoneRes.status === 401 || zoneRes.status === 404) {
      return {
        ok: false,
        zoneId,
        zoneName: null,
        zoneStatus: null,
        customHostnamesAccess: false,
        error: formatCfError(zoneRes.body.errors, `Cloudflare rejected Zone ${zoneId} (HTTP ${String(zoneRes.status)})`),
      }
    } else {
      zoneError = formatCfError(zoneRes.body.errors)
    }

    const hostnamesRes = await cfRequest<CfCustomHostname[]>('/custom_hostnames?per_page=1', { method: 'GET' }, creds)
    if (hostnamesRes.body.success) {
      return {
        ok: true,
        zoneId,
        zoneName,
        zoneStatus,
        customHostnamesAccess: true,
        error: null,
      }
    }

    return {
      ok: false,
      zoneId,
      zoneName,
      zoneStatus,
      customHostnamesAccess: false,
      error: formatCfError(
        hostnamesRes.body.errors,
        zoneError ?? `Custom Hostnames API check failed (HTTP ${String(hostnamesRes.status)})`,
      ),
    }
  } catch (error) {
    return {
      ok: false,
      zoneId,
      zoneName,
      zoneStatus,
      customHostnamesAccess: false,
      error: error instanceof Error ? error.message : 'Failed to connect to Cloudflare API',
    }
  }
}
