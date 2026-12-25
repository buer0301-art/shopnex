// AI Store Diagnosis & Growth Doctor:
// Combines a 100% deterministic SQL store health scanner (zero hallucinations, instant metrics) with an AI strategic
// diagnosis engine that prioritizes P0/P1/P2 fixes and links each issue to a one-click remediation workflow.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { storefrontEvents } from '@shopnex/analytics/schema'
import { carrierServices, shippingRates } from '@shopnex/cart/schema'
import { htmlToText } from '@shopnex/catalog'
import {
  collections as collectionsTable,
  productCollections,
  productImages,
  productVariants,
  products as productsTable,
} from '@shopnex/catalog/schema'
import { pages as pagesTable } from '@shopnex/content/schema'
import { shops } from '@shopnex/core/schema'
import type { Conn } from '@shopnex/db'
import { orders as ordersTable } from '@shopnex/orders/schema'
import { paymentMethods } from '@shopnex/payments/schema'
import { shopThemes } from '@shopnex/theme/schema'
import * as builtin from './builtin'
import {
  AI_DIAGNOSIS_ACTIONS,
  AI_DIAGNOSIS_CATEGORIES,
  AI_DIAGNOSIS_PRIORITIES,
  type AI_DIAGNOSIS_TRUST_PAGES,
  aiDiagnosisReportSchema,
  type aiDiagnosisFactsSchema,
  type aiDiagnosisScoresSchema,
} from './ai.contract'
import { AiError } from './ai.errors'
import { aiGenerations } from './ai.schema'

export type DiagnosisFacts = z.infer<typeof aiDiagnosisFactsSchema>
export type DiagnosisScores = z.infer<typeof aiDiagnosisScoresSchema>
export type DiagnosisReport = z.infer<typeof aiDiagnosisReportSchema>
type TrustPageKind = (typeof AI_DIAGNOSIS_TRUST_PAGES)[number]

const SPAM_TITLE_REGEX = /\b(hot\s+sale|new\s+arrival|cheap|wholesale|free\s+shipping|dropship|202[4-9]\s+hot)\b/i

const TRUST_MATCHERS: Record<TrustPageKind, RegExp> = {
  shipping: /ship|delivery|dispatch|物流|配送|运费/i,
  returns: /return|refund|exchange|退货|退款|退换/i,
  privacy: /privacy|gdpr|data|隐私/i,
  terms: /term|condition|tos|条款|协议/i,
  about: /about|story|mission|关于|品牌故事/i,
  faq: /faq|question|help|常见问题|问答/i,
}

