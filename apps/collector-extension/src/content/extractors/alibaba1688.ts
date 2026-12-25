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
  normalizeHighResImageUrl,
  parsePriceNumber,
  toAbsoluteUrl,
} from './utils'

const OFFER_URL_RE = /(?:detail\.1688\.com\/offer\/|\/offer\/)(\d+)\.html/i

export function is1688Site(url: URL): boolean {
  return /(?:^|\.)1688\.com$/i.test(url.hostname)
}

export function detect1688PageKind(url: URL, doc: Document): PageKind {
  if (url.hostname.startsWith('detail.') || OFFER_URL_RE.test(url.href)) {
    return 'detail'
  }
  if (
    url.hostname.startsWith('s.') ||
    url.hostname.startsWith('show.') ||
    /offerlist|search|category/i.test(url.pathname) ||
    doc.querySelectorAll('a[href*="/offer/"]').length >= 2
  ) {
    return 'list'
  }
  return 'unknown'
}

interface AlibabaSkuPropValue {
  name?: string
  imageUrl?: string
}

interface AlibabaSkuProp {
  prop?: string
  value?: AlibabaSkuPropValue[]
}

interface AlibabaSkuInfo {
  specId?: string
  skuId?: string | number
  price?: string | number
  discountPrice?: string | number
  canBookCount?: number
  saleCount?: number
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null
}

/**
 * Recursively locates keys such as `skuModel`, `tempModel`, `images`, or `priceRange` inside
 * 1688's `__INIT_DATA` / `iDetailData` tree, staying resilient across minor page layout updates.
 */
function findNestedObjectWithKey(root: unknown, targetKey: string, depth = 0): Record<string, unknown> | null {
  if (depth > 5 || !root || typeof root !== 'object') return null
  if (!Array.isArray(root)) {
    const obj = root as Record<string, unknown>
    if (targetKey in obj && obj[targetKey] !== undefined && obj[targetKey] !== null) {
      return obj
    }
    for (const val of Object.values(obj)) {
      const hit = findNestedObjectWithKey(val, targetKey, depth + 1)
      if (hit) return hit
    }
  } else {
    for (const item of root) {
      const hit = findNestedObjectWithKey(item, targetKey, depth + 1)
      if (hit) return hit
    }
  }
  return null
}

function extractLowestTierPrice(root: unknown): number | null {
  const holder = findNestedObjectWithKey(root, 'priceRange')
  const range = holder?.priceRange
  if (Array.isArray(range) && range.length > 0) {
    const prices: number[] = []
    for (const tier of range) {
      if (Array.isArray(tier) && tier.length >= 2) {
        const p = parsePriceNumber(tier[1] as string | number)
        if (p !== null && p > 0) prices.push(p)
      }
    }
    if (prices.length > 0) return Math.min(...prices)
  }
  return null
}

function parse1688SkuMatrix(
  skuModelRaw: unknown,
  fallbackPrice: number,
  baseUrl: string,
): { options: ExtractedOption[]; variants: ExtractedVariant[] } {
  const skuModel = asObj(skuModelRaw)
  if (!skuModel) return { options: [], variants: [] }

  const skuProps = (Array.isArray(skuModel.skuProps) ? skuModel.skuProps : []) as AlibabaSkuProp[]
  const skuInfoMap = asObj(skuModel.skuInfoMap) as Record<string, AlibabaSkuInfo> | null
  if (skuProps.length === 0) return { options: [], variants: [] }

  const options: ExtractedOption[] = []
  const valueImageLookup = new Map<string, string>()

  for (const prop of skuProps) {
    const propName = prop.prop?.trim()
    if (!propName || !Array.isArray(prop.value)) continue
    const values: string[] = []
    for (const v of prop.value) {
      const vName = v.name?.trim()
      if (!vName) continue
      values.push(vName)
      if (v.imageUrl) {
        const abs = toAbsoluteUrl(v.imageUrl, baseUrl)
        if (abs) valueImageLookup.set(vName, normalizeHighResImageUrl(abs, '1688'))
      }
    }
    if (values.length > 0) {
      options.push({ name: propName, values })
    }
  }

  if (options.length === 0) return { options: [], variants: [] }

  const variants: ExtractedVariant[] = []
  if (skuInfoMap && Object.keys(skuInfoMap).length > 0) {
    for (const [comboKey, info] of Object.entries(skuInfoMap)) {
      // 1688 joins multi-prop keys with `&gt;` or `>`
      const parts = comboKey.split(/(?:&gt;|>)/).map((s) => s.trim())
      const optMap: Record<string, string> = {}
      let matchedImg: string | undefined
      options.forEach((opt, idx) => {
        const val = parts[idx] ?? opt.values[0]
        if (val) {
          optMap[opt.name] = val
          if (!matchedImg && valueImageLookup.has(val)) {
            matchedImg = valueImageLookup.get(val)
          }
        }
      })

      const vPrice =
        parsePriceNumber(info.discountPrice) ?? parsePriceNumber(info.price) ?? fallbackPrice
      variants.push({
        sku: info.skuId ? String(info.skuId) : info.specId,
        price: vPrice,
        inventoryQuantity:
          typeof info.canBookCount === 'number' && info.canBookCount >= 0 ? info.canBookCount : undefined,
        imageUrl: matchedImg,
        options: optMap,
      })
    }
  } else if (options.length === 1) {
    const onlyOpt = options[0]!
    for (const val of onlyOpt.values) {
      variants.push({
        price: fallbackPrice,
        imageUrl: valueImageLookup.get(val),
        options: { [onlyOpt.name]: val },
      })
    }
  }

  return { options, variants }
}

