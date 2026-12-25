import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { client } from '@/rpc-client'
import { EnterShop } from '@/enter-shop'
import {
  Badge,
  Empty,
  isExpiredAt,
  ListFilter,
  PageHeader,
  Pager,
  QueryResult,
  shopStatuses,
  Status,
  Table,
  tenantFilterStatuses,
  TenantStatusBadge,
  useList,
} from '@/ui'

export const Route = createFileRoute('/_console/shops')({ component: Shops })

function Shops() {
  const { platform } = Route.useRouteContext()
  const { t, date, number } = useAdminLocale()
  const list = useList()
  const [status, setStatus] = useState<keyof typeof tenantFilterStatuses>()
  const input = { ...list.input, status }
  const query = useQuery({
    queryKey: ['platform', 'shops', input],
    queryFn: () => client.platform.shops(input),
  })

  return (
    <div className="stack">
      <PageHeader title={t('Shops')} description={t('Manage all shops across tenants')} />

      <ListFilter
        list={list}
        placeholder={t('Search shops…')}
        statuses={tenantFilterStatuses}
        status={status}
        onStatus={setStatus}
      />

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table
            headings={[
              t('Shop'),
              t('Tenant'),
              t('Shop status'),
              t('Owner email'),
              t('Currency'),
              t('Orders'),
              t('Members count'),
              t('Created'),
              { label: t('Action'), align: 'end' },
            ]}
          >
            {query.data.items.map((shop) => (
              <tr key={shop.id}>
                <td>
                  <div className="cell-primary">{shop.name}</div>
                  <div className="cell-sub mono">{shop.subdomain}</div>
                </td>
                <td>
                  <Link to="/tenants/$tenantId" params={{ tenantId: shop.tenantId }}>
                    {shop.tenantName}
                  </Link>
                  {(shop.status !== 'active' || isExpiredAt(shop.tenantExpiresAt)) && (
                    <div className="cell-sub">
                      <TenantStatusBadge status={shop.status} expiresAt={shop.tenantExpiresAt} />
                    </div>
                  )}
                </td>
                <td>
                  <Status value={shop.shopStatus} label={shopStatuses[shop.shopStatus]} />
                </td>
                <td className="muted">{shop.ownerEmail ?? '—'}</td>
                <td>
                  <Badge>{shop.currency}</Badge>
                </td>
                <td>{number(shop.orders)}</td>
                <td>{number(shop.members)}</td>
                <td className="muted">{date(shop.createdAt)}</td>
                <td className="cell-actions">
                  {shop.status === 'active' && !isExpiredAt(shop.tenantExpiresAt) && platform.status === 'allowed' && (
                    <EnterShop adminUrl={platform.adminUrl} tenantId={shop.tenantId} shopId={shop.id} />
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>
    </div>
  )
}
