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

const AE_DOMAIN_RE = /(?:^|\.)aliexpress\.(?:com|us|ru|es|fr|pt|nl|it|pl|de|co\.kr|jp|com\.br)$/i
const AE_ITEM_RE = /\/item\/(\d+)\.html/i

export function isAliExpressSite(url: URL): boolean {
  return AE_DOMAIN_RE.test(url.hostname)
}

export function detectAliExpressPageKind(url: URL, doc: Document): PageKind {
  if (AE_ITEM_RE.test(url.pathname)) return 'detail'
  if (
    /\/(w\/wholesale|category|store|af)\b/i.test(url.pathname) ||
    doc.querySelectorAll('a[href*="/item/"]').length >= 2
  ) {
    return 'list'
  }
  return 'unknown'
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null
}

function findDeepKey(root: unknown, key: string, depth = 0): Record<string, unknown> | null {
  if (depth > 6 || !root || typeof root !== 'object') return null
  if (!Array.isArray(root)) {
    const obj = root as Record<string, unknown>
    if (key in obj && obj[key] !== undefined && obj[key] !== null) return obj
    for (const v of Object.values(obj)) {
      const hit = findDeepKey(v, key, depth + 1)
      if (hit) return hit
    }
  } else {
    for (const item of root) {
      const hit = findDeepKey(item, key, depth + 1)
      if (hit) return hit
    }
  }
  return null
}

interface AeSkuPropertyValue {
  propertyValueId?: number | string
  propertyValueIdLong?: number | string
  propertyValueDisplayName?: string
  propertyValueName?: string
  skuPropertyImagePath?: string
}

interface AeSkuProperty {
  skuPropertyId?: number | string
  skuPropertyName?: string
  skuPropertyValues?: AeSkuPropertyValue[]
}

interface AeSkuPriceEntry {
  skuIdStr?: string
  skuId?: string | number
  skuAttr?: string
  skuPropIds?: string
  skuVal?: {
    skuActivityAmount?: { value?: number | string; currency?: string }
    skuAmount?: { value?: number | string; currency?: string }
    actSkuCalPrice?: string | number
    skuCalPrice?: string | number
    availQuantity?: number
  }
}

