import { createFileRoute } from '@tanstack/react-router'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { ExitImpersonation } from '@/components/admin/platform-session'

export const Route = createFileRoute('/admin/platform-session')({
  staticData: { standalone: true },
  component: PlatformSession,
})

function PlatformSession() {
  const { access } = Route.useRouteContext()
  const { t } = useAdminLocale()
  return <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
    <h1 className="text-xl font-semibold">{t('Impersonation ended')}</h1>
    <ExitImpersonation platformUrl={access.platformUrl} />
  </main>
}
