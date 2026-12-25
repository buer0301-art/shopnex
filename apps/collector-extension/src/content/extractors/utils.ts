import type { ExtractedImage, SourcePlatform } from '../../shared/types'

export function toAbsoluteUrl(raw: string | null | undefined, baseUrl: string): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('blob:')) {
    return null
  }
  try {
    const resolved = trimmed.startsWith('//') ? new URL(`https:${trimmed}`) : new URL(trimmed, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    return resolved.href
  } catch {
    return null
  }
}

/**
 * Strips CDN thumbnail suffixes so collected images are full-resolution originals.
 */
export function normalizeHighResImageUrl(rawUrl: string, platform?: SourcePlatform): string {
  let url = rawUrl.trim()
  if (url.startsWith('//')) {
    url = `https:${url}`
  }

  // Alibaba / 1688 / AliExpress (alicdn.com) thumbnail patterns:
  // e.g. https://cbu01.alicdn.com/img/ibank/.../123.60x60.jpg
  //      https://ae01.alicdn.com/kf/S123.jpg_220x220xz.jpg_.webp
  //      https://cbu01.alicdn.com/img/ibank/.../123.jpg_sum.jpg
  if (platform === '1688' || platform === 'aliexpress' || /alicdn\.com/i.test(url)) {
    url = url.replace(/_\.webp$/i, '')
    url = url.replace(/\.(?:jpg|jpeg|png)_\d+x\d+[^/]*$/i, (m) => m.split('_')[0] ?? m)
    url = url.replace(/\.\d+x\d+(?:xz|q\d+)?\.(jpg|jpeg|png|webp)$/i, '.$1')
    url = url.replace(/\.(?:summ|sum|search)\.(jpg|jpeg|png)$/i, '.$1')
    url = url.replace(/_\d+x\d+[^/]*\.(jpg|jpeg|png|webp)$/i, '.$1')
    return url
  }

  // Shopify CDN size tokens: product_300x300.jpg -> product.jpg, ?width=400 -> full width
  if (platform === 'shopify' || /cdn\.shopify\.com|\/cdn\/shop\//i.test(url)) {
    url = url.replace(
      /_(?:\d+x\d*|\d*x\d+|pico|icon|thumb|small|compact|medium|large|grande|master)(?:_crop_[a-z]+)?\.(jpg|jpeg|png|webp|gif)/i,
      '.$1',
    )
    try {
      const parsed = new URL(url)
      parsed.searchParams.delete('width')
      parsed.searchParams.delete('height')
      parsed.searchParams.delete('crop')
      return parsed.href
    } catch {
      return url
    }
  }

  return url
}

export function dedupeImages(
  urls: (string | { url: string; alt?: string })[],
  baseUrl: string,
  platform?: SourcePlatform,
): ExtractedImage[] {
  const seen = new Set<string>()
  const result: ExtractedImage[] = []
  for (const entry of urls) {
    const raw = typeof entry === 'string' ? entry : entry.url
    const alt = typeof entry === 'string' ? undefined : entry.alt
    const abs = toAbsoluteUrl(raw, baseUrl)
    if (!abs) continue
    const highRes = normalizeHighResImageUrl(abs, platform)
    // Skip tiny UI sprites / tracking pixels / SVG icons
    if (/\.svg(\?|$)/i.test(highRes) || /spacer|pixel|blank|loading|avatar|logo/i.test(highRes)) {
      continue
    }
    const dedupeKey = highRes.split('#')[0] ?? highRes
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    result.push({
      url: highRes,
      alt: alt?.trim() || undefined,
      selected: result.length < 20,
    })
  }
  return result
}

/**
 * Extracts the first numeric price value from localized currency strings
 * such as "US $12.80", "¥ 1,299.00", "€29,90", "$15.00 - $22.00".
 */
export function parsePriceNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : null
  }
  if (!raw) return null
  const text = String(raw).trim()
  if (!text) return null

  // Match first number group like 1,234.56 or 29,90 or 199
  const match = /\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+/.exec(text)
  if (!match) return null
  let numStr = match[0]

  // Distinguish European decimal comma (29,90) vs thousands separator (1,299.00 or 1,299)
  const hasDot = numStr.includes('.')
  const hasComma = numStr.includes(',')
  if (hasComma && !hasDot) {
    const parts = numStr.split(',')
    const last = parts[parts.length - 1] ?? ''
    if (parts.length === 2 && last.length <= 2) {
      numStr = numStr.replace(',', '.')
    } else {
      numStr = numStr.replace(/,/g, '')
    }
  } else if (hasComma && hasDot) {
    // Whichever appears last is the decimal separator
    if (numStr.lastIndexOf(',') > numStr.lastIndexOf('.')) {
      numStr = numStr.replace(/\./g, '').replace(',', '.')
    } else {
      numStr = numStr.replace(/,/g, '')
    }
  }

  const parsed = Number.parseFloat(numStr)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function detectCurrency(raw: string | null | undefined, fallback?: string): string | undefined {
  if (!raw) return fallback
  const upper = raw.toUpperCase()
  for (const code of ['USD', 'CNY', 'RMB', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'HKD', 'SGD', 'BRL', 'MXN']) {
    if (upper.includes(code)) return code === 'RMB' ? 'CNY' : code
  }
  if (raw.includes('¥') || raw.includes('￥') || raw.includes('元')) return 'CNY'
  if (raw.includes('€')) return 'EUR'
  if (raw.includes('£')) return 'GBP'
  if (raw.includes('$')) return 'USD'
  return fallback
}

/**
 * Cleans product description HTML while promoting lazy-loaded image attributes (`data-src`, `data-lazyload-src`)
 * to full-resolution `src` URLs so storefront buyers don't see blank placeholders.
 */
export function cleanDescriptionHtml(rawHtml: string, baseUrl: string, platform?: SourcePlatform): string {
  const trimmed = rawHtml.trim()
  if (!trimmed) return ''

  if (typeof DOMParser === 'undefined') {
    return trimmed
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .slice(0, 95_000)
  }

  const doc = new DOMParser().parseFromString(trimmed, 'text/html')
  for (const forbidden of doc.querySelectorAll('script, style, iframe, noscript, object, embed, form, button')) {
    forbidden.remove()
  }

  for (const img of doc.querySelectorAll('img')) {
    const lazySrc =
      img.getAttribute('data-lazyload-src') ??
      img.getAttribute('data-lazy-src') ??
      img.getAttribute('data-original') ??
      img.getAttribute('data-src') ??
      img.getAttribute('src')
    const abs = toAbsoluteUrl(lazySrc, baseUrl)
    if (!abs) {
      img.remove()
      continue
    }
    img.setAttribute('src', normalizeHighResImageUrl(abs, platform))
    img.removeAttribute('srcset')
    img.removeAttribute('loading')
  }

  for (const el of doc.body.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (attr.name.toLowerCase().startsWith('on')) {
        el.removeAttribute(attr.name)
      }
    }
  }

  return doc.body.innerHTML.trim().slice(0, 95_000)
}