const clampScore = (value: number) => Math.max(0, Math.min(100, Math.round(value)))

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Deterministic store-wide health scan across catalog, SEO, storefront trust, checkout readiness & 30d funnel */
export async function scanFacts(shopId: string, conn: Conn): Promise<DiagnosisFacts> {
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

  const [
    [shop],
    products,
    images,
    variants,
    collections,
    collectionCounts,
    pages,
    themes,
    activePayments,
    activeRates,
    activeCarriers,
    recentOrders,
    funnelCounts,
    productEvents,
  ] = await Promise.all([
    conn.select({ currency: shops.currency }).from(shops).where(eq(shops.id, shopId)),
    conn
      .select({
        id: productsTable.id,
        title: productsTable.title,
        status: productsTable.status,
        description: productsTable.description,
        descriptionHtml: productsTable.descriptionHtml,
        seoTitle: productsTable.seoTitle,
        seoDescription: productsTable.seoDescription,
      })
      .from(productsTable)
      .where(and(eq(productsTable.shopId, shopId), eq(productsTable.status, 'active'))),
    conn
      .select({
        productId: productImages.productId,
        alt: productImages.alt,
      })
      .from(productImages)
      .innerJoin(productsTable, eq(productsTable.id, productImages.productId))
      .where(and(eq(productsTable.shopId, shopId), eq(productsTable.status, 'active'))),
    conn
      .select({
        productId: productVariants.productId,
        inventoryQuantity: productVariants.inventoryQuantity,
      })
      .from(productVariants)
      .innerJoin(productsTable, eq(productsTable.id, productVariants.productId))
      .where(and(eq(productsTable.shopId, shopId), eq(productsTable.status, 'active'))),
    conn
      .select({
        id: collectionsTable.id,
        title: collectionsTable.title,
        seoTitle: collectionsTable.seoTitle,
        seoDescription: collectionsTable.seoDescription,
      })
      .from(collectionsTable)
      .where(eq(collectionsTable.shopId, shopId)),
    conn
      .select({
        collectionId: productCollections.collectionId,
        n: count(),
      })
      .from(productCollections)
      .innerJoin(collectionsTable, eq(collectionsTable.id, productCollections.collectionId))
      .where(eq(collectionsTable.shopId, shopId))
      .groupBy(productCollections.collectionId),
    conn
      .select({ handle: pagesTable.handle, title: pagesTable.title, publishedAt: pagesTable.publishedAt })
      .from(pagesTable)
      .where(eq(pagesTable.shopId, shopId)),
    conn
      .select({
        id: shopThemes.id,
        role: shopThemes.role,
        draft: shopThemes.draft,
        published: shopThemes.published,
      })
      .from(shopThemes)
      .where(eq(shopThemes.shopId, shopId)),
    conn
      .select({ n: count() })
      .from(paymentMethods)
      .where(and(eq(paymentMethods.shopId, shopId), eq(paymentMethods.active, true), eq(paymentMethods.ready, true))),
    conn
      .select({ n: count() })
      .from(shippingRates)
      .where(and(eq(shippingRates.shopId, shopId), eq(shippingRates.active, true))),
    conn
      .select({ n: count() })
      .from(carrierServices)
      .where(
        and(eq(carrierServices.shopId, shopId), eq(carrierServices.active, true), eq(carrierServices.ready, true)),
      ),
    conn
      .select({
        n: count(),
        revenue: sql<number>`coalesce(sum(${ordersTable.totalCents}), 0)`,
      })
      .from(ordersTable)
      .where(and(eq(ordersTable.shopId, shopId), gte(ordersTable.createdAt, since30d))),
    conn
      .select({
        eventType: storefrontEvents.eventType,
        n: count(),
      })
      .from(storefrontEvents)
      .where(and(eq(storefrontEvents.shopId, shopId), gte(storefrontEvents.occurredAt, since30d)))
      .groupBy(storefrontEvents.eventType),
    conn
      .select({
        productId: storefrontEvents.productId,
        eventType: storefrontEvents.eventType,
        n: count(),
      })
      .from(storefrontEvents)
      .where(
        and(
          eq(storefrontEvents.shopId, shopId),
          gte(storefrontEvents.occurredAt, since30d),
          sql`${storefrontEvents.productId} is not null`,
          sql`${storefrontEvents.eventType} in ('view_item', 'add_to_cart')`,
        ),
      )
      .groupBy(storefrontEvents.productId, storefrontEvents.eventType),
  ])

  const imagesByProduct = new Map<string, { total: number; missingAlt: number }>()
  let missingAltImagesCount = 0
  for (const img of images) {
    const stat = imagesByProduct.get(img.productId) ?? { total: 0, missingAlt: 0 }
    stat.total += 1
    if (!img.alt?.trim()) {
      stat.missingAlt += 1
      missingAltImagesCount += 1
    }
    imagesByProduct.set(img.productId, stat)
  }

  const stockByProduct = new Map<string, { tracked: boolean; total: number }>()
  for (const v of variants) {
    const stat = stockByProduct.get(v.productId) ?? { tracked: false, total: 0 }
    if (v.inventoryQuantity === null) {
      // untracked variant means always purchasable
      stat.total += 999
    } else {
      stat.tracked = true
      stat.total += Math.max(0, v.inventoryQuantity)
    }
    stockByProduct.set(v.productId, stat)
  }

  const weakTitleProducts: { id: string; title: string }[] = []
  const thinDescriptionProducts: { id: string; title: string }[] = []
  const lowMediaProducts: { id: string; title: string }[] = []
  const outOfStockActiveProducts: { id: string; title: string }[] = []
  const missingSeoProducts: { id: string; title: string }[] = []
  const missingAltProducts: { id: string; title: string }[] = []
  const titleById = new Map<string, string>()

  for (const p of products) {
    titleById.set(p.id, p.title)
    const ref = { id: p.id, title: p.title }
    const trimmedTitle = p.title.trim()
    if (trimmedTitle.length < 15 || trimmedTitle.length > 110 || SPAM_TITLE_REGEX.test(trimmedTitle)) {
      weakTitleProducts.push(ref)
    }
    const descText = p.descriptionHtml ? htmlToText(p.descriptionHtml) : (p.description ?? '')
    if (descText.trim().length < 50) {
      thinDescriptionProducts.push(ref)
    }
    const imgStat = imagesByProduct.get(p.id)
    if (!imgStat || imgStat.total <= 1) {
      lowMediaProducts.push(ref)
    }
    if (imgStat && imgStat.missingAlt > 0) {
      missingAltProducts.push(ref)
    }
    if (!p.seoTitle?.trim() || !p.seoDescription?.trim()) {
      missingSeoProducts.push(ref)
    }
    const stock = stockByProduct.get(p.id)
    if (stock?.tracked && stock.total <= 0) {
      outOfStockActiveProducts.push(ref)
    }
  }

  const countByCollection = new Map(collectionCounts.map((c) => [c.collectionId, Number(c.n)]))
  const missingSeoCollections: { id: string; title: string }[] = []
  const emptyCollections: { id: string; title: string }[] = []
  for (const col of collections) {
    const ref = { id: col.id, title: col.title }
    if (!col.seoTitle?.trim() || !col.seoDescription?.trim()) {
      missingSeoCollections.push(ref)
    }
    if ((countByCollection.get(col.id) ?? 0) === 0) {
      emptyCollections.push(ref)
    }
  }

  const liveTheme = themes.find((t) => t.role === 'live') ?? themes[0] ?? null
  const themeDoc = liveTheme?.published ?? liveTheme?.draft ?? null
  const homeSectionsCount = themeDoc?.pages?.home?.sections?.filter((s) => !s.disabled).length ?? 0

  const publishedPages = pages.filter((p) => p.publishedAt !== null)
  const missingTrustPages = (Object.keys(TRUST_MATCHERS) as TrustPageKind[]).filter((kind) => {
    const matcher = TRUST_MATCHERS[kind]
    return !publishedPages.some((p) => matcher.test(p.handle) || matcher.test(p.title))
  })

  const eventMap = new Map(funnelCounts.map((f) => [f.eventType, Number(f.n)]))
  const perProductPerf = new Map<string, { views: number; carts: number }>()
  for (const ev of productEvents) {
    if (!ev.productId) continue
    const entry = perProductPerf.get(ev.productId) ?? { views: 0, carts: 0 }
    if (ev.eventType === 'view_item') entry.views += Number(ev.n)
    if (ev.eventType === 'add_to_cart') entry.carts += Number(ev.n)
    perProductPerf.set(ev.productId, entry)
  }

  const highTrafficLowCartProducts = [...perProductPerf.entries()]
    .filter(([id, stats]) => titleById.has(id) && stats.views >= 8 && stats.carts / stats.views < 0.03)
    .sort((a, b) => b[1].views - a[1].views)
    .slice(0, 5)
    .map(([id, stats]) => ({
      id,
      title: titleById.get(id)!,
      views: stats.views,
      carts: stats.carts,
    }))

  return {
    activeProductsCount: products.length,
    weakTitleProducts: weakTitleProducts.slice(0, 30),
    thinDescriptionProducts: thinDescriptionProducts.slice(0, 30),
    lowMediaProducts: lowMediaProducts.slice(0, 30),
    outOfStockActiveProducts: outOfStockActiveProducts.slice(0, 30),
    missingSeoProducts: missingSeoProducts.slice(0, 40),
    missingSeoCollections: missingSeoCollections.slice(0, 30),
    missingAltProducts: missingAltProducts.slice(0, 40),
    missingAltImagesCount,
    emptyCollections: emptyCollections.slice(0, 20),
    liveThemeId: liveTheme?.id ?? null,
    homeSectionsCount,
    missingTrustPages,
    hasActivePaymentMethod: Number(activePayments[0]?.n ?? 0) > 0,
    hasActiveShipping: Number(activeRates[0]?.n ?? 0) > 0 || Number(activeCarriers[0]?.n ?? 0) > 0,
    funnel30d: {
      productViews: eventMap.get('view_item') ?? 0,
      addToCarts: eventMap.get('add_to_cart') ?? 0,
      checkoutsStarted: eventMap.get('begin_checkout') ?? 0,
      ordersPlaced: Number(recentOrders[0]?.n ?? 0),
      revenueCents: Number(recentOrders[0]?.revenue ?? 0),
      currency: shop?.currency ?? 'USD',
    },
    highTrafficLowCartProducts,
  }
}

