import type {
  ExtractedOption,
  ExtractedProduct,
  ExtractedVariant,
  PageKind,
} from '../../shared/types'
import type { PageBridgeSnapshot } from '../page-bridge'
import { extractGenericProduct, type ScannedListCard } from './generic'
import {
  cleanDescriptionHtml,
  dedupeImages,
  detectCurrency,
  normalizeHighResImageUrl,
  parsePriceNumber,
  toAbsoluteUrl,
} from './utils'

interface ShopifyJsonImage {
  id?: number
  src?: string
  alt?: string | null
  variant_ids?: number[]
}

interface ShopifyJsonOption {
  name?: string
  position?: number
  values?: string[]
}

interface ShopifyJsonVariant {
  id?: number
  title?: string
  sku?: string | null
  price?: string | number
  compare_at_price?: string | number | null
  inventory_quantity?: number
  option1?: string | null
  option2?: string | null
  option3?: string | null
  image_id?: number | null
  featured_image?: { src?: string } | null
}

interface ShopifyJsonProduct {
  title?: string
  body_html?: string | null
  vendor?: string
  product_type?: string
  tags?: string | string[]
  images?: ShopifyJsonImage[]
  options?: ShopifyJsonOption[]
  variants?: ShopifyJsonVariant[]
}

const PRODUCT_HANDLE_RE = /\/products\/([^/?#]+)/i

export function isShopifySite(url: URL, doc: Document, bridge?: PageBridgeSnapshot | null): boolean {
  if (url.hostname.endsWith('.myshopify.com')) return true
  if (bridge?.shopifyMeta?.isShopify) return true
  if (doc.querySelector('meta[name="shopify-digital-wallet"], meta[name="shopify-checkout-api-token"]')) {
    return true
  }
  if (doc.querySelector('link[href*="cdn.shopify.com"], script[src*="cdn.shopify.com"], script[src*="/cdn/shop/"]')) {
    return true
  }
  return false
}

export function detectShopifyPageKind(url: URL, doc: Document): PageKind {
  if (PRODUCT_HANDLE_RE.test(url.pathname)) return 'detail'
  if (/\/(collections|search)/i.test(url.pathname)) return 'list'
  if (doc.querySelectorAll('a[href*="/products/"]').length >= 2) return 'list'
  return 'unknown'
}

export function parseShopifyProductPayload(
  product: ShopifyJsonProduct,
  sourceUrl: string,
  isCentsPayload = false,
  currencyHint?: string,
): ExtractedProduct {
  const rawImages = product.images ?? []
  const imageById = new Map<number, string>()
  const variantImageMap = new Map<number, string>()

  for (const img of rawImages) {
    if (!img.src) continue
    const highRes = normalizeHighResImageUrl(img.src, 'shopify')
    if (typeof img.id === 'number') {
      imageById.set(img.id, highRes)
    }
    for (const vid of img.variant_ids ?? []) {
      variantImageMap.set(vid, highRes)
    }
  }

  const rawOptions = (product.options ?? []).filter(
    (opt) => opt.name && !(opt.name === 'Title' && opt.values?.length === 1 && opt.values[0] === 'Default Title'),
  )

  const options: ExtractedOption[] = rawOptions.map((opt) => ({
    name: (opt.name ?? 'Option').trim(),
    values: (opt.values ?? []).map((v) => v.trim()).filter(Boolean),
  }))

  const toAmount = (val: string | number | null | undefined): number | undefined => {
    if (val === null || val === undefined || val === '') return undefined
    if (isCentsPayload && typeof val === 'number') {
      return Math.round(val) / 100
    }
    const parsed = parsePriceNumber(val)
    return parsed ?? undefined
  }

  const variants: ExtractedVariant[] = []
  for (const v of product.variants ?? []) {
    const vPrice = toAmount(v.price) ?? 0
    const vCompare = toAmount(v.compare_at_price)
    const optRecord: Record<string, string> = {}
    const optSlots = [v.option1, v.option2, v.option3]
    options.forEach((opt, idx) => {
      const slotVal = optSlots[idx]?.trim()
      if (slotVal) {
        optRecord[opt.name] = slotVal
      }
    })

    const vImage =
      (v.featured_image?.src ? normalizeHighResImageUrl(v.featured_image.src, 'shopify') : undefined) ??
      (typeof v.image_id === 'number' ? imageById.get(v.image_id) : undefined) ??
      (typeof v.id === 'number' ? variantImageMap.get(v.id) : undefined)

    variants.push({
      sku: v.sku?.trim() || undefined,
      price: vPrice,
      compareAtPrice: vCompare && vCompare > vPrice ? vCompare : undefined,
      inventoryQuantity:
        typeof v.inventory_quantity === 'number' && v.inventory_quantity >= 0 ? v.inventory_quantity : undefined,
      imageUrl: vImage,
      options: optRecord,
    })
  }

  const isSingleDefault = options.length === 0 && variants.length <= 1
  const basePrice = variants[0]?.price ?? 0
  const baseCompare = variants[0]?.compareAtPrice

  const tags = Array.isArray(product.tags)
    ? product.tags.map((t) => t.trim()).filter(Boolean)
    : typeof product.tags === 'string'
      ? product.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : []

  const images = dedupeImages(
    rawImages
      .filter((i): i is ShopifyJsonImage & { src: string } => Boolean(i.src))
      .map((i) => ({ url: i.src, alt: i.alt ?? undefined })),
    sourceUrl,
    'shopify',
  )

  return {
    sourceUrl,
    sourcePlatform: 'shopify',
    title: product.title?.trim() || 'Shopify 商品',
    descriptionHtml: cleanDescriptionHtml(product.body_html ?? '', sourceUrl, 'shopify'),
    vendor: product.vendor?.trim() || undefined,
    productType: product.product_type?.trim() || undefined,
    currency: currencyHint,
    price: basePrice,
    compareAtPrice: baseCompare,
    images,
    options: isSingleDefault ? [] : options,
    variants: isSingleDefault ? [] : variants,
    tags,
  }
}

export async function fetchShopifyProductByUrl(
  productUrl: string,
  currencyHint?: string,
): Promise<ExtractedProduct | null> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(productUrl)
  } catch {
    return null
  }
  const match = PRODUCT_HANDLE_RE.exec(parsedUrl.pathname)
  if (!match?.[1]) return null
  const handle = decodeURIComponent(match[1]).replace(/\.(json|js)$/i, '')
  const origin = parsedUrl.origin

  // 1. Try standard `/products/<handle>.json`
  try {
    const res = await fetch(`${origin}/products/${encodeURIComponent(handle)}.json`, {
      headers: { accept: 'application/json' },
    })
    if (res.ok) {
      const json = (await res.json()) as { product?: ShopifyJsonProduct }
      if (json.product) {
        return parseShopifyProductPayload(json.product, `${origin}/products/${handle}`, false, currencyHint)
      }
    }
  } catch {
    // Fall through to .js endpoint
  }

  // 2. Fallback to `/products/<handle>.js` (prices in cents)
  try {
    const res = await fetch(`${origin}/products/${encodeURIComponent(handle)}.js`, {
      headers: { accept: 'application/json' },
    })
    if (res.ok) {
      const jsPayload = (await res.json()) as ShopifyJsonProduct & { description?: string }
      if (jsPayload.title) {
        return parseShopifyProductPayload(
          { ...jsPayload, body_html: jsPayload.body_html ?? jsPayload.description },
          `${origin}/products/${handle}`,
          true,
          currencyHint,
        )
      }
    }
  } catch {
    // Ignore
  }

  return null
}

