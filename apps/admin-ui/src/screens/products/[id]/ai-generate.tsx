// ✨ Generate for products: title optimization, full listing optimization & compliance audit, description, search
// listing, image alt text and organization. "Use" puts suggestions into the product form as unsaved draft changes.
import { useMutation } from '@tanstack/react-query'
import { AlertTriangleIcon, CheckIcon, SparklesIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { AI_LENGTHS, AI_TONES, aiCapabilities, type AiOutput } from '@shopnex/marketplace-sdk/ai'
import { AiDialog, options, sanitizePreviewHtml, useAiProviders } from '@/components/admin/ai-dialog'
import { CheckboxField, SelectField, TextField, TextareaField, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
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
import { orpc } from '@/lib/orpc'

const descriptionInput = aiCapabilities['product.description'].input

export function GenerateDescription({
  productId,
  onUse,
}: {
  productId: string
  onUse: (descriptionHtml: string) => void
}) {
  const form = useZodForm(descriptionInput, { defaultValues: { tone: 'neutral', length: 'medium', instructions: '' } })
  return (
    <AiDialog
      capability="product.description"
      subject={{ productId }}
      title="Generate a description"
      description="Written from the product's title, options, tags and current description."
      input={() => new Promise((resolve) => void form.handleSubmit(resolve, () => resolve(null))())}
      fields={
        <>
          <div className="grid grid-cols-2 gap-4">
            <SelectField control={form.control} name="tone" label="Tone" options={options(AI_TONES)} />
            <SelectField control={form.control} name="length" label="Length" options={options(AI_LENGTHS)} />
          </div>
          <TextareaField
            control={form.control}
            name="instructions"
            label="Instructions"
            description="Optional, e.g. “mention it’s machine washable”"
            rows={2}
          />
        </>
      }
      preview={(output) => (
        <div
          className="[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_strong]:font-semibold [&_em]:italic"
          dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(output.descriptionHtml) }}
        />
      )}
      onUse={(output) => onUse(sanitizePreviewHtml(output.descriptionHtml))}
    />
  )
}

const seoInput = aiCapabilities['product.seo'].input

export function GenerateSeo({
  productId,
  onUse,
}: {
  productId: string
  onUse: (seo: { title: string; description: string }) => void
}) {
  const form = useZodForm(seoInput, { defaultValues: { instructions: '' } })
  return (
    <AiDialog
      capability="product.seo"
      subject={{ productId }}
      title="Generate a search listing"
      description="A page title and meta description for search engines."
      input={() => new Promise((resolve) => void form.handleSubmit(resolve, () => resolve(null))())}
      fields={
        <TextareaField
          control={form.control}
          name="instructions"
          label="Instructions"
          description="Optional, e.g. “target ‘linen summer dress’”"
          rows={2}
        />
      }
      preview={(output) => (
        <div className="space-y-1">
          <p className="font-medium text-primary">{output.title}</p>
          <p className="text-muted-foreground">{output.description}</p>
        </div>
      )}
      onUse={onUse}
    />
  )
}

const imageAltInput = aiCapabilities['product.image_alt'].input

