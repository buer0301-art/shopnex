import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { PlusIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { clearAdminContext } from '@/lib/admin-context'
import { currencyOptionsIn } from '@/lib/currency'
import { orpc, type Outputs } from '@/lib/orpc'
import { switchShop } from '@/lib/session.functions'

type Inventory = Outputs['admin']['tenants']['shops']['list']
type Shop = Inventory['items'][number]

function useRefreshShops() {
  const queryClient = useQueryClient()
  const router = useRouter()
  return async () => {
    clearAdminContext(router)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.admin.tenants.shops.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.shop.key() }),
      queryClient.invalidateQueries({ queryKey: ['switchable-shops'] }),
      router.invalidate(),
    ])
  }
}

export function ManagedShops({ tenantId, currentId }: { tenantId: string; currentId: string }) {
  const { t } = useAdminLocale()
  const [creating, setCreating] = useState(false)
  const { data, error } = useQuery(orpc.admin.tenants.shops.list.queryOptions({ input: { tenantId } }))
  const refresh = useRefreshShops()
  const status = useMutation(orpc.admin.tenants.shops.status.mutationOptions({
    onSuccess: async (shop) => {
      toast.success(t(shop.status === 'paused' ? 'Shop paused' : 'Shop reopened'))
      await refresh()
    },
    onError: (err) => toast.error(t(err.message)),
  }))

  function toggle(shop: Shop) {
    const paused = shop.status === 'paused'
    if (!paused && !window.confirm(t('Pause {name}? Customers will no longer be able to browse or check out.', { name: shop.name }))) return
    status.mutate({ tenantId, shopId: shop.id, status: paused ? 'active' : 'paused' })
  }

  async function changeShop(shopId: string) {
    if ((await switchShop({ data: shopId })).ok) window.location.assign('/admin')
    else toast.error(t('Could not switch shops'))
  }

  if (error) return <p role="alert" className="text-destructive">{t(error.message)}</p>
  if (!data) return <p>{t('Loading')}</p>
  const full = data.items.length >= data.maxShops
  return <Card>
    <CardHeader>
      <CardTitle>{t('{used} of {max} shops created', { used: data.items.length, max: data.maxShops })}</CardTitle>
      <CardDescription>{t('Paused shops still count toward your limit. Staff can continue to manage them.')}</CardDescription>
      <CardAction>
        <Button size="sm" disabled={full} onClick={() => setCreating(true)}>
          <PlusIcon />{t(full ? 'Shop limit reached' : 'Create shop')}
        </Button>
      </CardAction>
    </CardHeader>
    <CardContent>
      <ul className="divide-y">
        {data.items.map((shop) => <li key={shop.id} className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
          <div className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="break-all text-sm">{shop.name}</strong>
              <Badge variant={shop.status === 'paused' ? 'outline' : 'secondary'}>{t(shop.status === 'paused' ? 'Paused' : 'Open for business')}</Badge>
              {shop.id === currentId && <span className="text-xs text-muted-foreground">{t('Current shop')}</span>}
            </div>
            <div className="break-all text-xs text-muted-foreground">{shop.currency} · {shop.storefrontUrl ?? shop.subdomain}</div>
          </div>
          <div className="flex gap-2">
            {shop.id !== currentId && <Button size="sm" variant="ghost" onClick={() => void changeShop(shop.id)}>{t('Switch to shop')}</Button>}
            <Button size="sm" variant="outline" disabled={status.isPending} onClick={() => toggle(shop)}>{t(shop.status === 'paused' ? 'Reopen shop' : 'Pause shop')}</Button>
          </div>
        </li>)}
      </ul>
      {creating && <CreateShopDialog tenantId={tenantId} inventory={data} currentId={currentId} onClose={() => setCreating(false)} />}
    </CardContent>
  </Card>
}

