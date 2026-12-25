export const MAX_PRODUCT_OPTIONS = 3
export const MAX_PRODUCT_VARIANTS = 1000
export const MAX_PRODUCT_IMAGES = 20

export type OptionDraft = {
  name: string
  values: string[]
}

export type VariantDraft = {
  id?: string
  title: string
  options: Record<string, string>
  priceCents: number | null
  compareAtPriceCents: number | null
  sku: string | null
  inventoryQuantity: number | null
  imageUrl: string | null
}

export type NormalizedVariantsPayload = {
  options: { name: string; values: string[] }[]
  variants: {
    options?: Record<string, string>
    priceCents: number
    compareAtPriceCents: number | null
    sku: string | null
    inventoryQuantity: number | null
    imageUrl: string | null
  }[]
}

/** Preview-only slug derivation mirroring server slugify behavior */
export function slugifyPreview(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
  return slug || 'product'
}

export function variantKeyOf(options: Record<string, string>): string {
  const entries = Object.entries(options).sort(([a], [b]) => a.localeCompare(b))
  return entries.length ? JSON.stringify(entries) : ''
}

export function combinationsOf(options: OptionDraft[]): Record<string, string>[] {
  let rows: Record<string, string>[] = [{}]
  for (const option of options) {
    rows = rows.flatMap((row) => option.values.map((value) => ({ ...row, [option.name]: value })))
  }
  return rows
}

export function createDefaultVariant(priceCents: number | null = null): VariantDraft {
  return {
    title: 'Default Title',
    options: {},
    priceCents,
    compareAtPriceCents: null,
    sku: null,
    inventoryQuantity: null,
    imageUrl: null,
  }
}

/**
 * Rebuilds the variant list from option drafts while preserving price, SKU, stock and image of any
 * surviving combination. New combinations inherit the first existing variant's price.
 */
export function syncVariantsWithOptions(options: OptionDraft[], existing: VariantDraft[]): VariantDraft[] {
  const cleanOptions = options
    .map((o) => ({ name: o.name.trim(), values: o.values.map((v) => v.trim()).filter(Boolean) }))
    .filter((o) => o.name && o.values.length > 0)

  const template = existing[0] ?? createDefaultVariant(null)

  if (cleanOptions.length === 0) {
    return [
      {
        id: existing.length === 1 && Object.keys(existing[0]!.options).length === 0 ? existing[0]!.id : undefined,
        title: 'Default Title',
        options: {},
        priceCents: template.priceCents,
        compareAtPriceCents: template.compareAtPriceCents,
        sku: template.sku,
        inventoryQuantity: template.inventoryQuantity,
        imageUrl: template.imageUrl,
      },
    ]
  }

  const byKey = new Map(existing.map((v) => [variantKeyOf(v.options), v]))
  const combos = combinationsOf(cleanOptions)
  return combos.slice(0, MAX_PRODUCT_VARIANTS).map((picked) => {
    const old = byKey.get(variantKeyOf(picked))
    return {
      id: old?.id,
      title: cleanOptions.map((o) => picked[o.name]).join(' / '),
      options: picked,
      priceCents: old ? old.priceCents : template.priceCents,
      compareAtPriceCents: old ? old.compareAtPriceCents : template.compareAtPriceCents,
      sku: old ? old.sku : null,
      inventoryQuantity: old ? old.inventoryQuantity : template.inventoryQuantity,
      imageUrl: old ? old.imageUrl : null,
    }
  })
}

