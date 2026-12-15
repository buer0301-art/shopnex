import { createORPCClient, ORPCError } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { RouterClient, InferRouterInputs, InferRouterOutputs } from '@orpc/server'
import type { Router } from '@shopnex/api/router'

type PlatformRouter = { platform: Router['platform']; admin: { me: Router['admin']['me'] } }
const link = new RPCLink({ url: () => new URL('/api/rpc', window.location.origin) })
export const client: RouterClient<PlatformRouter> = createORPCClient(link)
export type Output = InferRouterOutputs<PlatformRouter>['platform']
export type Input = InferRouterInputs<PlatformRouter>['platform']

export function handleExpiredSession(error: unknown) {
  if (error instanceof ORPCError && error.code === 'UNAUTHORIZED') window.location.replace('/login')
}

export function errorMessage(error: unknown, fallback: string) {
  if (error instanceof ORPCError && error.status < 500) return error.message
  return fallback
}
