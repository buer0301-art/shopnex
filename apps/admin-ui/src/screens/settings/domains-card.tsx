import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useRouter } from '@tanstack/react-router'
import { clearAdminContext } from '@/lib/admin-context'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, LockIcon, PlusIcon, RefreshCwIcon, UploadIcon } from 'lucide-react'
import { useState, type ChangeEvent } from 'react'
import { toast } from 'sonner'
import { domainInput } from '@shopnex/tenancy/contract'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { CheckboxField, FormError, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { formatDate } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

type DomainsList = Outputs['admin']['domains']['list']
type Domain = DomainsList['domains'][number]

interface IngressInfo {
  edgeIngress: string | null
  directIngress: string | null
  cloudflareEnabled: boolean
  cloudflareCustomCertEnabled: boolean
}

function useRefreshDomains() {
  const router = useRouter()
  const queryClient = useQueryClient()
  return async () => {
    clearAdminContext(router)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.admin.domains.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.shop.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.tenants.shops.key() }),
      router.invalidate(),
    ])
  }
}

function sslBadgeVariant(status: Domain['sslStatus']): 'secondary' | 'destructive' | 'outline' {
  if (status === 'valid') return 'secondary'
  if (status === 'failed') return 'destructive'
  return 'outline'
}

const SSL_STATUS_LABELS: Record<Domain['sslStatus'], string> = {
  valid: 'Valid',
  expiring: 'Expiring',
  failed: 'Failed',
  pending: 'Pending',
}

export function DomainsCard() {
  const { locale, t } = useAdminLocale()
  const refresh = useRefreshDomains()
  const primary = useMutation(
    orpc.admin.domains.makePrimary.mutationOptions({
      onSuccess: async () => {
        toast.success(t('Primary domain updated'))
        await refresh()
      },
      onError: (error) => toast.error(t(error.message)),
    }),
  )
  const { data, error, isPending } = useQuery(orpc.admin.domains.list.queryOptions())

  const ingress: IngressInfo = {
    edgeIngress: data?.edgeIngress ?? null,
    directIngress: data?.directIngress ?? null,
    cloudflareEnabled: data?.cloudflareEnabled ?? false,
    cloudflareCustomCertEnabled: data?.cloudflareCustomCertEnabled ?? false,
  }

  const col = columnHelper<Domain>()
  const columns = [
    col.accessor('domain', {
      header: t('Domain'),
      cell: ({ row: { original: d } }) => <span className="font-medium">{d.domain}</span>,
    }),
    col.display({
      id: 'status',
      header: t('Status'),
      cell: ({ row: { original: d } }) =>
        d.verified ? (
          <span className="flex items-center gap-2">
            <Badge variant="secondary">{t(d.isPrimary ? 'Primary domain' : 'Verified')}</Badge>
            <span className="text-xs text-muted-foreground">{formatDate(d.verifiedAt!, locale)}</span>
          </span>
        ) : (
          <Badge variant="outline">{t('Pending')}</Badge>
        ),
    }),
    col.display({
      id: 'ssl',
      header: t('SSL certificate'),
      cell: ({ row: { original: d } }) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Badge
              variant={sslBadgeVariant(d.sslStatus)}
              className={d.sslStatus === 'expiring' ? 'border-amber-500 text-amber-600' : undefined}
            >
              {t(SSL_STATUS_LABELS[d.sslStatus])}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {t(d.sslMode === 'custom' ? 'Custom SSL' : 'Auto SSL')}
            </span>
          </div>
          {d.sslExpiresAt ? (
            <div className="text-xs text-muted-foreground">
              {t('Expires')}: {formatDate(d.sslExpiresAt, locale)}
            </div>
          ) : d.sslError ? (
            <div className="max-w-xs truncate text-xs text-destructive" title={d.sslError}>
              {d.sslError}
            </div>
          ) : null}
        </div>
      ),
    }),
    col.display({
      id: 'actions',
      cell: ({ row: { original: d } }) => (
        <span className="flex justify-end gap-1">
          {data?.routing && d.verified && !d.isPrimary && (
            <Button
              size="sm"
              variant="outline"
              disabled={primary.isPending}
              onClick={() => primary.mutate({ id: d.id })}
            >
              {t('Make primary')}
            </Button>
          )}
          {!d.verified && <VerifyButton domain={d} ingress={ingress} />}
          <SslSettingsButton domain={d} ingress={ingress} />
          <DeleteDomainButton domain={d} />
        </span>
      ),
      meta: { className: 'text-right' },
    }),
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Domains')}</CardTitle>
        <CardDescription>
          {t(
            'Verify the TXT record and point your CNAME to the platform. Other shop addresses will redirect to the primary domain.',
          )}
        </CardDescription>
        <CardAction>
          <NewDomainButton ingress={ingress} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {data && !data.routing && (
          <p className="rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground">
            {t('Single-shop mode serves the same shop at every address.')}
          </p>
        )}
        <DataTable
          columns={columns}
          data={data?.domains}
          getRowId={(d) => d.id}
          isPending={isPending}
          error={error}
          empty={t('No domains yet.')}
        />
      </CardContent>
    </Card>
  )
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useAdminLocale()
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{t(label)}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 font-mono text-xs">{value}</code>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('Copy {label}', { label: t(label) })}
          onClick={async () => {
            await navigator.clipboard.writeText(value)
            toast.success(t('Copied'))
          }}
        >
          <CopyIcon />
        </Button>
      </div>
    </div>
  )
}

