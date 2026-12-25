import type { CreateProductInput } from '../api/shopnex'
import type {
  ExtractedProduct,
  PricingRule,
  ProductPublishStatus,
} from './types'

export function applyPricingRule(sourceAmount: number, rule: PricingRule): number {
  const safeBase = Number.isFinite(sourceAmount) && sourceAmount >= 0 ? sourceAmount : 0
  const mult = Number.isFinite(rule.multiplier) && rule.multiplier >= 0 ? rule.multiplier : 1
  const add = Number.isFinite(rule.fixedAddition) ? rule.fixedAddition : 0

  let computed = Math.max(0, safeBase * mult + add)
  if (rule.roundTo99 && computed > 0) {
    computed = Math.floor(computed) + 0.99
  }
  return Math.round(computed * 100) / 100
}

export function toPriceCents(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0
  return Math.max(0, Math.round(amount * 100))
}

function truncateText(value: string, maxLen: number): string {
  const trimmed = value.trim()
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen).trim()
}

export interface BuildPayloadOptions {
  status: ProductPublishStatus
  pricing: PricingRule
  saveSourceUrl: boolean
  availableCustomFields: Set<string>
  imageUrlRemap?: Map<string, string>
}

function remapUrl(rawUrl: string | undefined, remap?: Map<string, string>): string | undefined {
  if (!rawUrl) return undefined
  return remap?.get(rawUrl) ?? rawUrl
}

function replaceUrlsInHtml(html: string, remap?: Map<string, string>): string {
  if (!html || !remap || remap.size === 0) return html
  let output = html
  for (const [original, uploaded] of remap) {
    if (original !== uploaded && output.includes(original)) {
      output = output.split(original).join(uploaded)
    }
  }
  return output
}

/**
 * Sanitizes and transforms an `ExtractedProduct` into a strict `@shopnex/catalog` `POST /admin/products` payload:
 * - Enforces 60-char option/value limits and deduplicates colliding option combinations
 * - Enforces max 20 images, 10 options, 1000 variants
 * - Splits cleanly between simple product (`priceCents`) and multi-variant (`options` + `variants`)
 */
