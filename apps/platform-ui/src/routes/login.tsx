import { createFileRoute, redirect } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { authClient } from '@shopnex/auth/client'
import { AlertCircleIcon, LogInIcon } from 'lucide-react'
import { Field } from '@/ui'

export const Route = createFileRoute('/login')({
  beforeLoad: ({ context }) => {
    if (context.platform.status !== 'signed-out') throw redirect({ to: '/' })
  },
  component: Login,
})

function Login() {
  const { t } = useAdminLocale()
  const signIn = useMutation({
    mutationFn: async (form: FormData) => {
      const { error } = await authClient.signIn.email({
        email: String(form.get('email')).trim(),
        password: String(form.get('password')),
      })
      if (error) throw new Error(t('Sign-in failed'))
      window.location.replace('/')
    },
  })

  return (
    <main className="auth-page">
      <form
        method="post"
        className="auth-card"
        onSubmit={(event) => {
          event.preventDefault()
          signIn.mutate(new FormData(event.currentTarget))
        }}
      >
        <div className="brand-link">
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
        </div>

        <div className="stack-sm">
          <h1>{t('Platform login')}</h1>
          <p className="page-subtitle">
            {t('Sign in with your super administrator account to manage tenants and platform infrastructure.')}
          </p>
        </div>

        <div className="stack">
          <Field label={t('Email')} name="email" type="email" autoComplete="username" placeholder="admin@example.com" required />
          <Field label={t('Password')} name="password" type="password" autoComplete="current-password" required />
        </div>

        {signIn.isError && (
          <div role="alert" className="alert" data-tone="error">
            <AlertCircleIcon size={15} />
            <span>{t('Sign-in failed')}</span>
          </div>
        )}

        <button className="primary" style={{ width: '100%' }} disabled={signIn.isPending}>
          <LogInIcon size={15} />
          <span>{signIn.isPending ? t('Loading') : t('Log in')}</span>
        </button>
      </form>
    </main>
  )
}
