import { useAdminLocale } from '@shopnex/admin-i18n/react'
// Settings → Email: uses platform system email by default, or any shop-specific SMTP server, or off.
// Every popular provider offers SMTP; presets only prefill the form with each one's host, port and username.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircleIcon, BanIcon, CheckIcon, CloudIcon, MailIcon, ServerIcon, XIcon } from 'lucide-react'
import { siBrevo, siGmail, siMailgun, siResend } from 'simple-icons'
import { useState } from 'react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { smtpInput } from '@shopnex/email/contract'
import { FormError, IntegerField, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { ProviderPicker, type ProviderIcon } from '@/components/admin/provider-picker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Settings = Outputs['admin']['email']['get']
type TestResult = Outputs['admin']['email']['test']
type SmtpValues = z.input<typeof smtpInput>
type Preset = SmtpValues['preset']
type Mode = Settings['provider']

type PresetInfo = {
  label: string
  icon: ProviderIcon
  host: string
  port: number
  /** Fixed by the provider (e.g. "apikey"); empty when it's the merchant's own login */
  username: string
  /** Providers where the host varies (a region, an EU endpoint) stay editable; so does "Other" */
  hostEditable?: boolean
  usernamePlaceholder: string
  passwordLabel: string
  help: string
}

const presets: Record<Preset, PresetInfo> = {
  resend: {
    label: 'Resend',
    icon: siResend,
    host: 'smtp.resend.com',
    port: 465,
    username: 'resend',
    usernamePlaceholder: 'resend',
    passwordLabel: 'API key',
    help: 'Verify your domain in Resend first, then create an API key with sending access.',
  },
  postmark: {
    label: 'Postmark',
    icon: MailIcon,
    host: 'smtp.postmarkapp.com',
    port: 587,
    username: '',
    usernamePlaceholder: 'Server API token',
    passwordLabel: 'Server API token',
    help: 'Use your server’s API token (Servers → API Tokens) as both the username and the password.',
  },
  sendgrid: {
    label: 'SendGrid',
    icon: MailIcon,
    host: 'smtp.sendgrid.net',
    port: 587,
    username: 'apikey',
    usernamePlaceholder: 'apikey',
    passwordLabel: 'API key',
    help: 'Verify a sender or your domain, then create an API key with Mail Send access. The username is literally “apikey”.',
  },
  mailgun: {
    label: 'Mailgun',
    icon: siMailgun,
    host: 'smtp.mailgun.org',
    port: 587,
    username: '',
    hostEditable: true,
    usernamePlaceholder: 'postmaster@mg.yourshop.com',
    passwordLabel: 'SMTP password',
    help: 'Use the SMTP credentials from your domain’s settings. Domains in the EU region use smtp.eu.mailgun.org.',
  },
  ses: {
    label: 'Amazon SES',
    icon: MailIcon,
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
    icon: siBrevo,
    host: 'smtp-relay.brevo.com',
    port: 587,
    username: '',
    usernamePlaceholder: 'Login shown under SMTP & API',
    passwordLabel: 'SMTP key',
    help: 'Find the login and create an SMTP key under SMTP & API → SMTP.',
  },
  gmail: {
    label: 'Gmail / Google Workspace',
    icon: siGmail,
    host: 'smtp.gmail.com',
    port: 465,
    username: '',
    usernamePlaceholder: 'you@gmail.com',
    passwordLabel: 'App password',
    help: 'Turn on 2-Step Verification and create an app password (myaccount.google.com/apppasswords). Google allows a few hundred messages a day: fine to start, not for a busy shop.',
  },
  other: {
    label: 'Other SMTP server',
    icon: ServerIcon,
    host: '',
    port: 587,
    username: '',
    hostEditable: true,
    usernamePlaceholder: 'Leave empty if the server needs no login',
    passwordLabel: 'Password',
    help: 'Any SMTP server: Mailjet, Zoho, your host’s mail server… For local testing, Mailpit on localhost port 1025 with no username.',
  },
}

const providerOptions: { value: 'platform' | 'off' | Preset; label: string; icon: ProviderIcon }[] = [
  { value: 'platform', label: 'System email', icon: CloudIcon },
  { value: 'off', label: 'Off', icon: BanIcon },
  ...Object.entries(presets).map(([value, p]) => ({
    value: value as Preset,
    label: p.label,
    icon: p.icon,
  })),
]

const blank: SmtpValues = {
  preset: 'resend',
  host: presets.resend.host,
  port: presets.resend.port,
  username: presets.resend.username,
  password: '',
  fromName: '',
  fromEmail: '',
}

const toValues = (settings: Settings): SmtpValues =>
  settings.smtp ? { ...blank, ...settings.smtp, password: '' } : blank

const stepLabels: Record<TestResult['steps'][number]['step'], string> = {
  connect: 'Log in to the server',
  send: 'Send a test email to you',
}

export function EmailCard() {
  const { t } = useAdminLocale()
  const { data: settings, error } = useQuery(orpc.admin.email.get.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Email')}</CardTitle>
        <CardDescription>
          {t(
            'Messages go out through the platform system email by default, or through your own SMTP server if configured.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {settings ? (
          <EmailForm settings={settings} />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function EmailForm({ settings }: { settings: Settings }) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<Mode>(settings.provider)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const form = useZodForm(smtpInput, { defaultValues: toValues(settings) })
  const update = useMutation(orpc.admin.email.update.mutationOptions())
  const test = useMutation(orpc.admin.email.test.mutationOptions())

  const preset = presets[form.watch('preset')]
  const isOther = form.watch('preset') === 'other'
  const hasPassword = Boolean(settings.smtp?.hasPassword)

  const saved = (next: Settings, message: string) => {
    queryClient.setQueryData(orpc.admin.email.get.queryKey(), next)
    void queryClient.invalidateQueries({ queryKey: orpc.admin.notifications.abandonedCartSettings.key() })
    setMode(next.provider)
    form.reset(toValues(next))
    toast.success(message)
  }

  const applyPreset = (value: Preset) => {
    const next = presets[value]
    form.setValue('preset', value, { shouldDirty: true })
    form.setValue('host', next.host, { shouldDirty: true })
    form.setValue('port', next.port, { shouldDirty: true })
    form.setValue('username', next.username, { shouldDirty: true })
    setTestResult(null)
  }

  const runTest = form.handleSubmit(async (values) => {
    setTestResult(null)
    try {
      setTestResult(await test.mutateAsync(values))
    } catch (error) {
      setServerError(form, error)
    }
  })

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      saved(
        await update.mutateAsync({ provider: 'smtp', smtp: values }),
        t('Email is sent through {host}', { host: values.host }),
      )
      setTestResult(null)
    } catch (error) {
      setServerError(form, error)
    }
  })

  const switchMode = async (target: 'platform' | 'off') => {
    try {
      saved(
        await update.mutateAsync({ provider: target }),
        target === 'platform' ? t('Using system email') : t('Email is off'),
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not save'))
    }
  }

  const choice: 'platform' | 'off' | Preset = mode === 'smtp' ? form.watch('preset') : mode
  const choose = (value: 'platform' | 'off' | Preset) => {
    if (value === 'platform' || value === 'off') {
      setMode(value)
      setTestResult(null)
      return
    }
    setMode('smtp')
    if (value !== form.getValues('preset')) applyPreset(value)
  }

  const providerDescription =
    mode === 'platform'
      ? t(
          'Messages go out through the platform-configured system email, using your shop’s name as the sender name.',
        )
      : mode === 'off'
        ? t('Nothing is sent for this shop; messages only show up in the server log.')
        : t(preset.help)

  const providerSelect = (
    <Field>
      <FieldLabel>{t('Send email')}</FieldLabel>
      <ProviderPicker options={providerOptions} value={choice} onChange={choose} />
      <FieldDescription>{providerDescription}</FieldDescription>
    </Field>
  )

  if (mode === 'platform' || mode === 'off') {
    return (
      <FieldGroup>
        {providerSelect}
        {mode === 'platform' && (
          <div className="flex items-start gap-2.5 rounded-md border bg-muted/40 p-3 text-sm">
            {settings.platformConfigured ? (
              <>
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                <div className="space-y-0.5">
                  <div className="font-medium">{t('System email is active')}</div>
                  <p className="text-muted-foreground">
                    {settings.platformFromEmail
                      ? t('Emails are sent from {email} with your shop name. Choose an SMTP provider above to use your own mail server instead.', {
                          email: settings.platformFromEmail,
                        })
                      : t('Choose an SMTP provider above if you want to send through your own mail server instead.')}
                  </p>
                </div>
              </>
            ) : (
              <>
                <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <div className="space-y-0.5">
                  <div className="font-medium">{t('System email is not configured yet')}</div>
                  <p className="text-muted-foreground">
                    {t(
                      'Nothing is sent until the platform administrator enables system email, or you configure your own SMTP server above.',
                    )}
                  </p>
                </div>
              </>
            )}
          </div>
        )}
        {settings.provider !== mode && (
          <Field orientation="horizontal" className="justify-end">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                form.reset()
                setMode(settings.provider)
              }}
            >
              {t('Cancel')}
            </Button>
            <Button type="button" disabled={update.isPending} onClick={() => void switchMode(mode)}>
              {update.isPending ? t('Saving…') : t('Save')}
            </Button>
          </Field>
        )}
      </FieldGroup>
    )
  }

  const { isSubmitting, isDirty } = form.formState
  const busy = isSubmitting || test.isPending

  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        {providerSelect}
        <TextField
          control={form.control}
          name="fromEmail"
          label={t('From address')}
          type="email"
          placeholder="orders@yourshop.com"
          description={t(
            "Use an address on a domain you've verified with the provider, or messages may land in spam.",
          )}
          autoComplete="off"
        />
        <TextField
          control={form.control}
          name="fromName"
          label={t('From name')}
          placeholder="Acme Store"
          description={t('The sender name customers see in their inbox.')}
          autoComplete="off"
        />
        <TextField
          control={form.control}
          name="host"
          label={t('SMTP host')}
          placeholder="smtp.example.com"
          disabled={!preset.hostEditable}
          autoComplete="off"
        />
        <IntegerField
          control={form.control}
          name="port"
          label={t('Port')}
          min={1}
          disabled={!isOther}
          description={t('465 uses TLS from the start; other ports switch to TLS before logging in.')}
        />
        <TextField
          control={form.control}
          name="username"
          label={t('Username')}
          placeholder={t(preset.usernamePlaceholder)}
          disabled={Boolean(preset.username)}
          autoComplete="off"
        />
        <TextField
          control={form.control}
          name="password"
          label={t(preset.passwordLabel)}
          type="password"
          autoComplete="new-password"
          placeholder={hasPassword ? t('Saved. Leave empty to keep it') : undefined}
          description={t("Stored encrypted. It's never shown again.")}
        />

        {testResult && (
          <ul className="space-y-1.5 surface-inset p-3 text-sm">
            {testResult.steps.map((s) => (
              <li key={s.step} className="flex gap-2">
                {s.ok ? (
                  <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                ) : (
                  <XIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                )}
                <span>
                  {t(stepLabels[s.step] ?? s.step)}
                  {s.error && <span className="block text-muted-foreground">{s.error}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}

        <FormError form={form} />
        <Field orientation="horizontal" className="justify-end">
          {(isDirty || settings.provider !== 'smtp') && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                form.reset()
                setMode(settings.provider)
                setTestResult(null)
              }}
            >
              {t('Cancel')}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void runTest()}>
            {test.isPending ? t('Sending…') : t('Send test email')}
          </Button>
          <Button type="submit" disabled={busy || (settings.provider === 'smtp' && !isDirty)}>
            {isSubmitting ? t('Checking and saving…') : t('Save')}
          </Button>
        </Field>
      </FieldGroup>
    </form>
  )
}