export function extract1688Detail(
  doc: Document,
  url: URL,
  bridge?: PageBridgeSnapshot | null,
): ExtractedProduct {
  const baseUrl = url.href
  const state = bridge?.alibaba1688

  // 1. Title from global state or DOM
  const tempHolder = findNestedObjectWithKey(state, 'tempModel')
  const tempModel = asObj(tempHolder?.tempModel)
  const stateTitle =
    (typeof tempModel?.offerTitle === 'string' ? tempModel.offerTitle.trim() : '') ||
    (typeof asObj(state?.globalData)?.offerTitle === 'string'
      ? (asObj(state?.globalData)!.offerTitle as string).trim()
      : '')

  const domTitle =
    doc.querySelector('.title-text, [class*="title-content" i] h1, .d-title, h1')?.textContent?.trim() ?? ''
  const title = stateTitle || domTitle || doc.title.replace(/\s*-\s*阿里巴巴.*$/, '').trim() || '1688 商品'

  // 2. Vendor / Supplier
  const vendor =
    (typeof tempModel?.companyName === 'string' ? tempModel.companyName.trim() : '') ||
    doc.querySelector('.company-name, [class*="shop-company-name" i]')?.textContent?.trim() ||
    '1688 供应商'

  // 3. Base Price (CNY)
  const stateTierPrice = extractLowestTierPrice(state)
  const domPriceText =
    doc.querySelector('.price-text, .price-num, [class*="price-info" i], .value.price-length-6')?.textContent ?? ''
  const basePrice = stateTierPrice ?? parsePriceNumber(domPriceText) ?? 0

  // 4. Images (state gallery + DOM carousel)
  const imageCandidates: (string | { url: string; alt?: string })[] = []
  const imagesHolder = findNestedObjectWithKey(state, 'images')
  if (Array.isArray(imagesHolder?.images)) {
    for (const entry of imagesHolder.images) {
      if (typeof entry === 'string') imageCandidates.push(entry)
      else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>
        const imgUrl = obj.fullPathImageURI ?? obj.imageURI ?? obj.originalImageURI ?? obj.url
        if (typeof imgUrl === 'string') imageCandidates.push(imgUrl)
      }
    }
  }

  const domGalleryImgs = doc.querySelectorAll(
    '.detail-gallery-img, .tab-trigger img, [class*="detail-gallery" i] img, img[src*="cbu01.alicdn.com/img/ibank"]',
  )
  for (const img of domGalleryImgs) {
    // Exclude description container images from main gallery
    if (img.closest('#detail, .desc-lazyload-container, [class*="detail-desc" i]')) continue
    const src = img.getAttribute('data-Lazy-Src') ?? img.getAttribute('data-src') ?? img.getAttribute('src')
    if (src) imageCandidates.push({ url: src, alt: title })
  }

  // 5. Multi-variant SKU matrix (state -> DOM fallback)
  const skuHolder = findNestedObjectWithKey(state, 'skuModel') ?? findNestedObjectWithKey(state, 'skuProps')
  const skuSource = skuHolder?.skuModel ?? (skuHolder?.skuProps ? skuHolder : null)
  let { options, variants } = parse1688SkuMatrix(skuSource, basePrice, baseUrl)

  if (options.length === 0) {
    // DOM SKU fallback when page globals are hydrated differently
    const domSkuItems = doc.querySelectorAll('.sku-item-wrapper, [class*="sku-item" i]')
    const domValues: string[] = []
    const domVariants: ExtractedVariant[] = []
    const seen = new Set<string>()
    for (const item of domSkuItems) {
      const name =
        item.querySelector('.sku-item-name, .name')?.textContent?.trim() ??
        item.getAttribute('title')?.trim() ??
        ''
      if (!name || seen.has(name)) continue
      seen.add(name)
      const itemPrice =
        parsePriceNumber(item.querySelector('.discountPrice-price, .price')?.textContent) ?? basePrice
      const rawThumb = item.querySelector('img')?.getAttribute('src')
      const absThumb = toAbsoluteUrl(rawThumb, baseUrl)
      const thumbUrl = absThumb ? normalizeHighResImageUrl(absThumb, '1688') : undefined
      if (thumbUrl) imageCandidates.push(thumbUrl)
      domValues.push(name)
      domVariants.push({
        price: itemPrice,
        imageUrl: thumbUrl,
        options: { 规格: name },
      })
    }
    if (domVariants.length > 0) {
      options = [{ name: '规格', values: domValues }]
      variants = domVariants
    }
  }

  // Also include variant images in gallery if main gallery was sparse
  for (const v of variants) {
    if (v.imageUrl) imageCandidates.push(v.imageUrl)
  }

  const images = dedupeImages(imageCandidates, baseUrl, '1688')

  // 6. Description HTML
  const descEl = doc.querySelector(
    '#detail, .desc-lazyload-container, .offer-description-content, [class*="detail-desc" i]',
  )
  const descriptionHtml = descEl
    ? cleanDescriptionHtml(descEl.innerHTML, baseUrl, '1688')
    : extractGenericProduct(doc, url, '1688').descriptionHtml

  const effectivePrice =
    basePrice > 0
      ? basePrice
      : variants.length > 0
        ? Math.min(...variants.map((v) => v.price))
        : 0

  return {
    sourceUrl: baseUrl,
    sourcePlatform: '1688',
    title,
    descriptionHtml,
    vendor,
    currency: 'CNY',
    price: effectivePrice,
    images,
    options,
    variants,
    tags: ['1688'],
  }
}

