import { createFileRoute, Link, Outlet, redirect, useLocation } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { LanguageSelect, useAdminLocale } from '@shopnex/admin-i18n/react'
import type { Locale } from '@shopnex/admin-i18n'
import { MIN_PASSWORD } from '@shopnex/auth/contract'
import { authClient } from '@shopnex/auth/client'
import {
  Building2Icon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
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
      { to: '/templates' as const, label: 'Shop templates', icon: LayoutTemplateIcon, exact: false },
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

  const map: Record<
    string,
    { label: string; to: '/tenants' | '/shops' | '/templates' | '/users' | '/domains' | '/settings' }
  > = {
    tenants: { label: 'Tenants', to: '/tenants' },
    shops: { label: 'Shops', to: '/shops' },
    templates: { label: 'Shop templates', to: '/templates' },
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

  const [pwPending, setPwPending] = useState(false)
  const [pwError, setPwError] = useState<string>()

  if (platform.status === 'password-change-required') {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <h2>{t('Change password')}</h2>
          <p className="muted">{t('Required password change')}</p>
          <form
            method="post"
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault()
              if (pwPending) return
              setPwError(undefined)
              const form = new FormData(event.currentTarget)
              const currentPassword = String(form.get('currentPassword'))
              const newPassword = String(form.get('newPassword'))
              if (newPassword !== form.get('confirmPassword')) {
                setPwError(t('Passwords differ'))
                return
              }
              if (currentPassword === newPassword) {
                setPwError(t('Use a different password'))
                return
              }
              setPwPending(true)
              try {
                const result = await authClient.changePassword({
                  currentPassword,
                  newPassword,
                  revokeOtherSessions: true,
                })
                if (result.error) {
                  setPwError(result.error.code === 'INVALID_PASSWORD' ? t('Incorrect password') : t('Unknown error'))
                  return
                }
                window.location.replace('/')
              } catch {
                setPwError(t('Unknown error'))
              } finally {
                setPwPending(false)
              }
            }}
          >
            {(
              [
                ['currentPassword', 'Current password'],
                ['newPassword', 'New password'],
                ['confirmPassword', 'Confirm password'],
              ] as const
            ).map(([name, label]) => (
              <label className="field" key={name}>
                <span>{t(label)}</span>
                <input
                  type="password"
                  name={name}
                  autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'}
                  required
                  maxLength={128}
                  minLength={name === 'currentPassword' ? undefined : MIN_PASSWORD}
                />
              </label>
            ))}
            {pwError && (
              <p role="alert" className="danger-text">
                {pwError}
              </p>
            )}
            <div className="actions">
              <button type="submit" className="primary" disabled={pwPending}>
                {pwPending ? t('Loading') : t('Change password')}
              </button>
              <button type="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
                <LogOutIcon size={15} />
                {t('Log out')}
              </button>
            </div>
          </form>
        </section>
      </main>
    )
  }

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
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 120 120" width="22" height="22" fill="none">
                <g strokeWidth="12" strokeLinecap="butt" strokeLinejoin="round">
                  <path d="M 102 39 V 34 A 20 20 0 0 0 82 14 H 38 A 20 20 0 0 0 18 34 V 36 A 18 18 0 0 0 36 54 H 44" stroke="#FAFAFA" />
                  <path d="M 18 81 V 86 A 20 20 0 0 0 38 106 H 82 A 20 20 0 0 0 102 86 V 84 A 18 18 0 0 0 84 66 H 76" stroke="#FAFAFA" />
                  <rect x="44" y="36" width="32" height="48" rx="10" stroke="#F97316" />
                  <line x1="46" y1="74" x2="74" y2="46" stroke="#F97316" strokeWidth="11" />
                </g>
              </svg>
            </span>
            <span className="brand-text">
              <span className="brand-title">ShopZero</span>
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
