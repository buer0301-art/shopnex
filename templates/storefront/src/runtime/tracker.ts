import type {
  AnalyticsConsent,
  CartAnalyticsContext,
  ClientAnalyticsEvent,
  PublicTracking,
} from '@shopnex/storefront-sdk/analytics'
import { analyticsPath, cleanAnalyticsText } from '@shopnex/storefront-sdk/analytics-runtime'
import { CART_KEY, storefrontBrowserConfig, type CartChange } from '@shopnex/storefront-sdk/cart'
import { ANALYTICS_CONTEXT_HEADER, API_BASE_PATH, PUBLISHABLE_KEY_HEADER } from '@shopnex/storefront-sdk/constants'
import { pixelAmount, trackStorefrontPixel } from '@shopnex/storefront-sdk/pixels'
import type { Consent } from './consent'

type PageContext = {
  tracking: PublicTracking
  currency: string
  pageType: string
  product: { id: string; handle: string; price: { amountMinor: number; currencyCode: string } } | null
  collection: string | null
  search: { query: string; results: number } | null
}
type Touch = Pick<CartAnalyticsContext, 'referrerHost' | 'utmSource' | 'utmMedium' | 'utmCampaign'>
type PageEvent = Omit<ClientAnalyticsEvent, 'visitorId' | 'sessionId' | 'deviceType'>
const OPT_OUT = 'shopnex_analytics_optout'
const VISITOR = 'shopnex_vid'
const SESSION = 'shopnex_sid'
const LAST_SEEN = 'shopnex_sid_ts'
const ATTRIBUTION = 'shopnex_sid_touch'
const CART_SYNCED = 'shopnex_cart_synced'
const SESSION_MS = 30 * 60 * 1000
const NONE: Consent = { analytics: false, marketing: false }
const ALL: Consent = { analytics: true, marketing: true }

function storageGet(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function storageSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // The page still works and keeps its identity in memory while open.
  }
}

const uuid = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-')
}

function firstTouch(url: URL): Touch {
  let referrerHost: string | null = null
  try {
    const referrer = new URL(document.referrer)
    if (referrer.origin !== url.origin) referrerHost = referrer.hostname
  } catch {
    // Direct visits have no referrer.
  }
  return {
    referrerHost,
    utmSource: cleanAnalyticsText(url.searchParams.get('utm_source')),
    utmMedium: cleanAnalyticsText(url.searchParams.get('utm_medium')),
    utmCampaign: cleanAnalyticsText(url.searchParams.get('utm_campaign')),
  }
}

