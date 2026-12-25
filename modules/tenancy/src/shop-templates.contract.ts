import { z } from 'zod'
import {
  MAX_THEME_FILES,
  MAX_THEME_FILE_BYTES,
  ThemeDocument,
  ThemeFilePath,
} from '@shopnex/storefront-sdk/theme'
import {
  SHOP_TEMPLATE_CATEGORIES,
  SHOP_TEMPLATE_SOURCES,
  SHOP_TEMPLATE_STATUSES,
  type ShopTemplateMenuItemSnapshot,
} from './tenancy.schema'

export {
  SHOP_TEMPLATE_CATEGORIES,
  SHOP_TEMPLATE_SOURCES,
  SHOP_TEMPLATE_STATUSES,
}

const templateSlugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use lowercase letters, numbers, - or _')

const themeIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/, 'Choose a valid base theme ID')

const optionalImageOrPathSchema = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (value) => value === '' || /^https?:\/\//i.test(value) || value.startsWith('/'),
    'Enter an http(s) URL or a path starting with /',
  )
  .nullable()
  .optional()

const optionalHttpUrlSchema = z
  .string()
  .trim()
  .max(1000)
  .refine((value) => value === '' || /^https?:\/\//i.test(value), 'Enter a valid http(s) URL')
  .nullable()
  .optional()

const safeHrefOrPathSchema = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (value) =>
      value === '' ||
      /^https?:\/\//i.test(value) ||
      /^mailto:/i.test(value) ||
      /^tel:/i.test(value) ||
      value.startsWith('/') ||
      value.startsWith('#'),
    'Only http(s), mailto, tel, or relative paths are allowed',
  )

export const shopTemplateMenuItemSchema: z.ZodType<ShopTemplateMenuItemSnapshot> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(200),
    type: z.enum(['frontpage', 'catalog', 'collection', 'product', 'page', 'search', 'http']),
    resourceSlug: z.string().max(200).nullable().optional(),
    url: safeHrefOrPathSchema.nullable().optional(),
    items: z.array(shopTemplateMenuItemSchema).max(50).default([]),
  }),
)