export function validateOptionsAndVariants(
  options: OptionDraft[],
  variants: VariantDraft[],
): { error?: string; payload?: NormalizedVariantsPayload } {
  const cleanedOptions = options
    .map((o) => ({ name: o.name.trim(), values: [...new Set(o.values.map((v) => v.trim()).filter(Boolean))] }))
    .filter((o) => o.name || o.values.length > 0)

  if (cleanedOptions.length > MAX_PRODUCT_OPTIONS) {
    return { error: `A product can have at most ${MAX_PRODUCT_OPTIONS} options.` }
  }
  if (cleanedOptions.some((o) => !o.name)) {
    return { error: 'Give every option a name.' }
  }
  if (cleanedOptions.some((o) => o.values.length === 0)) {
    return { error: 'Add at least one value to every option.' }
  }
  const lowerNames = cleanedOptions.map((o) => o.name.toLowerCase())
  if (new Set(lowerNames).size !== lowerNames.length) {
    return { error: 'Two options have the same name.' }
  }

  if (variants.length === 0) {
    return { error: 'A product needs at least one variant.' }
  }
  if (variants.length > MAX_PRODUCT_VARIANTS) {
    return { error: `A product can have at most ${MAX_PRODUCT_VARIANTS} variants.` }
  }

  const seenSkus = new Set<string>()
  const normalizedVariants: NormalizedVariantsPayload['variants'] = []
  for (const v of variants) {
    if (v.priceCents == null || !Number.isFinite(v.priceCents) || v.priceCents < 0) {
      return {
        error:
          cleanedOptions.length > 0
            ? `Enter a valid price for variant "${v.title}".`
            : 'Enter a valid price for this product.',
      }
    }
    if (v.compareAtPriceCents != null && (!Number.isFinite(v.compareAtPriceCents) || v.compareAtPriceCents < 0)) {
      return { error: 'Compare-at price must be 0 or greater.' }
    }
    if (v.inventoryQuantity != null && (!Number.isInteger(v.inventoryQuantity) || v.inventoryQuantity < 0)) {
      return { error: 'Inventory quantity must be a whole number of 0 or greater.' }
    }
    const sku = v.sku?.trim() || null
    if (sku) {
      if (seenSkus.has(sku)) {
        return { error: `Duplicate SKU "${sku}". Each variant must have a unique SKU.` }
      }
      seenSkus.add(sku)
    }
    normalizedVariants.push({
      options: cleanedOptions.length > 0 ? v.options : undefined,
      priceCents: Math.round(v.priceCents),
      compareAtPriceCents: v.compareAtPriceCents == null ? null : Math.round(v.compareAtPriceCents),
      sku,
      inventoryQuantity: v.inventoryQuantity ?? null,
      imageUrl: v.imageUrl || null,
    })
  }

  // Keep only option values that remain referenced by at least one variant
  const finalOptions = cleanedOptions
    .map((o) => ({
      name: o.name,
      values: o.values.filter((val) => normalizedVariants.some((v) => v.options?.[o.name] === val)),
    }))
    .filter((o) => o.values.length > 0)

  return {
    payload: {
      options: finalOptions,
      variants: finalOptions.length > 0 ? normalizedVariants : normalizedVariants.map(({ options: _, ...v }) => v),
    },
  }
}

export function sameOptionStructure(a: OptionDraft[], b: OptionDraft[], va: VariantDraft[], vb: VariantDraft[]): boolean {
  if (a.length !== b.length || va.length !== vb.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.name.trim() !== b[i]!.name.trim()) return false
    if (a[i]!.values.length !== b[i]!.values.length) return false
    for (let j = 0; j < a[i]!.values.length; j++) {
      if (a[i]!.values[j] !== b[i]!.values[j]) return false
    }
  }
  for (let i = 0; i < va.length; i++) {
    if (variantKeyOf(va[i]!.options) !== variantKeyOf(vb[i]!.options)) return false
  }
  return true
}

export function isVariantEqual(a: VariantDraft, b: VariantDraft): boolean {
  return (
    variantKeyOf(a.options) === variantKeyOf(b.options) &&
    a.priceCents === b.priceCents &&
    a.compareAtPriceCents === b.compareAtPriceCents &&
    (a.sku?.trim() || null) === (b.sku?.trim() || null) &&
    (a.inventoryQuantity ?? null) === (b.inventoryQuantity ?? null) &&
    (a.imageUrl || null) === (b.imageUrl || null)
  )
}

export function areVariantsStateEqual(
  optionsA: OptionDraft[],
  variantsA: VariantDraft[],
  optionsB: OptionDraft[],
  variantsB: VariantDraft[],
): boolean {
  if (!sameOptionStructure(optionsA, optionsB, variantsA, variantsB)) return false
  return variantsA.every((v, idx) => isVariantEqual(v, variantsB[idx]!))
}

export function areStringSetsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  return a.every((item) => setB.has(item))
}
