import { createFileRoute } from '@tanstack/react-router'
import { isShopManager } from '@/lib/admin-access'
import { TrackingSettings } from '@/screens/settings/tracking-settings'

export const Route = createFileRoute('/admin/settings/tracking')({ component: TrackingPage })

function TrackingPage() {
  const { access } = Route.useRouteContext()
  return (
    <TrackingSettings
      key={access.tenant?.shop.id}
      storefrontUrl={access.tenant?.shop.storefrontUrl ?? null}
      canManage={isShopManager(access.tenant)}
    />
  )
}
