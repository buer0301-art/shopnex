import type { Shop } from '@shopnex/core/schema'

export type CachedStorefrontResolution =
  | { ok: true; shop: Shop; channelId: string }
  | { ok: false; reason: 'invalid_key' | 'shop_not_found' }

const DEFAULT_TTL_MS = 30_000
const MAX_ENTRIES = 2_000

let overrideTtlMs: number | null = null

interface CacheEntry {
  value: CachedStorefrontResolution
  expiresAt: number
}

const lru = new Map<string, CacheEntry>()

function activeTtlMs(): number {
  if (overrideTtlMs !== null) return overrideTtlMs
  if (process.env.DATABASE_URL?.startsWith('pglite:')) return 0
  return DEFAULT_TTL_MS
}

export function configureResolutionCacheForTests(opts: { ttlMs: number | null }) {
  overrideTtlMs = opts.ttlMs
  lru.clear()
}

export function getCachedStorefrontResolution(cacheKey: string, now = Date.now()): CachedStorefrontResolution | null {
  const ttl = activeTtlMs()
  if (ttl <= 0) return null
  const found = lru.get(cacheKey)
  if (!found) return null
  if (found.expiresAt <= now) {
    lru.delete(cacheKey)
    return null
  }
  // Refresh LRU order
  lru.delete(cacheKey)
  lru.set(cacheKey, found)
  return found.value
}

export function setCachedStorefrontResolution(
  cacheKey: string,
  value: CachedStorefrontResolution,
  now = Date.now(),
): void {
  const ttl = activeTtlMs()
  if (ttl <= 0) return
  if (lru.has(cacheKey)) lru.delete(cacheKey)
  lru.set(cacheKey, { value, expiresAt: now + ttl })
  if (lru.size > MAX_ENTRIES) {
    const oldest = lru.keys().next().value
    if (oldest !== undefined) lru.delete(oldest)
  }
}

export function invalidateStorefrontResolutionCache(): void {
  lru.clear()
}
