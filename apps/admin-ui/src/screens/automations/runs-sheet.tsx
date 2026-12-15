// The log of one automation's runs: what started each, and where it is. Opens from the editor.
import { useMemo, useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery } from '@tanstack/react-query'
import { allSteps } from '@shopnex/automations/steps'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { formatDateTime } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

// What the log needs of an automation: which one, its name, and its steps (to say where a run is)
type Automation = Pick<Outputs['admin']['automations']['get'], 'id' | 'name' | 'steps'>
type Run = Outputs['admin']['automations']['runs']['items'][number]

const PAGE_SIZE = 20

const runBadge = (r: Run, t: (message: string) => string) =>
  r.status === 'succeeded' ? (
    <Badge variant="secondary">{t('Done')}</Badge>
  ) : r.status === 'failed' ? (
    <Badge variant="destructive">{t('Failed')}</Badge>
  ) : r.status === 'cancelled' ? (
    <Badge variant="outline">{t('Cancelled')}</Badge>
  ) : r.attempts > 0 ? (
    <Badge variant="outline">{t('Retrying')}</Badge>
  ) : (
    <Badge variant="outline">{t('Waiting')}</Badge>
  )

// Where a run is: the place of its step in the automation (steps inside a branch are drawn after it)
const stepPlace = (
  steps: Automation['steps'],
  id: string | null,
  t: (message: string, values?: Record<string, string | number>) => string,
) => {
  const i = id ? allSteps(steps).findIndex((s) => s.id === id) : -1
  return i < 0 ? t('End') : t('Step {number}', { number: i + 1 })
}

const runCol = columnHelper<Run>()
const runColumns = (steps: Automation['steps'], locale: string, t: (message: string, values?: Record<string, string | number>) => string) => [
  runCol.accessor('createdAt', {
    header: t('Started'),
    cell: ({ row: { original: r } }) => <span className="tabular-nums">{formatDateTime(r.createdAt, locale)}</span>,
  }),
  runCol.accessor('status', {
    header: t('Status'),
    cell: ({ row: { original: r } }) => (
      <div className="space-y-1">
        {runBadge(r, t)}
        {r.status === 'pending' && (
          <div className="text-xs text-muted-foreground">
            {t('{step} · next {date}', { step: stepPlace(steps, r.stepId, t), date: formatDateTime(r.nextRunAt, locale) })}
          </div>
        )}
        {r.lastError && (
          <div className="max-w-56 text-xs text-muted-foreground" title={r.lastError}>
            {stepPlace(steps, r.stepId, t)}: {r.lastError}
          </div>
        )}
      </div>
    ),
  }),
]

// The log of one automation: what started it, and where each run is
export function RunsSheet({ automation }: { automation: Automation }) {
  const { locale, t } = useAdminLocale()
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const columns = useMemo(() => runColumns(automation.steps, locale, t), [automation.steps, locale, t])
  const runs = useQuery({
    ...orpc.admin.automations.runs.queryOptions({
      input: { automationId: automation.id, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    }),
    enabled: open,
    // Watch runs move along
    refetchInterval: 5000,
  })
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="outline" />}>{t('Runs')}</SheetTrigger>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t('Recent runs')}</SheetTitle>
          <SheetDescription>{t('{name}. Runs are kept for 30 days.', { name: automation.name })}</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <DataTable
            columns={columns}
            data={runs.data?.items}
            getRowId={(r) => r.id}
            isPending={runs.isPending}
            error={runs.error}
            empty={t('Nothing has run yet.')}
            pagination={{ page, pageSize: PAGE_SIZE, total: runs.data?.total, onPageChange: setPage }}
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
