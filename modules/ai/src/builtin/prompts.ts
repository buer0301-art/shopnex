// What we ask for, whichever provider answers: the same instructions, facts and output shapes for every model.
// ShopNex checks the answer against the capability's own schema; these only tell the model what to write.
import { z } from 'zod'
import type { AiBuiltinProvider } from '../ai.schema'
import type { AiCollection, AiProduct, AiRunRequest } from '@shopnex/marketplace-sdk/ai'

export interface Settings {
  provider: AiBuiltinProvider
  model: string
  baseUrl?: string | null
  /** How the shop sounds, applied to everything written for it */
  brandVoice: string
}

export interface StructuredPrompt<T = unknown> {
  name: string
  system?: string
  schema: z.ZodType<T>
  text: string
  maxTokens: number
  images?: string[]
}

/** A failure staff should read as is (bad key, rate limit, refusal…) */
export class GenerationError extends Error {}

const LENGTHS = {
  short: 'about 50 to 80 words: one short paragraph',
  medium: 'about 120 to 180 words: a short paragraph, then a few bullet points',
  long: 'about 250 to 350 words: two or three paragraphs and a bullet list of details',
} as const

export const SYSTEM = `You write copy for an online shop's product pages and search listings.

Write in the language the product's (or collection's, or page's) title and text are written in. Use only facts you are given: the
product's own text, options, variants, tags and collections. Never invent materials, sizes, certifications,
measurements or claims you weren't given; leave out what you don't know rather than guessing. No prices: they
change and are shown elsewhere on the page.`

// Kept small and stable for the model: what the copy needs, not ids or URLs
const productFacts = (p: AiProduct) =>
  JSON.stringify(
    {
      title: p.title,
      description: p.description || undefined,
      vendor: p.vendor || undefined,
      productType: p.productType || undefined,
      tags: p.tags.length ? p.tags : undefined,
      collections: p.collections.length ? p.collections : undefined,
      options: p.options.length ? p.options : undefined,
      variants: p.variants.length > 1 ? p.variants.map((v) => v.title) : undefined,
    },
    null,
    2,
  )

const voice = (settings: Settings) =>
  settings.brandVoice.trim() ? `\n\nThe shop's brand voice:\n${settings.brandVoice.trim()}` : ''

const staff = (instructions?: string) =>
  instructions ? `\n\nInstructions from the shop's staff:\n${instructions}` : ''

const descriptionSchema = z.object({
  descriptionHtml: z
    .string()
    .describe('The description as HTML using only <p>, <ul>, <li>, <strong> and <em>. No headings, no title.'),
})

const seoSchema = z.object({
  title: z.string().describe('Page title, at most 60 characters'),
  description: z.string().describe('Meta description, 140 to 160 characters'),
})

const imageAltSchema = z.object({
  images: z.array(
    z.object({
      position: z.number().describe("The image's number, as listed in the request (starting at 0)"),
      alt: z.string().describe('Alt text, at most 125 characters'),
    }),
  ),
})

const classifySchema = z.object({
  productType: z.string().describe('One short product type, e.g. "T-shirt"; empty when unsure'),
  tags: z.array(z.string()).describe('3 to 8 short, lowercase tags'),
  collections: z.array(z.string()).describe('Handles of the listed collections the product belongs in; none if unsure'),
})

const productTitleSchema = z.object({
  candidates: z
    .array(
      z.object({
        style: z.enum(['seo', 'conversion', 'brand']),
        title: z.string().describe('Clean, compelling product title (40 to 90 characters), zero keyword stuffing'),
        rationale: z.string().describe('One brief sentence explaining why this title converts or ranks well'),
      }),
    )
    .describe('Exactly 3 distinct candidates: one seo, one conversion, one brand'),
})