export async function extractShopifyDetail(doc: Document, url: URL): Promise<ExtractedProduct> {
  const currencyMeta =
    doc.querySelector('meta[property="og:price:currency"], meta[property="product:price:currency"]')
      ?.getAttribute('content')
      ?.toUpperCase() ?? undefined

  const viaApi = await fetchShopifyProductByUrl(url.href, currencyMeta)
  if (viaApi) return viaApi

  return extractGenericProduct(doc, url, 'shopify')
}

export function scanShopifyListCards(doc: Document, url: URL): ScannedListCard[] {
  const baseUrl = url.href
  const anchors = doc.querySelectorAll('a[href*="/products/"]')
  const byHandle = new Map<string, { anchors: Element[]; canonicalUrl: string }>()

  for (const anchor of anchors) {
    // Skip navigation header/footer links when main content exists
    if (anchor.closest('header, footer, nav')) continue
    const abs = toAbsoluteUrl(anchor.getAttribute('href'), baseUrl)
    if (!abs) continue
    const parsed = new URL(abs)
    const match = PRODUCT_HANDLE_RE.exec(parsed.pathname)
    if (!match?.[1]) continue
    const handle = match[1].toLowerCase()
    const canonicalUrl = `${parsed.origin}/products/${match[1]}`
    const existing = byHandle.get(handle)
    if (existing) {
      existing.anchors.push(anchor)
    } else {
      byHandle.set(handle, { anchors: [anchor], canonicalUrl })
    }
  }

  const results: ScannedListCard[] = []
  for (const [handle, entry] of byHandle) {
    const firstAnchor = entry.anchors[0]!
    const card =
      firstAnchor.closest(
        'li, article, [class*="product-card" i], [class*="card-wrapper" i], [class*="grid__item" i], [class*="product-item" i]',
      ) ?? firstAnchor.parentElement

    const scope = card ?? firstAnchor
    const img = scope.querySelector('img')
    const rawImg =
      img?.getAttribute('data-src') ??
      img?.getAttribute('src') ??
      img?.getAttribute('srcset')?.split(',')[0]?.trim().split(/\s+/)[0]
    const absImg = toAbsoluteUrl(rawImg, baseUrl)

    const headingText =
      scope
        .querySelector('h2, h3, h4, [class*="card__heading" i], [class*="product-title" i], [class*="title" i]')
        ?.textContent?.trim() ||
      entry.anchors.map((a) => a.textContent?.trim() ?? '').find((t) => t.length > 2) ||
      img?.getAttribute('alt')?.trim() ||
      handle

    const priceEl = scope.querySelector('[class*="price-item--regular" i], [class*="price" i], .money')
    const priceText = priceEl?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    const price = parsePriceNumber(priceText)

    results.push({
      element: card ?? firstAnchor,
      item: {
        id: entry.canonicalUrl,
        url: entry.canonicalUrl,
        title: headingText.slice(0, 200),
        imageUrl: absImg ? normalizeHighResImageUrl(absImg, 'shopify') : null,
        priceText,
        price,
        currency: detectCurrency(priceText),
        sourcePlatform: 'shopify',
      },
    })
  }

  return results
}
