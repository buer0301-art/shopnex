import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { NoAccess } from '@/components/admin/no-access'
import { isTenantManager } from '@/lib/admin-access'
import { StaffManager } from '@/screens/staff/staff-manager'

export const Route = createFileRoute('/admin/settings/staff')({ component: StaffPage })
function StaffPage() {
  const { access } = Route.useRouteContext()
  const { tenant, session } = access
  if (!tenant || !session || !isTenantManager(tenant))
    return <NoAccess message="Only tenant owners and administrators can manage shops and staff." />
  return <>
    <PageHeader title="Staff" />
    <StaffManager tenantId={tenant.shop.tenantId} currentUserId={session.user.id} />
  </>
}
