import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  FolderOpenIcon,
  ImageIcon,
  PencilIcon,
  SparklesIcon,
  StarIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { AiMediaStudioDialog } from '@/components/admin/ai-media-studio'
import { IMAGE_ACCEPT, MediaPickerDialog } from '@/components/admin/media-picker-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { client, orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import { MAX_PRODUCT_IMAGES, type ProductImageItem } from '../product-schema'

export function ProductMediaCard({
  images,
  onChange,
  busy = false,
  productId,
  headerAction,
}: {
  images: ProductImageItem[]
  onChange: (next: ProductImageItem[]) => void | Promise<void>
  busy?: boolean
  productId?: string
  headerAction?: ReactNode
}) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [editingAltIndex, setEditingAltIndex] = useState<number | null>(null)
  const [altDraft, setAltDraft] = useState('')

  const remaining = MAX_PRODUCT_IMAGES - images.length
  const disabled = busy || uploading > 0

  const commit = async (next: ProductImageItem[]) => {
    await onChange(next)
  }

  const uploadFiles = async (files: File[]) => {
    const valid = files.filter((f) => f.type.startsWith('image/'))
    if (!valid.length) return
    if (remaining <= 0) {
      toast.error(t('You can add up to {max} images per product.', { max: MAX_PRODUCT_IMAGES }))
      return
    }
    const batch = valid.slice(0, remaining)
    if (batch.length < valid.length) {
      toast.info(t('Only the first {count} images were uploaded (limit {max}).', { count: batch.length, max: MAX_PRODUCT_IMAGES }))
    }

    setUploading(batch.length)
    const uploaded: ProductImageItem[] = []
    for (const file of batch) {
      try {
        const saved = await client.admin.files.upload({ file })
        uploaded.push({ url: saved.url, alt: saved.alt })
      } catch (error) {
        toast.error(`${file.name}: ${error instanceof Error ? error.message : t('Upload failed')}`)
      }
      setUploading((n) => n - 1)
    }
    if (!uploaded.length) return
    await queryClient.invalidateQueries({ queryKey: orpc.admin.files.key() })
    await commit([...images, ...uploaded])
    toast.success(
      uploaded.length === 1
        ? t('Image added')
        : t('{count} images added', { count: uploaded.length }),
    )
  }

  const handleSelectFromLibrary = async (url: string) => {
    if (images.some((img) => img.url === url)) {
      toast.info(t('This image is already added.'))
      return
    }
    if (remaining <= 0) {
      toast.error(t('You can add up to {max} images per product.', { max: MAX_PRODUCT_IMAGES }))
      return
    }
    await commit([...images, { url, alt: null }])
  }

  const moveImage = async (from: number, to: number) => {
    if (to < 0 || to >= images.length || from === to) return
    const next = [...images]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    await commit(next)
  }

  const removeImage = async (index: number) => {
    await commit(images.filter((_, i) => i !== index))
  }

  const openAltDialog = (index: number) => {
    setEditingAltIndex(index)
    setAltDraft(images[index]?.alt ?? '')
  }

  const saveAlt = async () => {
    if (editingAltIndex === null) return
    const next = images.map((img, i) => (i === editingAltIndex ? { ...img, alt: altDraft.trim() || null } : img))
    setEditingAltIndex(null)
    await commit(next)
  }

  return (
    <Card
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void uploadFiles([...e.dataTransfer.files])
      }}
      className={cn('transition-shadow', dragging && 'ring-2 ring-primary')}
    >
      <CardHeader>
        <CardTitle>
          Media
          {images.length > 0 && (
            <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
              {images.length}/{MAX_PRODUCT_IMAGES}
            </span>
          )}
        </CardTitle>
        <CardAction className="flex flex-wrap gap-2">
          {headerAction}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || remaining <= 0}
            onClick={() => setPickerOpen(true)}
          >
            <FolderOpenIcon />
            From library
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || remaining <= 0}
            onClick={() => inputRef.current?.click()}
          >
            <UploadIcon />
            {uploading ? t('Uploading {count}…', { count: uploading }) : t('Upload images')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              void uploadFiles([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        {images.length > 0 ? (
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            {images.map((img, i) => (
              <div
                key={img.id ?? `${img.url}-${i}`}
                className={cn(
                  'group relative overflow-hidden rounded-lg border bg-muted',
                  i === 0 && 'col-span-2 row-span-2',
                )}
              >
                <img
                  src={img.url}
                  alt={img.alt ?? ''}
                  referrerPolicy="no-referrer"
                  className="aspect-square size-full object-cover"
                />
                {i === 0 && (
                  <Badge variant="secondary" className="absolute top-2 left-2 bg-background/85 backdrop-blur-xs">
                    Cover
                  </Badge>
                )}
                <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <AiMediaStudioDialog
                    sourceImageUrl={img.url}
                    productId={productId}
                    trigger={
                      <Button
                        type="button"
                        variant="secondary"
                        size="icon"
                        aria-label="AI Retouch & Translate"
                        title="AI Retouch, Scene & Image Translation"
                        disabled={disabled}
                        className="size-7 shadow-sm"
                      >
                        <SparklesIcon className="size-3.5" />
                      </Button>
                    }
                    onInsert={async (newUrl) => {
                      await handleSelectFromLibrary(newUrl)
                      toast.success('AI image added to product')
                    }}
                    onReplace={async (newUrl) => {
                      const next = images.map((item, idx) => (idx === i ? { ...item, url: newUrl } : item))
                      await commit(next)
                      toast.success('Product image replaced with AI version')
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    aria-label={t('Edit alt text')}
                    title={t('Edit alt text')}
                    disabled={disabled}
                    onClick={() => openAltDialog(i)}
                    className="size-7 shadow-sm"
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    aria-label={t('Remove image')}
                    title={t('Remove image')}
                    disabled={disabled}
                    onClick={() => void removeImage(i)}
                    className="size-7 shadow-sm"
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
                {images.length > 1 && (
                  <div className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <div className="flex items-center gap-1">
                      {i > 0 && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon"
                          aria-label={t('Move left')}
                          title={t('Move left')}
                          disabled={disabled}
                          onClick={() => void moveImage(i, i - 1)}
                          className="size-6 shadow-sm"
                        >
                          <ArrowLeftIcon className="size-3" />
                        </Button>
                      )}
                      {i < images.length - 1 && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon"
                          aria-label={t('Move right')}
                          title={t('Move right')}
                          disabled={disabled}
                          onClick={() => void moveImage(i, i + 1)}
                          className="size-6 shadow-sm"
                        >
                          <ArrowRightIcon className="size-3" />
                        </Button>
                      )}
                    </div>
                    {i > 0 && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        disabled={disabled}
                        onClick={() => void moveImage(i, 0)}
                        className="h-6 gap-1 px-1.5 text-[11px] shadow-sm"
                      >
                        <StarIcon className="size-3" />
                        Set as cover
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center transition-colors hover:border-foreground/30 hover:bg-muted/40"
          >
            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <ImageIcon className="size-5" />
            </span>
            <span className="text-sm font-medium">{t('Drop images here or click to upload')}</span>
            <span className="text-xs text-muted-foreground">
              {t('Supports JPEG, PNG, WebP, GIF and AVIF. The first image is used as the cover.')}
            </span>
          </button>
        )}
      </CardContent>

      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(url) => void handleSelectFromLibrary(url)}
      />

      <Dialog open={editingAltIndex !== null} onOpenChange={(open) => !open && setEditingAltIndex(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit alt text</DialogTitle>
            <DialogDescription>
              Describe this image for screen readers and search engines.
            </DialogDescription>
          </DialogHeader>
          {editingAltIndex !== null && images[editingAltIndex] && (
            <div className="space-y-4">
              <img
                src={images[editingAltIndex]!.url}
                alt={altDraft}
                referrerPolicy="no-referrer"
                className="mx-auto max-h-48 rounded-md border object-contain"
              />
              <Field>
                <FieldLabel htmlFor="media-alt-input">Alt text</FieldLabel>
                <Input
                  id="media-alt-input"
                  value={altDraft}
                  maxLength={300}
                  placeholder={t('e.g. Front view of white cotton t-shirt')}
                  onChange={(e) => setAltDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void saveAlt()
                    }
                  }}
                />
                <FieldDescription>{t('{count} / 300 characters', { count: altDraft.length })}</FieldDescription>
              </Field>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditingAltIndex(null)}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void saveAlt()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
