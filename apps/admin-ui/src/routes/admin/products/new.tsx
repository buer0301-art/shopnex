import { createFileRoute } from '@tanstack/react-router'
import { NewProduct } from '@/screens/products/new/new-product'

export const Route = createFileRoute('/admin/products/new')({ component: NewProductPage })
function NewProductPage() {
  const { access } = Route.useRouteContext()
  return (
    <div className="mx-auto max-w-6xl">
      <NewProduct currency={access.tenant?.shop.currency ?? 'USD'} />
    </div>
  )
}
