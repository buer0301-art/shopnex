import type { Message } from '@shopnex/admin-i18n'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BarChart3Icon, ExternalLinkIcon, SettingsIcon } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { orpc, type Outputs } from '@/lib/orpc'

type Analytics = Outputs['admin']['analytics']
type Behavior = Analytics['behavior']
type Day = Behavior['series'][number]

const ranges = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
] as const
const metrics = [
  ['pageViews', 'Page views'],
  ['visitors', 'Unique visitors'],
  ['sessions', 'Sessions'],
  ['bounceRate', 'Bounce rate'],
  ['conversionRate', 'Purchase conversion rate'],
] as const satisfies readonly [keyof NonNullable<Behavior['previous']>, Message][]
const steps = {
  visits: 'Store visits',
  view_item: 'Product views',
  add_to_cart: 'Added to cart',
  begin_checkout: 'Started checkout',
  purchase: 'Purchased',
} as const satisfies Record<Analytics['funnel'][number]['step'], Message>
const devices = { desktop: 'Desktop', mobile: 'Mobile', tablet: 'Tablet' } as const
const trends = [
  ['pageViews', 'Page views', 'stroke-brand fill-brand'],
  ['visitors', 'Unique visitors', 'stroke-sky-600 fill-sky-600'],
  ['sessions', 'Sessions', 'stroke-emerald-600 fill-emerald-600'],
  ['conversions', 'Purchases', 'stroke-amber-600 fill-amber-600'],
] as const

