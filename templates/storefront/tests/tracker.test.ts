import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { AnalyticsConsent, ClientAnalyticsEvent } from '@shopnex/storefront-sdk/analytics'

const bundle = (
  await build({
    entryPoints: [fileURLToPath(new URL('../src/runtime/tracker.ts', import.meta.url))],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  })
).outputFiles[0]!.text

function browser(
  path: string,
  options: {
    storage?: Map<string, string>
    search?: { query: string; results: number }
    consent?: AnalyticsConsent
  } = {},
) {
  const sent: { url: string; headers: Record<string, string>; keepalive: boolean; body?: string }[] = []
  const scripts: string[] = []
  const storage = options.storage ?? new Map()
  const currentURL = new URL(path, 'https://shop.example.test')
  const document = Object.assign(new EventTarget(), {
    referrer: 'https://example.test/blog',
    getElementById: () => ({
      textContent: JSON.stringify({
        tracking: {
          firstPartyEnabled: true,
          ga4MeasurementId: 'G-ABC12345',
          metaPixelId: '123456789012345',
          tiktokPixelId: 'ABCDEFGHIJ12345',
        },
        pageType: options.search ? 'search' : 'home',
        currency: 'USD',
        search: currentURL.searchParams.has('after') ? null : options.search,
      }),
    }),
    querySelector: (selector: string) =>
      selector.includes('shopnex-key') ? { content: 'demo-public-publishable-key' } : null,
    createElement: (tag: string) => ({ tag, src: '' }),
    head: { append: (tag: { src: string }) => scripts.push(tag.src) },
  })
  const window = Object.assign(new EventTarget(), {
    shopnexConsent: { get: () => options.consent ?? { analytics: true, marketing: false } },
  })
  runInNewContext(bundle, {
    window,
    document,
    URL,
    navigator: { userAgent: 'Mozilla/5.0' },
    location: currentURL,
    history: {
      replaceState: (_state: unknown, _empty: string, url: URL) => {
        currentURL.href = url.href
      },
    },
    crypto: webcrypto,
    TextEncoder,
    btoa,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    fetch: async (url: string, init: { headers: Record<string, string>; keepalive: boolean; body?: string }) => {
      sent.push({ url, ...init })
      return { ok: true }
    },
  })
  const events = (): ClientAnalyticsEvent[] =>
    sent.flatMap((request) =>
      request.body ? (JSON.parse(request.body) as { events: ClientAnalyticsEvent[] }).events : [],
    )
  return { document, events, scripts, storage, sent, currentURL }
}

test('analytics consent sends a zero-result search, and a subsequent page sends only page_view', () => {
  const first = browser('/search?q=shoes&utm_source=email', { search: { query: 'shoes', results: 0 } })
  assert.deepEqual(
    first.events().map((event) => event.eventType),
    ['page_view', 'search'],
  )
  assert.equal(first.events()[1]!.searchResults, 0)
  assert.equal(first.events()[1]!.path, '/search')
  assert.equal(first.scripts.length, 1)
  assert.equal(first.sent[0]!.keepalive, true)
  assert.equal(first.sent[0]!.headers['x-shopnex-key'], 'demo-public-publishable-key')
  const second = browser('/search?q=shoes&after=next', {
    storage: first.storage,
    search: { query: 'shoes', results: 0 },
  })
  assert.deepEqual(
    second.events().map((event) => event.eventType),
    ['page_view'],
  )
  assert.equal(second.events()[0]?.sessionId, first.events()[0]?.sessionId)
  assert.equal(second.events()[0]?.utmSource, 'email')
  first.storage.set('shopnex_sid_ts', String(Date.now() - 31 * 60_000))
  const nextSession = browser('/?utm_source=new', { storage: first.storage })
  assert.notEqual(nextSession.events()[0]?.sessionId, first.events()[0]?.sessionId)
  assert.equal(nextSession.events()[0]?.utmSource, 'new')
})

test('the tracker skips the preview, applies opt-out before the first page and revokes cart tracking on withdrawal', () => {
  const storage = new Map([['shopnex-cart', 'cart_demo']])
  const preview = browser('/?shopnex_preview=preview', { storage })
  assert.equal(preview.sent.length, 0)
  assert.equal(preview.scripts.length, 0)
  const excluded = browser('/?_sn_optout=1', { storage })
  assert.equal(excluded.storage.get('shopnex_analytics_optout'), '1')
  assert.equal(excluded.currentURL.searchParams.has('_sn_optout'), false)
  assert.deepEqual(excluded.events(), [])
  assert.equal(excluded.sent[0]?.headers['x-shopnex-analytics'], 'revoke')
  assert.equal(browser('/', { storage }).sent.length, 0)
  const resumed = browser('/?_sn_optout=0', { storage })
  assert.equal(resumed.storage.has('shopnex_analytics_optout'), false)
  assert.equal(resumed.currentURL.searchParams.has('_sn_optout'), false)
  assert.equal(resumed.events().length, 1)
  const before = resumed.sent.length
  resumed.document.dispatchEvent(new CustomEvent('shopnex:consent', { detail: { analytics: false, marketing: true } }))
  assert.equal(resumed.storage.has('shopnex_vid'), false)
  assert.equal(resumed.storage.has('shopnex_sid'), false)
  assert.equal(resumed.sent.length, before + 1)
  const marketingHeader = resumed.sent.at(-1)?.headers['x-shopnex-analytics']
  assert.ok(marketingHeader && marketingHeader !== 'revoke')
  const decoded = JSON.parse(Buffer.from(marketingHeader, 'base64url').toString('utf8')) as {
    visitorId: string
    sessionId: string
    consent: AnalyticsConsent
  }
  assert.deepEqual(
    [decoded.visitorId, decoded.sessionId, decoded.consent],
    ['marketing-only', 'marketing-only', { analytics: false, marketing: true }],
  )

  const afterMarketing = resumed.sent.length
  resumed.document.dispatchEvent(new CustomEvent('shopnex:consent', { detail: { analytics: false, marketing: false } }))
  assert.equal(resumed.storage.has('shopnex_vid'), false)
  assert.equal(resumed.sent.length, afterMarketing + 1)
  assert.equal(resumed.sent.at(-1)?.headers['x-shopnex-analytics'], 'revoke')
  assert.equal(resumed.sent.at(-1)?.keepalive, true)

  const marketingOnlyStorage = new Map([['shopnex-cart', 'cart_demo']])
  const marketingOnly = browser('/', {
    storage: marketingOnlyStorage,
    consent: { analytics: false, marketing: true },
  })
  assert.equal(marketingOnly.events().length, 0)
  assert.equal(marketingOnly.storage.has('shopnex_vid'), false)
  assert.equal(marketingOnly.storage.has('shopnex_sid'), false)
})
