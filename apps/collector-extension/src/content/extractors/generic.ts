import type {
  ExtractedListItem,
  ExtractedOption,
  ExtractedProduct,
  ExtractedVariant,
  PageKind,
  SourcePlatform,
} from '../../shared/types'
import {
  cleanDescriptionHtml,
  dedupeImages,
  detectCurrency,
  normalizeHighResImageUrl,
  parsePriceNumber,
  toAbsoluteUrl,
} from './utils'

export interface ScannedListCard {
  item: ExtractedListItem
  element: Element | null
}

function flattenJsonLdNodes(rawText: string): Record<string, unknown>[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return []
  }

  const nodes: Record<string, unknown>[] = []
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    const obj = node as Record<string, unknown>
    nodes.push(obj)
    if (Array.isArray(obj['@graph'])) {
      for (const child of obj['@graph']) visit(child)
    }
  }

  visit(parsed)
  return nodes
}

function hasSchemaType(node: Record<string, unknown>, expected: string): boolean {
  const rawType = node['@type']
  if (typeof rawType === 'string') {
    return rawType.toLowerCase().includes(expected.toLowerCase())
  }
  if (Array.isArray(rawType)) {
    return rawType.some((t) => typeof t === 'string' && t.toLowerCase().includes(expected.toLowerCase()))
  }
  return false
}

function extractImagesFromJsonLdField(field: unknown): string[] {
  if (!field) return []
  if (typeof field === 'string') return [field]
  if (Array.isArray(field)) {
    return field.flatMap((entry) => extractImagesFromJsonLdField(entry))
  }
  if (typeof field === 'object') {
    const obj = field as Record<string, unknown>
    const candidate = obj.url ?? obj.contentUrl ?? obj['@id']
    return typeof candidate === 'string' ? [candidate] : []
  }
  return []
}

function readMeta(doc: Document, keys: string[]): string | null {
  for (const key of keys) {
    const el =
      doc.querySelector(`meta[property="${key}"]`) ??
      doc.querySelector(`meta[name="${key}"]`) ??
      doc.querySelector(`meta[itemprop="${key}"]`)
    const content = el?.getAttribute('content')?.trim()
    if (content) return content
  }
  return null
}

interface ParsedOffersResult {
  price: number
  compareAtPrice?: number
  currency?: string
  variants: ExtractedVariant[]
  options: ExtractedOption[]
}

