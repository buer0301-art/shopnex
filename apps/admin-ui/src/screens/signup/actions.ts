import { publicFn } from '@/lib/server-fn'
import { getRequest } from '@tanstack/react-start/server'
import { getAdminSession } from '@shopnex/auth'
import { createPersonalTenant, isOpenSignup } from '@shopnex/tenancy'

export type SignupResult = { error?: string }

// New accounts get their shop when they are created (createShopForNewAccount in @shopnex/auth). This is only for an
// account made before that, which has none: the "Create your shop" card. One shop each.
export const createMyShop = publicFn({ method: 'POST' }).handler(async (): Promise<SignupResult> => {
  if (!isOpenSignup) return { error: 'Creating shops is disabled' }
  const session = await getAdminSession(getRequest().headers)
  if (!session) return { error: 'Sign in first' }
  if (session.session.platformImpersonation || session.user.mustChangePassword)
    return { error: 'Account setup required' }
  if (!(await createPersonalTenant(session.user.id))) return { error: 'You already have a shop' }
  return {}
})
