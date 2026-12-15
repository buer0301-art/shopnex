import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { AI_TONES, aiCapabilities } from '@shopnex/marketplace-sdk/ai'
import type { ThemeSettingField, ThemeSettings } from '@shopnex/storefront-sdk/theme'
import { AiDialog, options } from '@/components/admin/ai-dialog'
import { SelectField, TextareaField, useZodForm } from '@/components/admin/form'

const copyInput = aiCapabilities['theme.copy'].input.pick({ tone: true, instructions: true })
const paletteInput = aiCapabilities['theme.palette'].input

export function AiThemeCopy({
  themeId,
  fieldLabel,
  sectionName,
  currentText,
  richText,
  onUse,
}: {
  themeId?: string
  fieldLabel: string
  sectionName?: string
  currentText?: string
  richText?: boolean
  onUse: (text: string) => void
}) {
  const { t } = useAdminLocale()
  const form = useZodForm(copyInput, { defaultValues: { tone: 'neutral', instructions: '' } })
  return (
    <AiDialog
      capability="theme.copy"
      subject={{ themeId }}
      trigger={t('AI write')}
      title={t('Write copy for {field}', { field: fieldLabel })}
      description={t('Generate or refine storefront text using your shop catalog and brand voice.')}
      input={() =>
        new Promise((resolve) =>
          void form.handleSubmit(
            (values) =>
              resolve({
                fieldLabel,
                sectionName,
                currentText: currentText?.trim() || undefined,
                richText,
                tone: values.tone,
                instructions: values.instructions || undefined,
              }),
            () => resolve(null),
          )(),
        )
      }
      fields={
        <>
          <SelectField control={form.control} name="tone" label={t('Tone')} options={options(AI_TONES)} />
          <TextareaField
            control={form.control}
            name="instructions"
            label={t('Instructions')}
            placeholder={t('e.g. Highlight free shipping and keep it under 10 words')}
            rows={3}
          />
        </>
      }
      preview={(output) =>
        richText ? (
          <div className="prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: output.text }} />
        ) : (
          <p className="whitespace-pre-wrap text-sm">{output.text}</p>
        )
      }
      onUse={(output) => onUse(output.text)}
    />
  )
}

export function AiThemePalette({
  themeId,
  colorFields,
  onApply,
}: {
  themeId?: string
  colorFields: readonly ThemeSettingField[]
  onApply: (patch: ThemeSettings) => void
}) {
  const { t } = useAdminLocale()
  const form = useZodForm(paletteInput, { defaultValues: { mood: 'neutral', instructions: '' } })

  if (colorFields.length === 0) return null

  function mapColors(palette: { primary: string; background: string; text: string }): ThemeSettings {
    const patch: ThemeSettings = {}
    for (const field of colorFields) {
      const id = field.id.toLowerCase()
      if (/(bg|background|surface|canvas)/.test(id)) patch[field.id] = palette.background
      else if (/(text|foreground|body_color|ink)/.test(id)) patch[field.id] = palette.text
      else if (/(primary|accent|brand|button|link|highlight)/.test(id)) patch[field.id] = palette.primary
    }
    // Fallback by order when a theme names color fields differently
    if (Object.keys(patch).length === 0) {
      const ordered = [palette.primary, palette.background, palette.text]
      colorFields.slice(0, 3).forEach((field, index) => {
        if (ordered[index]) patch[field.id] = ordered[index]!
      })
    }
    return patch
  }

  return (
    <AiDialog
      capability="theme.palette"
      subject={{ themeId }}
      trigger={t('AI palette')}
      title={t('Suggest a color palette')}
      description={t('Generate a matching brand color palette for your theme settings.')}
      input={() => new Promise((resolve) => void form.handleSubmit(resolve, () => resolve(null))())}
      fields={
        <>
          <SelectField control={form.control} name="mood" label={t('Mood')} options={options(AI_TONES)} />
          <TextareaField
            control={form.control}
            name="instructions"
            label={t('Brand style notes')}
            placeholder={t('e.g. Minimalist Scandinavian ceramics, warm earth tones')}
            rows={3}
          />
        </>
      }
      preview={(output) => (
        <div className="space-y-3">
          <p className="font-medium">{output.name}</p>
          <div className="grid grid-cols-3 gap-2 text-xs">
            {[
              { label: t('Primary'), hex: output.primary },
              { label: t('Background'), hex: output.background },
              { label: t('Text'), hex: output.text },
            ].map((swatch) => (
              <div key={swatch.label} className="overflow-hidden rounded-md border">
                <div className="h-10" style={{ background: swatch.hex }} />
                <div className="px-2 py-1">
                  <div className="font-medium">{swatch.label}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">{swatch.hex}</div>
                </div>
              </div>
            ))}
          </div>
          {output.reasoning && <p className="text-xs text-muted-foreground">{output.reasoning}</p>}
        </div>
      )}
      onUse={(output) => onApply(mapColors(output))}
    />
  )
}