function parseJsonLdOffersAndVariants(
  productNode: Record<string, unknown>,
  baseUrl: string,
  platform: SourcePlatform,
): ParsedOffersResult {
  const rawOffers = productNode.offers
  const offerList: Record<string, unknown>[] = []

  if (Array.isArray(rawOffers)) {
    for (const item of rawOffers) {
      if (item && typeof item === 'object') offerList.push(item as Record<string, unknown>)
    }
  } else if (rawOffers && typeof rawOffers === 'object') {
    const offerObj = rawOffers as Record<string, unknown>
    if (Array.isArray(offerObj.offers)) {
      for (const sub of offerObj.offers) {
        if (sub && typeof sub === 'object') offerList.push(sub as Record<string, unknown>)
      }
    }
    offerList.push(offerObj)
  }

  let currency: string | undefined
  let basePrice: number | null = null

  for (const offer of offerList) {
    if (!currency && typeof offer.priceCurrency === 'string') {
      currency = offer.priceCurrency.toUpperCase()
    }
    const candidate = parsePriceNumber(
      (offer.price ?? offer.lowPrice ?? offer.highPrice) as string | number | undefined,
    )
    if (candidate !== null && (basePrice === null || (candidate > 0 && basePrice === 0))) {
      basePrice = candidate
    }
  }

  // Check Schema.org ProductGroup `hasVariant` or multi-offer variants
  const rawHasVariant = Array.isArray(productNode.hasVariant) ? productNode.hasVariant : []
  const variants: ExtractedVariant[] = []
  const seenValues = new Set<string>()

  if (rawHasVariant.length > 1) {
    for (const item of rawHasVariant) {
      if (!item || typeof item !== 'object') continue
      const vObj = item as Record<string, unknown>
      const vOffers = (Array.isArray(vObj.offers) ? vObj.offers[0] : vObj.offers) as Record<string, unknown> | undefined
      const vPrice = parsePriceNumber((vOffers?.price ?? basePrice ?? 0) as string | number) ?? 0
      const vName = (typeof vObj.name === 'string' ? vObj.name : typeof vObj.sku === 'string' ? vObj.sku : '').trim()
      if (!vName) continue
      const cleanVal = vName.slice(0, 60)
      if (seenValues.has(cleanVal)) continue
      seenValues.add(cleanVal)
      const imgs = extractImagesFromJsonLdField(vObj.image)
      const absImg = imgs[0] ? toAbsoluteUrl(imgs[0], baseUrl) : null
      variants.push({
        sku: typeof vObj.sku === 'string' ? vObj.sku : undefined,
        price: vPrice,
        imageUrl: absImg ? normalizeHighResImageUrl(absImg, platform) : undefined,
        options: { Variant: cleanVal },
      })
    }
  } else if (offerList.length > 1) {
    for (const offer of offerList) {
      if (hasSchemaType(offer, 'AggregateOffer')) continue
      const vPrice = parsePriceNumber(offer.price as string | number | undefined)
      const label = (typeof offer.name === 'string' ? offer.name : typeof offer.sku === 'string' ? offer.sku : '').trim()
      if (vPrice === null || !label) continue
      const cleanVal = label.slice(0, 60)
      if (seenValues.has(cleanVal)) continue
      seenValues.add(cleanVal)
      variants.push({
        sku: typeof offer.sku === 'string' ? offer.sku : undefined,
        price: vPrice,
        options: { Variant: cleanVal },
      })
    }
  }

  const options: ExtractedOption[] =
    variants.length > 0
      ? [{ name: 'Variant', values: variants.map((v) => v.options.Variant ?? '').filter(Boolean) }]
      : []

  return {
    price: basePrice ?? variants[0]?.price ?? 0,
    currency,
    variants,
    options,
  }
}

export function findJsonLdProducts(doc: Document): Record<string, unknown>[] {
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]')
  const found: Record<string, unknown>[] = []
  for (const script of scripts) {
    const nodes = flattenJsonLdNodes(script.textContent ?? '')
    for (const node of nodes) {
      if (hasSchemaType(node, 'Product')) {
        found.push(node)
      }
    }
  }
  return found
}

