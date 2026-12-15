import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { BanIcon, KeyRoundIcon, ShieldCheckIcon } from 'lucide-react'
import { client, errorMessage } from '@/rpc-client'
import { useToast } from '@/toast'
import {
  Badge,
  ConfirmDialog,
  CopyButton,
  Drawer,
  Field,
  Form,
  formText,
  MutationResult,
  QueryResult,
  Status,
} from '@/ui'

export function UserDetailDrawer({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { t, date, number } = useAdminLocale()
  const toast = useToast()
  const [temporaryPassword, setTemporaryPassword] = useState<string>()
  const [showBanForm, setShowBanForm] = useState(false)
  const [confirmUnban, setConfirmUnban] = useState(false)
  const queryClient = useQueryClient()
  const queryKey = ['platform', 'user', userId]

  const query = useQuery({
    queryKey,
    queryFn: () => client.platform.users.get({ userId }),
  })

  const change = useMutation({
    mutationFn: (reason: string | null) =>
      reason === null
        ? client.platform.users.unban({ userId })
        : client.platform.users.ban({ userId, reason }),
    onSuccess: (updated, reason) => {
      setShowBanForm(false)
      setConfirmUnban(false)
      queryClient.setQueryData(queryKey, updated)
      toast.success(reason === null ? t('User unbanned') : t('User banned'))
      void queryClient.invalidateQueries({ queryKey: ['platform', 'users'] })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const resetPassword = useMutation({
    mutationFn: () => client.platform.users.resetPassword({ userId }),
    onSuccess: async (result) => {
      setTemporaryPassword(result.temporaryPassword)
      queryClient.setQueryData(queryKey, result.user)
      toast.success(t('Temporary password generated'))
      await queryClient.invalidateQueries({ queryKey: ['platform', 'users'] })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const user = query.data

  return (
    <Drawer title={user?.name ?? t('User')} subtitle={user?.email} onClose={onClose}>
      <QueryResult query={query}>
        {user && (
          <div className="stack-lg">
            <section className="card">
              <div className="card-header">
                <h3>{t('Account details')}</h3>
                <Status value={user.banned ? 'banned' : 'active'} label={user.banned ? 'Banned' : 'Active'} />
              </div>
              <div className="card-body">
                <dl className="definition">
                  <dt>{t('Name')}</dt>
                  <dd><strong>{user.name}</strong></dd>
                  <dt>{t('Email')}</dt>
                  <dd>
                    <span className="copy-box">
                      <span>{user.email}</span>
                      <CopyButton value={user.email} />
                    </span>
                  </dd>
                  <dt>{t('Role')}</dt>
                  <dd>
                    <Badge tone={user.role === 'superadmin' ? 'accent' : 'neutral'}>
                      {user.role === 'superadmin' ? t('Platform administrator') : t('User')}
                    </Badge>
                  </dd>
                  <dt>{t('Tenants')}</dt>
                  <dd>{number(user.tenants)}</dd>
                  <dt>{t('Shops')}</dt>
                  <dd>{number(user.shops)}</dd>
                  <dt>{t('Created')}</dt>
                  <dd className="muted">{date(user.createdAt)}</dd>
                  {user.banReason && (
                    <>
                      <dt>{t('Ban reason')}</dt>
                      <dd className="error">{user.banReason}</dd>
                    </>
                  )}
                </dl>
              </div>
            </section>

            <section className="card">
              <div className="card-header">
                <div className="card-header-text">
                  <h3>{t('Security')}</h3>
                  <span className="card-desc">
                    {t('Generate a one-time temporary password. The user must change it at next sign-in.')}
                  </span>
                </div>
              </div>
              <div className="card-body stack">
                {temporaryPassword ? (
                  <div className="stack">
                    <div className="alert" data-tone="warning">
                      <KeyRoundIcon size={16} />
                      <span>{t('Temporary password note')}</span>
                    </div>
                    <Field label={t('Temporary password')} readOnly value={temporaryPassword} className="mono" />
                    <div className="actions">
                      <CopyButton value={temporaryPassword} label={t('Copy password')} />
                    </div>
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      disabled={resetPassword.isPending}
                      onClick={() => resetPassword.mutate()}
                    >
                      <KeyRoundIcon size={14} />
                      <span>{resetPassword.isPending ? t('Loading') : t('Reset user password')}</span>
                    </button>
                  </div>
                )}
                <MutationResult mutation={resetPassword} />
              </div>
            </section>

            <section className="danger-card">
              <div className="card-header">
                <div className="card-header-text">
                  <h3>{t('Danger zone')}</h3>
                  <span className="card-desc">{t('Banned users cannot sign in to any shop or console.')}</span>
                </div>
              </div>
              <div className="card-body stack">
                {user.banned ? (
                  <div>
                    <button
                      type="button"
                      disabled={change.isPending}
                      onClick={() => setConfirmUnban(true)}
                    >
                      <ShieldCheckIcon size={14} />
                      <span>{t('Unban user')}</span>
                    </button>
                  </div>
                ) : showBanForm ? (
                  <Form
                    action="Ban user"
                    pending={change.isPending}
                    submit={(data) => change.mutate(formText(data, 'reason'))}
                  >
                    <Field
                      label={t('Ban reason')}
                      name="reason"
                      maxLength={500}
                      placeholder={t('Enter a reason for banning this account')}
                      required
                    />
                    <div className="actions">
                      <button type="button" onClick={() => setShowBanForm(false)}>
                        {t('Cancel')}
                      </button>
                    </div>
                  </Form>
                ) : (
                  <div>
                    <button
                      type="button"
                      className="btn-danger-outline"
                      onClick={() => {
                        change.reset()
                        setShowBanForm(true)
                      }}
                    >
                      <BanIcon size={14} />
                      <span>{t('Ban user')}</span>
                    </button>
                  </div>
                )}
                <MutationResult mutation={change} />
              </div>
            </section>
          </div>
        )}
      </QueryResult>

      {user && confirmUnban && (
        <ConfirmDialog
          title={t('Unban user')}
          description={t('Confirm status', { action: t('Unban'), name: user.name })}
          confirmLabel={t('Unban')}
          pending={change.isPending}
          onConfirm={() => change.mutate(null)}
          onCancel={() => setConfirmUnban(false)}
        />
      )}
    </Drawer>
  )
}
