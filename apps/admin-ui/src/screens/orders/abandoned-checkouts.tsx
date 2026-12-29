import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { Link } from '@tanstack/react-router'
import { ChevronLeftIcon, CopyIcon, ShoppingBagIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { useListParams } from '@/components/admin/list-params'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'

type Checkout = Outputs['admin']['abandonedCheckouts']['list']['items'][number]

const col = columnHelper<Checkout>()

function buildColumns(
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: string,
) {
  return [
    col.accessor('email', { header: t('Customer'), cell: (c) => c.getValue() ?? '—' }),
    col.accessor('items', {
      header: t('Items'),
      cell: ({ row: { original: c } }) => {
        const count = c.items.reduce((sum, i) => sum + i.quantity, 0)
        const first = c.items[0]?.title
        if (!first) return '—'
        return c.items.length > 1
          ? t('{first} and {more} more ({count})', { first, more: c.items.length - 1, count })
          : `${first} (${count})`
      },
    }),
    col.accessor('subtotalCents', {
      header: t('Total'),
      cell: (c) => formatMoney(c.getValue(), c.row.original.currency),
      meta: { className: 'text-right tabular-nums' },
    }),
    col.accessor('abandonedAt', {
      header: t('Abandoned'),
      cell: (c) => (c.getValue() ? formatDateTime(c.getValue()!, locale) : '—'),
      meta: { className: 'tabular-nums' },
    }),
    col.accessor('recovered', {
      header: t('Status'),
      cell: (c) =>
        c.getValue() ? (
          <Badge variant="secondary">{t('Recovered')}</Badge>
        ) : (
          <Badge variant="outline">{t('Not recovered')}</Badge>
        ),
    }),
    col.display({
      id: 'link',
      header: '',
      cell: ({ row: { original: c } }) =>
        c.recovered ? null : (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('Copy recovery link')}
            onClick={async () => {
              await navigator.clipboard.writeText(c.recoveryUrl)
              toast.success(t('Recovery link copied'))
            }}
          >
            <CopyIcon />
          </Button>
        ),
    }),
  ]
}

// `recovered` is true once the buyer ordered after being announced
const VIEWS: { key: string; label: string; recovered?: boolean; empty: string }[] = [
  { key: '', label: 'All', empty: 'No abandoned checkouts yet.' },
  { key: 'open', label: 'Not recovered', recovered: false, empty: 'Nothing waiting to be recovered.' },
  { key: 'recovered', label: 'Recovered', recovered: true, empty: 'No recovered checkouts yet.' },
]

export function AbandonedCheckoutList() {
  const { t, locale } = useAdminLocale()
  const { page, pageSize, range, setPage, filter, setFilter } = useListParams()
  const columns = useMemo(() => buildColumns(t, locale), [t, locale])
  const view = VIEWS.find((v) => v.key === filter('view')) ?? VIEWS[0]!
  const { data, error, isPending } = useQuery({
    ...orpc.admin.abandonedCheckouts.list.queryOptions({ input: { ...range, recovered: view.recovered } }),
    placeholderData: keepPreviousData,
  })

  return (
    <div className="space-y-4">
      <PageHeader
        title="Abandoned checkouts"
        actions={
          <Button variant="outline" render={<Link to="/admin/orders" />}>
            <ChevronLeftIcon /> {t('Orders')}
          </Button>
        }
      />
      <p className="text-sm text-muted-foreground">
        {t(
          'Buyers who left their email at checkout and did not order within the abandoned cart delay (Settings → Notifications). Apps get the same data from the checkout.abandoned webhook.',
        )}
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('Abandoned checkout views')}>
        {VIEWS.map((v) => (
          <Button
            key={v.key || 'all'}
            size="sm"
            variant={v === view ? 'secondary' : 'ghost'}
            aria-pressed={v === view}
            onClick={() => setFilter('view', v.key)}
          >
            {t(v.label)}
          </Button>
        ))}
      </div>
      <DataTable
        columns={columns}
        data={data?.items}
        getRowId={(c) => c.id}
        selectable={false}
        isPending={isPending}
        error={error}
        empty={t(view.empty)}
        blank={
          view.key ? undefined : (
            <EmptyState icon={ShoppingBagIcon} title="No abandoned checkouts yet">
              {t(
                'When a buyer leaves their email at checkout and does not order, the checkout shows up here. Turn on abandoned cart emails in Settings → Notifications.',
              )}
            </EmptyState>
          )
        }
        pagination={{ page, pageSize, total: data?.total, onPageChange: setPage }}
      />
    </div>
  )
}
