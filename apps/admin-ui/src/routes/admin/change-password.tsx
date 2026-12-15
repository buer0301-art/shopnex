import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { MIN_PASSWORD } from '@shopnex/auth/contract'
import { authClient } from '@shopnex/auth/client'
import { ShopnexBrand } from '@/components/admin/shopnex-logo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

export const Route = createFileRoute('/admin/change-password')({
  staticData: { standalone: true },
  component: ChangePassword,
})

function ChangePassword() {
  const { t } = useAdminLocale()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  return <main className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center p-6">
    <ShopnexBrand />
    <Card>
      <CardHeader>
        <CardTitle>{t('Change password')}</CardTitle>
        <CardDescription>{t('Required password change')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" className="space-y-4" onSubmit={async (event) => {
          event.preventDefault()
          if (pending) return
          setError(undefined)
          const form = new FormData(event.currentTarget)
          const currentPassword = String(form.get('currentPassword'))
          const newPassword = String(form.get('newPassword'))
          if (newPassword !== form.get('confirmPassword')) {
            setError(t('Passwords differ'))
            return
          }
          if (currentPassword === newPassword) {
            setError(t('Use a different password'))
            return
          }
          setPending(true)
          try {
            const result = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true })
            if (result.error) {
              setError(result.error.code === 'INVALID_PASSWORD' ? t('Incorrect password') : t('Unknown error'))
              return
            }
            window.location.replace('/admin')
          } catch {
            setError(t('Unknown error'))
          } finally {
            setPending(false)
          }
        }}>
          {([
            ['currentPassword', 'Current password'],
            ['newPassword', 'New password'],
            ['confirmPassword', 'Confirm password'],
          ] as const).map(([name, label]) => <label className="block space-y-2 text-sm font-medium" key={name}>
            <span>{t(label)}</span>
            <Input type="password" name={name} autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'}
              required maxLength={128} minLength={name === 'currentPassword' ? undefined : MIN_PASSWORD} />
          </label>)}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <Button disabled={pending} type="submit">{pending ? t('Loading') : t('Change password')}</Button>
        </form>
      </CardContent>
    </Card>
  </main>
}
