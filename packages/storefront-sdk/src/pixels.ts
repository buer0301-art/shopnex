import type { AnalyticsConsent, PublicTracking } from './analytics'
import { GA4_ID_PATTERN, META_ID_PATTERN, TIKTOK_ID_PATTERN } from './analytics-runtime'
import { moneyAmount } from './money'

type PixelName =
  'page_view' | 'view_item' | 'search' | 'add_to_cart' | 'remove_from_cart' | 'begin_checkout' | 'purchase'
type PixelItem = { id: string; quantity?: number; price?: number }
type PixelData = {
  name: PixelName
  pageLocation: string
  currency?: string
  value?: number
  search?: string
  orderId?: string
  items?: PixelItem[]
}
type PixelIds = { ga4: string | null; meta: string | null; tiktok: string | null }

type Facebook = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void
  queue?: unknown[][]
  push?: Facebook
  loaded?: boolean
  version?: string
}
type TikTok = unknown[][] & {
  page?: () => void
  track?: (...args: unknown[]) => void
  load?: (id: string) => void
  methods?: string[]
  setAndDefer?: (target: TikTok, method: string) => void
  instance?: (id: string) => TikTok
  _i?: Record<string, TikTok & { _u?: string }>
  _t?: Record<string, number>
  _o?: Record<string, object>
}
type PixelWindow = Window & {
  dataLayer?: unknown[]
  gtag?: (...args: unknown[]) => void
  fbq?: Facebook
  _fbq?: Facebook
  ttq?: TikTok
  TiktokAnalyticsObject?: string
  __shopnexPixelIds?: Set<string>
}

