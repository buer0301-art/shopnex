import { createHash, randomUUID } from 'node:crypto'
import { desc, eq, inArray } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { isMultiTenant } from '@shopnex/tenancy'
import { assertPublicHost } from '@shopnex/webhooks/network'
import { s3Input } from './files.contract'
import { FilesError } from './files.errors'
import { platformStorageBackends, type PlatformStorageBackend, type S3Config } from './files.schema'
import { publicFileUrl, s3Provider } from './s3'
import type { StorageProvider } from './storage'

export const PLATFORM_PREFIX = 'platform-s3:'

export type PlatformS3Input = S3Config & { secretAccessKey?: string }

export interface PlatformStorageTestStep {
  step: 'upload' | 'public' | 'delete'
  ok: boolean
  error?: string
}

export function platformStorageFingerprint(config: Pick<S3Config, 'endpoint' | 'bucket'>): string {
  return createHash('sha256')
    .update(config.endpoint.replace(/\/+$/, '') + '/' + config.bucket)
    .digest('hex')
}

function envPlatformStorageConfig(): { config: S3Config; secretAccessKey: string; fingerprint: string } | null {
  const endpoint = process.env.PLATFORM_S3_ENDPOINT?.trim()
  const bucket = process.env.PLATFORM_S3_BUCKET?.trim()
  const accessKeyId = process.env.PLATFORM_S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.PLATFORM_S3_SECRET_ACCESS_KEY?.trim()
  const publicUrl = process.env.PLATFORM_S3_PUBLIC_URL?.trim()
  if (![endpoint, bucket, accessKeyId, secretAccessKey, publicUrl].some(Boolean)) return null

  const region = process.env.PLATFORM_S3_REGION?.trim()
  const result = s3Input.safeParse({
    preset: 'other',
    endpoint,
    bucket,
    accessKeyId,
    publicUrl,
    region: region === '' ? 'auto' : (region ?? 'auto'),
    forcePathStyle: process.env.PLATFORM_S3_FORCE_PATH_STYLE !== 'false',
    publicAcl: false,
  })
  if (!result.success || !secretAccessKey) {
    throw new FilesError('STORAGE_FAILED', 'Platform storage is not configured correctly')
  }
  const config = result.data
  return {
    config,
    secretAccessKey,
    fingerprint: platformStorageFingerprint(config),
  }
}

// Legacy sync helper reading environment variables directly.
export function platformStorage(): StorageProvider | null {
  const env = envPlatformStorageConfig()
  if (!env) return null
  return s3Provider(PLATFORM_PREFIX + env.fingerprint, env.config, env.secretAccessKey)
}

function providerFromRow(row: PlatformStorageBackend): StorageProvider {
  return s3Provider(PLATFORM_PREFIX + row.fingerprint, row.config, decryptSecret(row.secretAccessKey))
}

async function latestPlatformRow(conn: Conn = db): Promise<PlatformStorageBackend | null> {
  const [row] = await conn
    .select()
    .from(platformStorageBackends)
    .orderBy(desc(platformStorageBackends.updatedAt), desc(platformStorageBackends.createdAt))
    .limit(1)
  return row ?? null
}

/**
 * Resolves the active platform-wide shared S3/R2 provider:
 * - Active row in `platform_storage_backends` wins.
 * - If rows exist in `platform_storage_backends` with none active, the operator explicitly switched back to local disk.
 * - If `platform_storage_backends` is empty, falls back to `PLATFORM_S3_*` environment variables.
 */
export async function activePlatformStorage(conn: Conn = db): Promise<StorageProvider | null> {
  const [activeRow] = await conn
    .select()
    .from(platformStorageBackends)
    .where(eq(platformStorageBackends.active, true))
    .limit(1)
  if (activeRow) return providerFromRow(activeRow)

  const latest = await latestPlatformRow(conn)
  if (latest) return null

  return platformStorage()
}

/**
 * Resolves providers for any historical or active `platform-s3:<fingerprint>` storage identifiers
 * referenced by existing `files` rows.
 */
export async function platformProvidersFor(
  names: readonly string[],
  conn: Conn = db,
): Promise<Map<string, StorageProvider>> {
  const platformNames = [...new Set(names.filter((name) => name.startsWith(PLATFORM_PREFIX)))]
  const resolved = new Map<string, StorageProvider>()
  if (platformNames.length === 0) return resolved

  const fingerprints = platformNames.map((name) => name.slice(PLATFORM_PREFIX.length))
  const rows = await conn
    .select()
    .from(platformStorageBackends)
    .where(inArray(platformStorageBackends.fingerprint, fingerprints))

  for (const row of rows) {
    resolved.set(PLATFORM_PREFIX + row.fingerprint, providerFromRow(row))
  }

  if (resolved.size < platformNames.length) {
    const envProvider = platformStorage()
    if (envProvider && platformNames.includes(envProvider.name) && !resolved.has(envProvider.name)) {
      resolved.set(envProvider.name, envProvider)
    }
  }

  for (const required of platformNames) {
    if (!resolved.has(required)) {
      throw new FilesError('STORAGE_FAILED', 'The original platform bucket is unavailable')
    }
  }

  return resolved
}

