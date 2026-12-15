import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { orpc, type Inputs, type Outputs } from '@/lib/orpc'

type Member = Outputs['admin']['staff']['list']['members'][number]
type Shops = Outputs['admin']['tenants']['shops']['list']['items']
type Access = Inputs['admin']['tenants']['members']['add']['access']
type Action = { kind: 'add' } | { kind: 'edit' | 'reset' | 'remove'; member: Member }

const actionText = {
  add: 'Add staff', edit: 'Edit shop access', reset: 'Reset temporary password', remove: 'Remove from tenant',
} as const

const protectedAccount = 'Shared or platform accounts must change their own password or contact a platform administrator'

export function StaffManager({ tenantId, currentUserId }: { tenantId: string; currentUserId: string }) {
  const { t } = useAdminLocale()
  const [action, setAction] = useState<Action>()
  const team = useQuery(orpc.admin.staff.list.queryOptions())
  const shops = useQuery(orpc.admin.tenants.shops.list.queryOptions({ input: { tenantId } }))
  const error = team.error ?? shops.error
  if (error) return <p role="alert" className="text-destructive">{t(error.message)}</p>
  if (!team.data || !shops.data) return <p>{t('Loading')}</p>
  const names = new Map(shops.data.items.map((shop) => [shop.id, shop.name]))

  return <Card>
    <CardHeader>
      <CardTitle>{t('Staff')} · {team.data.members.length}</CardTitle>
      <CardDescription>{t('Administrators manage every shop. Give staff a role in each shop they need.')}</CardDescription>
      <CardAction><Button size="sm" onClick={() => setAction({ kind: 'add' })}><PlusIcon />{t('Add staff')}</Button></CardAction>
    </CardHeader>
    <CardContent>
      <ul className="divide-y">
        {team.data.members.map((member) => {
          const employee = member.role === 'member'
          const role = employee ? 'Shop staff' : member.role === 'owner' ? 'Tenant owner' : 'Tenant administrator'
          return <li key={member.userId} className="grid gap-2 py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="break-all text-sm">{member.name}</strong>
              <span className="break-all text-xs text-muted-foreground">{member.email}</span>
              <Badge variant={employee ? 'outline' : 'secondary'}>{t(role)}</Badge>
            </div>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              {employee ? member.access.length ? member.access.map((grant) =>
                <Badge key={grant.shopId} variant="outline">{names.get(grant.shopId)} · {t(grant.role === 'member' ? 'Staff' : grant.role === 'owner' ? 'Owner' : 'Shop admin')}</Badge>
              ) : t('No access') : t('All shops')}
            </div>
            {employee && member.userId !== currentUserId && <>
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => setAction({ kind: 'edit', member })}>{t(actionText.edit)}</Button>
                <Button variant="ghost" size="sm" disabled={!member.canResetPassword} onClick={() => setAction({ kind: 'reset', member })}>{t(actionText.reset)}</Button>
                <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setAction({ kind: 'remove', member })}>{t(actionText.remove)}</Button>
              </div>
              {!member.canResetPassword && <p className="text-xs text-muted-foreground">{t(protectedAccount)}</p>}
            </>}
          </li>
        })}
      </ul>
      {action && <StaffDialog action={action} tenantId={tenantId} shops={shops.data.items} onClose={() => setAction(undefined)} />}
    </CardContent>
  </Card>
}

