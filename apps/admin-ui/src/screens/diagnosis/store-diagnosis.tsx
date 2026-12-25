// Store Diagnosis & AI Growth Doctor: instant store-wide audit across catalog quality, SEO, storefront trust,
// checkout readiness and 30-day funnel bottlenecks, paired with one-click AI remediation workflows.
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  SparklesIcon,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { AiOutput } from '@shopnex/marketplace-sdk/ai'
import { sanitizePreviewHtml, useAiProviders } from '@/components/admin/ai-dialog'
import { PageHeader } from '@/components/admin/page-header'
import { LoadError } from '@/components/not-found'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDate } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { client, orpc, type Outputs } from '@/lib/orpc'

type DiagnosisData = Outputs['admin']['ai']['diagnosis']['latest']
type Issue = NonNullable<DiagnosisData['report']>['issues'][number]

const PAGE_TITLES: Record<string, string> = {
  shipping: 'Shipping Policy',
  returns: 'Returns & Refunds',
  privacy: 'Privacy Policy',
  terms: 'Terms of Service',
  about: 'About Us',
  faq: 'Frequently Asked Questions',
}

const ISSUE_CATEGORY_LABELS: Record<Issue['category'], string> = {
  catalog: 'Catalog',
  seo: 'SEO',
  trust: 'Trust',
  conversion: 'Conversion',
}

function scoreTone(score: number) {
  if (score >= 85) return 'text-emerald-600 dark:text-emerald-400'
  if (score >= 65) return 'text-amber-600 dark:text-amber-400'
  return 'text-destructive'
}

