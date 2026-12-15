// Online store → Pages: About, FAQ, Shipping policy… Storefronts show visible pages at /pages/{handle};
// add them to a menu under Navigation.
import { useQuery } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { PlusIcon, NotebookTextIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format'
import { client, orpc, type Outputs } from '@/lib/orpc'

type Page = Outputs['admin']['pages']['list'][number]

export function PageList() {
  const { locale, t } = useAdminLocale()
  const { data, error, isPending } = useQuery(orpc.admin.pages.list.queryOptions())

  const col = columnHelper<Page>()
  const columns = [
    col.accessor('title', {
      header: t('Title'),
      cell: ({ row: { original: p } }) => (
        <span className="flex items-center gap-2">
          <Link to="/admin/online-store/pages/$id" params={{ id: p.id }} className="font-medium hover:underline">
            {p.title}
          </Link>
          {!p.publishedAt && <Badge variant="outline">{t('Hidden')}</Badge>}
        </span>
      ),
    }),
    col.accessor('handle', {
      header: t('URL'),
      cell: ({ getValue }) => <span className="font-mono text-sm text-muted-foreground">/pages/{getValue()}</span>,
    }),
    col.accessor('updatedAt', {
      header: t('Updated'),
      cell: ({ getValue }) => formatDate(getValue(), locale),
      meta: { className: 'text-right' },
    }),
  ]

  const addButton = (
    <Button nativeButton={false} render={<Link to="/admin/online-store/pages/$id" params={{ id: 'new' }} />}>
      <PlusIcon />
      {t('Add page')}
    </Button>
  )

  return (
    <div className="space-y-4">
      <PageHeader title={t('Pages')} actions={addButton} />
      <DataTable
        countKey="pages"
        columns={columns}
        data={data}
        getRowId={(p) => p.id}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState icon={NotebookTextIcon} title={t('Add your first page')} action={addButton}>
            {t('Pages like About, FAQ or shipping and return policies. Link them from a menu under Navigation.')}
          </EmptyState>
        }
        bulkDelete={{
          entity: 'page',
          remove: (ids) => client.admin.pages.deleteMany({ ids }),
          invalidate: orpc.admin.pages.key(),
        }}
      />
    </div>
  )
}
