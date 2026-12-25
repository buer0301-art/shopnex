import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useWatch, type Control, type FieldErrors } from 'react-hook-form'
import { TextField, TextareaField } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { FieldGroup } from '@/components/ui/field'
import { slugifyPreview, type ProductEditorValues } from '../product-schema'

function stripHtml(html: string | null | undefined): string {
  if (!html) return ''
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function ProductSeoCard({
  control,
  errors,
  defaultExpanded = false,
  headerAction,
}: {
  control: Control<ProductEditorValues>
  errors?: FieldErrors<ProductEditorValues>
  defaultExpanded?: boolean
  headerAction?: ReactNode
}) {
  const { t } = useAdminLocale()
  const [expanded, setExpanded] = useState(defaultExpanded)

  const title = useWatch({ control, name: 'title' })
  const slug = useWatch({ control, name: 'slug' })
  const seoTitle = useWatch({ control, name: 'seo.title' })
  const seoDescription = useWatch({ control, name: 'seo.description' })
  const descriptionHtml = useWatch({ control, name: 'descriptionHtml' })

  const hasSeoError = Boolean(errors?.slug || errors?.seo?.title || errors?.seo?.description)
  const isOpen = expanded || hasSeoError

  const previewTitle = seoTitle?.trim() || title?.trim() || t('Product title')
  const previewSlug = slug?.trim() || slugifyPreview(title ?? '')
  const previewDescription =
    seoDescription?.trim() || stripHtml(descriptionHtml).slice(0, 160) || t('Add a description to preview how this product appears in search results.')

  return (
    <Card>
      <CardHeader>
        <CardTitle>Search engine listing</CardTitle>
        <CardDescription>How this product appears in search results and its URL.</CardDescription>
        <CardAction className="flex items-center gap-1.5">
          {headerAction}
          <Button type="button" variant="ghost" size="sm" onClick={() => setExpanded((prev) => !prev)}>
            {isOpen ? (
              <>
                Hide <ChevronUpIcon className="size-3.5" />
              </>
            ) : (
              <>
                Edit <ChevronDownIcon className="size-3.5" />
              </>
            )}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1 rounded-lg border bg-muted/30 p-3">
          <p className="truncate text-sm font-medium text-primary">{previewTitle}</p>
          <p className="truncate text-xs text-muted-foreground">/products/{previewSlug}</p>
          <p className="line-clamp-2 text-xs text-muted-foreground">{previewDescription}</p>
        </div>

        {isOpen && (
          <FieldGroup>
            <TextField
              control={control}
              name="slug"
              label="URL handle"
              autoComplete="off"
              placeholder={slugifyPreview(title ?? '')}
              description="Leave empty to generate automatically from the title."
            />
            <TextField
              control={control}
              name="seo.title"
              label="Page title"
              nullable
              target={60}
              placeholder={title || t('Product title')}
            />
            <TextareaField
              control={control}
              name="seo.description"
              label="Meta description"
              nullable
              target={160}
              rows={3}
            />
          </FieldGroup>
        )}
      </CardContent>
    </Card>
  )
}