function DnsInstructions({ domain, ingress }: { domain: Domain; ingress: IngressInfo }) {
  const { t } = useAdminLocale()
  const preVerifyTxt = domain.sslValidationRecords.find((r) => r.type === 'TXT')

  return (
    <div className="space-y-3 text-sm">
      {ingress.edgeIngress && (
        <div className="space-y-2 rounded-md border p-3">
          <div className="font-medium">{t('Global Edge CNAME / ALIAS (Recommended)')}</div>
          <p className="text-xs text-muted-foreground">
            {t(
              'Point your domain (CNAME or root ALIAS) to the edge ingress for automatic SSL and global CDN acceleration.',
            )}
          </p>
          <CopyValue label="Type" value="CNAME / ALIAS" />
          <CopyValue label="Name" value={domain.domain} />
          <CopyValue label="Value" value={ingress.edgeIngress} />
          {preVerifyTxt && (
            <div className="space-y-1 border-t pt-2">
              <div className="text-xs font-medium text-muted-foreground">
                {t('Zero-downtime pre-verification TXT (optional)')}
              </div>
              <CopyValue label="Name" value={preVerifyTxt.name} />
              <CopyValue label="Value" value={preVerifyTxt.value} />
            </div>
          )}
        </div>
      )}

      <div className="space-y-2 rounded-md border p-3">
        {ingress.edgeIngress && <div className="font-medium">{t('Traditional root A-record fallback')}</div>}
        {ingress.directIngress && (
          <>
            <p className="text-xs text-muted-foreground">
              {t(
                'If your DNS registrar only allows A records on the root domain (@), add the TXT record below and point @ to the origin ingress.',
              )}
            </p>
            <CopyValue label="Direct origin ingress" value={ingress.directIngress} />
          </>
        )}
        <CopyValue label="Type" value={domain.record.type} />
        <CopyValue label="Name" value={domain.record.name} />
        <CopyValue label="Value" value={domain.record.value} />
      </div>
    </div>
  )
}

