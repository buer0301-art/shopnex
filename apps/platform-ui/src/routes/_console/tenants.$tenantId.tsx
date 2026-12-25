import { AccountResult } from '@/account-result'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  PencilIcon,
  PlusIcon,
  StoreIcon,
  Trash2Icon,
  UsersIcon,
} from 'lucide-react'
import { client, errorMessage, type Input, type Output } from '@/rpc-client'
import { EnterShop } from '@/enter-shop'
import { useToast } from '@/toast'
import {
  Badge,
  ConfirmDialog,
  CopyButton,
  Drawer,
  Empty,
  Field,
  Form,
  formText,
  isExpiredAt,
  ListFilter,
  MutationResult,
  PageHeader,
  Pager,
  previewTenantExpiry,
  QueryResult,
  QuotaBar,
  readRole,
  RoleBadge,
  roles,
  RoleSelect,
  shopStatuses,
  Status,
  Table,
  TenantExpiryCell,
  TenantStatusBadge,
  useList,
  ValidityPeriodSelect,
  type ValidityPeriodValue,
} from '@/ui'

const tabs = [
  { id: 'Overview', icon: LayoutDashboardIcon },
  { id: 'Shops', icon: StoreIcon },
  { id: 'Members', icon: UsersIcon },
  { id: 'Audit log', icon: FileTextIcon },
] as const

type TabId = (typeof tabs)[number]['id']

export const Route = createFileRoute('/_console/tenants/$tenantId')({
  validateSearch: (search: Record<string, unknown>): { tab?: TabId } => ({
    tab: tabs.find((item) => item.id === search.tab)?.id,
  }),
  component: Tenant,
})

function Tenant() {
  const { t } = useAdminLocale()
  const { tenantId } = Route.useParams()
  const { tab = 'Overview' } = Route.useSearch()
  const query = useQuery({
    queryKey: ['platform', 'tenant', tenantId],
    queryFn: () => client.platform.tenants.get({ tenantId }),
  })
  const tenant = query.data

  return (
    <div className="stack">
      <PageHeader
        title={tenant?.name ?? t('Tenant')}
        description={tenant ? tenant.slug : undefined}
        badge={tenant && <TenantStatusBadge status={tenant.status} expiresAt={tenant.expiresAt} />}
      >
        <Link to="/tenants" className="btn">
          <ArrowLeftIcon size={15} />
          <span>{t('Back')}</span>
        </Link>
      </PageHeader>

      <QueryResult query={query}>
        {tenant && (
          <>
            <nav className="tabs-bar" aria-label={t('Tenant')}>
              {tabs.map((item) => {
                const Icon = item.icon
                return (
                  <Link
                    key={item.id}
                    to="."
                    search={{ tab: item.id }}
                    activeOptions={{ includeSearch: true, explicitUndefined: true }}
                    aria-current={tab === item.id ? 'page' : undefined}
                    className="tab-link"
                  >
                    <Icon size={15} />
                    <span>{t(item.id)}</span>
                  </Link>
                )
              })}
            </nav>

            {tab === 'Overview' && <TenantOverview tenant={tenant} />}
            {tab === 'Shops' && <TenantShops tenant={tenant} />}
            {tab === 'Members' && <TenantMembers tenantId={tenantId} />}
            {tab === 'Audit log' && <Audit tenantId={tenantId} />}
          </>
        )}
      </QueryResult>
    </div>
  )
}

type TenantRecord = Output['tenants']['get']
type StatusAction = 'suspend' | 'resume' | 'archive' | 'restore'
const actionLabels: Record<StatusAction, string> = {
  suspend: 'Suspend tenant',
  resume: 'Resume tenant',
  archive: 'Archive tenant',
  restore: 'Restore tenant',
}
const shortActions: Record<StatusAction, string> = {
  suspend: 'Suspend',
  resume: 'Resume',
  archive: 'Archive',
  restore: 'Restore',
}

