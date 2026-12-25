import { z } from 'zod'
import { productFields } from '@shopnex/catalog/contract'
import { plainTextToHtml } from '@/components/admin/rich-text-editor'
import { draftOf, toValue, type CustomFieldUpdates } from '@/components/admin/custom-fields-card'
import type { Outputs } from '@/lib/orpc'
import {
  createDefaultVariant,
  type OptionDraft,
  type VariantDraft,
} from './product-variants-model'

export * from './product-variants-model'

export type Product = Outputs['admin']['products']['get']
export type CustomFieldDefinition = Outputs['admin']['customFields']['list'][number]

export const PRODUCT_STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'draft', label: 'Draft' },
  { value: 'archived', label: 'Archived' },
] as const

export const NEW_PRODUCT_STATUS_OPTIONS = [
  { value: 'active', label: 'Active — visible on the storefront' },
  { value: 'draft', label: 'Draft — hidden until you publish it' },
] as const

export type ProductImageItem = {
  id?: string
  url: string
  alt: string | null
}

// Shared core product form schema used by both /admin/products/new and /admin/products/$id
export const productEditorSchema = productFields
  .pick({
    title: true,
    status: true,
    descriptionHtml: true,
    vendor: true,
    productType: true,
    isGiftCard: true,
    tags: true,
    seo: true,
  })
  .extend({
    // Allow empty input to mean "derive automatically from title"
    slug: z
      .union([z.literal(''), productFields.shape.slug])
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    // Custom fields held as text drafts keyed by field key; unset is undefined
    customFields: z.record(z.string(), z.string().optional()),
  })

export type ProductEditorValues = z.input<typeof productEditorSchema>

export function emptyProductFormValues(definitions: CustomFieldDefinition[]): ProductEditorValues {
  return {
    title: '',
    status: 'active',
    descriptionHtml: '',
    vendor: '',
    productType: '',
    isGiftCard: false,
    tags: [],
    slug: undefined,
    seo: { title: null, description: null },
    customFields: Object.fromEntries(definitions.map((f) => [f.key, undefined])),
  }
}

export function productToFormValues(product: Product, definitions: CustomFieldDefinition[]): ProductEditorValues {
  return {
    title: product.title,
    status: product.status,
    descriptionHtml: product.descriptionHtml ?? plainTextToHtml(product.description),
    vendor: product.vendor,
    productType: product.productType,
    isGiftCard: product.isGiftCard,
    tags: product.tags,
    slug: product.slug,
    seo: { title: product.seoTitle, description: product.seoDescription },
    customFields: Object.fromEntries(
      definitions.map((f) => [
        f.key,
        product.customFields[f.key] === undefined ? undefined : draftOf(product.customFields[f.key]!),
      ]),
    ),
  }
}

export function extractCustomFieldUpdates(
  definitions: CustomFieldDefinition[],
  drafts: Record<string, string | undefined>,
  onlyKeys?: Record<string, boolean | undefined>,
): { error?: string; updates: CustomFieldUpdates } {
  const targets = onlyKeys ? definitions.filter((f) => onlyKeys[f.key]) : definitions
  const updates: CustomFieldUpdates = {}
  for (const field of targets) {
    const raw = drafts[field.key]
    if (field.type === 'number' && raw?.trim() && !Number.isFinite(Number(raw))) {
      return { error: `${field.label} must be a number`, updates }
    }
    const typed = toValue(field, raw ?? '')
    // On create, skip empty values; on update (onlyKeys provided), send null to clear
    if (onlyKeys || typed !== null) {
      updates[field.key] = typed
    }
  }
  return { updates }
}

export function productToOptionsDraft(product: Product): OptionDraft[] {
  return product.options.map((o) => ({ name: o.name, values: [...o.values] }))
}

export function productToVariantsDraft(product: Product): VariantDraft[] {
  if (!product.variants.length) return [createDefaultVariant(0)]
  return product.variants.map((v) => ({
    id: v.id,
    title: v.title,
    options: { ...v.options },
    priceCents: v.priceCents,
    compareAtPriceCents: v.compareAtPriceCents,
    sku: v.sku,
    inventoryQuantity: v.inventoryQuantity,
    imageUrl: v.imageUrl,
  }))
}
