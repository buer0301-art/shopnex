import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { analyticsPath, cleanAnalyticsText } from '../src/analytics-runtime'
import { PIXEL_FRAME_PATH, pixelFrameHtml, trackCheckoutPixel, trackStorefrontPixel } from '../src/pixels'

const tracking = {
  firstPartyEnabled: true,
  ga4MeasurementId: 'G-ABC12345',
  metaPixelId: '123456789012345',
  tiktokPixelId: 'ABCDEFGHIJ12345',
}

function mockPage() {
  const requests: string[] = []
  const calls: { ga: unknown[][]; meta: unknown[][]; tiktok: unknown[][] } = { ga: [], meta: [], tiktok: [] }
  const window = {
    gtag: (...args: unknown[]) => calls.ga.push(args),
    fbq: (...args: unknown[]) => calls.meta.push(args),
    ttq: {
      page: () => calls.tiktok.push(['page']),
      track: (...args: unknown[]) => calls.tiktok.push(args),
      load: () => {},
    },
  }
  const document = {
    createElement: () => ({}),
    head: { append: ({ src }: { src: string }) => requests.push(src) },
  }
  return { requests, calls, window, document }
}

test('analytics-only consent fires GA4 without loading Meta or TikTok, and unchecked IDs are rejected', (t) => {
  const page = mockPage()
  replace(t, 'window', page.window)
  replace(t, 'document', page.document)
  trackStorefrontPixel(
    tracking,
    { analytics: true, marketing: false },
    {
      name: 'page_view',
      pageLocation: 'https://shop.example/products',
    },
  )
  assert.deepEqual(
    page.calls.ga.map((call) => call.slice(0, 2)),
    [
      ['js', page.calls.ga[0]?.[1]],
      ['config', tracking.ga4MeasurementId],
      ['event', 'page_view'],
    ],
  )
  assert.equal(page.calls.meta.length + page.calls.tiktok.length, 0)
  assert.deepEqual(page.requests, ['https://www.googletagmanager.com/gtag/js?id=' + tracking.ga4MeasurementId])
  trackStorefrontPixel(
    { ...tracking, metaPixelId: '<script>', tiktokPixelId: 'https://example.test' },
    { analytics: false, marketing: true },
    { name: 'page_view', pageLocation: 'https://shop.example/' },
  )
  assert.equal(page.calls.meta.length + page.calls.tiktok.length, 0)
})

function replace(t: { after: (callback: () => void) => void }, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  })
}

