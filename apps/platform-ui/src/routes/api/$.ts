import { createFileRoute } from '@tanstack/react-router'
import { platformApp } from '@shopnex/api'

const handler = ({ request }: { request: Request }) => platformApp.fetch(request)

export const Route = createFileRoute('/api/$')({
  server: { handlers: { GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler } },
})
