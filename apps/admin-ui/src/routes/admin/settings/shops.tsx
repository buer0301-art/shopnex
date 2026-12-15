import { createFileRoute } from '@tanstack/react-router'
import { NoAccess } from '@/components/admin/no-access'
import { PageHeader } from '@/components/admin/page-header'
import { isTenantManager } from '@/lib/admin-access'
import { ManagedShops } from '@/screens/settings/managed-shops'

export const Route = createFileRoute('/admin/settings/shops')({ component: ShopsPage })

function ShopsPage() {
  const { access } = Route.useRouteContext()
  const tenant = access.tenant
  if (!tenant || !access.multiTenant || !isTenantManager(tenant))
    return <NoAccess message="Only tenant owners and administrators can manage shops and staff." />
  return <>
    <PageHeader title="Shop management" />
    <ManagedShops tenantId={tenant.shop.tenantId} currentId={tenant.shop.id} />
  </>
}
