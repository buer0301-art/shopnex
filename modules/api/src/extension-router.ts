import { ORPCError } from '@orpc/server'
import { listExtensionShops, revokeExtensionSession, signInExtension } from '@shopnex/auth'
import {
  extensionLoginInput,
  extensionLoginOutput,
  extensionSessionOutput,
} from '@shopnex/auth/contract'
import { z } from 'zod'
import { authed, pub } from './orpc'

export const extensionRouter = {
  login: pub
    .route({ method: 'POST', path: '/extension/login' })
    .input(extensionLoginInput)
    .output(extensionLoginOutput)
    .handler(({ input, context }) => signInExtension(input, context.headers)),

  session: authed
    .route({ method: 'GET', path: '/extension/session' })
    .output(extensionSessionOutput)
    .handler(async ({ context }) => {
      if (context.session.platformImpersonation) {
        throw new ORPCError('FORBIDDEN', { message: 'Exit Platform impersonation first' })
      }
      const shops = await listExtensionShops(context.user)
      return {
        user: {
          id: context.user.id,
          name: context.user.name,
          email: context.user.email,
          image: context.user.image ?? null,
        },
        shops,
      }
    }),

  logout: pub
    .route({ method: 'POST', path: '/extension/logout' })
    .output(z.object({ ok: z.boolean() }))
    .handler(({ context }) => revokeExtensionSession(context.headers)),
}