export function GenerateImageAlt({
  productId,
  images,
  onUse,
}: {
  productId: string
  images: { url: string; alt: string | null }[]
  onUse: (alts: { position: number; alt: string }[]) => void
}) {
  const form = useZodForm(imageAltInput, { defaultValues: { onlyMissing: true, instructions: '' } })
  if (images.length === 0) return null
  return (
    <AiDialog
      capability="product.image_alt"
      subject={{ productId }}
      trigger="Generate alt text"
      title="Generate alt text"
      description="Describes what the model sees in each image, for screen readers and image search. Needs a model that can see images."
      input={() => new Promise((resolve) => void form.handleSubmit(resolve, () => resolve(null))())}
      fields={
        <>
          <CheckboxField
            control={form.control}
            name="onlyMissing"
            label="Only images without alt text"
            description="Up to 10 images per run."
          />
          <TextareaField
            control={form.control}
            name="instructions"
            label="Instructions"
            description="Optional, e.g. “mention the colour of the fabric”"
            rows={2}
          />
        </>
      }
      preview={(output) => (
        <ul className="space-y-3">
          {output.images.map(({ position, alt }) => (
            <li key={position} className="flex items-start gap-3">
              <img
                src={images[position]?.url}
                alt=""
                referrerPolicy="no-referrer"
                className="size-14 shrink-0 rounded-md border object-cover"
              />
              <p>{alt}</p>
            </li>
          ))}
          {output.images.length === 0 && <li className="text-muted-foreground">Nothing to describe.</li>}
        </ul>
      )}
      onUse={(output) => onUse(output.images)}
    />
  )
}

const classifyInput = aiCapabilities['product.classify'].input

