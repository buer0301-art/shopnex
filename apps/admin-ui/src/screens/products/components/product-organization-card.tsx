import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckIcon, SearchIcon, XIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { Control } from 'react-hook-form'
import { CheckboxField, TagsField, TextField } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { FieldGroup } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import type { ProductEditorValues } from '../product-schema'

export function ProductOrganizationCard({
  control,
  selectedCollectionIds,
  onCollectionsChange,
  headerAction,
}: {
  control: Control<ProductEditorValues>
  selectedCollectionIds: string[]
  onCollectionsChange: (nextIds: string[]) => void
  headerAction?: ReactNode
}) {
  const { t } = useAdminLocale()
  const [collectionSearch, setCollectionSearch] = useState('')
  const collections = useQuery(orpc.admin.collections.list.queryOptions({ input: { limit: 100 } }))

  const collectionList = useMemo(() => collections.data ?? [], [collections.data])
  const selectedSet = useMemo(() => new Set(selectedCollectionIds), [selectedCollectionIds])

  const selectedCollections = useMemo(
    () => collectionList.filter((c) => selectedSet.has(c.id)),
    [collectionList, selectedSet],
  )

  const filteredCollections = useMemo(() => {
    const q = collectionSearch.trim().toLowerCase()
    if (!q) return collectionList
    return collectionList.filter(
      (c) => c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q),
    )
  }, [collectionList, collectionSearch])

  const toggleCollection = (id: string) => {
    if (selectedSet.has(id)) {
      onCollectionsChange(selectedCollectionIds.filter((existingId) => existingId !== id))
    } else {
      onCollectionsChange([...selectedCollectionIds, id])
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Organization</CardTitle>
        {headerAction && <CardAction>{headerAction}</CardAction>}
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <TextField
            control={control}
            name="vendor"
            label="Vendor"
            placeholder={t('e.g. Acme Co.')}
          />
          <TextField
            control={control}
            name="productType"
            label="Product type"
            placeholder={t('e.g. T-Shirts')}
          />
          <TagsField
            control={control}
            name="tags"
            label="Tags"
            description="Separate with commas"
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[13px] font-medium">{t('Collections')}</p>
              {selectedCollections.length > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t('{count} selected', { count: selectedCollections.length })}
                </span>
              )}
            </div>

            {selectedCollections.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedCollections.map((collection) => (
                  <Badge key={collection.id} variant="secondary" className="gap-1 pr-1">
                    {collection.title}
                    <button
                      type="button"
                      aria-label={t('Remove from {name}', { name: collection.title })}
                      className="rounded-full p-0.5 hover:bg-foreground/10"
                      onClick={() => toggleCollection(collection.id)}
                    >
                      <XIcon className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            {collections.isPending ? (
              <Skeleton className="h-20 w-full" />
            ) : collectionList.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('No collections yet.')}{' '}
                <Link to="/admin/collections/new" className="underline hover:text-foreground">
                  {t('Create collection')}
                </Link>
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                {collectionList.length > 5 && (
                  <div className="relative border-b">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={collectionSearch}
                      onChange={(e) => setCollectionSearch(e.target.value)}
                      placeholder={t('Filter collections…')}
                      className="h-8 rounded-none border-0 pl-8 text-xs shadow-none focus-visible:ring-0"
                    />
                  </div>
                )}
                <div className="max-h-36 overflow-y-auto p-1">
                  {filteredCollections.length === 0 ? (
                    <p className="px-2 py-2 text-xs text-muted-foreground">{t('No matching collections.')}</p>
                  ) : (
                    filteredCollections.map((collection) => {
                      const checked = selectedSet.has(collection.id)
                      return (
                        <button
                          key={collection.id}
                          type="button"
                          onClick={() => toggleCollection(collection.id)}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                            checked && 'bg-muted/70 font-medium',
                          )}
                        >
                          <span className="truncate">{collection.title}</span>
                          <span
                            className={cn(
                              'flex size-4 shrink-0 items-center justify-center rounded border',
                              checked
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-input bg-background',
                            )}
                          >
                            {checked && <CheckIcon className="size-3" />}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          <CheckboxField control={control} name="isGiftCard" label="This product is a gift card" />
        </FieldGroup>
      </CardContent>
    </Card>
  )
}