const productOptimizeFullSchema = z.object({
  title: z.string().describe('Clean, conversion-focused product title without wholesale keyword stuffing'),
  slug: z.string().describe('Clean lowercase hyphenated URL slug, e.g. "merino-wool-travel-hoodie"'),
  descriptionHtml: z
    .string()
    .describe(
      'Structured HTML product description (<p>, <ul>, <li>, <strong>, <em>): lead hook paragraph + 3-5 scannable benefit bullets + care/fit summary. No headings, no prices.',
    ),
  seo: seoSchema,
  productType: z.string().describe('Concise product type, preferring existing shop types'),
  tags: z.array(z.string()).describe('4 to 8 relevant lowercase search tags'),
  collections: z.array(z.string()).describe('Matching handles from the shop catalog collections list only'),
  complianceWarnings: z
    .array(
      z.object({
        term: z.string().describe('Risky term found in original title/description'),
        category: z.enum(['trademark', 'medical_claim', 'prohibited_claim']),
        reason: z.string().describe('Why this term risks ad rejection, chargebacks or IP infringement'),
        safeReplacement: z.string().describe('Safe, compliant phrasing used instead'),
      }),
    )
    .describe('Empty array when clean; list any third-party brand trademarks or illegal medical/cure claims'),
})

const pageSchema = z.object({
  title: z.string().describe('The page title, e.g. "Shipping & returns"'),
  bodyHtml: z
    .string()
    .describe(
      'The page as HTML using only <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong> and <em>. No <h1>, and do not repeat the title in the body: start with the first paragraph or section heading.',
    ),
})

const themeCopySchema = z.object({
  text: z.string().describe('Concise, conversion-focused storefront copy matching the requested field'),
})

const themePaletteSchema = z.object({
  name: z.string().describe('Short palette name, e.g. "Warm Terracotta"'),
  primary: z.string().describe('Hex accent color #rrggbb for buttons and highlights'),
  background: z.string().describe('Hex page background color #rrggbb with readable contrast'),
  text: z.string().describe('Hex body text color #rrggbb with WCAG AA contrast on background'),
  reasoning: z.string().describe('One short sentence explaining why these colors fit the shop'),
})

// Output cap per run, thinking included: what the copy needs with room for a little reasoning, so one click can't
// run long or costly. Measured on gpt-5-nano at low reasoning: ~650 tokens for a medium description, ~850 for SEO.
const MAX_TOKENS = {
  'product.description': 4096,
  'product.seo': 2048,
  'product.image_alt': 3072,
  'product.classify': 2048,
  'product.title': 2048,
  'product.optimize_full': 6144,
  'collection.description': 4096,
  'collection.seo': 2048,
  'page.content': 8192,
  'theme.copy': 2048,
  'theme.palette': 1024,
} as const

/** Images a model is asked to describe in one run */
export const MAX_ALT_IMAGES = 10

const collectionFacts = (c: AiCollection) =>
  JSON.stringify(
    {
      title: c.title,
      description: c.description || undefined,
      productCount: c.productCount,
      products: c.products.length ? c.products : undefined,
    },
    null,
    2,
  )

/** The shop's catalog, as far as the request shares it */
const catalogFacts = (catalog: NonNullable<AiRunRequest['shop']['catalog']>) =>
  JSON.stringify(
    {
      collections: catalog.collections.length ? catalog.collections : undefined,
      productTypes: catalog.productTypes.length ? catalog.productTypes : undefined,
      sampleProducts: catalog.products.length ? catalog.products : undefined,
    },
    null,
    2,
  )

/** The images to show the model (with their position) for product.image_alt */
export function altImages(request: Extract<AiRunRequest, { capability: 'product.image_alt' }>) {
  const { onlyMissing = true } = request.input
  return request.subject.product.images
    .map((image, position) => ({ ...image, position }))
    .filter((image) => !onlyMissing || !image.alt)
    .slice(0, MAX_ALT_IMAGES)
}

/**
 * The request for one run: the output schema (and its name, for providers that want one), the prompt, the cap,
 * and the images the model should look at (URLs it can fetch)
 */
