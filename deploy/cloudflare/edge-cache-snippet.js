// Cloudflare Snippet (Free on Pro / Business plans, 0 request fees)
// Deploy in Cloudflare Dashboard → Rules → Snippets (match all incoming requests).
//
// Responsibilities:
// 1. Bypasses edge cache for admin, API, checkout, customer account and theme preview requests.
// 2. Strips noisy ad-tracking query parameters (utm_*, fbclid, gclid, etc.) to prevent cache fragmentation.
// 3. Incorporates `Host` + `shopnex_language` + `shopnex_country` cookies into a normalized Edge Cache Key
//    so multi-tenant & multi-language storefronts achieve 90%+ global hit rates without cross-language leaks.

const BYPASS_PREFIX = /^\/(admin|api|checkout|_serverFn|account|unsubscribe)(\/|$)/
const TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'ttclid',
  'msclkid',
  '_gl',
]

function readCookie(cookieHeader, name) {
  if (!cookieHeader) return ''
  const parts = cookieHeader.split(';')
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim()
    if (part.startsWith(name + '=')) {
      const val = part.slice(name.length + 1).trim()
      return /^[A-Za-z0-9-]{2,16}$/.test(val) ? val : ''
    }
  }
  return ''
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return fetch(request)
    }

    const url = new URL(request.url)
    if (BYPASS_PREFIX.test(url.pathname) || url.searchParams.has('shopnex_preview')) {
      return fetch(request)
    }

    // Static fingerprinted assets use standard URL caching as-is
    if (url.pathname.startsWith('/shopnex/assets/') || url.pathname.startsWith('/_astro/')) {
      return fetch(request)
    }

    const cacheUrl = new URL(url.href)
    for (const param of TRACKING_PARAMS) {
      cacheUrl.searchParams.delete(param)
    }
    cacheUrl.searchParams.sort()

    const cookie = request.headers.get('cookie') || ''
    const lang = readCookie(cookie, 'shopnex_language')
    const country = readCookie(cookie, 'shopnex_country')
    if (lang) cacheUrl.searchParams.set('__snx_lang', lang.toLowerCase())
    if (country) cacheUrl.searchParams.set('__snx_country', country.toUpperCase())

    return fetch(request, {
      cf: {
        cacheEverything: true,
        cacheKey: cacheUrl.toString(),
      },
    })
  },
}
