import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { getAdminSession, isSuperAdmin } from '@shopnex/auth'
import { headerLanguages, resolveLocale } from '@shopnex/admin-i18n'

export const getPlatformContext = createServerFn({ method: 'GET' }).handler(async () => {
  const headers = getRequest().headers
  const session = await getAdminSession(headers)
  const locale = resolveLocale(session?.user.adminLocale, headerLanguages(headers.get('accept-language')))
  if (!session) return { status: 'signed-out' as const, locale }
  if (!isSuperAdmin(session.user) || session.user.mustChangePassword) return { status: 'forbidden' as const, locale }
  return {
    status: 'allowed' as const,
    locale,
    account: { name: session.user.name, email: session.user.email },
    adminUrl: process.env.APP_URL ?? null,
  }
})
