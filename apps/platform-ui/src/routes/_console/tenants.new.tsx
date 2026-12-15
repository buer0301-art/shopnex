import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_console/tenants/new')({ beforeLoad: () => { throw redirect({ to: '/tenants' }) } })
