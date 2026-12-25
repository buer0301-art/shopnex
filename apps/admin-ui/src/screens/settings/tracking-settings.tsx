import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { ga4Id, metaId, tiktokId } from '@shopnex/storefront-sdk/analytics'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ExternalLinkIcon, Trash2Icon } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Settings = Outputs['admin']['tracking']['settings']
const pixels = [
  { key: 'ga4MeasurementId', label: 'GA4 Measurement ID', example: 'G-ABC1234567', schema: ga4Id },
  { key: 'metaPixelId', label: 'Meta Pixel ID', example: '123456789012345', schema: metaId },
  { key: 'tiktokPixelId', label: 'TikTok Pixel ID', example: 'ABC123DEF456GHI789', schema: tiktokId },
] as const
const retention = [90, 180, 365] as const
const toText = (config: Settings) => ({
  ga4MeasurementId: config.ga4MeasurementId ?? '',
  metaPixelId: config.metaPixelId ?? '',
  tiktokPixelId: config.tiktokPixelId ?? '',
})

function optoutUrl(storefrontUrl: string | null, value: '0' | '1') {
  if (!storefrontUrl) return null
  try {
    const url = new URL(storefrontUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.searchParams.delete('shopnex_preview')
    url.searchParams.set('_sn_optout', value)
    return url.href
  } catch {
    return null
  }
}

export function TrackingSettings({ storefrontUrl, canManage }: { storefrontUrl: string | null; canManage: boolean }) {
  const { t } = useAdminLocale()
  const settings = useQuery(orpc.admin.tracking.settings.queryOptions())
  const exclude = optoutUrl(storefrontUrl, '1')
  const restore = optoutUrl(storefrontUrl, '0')
  return (
    <div className="space-y-5">
      <PageHeader title="Tracking and pixels" />
      {settings.data ? (
        <TrackingForm initial={settings.data} canManage={canManage} />
      ) : settings.isError ? (
        <Card>
          <CardContent className="flex items-center justify-between gap-3">
            <p role="alert" className="text-destructive">
              {t('Could not load tracking settings.')}
            </p>
            <Button size="sm" variant="outline" onClick={() => void settings.refetch()}>
              {t('Try again')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t('Exclude your own visits')}</CardTitle>
          <CardDescription>
            {t('Open the shop to apply the choice to this browser on the shop’s domain.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {exclude && restore ? (
            <>
              <Button
                variant="outline"
                nativeButton={false}
                render={<a href={exclude} target="_blank" rel="noopener" />}
              >
                {t('Open shop and exclude this browser')} <ExternalLinkIcon />
              </Button>
              <Button variant="ghost" nativeButton={false} render={<a href={restore} target="_blank" rel="noopener" />}>
                {t('Resume tracking this browser')} <ExternalLinkIcon />
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">{t('Set a storefront address to manage this browser’s exclusion.')}</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function TrackingForm({ initial, canManage }: { initial: Settings; canManage: boolean }) {
  const { t, number } = useAdminLocale()
  const queryClient = useQueryClient()
  const [saved, setSaved] = useState(initial)
  const [enabled, setEnabled] = useState(initial.firstPartyEnabled)
  const [days, setDays] = useState(initial.retentionDays)
  const [ids, setIds] = useState(toText(initial))
  const [confirm, setConfirm] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const update = useMutation(orpc.admin.tracking.update.mutationOptions())
  const purge = useMutation(orpc.admin.analytics.purge.mutationOptions())
  const values = {
    firstPartyEnabled: enabled,
    retentionDays: days,
    ga4MeasurementId: ids.ga4MeasurementId.trim() || null,
    metaPixelId: ids.metaPixelId.trim() || null,
    tiktokPixelId: ids.tiktokPixelId.trim() || null,
  }
  const invalid = pixels.some(({ key, schema }) => values[key] !== null && !schema.safeParse(values[key]).success)
  const changed =
    enabled !== saved.firstPartyEnabled ||
    days !== saved.retentionDays ||
    pixels.some(({ key }) => values[key] !== saved[key])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canManage || invalid || !changed || update.isPending) return
    setSaveFailed(false)
    try {
      const config = await update.mutateAsync(values)
      setSaved(config)
      setIds(toText(config))
      queryClient.setQueryData(orpc.admin.tracking.settings.queryKey(), config)
      toast.success(t('Tracking settings saved'))
    } catch {
      setSaveFailed(true)
    }
  }

  async function deleteExpired() {
    if (!canManage || purge.isPending) return
    try {
      const result = await purge.mutateAsync(undefined)
      setConfirm(false)
      toast.success(t('Removed {count} expired events.', { count: number(result.deleted) }))
      await queryClient.invalidateQueries({ queryKey: orpc.admin.analytics.key() })
    } catch {
      toast.error(t('Could not clear expired events.'))
    }
  }

  return (
    <form onSubmit={save} noValidate className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>{t('First-party analytics')}</CardTitle>
          <CardDescription>{t('Collect storefront activity for the Analytics page.')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex w-fit items-center gap-2 font-medium">
            <input
              type="checkbox"
              role="switch"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              disabled={!canManage || update.isPending}
            />
            {t('Enable first-party analytics')}
          </label>
          <label className="flex w-fit flex-col gap-1.5 font-medium">
            {t('Event retention')}
            <select
              className="min-w-40 rounded-md border bg-background px-2.5 py-1.5"
              value={days}
              disabled={!canManage || update.isPending}
              onChange={(event) => setDays(retention.find((option) => option === Number(event.target.value)) ?? 180)}
            >
              {retention.map((option) => (
                <option value={option} key={option}>
                  {t('{days} days', { days: option })}
                </option>
              ))}
            </select>
          </label>
          {canManage && (
            <div className="flex flex-wrap items-center gap-3 border-t pt-4">
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(true)}>
                <Trash2Icon /> {t('Clear expired events')}
              </Button>
              <span className="text-xs text-muted-foreground">
                {t('Removes records older than the saved retention period of {days} days.', {
                  days: saved.retentionDays,
                })}
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('Third-party pixels')}</CardTitle>
          <CardDescription>
            {t('GA4 follows analytics consent. Meta and TikTok follow marketing consent.')}{' '}
            <Link to="/admin/settings/general" className="whitespace-nowrap font-medium text-foreground underline underline-offset-2">
              {t('Cookie banner settings')}
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {pixels.map(({ key, label, example, schema }) => {
              const error = values[key] !== null && !schema.safeParse(values[key]).success
              return (
                <div key={key} className="space-y-1.5">
                  <label htmlFor={key} className="font-medium">
                    {t(label)}
                  </label>
                  <Input
                    id={key}
                    value={ids[key]}
                    placeholder={example}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setIds({ ...ids, [key]: event.target.value })}
                    disabled={!canManage || update.isPending}
                    aria-invalid={error}
                    aria-describedby={error ? key + '-error' : undefined}
                  />
                  {error && (
                    <p id={key + '-error'} className="text-xs text-destructive">
                      {t('Enter a valid ID, for example {example}.', { example })}
                    </p>
                  )}
                </div>
              )
            })}
          </div>
          {saveFailed && (
            <p role="alert" className="text-destructive">
              {t('Could not save tracking settings.')}
            </p>
          )}
          {canManage && (
            <div className="flex justify-end">
              <Button type="submit" disabled={!changed || invalid || update.isPending}>
                {t(update.isPending ? 'Saving…' : 'Save')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Clear expired events?')}</DialogTitle>
            <DialogDescription>
              {t('Removes records older than the saved retention period of {days} days.', {
                days: saved.retentionDays,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirm(false)} disabled={purge.isPending}>
              {t('Cancel')}
            </Button>
            <Button type="button" variant="destructive" onClick={() => void deleteExpired()} disabled={purge.isPending}>
              {t(purge.isPending ? 'Clearing…' : 'Clear expired events')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}
