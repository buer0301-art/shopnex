import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ImageIcon, SearchIcon, UploadIcon } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AiMediaStudioDialog } from '@/components/admin/ai-media-studio'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { client, orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'

export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/gif,image/webp,image/avif'
const PAGE_SIZE = 24

type MediaPickerDialogProps = {
  open: boolean
  value?: string
  onOpenChange: (open: boolean) => void
  onSelect: (url: string) => void
}

export function MediaPickerDialog({ open, value, onOpenChange, onSelect }: MediaPickerDialogProps) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)

  const { data, isPending, error } = useQuery({
    ...orpc.admin.files.list.queryOptions({ input: { limit: PAGE_SIZE, offset: page * PAGE_SIZE } }),
    enabled: open,
  })

  const items = useMemo(() => data?.items ?? [], [data?.items])
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.filename.toLowerCase().includes(q) || (item.alt ? item.alt.toLowerCase().includes(q) : false),
    )
  }, [items, search])

  const selectedUrl = picked ?? value ?? ''

  async function handleUpload(file: File | undefined) {
    if (!file) return
    setUploading(true)
    try {
      const saved = await client.admin.files.upload({ file })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.files.key() })
      setPage(0)
      setPicked(saved.url)
      toast.success(t('Image uploaded'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Upload failed'))
    } finally {
      setUploading(false)
    }
  }

  function handleConfirm() {
    if (!selectedUrl) return
    onSelect(selectedUrl)
    setPicked(null)
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setPicked(null)
          setSearch('')
        }
        onOpenChange(next)
      }}
    >
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>{t('Media library')}</DialogTitle>
          <DialogDescription>{t('Choose an image from your shop files or upload a new one.')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('Search files…')}
              className="pl-8"
            />
          </div>
          <AiMediaStudioDialog
            defaultTab="banner"
            onInsert={(url) => {
              setPage(0)
              setPicked(url)
              toast.success('AI banner ready — click Select image to apply')
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
          >
            <UploadIcon />
            {uploading ? t('Uploading…') : t('Upload image')}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_ACCEPT}
            hidden
            onChange={(e) => {
              void handleUpload(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {error ? (
            <p className="py-8 text-center text-sm text-destructive">{error.message}</p>
          ) : isPending ? (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {Array.from({ length: 8 }).map((_, idx) => (
                <Skeleton key={idx} className="aspect-square w-full rounded-md" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <ImageIcon className="size-8 opacity-50" />
              <p>{items.length === 0 ? t('No images uploaded yet.') : t('No matching images.')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {filtered.map((item) => {
                const isSelected = selectedUrl === item.url
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPicked(item.url)}
                    onDoubleClick={() => {
                      onSelect(item.url)
                      setPicked(null)
                      onOpenChange(false)
                    }}
                    className={cn(
                      'group relative overflow-hidden rounded-md border bg-muted text-left transition-shadow hover:border-primary/60',
                      isSelected && 'border-primary ring-2 ring-primary',
                    )}
                    title={item.filename}
                  >
                    <img
                      src={item.url}
                      alt={item.alt ?? item.filename}
                      loading="lazy"
                      className="aspect-square w-full object-cover"
                    />
                    {isSelected && (
                      <span className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
                        <CheckIcon className="size-3.5" />
                      </span>
                    )}
                    <span className="block truncate border-t bg-background/95 px-2 py-1 text-xs">{item.filename}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {totalPages > 1 && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  {t('Previous')}
                </Button>
                <span>
                  {page + 1} / {totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={page + 1 >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                >
                  {t('Next')}
                </Button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <DialogClose render={<Button variant="outline" type="button" />}>{t('Cancel')}</DialogClose>
            <Button type="button" disabled={!selectedUrl} onClick={handleConfirm}>
              {t('Select image')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
