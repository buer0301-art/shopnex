import { createFileRoute, Outlet, redirect, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { AlertTriangleIcon, ExternalLinkIcon, StoreIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/admin/app-sidebar'
import { ACTIONS_SLOT, SAVE_BAR_SLOT, TITLE_SLOT, TopBarContext } from '@/components/admin/page-header'
import { SignOutButton } from '@/components/auth/sign-out-button'
import { NavigationProgress } from '@/components/admin/navigation-progress'
import { ShopnexBrand } from '@/components/admin/shopnex-logo'
import { isShopManager } from '@/lib/admin-access'
import { adminContextQuery, installedAppsQuery } from '@/lib/admin-context'
import {
  getListCounts,
  listCountsQuery,
  listKeyForPath,
  useLoadOtherListCounts,
  type ListCounts,
} from '@/lib/list-counts'
import { analyticsScript } from '@/lib/analytics'
import { getAnalyticsConfig, getSwitchableShops, switchShop } from '@/lib/session.functions'
import { CreateShopForm } from '@/screens/signup/create-shop-form'
import { LocaleProvider, useAdminLocale } from '@shopnex/admin-i18n/react'
import { AdminLanguageSelect, ImpersonationBanner } from '@/components/admin/platform-session'

export const Route = createFileRoute('/admin')({
  beforeLoad: async ({ location, context }) => {
    const access = await context.queryClient.ensureQueryData(adminContextQuery)
    if (access.invalidImpersonation) {
      if (location.pathname !== '/admin/platform-session') throw redirect({ to: '/admin/platform-session' })
      return { access }
    }
    if (access.session?.user.mustChangePassword) {
      if (location.pathname !== '/admin/change-password') throw redirect({ to: '/admin/change-password' })
      return { access }
    }
    if (location.pathname === '/admin/change-password') throw redirect({ to: access.session ? '/admin' : '/admin/login' })
    if (location.pathname === '/admin/platform-session' || location.pathname === '/admin/platform') return { access }
    if (location.pathname === '/admin/setup') {
      if (access.setupComplete) throw redirect({ to: '/admin/login' })
      return { access }
    }
    if (location.pathname === '/admin/login') {
      if (!access.setupComplete) throw redirect({ to: '/admin/setup' })
      if (access.session) throw redirect({ to: '/admin' })
      return { access }
    }
    if (location.pathname === '/admin/signup') {
      const importUrl = new URLSearchParams(location.searchStr).get('import')
      if (!access.setupComplete) throw redirect({ to: '/admin/setup', search: { import: importUrl?.slice(0, 300) } })
      // Already signed in with a store address in the link: import it into their shop instead of dropping it
      if (access.session && importUrl) {
        throw redirect({ to: '/admin/settings/import', search: { url: importUrl.slice(0, 300) } })
      }
      if (!access.openSignup || access.session) throw redirect({ to: access.session ? '/admin' : '/admin/login' })
      return { access }
    }
    if (!access.setupComplete) throw redirect({ to: '/admin/setup' })
    if (!access.session) {
      const next = `${location.pathname}${location.searchStr}`
      throw redirect({ to: '/admin/login', search: { next } })
    }
    // Only owners and admins see installed apps in the sidebar
    const canManageApps = isShopManager(access.tenant)
    // 'static': use what is cached (the sidebar and invalidations keep it fresh), like ensureQueryData did
    const installedApps = canManageApps
      ? await context.queryClient.query({ ...installedAppsQuery, staleTime: 'static' })
      : []
    // The row count of the list this page shows, so it can draw the right thing before its own request is back. Only
    // while the server renders the page: a navigation inside the admin must not wait for it.
    let listCounts = context.queryClient.getQueryData<ListCounts>(listCountsQuery.queryKey)
    const listKey = listKeyForPath(location.pathname)
    if (canManageApps && listKey && listCounts?.[listKey] === undefined && typeof window === 'undefined') {
      const fresh = await getListCounts({ data: { keys: [listKey] } })
      listCounts = context.queryClient.setQueryData<ListCounts>(listCountsQuery.queryKey, (old) => ({
        ...old,
        ...fresh,
      }))
    }
    return { access, installedApps, listCounts }
  },
  // Admin pages only. The root route also serves the hosted checkout, which is the merchant's shoppers: never tracked.
  loader: () => getAnalyticsConfig(),
  // Login, signup, setup and the whole admin stay out of search results. noindex (not a robots.txt block) so crawlers can still read it.
  head: ({ loaderData }) => ({
    meta: [{ name: 'robots', content: 'noindex, nofollow' }],
    scripts: loaderData ? [{ children: analyticsScript(loaderData) }] : [],
  }),
  component: AdminLayout,
})

function AdminLayout() {
  const { access } = Route.useRouteContext()
  useEffect(() => {
    document.documentElement.lang = access.locale
    return () => { document.documentElement.lang = 'en' }
  }, [access.locale])
  return <LocaleProvider locale={access.locale}><AdminContent /></LocaleProvider>
}

function AdminContent() {
  const { access } = Route.useRouteContext()
  const { t } = useAdminLocale()
  useLoadOtherListCounts(isShopManager(access.tenant))
  // Decide from the page that is actually rendered (the router's matches, which is what <Outlet /> shows), never from
  // a location: `location` changes the moment a navigation starts and `resolvedLocation` is updated separately from the
  // matches, so either can disagree with the page on screen and wrap it in the wrong chrome (the welcome step inside
  // the sidebar). Routes opt out of the chrome with `staticData: { standalone: true }`.
  const standalone = useRouterState({ select: (state) => state.matches.some((match) => match.staticData?.standalone) })
  if (standalone) return <Outlet />
  const { session, tenant } = access
  // No session: beforeLoad is redirecting. The context is stale for a moment while navigating
  // from /admin/login, so render nothing instead of flashing a message.
  if (!session) return null
  if (!tenant) {
    return (
      <InactiveShopRecovery
        openSignup={access.openSignup}
        multiTenant={access.multiTenant}
        expiredTenants={access.expiredTenants}
      />
    )
  }
  return (
    <TopBarContext.Provider value>
      <SidebarProvider defaultOpen>
        <NavigationProgress />
        <CollapseSidebarForEditors />
        <AppSidebar
          shop={{
            id: tenant.shop.id,
            name: tenant.shop.name,
            superAdmin: tenant.superAdmin,
            canManageApps: isShopManager(tenant),
          }}
          user={{ name: session.user.name, email: session.user.email, image: session.user.image }}
        />
        <SidebarInset>
          {session.session.platformImpersonation && (
            <ImpersonationBanner shop={tenant.shop.name} expiresAt={session.session.platformImpersonation.expiresAt}
              platformUrl={access.platformUrl} />
          )}
          {tenant.tenantExpiresAt && <TenantExpiryBanner expiresAt={tenant.tenantExpiresAt} />}
          <header className="relative flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-3 py-1.5 md:h-12 md:flex-nowrap md:px-4 md:py-0">
            <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
            <div id={TITLE_SLOT} className="flex min-w-24 flex-1 items-center gap-2" />
            <div id={ACTIONS_SLOT} className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5 md:gap-2" />
            <div
              id={SAVE_BAR_SLOT}
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center empty:hidden"
            />
            {tenant.shop.storefrontUrl && (
              <Button
                variant="ghost"
                size="sm"
                className="max-md:hidden"
                nativeButton={false}
                render={<a href={tenant.shop.storefrontUrl} target="_blank" rel="noopener" />}
              >
                {t('View store')}
                <ExternalLinkIcon />
              </Button>
            )}
            {!session.session.platformImpersonation && <AdminLanguageSelect />}
          </header>
          <div className="flex-1 p-4 md:p-6">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TopBarContext.Provider>
  )
}

// Routes with `staticData: { collapseSidebar: true }` get the room: the sidebar collapses while one is open (moving between
// them keeps it collapsed) and opens again after. A sidebar the user had closed is left alone.
function CollapseSidebarForEditors() {
  const { open, setOpen } = useSidebar()
  const openRef = useRef(open)
  openRef.current = open
  const collapse = useRouterState({
    select: (state) => state.matches.some((match) => match.staticData?.collapseSidebar),
  })
  useEffect(() => {
    if (!collapse || !openRef.current) return
    setOpen(false)
    return () => setOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setOpen changes with `open`; this runs when entering or leaving the editors
  }, [collapse])
  return null
}

const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

function TenantExpiryBanner({ expiresAt }: { expiresAt: Date | string }) {
  const { t, date } = useAdminLocale()
  const target = new Date(expiresAt)
  const remaining = target.getTime() - Date.now()
  if (remaining <= 0 || remaining > EXPIRING_SOON_MS) return null
  const days = Math.max(1, Math.ceil(remaining / DAY_MS))
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-950 dark:text-amber-200"
    >
      <AlertTriangleIcon className="size-3.5 shrink-0" />
      <span>{t('Tenant validity expiring soon', { days, date: date(target) })}</span>
    </div>
  )
}

// When a session's last active shop was revoked or its tenant suspended, resolveAdminShop stays fail-closed
// so in-flight API calls never silently hit another shop. Offer remaining accessible shops here instead of locking the user out.
function InactiveShopRecovery({
  openSignup,
  multiTenant,
  expiredTenants = [],
}: {
  openSignup: boolean
  multiTenant: boolean
  expiredTenants?: Array<{ tenantId: string; tenantName: string; expiresAt: Date | string }>
}) {
  const { t, date } = useAdminLocale()
  const [switching, setSwitching] = useState<string | null>(null)
  const { data: shops = [], isPending } = useQuery({
    queryKey: ['switchable-shops'],
    queryFn: () => getSwitchableShops({ data: undefined }),
    enabled: multiTenant,
  })

  async function onPick(shopId: string) {
    setSwitching(shopId)
    const { ok } = await switchShop({ data: shopId })
    if (ok) window.location.assign('/admin')
    else {
      setSwitching(null)
      toast.error(t('Could not switch shops'))
    }
  }

  if (multiTenant && isPending) {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center p-6 text-center">
        <p className="text-muted-foreground">{t('Loading')}</p>
      </main>
    )
  }

  const firstExpired = expiredTenants[0]

  if (shops.length > 0) {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6">
        <ShopnexBrand />
        {firstExpired && (
          <div className="w-full max-w-sm rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-200">
            <p className="font-medium">{t('Tenant validity expired')}</p>
            <p className="mt-1">
              {t('Tenant expired notice', {
                name: firstExpired.tenantName,
                date: date(new Date(firstExpired.expiresAt)),
              })}
            </p>
          </div>
        )}
        <div className="w-full max-w-sm space-y-2 rounded-lg border bg-card p-4">
          <p className="text-sm font-medium">{t('Switch to shop')}</p>
          <ul className="divide-y">
            {shops.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-1 last:pb-0">
                <div className="flex min-w-0 items-center gap-2">
                  <StoreIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 leading-tight">
                    <span className="truncate text-sm font-medium">{s.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{s.tenantName} · {s.subdomain}</span>
                  </div>
                </div>
                <Button size="sm" variant="outline" disabled={switching !== null} onClick={() => void onPick(s.id)}>
                  {t(switching === s.id ? 'Loading' : 'Enter shop')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex items-center gap-2">
          <AdminLanguageSelect />
          <SignOutButton />
        </div>
      </main>
    )
  }

  if (openSignup) {
    return (
      <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
        <div className="w-full max-w-md space-y-4">
          <ShopnexBrand />
          <CreateShopForm />
          <div className="flex items-center justify-center gap-2">
            <AdminLanguageSelect />
            <SignOutButton />
          </div>
        </div>
      </div>
    )
  }

  if (firstExpired) {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
        <ShopnexBrand />
        <div className="w-full max-w-md space-y-2 rounded-lg border bg-card p-5 text-left">
          <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <AlertTriangleIcon className="size-4 shrink-0" />
            <span>{t('Tenant validity expired')}</span>
          </div>
          <p className="text-sm text-muted-foreground">
            {t('Tenant expired notice', {
              name: firstExpired.tenantName,
              date: date(new Date(firstExpired.expiresAt)),
            })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <AdminLanguageSelect />
          <SignOutButton />
        </div>
      </main>
    )
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-muted-foreground">{t('No shop access')}</p>
      <AdminLanguageSelect />
      <SignOutButton />
    </main>
  )
}
