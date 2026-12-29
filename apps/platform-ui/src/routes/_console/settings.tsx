import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ChangeEvent } from 'react'
import { LanguageSelect, useAdminLocale } from '@shopnex/admin-i18n/react'
import type { Locale } from '@shopnex/admin-i18n'
import {
  AlertCircleIcon,
  CheckIcon,
  CloudIcon,
  ExternalLinkIcon,
  GlobeIcon,
  HardDriveIcon,
  LockIcon,
  MailIcon,
  ServerIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from 'lucide-react'
import { client, errorMessage, type Input, type Output } from '@/rpc-client'
import { useToast } from '@/toast'
import { Badge, ConfirmDialog, CopyButton, Field, MutationResult, PageHeader, QueryResult, Status } from '@/ui'

export const Route = createFileRoute('/_console/settings')({ component: Settings })

const settingsKey = ['platform', 'settings']
const domainKey = ['platform', 'domains']

type SystemSettings = Output['settings']['get']
type EdgeSettings = SystemSettings['edge']
type StorageSettings = SystemSettings['storage']
type PlatformEmailSettings = SystemSettings['email']
type RuntimeSettings = SystemSettings['runtime']
type CloudflareTestResult = Output['settings']['testCloudflare']
type StorageTestResult = Output['settings']['testStorage']
type EmailTestResult = Output['settings']['testEmail']
type S3FormValues = Input['settings']['testStorage']
type S3Preset = S3FormValues['preset']
type EmailFormValues = Input['settings']['testEmail']
type EmailPreset = EmailFormValues['preset']

interface EmailPresetMeta {
  label: string
  host: string
  port: number
  username: string
  hostEditable?: boolean
  usernamePlaceholder: string
  passwordLabel: string
  help: string
}

const EMAIL_PRESETS: Record<EmailPreset, EmailPresetMeta> = {
  resend: {
    label: 'Resend',
    host: 'smtp.resend.com',
    port: 465,
    username: 'resend',
    usernamePlaceholder: 'resend',
    passwordLabel: 'API key',
    help: 'Verify your domain in Resend first, then create an API key with sending access.',
  },
  postmark: {
    label: 'Postmark',
    host: 'smtp.postmarkapp.com',
    port: 587,
    username: '',
    usernamePlaceholder: 'Server API token',
    passwordLabel: 'Server API token',
    help: 'Use your server’s API token (Servers → API Tokens) as both the username and the password.',
  },
  sendgrid: {
    label: 'SendGrid',
    host: 'smtp.sendgrid.net',
    port: 587,
    username: 'apikey',
    usernamePlaceholder: 'apikey',
    passwordLabel: 'API key',
    help: 'Verify a sender or your domain, then create an API key with Mail Send access. The username is literally “apikey”.',
  },
  mailgun: {
    label: 'Mailgun',
    host: 'smtp.mailgun.org',
    port: 587,
    username: '',
    hostEditable: true,
    usernamePlaceholder: 'postmaster@mg.example.com',
    passwordLabel: 'SMTP password',
    help: 'Use the SMTP credentials from your domain’s settings. Domains in the EU region use smtp.eu.mailgun.org.',
  },
  ses: {
    label: 'Amazon SES',
    host: 'email-smtp.us-east-1.amazonaws.com',
    port: 587,
    username: '',
    hostEditable: true,
    usernamePlaceholder: 'SMTP username (AKIA…)',
    passwordLabel: 'SMTP password',
    help: 'Create SMTP credentials in the SES console (your AWS access keys won’t work), and put your region in the host.',
  },
  brevo: {
    label: 'Brevo',
    host: 'smtp-relay.brevo.com',
    port: 587,
    username: '',
    usernamePlaceholder: 'Login shown under SMTP & API',
    passwordLabel: 'SMTP key',
    help: 'Find the login and create an SMTP key under SMTP & API → SMTP.',
  },
  gmail: {
    label: 'Gmail / Google Workspace',
    host: 'smtp.gmail.com',
    port: 465,
    username: '',
    usernamePlaceholder: 'you@gmail.com',
    passwordLabel: 'App password',
    help: 'Turn on 2-Step Verification and create an app password (myaccount.google.com/apppasswords). Google allows a few hundred messages a day: fine to start, not for a busy shop.',
  },
  other: {
    label: 'Other SMTP server',
    host: '',
    port: 587,
    username: '',
    hostEditable: true,
    usernamePlaceholder: 'Leave empty if the server needs no login',
    passwordLabel: 'Password',
    help: 'Any SMTP server: Mailjet, Zoho, your host’s mail server… For local testing, Mailpit on localhost port 1025 with no username.',
  },
}

interface PresetMeta {
  label: string
  region: string
  endpointTemplate: string | null
  endpointPlaceholder: string
  publicUrlTemplate: string | null
  publicUrlPlaceholder: string
  forcePathStyle: boolean
  publicAcl: boolean
}

const STORAGE_PRESETS: Record<S3Preset, PresetMeta> = {
  r2: {
    label: 'Cloudflare R2',
    region: 'auto',
    endpointTemplate: null,
    endpointPlaceholder: 'https://<account-id>.r2.cloudflarestorage.com',
    publicUrlTemplate: null,
    publicUrlPlaceholder: 'https://cdn.example.com',
    forcePathStyle: true,
    publicAcl: false,
  },
  aws: {
    label: 'Amazon S3',
    region: 'us-east-1',
    endpointTemplate: 'https://s3.{region}.amazonaws.com',
    endpointPlaceholder: 'https://s3.us-east-1.amazonaws.com',
    publicUrlTemplate: 'https://{bucket}.s3.{region}.amazonaws.com',
    publicUrlPlaceholder: 'https://my-bucket.s3.us-east-1.amazonaws.com',
    forcePathStyle: false,
    publicAcl: false,
  },
  spaces: {
    label: 'DigitalOcean Spaces',
    region: 'nyc3',
    endpointTemplate: 'https://{region}.digitaloceanspaces.com',
    endpointPlaceholder: 'https://nyc3.digitaloceanspaces.com',
    publicUrlTemplate: 'https://{bucket}.{region}.digitaloceanspaces.com',
    publicUrlPlaceholder: 'https://my-space.nyc3.digitaloceanspaces.com',
    forcePathStyle: false,
    publicAcl: true,
  },
  b2: {
    label: 'Backblaze B2',
    region: 'us-west-004',
    endpointTemplate: 'https://s3.{region}.backblazeb2.com',
    endpointPlaceholder: 'https://s3.us-west-004.backblazeb2.com',
    publicUrlTemplate: 'https://{bucket}.s3.{region}.backblazeb2.com',
    publicUrlPlaceholder: 'https://my-bucket.s3.us-west-004.backblazeb2.com',
    forcePathStyle: false,
    publicAcl: false,
  },
  minio: {
    label: 'MinIO',
    region: 'us-east-1',
    endpointTemplate: null,
    endpointPlaceholder: 'https://minio.example.com',
    publicUrlTemplate: null,
    publicUrlPlaceholder: 'https://minio.example.com/my-bucket',
    forcePathStyle: true,
    publicAcl: false,
  },
  other: {
    label: 'Other S3-compatible',
    region: 'auto',
    endpointTemplate: null,
    endpointPlaceholder: 'https://s3.example.com',
    publicUrlTemplate: null,
    publicUrlPlaceholder: 'https://files.example.com',
    forcePathStyle: false,
    publicAcl: false,
  },
}

const sslStatusLabels = {
  valid: 'Valid',
  expiring: 'Expiring',
  failed: 'Failed',
} as const

function SourceBadge({ source }: { source: 'database' | 'env' | 'unset' }) {
  const { t } = useAdminLocale()
  if (source === 'database') return <Badge tone="info">{t('Database')}</Badge>
  if (source === 'env') return <Badge tone="neutral">{t('Environment')}</Badge>
  return null
}

function Settings() {
  const { platform } = Route.useRouteContext()
  const { t } = useAdminLocale()
  const toast = useToast()

  const systemQuery = useQuery({
    queryKey: settingsKey,
    queryFn: () => client.platform.settings.get(),
  })

  const saveLanguage = useMutation({
    mutationFn: (input: { locale: Locale }) => client.admin.me.preferences.update(input),
    onSuccess: () => window.location.reload(),
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  if (platform.status !== 'allowed') return null

  const merchantAdminUrl = platform.adminUrl ? new URL('/admin', platform.adminUrl).href : null

  return (
    <div className="stack-lg">
      <PageHeader
        title={t('Platform settings')}
        description={t(
          'Manage Cloudflare edge acceleration, Origin TLS certificates, shared object storage, system email, and administrator preferences.',
        )}
      />

      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <div className="row">
              <ShieldCheckIcon size={16} />
              <h2>{t('Account')}</h2>
            </div>
            <Badge tone="accent">{t('Platform administrator')}</Badge>
          </div>
          <div className="card-body">
            <dl className="definition">
              <dt>{t('Name')}</dt>
              <dd>
                <strong>{platform.account.name}</strong>
              </dd>
              <dt>{t('Email')}</dt>
              <dd>
                <span className="copy-box">
                  <span>{platform.account.email}</span>
                  <CopyButton value={platform.account.email} />
                </span>
              </dd>
            </dl>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <div className="row">
              <GlobeIcon size={16} />
              <h2>{t('Interface language')}</h2>
            </div>
          </div>
          <div className="card-body stack">
            <p className="card-desc">{t('Choose the display language for the Platform console.')}</p>
            <div style={{ maxWidth: 260 }}>
              <LanguageSelect
                disabled={saveLanguage.isPending}
                onChange={(locale) => saveLanguage.mutate({ locale })}
              />
            </div>
          </div>
        </section>
      </div>

      <QueryResult query={systemQuery} rows={6}>
        {systemQuery.data && (
          <>
            <EdgeSettingsCard
              key={`edge-${String(systemQuery.data.edge.updatedAt ?? 'init')}`}
              edge={systemQuery.data.edge}
            />
            <OriginTlsCard
              key={`origin-${String(systemQuery.data.edge.originTls.expiresAt ?? systemQuery.data.edge.originTls.configured)}`}
              edge={systemQuery.data.edge}
            />
            <PlatformStorageCard
              key={`storage-${systemQuery.data.storage.provider}-${systemQuery.data.storage.source}-${systemQuery.data.storage.s3?.bucket ?? 'none'}`}
              storage={systemQuery.data.storage}
              filesDir={systemQuery.data.runtime.filesDir}
            />
            <PlatformEmailCard
              key={`email-${systemQuery.data.email.provider}-${systemQuery.data.email.source}-${systemQuery.data.email.smtp?.host ?? 'none'}-${systemQuery.data.email.smtp?.fromEmail ?? 'none'}`}
              email={systemQuery.data.email}
            />
            <RuntimeEnvironmentCard runtime={systemQuery.data.runtime} merchantAdminUrl={merchantAdminUrl} />
          </>
        )}
      </QueryResult>
    </div>
  )
}

function EdgeSettingsCard({ edge }: { edge: EdgeSettings }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const [publicIngress, setPublicIngress] = useState(
    edge.publicIngressSource === 'database' ? (edge.publicIngress ?? '') : '',
  )
  const [directIngress, setDirectIngress] = useState(
    edge.directIngressSource === 'database' ? (edge.directIngress ?? '') : '',
  )
  const [zoneId, setZoneId] = useState(
    edge.cloudflareZoneIdSource === 'database' ? (edge.cloudflareZoneId ?? '') : '',
  )
  const [apiToken, setApiToken] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [customCertEnabled, setCustomCertEnabled] = useState(edge.cloudflareCustomCertEnabled)
  const [testResult, setTestResult] = useState<CloudflareTestResult | null>(null)

  const saveEdge = useMutation({
    mutationFn: (input: Input['settings']['updateEdge']) => client.platform.settings.updateEdge(input),
    onSuccess: async () => {
      setApiToken('')
      setClearToken(false)
      toast.success(t('Edge settings saved'))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKey }),
        queryClient.invalidateQueries({ queryKey: domainKey }),
      ])
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const testCf = useMutation({
    mutationFn: () =>
      client.platform.settings.testCloudflare({
        zoneId: zoneId.trim() || undefined,
        apiToken: apiToken.trim() || undefined,
      }),
    onSuccess: (res) => {
      setTestResult(res)
      if (res.ok) toast.success(t('Cloudflare connection verified'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  function onSave(event: React.FormEvent) {
    event.preventDefault()
    saveEdge.mutate({
      publicIngress: publicIngress.trim() || null,
      directIngress: directIngress.trim() || null,
      cloudflareZoneId: zoneId.trim() || null,
      cloudflareApiToken: apiToken.trim() || undefined,
      clearCloudflareApiToken: clearToken || undefined,
      cloudflareCustomCertEnabled: customCertEnabled,
    })
  }

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <CloudIcon size={16} />
          <h2>{t('Edge & Cloudflare for SaaS')}</h2>
        </div>
        <div className="row">
          {edge.cloudflareReady ? (
            <Badge tone="success" dot>
              {t('Connected')}
            </Badge>
          ) : (
            <Badge tone="neutral">{t('Not configured')}</Badge>
          )}
        </div>
      </div>

      <form className="card-body stack" onSubmit={onSave}>
        <p className="card-desc">
          {t(
            'Configure public DNS ingress addresses and Cloudflare for SaaS credentials for automatic merchant SSL and global edge cache purging. Database values take effect immediately and fall back to environment variables when left blank.',
          )}
        </p>

        <div className="grid-2">
          <div className="stack-sm">
            <div className="row-between">
              <span className="field-label">{t('Edge public ingress (CNAME / ALIAS)')}</span>
              <SourceBadge source={edge.publicIngressSource} />
            </div>
            <input
              value={publicIngress}
              onChange={(e) => setPublicIngress(e.currentTarget.value)}
              placeholder={edge.envPublicIngress ?? 'shops.example.com'}
            />
            {edge.envPublicIngress && (
              <span className="field-hint">
                {t('Environment fallback: {value}', { value: edge.envPublicIngress })}
              </span>
            )}
          </div>

          <div className="stack-sm">
            <div className="row-between">
              <span className="field-label">{t('Direct origin ingress (IPv4 / Host)')}</span>
              <SourceBadge source={edge.directIngressSource} />
            </div>
            <input
              value={directIngress}
              onChange={(e) => setDirectIngress(e.currentTarget.value)}
              placeholder={edge.envDirectIngress ?? '203.0.113.10'}
            />
            {edge.envDirectIngress && (
              <span className="field-hint">
                {t('Environment fallback: {value}', { value: edge.envDirectIngress })}
              </span>
            )}
          </div>

          <div className="stack-sm">
            <div className="row-between">
              <span className="field-label">{t('Cloudflare Zone ID')}</span>
              <SourceBadge source={edge.cloudflareZoneIdSource} />
            </div>
            <input
              value={zoneId}
              onChange={(e) => {
                setZoneId(e.currentTarget.value)
                setTestResult(null)
              }}
              placeholder={edge.envCloudflareZoneId ?? '023e105f4ecef8ad9ca31a8372d0c353'}
            />
            {edge.envCloudflareZoneId && (
              <span className="field-hint">
                {t('Environment fallback: {value}', { value: edge.envCloudflareZoneId })}
              </span>
            )}
          </div>

          <div className="stack-sm">
            <div className="row-between">
              <span className="field-label">{t('Cloudflare API token')}</span>
              <SourceBadge source={edge.cloudflareApiTokenSource} />
            </div>
            <input
              type="password"
              autoComplete="new-password"
              value={apiToken}
              disabled={clearToken}
              onChange={(e) => {
                setApiToken(e.currentTarget.value)
                setTestResult(null)
              }}
              placeholder={
                edge.hasCloudflareApiToken
                  ? t('Saved (leave blank to keep current token)')
                  : 'cf_api_token_...'
              }
            />
            {edge.hasDatabaseCloudflareApiToken && (
              <label className="checkbox-row" style={{ fontSize: '0.8rem' }}>
                <input
                  type="checkbox"
                  checked={clearToken}
                  onChange={(e) => {
                    setClearToken(e.currentTarget.checked)
                    if (e.currentTarget.checked) setApiToken('')
                  }}
                />
                <span>{t('Clear saved database token')}</span>
              </label>
            )}
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={customCertEnabled}
            onChange={(e) => setCustomCertEnabled(e.currentTarget.checked)}
          />
          <span>{t('Upload merchant custom SSL certificates directly to Cloudflare (Enterprise zones only)')}</span>
        </label>

        {testResult && (
          <div role="status" className="alert" data-tone={testResult.ok ? 'info' : 'error'}>
            {testResult.ok ? <CheckIcon size={16} /> : <AlertCircleIcon size={16} />}
            <span>
              {testResult.ok
                ? `${t('Cloudflare connection verified')}${testResult.zoneName ? ` (${testResult.zoneName})` : ''} · ${t('Custom Hostnames API ready')}`
                : (testResult.error ? t(testResult.error) : t('Unknown error'))}
            </span>
          </div>
        )}

        <MutationResult mutation={saveEdge} />

        <div className="actions">
          <button
            type="button"
            disabled={testCf.isPending || saveEdge.isPending}
            onClick={() => testCf.mutate()}
          >
            {testCf.isPending ? t('Testing…') : t('Test Cloudflare connection')}
          </button>
          <button type="submit" className="primary" disabled={saveEdge.isPending}>
            {saveEdge.isPending ? t('Loading') : t('Save edge settings')}
          </button>
        </div>
      </form>
    </section>
  )
}

function OriginTlsCard({ edge }: { edge: EdgeSettings }) {
  const { t, date } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { originTls } = edge

  const [editing, setEditing] = useState(!originTls.configured)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [certPem, setCertPem] = useState('')
  const [keyPem, setKeyPem] = useState('')

  const saveOriginTls = useMutation({
    mutationFn: (input: Input['settings']['updateOriginTls']) => client.platform.settings.updateOriginTls(input),
    onSuccess: async (_, vars) => {
      setCertPem('')
      setKeyPem('')
      setConfirmRemove(false)
      setEditing(vars.action === 'clear')
      toast.success(vars.action === 'clear' ? t('Origin TLS certificate removed') : t('Origin TLS certificate saved'))
      await queryClient.invalidateQueries({ queryKey: settingsKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  async function readPemFile(event: ChangeEvent<HTMLInputElement>, setter: (val: string) => void) {
    const file = event.target.files?.[0]
    if (!file) return
    setter(await file.text())
    event.target.value = ''
  }

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <LockIcon size={16} />
          <h2>{t('Origin TLS certificate')}</h2>
        </div>
        <div className="row">
          {originTls.configured && originTls.status ? (
            <>
              <SourceBadge source="database" />
              <Status value={originTls.status} label={sslStatusLabels[originTls.status]} />
            </>
          ) : (
            <Badge tone="neutral">{t('Not configured')}</Badge>
          )}
        </div>
      </div>

      <div className="card-body stack">
        <p className="card-desc">
          {t(
            'Install a 15-year Cloudflare Origin CA certificate (or custom origin certificate) for Full (Strict) origin pulls without SSH file uploads. Saved certificates are automatically written to disk and hot-reloaded in Caddy.',
          )}
        </p>

        {originTls.configured && (
          <div className="stack">
            <dl className="definition">
              {originTls.issuer && (
                <>
                  <dt>{t('Issuer')}</dt>
                  <dd>{originTls.issuer}</dd>
                </>
              )}
              {originTls.expiresAt && (
                <>
                  <dt>{t('Expires')}</dt>
                  <dd>{date(originTls.expiresAt)}</dd>
                </>
              )}
              {originTls.subjectAltNames.length > 0 && (
                <>
                  <dt>{t('Covered hosts')}</dt>
                  <dd>
                    <code>{originTls.subjectAltNames.join(', ')}</code>
                  </dd>
                </>
              )}
            </dl>

            <div className="actions">
              <button type="button" className="btn-sm" onClick={() => setEditing((v) => !v)}>
                {editing ? t('Cancel replacement') : t('Replace certificate')}
              </button>
              <button
                type="button"
                className="btn-danger btn-sm"
                disabled={saveOriginTls.isPending}
                onClick={() => setConfirmRemove(true)}
              >
                <Trash2Icon size={13} />
                <span>{t('Remove certificate')}</span>
              </button>
            </div>
          </div>
        )}

        {editing && (
          <div className="stack">
            <div className="grid-2">
              <div className="stack-sm">
                <div className="row-between">
                  <span className="field-label">{t('Certificate chain (PEM)')}</span>
                  <label className="row" style={{ cursor: 'pointer', fontSize: '0.8rem', gap: 4 }}>
                    <UploadIcon size={13} />
                    <span>{t('Load from file')}</span>
                    <input
                      type="file"
                      accept=".pem,.crt,.cer,text/plain"
                      style={{ display: 'none' }}
                      onChange={(e) => void readPemFile(e, setCertPem)}
                    />
                  </label>
                </div>
                <textarea
                  rows={5}
                  value={certPem}
                  onChange={(e) => setCertPem(e.currentTarget.value)}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  className="mono"
                  style={{ width: '100%', fontSize: '0.78rem', padding: '0.5rem' }}
                />
              </div>

              <div className="stack-sm">
                <div className="row-between">
                  <span className="field-label">{t('Private key (PEM)')}</span>
                  <label className="row" style={{ cursor: 'pointer', fontSize: '0.8rem', gap: 4 }}>
                    <UploadIcon size={13} />
                    <span>{t('Load from file')}</span>
                    <input
                      type="file"
                      accept=".pem,.key,text/plain"
                      style={{ display: 'none' }}
                      onChange={(e) => void readPemFile(e, setKeyPem)}
                    />
                  </label>
                </div>
                <textarea
                  rows={5}
                  value={keyPem}
                  onChange={(e) => setKeyPem(e.currentTarget.value)}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  className="mono"
                  style={{ width: '100%', fontSize: '0.78rem', padding: '0.5rem' }}
                />
              </div>
            </div>

            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={saveOriginTls.isPending || !certPem.trim() || !keyPem.trim()}
                onClick={() =>
                  saveOriginTls.mutate({
                    action: 'set',
                    certificatePem: certPem,
                    privateKeyPem: keyPem,
                  })
                }
              >
                {saveOriginTls.isPending ? t('Loading') : t('Save Origin TLS certificate')}
              </button>
            </div>
          </div>
        )}

        <MutationResult mutation={saveOriginTls} />
      </div>

      {confirmRemove && (
        <ConfirmDialog
          title={t('Remove Origin TLS certificate?')}
          description={t(
            'This removes the Origin TLS certificate from the database and reloads the local Caddy gateway.',
          )}
          confirmLabel={t('Remove certificate')}
          danger
          pending={saveOriginTls.isPending}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => saveOriginTls.mutate({ action: 'clear' })}
        />
      )}
    </section>
  )
}

function fillTemplate(template: string, values: { region: string; bucket: string }) {
  return template.replace('{region}', values.region).replace('{bucket}', values.bucket)
}

function PlatformStorageCard({ storage, filesDir }: { storage: StorageSettings; filesDir: string }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const [provider, setProvider] = useState<'local' | 's3'>(storage.provider)
  const [form, setForm] = useState<S3FormValues>(() =>
    storage.s3
      ? {
          preset: storage.s3.preset,
          endpoint: storage.s3.endpoint,
          region: storage.s3.region,
          bucket: storage.s3.bucket,
          accessKeyId: storage.s3.accessKeyId,
          secretAccessKey: '',
          publicUrl: storage.s3.publicUrl,
          forcePathStyle: storage.s3.forcePathStyle,
          publicAcl: storage.s3.publicAcl ?? false,
        }
      : {
          preset: 'r2',
          endpoint: '',
          region: STORAGE_PRESETS.r2.region,
          bucket: '',
          accessKeyId: '',
          secretAccessKey: '',
          publicUrl: '',
          forcePathStyle: STORAGE_PRESETS.r2.forcePathStyle,
          publicAcl: STORAGE_PRESETS.r2.publicAcl,
        },
  )
  const [testResult, setTestResult] = useState<StorageTestResult | null>(null)

  const presetMeta = STORAGE_PRESETS[form.preset]

  const testStorage = useMutation({
    mutationFn: () =>
      client.platform.settings.testStorage({
        ...form,
        secretAccessKey: form.secretAccessKey?.trim() || undefined,
      }),
    onSuccess: (res) => {
      setTestResult(res)
      if (res.ok) toast.success(t('Storage connection verified'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const saveStorage = useMutation({
    mutationFn: (input: Input['settings']['updateStorage']) => client.platform.settings.updateStorage(input),
    onSuccess: async () => {
      setForm((prev) => ({ ...prev, secretAccessKey: '' }))
      toast.success(t('Platform storage settings saved'))
      await queryClient.invalidateQueries({ queryKey: settingsKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  function onPresetChange(nextPreset: S3Preset) {
    const nextMeta = STORAGE_PRESETS[nextPreset]
    setTestResult(null)
    setForm((prev) => ({
      ...prev,
      preset: nextPreset,
      region: nextMeta.region,
      forcePathStyle: nextMeta.forcePathStyle,
      publicAcl: nextMeta.publicAcl,
      endpoint: nextMeta.endpointTemplate
        ? fillTemplate(nextMeta.endpointTemplate, { region: nextMeta.region, bucket: prev.bucket || 'my-bucket' })
        : prev.endpoint,
      publicUrl:
        nextMeta.publicUrlTemplate && prev.bucket
          ? fillTemplate(nextMeta.publicUrlTemplate, { region: nextMeta.region, bucket: prev.bucket })
          : prev.publicUrl,
    }))
  }

  function updateField<K extends keyof S3FormValues>(key: K, value: S3FormValues[K]) {
    setTestResult(null)
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (provider === 'local') {
      saveStorage.mutate({ provider: 'local' })
      return
    }
    saveStorage.mutate({
      provider: 's3',
      s3: {
        ...form,
        secretAccessKey: form.secretAccessKey?.trim() || undefined,
      },
    })
  }

  const stepLabels: Record<string, string> = {
    upload: t('Upload test file'),
    public: t('Load from public URL'),
    delete: t('Delete test file'),
  }

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <HardDriveIcon size={16} />
          <h2>{t('Platform shared storage (R2 / S3)')}</h2>
        </div>
        <div className="row">
          <SourceBadge source={storage.source} />
          {storage.provider === 's3' ? (
            <Badge tone="success" dot>
              {t('Cloud storage active')}
            </Badge>
          ) : (
            <Badge tone="neutral">{t('Local disk')}</Badge>
          )}
        </div>
      </div>

      <form className="card-body stack" onSubmit={onSubmit}>
        <p className="card-desc">
          {t(
            'Default image storage for all shops without their own custom bucket. Uploads automatically pre-generate 400w / 800w / 1600w WebP variants. Historical buckets remain readable after switching.',
          )}
        </p>

        <div className="row" style={{ gap: '0.5rem' }}>
          <button
            type="button"
            className={provider === 'local' ? 'primary btn-sm' : 'btn-sm'}
            onClick={() => {
              setProvider('local')
              setTestResult(null)
            }}
          >
            {t('Local server disk')}
          </button>
          <button
            type="button"
            className={provider === 's3' ? 'primary btn-sm' : 'btn-sm'}
            onClick={() => setProvider('s3')}
          >
            {t('Cloudflare R2 / S3-compatible')}
          </button>
        </div>

        {provider === 'local' ? (
          <p className="muted" style={{ fontSize: '0.88rem' }}>
            {t(
              'New uploads for shops without a private bucket will be stored on local disk ({dir}). Historical cloud files remain accessible.',
              { dir: filesDir },
            )}
          </p>
        ) : (
          <div className="stack">
            <div className="grid-2">
              <label className="field">
                <span className="field-label">{t('Service preset')}</span>
                <select
                  value={form.preset}
                  onChange={(e) => onPresetChange(e.currentTarget.value as S3Preset)}
                >
                  {(Object.keys(STORAGE_PRESETS) as S3Preset[]).map((key) => (
                    <option key={key} value={key}>
                      {STORAGE_PRESETS[key].label}
                    </option>
                  ))}
                </select>
              </label>

              <Field
                label={t('Bucket')}
                value={form.bucket}
                required
                placeholder="shopnex-assets"
                onChange={(e) => updateField('bucket', e.currentTarget.value)}
              />

              <Field
                label={t('S3 API endpoint')}
                value={form.endpoint}
                required
                placeholder={presetMeta.endpointPlaceholder}
                onChange={(e) => updateField('endpoint', e.currentTarget.value)}
              />

              <Field
                label={t('Public CDN URL')}
                value={form.publicUrl}
                required
                placeholder={presetMeta.publicUrlPlaceholder}
                onChange={(e) => updateField('publicUrl', e.currentTarget.value)}
              />

              <Field
                label={t('Region')}
                value={form.region}
                required
                placeholder="auto"
                onChange={(e) => updateField('region', e.currentTarget.value)}
              />

              <Field
                label={t('Access key ID')}
                value={form.accessKeyId}
                required
                onChange={(e) => updateField('accessKeyId', e.currentTarget.value)}
              />
            </div>

            <Field
              label={t('Secret access key')}
              type="password"
              autoComplete="new-password"
              value={form.secretAccessKey ?? ''}
              required={!storage.s3?.hasSecret}
              placeholder={storage.s3?.hasSecret ? t('Saved (leave blank to keep current secret)') : ''}
              onChange={(e) => updateField('secretAccessKey', e.currentTarget.value)}
            />

            <div className="row" style={{ gap: '1.5rem', flexWrap: 'wrap' }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.forcePathStyle}
                  onChange={(e) => updateField('forcePathStyle', e.currentTarget.checked)}
                />
                <span>{t('Force path-style addressing')}</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.publicAcl}
                  onChange={(e) => updateField('publicAcl', e.currentTarget.checked)}
                />
                <span>{t('Send public-read ACL on upload')}</span>
              </label>
            </div>

            {testResult && (
              <div className="stack-sm">
                {testResult.steps.map((step) => (
                  <div
                    key={step.step}
                    className="row"
                    style={{
                      gap: '0.5rem',
                      fontSize: '0.85rem',
                      color: step.ok ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)',
                    }}
                  >
                    {step.ok ? <CheckIcon size={15} /> : <XIcon size={15} />}
                    <span>
                      <strong>{stepLabels[step.step] ?? step.step}</strong>
                      {step.error ? ` — ${step.error}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <MutationResult mutation={saveStorage} />

        <div className="actions">
          {provider === 's3' && (
            <button
              type="button"
              disabled={testStorage.isPending || saveStorage.isPending}
              onClick={() => testStorage.mutate()}
            >
              {testStorage.isPending ? t('Testing…') : t('Test storage connection')}
            </button>
          )}
          <button type="submit" className="primary" disabled={saveStorage.isPending}>
            {saveStorage.isPending ? t('Loading') : t('Save storage settings')}
          </button>
        </div>
      </form>
    </section>
  )
}

function PlatformEmailCard({ email }: { email: PlatformEmailSettings }) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const [provider, setProvider] = useState<'off' | 'smtp'>(email.provider)
  const [form, setForm] = useState<EmailFormValues>(() =>
    email.smtp
      ? {
          preset: email.smtp.preset,
          host: email.smtp.host,
          port: email.smtp.port,
          username: email.smtp.username,
          password: '',
          fromName: email.smtp.fromName,
          fromEmail: email.smtp.fromEmail,
        }
      : {
          preset: 'resend',
          host: EMAIL_PRESETS.resend.host,
          port: EMAIL_PRESETS.resend.port,
          username: EMAIL_PRESETS.resend.username,
          password: '',
          fromName: '',
          fromEmail: '',
        },
  )
  const [testResult, setTestResult] = useState<EmailTestResult | null>(null)

  const presetMeta = EMAIL_PRESETS[form.preset]
  const isOther = form.preset === 'other'

  const payload = (): EmailFormValues => ({
    ...form,
    port: Number(form.port),
    password: form.password || undefined,
  })

  const testEmail = useMutation({
    mutationFn: () => client.platform.settings.testEmail(payload()),
    onSuccess: (res) => {
      setTestResult(res)
      if (res.ok) toast.success(t('Test email sent'))
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const saveEmail = useMutation({
    mutationFn: (input: Input['settings']['updateEmail']) => client.platform.settings.updateEmail(input),
    onSuccess: async (_, vars) => {
      setForm((prev) => ({ ...prev, password: '' }))
      setTestResult(null)
      toast.success(vars.provider === 'off' ? t('System email turned off') : t('Platform system email saved'))
      await queryClient.invalidateQueries({ queryKey: settingsKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  function onPresetChange(nextPreset: EmailPreset) {
    const nextMeta = EMAIL_PRESETS[nextPreset]
    setTestResult(null)
    setForm((prev) => ({
      ...prev,
      preset: nextPreset,
      host: nextMeta.host,
      port: nextMeta.port,
      username: nextMeta.username,
    }))
  }

  function updateField<K extends keyof EmailFormValues>(key: K, value: EmailFormValues[K]) {
    setTestResult(null)
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (provider === 'off') {
      saveEmail.mutate({ provider: 'off' })
      return
    }
    saveEmail.mutate({
      provider: 'smtp',
      smtp: payload(),
    })
  }

  const stepLabels: Record<string, string> = {
    connect: t('Log in to the server'),
    send: t('Send a test email to you'),
  }

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <MailIcon size={16} />
          <h2>{t('Platform system email (SMTP)')}</h2>
        </div>
        <div className="row">
          <SourceBadge source={email.source} />
          {email.provider === 'smtp' ? (
            <Badge tone="success" dot>
              {t('Active')}
            </Badge>
          ) : (
            <Badge tone="neutral">{email.source === 'database' ? t('Off') : t('Not configured')}</Badge>
          )}
        </div>
      </div>

      <form className="card-body stack" onSubmit={onSubmit}>
        <p className="card-desc">
          {t(
            'Default email server for all shops without their own SMTP setup. Shops inherit this server by default, using each shop’s name as the sender name and the system From address. Shops that configure their own SMTP use theirs instead.',
          )}
        </p>

        <div className="row" style={{ gap: '0.5rem' }}>
          <button
            type="button"
            className={provider === 'off' ? 'primary btn-sm' : 'btn-sm'}
            onClick={() => {
              setProvider('off')
              setTestResult(null)
            }}
          >
            {t('Off')}
          </button>
          <button
            type="button"
            className={provider === 'smtp' ? 'primary btn-sm' : 'btn-sm'}
            onClick={() => setProvider('smtp')}
          >
            {t('SMTP server')}
          </button>
        </div>

        {provider === 'off' ? (
          <p className="muted" style={{ fontSize: '0.88rem' }}>
            {t(
              'System email is off. Shops using system email will not send messages until you turn it on. Any saved SMTP configuration is kept so you can re-enable it later.',
            )}
          </p>
        ) : (
          <div className="stack">
            <div className="stack-sm">
              <label className="field">
                <span className="field-label">{t('Service preset')}</span>
                <select
                  value={form.preset}
                  onChange={(e) => onPresetChange(e.currentTarget.value as EmailPreset)}
                >
                  {(Object.keys(EMAIL_PRESETS) as EmailPreset[]).map((key) => (
                    <option key={key} value={key}>
                      {t(EMAIL_PRESETS[key].label)}
                    </option>
                  ))}
                </select>
              </label>
              <span className="field-hint">{t(presetMeta.help)}</span>
            </div>

            <div className="grid-2">
              <Field
                label={t('From address')}
                type="email"
                required
                autoComplete="off"
                value={form.fromEmail}
                placeholder="noreply@example.com"
                onChange={(e) => updateField('fromEmail', e.currentTarget.value)}
              />

              <Field
                label={t('Fallback from name')}
                autoComplete="off"
                value={form.fromName}
                placeholder="ShopZero"
                onChange={(e) => updateField('fromName', e.currentTarget.value)}
              />

              <Field
                label={t('SMTP host')}
                required
                autoComplete="off"
                disabled={!presetMeta.hostEditable}
                value={form.host}
                placeholder="smtp.example.com"
                onChange={(e) => updateField('host', e.currentTarget.value)}
              />

              <Field
                label={t('Port')}
                type="number"
                required
                min={1}
                max={65535}
                disabled={!isOther}
                value={String(form.port)}
                onChange={(e) => updateField('port', Number(e.currentTarget.value))}
              />

              <Field
                label={t('Username')}
                autoComplete="off"
                disabled={Boolean(presetMeta.username)}
                value={form.username}
                placeholder={t(presetMeta.usernamePlaceholder)}
                onChange={(e) => updateField('username', e.currentTarget.value)}
              />

              <Field
                label={t(presetMeta.passwordLabel)}
                type="password"
                autoComplete="new-password"
                value={form.password ?? ''}
                required={Boolean(form.username) && !email.smtp?.hasPassword}
                placeholder={email.smtp?.hasPassword ? t('Saved (leave blank to keep current password)') : ''}
                onChange={(e) => updateField('password', e.currentTarget.value)}
              />
            </div>

            {testResult && (
              <div className="stack-sm">
                {testResult.steps.map((step) => (
                  <div
                    key={step.step}
                    className="row"
                    style={{
                      gap: '0.5rem',
                      fontSize: '0.85rem',
                      color: step.ok ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)',
                    }}
                  >
                    {step.ok ? <CheckIcon size={15} /> : <XIcon size={15} />}
                    <span>
                      <strong>{stepLabels[step.step] ?? step.step}</strong>
                      {step.error ? ` — ${step.error}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <MutationResult mutation={saveEmail} />

        <div className="actions">
          {provider === 'smtp' && (
            <button
              type="button"
              disabled={testEmail.isPending || saveEmail.isPending}
              onClick={() => testEmail.mutate()}
            >
              {testEmail.isPending ? t('Sending…') : t('Send test email')}
            </button>
          )}
          <button type="submit" className="primary" disabled={saveEmail.isPending}>
            {saveEmail.isPending ? t('Loading') : t('Save email settings')}
          </button>
        </div>
      </form>
    </section>
  )
}

function RuntimeEnvironmentCard({
  runtime,
  merchantAdminUrl,
}: {
  runtime: RuntimeSettings
  merchantAdminUrl: string | null
}) {
  const { t } = useAdminLocale()

  return (
    <section className="card">
      <div className="card-header">
        <div className="row">
          <ServerIcon size={16} />
          <h2>{t('Environment & shortcuts')}</h2>
        </div>
      </div>
      <div className="card-body">
        <dl className="definition">
          <dt>{t('Merchant admin URL')}</dt>
          <dd>
            {merchantAdminUrl ? (
              <div className="row">
                <a href={merchantAdminUrl} target="_blank" rel="noreferrer" className="row" style={{ gap: 4 }}>
                  <code>{merchantAdminUrl}</code>
                  <ExternalLinkIcon size={13} />
                </a>
                <CopyButton value={merchantAdminUrl} />
              </div>
            ) : (
              <span className="muted">{t('No admin configured')}</span>
            )}
          </dd>

          {runtime.platformUrl && (
            <>
              <dt>{t('Platform console URL')}</dt>
              <dd>
                <code>{runtime.platformUrl}</code>
              </dd>
            </>
          )}

          <dt>{t('Tenancy mode')}</dt>
          <dd>
            <Badge tone={runtime.tenancyMode === 'multi' ? 'accent' : 'neutral'}>{runtime.tenancyMode}</Badge>
          </dd>

          <dt>{t('Open sign-up')}</dt>
          <dd>{runtime.openSignup ? t('Enabled') : t('Disabled')}</dd>

          <dt>{t('Client IP header')}</dt>
          <dd>
            <code>{runtime.clientIpHeader}</code>
          </dd>

          <dt>{t('Certificates directory')}</dt>
          <dd>
            <code>{runtime.certsDir}</code>
          </dd>

          <dt>{t('Local files directory')}</dt>
          <dd>
            <code>{runtime.filesDir}</code>
          </dd>
        </dl>
      </div>
    </section>
  )
}