export const shopTemplatePayloadSchema = z.object({
  theme: z
    .object({
      document: ThemeDocument.optional(),
      files: z
        .record(
          ThemeFilePath,
          z.string().refine((s) => Buffer.byteLength(s) <= MAX_THEME_FILE_BYTES, 'Theme file is too large'),
        )
        .refine((files) => Object.keys(files).length <= MAX_THEME_FILES, 'Too many theme files')
        .optional(),
    })
    .optional(),
  customFields: z
    .array(
      z.object({
        resource: z.enum(['product', 'order', 'customer']),
        key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        label: z.string().trim().min(1).max(100),
        type: z.enum(['text', 'number', 'boolean', 'choice', 'file']),
        options: z.array(z.string().max(200)).max(100).default([]),
        storefront: z.boolean().default(false),
        position: z.number().int().min(0).default(0),
      }),
    )
    .max(200)
    .optional(),
  collections: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(200),
        title: z.string().trim().min(1).max(250),
        description: z.string().max(10_000).nullable().optional(),
        descriptionHtml: z.string().max(50_000).nullable().optional(),
        imageUrl: optionalImageOrPathSchema,
        seoTitle: z.string().max(300).nullable().optional(),
        seoDescription: z.string().max(1000).nullable().optional(),
      }),
    )
    .max(200)
    .optional(),
  products: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(200),
        title: z.string().trim().min(1).max(250),
        status: z.enum(['draft', 'active']).optional(),
        description: z.string().max(20_000).nullable().optional(),
        descriptionHtml: z.string().max(100_000).nullable().optional(),
        vendor: z.string().max(200).optional(),
        productType: z.string().max(200).optional(),
        isGiftCard: z.boolean().optional(),
        tags: z.array(z.string().max(100)).max(50).optional(),
        seoTitle: z.string().max(300).nullable().optional(),
        seoDescription: z.string().max(1000).nullable().optional(),
        customFields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        priceCents: z.number().int().min(0),
        collectionSlugs: z.array(z.string().max(200)).max(50).optional(),
        options: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(100),
              position: z.number().int().min(0),
              values: z.array(z.string().trim().min(1).max(100)).max(100),
            }),
          )
          .max(10)
          .optional(),
        images: z
          .array(
            z.object({
              url: z
                .string()
                .trim()
                .min(1)
                .max(1000)
                .refine(
                  (value) => /^https?:\/\//i.test(value) || value.startsWith('/'),
                  'Image URL must be http(s) or a relative path starting with /',
                ),
              alt: z.string().max(500).nullable().optional(),
              position: z.number().int().min(0),
            }),
          )
          .max(30)
          .optional(),
        variants: z
          .array(
            z.object({
              optionsKey: z.string().max(500),
              title: z.string().trim().min(1).max(250),
              sku: z.string().max(120).nullable().optional(),
              priceCents: z.number().int().min(0),
              compareAtPriceCents: z.number().int().min(0).nullable().optional(),
              inventoryQuantity: z.number().int().nullable().optional(),
              imageUrl: optionalImageOrPathSchema,
              position: z.number().int().min(0),
              selectedOptions: z
                .array(z.object({ optionName: z.string(), value: z.string() }))
                .max(10)
                .optional(),
            }),
          )
          .max(100)
          .optional(),
      }),
    )
    .max(500)
    .optional(),
  pages: z
    .array(
      z.object({
        handle: z.string().trim().min(1).max(200),
        title: z.string().trim().min(1).max(250),
        bodyHtml: z.string().max(100_000).default(''),
        seoTitle: z.string().max(300).nullable().optional(),
        seoDescription: z.string().max(1000).nullable().optional(),
        published: z.boolean().default(true),
      }),
    )
    .max(100)
    .optional(),
  menus: z
    .array(
      z.object({
        handle: z.string().trim().min(1).max(100),
        title: z.string().trim().min(1).max(200),
        items: z.array(shopTemplateMenuItemSchema).max(50).default([]),
      }),
    )
    .max(20)
    .optional(),
})

export const shopTemplateExtractOptionsSchema = z.object({
  theme: z.boolean().default(true),
  catalog: z.boolean().default(true),
  customFields: z.boolean().default(true),
  content: z.boolean().default(true),
})

export const shopTemplateApplyOptionsSchema = z.object({
  theme: z.boolean().default(true),
  catalog: z.boolean().default(true),
  customFields: z.boolean().default(true),
  content: z.boolean().default(true),
  productStatus: z.enum(['active', 'draft']).default('active'),
})

export const shopTemplateStatsSchema = z.object({
  hasCustomTheme: z.boolean(),
  customFilesCount: z.number().int(),
  productsCount: z.number().int(),
  collectionsCount: z.number().int(),
  customFieldsCount: z.number().int(),
  pagesCount: z.number().int(),
  menusCount: z.number().int(),
})

export const platformTemplateListInput = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(200).optional(),
  status: z.enum(SHOP_TEMPLATE_STATUSES).optional(),
  source: z.enum(SHOP_TEMPLATE_SOURCES).optional(),
  category: z.enum(SHOP_TEMPLATE_CATEGORIES).optional(),
})

export const platformTemplateIdInput = z.object({
  id: z.string().min(1).max(120),
})

export const platformTemplateCreateInput = z.object({
  name: z.string().trim().min(1).max(100),
  slug: templateSlugSchema.optional(),
  category: z.enum(SHOP_TEMPLATE_CATEGORIES).default('general'),
  description: z.string().trim().max(500).default(''),
  screenshotUrl: optionalImageOrPathSchema,
  previewUrl: optionalHttpUrlSchema,
  sortOrder: z.coerce.number().int().min(0).max(99999).default(100),
  status: z.enum(SHOP_TEMPLATE_STATUSES).default('active'),
  baseThemeId: themeIdSchema.optional(),
  sourceShopId: z.string().trim().min(1).optional(),
  extract: shopTemplateExtractOptionsSchema.optional(),
  payload: shopTemplatePayloadSchema.optional(),
})