function StaffDialog({ action, tenantId, shops, onClose }: {
  action: Action; tenantId: string; shops: Shops; onClose: () => void
}) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const [access, setAccess] = useState<Access>(() => action.kind === 'edit' ? action.member.access.map(({ shopId, role }) =>
    ({ shopId, role: role === 'member' ? 'member' : 'admin' })) : [])
  const [result, setResult] = useState<{ temporaryPassword: string | null }>()
  const [error, setError] = useState('')
  const members = orpc.admin.tenants.members
  const add = useMutation(members.add.mutationOptions({ gcTime: 0 }))
  const edit = useMutation(members.updateAccess.mutationOptions())
  const reset = useMutation(members.resetPassword.mutationOptions({ gcTime: 0 }))
  const remove = useMutation(members.remove.mutationOptions())
  const pending = add.isPending || edit.isPending || reset.isPending || remove.isPending
  const editing = action.kind === 'add' || action.kind === 'edit'

  function assign(shopId: string, role: 'member' | 'admin' | null) {
    setAccess((current) => [
      ...current.filter((grant) => grant.shopId !== shopId),
      ...(role ? [{ shopId, role }] : []),
    ])
  }

  async function submit(form: FormData) {
    if (editing && !access.length) {
      setError(t('Select at least one shop.'))
      return
    }
    setError('')
    try {
      if (action.kind === 'add') {
        const { temporaryPassword } = await add.mutateAsync({ tenantId, access, name: String(form.get('name')).trim(), email: String(form.get('email')).trim() })
        setResult({ temporaryPassword })
      } else {
        const target = { tenantId, userId: action.member.userId }
        if (action.kind === 'reset') setResult(await reset.mutateAsync(target))
        else {
          if (action.kind === 'edit') await edit.mutateAsync({ ...target, access })
          else await remove.mutateAsync(target)
          toast.success(t(action.kind === 'edit' ? 'Staff access updated' : 'Staff member removed'))
          onClose()
        }
      }
      await queryClient.invalidateQueries({ queryKey: orpc.admin.staff.key() })
    } catch (err) {
      setError(t(err instanceof Error ? err.message : 'Unknown error'))
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
    <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t(actionText[action.kind])}</DialogTitle>
        <DialogDescription>
          {result ? t(result.temporaryPassword
            ? 'This password is shown once. Save it now. The user must change it at first sign-in.'
            : 'Existing account linked. The password is unchanged.')
            : action.kind === 'reset' ? t('Reset the password for {name}? This signs them out on all devices.', { name: action.member.name })
            : action.kind === 'remove' ? t('Remove {name} from this tenant? Their other accounts and shops will stay unchanged.', { name: action.member.name })
            : action.kind === 'edit' ? action.member.email : t('Select at least one shop.')}
        </DialogDescription>
      </DialogHeader>
      {result ? <>
        {result.temporaryPassword && <div className="flex items-center gap-2">
          <Input readOnly value={result.temporaryPassword} aria-label={t('Temporary password')} className="font-mono" />
          <Button variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(result.temporaryPassword!); toast.success(t('Copied')) }
            catch { toast.error(t('Copy failed')) }
          }}><CopyIcon />{t('Copy password')}</Button>
        </div>}
        <DialogFooter><Button onClick={onClose}>{t('Done')}</Button></DialogFooter>
      </> : <form onSubmit={(event) => { event.preventDefault(); void submit(new FormData(event.currentTarget)) }}>
        <fieldset className="grid gap-4" disabled={pending}>
          {action.kind === 'add' && <>
            <label className="grid gap-1.5">{t('Full name')}<Input name="name" maxLength={100} required autoFocus /></label>
            <label className="grid gap-1.5">{t('Email')}<Input name="email" type="email" required /></label>
          </>}
          {editing && <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{t('Shop access')}</legend>
            <div className="max-h-64 divide-y overflow-auto rounded-lg border">
              {shops.map((shop) => {
                const grant = access.find((item) => item.shopId === shop.id)
                return <div key={shop.id} className="flex items-center justify-between gap-2 p-3">
                  <label className="flex min-w-0 items-center gap-2">
                    <input type="checkbox" checked={!!grant} onChange={(event) => assign(shop.id, event.target.checked ? 'member' : null)} />
                    <span className="grid truncate"><span className="truncate">{shop.name}</span><small className="text-muted-foreground">{shop.subdomain}</small></span>
                  </label>
                  <select className="h-8 rounded-lg bg-card px-2 shadow-field" aria-label={shop.name + ' ' + t('Role')} value={grant?.role ?? ''}
                    onChange={(event) => assign(shop.id, event.target.value === 'admin' ? 'admin' : event.target.value === 'member' ? 'member' : null)}>
                    <option value="">{t('No access')}</option>
                    <option value="member">{t('Staff')}</option>
                    <option value="admin">{t('Shop admin')}</option>
                  </select>
                </div>
              })}
            </div>
          </fieldset>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" variant={action.kind === 'remove' ? 'destructive' : 'default'}>{t(pending ? 'Loading' : action.kind === 'edit' ? 'Save' : actionText[action.kind])}</Button>
          </DialogFooter>
        </fieldset>
      </form>}
    </DialogContent>
  </Dialog>
}
