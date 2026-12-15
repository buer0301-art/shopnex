import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { CheckCircle2Icon, KeyRoundIcon } from 'lucide-react'
import { CopyButton, Field } from '@/ui'

export function AccountResult({ password }: { password: string | null }) {
  const { t } = useAdminLocale()
  if (!password) {
    return (
      <div className="alert" data-tone="info" role="status">
        <CheckCircle2Icon size={16} />
        <span>{t('Existing account linked. The password is unchanged.')}</span>
      </div>
    )
  }

  return (
    <div className="form-section">
      <div className="alert" data-tone="warning">
        <KeyRoundIcon size={16} />
        <span>{t('This password is shown once. Save it now. The user must change it at first sign-in.')}</span>
      </div>
      <Field label={t('Temporary password')} readOnly value={password} className="mono" />
      <div className="actions">
        <CopyButton value={password} label={t('Copy password')} />
      </div>
    </div>
  )
}