function NewDomainButton({ ingress }: { ingress: IngressInfo }) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [added, setAdded] = useState<Domain | null>(null)
  const form = useZodForm(domainInput, { defaultValues: { domain: '', includeWww: true } })
  const create = useMutation(orpc.admin.domains.create.mutationOptions())

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      setAdded(await create.mutateAsync(values))
      await queryClient.invalidateQueries({ queryKey: orpc.admin.domains.key() })
      form.reset({ domain: '', includeWww: true })
    } catch (error) {
      setServerError(form, error, { CONFLICT: 'domain', BAD_REQUEST: 'domain' })
    }
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setAdded(null)
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <PlusIcon />
        {t('Add domain')}
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        {added ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('Verify {domain}', { domain: added.domain })}</DialogTitle>
              <DialogDescription>
                {t(
                  'Add this TXT record at your DNS provider, then press Verify on the domain. DNS changes can take a while to show up.',
                )}
              </DialogDescription>
            </DialogHeader>
            <DnsInstructions domain={added} ingress={ingress} />
            <DialogFooter>
              <DialogClose render={<Button />}>{t('Done')}</DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('Add domain')}</DialogTitle>
              <DialogDescription>{t('The address people will visit, like shop.example.com.')}</DialogDescription>
            </DialogHeader>
            <form onSubmit={onSubmit} noValidate>
              <FieldGroup>
                <TextField
                  control={form.control}
                  name="domain"
                  label={t('Domain')}
                  placeholder="example.com"
                  autoComplete="off"
                />
                <CheckboxField
                  control={form.control}
                  name="includeWww"
                  label={t('Also bind www subdomain (redirects www to root domain)')}
                />
                <FormError form={form} />
                <Field orientation="horizontal" className="justify-end">
                  <Button type="submit" disabled={form.formState.isSubmitting}>
                    {form.formState.isSubmitting ? t('Adding…') : t('Add domain')}
                  </Button>
                </Field>
              </FieldGroup>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function VerifyButton({ domain, ingress }: { domain: Domain; ingress: IngressInfo }) {
  const { t } = useAdminLocale()
  const refresh = useRefreshDomains()
  const [open, setOpen] = useState(false)
  const verify = useMutation(orpc.admin.domains.verify.mutationOptions())

  async function onVerify() {
    try {
      const result = await verify.mutateAsync({ id: domain.id })
      if (result.verified) {
        await refresh()
        toast.success(t('{domain} verified', { domain: domain.domain }))
        setOpen(false)
      } else {
        await refresh()
        toast.error(t('We couldn’t find the TXT record yet. DNS changes can take a while; try again shortly.'))
      }
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : 'Could not verify domain'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>{t('Verify & DNS')}</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('Verify {domain}', { domain: domain.domain })}</DialogTitle>
          <DialogDescription>{t('Create this TXT record at your DNS provider, then check it.')}</DialogDescription>
        </DialogHeader>
        <DnsInstructions domain={domain} ingress={ingress} />
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{t('Close')}</DialogClose>
          <Button onClick={onVerify} disabled={verify.isPending}>
            {verify.isPending ? t('Checking…') : t('Check record')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SslSettingsButton({ domain, ingress }: { domain: Domain; ingress: IngressInfo }) {
  const { locale, t } = useAdminLocale()
  const refresh = useRefreshDomains()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'auto' | 'custom'>(domain.sslMode)
  const [autoRenew, setAutoRenew] = useState(domain.sslAutoRenew)
  const [certPem, setCertPem] = useState('')
  const [keyPem, setKeyPem] = useState('')

  const configureSsl = useMutation(orpc.admin.domains.configureSsl.mutationOptions())
  const checkSsl = useMutation(orpc.admin.domains.checkSsl.mutationOptions())

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setMode(domain.sslMode)
      setAutoRenew(domain.sslAutoRenew)
      setCertPem('')
      setKeyPem('')
    }
  }

  async function readFileInto(event: ChangeEvent<HTMLInputElement>, setter: (text: string) => void) {
    const file = event.target.files?.[0]
    if (!file) return
    const content = await file.text()
    setter(content)
    event.target.value = ''
  }

  async function onSave() {
    try {
      if (mode === 'auto') {
        await configureSsl.mutateAsync({ id: domain.id, mode: 'auto', autoRenew })
      } else {
        await configureSsl.mutateAsync({
          id: domain.id,
          mode: 'custom',
          certificatePem: certPem,
          privateKeyPem: keyPem,
        })
      }
      await refresh()
      toast.success(t('SSL settings saved'))
      setOpen(false)
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : 'Unknown error'))
    }
  }

  async function onRefreshSsl() {
    try {
      await checkSsl.mutateAsync({ id: domain.id })
      await refresh()
      toast.success(t('SSL status refreshed'))
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : 'Unknown error'))
    }
  }

  const showDirectIngressHint =
    mode === 'custom' && ingress.directIngress && !(ingress.cloudflareEnabled && ingress.cloudflareCustomCertEnabled)

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <LockIcon />
        {t('SSL settings')}
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('SSL settings')} · {domain.domain}
          </DialogTitle>
          <DialogDescription>
            {mode === 'auto'
              ? t('Automatically request a free certificate and renew it 30 days before expiry.')
              : t('Upload or paste your own PEM certificate chain and private key.')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <Badge variant={sslBadgeVariant(domain.sslStatus)}>{t(SSL_STATUS_LABELS[domain.sslStatus])}</Badge>
              {domain.sslIssuer && (
                <span className="text-muted-foreground">
                  {t('Issuer')}: {domain.sslIssuer}
                </span>
              )}
              {domain.sslExpiresAt && (
                <span className="text-muted-foreground">
                  {t('Expires')}: {formatDate(domain.sslExpiresAt, locale)}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={checkSsl.isPending}
              onClick={onRefreshSsl}
            >
              <RefreshCwIcon className={checkSsl.isPending ? 'animate-spin' : undefined} />
              {t('Refresh SSL')}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={mode === 'auto' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setMode('auto')}
            >
              {t('Automatic free SSL')}
            </Button>
            <Button
              type="button"
              variant={mode === 'custom' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setMode('custom')}
            >
              {t('Custom certificate')}
            </Button>
          </div>

          {mode === 'auto' ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm">
              <input
                type="checkbox"
                checked={autoRenew}
                onChange={(e) => setAutoRenew(e.target.checked)}
                className="size-4 rounded border"
              />
              <span>{t('Auto-renew before expiry')}</span>
            </label>
          ) : (
            <div className="space-y-3">
              {showDirectIngressHint && (
                <div className="space-y-1.5 rounded-md border bg-muted/40 p-3 text-xs">
                  <div className="font-medium">{t('Custom certificate direct ingress')}</div>
                  <p className="text-muted-foreground">
                    {t(
                      'Point this domain to the direct origin ingress so the uploaded custom certificate is served directly.',
                    )}
                  </p>
                  <CopyValue label="Direct origin ingress" value={ingress.directIngress!} />
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <FieldLabel>{t('Certificate chain (PEM)')}</FieldLabel>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline">
                    <UploadIcon className="size-3.5" />
                    <span>{t('Load from file')}</span>
                    <input
                      type="file"
                      accept=".pem,.crt,.cer,text/plain"
                      className="hidden"
                      onChange={(e) => readFileInto(e, setCertPem)}
                    />
                  </label>
                </div>
                <textarea
                  value={certPem}
                  onChange={(e) => setCertPem(e.target.value)}
                  rows={4}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <FieldLabel>{t('Private key (PEM)')}</FieldLabel>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline">
                    <UploadIcon className="size-3.5" />
                    <span>{t('Load from file')}</span>
                    <input
                      type="file"
                      accept=".pem,.key,text/plain"
                      className="hidden"
                      onChange={(e) => readFileInto(e, setKeyPem)}
                    />
                  </label>
                </div>
                <textarea
                  value={keyPem}
                  onChange={(e) => setKeyPem(e.target.value)}
                  rows={4}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{t('Cancel')}</DialogClose>
          <Button
            onClick={onSave}
            disabled={configureSsl.isPending || (mode === 'custom' && (!certPem.trim() || !keyPem.trim()))}
          >
            {configureSsl.isPending ? t('Saving…') : t('Save SSL settings')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDomainButton({ domain }: { domain: Domain }) {
  const { t } = useAdminLocale()
  const refresh = useRefreshDomains()
  const [open, setOpen] = useState(false)
  const remove = useMutation(orpc.admin.domains.delete.mutationOptions())

  async function onDelete() {
    try {
      await remove.mutateAsync({ id: domain.id })
      await refresh()
      toast.success(t('Domain removed'))
      setOpen(false)
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : 'Could not remove domain'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>{t('Remove')}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Remove {domain}?', { domain: domain.domain })}</DialogTitle>
          <DialogDescription>
            {t(
              domain.verified
                ? 'In multi-shop mode the storefront stops responding on this address right away. You can add it again later, but will need to verify it again.'
                : 'The pending verification is discarded.',
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{t('Cancel')}</DialogClose>
          <Button variant="destructive" onClick={onDelete} disabled={remove.isPending}>
            {remove.isPending ? t('Removing…') : t('Remove domain')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
