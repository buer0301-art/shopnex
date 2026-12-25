import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useId, type ReactNode } from 'react'
import { useController, type Control } from 'react-hook-form'
import { RichTextEditor } from '@/components/admin/rich-text-editor'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { ProductEditorValues } from '../product-schema'

export function ProductBasicsCard({
  control,
  titleAction,
  descriptionAction,
  autoFocusTitle,
}: {
  control: Control<ProductEditorValues>
  titleAction?: ReactNode
  descriptionAction?: ReactNode
  autoFocusTitle?: boolean
}) {
  const { t } = useAdminLocale()
  const titleId = useId()
  const descriptionId = useId()
  const title = useController({ control, name: 'title' })
  const description = useController({ control, name: 'descriptionHtml' })

  return (
    <Card>
      <CardContent>
        <FieldGroup>
          <Field data-invalid={!!title.fieldState.error || undefined}>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor={titleId}>
                {t('Title')}
                <span aria-hidden="true" className="text-destructive">
                  {' '}
                  *
                </span>
              </FieldLabel>
              {titleAction}
            </div>
            <Input
              {...title.field}
              id={titleId}
              value={title.field.value ?? ''}
              required
              autoComplete="off"
              autoFocus={autoFocusTitle}
              aria-invalid={!!title.fieldState.error}
              placeholder={t('e.g. Organic Cotton T-Shirt')}
            />
            {title.fieldState.error && <FieldError>{title.fieldState.error.message}</FieldError>}
          </Field>
          <Field>
            <FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
            <RichTextEditor
              id={descriptionId}
              value={description.field.value ?? ''}
              onChange={description.field.onChange}
              invalid={!!description.fieldState.error}
              actions={descriptionAction}
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}