/** Keep the runner self-contained so the checkout can run it in a sandbox without access to its URL or buyer data. */
function runPixels(ids: PixelIds, event: PixelData) {
  const w = window as PixelWindow
  const loaded = (w.__shopnexPixelIds ??= new Set())
  // Object methods keep the function source independent of transpiler name helpers.
  const scripts = {
    load(src: string) {
      const tag = document.createElement('script')
      tag.async = true
      tag.referrerPolicy = 'no-referrer'
      tag.src = src
      document.head.append(tag)
    },
  }

  const { name, pageLocation, value, currency, items, orderId, search } = event
  const params = {
    ...(currency ? { currency } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(search ? { search_term: search } : {}),
    page_location: pageLocation,
  }
  if (ids.ga4) {
    w.dataLayer ??= []
    const gtag = (w.gtag ??= function () {
      // eslint-disable-next-line prefer-rest-params -- Google gtag.js consumes Arguments objects in dataLayer
      w.dataLayer!.push(arguments)
    })
    if (!loaded.has(ids.ga4)) {
      loaded.add(ids.ga4)
      gtag('js', new Date())
      gtag('config', ids.ga4, { send_page_view: false, page_location: pageLocation, page_referrer: '' })
      scripts.load('https://www.googletagmanager.com/gtag/js?id=' + ids.ga4)
    }
    gtag('event', name, {
      ...params,
      send_to: ids.ga4,
      ...(orderId ? { transaction_id: orderId } : {}),
      ...(items?.length ? { items: items.map(({ id, quantity, price }) => ({ item_id: id, quantity, price })) } : {}),
    })
  }

  const names: Record<PixelName, string | undefined> = {
    page_view: 'PageView',
    view_item: 'ViewContent',
    search: 'Search',
    add_to_cart: 'AddToCart',
    remove_from_cart: undefined,
    begin_checkout: 'InitiateCheckout',
    purchase: 'Purchase',
  }
  const mapped = names[name]
  if (ids.meta && mapped) {
    if (!w.fbq) {
      const methods = {
        fbq(...args: unknown[]) {
          if (w.fbq?.callMethod) w.fbq.callMethod(...args)
          else w.fbq?.queue?.push(args)
        },
      }
      const fbq: Facebook = methods.fbq
      fbq.queue = []
      fbq.push = fbq
      fbq.loaded = true
      fbq.version = '2.0'
      w.fbq = w._fbq = fbq
    }
    if (!loaded.has(ids.meta)) {
      loaded.add(ids.meta)
      w.fbq('set', 'autoConfig', false, ids.meta)
      w.fbq('init', ids.meta)
      scripts.load('https://connect.facebook.net/en_US/fbevents.js')
    }
    w.fbq(
      'track',
      mapped,
      {
        ...params,
        content_type: 'product',
        ...(search ? { search_string: search } : {}),
        ...(items?.length ? { content_ids: items.map((item) => item.id), contents: items } : {}),
      },
      orderId ? { eventID: orderId } : undefined,
    )
  }

  if (ids.tiktok && mapped) {
    const src = 'https://analytics.tiktok.com/i18n/pixel/events.js'
    w.TiktokAnalyticsObject = 'ttq'
    const ttq = (w.ttq ??= [] as unknown as TikTok)
    if (!ttq.load) {
      const methods = [
        'page',
        'track',
        'identify',
        'instances',
        'debug',
        'on',
        'off',
        'once',
        'ready',
        'alias',
        'group',
        'enableCookie',
        'disableCookie',
      ]
      ttq.methods = methods
      ttq.setAndDefer = (target, method) => {
        Object.assign(target, { [method]: (...args: unknown[]) => target.push([method, ...args]) })
      }
      ttq.instance = (id) => {
        const instance = ttq._i?.[id] ?? ([] as unknown as TikTok)
        for (const method of methods) ttq.setAndDefer!(instance, method)
        return instance
      }
      for (const method of methods) {
        if (!(method in ttq)) ttq.setAndDefer(ttq, method)
      }
      ttq.load = (id) => {
        ttq._i ??= {}
        ttq._t ??= {}
        ttq._o ??= {}
        const instance = [] as unknown as TikTok & { _u?: string }
        instance._u = src
        ttq._i[id] = instance
        ttq._t[id] = Date.now()
        ttq._o[id] = {}
        scripts.load(src + '?sdkid=' + id + '&lib=ttq')
      }
    }
    if (!loaded.has(ids.tiktok)) {
      loaded.add(ids.tiktok)
      ttq.load(ids.tiktok)
    }
    if (name === 'page_view') ttq.page?.()
    else
      ttq.track?.(
        name === 'purchase' ? 'CompletePayment' : mapped,
        {
          ...params,
          content_type: 'product',
          ...(search ? { query: search } : {}),
          ...(items?.length ? { contents: items.map(({ id, ...item }) => ({ ...item, content_id: id })) } : {}),
        },
        orderId ? { event_id: orderId } : undefined,
      )
  }
}

function allowedIds(tracking: PublicTracking, consent: AnalyticsConsent): PixelIds {
  return {
    ga4: consent.analytics && GA4_ID_PATTERN.test(tracking.ga4MeasurementId ?? '') ? tracking.ga4MeasurementId : null,
    meta: consent.marketing && META_ID_PATTERN.test(tracking.metaPixelId ?? '') ? tracking.metaPixelId : null,
    tiktok: consent.marketing && TIKTOK_ID_PATTERN.test(tracking.tiktokPixelId ?? '') ? tracking.tiktokPixelId : null,
  }
}

export function trackStorefrontPixel(tracking: PublicTracking, consent: AnalyticsConsent, event: PixelData) {
  runPixels(allowedIds(tracking, consent), event)
}

export const pixelAmount = (amountMinor: number, currencyCode: string) =>
  Number(moneyAmount({ amountMinor, currencyCode }))

const sentInPage = new Set<string>()
const TTL = 86_400_000

async function once(key: string, send: () => void) {
  const claim = () => {
    if (sentInPage.has(key)) return
    try {
      if (localStorage.getItem('shopnex_analytics_optout') === '1') return
      // Remove expired per-order entries so storage grows only with today's events.
      for (const name of Object.keys(localStorage)) {
        if (name.startsWith('shopnex_checkout_pixel:') && Number(localStorage.getItem(name)) <= Date.now()) {
          localStorage.removeItem(name)
        }
      }
      if (Number(localStorage.getItem(key)) > Date.now()) return
      localStorage.setItem(key, String(Date.now() + TTL))
    } catch {
      // The in-page guard still covers React rerenders if storage is blocked.
    }
    sentInPage.add(key)
    send()
  }
  if (navigator.locks) await navigator.locks.request(key, claim)
  else claim()
}

export type CheckoutPixelEvent = {
  /** Anonymous cart ID for checkout starts, order ID for sales. */
  id: string
  currency: string
  totalMinor: number
  items: { id: string; quantity: number; unitMinor: number }[]
} & ({ name: 'begin_checkout' } | { name: 'purchase'; financialStatus: string; cancelled: boolean })

export const PIXEL_FRAME_PATH = '/api/v1/storefront/pixel-frame'

/**
 * Minimal same-origin HTML frame for checkout pixels: shares first-party attribution cookies (_ga, _fbp, _ttp)
 * on the shop's real origin while isolating the `/checkout/{token}` URL and buyer form DOM from third-party SDKs.
 */
export function pixelFrameHtml() {
  return (
    '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Store tracking</title><script>(' +
    'function(run){' +
    'window.addEventListener("message",function(e){' +
    'if(e.origin!==location.origin||e.source!==window.parent||!e.data||e.data.type!=="shopnex:pixel")return;' +
    'run(e.data.ids,e.data.data);' +
    '});' +
    'if(window.parent&&window.parent!==window){' +
    'window.parent.postMessage({type:"shopnex:pixel-ready"},location.origin);' +
    '}' +
    '})(' +
    runPixels.toString() +
    ')</script>'
  )
}

type QueuedPixel = { ids: PixelIds; data: PixelData }
let pixelFrame: HTMLIFrameElement | null = null
let pixelFrameReady = false
const pendingCheckoutPixels: QueuedPixel[] = []

function flushPixelFrame() {
  if (!pixelFrameReady || !pixelFrame?.contentWindow) return
  while (pendingCheckoutPixels.length > 0) {
    const next = pendingCheckoutPixels.shift()!
    pixelFrame.contentWindow.postMessage({ type: 'shopnex:pixel', ids: next.ids, data: next.data }, location.origin)
  }
}

function sendToPixelFrame(payload: QueuedPixel) {
  pendingCheckoutPixels.push(payload)
  if (!pixelFrame || !pixelFrame.isConnected) {
    pixelFrameReady = false
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.title = 'Store tracking'
    frame.referrerPolicy = 'no-referrer'
    frame.sandbox.add('allow-scripts')
    frame.sandbox.add('allow-same-origin')
    frame.src = PIXEL_FRAME_PATH
    pixelFrame = frame
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onMessage = (event: MessageEvent) => {
        if (
          event.origin !== location.origin ||
          event.source !== frame.contentWindow ||
          (event.data as { type?: string } | null)?.type !== 'shopnex:pixel-ready'
        )
          return
        window.removeEventListener('message', onMessage)
        pixelFrameReady = true
        flushPixelFrame()
      }
      window.addEventListener('message', onMessage)
    }
    document.body.append(frame)
    return
  }
  flushPixelFrame()
}

export async function trackCheckoutPixel(
  tracking: PublicTracking,
  consent: AnalyticsConsent,
  event: CheckoutPixelEvent,
) {
  if (event.name === 'purchase' && (event.financialStatus !== 'paid' || event.cancelled)) return
  const ids = allowedIds(tracking, consent)
  if (!ids.ga4 && !ids.meta && !ids.tiktok) return
  const data: PixelData = {
    name: event.name,
    pageLocation: location.origin + '/checkout',
    currency: event.currency,
    value: pixelAmount(event.totalMinor, event.currency),
    orderId: event.name === 'purchase' ? event.id : undefined,
    items: event.items.map(({ id, quantity, unitMinor }) => ({
      id,
      quantity,
      price: pixelAmount(unitMinor, event.currency),
    })),
  }
  await once('shopnex_checkout_pixel:' + event.name + ':' + event.id, () => {
    sendToPixelFrame({ ids, data })
  })
}
