import { createFileRoute } from '@tanstack/react-router'
import { NoAccess } from '@/components/admin/no-access'
import { PageHeader } from '@/components/admin/page-header'
import { isTenantManager } from '@/lib/admin-access'
import { AiCard } from '@/screens/settings/ai-card'
import { McpConnectCard } from '@/screens/settings/mcp-connect-card'

export const Route = createFileRoute('/admin/settings/ai')({ component: AiSettingsPage })

function AiSettingsPage() {
  const { access } = Route.useRouteContext()
  const tenant = access.tenant
  if (!tenant || !isTenantManager(tenant)) {
    return <NoAccess message="Only tenant owners and administrators can configure tenant AI endpoints and API keys." />
  }
  return (
    <>
      <PageHeader title="AI" />
      <AiCard />
      <McpConnectCard />
    </>
  )
}
