// The shapes of this module's API: what the AI routes take and answer. Plain Zod, no oRPC or server code.
import { createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { AI_CAPABILITIES, aiCapabilities, type AiCapability } from '@shopnex/marketplace-sdk/ai'
import { ThemeDefinition, ThemeDocument, ThemeFilePath } from '@shopnex/storefront-sdk/theme'
import { AI_BUILTIN_PROVIDERS, AI_IMAGE_PROVIDERS, aiGenerations, aiSettings } from './ai.schema'

// AI capabilities (see @shopnex/marketplace-sdk/ai)
export const aiAppConfigureInput = z.object({
  /** Capability → URL receiving its signed AiRunRequests (on the app's own origin). Left out: not provided. */
  capabilities: z.partialRecord(z.enum(AI_CAPABILITIES), z.url({ protocol: /^https?$/ })),
})

// What a capability is about: the product or collection to read (a page being written may not exist yet)
const aiRunFor = <C extends AiCapability, S extends z.ZodRawShape, I extends z.ZodType>(
  capability: C,
  subject: S,
  inputSchema: I,
) =>
  z.object({
    capability: z.literal(capability),
    ...subject,
    /** Who should answer: "builtin" or an app's id (GET /admin/ai/capabilities); default: the first */
    providerId: z.union([z.literal('builtin'), z.uuid()]).optional(),
    input: inputSchema.optional(),
  })

const product = { productId: z.uuid() }
const collection = { collectionId: z.uuid() }
const page = { pageId: z.uuid().optional() }
const theme = { themeId: z.uuid().optional() }

// One entry per capability, so each one's input is typed
export const aiRunInput = z.discriminatedUnion('capability', [
  aiRunFor('product.description', product, aiCapabilities['product.description'].input),
  aiRunFor('product.seo', product, aiCapabilities['product.seo'].input),
  aiRunFor('product.image_alt', product, aiCapabilities['product.image_alt'].input),
  aiRunFor('product.classify', product, aiCapabilities['product.classify'].input),
  aiRunFor('product.title', product, aiCapabilities['product.title'].input),
  aiRunFor('product.optimize_full', product, aiCapabilities['product.optimize_full'].input),
  aiRunFor('collection.description', collection, aiCapabilities['collection.description'].input),
  aiRunFor('collection.seo', collection, aiCapabilities['collection.seo'].input),
  aiRunFor('page.content', page, aiCapabilities['page.content'].input),
  aiRunFor('theme.copy', theme, aiCapabilities['theme.copy'].input),
  aiRunFor('theme.palette', theme, aiCapabilities['theme.palette'].input),
])

// Settings → AI: tenant-level built-in AI shared across all shops in the tenant
export const aiSettingsInput = z.object({
  provider: z.enum(AI_BUILTIN_PROVIDERS),
  /** Empty keeps the saved key (same provider only) */
  apiKey: z.string().trim().max(500).optional(),
  /** Empty for the provider's default */
  model: z.string().trim().max(100).optional(),
  /** Custom API request Base URL (required for openai_compatible, optional gateway URL for others) */
  baseUrl: z.string().trim().max(500).nullable().optional(),
  brandVoice: z.string().trim().max(1000).optional(),
  /** Optional dedicated visual provider ('gemini' | 'openai') */
  imageProvider: z.enum(AI_IMAGE_PROVIDERS).nullable().optional(),
  imageModel: z.string().trim().max(100).nullable().optional(),
  imageBaseUrl: z.string().trim().max(500).nullable().optional(),
  imageApiKey: z.string().trim().max(500).optional(),
})

// AI
const aiCapability = z.enum(AI_CAPABILITIES)
const providerRef = z.object({ id: z.string(), name: z.string() })
export const aiAppConfigureOutput = z.object({ capabilities: z.record(z.string(), z.string()) })
export const aiCapabilitiesOutput = z.array(
  z.object({ capability: aiCapability, providers: z.array(providerRef.extend({ iconUrl: z.string().nullable() })) }),
)
const aiOutputs = Object.values(aiCapabilities).map((c) => c.output) as unknown as [
  z.ZodType,
  z.ZodType,
  ...z.ZodType[],
]
export const aiRunOutput = z.object({
  id: z.uuid(),
  capability: aiCapability,
  provider: providerRef,
  output: z.union(aiOutputs),
  usage: z
    .object({
      model: z.string().optional(),
      inputTokens: z.number().int().optional(),
      outputTokens: z.number().int().optional(),
    })
    .nullable(),
})
export const aiFeedbackOutput = createSelectSchema(aiGenerations, {
  feedback: z.enum(['rejected', 'accepted']).nullable(),
}).pick({
  id: true,
  feedback: true,
})
export const aiSettingsOutput = z.object({
  tenantId: z.string(),
  shopsCount: z.number().int().nonnegative(),
  settings: createSelectSchema(aiSettings, {
    provider: z.enum(AI_BUILTIN_PROVIDERS),
    imageProvider: z.enum(AI_IMAGE_PROVIDERS).nullable(),
  })
    .pick({
      provider: true,
      model: true,
      baseUrl: true,
      brandVoice: true,
      enabled: true,
      imageProvider: true,
      imageModel: true,
      imageBaseUrl: true,
    })
    .extend({ hasImageKey: z.boolean() })
    .nullable(),
  providers: z.array(
    z.object({
      id: z.enum(AI_BUILTIN_PROVIDERS),
      name: z.string(),
      keyHint: z.string(),
      defaultBaseUrl: z.string(),
      models: z.array(z.string()),
      needsBaseUrl: z.boolean().optional(),
    }),
  ),
  imageProviders: z.array(
    z.object({
      id: z.enum(AI_IMAGE_PROVIDERS),
      name: z.string(),
      keyHint: z.string(),
      defaultBaseUrl: z.string(),
      models: z.array(z.string()),
    }),
  ),
})

// ── AI Visual & Media Studio ──────────────────────────────────────────────────

export const AI_RETOUCH_MODES = ['white_bg', 'scene', 'enhance', 'expand'] as const
export const AI_ASPECT_RATIOS = ['1:1', '4:5', '16:9', '21:9'] as const
export const AI_BANNER_MODES = ['clean_backdrop', 'poster_with_text'] as const

export const aiMediaStatusOutput = z.object({
  available: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
})

export const aiMediaFileOutput = z.object({
  generationId: z.uuid(),
  fileId: z.uuid(),
  url: z.string(),
  filename: z.string(),
})

export const aiMediaRetouchInput = z.object({
  imageUrl: z.string().trim().min(1).max(16_000_000),
  mode: z.enum(AI_RETOUCH_MODES),
  scenePreset: z.string().trim().max(200).optional(),
  aspectRatio: z.enum(AI_ASPECT_RATIOS).optional(),
  instructions: z.string().trim().max(1000).optional(),
  productId: z.uuid().optional(),
})

export const aiMediaDetectTextInput = z.object({
  imageUrl: z.string().trim().min(1).max(16_000_000),
  targetLanguage: z.string().trim().min(1).max(80),
})

export const aiMediaTextSegment = z.object({
  original: z.string().trim().min(1).max(500),
  translated: z.string().trim().min(1).max(500),
})

export const aiMediaDetectTextOutput = z.object({
  segments: z.array(aiMediaTextSegment),
})

export const aiMediaTranslateInput = z.object({
  imageUrl: z.string().trim().min(1).max(16_000_000),
  targetLanguage: z.string().trim().min(1).max(80),
  segments: z.array(aiMediaTextSegment).max(40),
  instructions: z.string().trim().max(500).optional(),
  productId: z.uuid().optional(),
})

export const aiMediaBannerInput = z.object({
  themePrompt: z.string().trim().min(1).max(1000),
  headline: z.string().trim().max(200).optional(),
  subheadline: z.string().trim().max(300).optional(),
  aspectRatio: z.enum(AI_ASPECT_RATIOS).default('16:9'),
  mode: z.enum(AI_BANNER_MODES).default('clean_backdrop'),
  referenceImageUrls: z.array(z.string().trim().min(1).max(16_000_000)).max(2).optional(),
  productId: z.uuid().optional(),
})

// ── AI Theme & Page Builder ───────────────────────────────────────────────────

export const aiThemeEditPageInput = z.object({
  themeId: z.uuid(),
  pageKey: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(3000),
  /** Optional reference webpage screenshot or sketch (data URI or URL) */
  referenceImageUrl: z.string().trim().max(16_000_000).optional(),
  definition: ThemeDefinition,
  document: ThemeDocument,
})

export const aiThemeEditPageOutput = z.object({
  generationId: z.uuid(),
  document: ThemeDocument,
  summary: z.array(z.string()),
})

export const aiThemeEditCodeInput = z.object({
  themeId: z.uuid(),
  path: ThemeFilePath,
  currentSource: z.string().max(256_000),
  instructions: z.string().trim().min(1).max(3000),
  referenceImageUrl: z.string().trim().max(16_000_000).optional(),
})

export const aiThemeEditCodeOutput = z.object({
  generationId: z.uuid(),
  source: z.string(),
  summary: z.string(),
})

// ── AI Store Diagnosis & Growth Doctor ────────────────────────────────────────

export const AI_DIAGNOSIS_TRUST_PAGES = ['shipping', 'returns', 'privacy', 'terms', 'about', 'faq'] as const
export const AI_DIAGNOSIS_PRIORITIES = ['P0', 'P1', 'P2'] as const
export const AI_DIAGNOSIS_CATEGORIES = ['catalog', 'seo', 'trust', 'conversion'] as const
export const AI_DIAGNOSIS_ACTIONS = [
  'batch_optimize_products',
  'batch_generate_alt',
  'create_trust_pages',
  'open_theme_editor',
  'open_product',
  'open_payments_settings',
  'open_shipping_settings',
  'open_products_list',
] as const

const refItem = z.object({ id: z.uuid(), title: z.string() })

export const aiDiagnosisScoresSchema = z.object({
  overall: z.number().int().min(0).max(100),
  catalog: z.number().int().min(0).max(100),
  seo: z.number().int().min(0).max(100),
  trust: z.number().int().min(0).max(100),
  conversion: z.number().int().min(0).max(100),
})

export const aiDiagnosisFactsSchema = z.object({
  activeProductsCount: z.number().int(),
  weakTitleProducts: z.array(refItem),
  thinDescriptionProducts: z.array(refItem),
  lowMediaProducts: z.array(refItem),
  outOfStockActiveProducts: z.array(refItem),
  missingSeoProducts: z.array(refItem),
  missingSeoCollections: z.array(refItem),
  missingAltProducts: z.array(refItem),
  missingAltImagesCount: z.number().int(),
  emptyCollections: z.array(refItem),
  liveThemeId: z.uuid().nullable(),
  homeSectionsCount: z.number().int(),
  missingTrustPages: z.array(z.enum(AI_DIAGNOSIS_TRUST_PAGES)),
  hasActivePaymentMethod: z.boolean(),
  hasActiveShipping: z.boolean(),
  funnel30d: z.object({
    productViews: z.number().int(),
    addToCarts: z.number().int(),
    checkoutsStarted: z.number().int(),
    ordersPlaced: z.number().int(),
    revenueCents: z.number().int(),
    currency: z.string(),
  }),
  highTrafficLowCartProducts: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      views: z.number().int(),
      carts: z.number().int(),
    }),
  ),
})

export const aiDiagnosisIssueSchema = z.object({
  priority: z.enum(AI_DIAGNOSIS_PRIORITIES),
  category: z.enum(AI_DIAGNOSIS_CATEGORIES),
  title: z.string(),
  impact: z.string(),
  recommendation: z.string(),
  actionType: z.enum(AI_DIAGNOSIS_ACTIONS),
  targetId: z.string().nullable(),
})

export const aiDiagnosisReportSchema = z.object({
  scores: aiDiagnosisScoresSchema,
  executiveSummary: z.string(),
  issues: z.array(aiDiagnosisIssueSchema),
})

export const aiDiagnosisRunInput = z
  .object({
    locale: z.enum(['en', 'zh-CN']).optional(),
  })
  .optional()

export const aiDiagnosisOutput = z.object({
  facts: aiDiagnosisFactsSchema,
  baselineScores: aiDiagnosisScoresSchema,
  report: aiDiagnosisReportSchema.nullable(),
  generatedAt: z.date().nullable(),
})
