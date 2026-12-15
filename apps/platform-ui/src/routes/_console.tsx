import { createFileRoute, Link, Outlet, redirect, useLocation } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { LanguageSelect, useAdminLocale } from '@shopnex/admin-i18n/react'
import type { Locale } from '@shopnex/admin-i18n'
import { authClient } from '@shopnex/auth/client'
import {
  Building2Icon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MenuIcon,
  SettingsIcon,
  ShieldAlertIcon,
  StoreIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react'
import { client, errorMessage } from '@/rpc-client'
import { useToast } from '@/toast'

export const Route = createFileRoute('/_console')({
  beforeLoad: ({ context }) => {
    if (context.platform.status === 'signed-out') throw redirect({ to: '/login' })
  },
  component: Console,
})

const navGroups = [
  {
    label: 'Operations',
    items: [
      { to: '/' as const, label: 'Overview', icon: LayoutDashboardIcon, exact: true },
      { to: '/tenants' as const, label: 'Tenants', icon: Building2Icon, exact: false },
      { to: '/shops' as const, label: 'Shops', icon: StoreIcon, exact: false },
      { to: '/users' as const, label: 'Users', icon: UsersIcon, exact: false },
    ],
  },
  {
    label: 'Infrastructure',
    items: [
      { to: '/domains' as const, label: 'Domains', icon: GlobeIcon, exact: false },
      { to: '/settings' as const, label: 'Settings', icon: SettingsIcon, exact: false },
    ],
  },
] as const

function initials(name: string, email: string) {
  const source = name.trim() || email.trim()
  return source.slice(0, 2).toUpperCase()
}

function Breadcrumbs({ pathname }: { pathname: string }) {
  const { t } = useAdminLocale()

  if (pathname === '/') {
    return (
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <span className="crumb-current">{t('Overview')}</span>
      </nav>
    )
  }

  const segments = pathname.split('/').filter(Boolean)
  const first = segments[0]

  const map: Record<string, { label: string; to: '/tenants' | '/shops' | '/users' | '/domains' | '/settings' }> = {
    tenants: { label: 'Tenants', to: '/tenants' },
    shops: { label: 'Shops', to: '/shops' },
    users: { label: 'Users', to: '/users' },
    domains: { label: 'Domains', to: '/domains' },
    settings: { label: 'Settings', to: '/settings' },
  }

  const root = first ? map[first] : undefined
  const detailId = segments[1]

  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <Link to="/">{t('Platform')}</Link>
      {root && (
        <>
          <ChevronRightIcon size={14} className="crumb-sep" />
          {detailId ? (
            <>
              <Link to={root.to}>{t(root.label)}</Link>
              <ChevronRightIcon size={14} className="crumb-sep" />
              <span className="crumb-current">{detailId === 'default' ? 'Default tenant' : detailId}</span>
            </>
          ) : (
            <span className="crumb-current">{t(root.label)}</span>
          )}
        </>
      )}
    </nav>
  )
}

function Console() {
  const { platform } = Route.useRouteContext()
  const { t } = useAdminLocale()
  const toast = useToast()
  const pathname = useLocation({ select: (loc) => loc.pathname })
  const [mobileOpen, setMobileOpen] = useState(false)

  const saveLanguage = useMutation({
    mutationFn: (input: { locale: Locale }) => client.admin.me.preferences.update(input),
    onSuccess: () => window.location.reload(),
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const logout = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.signOut()
      if (error) throw new Error()
      window.location.replace('/login')
    },
    onError: () => toast.error(t('Unknown error')),
  })

  if (platform.status !== 'allowed') {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="row">
            <span className="kpi-icon" data-tone="warning">
              <ShieldAlertIcon size={18} />
            </span>
            <h2>{t('Access restricted')}</h2>
          </div>
          <p className="muted">{t('You do not have permission to access Platform.')}</p>
          <div className="actions">
            <button type="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
              <LogOutIcon size={15} />
              {logout.isPending ? t('Loading') : t('Log out')}
            </button>
          </div>
        </section>
      </main>
    )
  }

  const merchantAdminUrl = platform.adminUrl ? new URL('/admin', platform.adminUrl).href : null

  return (
    <div className="console-shell">
      <div className="sidebar-backdrop" data-open={mobileOpen} onClick={() => setMobileOpen(false)} />

      <aside className="sidebar" data-open={mobileOpen}>
        <div className="sidebar-header">
          <Link to="/" className="brand-link" onClick={() => setMobileOpen(false)}>
            <span className="brand-mark">S</span>
            <span className="brand-text">
              <span className="brand-title">ShopNex</span>
              <span className="brand-sub">{t('Platform Console')}</span>
            </span>
          </Link>
          <button
            type="button"
            className="btn-ghost btn-icon mobile-menu-btn"
            aria-label={t('Close')}
            onClick={() => setMobileOpen(false)}
          >
            <XIcon size={16} />
          </button>
        </div>

        <div className="sidebar-scroll">
          {navGroups.map((group) => (
            <div key={group.label}>
              <div className="nav-section-label">{t(group.label)}</div>
              <nav aria-label={t(group.label)} className="side-nav">
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      activeOptions={{ exact: item.exact }}
                      onClick={() => setMobileOpen(false)}
                    >
                      <Icon size={16} />
                      <span>{t(item.label)}</span>
                    </Link>
                  )
                })}
              </nav>
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-account">
            <span className="avatar" aria-hidden="true">
              {initials(platform.account.name, platform.account.email)}
            </span>
            <div className="account-meta">
              <span className="account-name">{platform.account.name || t('Platform administrator')}</span>
              <span className="account-email">{platform.account.email}</span>
            </div>
          </div>

          <div className="sidebar-footer-actions">
            <LanguageSelect
              disabled={saveLanguage.isPending}
              onChange={(locale) => saveLanguage.mutate({ locale })}
            />
            <button
              type="button"
              className="btn-ghost btn-icon"
              title={t('Log out')}
              aria-label={t('Log out')}
              disabled={logout.isPending}
              onClick={() => logout.mutate()}
            >
              <LogOutIcon size={15} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn-ghost btn-icon mobile-menu-btn"
              aria-label="Menu"
              onClick={() => setMobileOpen(true)}
            >
              <MenuIcon size={18} />
            </button>
            <Breadcrumbs pathname={pathname} />
          </div>
          <div className="topbar-right">
            {merchantAdminUrl && (
              <a href={merchantAdminUrl} target="_blank" rel="noreferrer" className="btn btn-sm">
                <span>{t('Open merchant admin')}</span>
                <ExternalLinkIcon size={13} />
              </a>
            )}
          </div>
        </header>

        <main className="content-area">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
