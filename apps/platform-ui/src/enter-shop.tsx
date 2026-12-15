import { useMutation } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { ArrowUpRightIcon } from 'lucide-react'
import { client, errorMessage } from './rpc-client'
import { useToast } from './toast'

export function EnterShop({
  tenantId,
  shopId,
  adminUrl,
  size = 'sm',
}: {
  tenantId: string
  shopId: string
  adminUrl: string | null
  size?: 'sm' | 'md'
}) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const enter = useMutation({
    mutationFn: async () => {
      if (!adminUrl) return
      const action = new URL('/admin/platform-entry', adminUrl).href
      const { token } = await client.platform.impersonation.create({ tenantId, shopId })
      // A navigation POST keeps the credential out of browser history and request URLs.
      const form = document.createElement('form')
      form.method = 'POST'
      form.action = action
      const input = document.createElement('input')
      input.type = 'hidden'
      input.name = 'token'
      input.value = token
      form.append(input)
      document.body.append(form)
      form.submit()
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  return (
    <button
      type="button"
      className={size === 'sm' ? 'btn-sm' : undefined}
      title={adminUrl ? t('Switch to this shop’s admin console') : t('No admin configured')}
      disabled={!adminUrl || enter.isPending}
      onClick={() => enter.mutate()}
    >
      <span>{enter.isPending ? t('Preparing shop') : t('Enter shop')}</span>
      <ArrowUpRightIcon size={14} />
    </button>
  )
}