/** Transparent, deterministic baseline scores (0-100) calculated directly from real store facts */
export function computeBaselineScores(facts: DiagnosisFacts): DiagnosisScores {
  const total = Math.max(1, facts.activeProductsCount)

  let catalog = facts.activeProductsCount === 0 ? 35 : 100
  if (facts.activeProductsCount > 0) {
    catalog -= (facts.weakTitleProducts.length / total) * 30
    catalog -= (facts.thinDescriptionProducts.length / total) * 35
    catalog -= (facts.lowMediaProducts.length / total) * 20
    catalog -= (facts.outOfStockActiveProducts.length / total) * 15
  }

  let seo = facts.activeProductsCount === 0 ? 45 : 100
  if (facts.activeProductsCount > 0) {
    seo -= (facts.missingSeoProducts.length / total) * 45
    seo -= (facts.missingAltProducts.length / total) * 25
  }
  seo -= Math.min(20, facts.missingSeoCollections.length * 4)
  seo -= Math.min(10, facts.emptyCollections.length * 3)

  let trust = 100
  if (!facts.liveThemeId) trust -= 25
  else if (facts.homeSectionsCount < 3) trust -= 12
  if (!facts.hasActivePaymentMethod) trust -= 25
  if (!facts.hasActiveShipping) trust -= 20
  trust -= facts.missingTrustPages.length * 6

  let conversion = 85
  if (!facts.hasActivePaymentMethod || !facts.hasActiveShipping) conversion -= 30
  conversion -= facts.highTrafficLowCartProducts.length * 7
  if (facts.funnel30d.addToCarts >= 10 && facts.funnel30d.ordersPlaced === 0) conversion -= 20

  const scores = {
    catalog: clampScore(catalog),
    seo: clampScore(seo),
    trust: clampScore(trust),
    conversion: clampScore(conversion),
  }

  return {
    overall: clampScore(
      scores.catalog * 0.3 + scores.seo * 0.25 + scores.trust * 0.25 + scores.conversion * 0.2,
    ),
    ...scores,
  }
}

