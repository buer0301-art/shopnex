// Bulk AI product optimization from the Products list selection bar: runs product.optimize_full across selected
// products, flags IP / compliance warnings, and lets staff review & commit the selected optimizations in one batch.
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangleIcon, SparklesIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { AiOutput } from '@shopnex/marketplace-sdk/ai'
import { sanitizePreviewHtml, useAiProviders } from '@/components/admin/ai-dialog'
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
import { client, orpc, type Outputs } from '@/lib/orpc'

type ListItem = Outputs['admin']['products']['list']['items'][number]

interface ItemDraft {
  productId: string
  originalTitle: string
  generationId: string
  output: AiOutput<'product.optimize_full'>
  selected: boolean
}

export function BulkOptimizeDialog({
  productIds,
  products,
  onDone,
}: {
  productIds: string[]
  products: ListItem[]
  onDone: () => void
}) {
  const providers = useAiProviders('product.optimize_full')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [drafts, setDrafts] = useState<ItemDraft[]>([])
  const [fields, setFields] = useState({
    title: true,
    description: true,
    seo: true,
    tags: true,
  })

  if (providers.length === 0 || productIds.length === 0) return null

  const runBatch = async () => {
    setRunning(true)
    setDrafts([])
    setProgress({ done: 0, total: productIds.length })
    const results: ItemDraft[] = []
    let failures = 0

    for (const id of productIds) {
      const item = products.find((p) => p.id === id)
      try {
        const res = await client.admin.ai.run({
          capability: 'product.optimize_full',
          productId: id,
          input: {},
        })
        results.push({
          productId: id,
          originalTitle: item?.title ?? id,
          generationId: res.id,
          output: res.output as AiOutput<'product.optimize_full'>,
          selected: true,
        })
        setDrafts([...results])
      } catch {
        failures += 1
      }
      setProgress((p) => ({ ...p, done: p.done + 1 }))
    }

    setRunning(false)
    if (failures > 0) {
      toast.error(`${String(failures)} product(s) could not be optimized`)
    }
  }

  const applyBatch = async () => {
    const chosen = drafts.filter((d) => d.selected)
    if (!chosen.length) return
    setSaving(true)
    let savedCount = 0
    for (const d of chosen) {
      try {
        await client.admin.products.update({
          id: d.productId,
          ...(fields.title && { title: d.output.title }),
          ...(fields.description && {
            descriptionHtml: sanitizePreviewHtml(d.output.descriptionHtml),
            description: null,
          }),
          ...(fields.seo && {
            seo: {
              title: d.output.seo.title,
              description: d.output.seo.description,
            },
          }),
          ...(fields.tags && {
            ...(d.output.productType && { productType: d.output.productType }),
            tags: d.output.tags,
          }),
        })
        void client.admin.ai.feedback({ id: d.generationId, feedback: 'accepted' }).catch(() => undefined)
        savedCount += 1
      } catch (error) {
        toast.error(
          `${d.originalTitle}: ${error instanceof Error ? error.message : 'Could not save'}`,
        )
      }
    }
    setSaving(false)
    if (savedCount > 0) {
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.key() })
      toast.success(`Optimized ${String(savedCount)} product(s)`)
      setOpen(false)
      setDrafts([])
      onDone()
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (running || saving) return
        setOpen(next)
        if (!next) setDrafts([])
      }}
    >
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <SparklesIcon />
        AI Optimize ({productIds.length})
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bulk AI product optimization ({productIds.length})</DialogTitle>
          <DialogDescription>
            Upgrades titles, SEO listings, conversion descriptions and checks for trademark / ad compliance risks.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-2.5 text-xs">
          <span className="font-medium text-muted-foreground">Fields to update:</span>
          {(
            [
              ['title', 'Title'],
              ['seo', 'SEO Title & Meta'],
              ['description', 'Description'],
              ['tags', 'Type & Tags'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={fields[key]}
                onChange={(e) => setFields((f) => ({ ...f, [key]: e.target.checked }))}
              />
              {label}
            </label>
          ))}
        </div>

        {running && (
          <div className="rounded-lg border p-4 text-center text-sm">
            Optimizing product {progress.done + 1} of {progress.total}…
          </div>
        )}

        {drafts.length > 0 && (
          <div className="max-h-[50vh] space-y-2.5 overflow-y-auto pr-1 text-sm">
            {drafts.map((item, idx) => (
              <label key={item.productId} className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={item.selected}
                  onChange={(e) =>
                    setDrafts((prev) =>
                      prev.map((d, i) => (i === idx ? { ...d, selected: e.target.checked } : d)),
                    )
                  }
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs line-through opacity-60">{item.originalTitle}</div>
                  <div className="font-medium">{item.output.title}</div>
                  <div className="text-xs text-muted-foreground">
                    SEO: {item.output.seo.title} — {item.output.seo.description}
                  </div>
                  {item.output.complianceWarnings.length > 0 && (
                    <div className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                      <AlertTriangleIcon className="size-3.5" />
                      Cleaned {item.output.complianceWarnings.length} risky term(s):{' '}
                      {item.output.complianceWarnings.map((w) => w.term).join(', ')}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {item.output.tags.slice(0, 5).map((tag) => (
                      <Badge key={tag} variant="outline" className="text-[11px]">
                        #{tag}
                      </Badge>
                    ))}
                  </div>
                </div>
              </label>
            ))}
          </div>
        )}

        <DialogFooter>
          {drafts.length > 0 && !running ? (
            <>
              <Button type="button" variant="ghost" onClick={() => void runBatch()} disabled={saving}>
                Regenerate
              </Button>
              <Button
                type="button"
                onClick={() => void applyBatch()}
                disabled={saving || !drafts.some((d) => d.selected)}
              >
                {saving ? 'Saving…' : `Save ${drafts.filter((d) => d.selected).length} product(s)`}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void runBatch()} disabled={running}>
              <SparklesIcon />
              {running ? `Generating (${progress.done}/${progress.total})…` : 'Generate optimizations'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
