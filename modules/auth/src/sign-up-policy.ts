// Only setup and trusted scripts can create accounts when public registration is disabled.
import { AsyncLocalStorage } from 'node:async_hooks'
import { APIError } from 'better-auth/api'
import { createPersonalTenant, isOpenSignup } from '@shopnex/tenancy'
import type { SignInIntent } from './intent'
import { SIGNUP_LIMIT_MESSAGE, takeGlobalSignup } from './signup-limit'

const trusted = new AsyncLocalStorage<true>()

export function withSignUpAllowed<T>(fn: () => T) {
  return trusted.run(true, fn)
}

export function assertSignUpAllowed() {
  if (trusted.getStore()) return
  if (!isOpenSignup) throw new APIError('FORBIDDEN', { message: 'Sign-up is disabled. Contact your administrator.' })
  if (takeGlobalSignup() !== null) throw new APIError('TOO_MANY_REQUESTS', { message: SIGNUP_LIMIT_MESSAGE })
}

export const NO_ACCOUNT_MESSAGE = 'No account for this address yet. Sign up first, or contact your administrator.'

export function assertSignUpMatchesIntent(intent: { kind?: SignInIntent }) {
  if (!trusted.getStore() && intent.kind === 'login') throw new APIError('FORBIDDEN', { message: NO_ACCOUNT_MESSAGE })
}

export async function createShopForNewAccount(user: { id: string; email: string }) {
  if (isOpenSignup && !trusted.getStore()) await createPersonalTenant(user.id)
}