test('a purchase emits vendor mock events from a same-origin token-free frame exactly once across concurrent tabs and refresh', async (t) => {
  type PostedMessage = { payload: unknown; origin: string }
  const posted: PostedMessage[] = []
  const listeners: ((event: MessageEvent) => void)[] = []
  const frames: {
    src?: string
    referrerPolicy: string
    sandbox: Set<string>
    isConnected: boolean
    contentWindow: { postMessage: (payload: unknown, origin: string) => void }
  }[] = []
  const persisted: Record<string, string> = {}
  const localStorage = Object.assign(persisted, {
    getItem: (key: string) => persisted[key] ?? null,
    setItem: (key: string, value: string) => {
      persisted[key] = value
    },
    removeItem: (key: string) => {
      delete persisted[key]
    },
  })
  let lock = Promise.resolve()
  replace(t, 'navigator', { locks: { request: (_key: string, fn: () => void) => (lock = lock.then(fn)) } })
  replace(t, 'location', { origin: 'https://admin.example', href: 'https://admin.example/checkout/cart_demo_secret' })
  replace(t, 'localStorage', localStorage)
  replace(t, 'window', {
    addEventListener: (_type: string, fn: (event: MessageEvent) => void) => listeners.push(fn),
    removeEventListener: (_type: string, fn: (event: MessageEvent) => void) => {
      const idx = listeners.indexOf(fn)
      if (idx !== -1) listeners.splice(idx, 1)
    },
  })
  replace(t, 'document', {
    createElement: () => ({
      sandbox: new Set<string>(),
      isConnected: false,
      contentWindow: {
        postMessage: (payload: unknown, origin: string) => posted.push({ payload, origin }),
      },
    }),
    body: {
      append: (frame: (typeof frames)[number]) => {
        frame.isConnected = true
        frames.push(frame)
      },
    },
  })
  const event = {
    name: 'purchase' as const,
    financialStatus: 'paid',
    cancelled: false,
    id: 'order-demo',
    currency: 'JPY',
    totalMinor: 999,
    items: [{ id: 'demo-product', quantity: 1, unitMinor: 999 }],
  }
  const consent = { analytics: true, marketing: true }
  for (const financialStatus of ['pending', 'partially_paid', 'voided']) {
    await trackCheckoutPixel(tracking, consent, { ...event, financialStatus })
  }
  await trackCheckoutPixel(tracking, consent, { ...event, cancelled: true })
  assert.equal(frames.length, 0)
  const freshModule = await import('../src/pixels.ts?another-tab')
  await Promise.all([
    trackCheckoutPixel(tracking, consent, event),
    freshModule.trackCheckoutPixel(tracking, consent, event),
  ])
  const refreshed = await import('../src/pixels.ts?refresh')
  await refreshed.trackCheckoutPixel(tracking, consent, event)
  assert.equal(frames.length, 1)
  const [frame] = frames
  assert.equal(frame!.referrerPolicy, 'no-referrer')
  assert.equal(frame!.src, PIXEL_FRAME_PATH)
  assert.deepEqual([...frame!.sandbox], ['allow-scripts', 'allow-same-origin'])

  // Simulate the same-origin pixel frame booting and shaking hands with the parent checkout window.
  const page = mockPage()
  let frameHandler: ((event: { origin: string; source: unknown; data: unknown }) => void) | null = null
  const parentWindow = {}
  const frameHtml = pixelFrameHtml()
  assert.ok(!frameHtml.includes('cart_demo_secret'))
  const script = frameHtml.match(/<script>([\s\S]*)<\/script>/)![1]!
  const frameWindow = Object.assign(page.window, {
    parent: Object.assign(parentWindow, {
      postMessage: (data: unknown, origin: string) => {
        for (const listener of [...listeners]) {
          listener({ origin, source: frame!.contentWindow, data } as unknown as MessageEvent)
        }
      },
    }),
    addEventListener: (_type: string, fn: typeof frameHandler) => {
      frameHandler = fn
    },
  })
  runInNewContext(script, {
    window: frameWindow,
    document: page.document,
    location: { origin: 'https://admin.example', href: 'https://admin.example' + PIXEL_FRAME_PATH },
  })
  assert.equal(posted.length, 1)
  assert.ok(!JSON.stringify(posted[0]).includes('cart_demo_secret'))
  // Cross-origin messages to the frame must be ignored.
  frameHandler!({ origin: 'https://evil.example', source: parentWindow, data: posted[0]!.payload })
  assert.equal(page.calls.ga.length, 0)
  // Same-origin parent message executes all three vendor pixels with the sanitized /checkout location.
  frameHandler!({ origin: 'https://admin.example', source: parentWindow, data: posted[0]!.payload })

  const ga = page.calls.ga.find((call) => call[0] === 'event')
  const fb = page.calls.meta.find((call) => call[0] === 'track')
  assert.equal(ga?.[1], 'purchase')
  assert.equal(fb?.[1], 'Purchase')
  assert.equal(page.calls.tiktok[0]?.[0], 'CompletePayment')
  for (const params of [ga?.[2], fb?.[2], page.calls.tiktok[0]?.[1]]) {
    assert.ok(params && typeof params === 'object')
    assert.equal(Reflect.get(params, 'value'), 999)
    assert.equal(Reflect.get(params, 'page_location'), 'https://admin.example/checkout')
  }
  assert.equal(Reflect.get(fb?.[3] as object, 'eventID'), event.id)
  assert.equal(Reflect.get(page.calls.tiktok[0]?.[2] as object, 'event_id'), event.id)
  assert.equal(analyticsPath('/en/%63heckout/cart_demo_secret?email=demo@example.test'), '/checkout')
  assert.equal(cleanAnalyticsText('hello\u0007world'), null)
  assert.equal(cleanAnalyticsText('  Summer Sale  '), 'summer sale')
})
