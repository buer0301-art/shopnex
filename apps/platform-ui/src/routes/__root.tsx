import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import { LocaleProvider } from '@shopnex/admin-i18n/react'
import { getPlatformContext } from '@/session.functions'
import { ToastProvider } from '@/toast'
import '../styles.css'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  beforeLoad: async () => ({ platform: await getPlatformContext() }),
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'robots', content: 'noindex, nofollow' },
      // The admin validates the Origin on the cross-origin shop-entry POST. Never send the tenant path.
      { name: 'referrer', content: 'strict-origin' },
      { title: 'ShopZero Platform' },
    ],
    links: [
      { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
    ],
  }),
  component: Root,
})

function Root() {
  const { queryClient, platform } = Route.useRouteContext()
  const locale = platform.locale
  return (
    <html lang={locale}>
      <head><HeadContent /></head>
      <body>
        <QueryClientProvider client={queryClient}>
          <LocaleProvider locale={locale}>
            <ToastProvider>
              <Outlet />
            </ToastProvider>
          </LocaleProvider>
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  )
}