export function detectGenericPageKind(url: URL, doc: Document): PageKind {
  if (findJsonLdProducts(doc).length > 0) return 'detail'
  const ogType = readMeta(doc, ['og:type'])?.toLowerCase() ?? ''
  if (ogType.includes('product')) return 'detail'
  if (/\/(product|item|p|goods|dp)\//i.test(url.pathname)) return 'detail'

  const cards = scanGenericListCards(doc, url)
  if (cards.length >= 2) return 'list'

  const hasAddToCart = Boolean(
    doc.querySelector(
      'button[name="add"], [class*="add-to-cart" i], [id*="add-to-cart" i], form[action*="/cart" i]',
    ),
  )
  if (hasAddToCart && doc.querySelector('h1')) return 'detail'

  return 'unknown'
}

export function extractGenericProduct(
  doc: Document,
  url: URL,
  platform: SourcePlatform = 'generic',
): ExtractedProduct {
  const baseUrl = url.href
  const ldProducts = findJsonLdProducts(doc)
  const ld = ldProducts[0]

  // 1. Title
  const ldName = typeof ld?.name === 'string' ? ld.name.trim() : ''
  const ogTitle = readMeta(doc, ['og:title', 'twitter:title']) ?? ''
  const h1Text = doc.querySelector('h1')?.textContent?.trim() ?? ''
  const title = ldName || h1Text || ogTitle || doc.title.trim() || '未命名采集商品'

  // 2. Vendor / Brand
  let vendor: string | undefined
  if (ld?.brand) {
    if (typeof ld.brand === 'string') vendor = ld.brand.trim()
    else if (typeof ld.brand === 'object' && typeof (ld.brand as Record<string, unknown>).name === 'string') {
      vendor = ((ld.brand as Record<string, unknown>).name as string).trim()
    }
  }
  vendor ??= readMeta(doc, ['product:brand', 'og:site_name']) ?? undefined

  // 3. Price, Currency & Variants
  const ldOfferInfo = ld ? parseJsonLdOffersAndVariants(ld, baseUrl, platform) : null
  const metaPrice = parsePriceNumber(
    readMeta(doc, ['product:price:amount', 'og:price:amount', 'price']),
  )
  const domPriceEl = doc.querySelector(
    '[itemprop="price"], [data-product-price], [class*="product-price" i], [class*="price--main" i], .price',
  )
  const domPriceText = domPriceEl?.getAttribute('content') ?? domPriceEl?.textContent ?? ''
  const domPrice = parsePriceNumber(domPriceText)

  const price = ldOfferInfo?.price || metaPrice || domPrice || 0
  const currency =
    ldOfferInfo?.currency ??
    readMeta(doc, ['product:price:currency', 'og:price:currency', 'priceCurrency'])?.toUpperCase() ??
    detectCurrency(domPriceText)

  // 4. Images
  const rawImageCandidates: (string | { url: string; alt?: string })[] = []
  if (ld) {
    for (const imgUrl of extractImagesFromJsonLdField(ld.image)) {
      rawImageCandidates.push(imgUrl)
    }
  }
  const ogImg = readMeta(doc, ['og:image:secure_url', 'og:image', 'twitter:image'])
  if (ogImg) rawImageCandidates.push(ogImg)

  const galleryImgs = doc.querySelectorAll(
    '[class*="product" i] img, [class*="gallery" i] img, [id*="product" i] img, main img',
  )
  for (const img of galleryImgs) {
    const src =
      img.getAttribute('data-zoom-image') ??
      img.getAttribute('data-large_image') ??
      img.getAttribute('data-src') ??
      img.getAttribute('src')
    const width = Number.parseInt(img.getAttribute('width') ?? '0', 10)
    if (width > 0 && width < 100) continue
    if (src) {
      rawImageCandidates.push({ url: src, alt: img.getAttribute('alt') ?? undefined })
    }
  }

  const images = dedupeImages(rawImageCandidates, baseUrl, platform)

  // 5. Description HTML
  const domDescEl = doc.querySelector(
    '[itemprop="description"], .woocommerce-Tabs-panel--description, [class*="product-description" i], [class*="product__description" i], #description',
  )
  const rawDesc =
    domDescEl?.innerHTML?.trim() ||
    (typeof ld?.description === 'string' ? `<p>${ld.description}</p>` : '') ||
    (readMeta(doc, ['og:description', 'description'])
      ? `<p>${readMeta(doc, ['og:description', 'description'])!}</p>`
      : '')

  const descriptionHtml = cleanDescriptionHtml(rawDesc, baseUrl, platform)

  // 6. Category / Tags
  const productType =
    (typeof ld?.category === 'string' ? ld.category.trim() : undefined) ??
    readMeta(doc, ['product:category']) ??
    undefined

  return {
    sourceUrl: baseUrl,
    sourcePlatform: platform,
    title,
    descriptionHtml,
    vendor,
    productType,
    currency,
    price,
    compareAtPrice: ldOfferInfo?.compareAtPrice,
    images,
    options: ldOfferInfo?.options ?? [],
    variants: ldOfferInfo?.variants ?? [],
    tags: [],
  }
}

const PRICE_TEXT_PATTERN = /(?:US\s*\$|CA\s*\$|AU\s*\$|\$|¥|￥|€|£|USD|CNY|EUR|GBP)\s*\d+(?:[.,]\d+)?/i

export function scanGenericListCards(
  doc: Document,
  url: URL,
  platform: SourcePlatform = 'generic',
): ScannedListCard[] {
  const baseUrl = url.href
  const seenUrls = new Set<string>()
  const results: ScannedListCard[] = []

  // Strategy A: Heuristic product card containers in the DOM
  const cardSelectors = [
    'li.product',
    '[data-product-id]',
    '[class*="product-card" i]',
    '[class*="product-item" i]',
    '[class*="product_item" i]',
    '[class*="grid-product" i]',
    'article[class*="product" i]',
  ]

  const candidateCards = doc.querySelectorAll(cardSelectors.join(', '))
  for (const card of candidateCards) {
    const anchor = card.querySelector('a[href]')
    const rawHref = anchor?.getAttribute('href')
    const absUrl = toAbsoluteUrl(rawHref, baseUrl)
    if (!absUrl || absUrl === baseUrl) continue

    const cleanUrl = absUrl.split('#')[0] ?? absUrl
    if (seenUrls.has(cleanUrl)) continue

    const img = card.querySelector('img')
    const rawImg =
      img?.getAttribute('data-src') ??
      img?.getAttribute('data-lazy-src') ??
      img?.getAttribute('src')
    const absImg = toAbsoluteUrl(rawImg, baseUrl)

    const heading =
      card.querySelector('h2, h3, h4, [class*="title" i], [class*="name" i]')?.textContent?.trim() ??
      img?.getAttribute('alt')?.trim() ??
      anchor?.textContent?.trim() ??
      ''
    if (!heading || heading.length < 2) continue

    const priceMatch = PRICE_TEXT_PATTERN.exec(card.textContent ?? '')
    const priceText = priceMatch ? priceMatch[0].trim() : ''
    const price = parsePriceNumber(priceText)

    seenUrls.add(cleanUrl)
    results.push({
      element: card,
      item: {
        id: cleanUrl,
        url: cleanUrl,
        title: heading.slice(0, 200),
        imageUrl: absImg ? normalizeHighResImageUrl(absImg, platform) : null,
        priceText,
        price,
        currency: detectCurrency(priceText),
        sourcePlatform: platform,
      },
    })
  }

  if (results.length >= 2) {
    return results
  }

  // Strategy B: JSON-LD ItemList fallback
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]')
  for (const script of scripts) {
    const nodes = flattenJsonLdNodes(script.textContent ?? '')
    for (const node of nodes) {
      if (!hasSchemaType(node, 'ItemList') || !Array.isArray(node.itemListElement)) continue
      for (const elem of node.itemListElement) {
        if (!elem || typeof elem !== 'object') continue
        const entry = elem as Record<string, unknown>
        const inner = (entry.item && typeof entry.item === 'object' ? entry.item : entry) as Record<string, unknown>
        const itemUrl = toAbsoluteUrl(typeof inner.url === 'string' ? inner.url : null, baseUrl)
        if (!itemUrl || seenUrls.has(itemUrl)) continue
        const name = typeof inner.name === 'string' ? inner.name.trim() : ''
        if (!name) continue
        const imgs = extractImagesFromJsonLdField(inner.image)
        const absImg = imgs[0] ? toAbsoluteUrl(imgs[0], baseUrl) : null
        const matchingAnchor = doc.querySelector(`a[href*="${new URL(itemUrl).pathname}"]`)
        seenUrls.add(itemUrl)
        results.push({
          element: matchingAnchor?.closest('li, article, div') ?? matchingAnchor,
          item: {
            id: itemUrl,
            url: itemUrl,
            title: name,
            imageUrl: absImg ? normalizeHighResImageUrl(absImg, platform) : null,
            priceText: '',
            price: null,
            sourcePlatform: platform,
          },
        })
      }
    }
  }

  return results
}