export const platformTemplateUpdateInput = z.object({
  id: z.string().min(1).max(120),
  name: z.string().trim().min(1).max(100),
  category: z.enum(SHOP_TEMPLATE_CATEGORIES),
  description: z.string().trim().max(500),
  screenshotUrl: optionalImageOrPathSchema,
  previewUrl: optionalHttpUrlSchema,
  sortOrder: z.coerce.number().int().min(0).max(99999),
})

export const platformTemplateStatusInput = z.object({
  id: z.string().min(1).max(120),
  status: z.enum(SHOP_TEMPLATE_STATUSES),
})

export const platformTemplateSyncShopInput = z.object({
  id: z.string().min(1).max(120),
  sourceShopId: z.string().trim().min(1).optional(),
  extract: shopTemplateExtractOptionsSchema.optional(),
})

export const platformTemplateApplyInput = z.object({
  id: z.string().min(1).max(120),
  shopId: z.string().trim().min(1),
  options: shopTemplateApplyOptionsSchema.optional(),
})

export const platformTemplateApplyOutput = z.object({
  ok: z.boolean(),
  shopId: z.string(),
  templateId: z.string(),
  applied: z.object({
    theme: z.boolean(),
    collectionsCreated: z.number().int(),
    productsCreated: z.number().int(),
    customFieldsCreated: z.number().int(),
    pagesUpserted: z.number().int(),
    menusUpserted: z.number().int(),
  }),
})

export const platformTemplateListItemOutput = z.object({
  id: z.string(),
  slug: z.string(),
  source: z.enum(SHOP_TEMPLATE_SOURCES),
  baseThemeId: z.string(),
  name: z.string(),
  category: z.enum(SHOP_TEMPLATE_CATEGORIES),
  description: z.string(),
  screenshotUrl: z.string().nullable(),
  customScreenshotUrl: z.string().nullable(),
  previewUrl: z.string().nullable(),
  customPreviewUrl: z.string().nullable(),
  sourceShopId: z.string().nullable(),
  sourceShopName: z.string().nullable(),
  status: z.enum(SHOP_TEMPLATE_STATUSES),
  isDefault: z.boolean(),
  sortOrder: z.number().int(),
  shopsCount: z.number().int(),
  liveThemeShopsCount: z.number().int(),
  stats: shopTemplateStatsSchema,
  createdAt: z.date(),
  updatedAt: z.date(),
})

export const platformTemplateListOutput = z.object({
  items: z.array(platformTemplateListItemOutput),
  total: z.number().int(),
  builtinThemes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      screenshotUrl: z.string().nullable(),
    }),
  ),
})

export const platformTemplateDetailOutput = platformTemplateListItemOutput.extend({
  payload: shopTemplatePayloadSchema,
})

export const platformTemplateBundleSchema = z.object({
  version: z.literal(1),
  template: z.object({
    slug: templateSlugSchema.optional(),
    baseThemeId: themeIdSchema,
    name: z.string().trim().min(1).max(100),
    category: z.enum(SHOP_TEMPLATE_CATEGORIES).default('general'),
    description: z.string().trim().max(500).default(''),
    screenshotUrl: optionalImageOrPathSchema,
    previewUrl: optionalHttpUrlSchema,
    sortOrder: z.coerce.number().int().min(0).max(99999).optional(),
  }),
  payload: shopTemplatePayloadSchema,
})

export const platformTemplateImportInput = z.object({
  bundle: platformTemplateBundleSchema,
  status: z.enum(SHOP_TEMPLATE_STATUSES).default('active'),
})

export const merchantTemplateItemOutput = z.object({
  id: z.string(),
  slug: z.string(),
  source: z.enum(SHOP_TEMPLATE_SOURCES),
  baseThemeId: z.string(),
  name: z.string(),
  category: z.enum(SHOP_TEMPLATE_CATEGORIES),
  description: z.string(),
  screenshotUrl: z.string().nullable(),
  previewUrl: z.string().nullable(),
  isDefault: z.boolean(),
  sortOrder: z.number().int(),
  stats: shopTemplateStatsSchema,
})

export const merchantTemplateListOutput = z.array(merchantTemplateItemOutput)
