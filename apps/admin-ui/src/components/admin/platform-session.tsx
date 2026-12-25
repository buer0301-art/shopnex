import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { LanguageSelect, useAdminLocale } from '@shopnex/admin-i18n/react'
import type { Locale } from '@shopnex/admin-i18n'
import { Button } from '@/components/ui/button'
import { client } from '@/lib/orpc'

export function AdminLanguageSelect() {
  const { t } = useAdminLocale()
  const save = useMutation({
    mutationFn: (locale: Locale) => client.admin.me.preferences.update({ locale }),
    onSuccess: () => window.location.reload(),
  })
  return <div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm">
    <LanguageSelect onChange={(locale) => save.mutate(locale)} disabled={save.isPending} />
    {save.isError && <span role="alert" className="text-destructive">{t('Unknown error')}</span>}
  </div>
}

export function ImpersonationBanner({ shop, expiresAt, platformUrl }: { shop: string; expiresAt: Date; platformUrl: string | null }) {
  const { t } = useAdminLocale()
  useEffect(() => {
    const timer = window.setTimeout(() => window.location.replace('/admin/platform-session'), Math.max(0, new Date(expiresAt).getTime() - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiresAt])
  return <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/60 dark:text-amber-100" role="status">
    <strong>{t('Impersonation notice', { shop })}</strong>
    <ExitImpersonation platformUrl={platformUrl} />
  </div>
}

export function ExitImpersonation({ platformUrl }: { platformUrl: string | null }) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const { t } = useAdminLocale()
  async function exit() {
    setPending(true)
    setFailed(false)
    try {
      const response = await fetch('/api/auth/platform-impersonation/stop', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      if (!response.ok) throw new Error()
      window.location.replace(platformUrl ?? '/admin/login')
    } catch {
      setFailed(true)
      setPending(false)
    }
  }
  return <div className="flex items-center gap-2">
    <Button
      variant="outline"
      size="sm"
      type="button"
      className="text-foreground"
      disabled={pending}
      onClick={() => void exit()}
    >
      {pending ? t('Loading') : t('Return to Platform')}
    </Button>
    {failed && <span role="alert" className="text-destructive">{t('Unknown error')}</span>}
  </div>
}
