import { AccountResult } from '@/account-result'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { AlertTriangleIcon, ArrowRightIcon, CheckCircle2Icon, PlusIcon } from 'lucide-react'
import { client, errorMessage, type Input, type Output } from '@/rpc-client'
import { useToast } from '@/toast'
import {
  Drawer,
  Empty,
  Field,
  Form,
  formText,
  ListFilter,
  MutationResult,
  PageHeader,
  Pager,
  previewTenantExpiry,
  QueryResult,
  QuotaBar,
  Table,
  TenantExpiryCell,
  tenantFilterStatuses,
  TenantStatusBadge,
  useList,
  ValidityPeriodSelect,
  type ValidityPeriodValue,
} from '@/ui'

const COMMON_CURRENCIES = ['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'HKD', 'SGD', 'AUD', 'CAD'] as const

export const Route = createFileRoute('/_console/tenants/')({
  validateSearch: (search: Record<string, unknown>): { create?: boolean } => ({
    create: search.create === true || search.create === 'true' ? true : undefined,
  }),
  component: Tenants,
})

function Tenants() {
  const { t, date, number } = useAdminLocale()
  const { create: createParam } = Route.useSearch()
  const navigate = Route.useNavigate()
  const list = useList()
  const [status, setStatus] = useState<keyof typeof tenantFilterStatuses>()
  const [creating, setCreating] = useState(Boolean(createParam))

  useEffect(() => {
    if (createParam) setCreating(true)
  }, [createParam])

  const closeCreate = () => {
    setCreating(false)
    if (createParam) void navigate({ to: '/tenants', search: {}, replace: true })
  }

  const input = { ...list.input, status }
  const query = useQuery({
    queryKey: ['platform', 'tenants', input],
    queryFn: () => client.platform.tenants.list(input),
  })

  return (
    <div className="stack">
      <PageHeader title={t('Tenants')} description={t('Manage tenants and quotas')}>
        <button type="button" className="primary" onClick={() => setCreating(true)}>
          <PlusIcon size={15} />
          <span>{t('Create tenant')}</span>
        </button>
      </PageHeader>

      <ListFilter
        list={list}
        placeholder={t('Search tenants…')}
        statuses={tenantFilterStatuses}
        status={status}
        onStatus={setStatus}
      />

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table
            headings={[
              t('Tenant'),
              t('Status'),
              t('Validity / Expiry'),
              t('Shops / Quota'),
              t('Members count'),
              t('Created'),
              { label: t('Action'), align: 'end' },
            ]}
          >
            {query.data.items.map((tenant) => (
              <tr key={tenant.id}>
                <td>
                  <Link to="/tenants/$tenantId" params={{ tenantId: tenant.id }} className="cell-primary">
                    {tenant.name}
                  </Link>
                  <div className="cell-sub mono">{tenant.slug}</div>
                </td>
                <td>
                  <TenantStatusBadge status={tenant.status} expiresAt={tenant.expiresAt} />
                </td>
                <td>
                  <TenantExpiryCell status={tenant.status} expiresAt={tenant.expiresAt} />
                </td>
                <td>
                  <QuotaBar used={tenant.shopsCount} max={tenant.maxShops} />
                </td>
                <td>{number(tenant.membersCount)}</td>
                <td className="muted">{date(tenant.createdAt)}</td>
                <td className="cell-actions">
                  <Link to="/tenants/$tenantId" params={{ tenantId: tenant.id }} className="btn btn-sm">
                    <span>{t('View details')}</span>
                    <ArrowRightIcon size={13} />
                  </Link>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty
            action={
              <button type="button" className="primary btn-sm" onClick={() => setCreating(true)}>
                <PlusIcon size={14} />
                {t('Create tenant')}
              </button>
            }
          />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>

      {creating && <TenantCreateDrawer onClose={closeCreate} />}
    </div>
  )
}

function TenantCreateDrawer({ onClose }: { onClose: () => void }) {
  const { t, date } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const requestId = useRef<string | undefined>(undefined)
  const [validityPeriod, setValidityPeriod] = useState<ValidityPeriodValue>('1y')
  const [templateChoice, setTemplateChoice] = useState<string>('__default__')
  const [created, setCreated] = useState<Output['tenants']['create']>()
  const domain = useQuery({ queryKey: ['platform', 'domains'], queryFn: () => client.platform.domains.get() })
  const activeTemplates = useQuery({
    queryKey: ['platform', 'templates', 'active-picker'],
    queryFn: () => client.platform.templates.list({ status: 'active', limit: 100, offset: 0 }),
  })
  const defaultTemplate = activeTemplates.data?.items.find((tpl) => tpl.isDefault) ?? activeTemplates.data?.items[0]
  const create = useMutation({
    mutationFn: (input: Input['tenants']['create']) => client.platform.tenants.create(input),
    gcTime: 0,
    onSuccess: (result) => {
      setCreated(result)
      toast.success(t('Tenant created'))
      void queryClient.invalidateQueries({ queryKey: ['platform'] })
    },
  })

  return (
    <Drawer title={t('Create tenant')} subtitle={t('Manage tenants and quotas')} onClose={onClose}>
      {created ? (
        <div className="stack">
          <div className="alert" data-tone="success">
            <CheckCircle2Icon size={16} />
            <div>
              <strong>{created.tenant.name}</strong>
              <div className="cell-sub">{t('Tenant created')}</div>
            </div>
          </div>
          {created.created && <AccountResult password={created.temporaryPassword} />}
          <div className="actions">
            <Link to="/tenants/$tenantId" params={{ tenantId: created.tenant.id }} className="btn primary" onClick={onClose}>
              <span>{t('Open tenant')}</span>
              <ArrowRightIcon size={14} />
            </Link>
            <button type="button" onClick={onClose}>
              {t('Done')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          {domain.isSuccess && !domain.data.primary && (
            <div className="alert" data-tone="warning">
              <AlertTriangleIcon size={16} />
              <span>{t('No primary domain')}</span>
            </div>
          )}
          {domain.isError && (
            <div className="alert" data-tone="error" role="alert">
              {errorMessage(domain.error, t('Unknown error'))}
            </div>
          )}

          <Form
            action="Create tenant"
            pending={create.isPending}
            submit={(data) => {
              requestId.current ??= crypto.randomUUID()
              const resolvedTemplateId =
                templateChoice === '__default__'
                  ? undefined
                  : templateChoice === '__empty__'
                    ? null
                    : templateChoice
              create.mutate({
                requestId: requestId.current,
                name: formText(data, 'name'),
                maxShops: Number(formText(data, 'maxShops')),
                validityPeriod,
                shopName: formText(data, 'shopName'),
                currency: formText(data, 'currency').toUpperCase(),
                adminName: formText(data, 'adminName'),
                adminEmail: formText(data, 'adminEmail'),
                subdomain: formText(data, 'subdomain') || undefined,
                templateId: resolvedTemplateId,
              })
            }}
          >
            <div className="form-section">
              <div className="form-section-head">
                <span className="form-section-title">{t('Basic info')}</span>
                <span className="form-section-desc">{t('Set the tenant name and maximum shop capacity.')}</span>
              </div>
              <Field label={t('Tenant name')} name="name" required maxLength={100} placeholder="Acme Corp" />
              <div className="grid-2">
                <Field label={t('Max shops')} name="maxShops" type="number" min={1} max={2147483647} defaultValue={5} required />
                <ValidityPeriodSelect
                  value={validityPeriod}
                  onChange={setValidityPeriod}
                  hint={
                    validityPeriod === 'permanent'
                      ? t('No expiration limit')
                      : t('Expires on {date}', {
                          date: date(previewTenantExpiry(null, validityPeriod, 'reset') ?? new Date()),
                        })
                  }
                />
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-head">
                <span className="form-section-title">{t('Initial shop')}</span>
                <span className="form-section-desc">{t('Create the first storefront and base currency for this tenant.')}</span>
              </div>
              <Field label={t('First shop name')} name="shopName" required maxLength={100} placeholder="Acme Store" />
              <div className="grid-2">
                <label className="field">
                  <span className="field-label">{t('Currency')}</span>
                  <select name="currency" defaultValue="USD" required>
                    {COMMON_CURRENCIES.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </label>
                <Field label={t('Optional subdomain')} name="subdomain" maxLength={63} placeholder="acme-store" />
              </div>
              <label className="field">
                <span className="field-label">{t('Initial shop template')}</span>
                <select
                  value={templateChoice}
                  onChange={(e) => setTemplateChoice(e.currentTarget.value)}
                >
                  <option value="__default__">
                    {defaultTemplate
                      ? t('Platform default ({name})', { name: defaultTemplate.name })
                      : t('Default template')}
                  </option>
                  {(activeTemplates.data?.items ?? [])
                    .filter((tpl) => !tpl.isDefault)
                    .map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({t(`Category: ${tpl.category}`)})
                        {tpl.stats.productsCount > 0 ? ` · ${t('{count} products', { count: tpl.stats.productsCount })}` : ''}
                      </option>
                    ))}
                  <option value="__empty__">{t('Empty shop (no starter template)')}</option>
                </select>
              </label>
            </div>

            <div className="form-section">
              <div className="form-section-head">
                <span className="form-section-title">{t('Administrator account')}</span>
                <span className="form-section-desc">{t('Assign or create the initial owner who can sign in and manage this tenant.')}</span>
              </div>
              <Field label={t('Admin name')} name="adminName" required maxLength={100} />
              <Field label={t('Admin email')} name="adminEmail" type="email" required placeholder="owner@example.com" />
            </div>
          </Form>

          <MutationResult mutation={create} />
        </div>
      )}
    </Drawer>
  )
}
