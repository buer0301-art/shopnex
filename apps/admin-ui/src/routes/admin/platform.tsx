import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { Page } from '@/components/admin/page'

export const Route = createFileRoute('/admin/platform')({
  staticData: { standalone: true },
  beforeLoad: ({ context }) => {
    if (context.access.platformUrl) throw redirect({ href: context.access.platformUrl })
  },
  component: PlatformPage,
})

function PlatformPage() {
  const { t } = useAdminLocale()
  return <Page><p>{t('No Platform configured')}</p></Page>
}