export async function getPlatformStorageSettings(conn: Conn = db) {
  const [activeRow] = await conn
    .select()
    .from(platformStorageBackends)
    .where(eq(platformStorageBackends.active, true))
    .limit(1)
  if (activeRow) {
    return {
      provider: 's3' as const,
      source: 'database' as const,
      s3: { ...activeRow.config, hasSecret: true },
    }
  }

  const latest = await latestPlatformRow(conn)
  if (latest) {
    return {
      provider: 'local' as const,
      source: 'database' as const,
      s3: { ...latest.config, hasSecret: true },
    }
  }

  const env = envPlatformStorageConfig()
  if (env) {
    return {
      provider: 's3' as const,
      source: 'env' as const,
      s3: { ...env.config, hasSecret: true },
    }
  }

  return {
    provider: 'local' as const,
    source: 'unset' as const,
    s3: null,
  }
}

const configOf = ({ secretAccessKey: _, ...config }: PlatformS3Input): S3Config => config
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function resolvePlatformSecret(input: PlatformS3Input, conn: Conn = db): Promise<string> {
  if (input.secretAccessKey?.trim()) return input.secretAccessKey.trim()

  const fingerprint = platformStorageFingerprint(input)
  const [sameBucket] = await conn
    .select()
    .from(platformStorageBackends)
    .where(eq(platformStorageBackends.fingerprint, fingerprint))
    .limit(1)
  if (sameBucket) return decryptSecret(sameBucket.secretAccessKey)

  const latest = await latestPlatformRow(conn)
  if (latest) return decryptSecret(latest.secretAccessKey)

  const env = envPlatformStorageConfig()
  if (env) return env.secretAccessKey

  throw new FilesError('SECRET_REQUIRED', 'Enter the secret access key')
}

export async function testPlatformStorage(input: PlatformS3Input, conn: Conn = db) {
  const config = configOf(input)
  const provider = s3Provider('platform-test', config, await resolvePlatformSecret(input, conn))
  const key = `_platform/shopnex-connection-test-${randomUUID()}.txt`
  const steps: PlatformStorageTestStep[] = []

  const run = async (step: PlatformStorageTestStep['step'], fn: () => Promise<void>) => {
    try {
      await fn()
      steps.push({ step, ok: true })
      return true
    } catch (error) {
      steps.push({ step, ok: false, error: errorText(error) })
      return false
    }
  }

  if (await run('upload', () => provider.put(key, new TextEncoder().encode('ok'), 'text/plain'))) {
    await run('public', async () => {
      const url = new URL(publicFileUrl(config, key))
      if (isMultiTenant) await assertPublicHost(url)
      const res = await fetch(url, {
        redirect: isMultiTenant ? 'manual' : 'follow',
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        throw new Error(`${url.origin} answered HTTP ${String(res.status)}. Is public access on for this bucket?`)
      }
    })
    await run('delete', () => provider.delete(key))
  }

  return { ok: steps.every((s) => s.ok), steps }
}

export async function usePlatformS3(input: PlatformS3Input, conn: Conn = db) {
  const result = await testPlatformStorage(input, conn)
  const failed = result.steps.find((s) => !s.ok)
  if (failed) {
    throw new FilesError(
      'STORAGE_FAILED',
      `Connection test failed (${failed.step}): ${failed.error ?? 'unknown error'}`,
    )
  }

  const config = configOf(input)
  const fingerprint = platformStorageFingerprint(config)
  const secretAccessKey = encryptSecret(await resolvePlatformSecret(input, conn))
  const now = new Date()

  await conn.transaction(async (tx) => {
    // Preserve any env-configured bucket before taking over in DB so historical env uploads stay resolvable
    const existingCount = await tx.$count(platformStorageBackends)
    if (existingCount === 0) {
      const env = envPlatformStorageConfig()
      if (env && env.fingerprint !== fingerprint) {
        await tx.insert(platformStorageBackends).values({
          fingerprint: env.fingerprint,
          config: env.config,
          secretAccessKey: encryptSecret(env.secretAccessKey),
          active: false,
          createdAt: now,
          updatedAt: now,
        })
      }
    }

    await tx
      .update(platformStorageBackends)
      .set({ active: false, updatedAt: now })
      .where(eq(platformStorageBackends.active, true))

    await tx
      .insert(platformStorageBackends)
      .values({
        fingerprint,
        config,
        secretAccessKey,
        active: true,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: platformStorageBackends.fingerprint,
        set: {
          config,
          secretAccessKey,
          active: true,
          updatedAt: now,
        },
      })
  })

  return getPlatformStorageSettings(conn)
}

export async function usePlatformLocal(conn: Conn = db) {
  const now = new Date()
  await conn.transaction(async (tx) => {
    const existingCount = await tx.$count(platformStorageBackends)
    if (existingCount === 0) {
      const env = envPlatformStorageConfig()
      if (env) {
        await tx.insert(platformStorageBackends).values({
          fingerprint: env.fingerprint,
          config: env.config,
          secretAccessKey: encryptSecret(env.secretAccessKey),
          active: false,
          createdAt: now,
          updatedAt: now,
        })
        return
      }
    }
    await tx
      .update(platformStorageBackends)
      .set({ active: false, updatedAt: now })
      .where(eq(platformStorageBackends.active, true))
  })
  return getPlatformStorageSettings(conn)
}