export function buildCreateProductPayload(
  product: ExtractedProduct,
  opts: BuildPayloadOptions,
): CreateProductInput {
  const title = truncateText(product.title || '采集商品', 250) || '采集商品'
  const selectedImages = product.images
    .filter((img) => img.selected && /^https?:\/\//i.test(img.url))
    .slice(0, 20)
    .map((img) => ({
      url: remapUrl(img.url, opts.imageUrlRemap)!,
      alt: img.alt ? truncateText(img.alt, 300) : undefined,
    }))

  const tagSet = new Set<string>(
    product.tags.map((t) => truncateText(t, 100)).filter(Boolean),
  )

  const customFields: Record<string, string> = {}
  if (opts.saveSourceUrl && product.sourceUrl) {
    if (opts.availableCustomFields.has('source_url')) {
      customFields.source_url = product.sourceUrl.slice(0, 2000)
    } else {
      tagSet.add(`source:${product.sourcePlatform}`)
    }
    if (opts.availableCustomFields.has('source_platform')) {
      customFields.source_platform = product.sourcePlatform
    }
  }

  const descriptionHtml = replaceUrlsInHtml(product.descriptionHtml, opts.imageUrlRemap).slice(0, 100_000)

  // Normalize multi-variant options & variants
  const rawOptions = product.options.slice(0, 10)
  const rawVariants = product.variants.slice(0, 1000)

  const cleanOptionNames: string[] = []
  const origToCleanOptName = new Map<string, string>()
  const usedOptNames = new Set<string>()

  for (const opt of rawOptions) {
    let baseName = truncateText(opt.name || 'Option', 55) || 'Option'
    if (usedOptNames.has(baseName.toLowerCase())) {
      baseName = `${baseName}-${String(cleanOptionNames.length + 1)}`
    }
    usedOptNames.add(baseName.toLowerCase())
    origToCleanOptName.set(opt.name, baseName)
    cleanOptionNames.push(baseName)
  }

  const hasMultiVariants = cleanOptionNames.length > 0 && rawVariants.length > 0

  if (!hasMultiVariants) {
    const finalPrice = applyPricingRule(product.price, opts.pricing)
    return {
      title,
      status: opts.status,
      descriptionHtml: descriptionHtml || undefined,
      vendor: product.vendor ? truncateText(product.vendor, 200) : undefined,
      productType: product.productType ? truncateText(product.productType, 200) : undefined,
      tags: [...tagSet].slice(0, 250),
      ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      priceCents: toPriceCents(finalPrice),
      images: selectedImages,
    }
  }

  const valuesPerOption = new Map<string, Set<string>>()
  for (const name of cleanOptionNames) {
    valuesPerOption.set(name, new Set<string>())
  }

  const seenCombos = new Set<string>()
  const seenSkus = new Set<string>()
  const normalizedVariants: NonNullable<CreateProductInput['variants']> = []

  for (const v of rawVariants) {
    const cleanCombo: Record<string, string> = {}
    rawOptions.forEach((origOpt, idx) => {
      const cleanName = cleanOptionNames[idx]!
      const rawVal = v.options[origOpt.name] ?? origOpt.values[0] ?? 'Default'
      const cleanVal = truncateText(rawVal, 60) || 'Default'
      cleanCombo[cleanName] = cleanVal
    })

    const comboSignature = cleanOptionNames.map((n) => `${n}=${cleanCombo[n] ?? ''}`).join('||')
    if (seenCombos.has(comboSignature)) continue
    seenCombos.add(comboSignature)

    for (const name of cleanOptionNames) {
      const valSet = valuesPerOption.get(name)!
      if (valSet.size >= 100 && !valSet.has(cleanCombo[name]!)) {
        // Respect max 100 values per option
        continue
      }
      valSet.add(cleanCombo[name]!)
    }

    const convertedPrice = applyPricingRule(v.price, opts.pricing)
    const convertedCompare =
      v.compareAtPrice !== undefined ? applyPricingRule(v.compareAtPrice, opts.pricing) : undefined
    const priceCents = toPriceCents(convertedPrice)
    const compareCents =
      convertedCompare !== undefined && convertedCompare > convertedPrice
        ? toPriceCents(convertedCompare)
        : undefined

    let cleanSku = v.sku ? truncateText(v.sku, 100) : undefined
    if (cleanSku) {
      if (seenSkus.has(cleanSku)) {
        cleanSku = undefined
      } else {
        seenSkus.add(cleanSku)
      }
    }

    const mappedVariantImg = remapUrl(v.imageUrl, opts.imageUrlRemap)

    normalizedVariants.push({
      ...(cleanSku ? { sku: cleanSku } : {}),
      priceCents,
      ...(compareCents !== undefined ? { compareAtPriceCents: compareCents } : {}),
      ...(v.inventoryQuantity !== undefined ? { inventoryQuantity: Math.max(0, Math.floor(v.inventoryQuantity)) } : {}),
      ...(mappedVariantImg && /^https?:\/\//i.test(mappedVariantImg) ? { imageUrl: mappedVariantImg } : {}),
      options: cleanCombo,
    })
  }

  if (normalizedVariants.length === 0) {
    const finalPrice = applyPricingRule(product.price, opts.pricing)
    return {
      title,
      status: opts.status,
      descriptionHtml: descriptionHtml || undefined,
      vendor: product.vendor ? truncateText(product.vendor, 200) : undefined,
      productType: product.productType ? truncateText(product.productType, 200) : undefined,
      tags: [...tagSet].slice(0, 250),
      ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      priceCents: toPriceCents(finalPrice),
      images: selectedImages,
    }
  }

  const normalizedOptions = cleanOptionNames.map((name) => ({
    name,
    values: [...(valuesPerOption.get(name) ?? [])],
  }))

  return {
    title,
    status: opts.status,
    descriptionHtml: descriptionHtml || undefined,
    vendor: product.vendor ? truncateText(product.vendor, 200) : undefined,
    productType: product.productType ? truncateText(product.productType, 200) : undefined,
    tags: [...tagSet].slice(0, 250),
    ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
    images: selectedImages,
    options: normalizedOptions,
    variants: normalizedVariants,
  }
}