function parseAliExpressSkuMatrix(
  state: unknown,
  fallbackPrice: number,
  baseUrl: string,
): { options: ExtractedOption[]; variants: ExtractedVariant[]; currency?: string; extraImages: string[] } {
  const propHolder = findDeepKey(state, 'productSKUPropertyList')
  const priceHolder = findDeepKey(state, 'skuPriceList')

  const rawProps = (
    Array.isArray(propHolder?.productSKUPropertyList) ? propHolder.productSKUPropertyList : []
  ) as AeSkuProperty[]
  const rawPrices = (Array.isArray(priceHolder?.skuPriceList) ? priceHolder.skuPriceList : []) as AeSkuPriceEntry[]

  if (rawProps.length === 0) {
    return { options: [], variants: [], extraImages: [] }
  }

  const options: ExtractedOption[] = []
  // valueId -> { optName, label, imageUrl }
  const valueById = new Map<string, { optName: string; label: string; imageUrl?: string }>()
  const extraImages: string[] = []

  for (const prop of rawProps) {
    const optName = prop.skuPropertyName?.trim()
    if (!optName || !Array.isArray(prop.skuPropertyValues)) continue
    const values: string[] = []
    const seenLabels = new Set<string>()
    for (const val of prop.skuPropertyValues) {
      let label = (val.propertyValueDisplayName ?? val.propertyValueName ?? '').trim()
      if (!label) continue
      if (seenLabels.has(label)) {
        label = `${label}-${String(val.propertyValueId ?? values.length + 1)}`
      }
      seenLabels.add(label)
      values.push(label)

      let imageUrl: string | undefined
      if (val.skuPropertyImagePath) {
        const abs = toAbsoluteUrl(val.skuPropertyImagePath, baseUrl)
        if (abs) {
          imageUrl = normalizeHighResImageUrl(abs, 'aliexpress')
          extraImages.push(imageUrl)
        }
      }

      const idKey = String(val.propertyValueIdLong ?? val.propertyValueId ?? '')
      if (idKey) {
        valueById.set(idKey, { optName, label, imageUrl })
      }
      if (val.propertyValueId !== undefined) {
        valueById.set(String(val.propertyValueId), { optName, label, imageUrl })
      }
    }
    if (values.length > 0) {
      options.push({ name: optName, values })
    }
  }

  const variants: ExtractedVariant[] = []
  let detectedCurrency: string | undefined

  for (const entry of rawPrices) {
    const propIds = (entry.skuPropIds ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const optMap: Record<string, string> = {}
    let variantImg: string | undefined

    for (const pid of propIds) {
      const meta = valueById.get(pid)
      if (meta) {
        optMap[meta.optName] = meta.label
        if (!variantImg && meta.imageUrl) variantImg = meta.imageUrl
      }
    }

    if (Object.keys(optMap).length === 0) continue

    const valObj = entry.skuVal
    const activeVal = valObj?.skuActivityAmount?.value ?? valObj?.actSkuCalPrice
    const origVal = valObj?.skuAmount?.value ?? valObj?.skuCalPrice
    if (!detectedCurrency) {
      detectedCurrency = valObj?.skuActivityAmount?.currency ?? valObj?.skuAmount?.currency
    }

    const price = parsePriceNumber(activeVal) ?? parsePriceNumber(origVal) ?? fallbackPrice
    const compareAt = parsePriceNumber(origVal) ?? undefined

    variants.push({
      sku: entry.skuIdStr ?? (entry.skuId !== undefined ? String(entry.skuId) : undefined),
      price,
      compareAtPrice: compareAt && compareAt > price ? compareAt : undefined,
      inventoryQuantity:
        typeof valObj?.availQuantity === 'number' && valObj.availQuantity >= 0 ? valObj.availQuantity : undefined,
      imageUrl: variantImg,
      options: optMap,
    })
  }

  return { options, variants, currency: detectedCurrency, extraImages }
}

export function extractAliExpressDetail(
  doc: Document,
  url: URL,
  bridge?: PageBridgeSnapshot | null,
): ExtractedProduct {
  const baseUrl = url.href
  const state = bridge?.aliexpress
  const genericFallback = extractGenericProduct(doc, url, 'aliexpress')

  // 1. Title
  const titleHolder = findDeepKey(state, 'subject')
  const stateTitle = typeof titleHolder?.subject === 'string' ? titleHolder.subject.trim() : ''
  const domTitle = doc.querySelector('[data-pl="product-title"], h1')?.textContent?.trim() ?? ''
  const title = stateTitle || domTitle || genericFallback.title

  // 2. Price & Currency
  const priceModuleHolder = findDeepKey(state, 'priceComponent') ?? findDeepKey(state, 'priceModule')
  const priceComp = asObj(priceModuleHolder?.priceComponent ?? priceModuleHolder?.priceModule)
  const actMin = asObj(priceComp?.discountPrice)?.minActivityAmount ?? asObj(priceComp?.minActivityAmount)
  const origMin = asObj(priceComp?.origPrice)?.minAmount ?? asObj(priceComp?.minAmount)

  const statePrice =
    parsePriceNumber(asObj(actMin)?.value as string | number | undefined) ??
    parsePriceNumber(asObj(origMin)?.value as string | number | undefined)
  const domPriceText =
    doc.querySelector('[class*="price--currentPriceText" i], [data-pl="product-price"], .product-price-value')
      ?.textContent ?? ''

  const basePrice = statePrice ?? parsePriceNumber(domPriceText) ?? genericFallback.price
  const baseCompare = parsePriceNumber(asObj(origMin)?.value as string | number | undefined) ?? undefined

  // 3. SKU matrix
  const skuParsed = parseAliExpressSkuMatrix(state, basePrice, baseUrl)

  const currency =
    skuParsed.currency ??
    (typeof asObj(actMin)?.currency === 'string' ? (asObj(actMin)!.currency as string) : undefined) ??
    detectCurrency(domPriceText) ??
    genericFallback.currency ??
    'USD'

  // 4. Images
  const rawImageCandidates: (string | { url: string; alt?: string })[] = []
  const imgListHolder = findDeepKey(state, 'imagePathList')
  if (Array.isArray(imgListHolder?.imagePathList)) {
    for (const u of imgListHolder.imagePathList) {
      if (typeof u === 'string') rawImageCandidates.push(u)
    }
  }
  for (const extra of skuParsed.extraImages) {
    rawImageCandidates.push(extra)
  }
  for (const img of doc.querySelectorAll('[class*="image-view" i] img, [class*="slider--img" i] img, img[src*="alicdn.com/kf/"]')) {
    if (img.closest('#product-description, [class*="description" i]')) continue
    const src = img.getAttribute('src') ?? img.getAttribute('data-src')
    if (src) rawImageCandidates.push({ url: src, alt: title })
  }
  for (const gImg of genericFallback.images) {
    rawImageCandidates.push(gImg)
  }

  const images = dedupeImages(rawImageCandidates, baseUrl, 'aliexpress')

  // 5. Vendor
  const storeHolder = findDeepKey(state, 'storeName')
  const vendor =
    (typeof storeHolder?.storeName === 'string' ? storeHolder.storeName.trim() : '') ||
    doc.querySelector('[data-pl="store-name"], [class*="store-detail--storeName" i]')?.textContent?.trim() ||
    genericFallback.vendor ||
    'AliExpress'

  // 6. Description HTML
  const descEl = doc.querySelector('#product-description, [data-pl="product-description"], .detail-desc-decorate-richtext')
  const descriptionHtml = descEl
    ? cleanDescriptionHtml(descEl.innerHTML, baseUrl, 'aliexpress')
    : genericFallback.descriptionHtml

  const effectivePrice =
    basePrice > 0
      ? basePrice
      : skuParsed.variants.length > 0
        ? Math.min(...skuParsed.variants.map((v) => v.price))
        : 0

  return {
    sourceUrl: baseUrl,
    sourcePlatform: 'aliexpress',
    title,
    descriptionHtml,
    vendor,
    currency,
    price: effectivePrice,
    compareAtPrice: baseCompare && baseCompare > effectivePrice ? baseCompare : undefined,
    images,
    options: skuParsed.options,
    variants: skuParsed.variants,
    tags: ['AliExpress'],
  }
}

export function scanAliExpressListCards(doc: Document, url: URL): ScannedListCard[] {
  const baseUrl = url.href
  const anchors = doc.querySelectorAll('a[href*="/item/"]')
  const seenItemIds = new Set<string>()
  const results: ScannedListCard[] = []

  for (const anchor of anchors) {
    const abs = toAbsoluteUrl(anchor.getAttribute('href'), baseUrl)
    if (!abs) continue
    const match = AE_ITEM_RE.exec(abs)
    if (!match?.[1]) continue
    const itemId = match[1]
    if (seenItemIds.has(itemId)) continue

    const parsed = new URL(abs)
    const canonicalUrl = `${parsed.origin}/item/${itemId}.html`
    const card =
      anchor.closest(
        '[class*="search-item-card" i], [class*="card--out-wrapper" i], [class*="product-snippet" i], [class*="list--gallery" i], li, article',
      ) ?? anchor.parentElement
    const scope = card ?? anchor

    const img = scope.querySelector('img')
    const rawImg = img?.getAttribute('src') ?? img?.getAttribute('data-src')
    const absImg = toAbsoluteUrl(rawImg, baseUrl)

    const title =
      scope.querySelector('h1, h2, h3, [class*="titleText" i], [title]')?.getAttribute('title')?.trim() ||
      scope.querySelector('h1, h2, h3, [class*="title" i]')?.textContent?.trim() ||
      img?.getAttribute('alt')?.trim() ||
      anchor.textContent?.trim() ||
      `AliExpress #${itemId}`

    const priceEl = scope.querySelector('[class*="price-sale" i], [class*="price" i]')
    const priceText = priceEl?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    const price = parsePriceNumber(priceText)

    seenItemIds.add(itemId)
    results.push({
      element: card ?? anchor,
      item: {
        id: canonicalUrl,
        url: canonicalUrl,
        title: title.slice(0, 200),
        imageUrl: absImg ? normalizeHighResImageUrl(absImg, 'aliexpress') : null,
        priceText,
        price,
        currency: detectCurrency(priceText, 'USD'),
        sourcePlatform: 'aliexpress',
      },
    })
  }

  return results
}
