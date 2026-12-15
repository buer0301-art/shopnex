import { useAdminLocale } from '@shopnex/admin-i18n/react'
import type { ThemeDefinition } from '@shopnex/storefront-sdk/theme'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { previewPageOptions, type PreviewCatalog } from './preview-pages'

type Props = {
  definition: ThemeDefinition | null
  catalog: PreviewCatalog
  value: string
  targetHandle?: string | null
  onChange: (value: string) => void
  onTargetChange?: (handle: string) => void
  className?: string
}

export function PreviewPageSelect({
  definition,
  catalog,
  value,
  targetHandle,
  onChange,
  onTargetChange,
  className,
}: Props) {
  const { t } = useAdminLocale()
  const options = previewPageOptions(definition, catalog).map((option) => ({
    ...option,
    label: t(option.label),
  }))

  const targets =
    value === 'product'
      ? catalog.products
      : value === 'collection'
        ? catalog.collections
        : value === 'page'
          ? catalog.pages
          : []
  const activeTarget =
    targets.find((item) => item.handle === targetHandle)?.handle ?? targets[0]?.handle ?? ''

  return (
    <div className={className ? `space-y-2 ${className}` : 'space-y-2'}>
      <Select items={options} value={value} onValueChange={(next) => next != null && onChange(String(next))}>
        <SelectTrigger className="w-full" aria-label={t('Preview page')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {onTargetChange && targets.length > 1 && (
        <Select
          items={targets.map((item) => ({ value: item.handle, label: item.title }))}
          value={activeTarget}
          onValueChange={(next) => next != null && onTargetChange(String(next))}
        >
          <SelectTrigger className="w-full" aria-label={t('Preview item')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {targets.map((item) => (
              <SelectItem key={item.handle} value={item.handle}>
                {item.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}
