import { useAdminLocale } from '@shopnex/admin-i18n/react'
// Settings → AI (Tenant Administrators only): configures the tenant-wide AI request Base URL, API key and models
// shared across every shop belonging to this tenant.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { z } from 'zod'
import { aiSettingsInput } from '@shopnex/ai/contract'
import { FormError, SelectField, TextField, TextareaField, setServerError, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Data = Outputs['admin']['aiSettings']['get']

const formSchema = z.object({
  provider: aiSettingsInput.shape.provider,
  baseUrl: z.string(),
  apiKey: z.string(),
  model: z.string(),
  brandVoice: z.string(),
  imageProviderChoice: z.enum(['auto', 'gemini', 'openai']),
  imageBaseUrl: z.string(),
  imageModel: z.string(),
  imageApiKey: z.string(),
})

type FormValues = z.infer<typeof formSchema>

const toValues = ({ settings }: Data): FormValues => ({
  provider: settings?.provider ?? 'openai_compatible',
  baseUrl: settings?.baseUrl ?? '',
  apiKey: '',
  model: settings?.model ?? '',
  brandVoice: settings?.brandVoice ?? '',
  imageProviderChoice: settings?.imageProvider ?? 'auto',
  imageBaseUrl: settings?.imageBaseUrl ?? '',
  imageModel: settings?.imageModel ?? '',
  imageApiKey: '',
})

export function AiCard() {
  const { data, error } = useQuery(orpc.admin.aiSettings.get.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tenant AI Service</CardTitle>
        <CardDescription>
          Configure the AI request URL and API key for your tenant. All shops under this tenant share this AI
          connection for product optimization, visual studio, theme editing and store diagnosis.
        </CardDescription>
        {data && (
          <CardAction className="flex items-center gap-2">
            <Badge variant="outline">
              Shared by {data.shopsCount} {data.shopsCount === 1 ? 'shop' : 'shops'}
            </Badge>
            <Badge variant={data.settings?.enabled ? 'default' : 'secondary'}>
              {data.settings?.enabled ? 'On' : 'Off'}
            </Badge>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {data ? (
          <AiForm data={data} />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function AiForm({ data }: { data: Data }) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const form = useZodForm(formSchema, { defaultValues: toValues(data) })
  const update = useMutation(orpc.admin.aiSettings.update.mutationOptions())
  const turnOff = useMutation(orpc.admin.aiSettings.turnOff.mutationOptions())

  const providerId = form.watch('provider')
  const provider = data.providers.find((p) => p.id === providerId) ?? data.providers[0]!
  const hasKey = data.settings?.provider === providerId

  const imageChoice = form.watch('imageProviderChoice')
  const explicitImageProvider =
    imageChoice === 'auto' ? null : (data.imageProviders.find((p) => p.id === imageChoice) ?? null)
  const hasImageKey = Boolean(
    explicitImageProvider &&
      data.settings?.imageProvider === explicitImageProvider.id &&
      (data.settings.hasImageKey || data.settings.provider === explicitImageProvider.id),
  )

  const saved = async (next: Data, message: string) => {
    queryClient.setQueryData(orpc.admin.aiSettings.get.queryKey(), next)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.admin.ai.capabilities.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.ai.media.status.key() }),
    ])
    form.reset(toValues(next))
    toast.success(message)
  }

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const next = await update.mutateAsync({
        provider: values.provider,
        baseUrl: values.baseUrl.trim() ? values.baseUrl.trim() : null,
        apiKey: values.apiKey.trim() || undefined,
        model: values.model.trim() || undefined,
        brandVoice: values.brandVoice,
        imageProvider: values.imageProviderChoice === 'auto' ? null : values.imageProviderChoice,
        imageBaseUrl: values.imageProviderChoice === 'auto' ? null : values.imageBaseUrl.trim() || null,
        imageModel: values.imageProviderChoice === 'auto' ? null : values.imageModel.trim() || null,
        imageApiKey: values.imageApiKey.trim() || undefined,
      })
      await saved(next, `Tenant AI is active (${provider.name})`)
    } catch (error) {
      setServerError(form, error)
    }
  })

  const off = async () => {
    try {
      await saved(await turnOff.mutateAsync({}), 'Tenant AI turned off across all shops. Saved keys are kept.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not turn AI off')
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <SelectField
          control={form.control}
          name="provider"
          label="API protocol / provider"
          options={data.providers.map((p) => ({ value: p.id, label: p.name }))}
        />
        <TextField
          control={form.control}
          name="baseUrl"
          label="AI request URL (Base URL)"
          required={Boolean(provider.needsBaseUrl)}
          autoComplete="off"
          placeholder={provider.defaultBaseUrl}
          description={
            provider.needsBaseUrl
              ? 'Required. OpenAI-compatible /v1 endpoint (e.g. OneAPI, NewAPI, DeepSeek, Qwen, OpenRouter, Ollama).'
              : `Optional custom gateway or proxy URL. Leave empty to use ${provider.defaultBaseUrl}.`
          }
        />
        <TextField
          control={form.control}
          name="apiKey"
          label="API key"
          type="password"
          required={!hasKey}
          autoComplete="off"
          placeholder={hasKey ? 'Saved (enter a new key to replace it)' : ''}
          description={t("Create one at {location}. It's stored encrypted.", { location: provider.keyHint })}
        />
        <TextField
          control={form.control}
          name="model"
          label="Model"
          autoComplete="off"
          placeholder={provider.models[0]}
          description={t('Leave empty for {defaultModel}. Any model your key can use works, e.g. {models}.', {
            defaultModel: provider.models[0] ?? '',
            models: provider.models.join(', '),
          })}
        />
        <TextareaField
          control={form.control}
          name="brandVoice"
          label="Default brand voice"
          rows={2}
          placeholder="Friendly and down to earth, short sentences, no exclamation marks."
          description="Optional. Shared writing style guidance across shops in this tenant."
        />

        <div className="border-t pt-4">
          <FieldGroup>
            <SelectField
              control={form.control}
              name="imageProviderChoice"
              label="Visual studio & image editing engine"
              description="Powers photo retouching, in-image translation and promotional banners across all tenant shops."
              options={[
                { value: 'auto', label: 'Automatic (follow main provider when Gemini or OpenAI)' },
                ...data.imageProviders.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            {explicitImageProvider && (
              <>
                <TextField
                  control={form.control}
                  name="imageBaseUrl"
                  label="Image request URL (Base URL)"
                  autoComplete="off"
                  placeholder={explicitImageProvider.defaultBaseUrl}
                  description={`Optional custom gateway URL. Leave empty to reuse main URL or ${explicitImageProvider.defaultBaseUrl}.`}
                />
                <TextField
                  control={form.control}
                  name="imageModel"
                  label="Image model"
                  autoComplete="off"
                  placeholder={explicitImageProvider.models[0]}
                  description={`Suggested: ${explicitImageProvider.models.join(', ')}`}
                />
                <TextField
                  control={form.control}
                  name="imageApiKey"
                  label={`${explicitImageProvider.name} API key`}
                  type="password"
                  autoComplete="off"
                  placeholder={
                    explicitImageProvider.id === providerId
                      ? 'Optional (reuses main API key when left empty)'
                      : hasImageKey
                        ? 'Saved (enter a new key to replace it)'
                        : ''
                  }
                  description={
                    explicitImageProvider.id === providerId
                      ? 'Leave empty to reuse the main API key above.'
                      : `Create one at ${explicitImageProvider.keyHint}. Stored encrypted.`
                  }
                />
              </>
            )}
          </FieldGroup>
        </div>

        <FormError form={form} />
        <Field orientation="horizontal" className="justify-end">
          {data.settings?.enabled && (
            <Button type="button" variant="ghost" disabled={turnOff.isPending} onClick={() => void off()}>
              Turn off
            </Button>
          )}
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting
              ? 'Verifying endpoint & key…'
              : data.settings && !data.settings.enabled
                ? 'Turn on'
                : 'Save'}
          </Button>
        </Field>
      </FieldGroup>
    </form>
  )
}
