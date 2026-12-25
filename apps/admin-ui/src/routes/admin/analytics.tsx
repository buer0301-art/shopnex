import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { isShopManager } from '@/lib/admin-access'
import { AnalyticsDashboard } from '@/screens/analytics/analytics-dashboard'

export const Route = createFileRoute('/admin/analytics')({ component: AnalyticsPage })

function AnalyticsPage() {
  const { access } = Route.useRouteContext()
  return (
    <Page>
      <AnalyticsDashboard
        key={access.tenant?.shop.id}
        storefrontUrl={access.tenant?.shop.storefrontUrl ?? null}
        canManage={isShopManager(access.tenant)}
      />
    </Page>
  )
}
