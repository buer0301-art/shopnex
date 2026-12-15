import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  AlertCircleIcon,
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from 'lucide-react'
import { client, errorMessage, type Input, type Output } from '@/rpc-client'
import { useToast } from '@/toast'
import {
  ConfirmDialog,
  CopyButton,
  Drawer,
  Empty,
  Field,
  Form,
  formText,
  ListFilter,
  MutationResult,
  PageHeader,
  Pager,
  QueryResult,
  shopStatuses,
  Status,
  Table,
  useList,
} from '@/ui'

export const Route = createFileRoute('/_console/domains')({ component: Domains })

const domainStatus = { pending: 'Pending', verified: 'Verified', disabled: 'Disabled' } as const
const checkStatus = { unchecked: 'Unchecked', valid: 'Valid', failed: 'Failed', expiring: 'Expiring' } as const
const domainKey = ['platform', 'domains']

function Domains() {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [confirmPromote, setConfirmPromote] = useState(false)
  const [editing, setEditing] = useState(false)
  const list = useList()
  const domains = useQuery({ queryKey: domainKey, queryFn: () => client.platform.domains.get() })
  const shops = useQuery({
    queryKey: ['platform', 'shops', list.input],
    queryFn: () => client.platform.shops(list.input),
  })

  const configure = useMutation({
    mutationFn: (input: Input['domains']['configure']) => client.platform.domains.configure(input),
    onSuccess: async (_, vars) => {
      setConfirmPromote(false)
      setEditing(false)
      toast.success(vars.makePrimary ? t('Primary domain updated') : t('Domain saved'))
      await queryClient.invalidateQueries({ queryKey: domainKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const primary = domains.data?.primary
  const candidate = domains.data?.candidate

  const step1Done = Boolean(primary || candidate)
  const step2Done = Boolean(primary?.status === 'verified' || candidate?.status === 'verified')
  const step3Done = Boolean(primary?.status === 'verified' && !candidate)

  return (
    <div className="stack-lg">
      <PageHeader
        title={t('Domains')}
        description={t('Configure root domains, DNS, and SSL certificates.')}
      >
        <button
          type="button"
          className="primary"
          onClick={() => {
            configure.reset()
            setEditing(true)
          }}
        >
          <PlusIcon size={15} />
          <span>{t('Configure domain')}</span>
        </button>
      </PageHeader>

      <div className="steps-grid" aria-label={t('Verification steps')}>
        <div className="step-card" data-done={step1Done}>
          <span className="step-num">{step1Done ? <CheckIcon size={13} /> : '1'}</span>
          <span className="step-title">{t('Step 1: Add candidate domain')}</span>
        </div>
        <div className="step-card" data-done={step2Done}>
          <span className="step-num">{step2Done ? <CheckIcon size={13} /> : '2'}</span>
          <span className="step-title">{t('Step 2: Configure DNS & verify ownership')}</span>
        </div>
        <div className="step-card" data-done={step3Done}>
          <span className="step-num">{step3Done ? <CheckIcon size={13} /> : '3'}</span>
          <span className="step-title">{t('Step 3: Promote to primary domain')}</span>
        </div>
      </div>

      <QueryResult query={domains} rows={3}>
        <div className="grid-2">
          {primary ? (
            <DomainDetails domain={primary} title={t('Primary domain')} />
          ) : (
            <section className="card">
              <div className="card-header">
                <h2>{t('Primary domain')}</h2>
              </div>
              <div className="card-body">
                <Empty
                  title={t('No primary domain')}
                  action={
                    <button type="button" className="primary btn-sm" onClick={() => setEditing(true)}>
                      <PlusIcon size={14} />
                      {t('Add domain')}
                    </button>
                  }
                />
              </div>
            </section>
          )}

          {candidate ? (
            <DomainDetails
              domain={candidate}
              title={t('Domain candidate')}
              footer={
                candidate.status === 'verified' && (
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={configure.isPending}
                    onClick={() => setConfirmPromote(true)}
                  >
                    <ShieldCheckIcon size={14} />
                    <span>{t('Change primary domain')}</span>
                  </button>
                )
              }
            />
          ) : (
            <section className="card">
              <div className="card-header">
                <h2>{t('Domain candidate')}</h2>
              </div>
              <div className="card-body stack">
                <div className="empty-state" style={{ border: 0, padding: '1.5rem 0.5rem' }}>
                  <div className="empty-icon">
                    <GlobeIcon size={20} />
                  </div>
                  <h3>{t('No candidate domain configured')}</h3>
                  <p>{t('Add a new root domain if you want to set up or migrate the platform domain.')}</p>
                  <button type="button" className="btn-sm" onClick={() => setEditing(true)}>
                    <PlusIcon size={14} />
                    <span>{t('Add domain')}</span>
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>

        {domains.data?.publicIngress && (
          <div className="alert" data-tone="info">
            <GlobeIcon size={16} />
            <div className="row" style={{ flex: 1 }}>
              <span>{t('DNS ingress')}:</span>
              <span className="copy-box">
                <code>{domains.data.publicIngress}</code>
                <CopyButton value={domains.data.publicIngress} />
              </span>
            </div>
          </div>
        )}
      </QueryResult>

      {editing && (
        <Drawer title={t('Configure domain')} onClose={() => setEditing(false)}>
          <div className="stack">
            <Form
              action="Save"
              pending={configure.isPending}
              submit={(data) => configure.mutate({ rootDomain: formText(data, 'rootDomain') })}
            >
              <Field
                label={t('Domain')}
                name="rootDomain"
                maxLength={300}
                placeholder="example.com"
                required
                defaultValue={candidate?.rootDomain ?? ''}
              />
            </Form>
            <MutationResult mutation={configure} />
          </div>
        </Drawer>
      )}

      {candidate && confirmPromote && (
        <ConfirmDialog
          title={t('Change primary domain')}
          description={t('Confirm primary', { old: primary?.rootDomain ?? '—', next: candidate.rootDomain })}
          confirmLabel={t('Confirm')}
          pending={configure.isPending}
          onConfirm={() =>
            configure.mutate({
              rootDomain: candidate.rootDomain,
              makePrimary: true,
              confirmed: true,
              expectedPrimaryId: primary?.id ?? null,
            })
          }
          onCancel={() => setConfirmPromote(false)}
        />
      )}

      <div className="stack">
        <div className="row-between">
          <h2>{t('Generated shop URLs')}</h2>
        </div>
        <ListFilter list={list} placeholder={t('Search shops…')} />
        <QueryResult query={shops}>
          {shops.data?.items.length ? (
            <Table
              headings={[
                t('Shop'),
                t('Shop status'),
                primary?.rootDomain ?? t('Primary domain'),
                ...(candidate ? [candidate.rootDomain] : []),
              ]}
            >
              {shops.data.items.map((shop) => {
                const primaryUrl = primary ? `https://${shop.subdomain}.${primary.rootDomain}` : null
                const candidateUrl = candidate ? `https://${shop.subdomain}.${candidate.rootDomain}` : null
                return (
                  <tr key={shop.id}>
                    <td>
                      <div className="cell-primary">{shop.name}</div>
                      <div className="cell-sub mono">{shop.subdomain}</div>
                    </td>
                    <td>
                      <Status value={shop.shopStatus} label={shopStatuses[shop.shopStatus]} />
                    </td>
                    <td>
                      {primaryUrl ? (
                        <div className="row">
                          <a href={primaryUrl} target="_blank" rel="noreferrer" className="row" style={{ gap: 4 }}>
                            <code>{primaryUrl}</code>
                            <ExternalLinkIcon size={12} />
                          </a>
                          <CopyButton value={primaryUrl} />
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    {candidate && (
                      <td>
                        {candidateUrl ? (
                          <div className="row">
                            <code>{candidateUrl}</code>
                            <CopyButton value={candidateUrl} />
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
            </Table>
          ) : (
            <Empty />
          )}
          <Pager list={list} total={shops.data?.total ?? 0} />
        </QueryResult>
      </div>
    </div>
  )
}

function DomainDetails({
  domain,
  title,
  footer,
}: {
  domain: NonNullable<Output['domains']['get']['primary']>
  title: string
  footer?: React.ReactNode
}) {
  const { t, date } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const check = useMutation({
    mutationFn: (action: 'verify' | 'checkDns' | 'checkSsl') => client.platform.domains[action]({ id: domain.id }),
    onSuccess: async () => {
      toast.success(t('Domain check completed'))
      await queryClient.invalidateQueries({ queryKey: domainKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const errors = [domain.verificationError, domain.dnsResult?.error, domain.sslError].filter(Boolean)

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <h2>{title}</h2>
          <Status value={domain.status} label={domainStatus[domain.status]} />
        </div>
        <span className="mono">{domain.rootDomain}</span>
      </div>
      <div className="card-body stack">
        <dl className="definition">
          {!domain.isPrimary && (
            <>
              <dt>{t('DNS record')}</dt>
              <dd className="stack-sm">
                <span className="copy-box">
                  <code>{`_shopnex-challenge.${domain.rootDomain}`}</code>
                  <CopyButton value={`_shopnex-challenge.${domain.rootDomain}`} />
                </span>
                <span className="copy-box">
                  <code>{domain.verificationToken}</code>
                  <CopyButton value={domain.verificationToken} />
                </span>
              </dd>
            </>
          )}
          <dt>{t('DNS check')}</dt>
          <dd className="row">
            <code>{`*.${domain.rootDomain}`}</code>
            <Status value={domain.dnsStatus} label={checkStatus[domain.dnsStatus]} />
          </dd>
          {domain.dnsResult && (
            <>
              <dt>{t('DNS expected')}</dt>
              <dd>{domain.dnsResult.expected.join(', ') || '—'}</dd>
              <dt>{t('DNS found')}</dt>
              <dd>{domain.dnsResult.actual.join(', ') || '—'}</dd>
            </>
          )}
          <dt>{t('SSL check')}</dt>
          <dd className="row">
            <Status value={domain.sslStatus} label={checkStatus[domain.sslStatus]} />
            {domain.sslExpiresAt && (
              <span className="muted" style={{ fontSize: '0.78rem' }}>
                {t('Expires')}: {date(domain.sslExpiresAt)}
              </span>
            )}
          </dd>
        </dl>

        {errors.map((message, index) => (
          <div key={index} className="alert" data-tone="error">
            <AlertCircleIcon size={15} />
            <span>{message}</span>
          </div>
        ))}

        <div className="actions">
          {domain.status === 'pending' && (
            <button type="button" className="primary btn-sm" disabled={check.isPending} onClick={() => check.mutate('verify')}>
              <ShieldCheckIcon size={14} />
              <span>{check.isPending && check.variables === 'verify' ? t('Loading') : t('Verify')}</span>
            </button>
          )}
          <button type="button" className="btn-sm" disabled={check.isPending} onClick={() => check.mutate('checkDns')}>
            <RefreshCwIcon size={13} />
            <span>{check.isPending && check.variables === 'checkDns' ? t('Loading') : t('Check DNS')}</span>
          </button>
          <button type="button" className="btn-sm" disabled={check.isPending} onClick={() => check.mutate('checkSsl')}>
            <RefreshCwIcon size={13} />
            <span>{check.isPending && check.variables === 'checkSsl' ? t('Loading') : t('Check SSL')}</span>
          </button>
          {footer}
        </div>
        <MutationResult mutation={check} />
      </div>
    </section>
  )
}
