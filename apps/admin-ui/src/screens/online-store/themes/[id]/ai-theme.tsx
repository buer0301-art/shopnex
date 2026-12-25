import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation } from '@tanstack/react-query'
import { ImagePlusIcon, SparklesIcon, XIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { AI_TONES, aiCapabilities } from '@shopnex/marketplace-sdk/ai'
import type { ThemeDefinition, ThemeDocument, ThemeSettingField, ThemeSettings } from '@shopnex/storefront-sdk/theme'
import { AiDialog, options, sanitizePreviewHtml, useAiProviders } from '@/components/admin/ai-dialog'
import { SelectField, TextareaField, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { orpc } from '@/lib/orpc'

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
          <div
            className="prose prose-sm max-w-none"
            dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(output.text) }}
          />
        ) : (
          <p className="whitespace-pre-wrap text-sm">{output.text}</p>
        )
      }
      onUse={(output) => onUse(richText ? sanitizePreviewHtml(output.text) : output.text)}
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

const PAGE_PROMPT_EXAMPLES = [
  'Redesign this page for high conversion: strong hero headline & CTA linked to our top collection, featured bestsellers, and a 3-column shipping/returns trust section.',
  'Update the announcement bar with a free-shipping promo and refresh global colors to a warm minimalist luxury palette.',
  'Add a custom HTML/CSS promotional banner strip with a limited-time seasonal offer above the product grid.',
]

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Reference screenshot must be under 8 MB'))
      return
    }
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Could not read image file'))
    reader.readAsDataURL(file)
  })
}

export function AiPageBuilderDialog({
  themeId,
  pageKey,
  pageName,
  definition,
  document,
  onApply,
}: {
  themeId: string
  pageKey: string
  pageName: string
  definition: ThemeDefinition
  document: ThemeDocument
  onApply: (next: ThemeDocument) => void
}) {
  const providers = useAiProviders('theme.copy')
  const [open, setOpen] = useState(false)
  const [instructions, setInstructions] = useState('')
  const [refImage, setRefImage] = useState<string | null>(null)
  const [lastSummary, setLastSummary] = useState<string[] | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const editPage = useMutation(orpc.admin.ai.theme.editPage.mutationOptions())

  if (providers.length === 0) return null

  const runEdit = async () => {
    if (!instructions.trim()) {
      toast.error('Describe how you want AI to change this page')
      return
    }
    try {
      const res = await editPage.mutateAsync({
        themeId,
        pageKey,
        instructions: instructions.trim(),
        ...(refImage && { referenceImageUrl: refImage }),
        definition,
        document,
      })
      onApply(res.document)
      setLastSummary(res.summary)
      toast.success('Page updated in draft preview — press Undo anytime to revert')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not edit page')
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (editPage.isPending) return
        setOpen(next)
        if (!next) setLastSummary(null)
      }}
    >
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <SparklesIcon />
        AI Edit Page
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>AI Storefront Designer — {pageName}</DialogTitle>
          <DialogDescription>
            Describe layout, copy, color or section changes in plain language, or attach a reference screenshot. Changes
            apply straight to your live draft preview and support Undo (⌘Z).
          </DialogDescription>
        </DialogHeader>

        <FieldGroup>
          <Field>
            <FieldLabel>What would you like to change on this page?</FieldLabel>
            <Textarea
              rows={4}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="e.g. Make the homepage minimalist outdoor style: dark forest green buttons, add a free-shipping announcement bar, rewrite the hero linking to our Jackets collection, and add a 3-point trust section below."
            />
            <div className="flex flex-wrap gap-1.5 pt-1.5">
              {PAGE_PROMPT_EXAMPLES.map((example, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setInstructions(example)}
                  className="rounded-md border bg-muted/40 px-2 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {example.slice(0, 68)}…
                </button>
              ))}
            </div>
          </Field>

          <Field>
            <div className="flex items-center justify-between">
              <FieldLabel>Reference screenshot / sketch (optional)</FieldLabel>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlusIcon className="size-3.5" />
                {refImage ? 'Change image' : 'Attach screenshot'}
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (!file) return
                  try {
                    setRefImage(await readImageAsDataUrl(file))
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : 'Could not attach image')
                  }
                }}
              />
            </div>
            {refImage && (
              <div className="relative mt-1 inline-block">
                <img src={refImage} alt="Reference" className="max-h-28 rounded-md border object-contain" />
                <button
                  type="button"
                  onClick={() => setRefImage(null)}
                  className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 shadow"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            )}
          </Field>

          {lastSummary && lastSummary.length > 0 && (
            <div className="space-y-1 rounded-lg border border-primary/40 bg-primary/5 p-3 text-xs">
              <div className="font-medium text-primary">✨ Applied to draft preview:</div>
              <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                {lastSummary.map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </FieldGroup>

        <DialogFooter>
          {lastSummary ? (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Done
              </Button>
              <Button type="button" onClick={() => void runEdit()} disabled={editPage.isPending}>
                <SparklesIcon />
                {editPage.isPending ? 'Updating page…' : 'Refine further'}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void runEdit()} disabled={editPage.isPending}>
              <SparklesIcon />
              {editPage.isPending ? 'Designing page…' : 'Apply AI changes to page'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AiCodeEditorDialog({
  themeId,
  path,
  currentSource,
  onApply,
}: {
  themeId: string
  path: string
  currentSource: string
  onApply: (nextSource: string) => void
}) {
  const providers = useAiProviders('theme.copy')
  const [open, setOpen] = useState(false)
  const [instructions, setInstructions] = useState('')
  const editCode = useMutation(orpc.admin.ai.theme.editCode.mutationOptions())

  if (providers.length === 0) return null

  const runEdit = async () => {
    if (!instructions.trim()) {
      toast.error('Describe the Liquid / CSS change you want')
      return
    }
    try {
      const res = await editCode.mutateAsync({
        themeId,
        path,
        currentSource,
        instructions: instructions.trim(),
      })
      onApply(res.source)
      toast.success(res.summary || `Updated ${path}`)
      setOpen(false)
      setInstructions('')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not edit code')
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !editCode.isPending && setOpen(next)}>
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <SparklesIcon />
        AI Edit Code
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI Liquid &amp; CSS Assistant</DialogTitle>
          <DialogDescription>
            Editing <code className="rounded bg-muted px-1 py-0.5 text-xs">{path}</code>. Output is validated against
            the Liquid / JSON syntax checker before applying to your draft.
          </DialogDescription>
        </DialogHeader>

        <Field>
          <FieldLabel>Instructions</FieldLabel>
          <Textarea
            rows={4}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="e.g. Add a sticky countdown banner at the top, or give product cards subtle hover zoom and rounded corners."
          />
        </Field>

        <DialogFooter>
          <Button type="button" onClick={() => void runEdit()} disabled={editCode.isPending}>
            <SparklesIcon />
            {editCode.isPending ? 'Writing & validating Liquid…' : 'Generate & apply to draft'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
