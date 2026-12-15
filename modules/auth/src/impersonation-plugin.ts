import { z } from 'zod'
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api'
import { TenantError } from '@shopnex/tenancy'
import {
  IMPERSONATION_COOKIE,
  consumeImpersonation,
  impersonationToken,
  requireImpersonationOrigin,
  revokeCurrentImpersonation,
} from './impersonation'

async function authResult<T>(run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof TenantError) {
      const status = error.code === 'INVALID_INPUT' ? 'BAD_REQUEST' : error.code
      throw new APIError(status, { message: error.message })
    }
    throw error
  }
}

export const platformImpersonation = () => ({
  id: 'platform-impersonation',
  endpoints: {
    consumePlatformImpersonation: createAuthEndpoint(
      '/platform-impersonation/consume',
      {
        method: 'POST',
        body: z.object({ token: z.string().min(32).max(128) }),
      },
      (ctx) =>
        authResult(async () => {
          const actor = await getSessionFromCtx(ctx)
          if (!actor) throw new APIError('UNAUTHORIZED')
          const grant = await consumeImpersonation(actor, ctx.headers ?? new Headers(), ctx.body.token)
          ctx.setCookie(IMPERSONATION_COOKIE, grant.sessionToken, {
            path: '/',
            httpOnly: true,
            sameSite: 'lax',
            secure: ctx.context.authCookies.sessionToken.attributes.secure,
            maxAge: Math.max(0, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)),
          })
          return ctx.json({ shopId: grant.shopId, expiresAt: grant.expiresAt })
        }),
    ),
    stopPlatformImpersonation: createAuthEndpoint('/platform-impersonation/stop', { method: 'POST' }, (ctx) =>
      authResult(async () => {
        const headers = ctx.headers ?? new Headers()
        requireImpersonationOrigin(headers, 'admin')
        const actor = await getSessionFromCtx(ctx)
        const token = impersonationToken(headers)
        if (actor && token) await revokeCurrentImpersonation(actor, token)
        ctx.setCookie(IMPERSONATION_COOKIE, '', {
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: ctx.context.authCookies.sessionToken.attributes.secure,
          maxAge: 0,
        })
        return ctx.json({ ok: true })
      }),
    ),
  },
})