export function CreateShopDialog({ tenantId, inventory, currentId, onClose }: {
  tenantId: string; inventory: Inventory; currentId: string; onClose: () => void
}) {
  const { locale, t } = useAdminLocale()
  const [initMode, setInitMode] = useState<'template' | 'clone' | 'empty'>('template')
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('__default__')
  const [source, setSource] = useState('')
  const [validation, setValidation] = useState('')
  const requestId = useRef<string | null>(null)
  const refresh = useRefreshShops()
  const templatesQuery = useQuery(orpc.admin.tenants.templates.queryOptions())
  const defaultTemplate = templatesQuery.data?.find((item) => item.isDefault) ?? templatesQuery.data?.[0]
  const create = useMutation(orpc.admin.tenants.shops.create.mutationOptions({
    onSuccess: async () => {
      toast.success(t('Shop created'))
      onClose()
      await refresh()
    },
  }))
  const select = 'h-8 w-full rounded-lg bg-card px-2 shadow-field'
  const current = inventory.items.find((shop) => shop.id === currentId)
  return <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose() }}>
    <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t('Create shop')}</DialogTitle>
        <DialogDescription>{t('{remaining} of {max} available', { remaining: Math.max(0, inventory.maxShops - inventory.items.length), max: inventory.maxShops })}</DialogDescription>
      </DialogHeader>
      <form onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        if (initMode === 'clone' && !source) {
          setValidation(t('Choose a shop in this tenant'))
          return
        }
        const clone = initMode === 'clone' && source
          ? { sourceShopId: source, themes: form.has('themes'), fields: form.has('fields'), catalog: form.has('catalog') }
          : undefined
        if (clone && !clone.themes && !clone.fields && !clone.catalog) {
          setValidation(t('Select at least one item to copy'))
          return
        }
        const templateId =
          initMode === 'empty'
            ? null
            : initMode === 'template'
              ? (selectedTemplateId === '__default__' ? undefined : selectedTemplateId)
              : undefined
        setValidation('')
        requestId.current ??= crypto.randomUUID()
        create.mutate({
          requestId: requestId.current,
          tenantId,
          name: String(form.get('name')).trim(),
          currency: String(form.get('currency')),
          subdomain: String(form.get('subdomain')).trim().toLowerCase() || undefined,
          clone,
          templateId,
        })
      }}>
        <fieldset className="grid gap-4" disabled={create.isPending}>
          <label className="grid gap-1.5">{t('Shop name')}<Input name="name" maxLength={100} required autoFocus /></label>
          <label className="grid gap-1.5">{t('Optional subdomain')}<Input name="subdomain" maxLength={63} placeholder="my-shop" autoComplete="off" /></label>
          <label className="grid gap-1.5">{t('Currency')}
            <select className={select} name="currency" defaultValue={current?.currency ?? 'USD'}>
              {currencyOptionsIn(locale).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1.5">{t('Initialization mode')}
            <select
              className={select}
              value={initMode}
              onChange={(event) => {
                setValidation('')
                setInitMode(event.target.value as 'template' | 'clone' | 'empty')
              }}
            >
              <option value="template">{t('Use platform shop template')}</option>
              <option value="clone">{t('Copy from another shop')}</option>
              <option value="empty">{t('Start with an empty shop')}</option>
            </select>
          </label>
          {initMode === 'template' && (
            <label className="grid gap-1.5">
              {t('Shop template')}
              <select
                className={select}
                value={selectedTemplateId}
                onChange={(event) => setSelectedTemplateId(event.target.value)}
              >
                <option value="__default__">
                  {defaultTemplate
                    ? t('Platform default ({name})', { name: defaultTemplate.name })
                    : t('Default template')}
                </option>
                {(templatesQuery.data ?? [])
                  .filter((tpl) => !tpl.isDefault)
                  .map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} · {t(`Category: ${tpl.category}`)}
                      {tpl.stats.productsCount > 0 ? ` (${t('{count} products', { count: tpl.stats.productsCount })})` : ''}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {initMode === 'clone' && (
            <>
              <label className="grid gap-1.5">{t('Copy from another shop')}
                <select className={select} value={source} onChange={(event) => setSource(event.target.value)}>
                  <option value="">{t('Choose a reference shop…')}</option>
                  {inventory.items.map((shop) => <option key={shop.id} value={shop.id}>{shop.name} · {shop.subdomain}</option>)}
                </select>
              </label>
              {source && <div className="grid gap-2 rounded-lg border p-3">
                {([['themes', 'Theme settings and files'], ['fields', 'Custom field definitions'], ['catalog', 'Products and collections']] as const).map(([key, label]) =>
                  <label key={key} className="flex items-center gap-2"><input type="checkbox" name={key} defaultChecked />{t(label)}</label>)}
                <p className="text-xs text-muted-foreground">{t('Products start as drafts. Review prices and stock before publishing.')}</p>
              </div>}
            </>
          )}
          {(validation || create.error) && <p role="alert" className="text-destructive">{validation || t(create.error!.message)}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit">{t(create.isPending ? 'Loading' : 'Create shop')}</Button>
          </DialogFooter>
        </fieldset>
      </form>
    </DialogContent>
  </Dialog>
}
