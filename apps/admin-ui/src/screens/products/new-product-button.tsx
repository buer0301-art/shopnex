import { Link } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function NewProductButton() {
  return (
    <Button render={<Link to="/admin/products/new" />}>
      <PlusIcon />
      New product
    </Button>
  )
}
