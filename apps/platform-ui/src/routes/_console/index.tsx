import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  ArrowRightIcon,
  Building2Icon,
  GlobeIcon,
  LayoutTemplateIcon,
  PlusIcon,
  StoreIcon,
  UsersIcon,
} from 'lucide-react'
import { client } from '@/rpc-client'
import { EnterShop } from '@/enter-shop'
import { Empty, isExpiredAt, PageHeader, QueryResult, Status, shopStatuses, TenantStatusBadge } from '@/ui'

export const Route = createFileRoute('/_console/')({ component: Overview })

function Overview() {
  const { platform } = Route.useRouteContext()
  const { t, number, date } = useAdminLocale()
  const overview = useQuery({ queryKey: ['platform', 'overview'], queryFn: () => client.platform.overview() })
  const tenants = useQuery({
    queryKey: ['platform', 'recent-tenants'],
    queryFn: () => client.platform.tenants.list({ limit: 5 }),
  })
  const shops = useQuery({
    queryKey: ['platform', 'recent-shops'],
    queryFn: () => client.platform.shops({ limit: 5 }),
  })

  const data = overview.data
  const recentDays = data?.recentDays ?? 7

  return (
    <div className="stack-lg">
      <PageHeader
        title={t('Platform overview')}
        description={t('Monitor tenants, shops, users, and domain health in one place.')}
      >
        <Link to="/templates" className="btn">
          <LayoutTemplateIcon size={15} />
          <span>{t('Shop templates')}</span>
        </Link>
        <Link to="/domains" className="btn">
          <GlobeIcon size={15} />
          <span>{t('Configure domain')}</span>
        </Link>
        <Link to="/tenants" search={{ create: true }} className="btn primary">
          <PlusIcon size={15} />
          <span>{t('Create tenant')}</span>
        </Link>
      </PageHeader>

      <QueryResult query={overview} rows={2}>
        <div className="grid-4">
          <Link to="/tenants" className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-label">{t('Active tenants')}</span>
              <span className="kpi-icon">
                <Building2Icon size={16} />
              </span>
            </div>
            <div className="kpi-value">{data ? number(data.activeTenants) : '—'}</div>
            <div className="kpi-meta">
              {data && (data.expiringTenants > 0 || data.expiredTenants > 0) ? (
                <span>
                  {data.expiringTenants > 0
                    ? t('{count} expiring soon', { count: number(data.expiringTenants) })
                    : t('{count} expired', { count: number(data.expiredTenants) })}
                </span>
              ) : (
                <span>{t('Tenants')}</span>
              )}
              <ArrowRightIcon size={12} />
            </div>
          </Link>

          <Link to="/shops" className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-label">{t('Shops')}</span>
              <span className="kpi-icon">
                <StoreIcon size={16} />
              </span>
            </div>
            <div className="kpi-value">{data ? number(data.shops) : '—'}</div>
            <div className="kpi-meta">
              {data && data.newShops > 0 ? (
                <span className="kpi-delta">{t('+{count} in last {days}d', { count: number(data.newShops), days: recentDays })}</span>
              ) : (
                <span>{t('No recent additions')}</span>
              )}
            </div>
          </Link>

          <Link to="/users" className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-label">{t('Users')}</span>
              <span className="kpi-icon">
                <UsersIcon size={16} />
              </span>
            </div>
            <div className="kpi-value">{data ? number(data.users) : '—'}</div>
            <div className="kpi-meta">
              {data && data.newUsers > 0 ? (
                <span className="kpi-delta">{t('+{count} in last {days}d', { count: number(data.newUsers), days: recentDays })}</span>
              ) : (
                <span>{t('No recent additions')}</span>
              )}
            </div>
          </Link>

          <Link to="/domains" className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-label">{t('Pending domain checks')}</span>
              <span className="kpi-icon" data-tone={data && data.pendingDomains > 0 ? 'warning' : undefined}>
                <GlobeIcon size={16} />
              </span>
            </div>
            <div className="kpi-value">{data ? number(data.pendingDomains) : '—'}</div>
            <div className="kpi-meta">
              <span>{t('Domains')}</span>
              <ArrowRightIcon size={12} />
            </div>
          </Link>
        </div>
      </QueryResult>

      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <div className="card-header-text">
              <h2>{t('Recent tenants')}</h2>
            </div>
            <Link to="/tenants" className="btn btn-ghost btn-sm">
              <span>{t('View all')}</span>
              <ArrowRightIcon size={13} />
            </Link>
          </div>
          <QueryResult query={tenants} rows={3}>
            {tenants.data?.items.length ? (
              <ul className="item-list">
                {tenants.data.items.map((tenant) => (
                  <li key={tenant.id}>
                    <div className="item-list-main">
                      <div className="row">
                        <Link to="/tenants/$tenantId" params={{ tenantId: tenant.id }} className="item-list-title">
                          {tenant.name}
                        </Link>
                        <TenantStatusBadge status={tenant.status} expiresAt={tenant.expiresAt} />
                      </div>
                      <div className="item-list-meta">
                        <span>{t('{used} of {max} shops created', { used: tenant.shopsCount, max: tenant.maxShops })}</span>
                        <span>·</span>
                        <time>{date(tenant.createdAt)}</time>
                      </div>
                    </div>
                    <Link to="/tenants/$tenantId" params={{ tenantId: tenant.id }} className="btn btn-ghost btn-sm">
                      {t('View details')}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="card-body">
                <Empty />
              </div>
            )}
          </QueryResult>
        </section>

        <section className="card">
          <div className="card-header">
            <div className="card-header-text">
              <h2>{t('Recent shops')}</h2>
            </div>
            <Link to="/shops" className="btn btn-ghost btn-sm">
              <span>{t('View all')}</span>
              <ArrowRightIcon size={13} />
            </Link>
          </div>
          <QueryResult query={shops} rows={3}>
            {shops.data?.items.length ? (
              <ul className="item-list">
                {shops.data.items.map((shop) => (
                  <li key={shop.id}>
                    <div className="item-list-main">
                      <div className="row">
                        <span className="item-list-title">{shop.name}</span>
                        <Status value={shop.shopStatus} label={shopStatuses[shop.shopStatus]} />
                      </div>
                      <div className="item-list-meta">
                        <Link to="/tenants/$tenantId" params={{ tenantId: shop.tenantId }}>
                          {shop.tenantName}
                        </Link>
                        <span>·</span>
                        <span>{shop.subdomain}</span>
                        <span>·</span>
                        <time>{date(shop.createdAt)}</time>
                      </div>
                    </div>
                    {shop.status === 'active' && !isExpiredAt(shop.tenantExpiresAt) && platform.status === 'allowed' && (
                      <EnterShop adminUrl={platform.adminUrl} tenantId={shop.tenantId} shopId={shop.id} />
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="card-body">
                <Empty />
              </div>
            )}
          </QueryResult>
        </section>
      </div>
    </div>
  )
}
