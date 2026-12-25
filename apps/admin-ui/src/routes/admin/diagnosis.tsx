import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { StoreDiagnosis } from '@/screens/diagnosis/store-diagnosis'

export const Route = createFileRoute('/admin/diagnosis')({ component: DiagnosisPage })

function DiagnosisPage() {
  const { access } = Route.useRouteContext()
  return (
    <Page>
      <StoreDiagnosis key={access.tenant?.shop.id} />
    </Page>
  )
}