export function scan1688ListCards(doc: Document, url: URL): ScannedListCard[] {
  const baseUrl = url.href
  const anchors = doc.querySelectorAll('a[href*="/offer/"]')
  const seenOfferIds = new Set<string>()
  const results: ScannedListCard[] = []

  for (const anchor of anchors) {
    const abs = toAbsoluteUrl(anchor.getAttribute('href'), baseUrl)
    if (!abs) continue
    const match = OFFER_URL_RE.exec(abs)
    if (!match?.[1]) continue
    const offerId = match[1]
    if (seenOfferIds.has(offerId)) continue

    const canonicalUrl = `https://detail.1688.com/offer/${offerId}.html`
    const card =
      anchor.closest(
        '.space-offer-card-box, .sm-offer-item, .offer-list-row-offer, [class*="offer-card" i], [class*="search-offer" i], li, article',
      ) ?? anchor.parentElement
    const scope = card ?? anchor

    const img = scope.querySelector('img')
    const rawImg = img?.getAttribute('data-lazyload-src') ?? img?.getAttribute('data-src') ?? img?.getAttribute('src')
    const absImg = toAbsoluteUrl(rawImg, baseUrl)

    const title =
      scope
        .querySelector('.title, .offer-title, [class*="title-text" i], [class*="subject" i]')
        ?.textContent?.trim() ||
      anchor.getAttribute('title')?.trim() ||
      img?.getAttribute('alt')?.trim() ||
      anchor.textContent?.trim() ||
      `1688 商品 #${offerId}`

    const priceEl = scope.querySelector('.price, [class*="price-num" i], [class*="price" i]')
    const rawPriceText = priceEl?.textContent?.replace(/\s+/g, '') ?? ''
    const price = parsePriceNumber(rawPriceText)

    seenOfferIds.add(offerId)
    results.push({
      element: card ?? anchor,
      item: {
        id: canonicalUrl,
        url: canonicalUrl,
        title: title.slice(0, 200),
        imageUrl: absImg ? normalizeHighResImageUrl(absImg, '1688') : null,
        priceText: price !== null ? `¥${String(price)}` : rawPriceText,
        price,
        currency: 'CNY',
        sourcePlatform: '1688',
      },
    })
  }

  return results
}
