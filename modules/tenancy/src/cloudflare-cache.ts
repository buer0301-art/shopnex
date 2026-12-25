import { cloudflareCredentials, getCloudflareFetch } from './cloudflare-saas'
import { log } from './log'
import { mayHaveCloudflareCredentialsSync } from './platform-settings'

const CF_API_BASE = 'https://api.cloudflare.com/client/v4'
const MAX_TAGS_PER_BATCH = 100
const DEFAULT_DEBOUNCE_MS = 500

let debounceMs = DEFAULT_DEBOUNCE_MS
const pendingTags = new Set<string>()
let flushTimer: NodeJS.Timeout | null = null
let activeFlush: Promise<void> | null = null

export function setEdgeCacheDebounceForTests(ms: number) {
  debounceMs = ms
}

export function shopCacheTags(shopId: string) {
  return {
    shop: `shop-${shopId}`,
    theme: `theme-${shopId}`,
    catalog: `catalog-${shopId}`,
    content: `content-${shopId}`,
  }
}

async function sendPurgeBatch(
  tags: string[],
  creds: { zoneId: string; apiToken: string },
  retries = 1,
): Promise<void> {
  const url = `${CF_API_BASE}/zones/${encodeURIComponent(creds.zoneId)}/purge_cache`
  const res = await getCloudflareFetch()(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${creds.apiToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ tags }),
    signal: AbortSignal.timeout(8_000),
  })

  if (res.status === 429 && retries > 0) {
    const retryHeader = Number(res.headers.get('retry-after'))
    const waitMs = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(retryHeader * 1000, 2_000) : 500
    await new Promise((r) => setTimeout(r, waitMs))
    return sendPurgeBatch(tags, creds, retries - 1)
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    log.warn({ status: res.status, detail, count: tags.length }, 'Cloudflare Cache-Tag purge returned non-OK status')
  }
}

export async function flushEdgeCachePurges(): Promise<number> {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (activeFlush) {
    await activeFlush
  }
  if (pendingTags.size === 0) return 0

  const creds = await cloudflareCredentials()
  const tags = [...pendingTags]
  pendingTags.clear()
  if (!creds) return 0

  const run = (async () => {
    for (let i = 0; i < tags.length; i += MAX_TAGS_PER_BATCH) {
      const chunk = tags.slice(i, i + MAX_TAGS_PER_BATCH)
      try {
        await sendPurgeBatch(chunk, creds)
      } catch (err) {
        log.warn({ err, count: chunk.length }, 'failed to reach Cloudflare for Cache-Tag purge')
      }
    }
  })()

  activeFlush = run
  try {
    await run
  } finally {
    if (activeFlush === run) activeFlush = null
  }
  return tags.length
}

/**
 * Enqueues one or more Cache-Tags for debounced batch purging on Cloudflare's global edge.
 * No-op when `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_API_TOKEN` are not configured.
 */
export function purgeEdgeCacheTags(tags: readonly string[]): void {
  if (!mayHaveCloudflareCredentialsSync()) return
  let added = false
  for (const raw of tags) {
    const tag = raw.trim()
    if (tag) {
      pendingTags.add(tag)
      added = true
    }
  }
  if (!added || flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushEdgeCachePurges().catch((err) => log.warn({ err }, 'edge cache flush error'))
  }, debounceMs)
  flushTimer.unref?.()
}
