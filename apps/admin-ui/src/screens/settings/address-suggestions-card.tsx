// Settings → General → Address suggestions: who completes the address the buyer types at checkout. Off by default.
// The checkout asks the server, which asks the provider, so the key never reaches the browser; only the typed text and
// the country go to the provider. Saving runs a real lookup first.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { BanIcon, MapPinIcon, NavigationIcon, SearchIcon } from 'lucide-react'
import { siGoogle, siMapbox } from 'simple-icons'
import { useState } from 'react'
import { toast } from 'sonner'
import { ProviderPicker, type ProviderIcon } from '@/components/admin/provider-picker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Settings = Outputs['admin']['addressSuggestions']['get']
type Choice = 'off' | NonNullable<Settings['provider']>

const providers: Record<
  Choice,
  { label: string; icon: ProviderIcon; needsKey: boolean; help: string; keyLabel?: string }
> = {
  off: { label: 'Off', icon: BanIcon, needsKey: false, help: 'Buyers type the whole address themselves.' },
  google: {
    label: 'Google Places',
    icon: siGoogle,
    needsKey: true,
    keyLabel: 'Google Maps Platform API key',
    help: 'Worldwide, best coverage. Enable “Places API (New)” on the key. Google bills each request to your account, and its terms may require showing its attribution.',
  },
  mapbox: {
    label: 'Mapbox',
    icon: siMapbox,
    needsKey: true,
    keyLabel: 'Mapbox access token',
    help: 'Worldwide. Use a public token (pk.) restricted to your checkout URL. Results are used to fill the form, not to build a map database.',
  },
  geoapify: {
    label: 'Geoapify',
    icon: NavigationIcon,
    needsKey: true,
    keyLabel: 'Geoapify API key',
    help: 'Worldwide, EU-based, with a free tier. Create a key at myprojects.geoapify.com.',
  },
  france: {
    label: 'France (Base Adresse)',
    icon: MapPinIcon,
    needsKey: false,
    help: 'The French state’s address base. Free, no key, France only. The typed address is sent to api-adresse.data.gouv.fr.',
  },
}

export function AddressSuggestionsCard() {
  const { t } = useAdminLocale()
  const settings = useQuery(orpc.admin.addressSuggestions.get.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Address suggestions')}</CardTitle>
        <CardDescription>
          {t(
            'Suggest full addresses while the buyer types at checkout and fill street, postal code and city in one tap. It cuts typos and wrong postal codes.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {settings.data ? (
          <AddressSuggestionsForm settings={settings.data} />
        ) : settings.error ? (
          <p className="text-sm text-destructive">{settings.error.message}</p>
        ) : (
          <Skeleton className="h-32 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function AddressSuggestionsForm({ settings }: { settings: Settings }) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const saved: Choice = settings.provider ?? 'off'
  const [chosen, setChosen] = useState<Choice>(saved)
  const [apiKey, setApiKey] = useState('')
  const [testResult, setTestResult] = useState<Outputs['admin']['addressSuggestions']['test'] | null>(null)
  const update = useMutation(orpc.admin.addressSuggestions.update.mutationOptions())
  const test = useMutation(orpc.admin.addressSuggestions.test.mutationOptions())

  const info = providers[chosen]
  const options = (Object.keys(providers) as Choice[]).map((value) => ({
    value,
    label: t(providers[value].label),
    icon: providers[value].icon,
  }))
  const hasSavedKey = chosen === saved && settings.hasKey
  const body = { provider: chosen === 'off' ? null : chosen, apiKey } as const
  const dirty = chosen !== saved || apiKey !== ''
  const busy = update.isPending || test.isPending

  const choose = (value: Choice) => {
    setChosen(value)
    setApiKey('')
    setTestResult(null)
  }
  const save = async () => {
    try {
      const next = await update.mutateAsync(body)
      queryClient.setQueryData(orpc.admin.addressSuggestions.get.queryKey(), next)
      setApiKey('')
      setTestResult(null)
      toast.success(next.provider ? t('Address suggestions are on') : t('Address suggestions are off'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not save'))
    }
  }

  return (
    <FieldGroup>
      <ProviderPicker options={options} value={chosen} onChange={choose} />
      <FieldDescription>{t(info.help)}</FieldDescription>
      {info.needsKey && (
        <Field>
          <FieldLabel htmlFor="address-key">{info.keyLabel ? t(info.keyLabel) : undefined}</FieldLabel>
          <Input
            id="address-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={hasSavedKey ? t('Saved. Leave empty to keep it') : undefined}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </Field>
      )}
      {testResult && (
        <p className={testResult.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {testResult.ok
            ? t('Lookup worked ({count} suggestions for a sample address).', { count: testResult.count })
            : t('Lookup failed: {error}', { error: testResult.error })}
        </p>
      )}
      <Field orientation="horizontal" className="justify-end">
        {chosen !== 'off' && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy || (info.needsKey && !apiKey && !hasSavedKey)}
            onClick={async () => setTestResult(await test.mutateAsync(body))}
          >
            <SearchIcon /> {test.isPending ? t('Testing…') : t('Test lookup')}
          </Button>
        )}
        {dirty && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || (info.needsKey && !apiKey && !hasSavedKey)}
            onClick={save}
          >
            {update.isPending ? t('Saving…') : t('Save')}
          </Button>
        )}
      </Field>
    </FieldGroup>
  )
}