export async function latest(shopId: string, conn: Conn) {
  const [facts, [saved]] = await Promise.all([
    scanFacts(shopId, conn),
    conn
      .select({ output: aiGenerations.output, createdAt: aiGenerations.createdAt })
      .from(aiGenerations)
      .where(
        and(
          eq(aiGenerations.shopId, shopId),
          eq(aiGenerations.capability, 'shop.diagnosis'),
          eq(aiGenerations.status, 'succeeded'),
        ),
      )
      .orderBy(desc(aiGenerations.createdAt))
      .limit(1),
  ])

  const baselineScores = computeBaselineScores(facts)
  const parsedReport = saved?.output ? aiDiagnosisReportSchema.safeParse(saved.output) : null

  return {
    facts,
    baselineScores,
    report: parsedReport?.success ? parsedReport.data : null,
    generatedAt: parsedReport?.success ? (saved?.createdAt ?? null) : null,
  }
}

const aiDiagnosisPromptSchema = z.object({
  scores: z.object({
    overall: z.number().describe('Overall store health score 0-100 anchored near the baseline metrics'),
    catalog: z.number().describe('Product listing & visual quality score 0-100'),
    seo: z.number().describe('Search engine visibility & metadata score 0-100'),
    trust: z.number().describe('Storefront design, policies & checkout readiness score 0-100'),
    conversion: z.number().describe('Conversion funnel & merchandising score 0-100'),
  }),
  executiveSummary: z
    .string()
    .describe('2 to 3 crisp sentences summarizing the shop’s biggest revenue leaks and highest-ROI wins'),
  issues: z
    .array(
      z.object({
        priority: z.enum(AI_DIAGNOSIS_PRIORITIES),
        category: z.enum(AI_DIAGNOSIS_CATEGORIES),
        title: z.string().describe('Clear, specific issue headline with exact counts from facts'),
        impact: z.string().describe('1 sentence explaining how this hurts search traffic, trust or conversion'),
        recommendation: z.string().describe('Concrete, actionable fix'),
        actionType: z.enum(AI_DIAGNOSIS_ACTIONS),
        targetId: z
          .string()
          .nullable()
          .describe('Specific productId or themeId when actionType is open_product or open_theme_editor; null otherwise'),
      }),
    )
    .describe('3 to 8 prioritized issues ordered P0 first, grounded strictly in the scanned store facts'),
})

