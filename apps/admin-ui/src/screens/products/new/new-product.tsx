import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CustomFieldsFormCard } from '@/components/admin/custom-fields-card'
import { FormError, SelectField, setServerError, useZodForm } from '@/components/admin/form'
import { PageHeader } from '@/components/admin/page-header'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc } from '@/lib/orpc'
import { ProductBasicsCard } from '../components/product-basics-card'
import { ProductChannelsSelectCard } from '../components/product-channels-select-card'
import { ProductMediaCard } from '../components/product-media-card'
import { ProductOrganizationCard } from '../components/product-organization-card'
import { ProductPricingVariantsCard } from '../components/product-pricing-variants-card'
import { ProductSeoCard } from '../components/product-seo-card'
import {
  NEW_PRODUCT_STATUS_OPTIONS,
  areStringSetsEqual,
  createDefaultVariant,
  emptyProductFormValues,
  extractCustomFieldUpdates,
  productEditorSchema,
  validateOptionsAndVariants,
  type CustomFieldDefinition,
  type OptionDraft,
  type ProductImageItem,
  type VariantDraft,
} from '../product-schema'

const back = { to: '/admin/products', label: 'Products' } as const

export function NewProduct({ currency }: { currency: string }) {
  const definitions = useQuery(orpc.admin.customFields.list.queryOptions({ input: { resource: 'product' } }))

  if (definitions.isPending) {
    return (
      <div className="space-y-4">
        <PageHeader back={back} title="New product" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  return <NewProductForm currency={currency} definitions={definitions.data ?? []} />
}

function NewProductForm({
  currency,
  definitions,
}: {
  currency: string
  definitions: CustomFieldDefinition[]
}) {
  const { t } = useAdminLocale()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const addAnotherRef = useRef(false)

  const form = useZodForm(productEditorSchema, {
    defaultValues: emptyProductFormValues(definitions),
  })

  const [images, setImages] = useState<ProductImageItem[]>([])
  const [options, setOptions] = useState<OptionDraft[]>([])
  const [variants, setVariants] = useState<VariantDraft[]>([createDefaultVariant(null)])
  const [collectionIds, setCollectionIds] = useState<string[]>([])
  const [channelIds, setChannelIds] = useState<string[] | null>(null)
  const [variantsError, setVariantsError] = useState<string | null>(null)
  const [resetTick, setResetTick] = useState(0)

  const channels = useQuery(orpc.admin.channels.list.queryOptions())
  const createProduct = useMutation(orpc.admin.products.create.mutationOptions())
  const addToCollection = useMutation(orpc.admin.collections.addProduct.mutationOptions())
  const setPublications = useMutation(orpc.admin.products.setPublications.mutationOptions())

  const defaultChannelIds = (channels.data ?? []).filter((c) => c.autoPublish).map((c) => c.id)

  const hasExtraChanges =
    images.length > 0 ||
    options.length > 0 ||
    collectionIds.length > 0 ||
    (channelIds !== null && !areStringSetsEqual(channelIds, defaultChannelIds)) ||
    variants[0]?.priceCents !== null ||
    variants[0]?.compareAtPriceCents !== null ||
    Boolean(variants[0]?.sku) ||
    variants[0]?.inventoryQuantity !== null

  const isDirty = form.formState.isDirty || hasExtraChanges
  const isSubmitting = form.formState.isSubmitting

  const resetAll = () => {
    form.reset(emptyProductFormValues(definitions))
    setImages([])
    setOptions([])
    setVariants([createDefaultVariant(null)])
    setCollectionIds([])
    setChannelIds(null)
    setVariantsError(null)
    setResetTick((n) => n + 1)
  }

  const onSubmit = form.handleSubmit(async ({ descriptionHtml, customFields: drafts, ...values }) => {
    setVariantsError(null)

    const { error: variantValidationError, payload: variantsPayload } = validateOptionsAndVariants(options, variants)
    if (variantValidationError || !variantsPayload) {
      setVariantsError(variantValidationError ?? 'Invalid pricing or variants')
      toast.error(t(variantValidationError ?? 'Check pricing and variants'))
      return
    }

    const { error: cfError, updates: customFieldUpdates } = extractCustomFieldUpdates(definitions, drafts)
    if (cfError) {
      toast.error(cfError)
      return
    }

    try {
      const created = await createProduct.mutateAsync({
        ...values,
        descriptionHtml: descriptionHtml || null,
        images: images.length ? images.map(({ url, alt }) => ({ url, alt })) : undefined,
        options: variantsPayload.options,
        variants: variantsPayload.variants,
        ...(Object.keys(customFieldUpdates).length > 0 && { customFields: customFieldUpdates }),
      })

      const followUps: Promise<unknown>[] = []
      for (const collectionId of collectionIds) {
        followUps.push(addToCollection.mutateAsync({ id: collectionId, productId: created.id }))
      }
      if (channelIds !== null && !areStringSetsEqual(channelIds, defaultChannelIds)) {
        followUps.push(
          setPublications.mutateAsync({
            id: created.id,
            publications: channelIds.map((channelId) => ({ channelId })),
          }),
        )
      }
      if (followUps.length > 0) {
        const results = await Promise.allSettled(followUps)
        if (results.some((r) => r.status === 'rejected')) {
          toast.warning(t('Product created, but some collections or sales channels could not be saved.'))
        }
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.admin.products.key() }),
        ...(collectionIds.length > 0
          ? [queryClient.invalidateQueries({ queryKey: orpc.admin.collections.key() })]
          : []),
      ])

      toast.success(t('Product created'))

      if (addAnotherRef.current) {
        addAnotherRef.current = false
        resetAll()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      } else {
        await navigate({ to: '/admin/products/$id', params: { id: created.id } })
      }
    } catch (error) {
      addAnotherRef.current = false
      if (error instanceof Error && /\bSKU\b/i.test(error.message)) {
        setVariantsError(error.message)
        toast.error(error.message)
      } else {
        setServerError(form, error, { CONFLICT: 'slug' })
      }
    }
  })

  // Cmd/Ctrl + S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!isSubmitting) {
          addAnotherRef.current = false
          void onSubmit()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isSubmitting, onSubmit])

  const submitNormal = () => {
    addAnotherRef.current = false
    void onSubmit()
  }

  const submitAndAddAnother = () => {
    addAnotherRef.current = true
    void onSubmit()
  }

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        back={back}
        title="New product"
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={submitAndAddAnother}
            >
              Save & add another
            </Button>
            <Button
              data-ph-capture="create-product"
              type="button"
              disabled={isSubmitting}
              onClick={submitNormal}
            >
              {isSubmitting ? 'Creating…' : 'Create product'}
            </Button>
          </div>
        }
      />

      <form key={resetTick} onSubmit={onSubmit} noValidate className="space-y-6">
        <UnsavedBar
          dirty={isDirty}
          saving={isSubmitting}
          onDiscard={resetAll}
          onSave={submitNormal}
          capture="create-product"
          message="New product"
          saveLabel="Create product"
          savingLabel="Creating…"
        />
        <FormError form={form} />

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <ProductBasicsCard control={form.control} autoFocusTitle />

            <ProductMediaCard images={images} onChange={setImages} />

            <ProductPricingVariantsCard
              options={options}
              variants={variants}
              images={images}
              currency={currency}
              error={variantsError}
              onChange={(nextOptions, nextVariants) => {
                setOptions(nextOptions)
                setVariants(nextVariants)
                if (variantsError) setVariantsError(null)
              }}
              onAddProductImage={(img) => {
                setImages((prev) => (prev.some((p) => p.url === img.url) ? prev : [...prev, img]))
              }}
            />
          </div>

          <div className="min-w-0 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>{t('Status')}</CardTitle>
              </CardHeader>
              <CardContent>
                <SelectField
                  control={form.control}
                  name="status"
                  label="Status"
                  options={NEW_PRODUCT_STATUS_OPTIONS}
                  description="Only active products are visible on storefronts."
                />
              </CardContent>
            </Card>

            <ProductChannelsSelectCard selectedIds={channelIds} onChange={setChannelIds} />

            <ProductOrganizationCard
              control={form.control}
              selectedCollectionIds={collectionIds}
              onCollectionsChange={setCollectionIds}
            />

            <CustomFieldsFormCard resource="product" control={form.control} />

            <ProductSeoCard control={form.control} errors={form.formState.errors} defaultExpanded={false} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <Button variant="ghost" render={<Link to="/admin/products" />}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={submitAndAddAnother}
          >
            Save & add another
          </Button>
          <Button
            data-ph-capture="create-product"
            type="submit"
            disabled={isSubmitting}
            onClick={() => {
              addAnotherRef.current = false
            }}
          >
            {isSubmitting ? 'Creating…' : 'Create product'}
          </Button>
        </div>
      </form>
    </div>
  )
}