export function StoreDiagnosis() {
  const { t, locale } = useAdminLocale()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const aiProviders = useAiProviders('product.description')
  const aiEnabled = aiProviders.length > 0

  const listSep = locale === 'zh-CN' ? '、' : ', '
  const pageTitle = (kind: string) => t(PAGE_TITLES[kind] ?? kind)

  const diagnosis = useQuery(orpc.admin.ai.diagnosis.latest.queryOptions())
  const runAiAudit = useMutation({
    ...orpc.admin.ai.diagnosis.run.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(orpc.admin.ai.diagnosis.latest.queryKey(), next)
      toast.success(t('AI deep store diagnosis completed'))
    },
    onError: (err) => toast.error(err.message),
  })

  const [fixingAction, setFixingAction] = useState<string | null>(null)
  const [fixProgress, setFixProgress] = useState('')

  if (diagnosis.isPending) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('Store diagnosis')} />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (diagnosis.error) {
    return <LoadError error={diagnosis.error} noun="Store diagnosis" back={{ to: '/admin', label: 'Home' }} />
  }

  const { facts, baselineScores, report, generatedAt } = diagnosis.data
  const scores = report?.scores ?? baselineScores

  const productsNeedingOptimization = [
    ...new Map(
      [...facts.missingSeoProducts, ...facts.weakTitleProducts, ...facts.thinDescriptionProducts].map((p) => [p.id, p]),
    ).values(),
  ]

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.admin.ai.diagnosis.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.products.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.pages.key() }),
    ])
  }

  const runBatchProductFix = async () => {
    if (!aiEnabled) {
      toast.error(t('Turn on AI under Settings → AI first'))
      return
    }
    const batch = productsNeedingOptimization.slice(0, 15)
    if (batch.length === 0) return
    setFixingAction('batch_optimize_products')
    let fixed = 0
    for (let i = 0; i < batch.length; i++) {
      const target = batch[i]!
      setFixProgress(t('Optimizing {current}/{total}: {title}', { current: i + 1, total: batch.length, title: target.title }))
      try {
        const res = await client.admin.ai.run({
          capability: 'product.optimize_full',
          productId: target.id,
          input: {},
        })
        const out = res.output as AiOutput<'product.optimize_full'>
        await client.admin.products.update({
          id: target.id,
          title: out.title,
          descriptionHtml: sanitizePreviewHtml(out.descriptionHtml),
          description: null,
          seo: { title: out.seo.title, description: out.seo.description },
          ...(out.tags.length > 0 && { tags: out.tags }),
        })
        fixed += 1
      } catch {
        // continue batch
      }
    }
    setFixingAction(null)
    setFixProgress('')
    await refreshAll()
    toast.success(t('AI optimized {count} product listing(s)', { count: fixed }))
  }

  const runBatchAltFix = async () => {
    if (!aiEnabled) {
      toast.error(t('Turn on AI under Settings → AI first'))
      return
    }
    const batch = facts.missingAltProducts.slice(0, 15)
    if (batch.length === 0) return
    setFixingAction('batch_generate_alt')
    let fixed = 0
    for (let i = 0; i < batch.length; i++) {
      const target = batch[i]!
      setFixProgress(t('Writing alt text {current}/{total}: {title}', { current: i + 1, total: batch.length, title: target.title }))
      try {
        const prod = await client.admin.products.get({ id: target.id })
        const res = await client.admin.ai.run({
          capability: 'product.image_alt',
          productId: target.id,
          input: { onlyMissing: true },
        })
        const out = res.output as AiOutput<'product.image_alt'>
        if (out.images.length > 0) {
          const nextImages = prod.images.map((img, pos) => ({
            url: img.url,
            alt: out.images.find((a) => a.position === pos)?.alt ?? img.alt,
          }))
          await client.admin.products.update({ id: target.id, images: nextImages })
          fixed += 1
        }
      } catch {
        // continue batch
      }
    }
    setFixingAction(null)
    setFixProgress('')
    await refreshAll()
    toast.success(t('Generated missing image alt text across {count} product(s)', { count: fixed }))
  }

  const runCreateTrustPages = async () => {
    if (!aiEnabled) {
      toast.error(t('Turn on AI under Settings → AI first'))
      return
    }
    if (facts.missingTrustPages.length === 0) return
    setFixingAction('create_trust_pages')
    let created = 0
    for (let i = 0; i < facts.missingTrustPages.length; i++) {
      const kind = facts.missingTrustPages[i]!
      setFixProgress(t('Drafting {page} ({current}/{total})…', { page: pageTitle(kind), current: i + 1, total: facts.missingTrustPages.length }))
      try {
        const res = await client.admin.ai.run({
          capability: 'page.content',
          input: { kind },
        })
        const out = res.output as AiOutput<'page.content'>
        await client.admin.pages.create({
          title: out.title || pageTitle(kind),
          handle: kind,
          bodyHtml: sanitizePreviewHtml(out.bodyHtml),
          published: true,
        })
        created += 1
      } catch {
        // continue batch
      }
    }
    setFixingAction(null)
    setFixProgress('')
    await refreshAll()
    toast.success(t('Created {count} store policy & trust page(s) — review placeholders under Online Store → Pages', { count: created }))
  }

  const executeIssueAction = (actionType: Issue['actionType'], targetId?: string | null) => {
    switch (actionType) {
      case 'batch_optimize_products':
        return void runBatchProductFix()
      case 'batch_generate_alt':
        return void runBatchAltFix()
      case 'create_trust_pages':
        return void runCreateTrustPages()
      case 'open_theme_editor': {
        const tid = targetId || facts.liveThemeId
        if (tid) return void navigate({ to: '/admin/online-store/editor/$id', params: { id: tid } })
        return void navigate({ to: '/admin/online-store' })
      }
      case 'open_product':
        if (targetId) return void navigate({ to: '/admin/products/$id', params: { id: targetId } })
        return void navigate({ to: '/admin/products' })
      case 'open_payments_settings':
        return void navigate({ to: '/admin/settings/payments' })
      case 'open_shipping_settings':
        return void navigate({ to: '/admin/settings/shipping' })
      case 'open_products_list':
        return void navigate({ to: '/admin/products' })
    }
  }

  const actionLabel = (actionType: Issue['actionType']) => {
    switch (actionType) {
      case 'batch_optimize_products':
        return `✨ ${t('Auto-fix listings with AI')}`
      case 'batch_generate_alt':
        return `✨ ${t('Auto-fill missing image alt')}`
      case 'create_trust_pages':
        return `✨ ${t('Draft missing trust pages')}`
      case 'open_theme_editor':
        return t('Open Theme AI Designer')
      case 'open_product':
        return t('Optimize product')
      case 'open_payments_settings':
        return t('Configure payments')
      case 'open_shipping_settings':
        return t('Configure shipping')
      case 'open_products_list':
        return t('View products')
    }
  }

  const checkoutBlockerReason = !facts.hasActivePaymentMethod && !facts.hasActiveShipping
    ? t('No active payment method or shipping rate')
    : !facts.hasActivePaymentMethod
      ? t('No active payment method enabled')
      : t('No active shipping rate configured')

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        title={t('Store diagnosis')}
        actions={
          <div className="flex items-center gap-2">
            {!aiEnabled ? (
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/admin/settings/ai" />}>
                <SparklesIcon />
                {t('Turn on AI in Settings')}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={() => runAiAudit.mutate({ locale })}
                disabled={runAiAudit.isPending || fixingAction !== null}
              >
                <SparklesIcon />
                {runAiAudit.isPending ? t('Running AI audit…') : t('Run AI Deep Diagnosis')}
              </Button>
            )}
          </div>
        }
      />

      {fixingAction && (
        <div className="flex items-center justify-between rounded-xl border border-primary/50 bg-primary/5 px-4 py-3 text-sm">
          <span className="font-medium text-primary">✨ {fixProgress || t('Running AI one-click remediation…')}</span>
          <span className="text-xs text-muted-foreground">{t('Please keep this tab open')}</span>
        </div>
      )}

      {/* Overall health & 4 pillars */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-4">
          <CardHeader>
            <CardTitle>{t('Overall Store Health')}</CardTitle>
            <CardDescription>
              {generatedAt ? t('Last AI report: {date}', { date: formatDate(generatedAt, locale) }) : t('Live deterministic scan')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className={`text-4xl font-bold tabular-nums ${scoreTone(scores.overall)}`}>
              {scores.overall}
              <span className="text-lg font-normal text-muted-foreground"> / 100</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {report?.executiveSummary ??
                t('Live health audit across product listings, search SEO, storefront trust policies and 30-day funnel conversion.')}
            </p>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 gap-3 lg:col-span-8 sm:grid-cols-4">
          {(
            [
              ['catalog', t('Catalog & Copy'), scores.catalog, t('{count} active products', { count: facts.activeProductsCount })],
              ['seo', t('SEO & Search'), scores.seo, t('{count} missing SEO', { count: facts.missingSeoProducts.length })],
              ['trust', t('Trust & Theme'), scores.trust, t('{count} missing policies', { count: facts.missingTrustPages.length })],
              [
                'funnel',
                t('30d Funnel'),
                scores.conversion,
                t('{count} orders ({revenue})', {
                  count: facts.funnel30d.ordersPlaced,
                  revenue: formatMoney(facts.funnel30d.revenueCents, facts.funnel30d.currency, locale),
                }),
              ],
            ] as const
          ).map(([key, label, score, sub]) => (
            <Card key={key}>
              <CardHeader className="pb-2">
                <CardDescription>{label}</CardDescription>
                <CardTitle className={`text-2xl tabular-nums ${scoreTone(score)}`}>{score}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs text-muted-foreground">{sub}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Deterministic One-Click Remediation Center */}
      <Card>
        <CardHeader>
          <CardTitle>{t('Live Store Findings & One-Click Fixes')}</CardTitle>
          <CardDescription>
            {t('Real-time checks directly from your catalog, storefront pages, checkout settings and analytics.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {productsNeedingOptimization.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Badge variant="secondary">{t('Catalog & SEO')}</Badge>
                  {t('{count} active product(s) have weak titles, thin descriptions or missing SEO metadata', {
                    count: productsNeedingOptimization.length,
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('Examples: {examples}', {
                    examples: productsNeedingOptimization.slice(0, 3).map((p) => p.title).join(listSep),
                  })}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!aiEnabled || fixingAction !== null}
                onClick={() => void runBatchProductFix()}
              >
                <SparklesIcon />
                {t('Auto-optimize listings ({count})', { count: Math.min(15, productsNeedingOptimization.length) })}
              </Button>
            </div>
          )}

          {facts.missingAltImagesCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Badge variant="secondary">{t('Image SEO')}</Badge>
                  {t('{images} product image(s) across {products} product(s) lack alt text', {
                    images: facts.missingAltImagesCount,
                    products: facts.missingAltProducts.length,
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('Hurts Google Images ranking and screen-reader accessibility.')}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!aiEnabled || fixingAction !== null}
                onClick={() => void runBatchAltFix()}
              >
                <SparklesIcon />
                {t('Auto-fill image alt text')}
              </Button>
            </div>
          )}

          {facts.missingTrustPages.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Badge variant="secondary">{t('Buyer Trust')}</Badge>
                  {t('Missing essential store trust pages: {pages}', {
                    pages: facts.missingTrustPages.map((k) => pageTitle(k)).join(listSep),
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('Shoppers abandon checkout when shipping times, return windows and privacy policies are missing.')}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!aiEnabled || fixingAction !== null}
                onClick={() => void runCreateTrustPages()}
              >
                <SparklesIcon />
                {t('AI draft {count} policy page(s)', { count: facts.missingTrustPages.length })}
              </Button>
            </div>
          )}

          {(!facts.hasActivePaymentMethod || !facts.hasActiveShipping) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium text-destructive">
                  <AlertTriangleIcon className="size-4" />
                  {t('Checkout readiness blocker: {reason}', { reason: checkoutBlockerReason })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('Buyers cannot complete checkout until payment and shipping are active.')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!facts.hasActivePaymentMethod && (
                  <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/admin/settings/payments" />}>
                    {t('Set up Payments')}
                  </Button>
                )}
                {!facts.hasActiveShipping && (
                  <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/admin/settings/shipping" />}>
                    {t('Set up Shipping')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {facts.highTrafficLowCartProducts.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Badge variant="outline">{t('Conversion Leak')}</Badge>
                  {t('“{title}” had {views} views in 30d but only {carts} add-to-cart(s)', {
                    title: p.title,
                    views: p.views,
                    carts: p.carts,
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('Upgrade product hero photos, translate image callouts and sharpen benefit bullets.')}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                nativeButton={false}
                render={<Link to="/admin/products/$id" params={{ id: p.id }} />}
              >
                {t('Optimize product')} <ArrowRightIcon className="size-3.5" />
              </Button>
            </div>
          ))}

          {productsNeedingOptimization.length === 0 &&
            facts.missingAltImagesCount === 0 &&
            facts.missingTrustPages.length === 0 &&
            facts.hasActivePaymentMethod &&
            facts.hasActiveShipping &&
            facts.highTrafficLowCartProducts.length === 0 && (
              <div className="flex items-center gap-2.5 rounded-lg border bg-emerald-500/5 p-4 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2Icon className="size-5 shrink-0" />
                <span>{t('All automated catalog, SEO, policy and checkout health checks passed!')}</span>
              </div>
            )}
        </CardContent>
      </Card>

      {/* AI Strategic Prescriptions */}
      {report && report.issues.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('AI Growth & CRO Prescription')}</CardTitle>
            <CardDescription>{t('Prioritized recommendations tailored to your store’s current state.')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {report.issues.map((issue, idx) => (
              <div key={idx} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3.5">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={issue.priority === 'P0' ? 'default' : 'secondary'}>{issue.priority}</Badge>
                    <Badge variant="outline">
                      {t(ISSUE_CATEGORY_LABELS[issue.category])}
                    </Badge>
                    <span className="font-medium">{issue.title}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <strong>{t('Impact:')}</strong> {issue.impact}
                  </p>
                  <p className="text-xs">
                    <strong>{t('Recommendation:')}</strong> {issue.recommendation}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={fixingAction !== null}
                  onClick={() => executeIssueAction(issue.actionType, issue.targetId)}
                >
                  {actionLabel(issue.actionType)}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