export function GenerateClassification({
  productId,
  onUse,
}: {
  productId: string
  onUse: (suggestion: { productType: string; tags: string[]; collections: string[] }) => void
}) {
  const form = useZodForm(classifyInput, { defaultValues: { instructions: '' } })
  return (
    <AiDialog
      capability="product.classify"
      subject={{ productId }}
      trigger="Suggest"
      title="Suggest how to organize this"
      description="A product type, tags and collections, based on what the shop already uses."
      input={() => new Promise((resolve) => void form.handleSubmit(resolve, () => resolve(null))())}
      fields={
        <TextareaField
          control={form.control}
          name="instructions"
          label="Instructions"
          description="Optional, e.g. “this is a gift item”"
          rows={2}
        />
      }
      preview={(output) => (
        <dl className="space-y-3">
          <div>
            <dt className="text-xs text-muted-foreground">Product type</dt>
            <dd>{output.productType || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Tags (added to the current ones)</dt>
            <dd className="flex flex-wrap gap-1.5">
              {output.tags.length ? output.tags.map((tag) => <Badge key={tag}>{tag}</Badge>) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Collections (added right away)</dt>
            <dd className="flex flex-wrap gap-1.5">
              {output.collections.length
                ? output.collections.map((handle) => (
                    <Badge key={handle} variant="outline">
                      {handle}
                    </Badge>
                  ))
                : '—'}
            </dd>
          </div>
        </dl>
      )}
      onUse={onUse}
    />
  )
}

const titleInput = aiCapabilities['product.title'].input

const STYLE_LABELS: Record<'seo' | 'conversion' | 'brand', string> = {
  seo: 'SEO & Search',
  conversion: 'High CTR / Ads',
  brand: 'Clean Brand',
}

export function GenerateTitle({
  productId,
  onUse,
}: {
  productId: string
  onUse: (title: string) => void
}) {
  const providers = useAiProviders('product.title')
  const [open, setOpen] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [result, setResult] = useState<{ id: string; output: AiOutput<'product.title'> } | null>(null)
  const form = useZodForm(titleInput, { defaultValues: { tone: 'neutral', targetKeywords: '', instructions: '' } })
  const run = useMutation(orpc.admin.ai.run.mutationOptions())
  const feedback = useMutation(orpc.admin.ai.feedback.mutationOptions())

  if (providers.length === 0) return null

  const generate = form.handleSubmit(async (values) => {
    try {
      const res = await run.mutateAsync({
        capability: 'product.title',
        productId,
        input: {
          tone: values.tone,
          targetKeywords: values.targetKeywords?.trim() || undefined,
          instructions: values.instructions?.trim() || undefined,
        },
      })
      setResult({ id: res.id, output: res.output as AiOutput<'product.title'> })
      setSelectedIndex(0)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not optimize title')
    }
  })

  const close = (used: boolean) => {
    if (result) feedback.mutate({ id: result.id, feedback: used ? 'accepted' : 'rejected' })
    setResult(null)
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close(false))}>
      <DialogTrigger render={<Button type="button" variant="ghost" size="sm" />}>
        <SparklesIcon />
        Optimize title
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Optimize product title</DialogTitle>
          <DialogDescription>
            Removes wholesale keyword stuffing and suggests 3 conversion-ready title candidates.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-2.5">
            {result.output.candidates.map((c, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                className={`w-full rounded-lg border p-3 text-left text-sm transition-colors ${
                  selectedIndex === idx ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <Badge variant={selectedIndex === idx ? 'default' : 'secondary'}>
                    {STYLE_LABELS[c.style] ?? c.style}
                  </Badge>
                  {selectedIndex === idx && <CheckIcon className="size-4 text-primary" />}
                </div>
                <p className="font-medium">{c.title}</p>
                <p className="mt-1 text-xs text-muted-foreground">{c.rationale}</p>
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <SelectField control={form.control} name="tone" label="Tone" options={options(AI_TONES)} />
            <TextField
              control={form.control}
              name="targetKeywords"
              label="Target keywords"
              placeholder="Optional, e.g. merino wool hoodie, breathable travel layer"
            />
            <TextareaField
              control={form.control}
              name="instructions"
              label="Instructions"
              rows={2}
              placeholder="Optional, e.g. keep brand name at the front"
            />
          </div>
        )}

        <DialogFooter>
          {result ? (
            <>
              <Button type="button" variant="ghost" onClick={() => void generate()} disabled={run.isPending}>
                {run.isPending ? 'Generating…' : 'Try again'}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const chosen = result.output.candidates[selectedIndex] ?? result.output.candidates[0]
                  if (chosen) onUse(chosen.title)
                  close(true)
                }}
              >
                Use selected title
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void generate()} disabled={run.isPending}>
              <SparklesIcon />
              {run.isPending ? 'Optimizing…' : 'Generate titles'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const fullOptimizeInput = aiCapabilities['product.optimize_full'].input

export type FullOptimizationSelection = {
  title?: string
  slug?: string
  descriptionHtml?: string
  seo?: { title: string; description: string }
  classification?: { productType: string; tags: string[]; collections: string[] }
}

export function OptimizeFullProduct({
  productId,
  currentTitle,
  currentSlug,
  onApply,
}: {
  productId: string
  currentTitle: string
  currentSlug: string
  onApply: (patch: FullOptimizationSelection) => void
}) {
  const providers = useAiProviders('product.optimize_full')
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<{ id: string; output: AiOutput<'product.optimize_full'> } | null>(null)
  const [picks, setPicks] = useState({
    title: true,
    slug: true,
    description: true,
    seo: true,
    organization: true,
  })
  const form = useZodForm(fullOptimizeInput, { defaultValues: { tone: 'neutral', targetKeywords: '', instructions: '' } })
  const run = useMutation(orpc.admin.ai.run.mutationOptions())
  const feedback = useMutation(orpc.admin.ai.feedback.mutationOptions())

  if (providers.length === 0) return null

  const generate = form.handleSubmit(async (values) => {
    try {
      const res = await run.mutateAsync({
        capability: 'product.optimize_full',
        productId,
        input: {
          tone: values.tone,
          targetKeywords: values.targetKeywords?.trim() || undefined,
          instructions: values.instructions?.trim() || undefined,
        },
      })
      setResult({ id: res.id, output: res.output as AiOutput<'product.optimize_full'> })
      setPicks({ title: true, slug: true, description: true, seo: true, organization: true })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not optimize product')
    }
  })

  const close = (used: boolean) => {
    if (result) feedback.mutate({ id: result.id, feedback: used ? 'accepted' : 'rejected' })
    setResult(null)
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close(false))}>
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <SparklesIcon />
        AI Optimize All
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>AI full listing optimization &amp; compliance check</DialogTitle>
          <DialogDescription>
            Analyzes your product image and facts to upgrade title, URL, conversion copy, SEO, tags, and checks for
            trademark or prohibited claims.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1 text-sm">
            {result.output.complianceWarnings.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                <div className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                  <AlertTriangleIcon className="size-4" />
                  {result.output.complianceWarnings.length} compliance / IP risk(s) detected &amp; sanitized
                </div>
                <ul className="space-y-1 text-xs">
                  {result.output.complianceWarnings.map((w, idx) => (
                    <li key={idx}>
                      <strong>“{w.term}”</strong> ({w.category.replace('_', ' ')}): {w.reason}
                      {w.safeReplacement && (
                        <span className="text-muted-foreground"> → Replaced with “{w.safeReplacement}”</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={picks.title}
                onChange={(e) => setPicks((p) => ({ ...p, title: e.target.checked }))}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Title</div>
                <div className="text-xs line-through opacity-60">{currentTitle}</div>
                <div className="font-medium">{result.output.title}</div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={picks.seo}
                onChange={(e) => setPicks((p) => ({ ...p, seo: e.target.checked, slug: e.target.checked }))}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Search Engine Listing &amp; URL Handle</div>
                <div className="font-medium text-primary">{result.output.seo.title}</div>
                <div className="font-mono text-xs text-muted-foreground">
                  /products/{result.output.slug}{' '}
                  {currentSlug !== result.output.slug && <span className="opacity-60">(was /{currentSlug})</span>}
                </div>
                <div className="text-xs text-muted-foreground">{result.output.seo.description}</div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={picks.description}
                onChange={(e) => setPicks((p) => ({ ...p, description: e.target.checked }))}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Conversion Description</div>
                <div
                  className="text-xs [&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5"
                  dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(result.output.descriptionHtml) }}
                />
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={picks.organization}
                onChange={(e) => setPicks((p) => ({ ...p, organization: e.target.checked }))}
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="text-xs font-medium text-muted-foreground">Type, Tags &amp; Collections</div>
                <div className="flex flex-wrap gap-1.5">
                  {result.output.productType && <Badge variant="secondary">Type: {result.output.productType}</Badge>}
                  {result.output.tags.map((tag) => (
                    <Badge key={tag} variant="outline">
                      #{tag}
                    </Badge>
                  ))}
                  {result.output.collections.map((col) => (
                    <Badge key={col}>Collection: {col}</Badge>
                  ))}
                </div>
              </div>
            </label>
          </div>
        ) : (
          <div className="space-y-4">
            <SelectField control={form.control} name="tone" label="Brand tone" options={options(AI_TONES)} />
            <TextField
              control={form.control}
              name="targetKeywords"
              label="Target SEO keywords"
              placeholder="Optional, e.g. waterproof trail jacket, breathable hardshell"
            />
            <TextareaField
              control={form.control}
              name="instructions"
              label="Extra instructions"
              rows={2}
              placeholder="Optional, e.g. target US outdoor hikers, highlight 3-layer seam sealing"
            />
          </div>
        )}

        <DialogFooter>
          {result ? (
            <>
              <Button type="button" variant="ghost" onClick={() => void generate()} disabled={run.isPending}>
                {run.isPending ? 'Running…' : 'Regenerate'}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const out = result.output
                  onApply({
                    ...(picks.title && { title: out.title }),
                    ...(picks.slug && { slug: out.slug }),
                    ...(picks.description && { descriptionHtml: sanitizePreviewHtml(out.descriptionHtml) }),
                    ...(picks.seo && { seo: out.seo }),
                    ...(picks.organization && {
                      classification: {
                        productType: out.productType,
                        tags: out.tags,
                        collections: out.collections,
                      },
                    }),
                  })
                  close(true)
                }}
              >
                Apply selected to draft
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void generate()} disabled={run.isPending}>
              <SparklesIcon />
              {run.isPending ? 'Analyzing & optimizing…' : 'Run full optimization'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