export async function run(
  shopId: string,
  userId: string | null | undefined,
  conn: Conn,
  locale?: 'en' | 'zh-CN',
) {
  const textAi = await builtin.active(shopId, conn)
  if (!textAi) {
    throw new AiError(
      'CAPABILITY_UNAVAILABLE',
      locale === 'zh-CN' ? '请先在「设置 → AI」中开启 AI 功能。' : 'Turn on AI in Settings → AI first.',
    )
  }

  const facts = await scanFacts(shopId, conn)
  const baselineScores = computeBaselineScores(facts)
  const id = randomUUID()
  const started = Date.now()

  const languageRule =
    locale === 'zh-CN'
      ? 'Write executiveSummary and every issue title, impact, and recommendation in Simplified Chinese (简体中文). Keep enum values (priority, category, actionType) and IDs unchanged.\n'
      : 'Write executiveSummary and every issue title, impact, and recommendation in English.\n'

  const promptText =
    `Analyze this DTC online store's real health scan and produce an actionable growth & conversion diagnosis.\n` +
    languageRule +
    (textAi.brandVoice ? `Shop brand voice: ${textAi.brandVoice}\n` : '') +
    `\nBaseline objective scores: ${JSON.stringify(baselineScores)}\n` +
    `\nScanned Store Facts (100% ground truth — never invent counts that conflict with these):\n` +
    JSON.stringify(facts, null, 2) +
    `\n\nAction mapping rules:\n` +
    `- Missing product SEO, weak titles or thin descriptions → actionType: "batch_optimize_products"\n` +
    `- Missing image alt text → actionType: "batch_generate_alt"\n` +
    `- Missing trust/policy pages (shipping, returns, privacy, terms, about, faq) → actionType: "create_trust_pages"\n` +
    `- Homepage/theme layout or trust section improvements → actionType: "open_theme_editor" (targetId: liveThemeId)\n` +
    `- Specific high-traffic low-cart product → actionType: "open_product" (targetId: that product's id)\n` +
    `- Missing payment method → actionType: "open_payments_settings"\n` +
    `- Missing shipping rate → actionType: "open_shipping_settings"`

  let report: DiagnosisReport
  let usage: { model?: string; inputTokens?: number; outputTokens?: number } | undefined
  try {
    const res = await textAi.runStructured({
      name: 'shop_diagnosis',
      system:
        'You are a principal DTC e-commerce CRO, SEO and growth auditor. Base every finding strictly on the provided store scan facts.',
      schema: aiDiagnosisPromptSchema,
      text: promptText,
      maxTokens: 6144,
    })
    report = {
      scores: {
        overall: clampScore(res.output.scores.overall),
        catalog: clampScore(res.output.scores.catalog),
        seo: clampScore(res.output.scores.seo),
        trust: clampScore(res.output.scores.trust),
        conversion: clampScore(res.output.scores.conversion),
      },
      executiveSummary: res.output.executiveSummary,
      issues: res.output.issues,
    }
    usage = res.usage
  } catch (error) {
    const errorMessage = message(error).slice(0, 500)
    await conn.insert(aiGenerations).values({
      id,
      shopId,
      appId: null,
      capability: 'shop.diagnosis',
      subjectType: 'shop',
      subjectId: null,
      input: { baselineScores },
      status: 'failed',
      errorMessage,
      userId: userId ?? null,
      durationMs: Date.now() - started,
    })
    throw new AiError('PROVIDER_FAILED', `Store diagnosis failed: ${errorMessage}`)
  }

  const now = new Date()
  await conn.insert(aiGenerations).values({
    id,
    shopId,
    appId: null,
    capability: 'shop.diagnosis',
    subjectType: 'shop',
    subjectId: null,
    input: { baselineScores },
    output: report,
    usage: usage ?? null,
    status: 'succeeded',
    userId: userId ?? null,
    durationMs: Date.now() - started,
    createdAt: now,
  })

  return {
    facts,
    baselineScores,
    report,
    generatedAt: now,
  }
}
