import { createFileRoute } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { LanguageSelect, useAdminLocale } from '@shopnex/admin-i18n/react'
import type { Locale } from '@shopnex/admin-i18n'
import { ExternalLinkIcon, GlobeIcon, ShieldCheckIcon } from 'lucide-react'
import { client, errorMessage } from '@/rpc-client'
import { useToast } from '@/toast'
import { Badge, CopyButton, PageHeader } from '@/ui'

export const Route = createFileRoute('/_console/settings')({ component: Settings })

function Settings() {
  const { platform } = Route.useRouteContext()
  const { t } = useAdminLocale()
  const toast = useToast()

  const saveLanguage = useMutation({
    mutationFn: (input: { locale: Locale }) => client.admin.me.preferences.update(input),
    onSuccess: () => window.location.reload(),
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  if (platform.status !== 'allowed') return null

  const merchantAdminUrl = platform.adminUrl ? new URL('/admin', platform.adminUrl).href : null

  return (
    <div className="stack-lg">
      <PageHeader
        title={t('Platform settings')}
        description={t('Manage your platform administrator profile and preferences.')}
      />

      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <div className="row">
              <ShieldCheckIcon size={16} />
              <h2>{t('Account')}</h2>
            </div>
            <Badge tone="accent">{t('Platform administrator')}</Badge>
          </div>
          <div className="card-body">
            <dl className="definition">
              <dt>{t('Name')}</dt>
              <dd><strong>{platform.account.name}</strong></dd>
              <dt>{t('Email')}</dt>
              <dd>
                <span className="copy-box">
                  <span>{platform.account.email}</span>
                  <CopyButton value={platform.account.email} />
                </span>
              </dd>
            </dl>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <div className="row">
              <GlobeIcon size={16} />
              <h2>{t('Interface language')}</h2>
            </div>
          </div>
          <div className="card-body stack">
            <p className="card-desc">{t('Choose the display language for the Platform console.')}</p>
            <div style={{ maxWidth: 260 }}>
              <LanguageSelect
                disabled={saveLanguage.isPending}
                onChange={(locale) => saveLanguage.mutate({ locale })}
              />
            </div>
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-header">
          <h2>{t('Environment & shortcuts')}</h2>
        </div>
        <div className="card-body">
          <dl className="definition">
            <dt>{t('Merchant admin URL')}</dt>
            <dd>
              {merchantAdminUrl ? (
                <div className="row">
                  <a href={merchantAdminUrl} target="_blank" rel="noreferrer" className="row" style={{ gap: 4 }}>
                    <code>{merchantAdminUrl}</code>
                    <ExternalLinkIcon size={13} />
                  </a>
                  <CopyButton value={merchantAdminUrl} />
                </div>
              ) : (
                <span className="muted">{t('No admin configured')}</span>
              )}
            </dd>
          </dl>
        </div>
      </section>
    </div>
  )
}