export function AnalyticsDashboard({ storefrontUrl, canManage }: { storefrontUrl: string | null; canManage: boolean }) {
  const { t } = useAdminLocale()
  const [days, setDays] = useState<(typeof ranges)[number]['days']>(30)
  const [sort, setSort] = useState<'views' | 'low_conversion'>('views')
  const [zeroOnly, setZeroOnly] = useState(false)
  const input = { days, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  const behavior = useQuery(orpc.admin.analytics.behavior.queryOptions({ input }))
  const funnel = useQuery(orpc.admin.analytics.funnel.queryOptions({ input }))
  const products = useQuery(orpc.admin.analytics.products.queryOptions({ input: { ...input, sort } }))
  const sources = useQuery(orpc.admin.analytics.sources.queryOptions({ input }))
  const searches = useQuery(orpc.admin.analytics.searches.queryOptions({ input: { ...input, zeroOnly } }))

  return (
    <div className="space-y-5 pb-6">
      <PageHeader
        title="Analytics"
        actions={
          canManage && (
            <Button size="sm" variant="outline" render={<Link to="/admin/settings/tracking" />} nativeButton={false}>
              <SettingsIcon />
              {t('Tracking and pixels')}
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t('See how visitors discover your store and become buyers.')}</p>
        <div className="inline-flex gap-1 rounded-lg bg-muted/65 p-1" role="group" aria-label={t('Date range')}>
          {ranges.map((range) => (
            <Button
              key={range.days}
              size="sm"
              variant={days === range.days ? 'secondary' : 'ghost'}
              aria-pressed={days === range.days}
              onClick={() => setDays(range.days)}
            >
              {t(range.label)}
            </Button>
          ))}
        </div>
      </div>

      {behavior.isPending && <Skeleton className="h-24 w-full" />}
      {behavior.isError && <ReportError retry={() => void behavior.refetch()} />}
      {behavior.data && (
        <>
          {behavior.data.sessions === 0 && (
            <Card className="border-dashed">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <BarChart3Icon className="size-4 text-brand" />
                  {t('No storefront activity yet')}
                </CardTitle>
                <CardDescription>
                  {t(
                    'Data appears once visitors browse your live shop with analytics consent. Theme previews and excluded browsers are skipped.',
                  )}
                </CardDescription>
              </CardHeader>
              {storefrontUrl && (
                <CardContent>
                  <Button
                    variant="outline"
                    size="sm"
                    render={<a href={storefrontUrl} target="_blank" rel="noopener" />}
                    nativeButton={false}
                  >
                    {t('View store')} <ExternalLinkIcon />
                  </Button>
                </CardContent>
              )}
            </Card>
          )}
          <Kpis data={behavior.data} />
          <Card>
            <CardHeader>
              <CardTitle>{t('Storefront traffic trends')}</CardTitle>
            </CardHeader>
            <CardContent>
              <Trend series={behavior.data.series} />
            </CardContent>
          </Card>
        </>
      )}

      <Panel
        title="Purchase funnel"
        description="Each step includes sessions that reached it or any later step."
        state={funnel}
      >
        {funnel.data && <Funnel stepsData={funnel.data} />}
      </Panel>
      <Panel
        title="Product performance"
        state={products}
        action={
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            {t('Sort by')}
            <select
              className="rounded-md border bg-background px-2 py-1.5 text-foreground"
              value={sort}
              onChange={(event) => setSort(event.target.value === 'low_conversion' ? 'low_conversion' : 'views')}
            >
              <option value="views">{t('Most viewed')}</option>
              <option value="low_conversion">{t('High views, low conversion')}</option>
            </select>
          </label>
        }
      >
        <Products rows={products.data ?? []} />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title="Traffic sources"
          description="Source and device come from the first event in each session."
          state={sources}
        >
          <Breakdown
            rows={(sources.data?.sources ?? []).map((row) => ({
              label: row.source === 'direct' ? t('Direct traffic') : row.source,
              ...row,
            }))}
          />
        </Panel>
        <Panel title="Devices" state={sources}>
          <Breakdown
            rows={(sources.data?.devices ?? []).map((row) => ({ label: t(devices[row.deviceType]), ...row }))}
          />
        </Panel>
      </div>

      <Panel
        title="Store search terms"
        state={searches}
        action={
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={zeroOnly} onChange={(event) => setZeroOnly(event.target.checked)} />
            {t('Only searches with zero results')}
          </label>
        }
      >
        <Searches rows={searches.data ?? []} />
      </Panel>
    </div>
  )
}

function ReportError({ retry }: { retry: () => void }) {
  const { t } = useAdminLocale()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm" role="alert">
      <span className="text-destructive">{t('Could not load this report.')}</span>
      <Button size="sm" variant="outline" onClick={retry}>
        {t('Try again')}
      </Button>
    </div>
  )
}

function Panel({
  title,
  description,
  action,
  state,
  children,
}: {
  title: Message
  description?: Message
  action?: ReactNode
  state: { isError: boolean; isPending: boolean; refetch: () => Promise<unknown> }
  children: ReactNode
}) {
  const { t } = useAdminLocale()
  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>{t(title)}</CardTitle>
          {description && <CardDescription>{t(description)}</CardDescription>}
        </div>
        {action}
      </CardHeader>
      <CardContent>
        {state.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : state.isError ? (
          <ReportError retry={() => void state.refetch()} />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}

function useFormat() {
  const { locale, number } = useAdminLocale()
  const fmt = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  return { number, percent: (value: number | null) => (value === null ? '—' : fmt.format(value)) }
}

function Kpis({ data }: { data: Behavior }) {
  const { t, locale } = useAdminLocale()
  const { number, percent } = useFormat()
  const changeFormat = new Intl.NumberFormat(locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  })
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {metrics.map(([key, label]) => {
          const value = data[key]
          const prior = data.previous?.[key]
          const delta =
            prior === undefined || prior === null || value === null
              ? null
              : prior === 0
                ? value === 0
                  ? 0
                  : null
                : (value - prior) / prior
          return (
            <div key={key} className="rounded-xl border bg-card p-4 shadow-card">
              <h2 className="text-sm font-medium text-muted-foreground">{t(label)}</h2>
              <div className="mt-2 text-2xl font-semibold leading-none tabular-nums">
                {key === 'bounceRate' || key === 'conversionRate' ? percent(value) : number(value ?? 0)}
              </div>
              <div className="mt-3 text-xs tabular-nums text-muted-foreground">
                {delta === null ? '—' : t('{change} vs previous period', { change: changeFormat.format(delta) })}
              </div>
            </div>
          )
        })}
      </div>
      {!data.hasCompletePreviousPeriod && (
        <p className="text-xs text-muted-foreground">
          {t('More history is needed to compare with the previous period.')}
        </p>
      )}
    </div>
  )
}

function Trend({ series }: { series: Day[] }) {
  const { t, locale } = useAdminLocale()
  const { number } = useFormat()
  const id = useId()
  const [hover, setHover] = useState<number | null>(null)
  const width = 640
  const height = 178
  const top = Math.max(4, Math.ceil(Math.max(0, ...series.flatMap((day) => trends.map(([key]) => day[key]))) / 4) * 4)
  const x = (index: number) => (width * index) / Math.max(1, series.length - 1)
  const y = (count: number) => height * (1 - count / top)
  const buckets = [0, top / 4, top / 2, (3 * top) / 4, top]
  const date = (day: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
      new Date(day + 'T00:00:00Z'),
    )
  const selected = Math.min(hover ?? series.length - 1, series.length - 1)
  const current = series[selected]

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-3 text-xs sm:gap-5">
        {trends.map(([key, label, color]) => (
          <div key={key} className="flex items-center gap-1.5">
            <svg viewBox="0 0 12 12" aria-hidden className={'size-2.5 ' + color}>
              <circle cx="6" cy="6" r="4" />
            </svg>
            {t(label)}
          </div>
        ))}
      </div>
      <div role="group" aria-label={t('Storefront traffic trends')} className="flex gap-3">
        <div className="flex h-44 shrink-0 flex-col justify-between text-right text-xs tabular-nums text-muted-foreground">
          {[...buckets].reverse().map((value) => (
            <span key={value}>{number(value)}</span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <svg
            className="h-44 w-full overflow-visible"
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            role="img"
            aria-labelledby={id}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setHover(
                Math.max(
                  0,
                  Math.min(
                    series.length - 1,
                    Math.round(((event.clientX - rect.left) / rect.width) * (series.length - 1)),
                  ),
                ),
              )
            }}
            onPointerLeave={() => setHover(null)}
          >
            <title id={id}>{t('Storefront traffic trends')}</title>
            {buckets.map((value) => (
              <line
                key={value}
                x1={0}
                x2={width}
                y1={y(value)}
                y2={y(value)}
                className="stroke-border"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {trends.map(([key, , color]) => (
              <polyline
                key={key}
                points={series.map((day, i) => x(i) + ',' + y(day[key])).join(' ')}
                fill="none"
                style={{ fill: 'none' }}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                className={color}
              />
            ))}
            {current && (
              <line
                x1={x(selected)}
                x2={x(selected)}
                y1={0}
                y2={height}
                className="stroke-muted-foreground/60"
                vectorEffect="non-scaling-stroke"
                strokeDasharray="4 3"
              />
            )}
          </svg>
          {series.length > 0 && (
            <input
              type="range"
              min={0}
              max={series.length - 1}
              value={Math.max(0, selected)}
              aria-label={t('Explore trend by date')}
              onChange={(event) => setHover(event.target.valueAsNumber)}
              className="sr-only focus:not-sr-only focus:mt-1 focus:w-full"
            />
          )}
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            {series
              .filter((_, i) => i === 0 || i === Math.floor(series.length / 2) || i === series.length - 1)
              .map((day) => (
                <time key={day.day} dateTime={day.day}>
                  {date(day.day)}
                </time>
              ))}
          </div>
        </div>
      </div>
      {current && (
        <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <time dateTime={current.day} className="font-medium text-foreground">
            {date(current.day)}
          </time>
          {trends.map(([key, label]) => (
            <span key={key}>
              {t(label)} <b className="text-foreground">{number(current[key])}</b>
            </span>
          ))}
        </p>
      )}
    </div>
  )
}

function Funnel({ stepsData }: { stepsData: Analytics['funnel'] }) {
  const { t } = useAdminLocale()
  const { number, percent } = useFormat()
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('Funnel step')}</TableHead>
          <TableHead className="w-[35%]">{t('Sessions')}</TableHead>
          <TableHead className="text-right">{t('From previous step')}</TableHead>
          <TableHead className="text-right">{t('From all visits')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {stepsData.map((step) => (
          <TableRow key={step.step}>
            <TableCell className="font-medium">
              {t(steps[step.step])}
              {step.step === 'view_item' && (
                <div className="text-xs font-normal text-muted-foreground">
                  {t('{count} sessions actually viewed a product', { count: number(step.rawSessions) })}
                </div>
              )}
            </TableCell>
            <TableCell>
              <div className="flex items-center gap-2 tabular-nums">
                <div className="h-2 min-w-8 flex-1 rounded-full bg-muted" aria-hidden>
                  <div
                    className="h-full rounded-full bg-brand"
                    style={{ width: (step.overallRate ?? 0) * 100 + '%' }}
                  />
                </div>
                <span>{number(step.sessions)}</span>
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{percent(step.stepRate)}</TableCell>
            <TableCell className="text-right tabular-nums">{percent(step.overallRate)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function EmptyRows({ message }: { message: Message }) {
  const { t } = useAdminLocale()
  return <p className="py-4 text-sm text-muted-foreground">{t(message)}</p>
}

function Products({ rows }: { rows: Analytics['products'] }) {
  const { t } = useAdminLocale()
  const { number, percent } = useFormat()
  if (!rows.length) return <EmptyRows message="No products match this report." />
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('Product')}</TableHead>
          {(
            ['Viewing sessions', 'Added after viewing', 'Purchased after viewing', 'Paid orders', 'Units sold'] as const
          ).map((label) => (
            <TableHead key={label} className="text-right">
              {t(label)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.productId}>
            <TableCell className="max-w-72 truncate font-medium" title={row.title}>
              {row.title}
            </TableCell>
            <TableCell className="text-right tabular-nums">{number(row.viewSessions)}</TableCell>
            <TableCell className="text-right tabular-nums">{percent(row.addToCartRate)}</TableCell>
            <TableCell className="text-right tabular-nums">{percent(row.conversionRate)}</TableCell>
            <TableCell className="text-right tabular-nums">{number(row.paidOrders)}</TableCell>
            <TableCell className="text-right tabular-nums">{number(row.unitsSold)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function Breakdown({ rows }: { rows: { label: string; sessions: number; share: number | null }[] }) {
  const { number, percent } = useFormat()
  if (!rows.some((row) => row.sessions)) return <EmptyRows message="No traffic for this period." />
  return (
    <ul className="space-y-3 text-sm">
      {rows.map((row) => (
        <li key={row.label} className="space-y-1.5">
          <div className="flex justify-between gap-2">
            <span className="truncate" title={row.label}>
              {row.label}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {number(row.sessions)} · {percent(row.share)}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-muted" aria-hidden>
            <div className="h-full rounded-full bg-brand/80" style={{ width: (row.share ?? 0) * 100 + '%' }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

function Searches({ rows }: { rows: Analytics['searches'] }) {
  const { t } = useAdminLocale()
  const { number, percent } = useFormat()
  if (!rows.length) return <EmptyRows message="No search terms match this report." />
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('Search term')}</TableHead>
          <TableHead className="text-right">{t('Searches')}</TableHead>
          <TableHead className="text-right">{t('Zero results')}</TableHead>
          <TableHead className="text-right">{t('Zero-result rate')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.query}>
            <TableCell className="max-w-72 truncate font-medium" title={row.query}>
              {row.query}
            </TableCell>
            <TableCell className="text-right tabular-nums">{number(row.searches)}</TableCell>
            <TableCell
              className={'text-right tabular-nums ' + (row.zeroResultCount ? 'font-medium text-destructive' : '')}
            >
              {number(row.zeroResultCount)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{percent(row.zeroResultRate)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