function startTracker() {
  const url = new URL(location.href)
  if (url.searchParams.has('shopnex_preview')) return
  const raw = document.getElementById('shopnex-page-context')?.textContent
  if (!raw) return
  const page = JSON.parse(raw) as PageContext
  const { baseUrl, publishableKey } = storefrontBrowserConfig()
  const api = baseUrl.replace(/\/$/, '') + API_BASE_PATH
  const key = publishableKey ? { [PUBLISHABLE_KEY_HEADER]: publishableKey } : undefined
  let rememberedCart = storageGet(CART_KEY)
  function sessionSyncGet() {
    try {
      return sessionStorage.getItem(CART_SYNCED)
    } catch {
      return null
    }
  }
  function sessionSyncSet(value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem(CART_SYNCED)
      else sessionStorage.setItem(CART_SYNCED, value)
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  }
  async function syncCart(header: string, cart = storageGet(CART_KEY) ?? rememberedCart, fingerprint?: string) {
    if (!cart) return
    if (header === 'revoke') sessionSyncSet(null)
    try {
      await fetch(api + '/storefront/carts/' + encodeURIComponent(cart) + '/analytics-context', {
        method: 'PUT',
        keepalive: true,
        headers: { ...key, [ANALYTICS_CONTEXT_HEADER]: header },
      })
      if (fingerprint) sessionSyncSet(fingerprint)
    } catch {
      // Tracking must not interrupt shopping.
    }
  }

  const optout = url.searchParams.get('_sn_optout')
  if (optout === '0' || optout === '1') {
    storageSet(OPT_OUT, optout === '1' ? '1' : null)
    url.searchParams.delete('_sn_optout')
    history.replaceState(history.state, '', url)
    if (optout === '1') {
      void syncCart('revoke')
      return
    }
  }
  if (storageGet(OPT_OUT) === '1' || /bot|crawler|spider|headless|lighthouse|prerender/i.test(navigator.userAgent))
    return

  const { tracking } = page
  const deviceType = /iPad|tablet|Android(?!.*Mobile)/i.test(navigator.userAgent)
    ? 'tablet'
    : /Mobile|iPhone|iPod|Android/i.test(navigator.userAgent)
      ? 'mobile'
      : 'desktop'
  const path = analyticsPath(url.pathname)
  let consent: AnalyticsConsent =
    window.shopnexConsent?.get() ??
    (document.querySelector('meta[name="shopnex-consent"][content="banner"]') ? NONE : ALL)
  let visitorId = ''
  let sessionId = ''
  let lastSeen = 0
  let touch: Touch = {}

  function identity(): CartAnalyticsContext {
    const now = Date.now()
    visitorId = storageGet(VISITOR) || visitorId || uuid()
    storageSet(VISITOR, visitorId)
    const stored = storageGet(SESSION)
    const seen = Number(storageGet(LAST_SEEN)) || lastSeen
    if (now - seen < SESSION_MS && (stored || sessionId)) {
      sessionId = stored || sessionId
      const serialized = storageGet(ATTRIBUTION)
      if (serialized) {
        try {
          touch = JSON.parse(serialized) as Touch
        } catch {
          touch = firstTouch(url)
        }
      }
    } else {
      sessionId = uuid()
      touch = firstTouch(url)
      storageSet(ATTRIBUTION, JSON.stringify(touch))
    }
    lastSeen = now
    storageSet(SESSION, sessionId)
    storageSet(LAST_SEEN, String(now))
    return { visitorId, sessionId, deviceType, consent, updatedAt: now, ...touch }
  }

  window.__shopnexAnalyticsHeader = () => {
    if (storageGet(OPT_OUT) === '1') return 'revoke'
    const allowAnalytics = consent.analytics && (tracking.firstPartyEnabled || Boolean(tracking.ga4MeasurementId))
    const allowMarketing = consent.marketing && Boolean(tracking.metaPixelId || tracking.tiktokPixelId)
    if (!allowAnalytics && !allowMarketing) return null
    const payload: CartAnalyticsContext = consent.analytics
      ? identity()
      : {
          visitorId: 'marketing-only',
          sessionId: 'marketing-only',
          deviceType,
          consent,
          updatedAt: Date.now(),
        }
    const bytes = new TextEncoder().encode(JSON.stringify(payload))
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  }

  const queue: ClientAnalyticsEvent[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!consent.analytics || storageGet(OPT_OUT) === '1') {
      queue.length = 0
      return
    }
    while (queue.length) {
      const events = queue.splice(0, 20)
      void fetch(api + '/storefront/analytics/events', {
        method: 'POST',
        keepalive: true,
        headers: { ...key, 'content-type': 'application/json' },
        body: JSON.stringify({ events }),
      }).catch(() => {})
    }
  }
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
  function record(event: PageEvent, firstParty = true, pixelConsent = consent) {
    if (storageGet(OPT_OUT) === '1') {
      void syncCart('revoke')
      return
    }
    if (firstParty && tracking.firstPartyEnabled && consent.analytics) {
      const context = identity()
      queue.push({
        ...event,
        eventId: uuid(),
        occurredAt: new Date().toISOString(),
        visitorId: context.visitorId,
        sessionId: context.sessionId,
        deviceType: context.deviceType,
        referrerHost: context.referrerHost ?? undefined,
        utmSource: context.utmSource ?? undefined,
        utmMedium: context.utmMedium ?? undefined,
        utmCampaign: context.utmCampaign ?? undefined,
      })
      if (queue.length === 20) flush()
      else timer ??= setTimeout(flush, 180)
    }
    if (event.eventType === 'view_collection') return
    const value =
      event.valueCents !== undefined && event.currency ? pixelAmount(event.valueCents, event.currency) : undefined
    trackStorefrontPixel(tracking, pixelConsent, {
      name: event.eventType,
      pageLocation: url.origin + path,
      currency: event.currency,
      value,
      search: event.searchQuery,
      items: event.productId ? [{ id: event.productId, quantity: event.quantity }] : undefined,
    })
  }

  const pageBase = { path, pageType: page.pageType, currency: page.currency }
  function recordPage(firstParty: boolean, allowed: Consent) {
    record({ ...pageBase, eventType: 'page_view' }, firstParty, allowed)
    if (page.product)
      record(
        {
          ...pageBase,
          eventType: 'view_item',
          productId: page.product.id,
          productHandle: page.product.handle,
          valueCents: page.product.price.amountMinor,
          currency: page.product.price.currencyCode,
        },
        firstParty,
        allowed,
      )
    if (page.collection) record({ ...pageBase, eventType: 'view_collection' }, firstParty, allowed)
    if (page.search)
      record(
        {
          ...pageBase,
          eventType: 'search',
          searchQuery: page.search.query,
          searchResults: page.search.results,
        },
        firstParty,
        allowed,
      )
    flush()
  }

  function syncActiveCart(force = false) {
    // An old cart can be checked out from a new session without changing a line.
    // Skip redundant PUT writes on every page navigation when the session and consent fingerprint have not changed.
    const cart = storageGet(CART_KEY) ?? rememberedCart
    if (!cart) return undefined
    const header = window.__shopnexAnalyticsHeader?.()
    if (!header) return undefined
    const fingerprint = `${cart}:${visitorId}:${sessionId}:${String(consent.analytics)}:${String(consent.marketing)}`
    if (!force && header !== 'revoke' && sessionSyncGet() === fingerprint) return undefined
    return syncCart(header, cart, header === 'revoke' ? undefined : fingerprint)
  }

  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!link || (link.target && link.target !== '_self')) return
    const cart = storageGet(CART_KEY) ?? rememberedCart
    if (!cart || new URL(link.href).pathname !== '/checkout/' + encodeURIComponent(cart)) return
    const sync = syncActiveCart(true)
    if (!sync) return
    event.preventDefault()
    let timeout: ReturnType<typeof setTimeout>
    void Promise.race([
      sync,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, 300)
      }),
    ]).finally(() => {
      clearTimeout(timeout)
      location.assign(link.href)
    })
  })

  window.addEventListener('shopnex:cart-change', (event) => {
    rememberedCart = storageGet(CART_KEY) ?? rememberedCart
    const { eventType, line, quantity } = (event as CustomEvent<CartChange>).detail
    const { amountMinor, currencyCode } = line.cost.amountPerQuantity
    record({
      ...pageBase,
      eventType,
      quantity,
      productId: line.merchandise.product.id,
      productHandle: line.merchandise.product.handle,
      variantId: line.merchandise.id,
      valueCents: amountMinor * quantity,
      currency: currencyCode,
    })
  })

  function updateConsent(next: Consent) {
    const before = consent
    consent = next
    if (before.analytics && !next.analytics) {
      queue.length = 0
      clearTimeout(timer)
      timer = undefined
      for (const key of [VISITOR, SESSION, LAST_SEEN, ATTRIBUTION]) storageSet(key, null)
      visitorId = sessionId = ''
      lastSeen = 0
      touch = {}
      const keepMarketing = next.marketing && (tracking.metaPixelId || tracking.tiktokPixelId)
      if (keepMarketing) void syncActiveCart(true)
      else void syncCart('revoke')
      return
    }
    const added = { analytics: !before.analytics && next.analytics, marketing: !before.marketing && next.marketing }
    if (added.analytics || added.marketing) recordPage(added.analytics, added)
    if ((next.analytics || next.marketing) && (added.analytics || added.marketing || before.marketing !== next.marketing))
      void syncActiveCart(true)
    else if (before.marketing && !next.marketing) void syncCart('revoke')
  }

  document.addEventListener('shopnex:consent', (event) => updateConsent((event as CustomEvent<Consent>).detail))
  window.addEventListener('storage', (event) => {
    if (event.key === OPT_OUT && event.newValue === '1') {
      queue.length = 0
      void syncCart('revoke')
    }
    if (event.key === 'shopnex_consent' && window.shopnexConsent) updateConsent(window.shopnexConsent.get())
  })
  recordPage(true, consent)
  syncActiveCart()
}

startTracker()