export function prompt(request: AiRunRequest, settings: Settings) {
  const shop = `Shop: ${request.shop.name}\n\n`
  const base = (name: string, schema: z.ZodType, text: string, images: string[] = []) => ({
    name,
    schema,
    text,
    images,
    maxTokens: MAX_TOKENS[request.capability],
  })
  switch (request.capability) {
    case 'product.description': {
      const { tone = 'neutral', length = 'medium', instructions } = request.input
      return base(
        'product_description',
        descriptionSchema,
        `${shop}Write this product's description. Tone: ${tone}. Length: ${LENGTHS[length]}. Lead with what the ` +
          `product is and why someone would want it; keep details scannable.` +
          voice(settings) +
          staff(instructions) +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
      )
    }
    case 'product.seo':
      return base(
        'product_seo',
        seoSchema,
        `${shop}Write this product's search engine listing: a page title of at most 60 characters and a meta ` +
          `description of 140 to 160 characters that would make a shopper click. Put the most important words ` +
          `first; no quotation marks, no all-caps.` +
          voice(settings) +
          staff(request.input.instructions) +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
      )
    case 'product.image_alt': {
      const images = altImages(request)
      return base(
        'product_image_alt',
        imageAltSchema,
        `${shop}Write alt text for each of this product's images, attached in order as images ${images
          .map((i) => i.position)
          .join(', ')}. Describe what is actually visible (the product, colour, angle, setting) in one plain ` +
          `sentence of at most 125 characters, for someone who can't see it. No "image of" or "picture of", no ` +
          `marketing language; work the product's name in naturally where it fits. Answer with one entry per image, ` +
          `using the numbers given.` +
          staff(request.input.instructions) +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
        images.map((i) => i.url),
      )
    }
    case 'product.classify': {
      const catalog = request.shop.catalog
      return base(
        'product_classify',
        classifySchema,
        `${shop}Suggest how to organize this product: a product type, tags, and which of the shop's collections it ` +
          `belongs in. Prefer the product types and tags the shop already uses, written exactly as listed, over new ` +
          `ones; only add a new tag when nothing existing fits. For collections, answer only with handles from the ` +
          `list below, and only when the product clearly belongs there.` +
          staff(request.input.instructions) +
          `\n\nThe shop's catalog:\nCollections: ${JSON.stringify(catalog?.collections ?? [])}\n` +
          `Product types in use: ${JSON.stringify(catalog?.productTypes ?? [])}\n` +
          `Tags in use: ${JSON.stringify(catalog?.tags ?? [])}` +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
      )
    }
    case 'product.title': {
      const { tone = 'neutral', targetKeywords, instructions } = request.input
      return base(
        'product_title',
        productTitleSchema,
        `${shop}Optimize this product's title into 3 distinct high-performing candidates (styles: "seo", "conversion", "brand"). ` +
          `Eliminate wholesale spam/keyword stuffing (e.g. "2026 Hot New Cheap..."), keep real product attributes, ` +
          `and match the language of the product. Tone: ${tone}.` +
          (targetKeywords ? `\nTarget search keywords: ${targetKeywords}` : '') +
          voice(settings) +
          staff(instructions) +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
      )
    }
    case 'product.optimize_full': {
      const { tone = 'neutral', targetKeywords, instructions } = request.input
      const catalog = request.shop.catalog
      const primaryImage = request.subject.product.images[0]?.url
      return base(
        'product_optimize_full',
        productOptimizeFullSchema,
        `${shop}Perform a comprehensive DTC e-commerce listing optimization and compliance audit for this product. ` +
          `Tone: ${tone}.\n` +
          `1. Rewrite the title to remove wholesale keyword stuffing while preserving core search intent.\n` +
          `2. Create a clean lowercase hyphenated English/Latin URL slug.\n` +
          `3. Write a high-converting scannable HTML description (<p>, <ul>, <li>, <strong>, <em>).\n` +
          `4. Write an SEO page title (<=60 chars) and meta description (140-160 chars).\n` +
          `5. Classify productType, tags, and matching collection handles from the shop catalog below.\n` +
          `6. Audit the original text for third-party brand trademarks, unverified medical/cure claims, or ad-policy violations; report them in complianceWarnings and replace them with compliant phrasing in your generated copy.` +
          (targetKeywords ? `\nTarget search keywords: ${targetKeywords}` : '') +
          voice(settings) +
          staff(instructions) +
          `\n\nThe shop's catalog:\nCollections: ${JSON.stringify(catalog?.collections ?? [])}\n` +
          `Product types in use: ${JSON.stringify(catalog?.productTypes ?? [])}\n` +
          `Tags in use: ${JSON.stringify(catalog?.tags ?? [])}` +
          `\n\nProduct:\n${productFacts(request.subject.product)}`,
        primaryImage ? [primaryImage] : [],
      )
    }
    case 'collection.description': {
      const { tone = 'neutral', length = 'medium', instructions } = request.input
      return base(
        'collection_description',
        descriptionSchema,
        `${shop}Write this collection's description for its page: what the shop's customers find in it and why it ` +
          `belongs together. Tone: ${tone}. Length: ${LENGTHS[length]}. Describe the range as a whole; don't list ` +
          `every product.` +
          voice(settings) +
          staff(instructions) +
          `\n\nCollection:\n${collectionFacts(request.subject.collection)}`,
      )
    }
    case 'collection.seo':
      return base(
        'collection_seo',
        seoSchema,
        `${shop}Write this collection's search engine listing: a page title of at most 60 characters and a meta ` +
          `description of 140 to 160 characters that would make a shopper click. Put the most important words ` +
          `first; no quotation marks, no all-caps.` +
          voice(settings) +
          staff(request.input.instructions) +
          `\n\nCollection:\n${collectionFacts(request.subject.collection)}`,
      )
    case 'page.content': {
      const { kind, tone = 'neutral', length = 'medium', instructions } = request.input
      const page = request.subject.page
      const catalog = request.shop.catalog
      return base(
        'page_content',
        pageSchema,
        `${shop}Write the "${kind}" page for this shop's website. Tone: ${tone}. Length: ${LENGTHS[length]}. ` +
          `Use headings to break it up, but never open the body with the page's title: the page shows its title on its own. Policies, times, fees, addresses and contact details are not yours to make ` +
          `up: use only the ones in the staff's instructions, and where a page needs one that wasn't given, write ` +
          `a clear placeholder in square brackets such as [return window in days] for the shop to fill in.` +
          voice(settings) +
          staff(instructions) +
          `\n\nShop facts:\n` +
          JSON.stringify({
            name: request.shop.name,
            currency: request.shop.currency,
            website: request.shop.storefrontUrl ?? undefined,
          }) +
          (catalog ? `\n\nWhat the shop sells:\n${catalogFacts(catalog)}` : '') +
          (page?.body
            ? `\n\nThe page's current text, to improve rather than start over:\n${page.body.slice(0, 6000)}`
            : ''),
      )
    }
    case 'theme.copy': {
      const { fieldLabel, sectionName, currentText, richText, tone = 'neutral', instructions } = request.input
      const catalog = request.shop.catalog
      return base(
        'theme_copy',
        themeCopySchema,
        `${shop}Write storefront theme copy for the "${fieldLabel}" field` +
          (sectionName ? ` inside the "${sectionName}" section` : '') +
          `. Tone: ${tone}. ` +
          (richText
            ? 'Format as clean HTML using only <p>, <strong>, <em>, <ul> and <li>.'
            : 'Return plain text only (no HTML tags, no surrounding quotes).') +
          voice(settings) +
          staff(instructions) +
          (catalog ? `\n\nWhat the shop sells:\n${catalogFacts(catalog)}` : '') +
          (currentText ? `\n\nCurrent text to improve or match language:\n${currentText}` : ''),
      )
    }
    case 'theme.palette': {
      const { mood = 'neutral', instructions } = request.input
      const catalog = request.shop.catalog
      return base(
        'theme_palette',
        themePaletteSchema,
        `${shop}Suggest a cohesive 3-color storefront palette (primary accent, page background, body text) as #rrggbb hex values with strong readability contrast. Mood: ${mood}.` +
          voice(settings) +
          staff(instructions) +
          (catalog ? `\n\nWhat the shop sells:\n${catalogFacts(catalog)}` : ''),
      )
    }
  }
}