function TenantOverview({ tenant }: { tenant: TenantRecord }) {
  const { t, date } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const usage = useQuery({
    queryKey: ['platform', 'tenant-quota', tenant.id],
    queryFn: () => client.platform.tenants.shops.list({ tenantId: tenant.id, limit: 1 }),
  })
  const [confirm, setConfirm] = useState<StatusAction>()
  const [editing, setEditing] = useState(false)
  const [renewing, setRenewing] = useState(false)
  const [renewPeriod, setRenewPeriod] = useState<ValidityPeriodValue>('1y')
  const [renewMode, setRenewMode] = useState<'extend' | 'reset'>('extend')

  const changed = (updated: TenantRecord) => {
    queryClient.setQueryData(['platform', 'tenant', tenant.id], updated)
    void queryClient.invalidateQueries({ queryKey: ['platform'] })
  }

  const renew = useMutation({
    mutationFn: (input: Input['tenants']['renew']) => client.platform.tenants.renew(input),
    onSuccess: (updated) => {
      setRenewing(false)
      changed(updated)
      toast.success(t('Tenant validity updated'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const rename = useMutation({
    mutationFn: (input: Input['tenants']['update']) => client.platform.tenants.update(input),
    onSuccess: (updated) => {
      setEditing(false)
      changed(updated)
      toast.success(t('Tenant updated'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const transition = useMutation({
    mutationFn: (action: StatusAction) => client.platform.tenants[action]({ tenantId: tenant.id }),
    onSuccess: (updated) => {
      setConfirm(undefined)
      changed(updated)
      toast.success(t('Tenant status updated'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const allowed: StatusAction[] =
    tenant.status === 'archived'
      ? ['restore']
      : [tenant.status === 'active' ? 'suspend' : 'resume', 'archive']

  return (
    <div className="stack">
      <section className="card">
        <div className="card-header">
          <div className="card-header-text">
            <h2>{t('Basic info')}</h2>
            <span className="card-desc">{t('Set the tenant name and maximum shop capacity.')}</span>
          </div>
          <div className="actions">
            {tenant.status !== 'archived' && (
              <button
                type="button"
                className="primary btn-sm"
                onClick={() => {
                  renew.reset()
                  setRenewMode(tenant.expiresAt && !isExpiredAt(tenant.expiresAt) ? 'extend' : 'reset')
                  setRenewing(true)
                }}
              >
                <CalendarClockIcon size={14} />
                <span>{t('Grant validity')}</span>
              </button>
            )}
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                rename.reset()
                setEditing(true)
              }}
            >
              <PencilIcon size={14} />
              <span>{t('Edit')}</span>
            </button>
          </div>
        </div>
        <div className="card-body">
          <dl className="definition">
            <dt>{t('Tenant name')}</dt>
            <dd><strong>{tenant.name}</strong></dd>
            <dt>Slug</dt>
            <dd>
              <span className="copy-box">
                <code>{tenant.slug}</code>
                <CopyButton value={tenant.slug} />
              </span>
            </dd>
            <dt>{t('Status')}</dt>
            <dd><TenantStatusBadge status={tenant.status} expiresAt={tenant.expiresAt} /></dd>
            <dt>{t('Validity / Expiry')}</dt>
            <dd><TenantExpiryCell status={tenant.status} expiresAt={tenant.expiresAt} /></dd>
            <dt>{t('Shop quota')}</dt>
            <dd style={{ maxWidth: 320 }}>
              <QueryResult query={usage} rows={1}>
                {usage.data && <QuotaBar used={usage.data.total} max={tenant.maxShops} />}
              </QueryResult>
            </dd>
            <dt>{t('Created')}</dt>
            <dd className="muted">{date(tenant.createdAt)}</dd>
          </dl>
        </div>
      </section>

      <section className="danger-card">
        <div className="card-header">
          <div className="card-header-text">
            <h2>{t('Danger zone')}</h2>
            <span className="card-desc">{t('Dangerous actions affect tenant access immediately.')}</span>
          </div>
        </div>
        <div className="card-body">
          <div className="actions">
            {allowed.map((action) => {
              const isDestructive = action === 'suspend' || action === 'archive'
              return (
                <button
                  key={action}
                  type="button"
                  className={isDestructive ? 'btn-danger-outline' : undefined}
                  onClick={() => {
                    transition.reset()
                    setConfirm(action)
                  }}
                >
                  {t(actionLabels[action])}
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {editing && (
        <Drawer title={t('Edit tenant')} onClose={() => setEditing(false)}>
          <div className="stack">
            <Form
              action="Save"
              pending={rename.isPending}
              submit={(data) =>
                rename.mutate({
                  tenantId: tenant.id,
                  name: formText(data, 'name'),
                  maxShops: Number(formText(data, 'maxShops')),
                })
              }
            >
              <Field name="name" label={t('Tenant name')} required maxLength={100} defaultValue={tenant.name} />
              <Field
                label={t('Max shops')}
                name="maxShops"
                type="number"
                min={1}
                max={2147483647}
                defaultValue={tenant.maxShops}
                hint={t('Lowering the limit keeps all existing shops open.')}
                required
              />
            </Form>
            <MutationResult mutation={rename} />
          </div>
        </Drawer>
      )}

      {renewing && (
        <Drawer
          title={t('Grant validity')}
          subtitle={t('Manually grant or extend the subscription validity period for this tenant.')}
          onClose={() => setRenewing(false)}
        >
          <div className="stack">
            <Form
              action="Confirm grant"
              pending={renew.isPending}
              submit={(data) =>
                renew.mutate({
                  tenantId: tenant.id,
                  validityPeriod: renewPeriod,
                  mode: renewMode,
                  note: formText(data, 'note') || undefined,
                })
              }
            >
              <ValidityPeriodSelect value={renewPeriod} onChange={setRenewPeriod} />
              {renewPeriod !== 'permanent' && tenant.expiresAt && !isExpiredAt(tenant.expiresAt) && (
                <label className="field">
                  <span className="field-label">{t('Calculation mode')}</span>
                  <select
                    name="mode"
                    value={renewMode}
                    onChange={(e) => setRenewMode(e.currentTarget.value as 'extend' | 'reset')}
                  >
                    <option value="extend">{t('Extend from current expiry date')}</option>
                    <option value="reset">{t('Recalculate from today')}</option>
                  </select>
                </label>
              )}
              <div className="alert" data-tone="info">
                <div>
                  <strong>{t('New expiry date')}: </strong>
                  <span>
                    {renewPeriod === 'permanent'
                      ? t('Permanent (no expiry)')
                      : date(previewTenantExpiry(tenant.expiresAt, renewPeriod, renewMode) ?? new Date())}
                  </span>
                </div>
              </div>
              <Field
                name="note"
                label={t('Credit note (optional)')}
                maxLength={300}
                placeholder={t('e.g. Offline contract #2026-001 or wire transfer reference')}
              />
            </Form>
            <MutationResult mutation={renew} />
          </div>
        </Drawer>
      )}

      {confirm && (
        <ConfirmDialog
          title={t(actionLabels[confirm])}
          description={t('Confirm status', { action: t(shortActions[confirm]), name: tenant.name })}
          confirmLabel={t(shortActions[confirm])}
          danger={confirm === 'suspend' || confirm === 'archive'}
          pending={transition.isPending}
          onConfirm={() => transition.mutate(confirm)}
          onCancel={() => setConfirm(undefined)}
        />
      )}
    </div>
  )
}

function TenantShops({ tenant }: { tenant: TenantRecord }) {
  const { platform } = Route.useRouteContext()
  const { t, date } = useAdminLocale()
  const list = useList()
  const input = { tenantId: tenant.id, ...list.input }
  const query = useQuery({
    queryKey: ['platform', 'tenant-shops', input],
    queryFn: () => client.platform.tenants.shops.list(input),
  })
  const domain = useQuery({ queryKey: ['platform', 'domains'], queryFn: () => client.platform.domains.get() })

  return (
    <div className="stack">
      <ListFilter list={list} placeholder={t('Search shops…')} />
      {domain.isSuccess && !domain.data.primary && (
        <div className="alert" data-tone="warning">
          <AlertTriangleIcon size={16} />
          <span>{t('No primary domain')}</span>
        </div>
      )}

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table
            headings={[
              t('Shop'),
              t('Shop address'),
              t('Shop status'),
              t('Currency'),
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
                  {shop.storefrontUrl ? (
                    <div className="row">
                      <a href={shop.storefrontUrl} target="_blank" rel="noreferrer" className="row" style={{ gap: 4 }}>
                        <span>{shop.storefrontUrl}</span>
                        <ExternalLinkIcon size={12} />
                      </a>
                      <CopyButton value={shop.storefrontUrl} />
                    </div>
                  ) : (
                    <span className="muted">{t('No storefront URL')}</span>
                  )}
                </td>
                <td>
                  <Status value={shop.status} label={shopStatuses[shop.status]} />
                </td>
                <td><Badge>{shop.currency}</Badge></td>
                <td className="muted">{date(shop.createdAt)}</td>
                <td className="cell-actions">
                  {tenant.status === 'active' && !isExpiredAt(tenant.expiresAt) && platform.status === 'allowed' && (
                    <EnterShop adminUrl={platform.adminUrl} tenantId={tenant.id} shopId={shop.id} />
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

function TenantMembers({ tenantId }: { tenantId: string }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const list = useList()
  const queryClient = useQueryClient()
  const input = { ...list.input, tenantId }
  const query = useQuery({
    queryKey: ['platform', 'tenant-members', input],
    queryFn: () => client.platform.tenants.members.list(input),
  })
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<{ userId: string; name: string; email: string; role: keyof typeof roles }>()
  const [confirmRemove, setConfirmRemove] = useState(false)

  const change = useMutation({
    mutationFn: ({
      mode,
      userId,
      role,
    }: {
      mode: 'updateRole' | 'remove'
      userId: string
      role: ReturnType<typeof readRole>
    }) => {
      if (mode === 'remove') return client.platform.tenants.members.remove({ tenantId, userId })
      if (!role) throw new Error()
      return client.platform.tenants.members.updateRole({ tenantId, userId, role })
    },
    onSuccess: async (_, vars) => {
      setConfirmRemove(false)
      setEditing(undefined)
      toast.success(vars.mode === 'remove' ? t('Member removed') : t('Member updated'))
      await queryClient.invalidateQueries({ queryKey: ['platform'] })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  return (
    <div className="stack">
      <ListFilter
        list={list}
        placeholder={t('Search members…')}
        extra={
          <button type="button" className="primary btn-sm" onClick={() => setAdding(true)}>
            <PlusIcon size={14} />
            <span>{t('Add tenant administrator')}</span>
          </button>
        }
      />

      {adding && <AddTenantAdmin tenantId={tenantId} onClose={() => setAdding(false)} />}

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table headings={[t('Full name'), t('Email'), t('Role'), { label: t('Action'), align: 'end' }]}>
            {query.data.items.map((member) => (
              <tr key={member.userId}>
                <td>
                  <Link to="/users/$userId" params={{ userId: member.userId }} className="cell-primary">
                    {member.name}
                  </Link>
                </td>
                <td className="muted">{member.email}</td>
                <td>
                  <RoleBadge role={member.role} />
                </td>
                <td className="cell-actions">
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => {
                      change.reset()
                      setConfirmRemove(false)
                      setEditing({
                        userId: member.userId,
                        name: member.name,
                        email: member.email,
                        role: member.role,
                      })
                    }}
                  >
                    {t('Manage member')}
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>

      {editing && (
        <Drawer title={t('Manage member')} subtitle={editing.email} onClose={() => setEditing(undefined)}>
          <div className="stack-lg">
            <div className="form-section">
              <div className="row-between">
                <div>
                  <div className="cell-primary">{editing.name}</div>
                  <div className="cell-sub">{editing.email}</div>
                </div>
                <RoleBadge role={editing.role} />
              </div>
              <Form
                key={`${editing.userId}:${editing.role}`}
                action="Save"
                pending={change.isPending}
                submit={(data) =>
                  change.mutate({ mode: 'updateRole', userId: editing.userId, role: readRole(data) })
                }
              >
                <RoleSelect
                  value={editing.role}
                  allowed={editing.role === 'member' ? ['owner', 'admin', 'member'] : ['owner', 'admin']}
                />
              </Form>
            </div>

            <div className="danger-card">
              <div className="card-header">
                <h3>{t('Danger zone')}</h3>
              </div>
              <div className="card-body">
                <button
                  type="button"
                  className="btn-danger-outline"
                  disabled={change.isPending}
                  onClick={() => setConfirmRemove(true)}
                >
                  <Trash2Icon size={14} />
                  <span>{t('Remove')}</span>
                </button>
              </div>
            </div>
            <MutationResult mutation={change} />
          </div>
        </Drawer>
      )}

      {editing && confirmRemove && (
        <ConfirmDialog
          title={t('Remove')}
          description={t('Confirm status', { action: t('Remove'), name: editing.name })}
          confirmLabel={t('Remove')}
          danger
          pending={change.isPending}
          onConfirm={() => change.mutate({ mode: 'remove', userId: editing.userId, role: null })}
          onCancel={() => setConfirmRemove(false)}
        />
      )}
    </div>
  )
}

function AddTenantAdmin({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const add = useMutation({
    mutationFn: (input: Input['tenants']['members']['add']) => client.platform.tenants.members.add(input),
    gcTime: 0,
    onSuccess: () => {
      toast.success(t('Member added'))
      void queryClient.invalidateQueries({ queryKey: ['platform'] })
    },
  })

  return (
    <Drawer title={t('Add tenant administrator')} onClose={() => { if (!add.isPending) onClose() }}>
      {add.data ? (
        <div className="stack">
          <AccountResult password={add.data.temporaryPassword} />
          <div>
            <button type="button" className="primary" onClick={onClose}>
              {t('Done')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <Form
            action="Add tenant administrator"
            pending={add.isPending}
            submit={(data) =>
              add.mutate({
                tenantId,
                name: formText(data, 'name'),
                email: formText(data, 'email'),
                role: formText(data, 'role') === 'owner' ? 'owner' : 'admin',
              })
            }
          >
            <Field name="name" label={t('Full name')} required maxLength={100} />
            <Field name="email" type="email" label={t('Email')} required placeholder="admin@example.com" />
            <label className="field">
              <span className="field-label">{t('Role')}</span>
              <select name="role" defaultValue="admin">
                <option value="admin">{t('Admin')}</option>
                <option value="owner">{t('Owner')}</option>
              </select>
            </label>
          </Form>
          <MutationResult mutation={add} />
        </div>
      )}
    </Drawer>
  )
}

function Audit({ tenantId }: { tenantId: string }) {
  const { locale, t } = useAdminLocale()
  const list = useList()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const input = { tenantId, ...list.input }
  const query = useQuery({
    queryKey: ['platform', 'audit', input],
    queryFn: () => client.platform.tenants.audit(input),
  })
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

  const actionLabel = (action: string) => {
    const key = `Audit action: ${action}`
    const translated = t(key)
    return translated === key ? action : translated
  }

  return (
    <div className="stack">
      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table headings={[t('Created'), t('Action'), t('Actor'), t('Resource'), t('Action details')]}>
            {query.data.items.map((entry) => {
              const hasMeta =
                entry.metadataJson &&
                typeof entry.metadataJson === 'object' &&
                Object.keys(entry.metadataJson).length > 0
              const isOpen = Boolean(expanded[entry.id])
              return (
                <tr key={entry.id}>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                    {formatter.format(new Date(entry.createdAt))}
                  </td>
                  <td>
                    <div className="row">
                      <Badge tone="info">{actionLabel(entry.action)}</Badge>
                    </div>
                    <div className="cell-sub mono">{entry.action}</div>
                  </td>
                  <td>
                    {entry.actorUserId ? (
                      <Link to="/users/$userId" params={{ userId: entry.actorUserId }} className="mono">
                        {entry.actorUserId.slice(0, 10)}…
                      </Link>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <code>{entry.resourceId}</code>
                  </td>
                  <td>
                    {hasMeta ? (
                      <div>
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          onClick={() => setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                        >
                          {isOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                          <span>{isOpen ? t('Hide details') : t('Show details')}</span>
                        </button>
                        {isOpen && (
                          <pre className="json-pre">{JSON.stringify(entry.metadataJson, null, 2)}</pre>
                        )}
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <Empty />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>
    </div>
  )
}
