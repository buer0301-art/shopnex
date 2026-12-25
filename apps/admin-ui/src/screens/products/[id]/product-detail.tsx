import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CopyIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CustomFieldsFormCard } from '@/components/admin/custom-fields-card'
import { FormError, SelectField, setServerError, useZodForm } from '@/components/admin/form'
import { PageHeader } from '@/components/admin/page-header'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { LoadError } from '@/components/not-found'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc } from '@/lib/orpc'
import { ProductBasicsCard } from '../components/product-basics-card'
import { ProductMediaCard } from '../components/product-media-card'
import { ProductOrganizationCard } from '../components/product-organization-card'
import { ProductPricingVariantsCard } from '../components/product-pricing-variants-card'
import { ProductSeoCard } from '../components/product-seo-card'
import {
  PRODUCT_STATUS_OPTIONS,
  areStringSetsEqual,
  areVariantsStateEqual,
  extractCustomFieldUpdates,
  isVariantEqual,
  productEditorSchema,
  productToFormValues,
  productToOptionsDraft,
  productToVariantsDraft,
  sameOptionStructure,
  validateOptionsAndVariants,
  type CustomFieldDefinition,
  type OptionDraft,
  type Product,
  type ProductImageItem,
  type VariantDraft,
} from '../product-schema'
import {
  GenerateClassification,
  GenerateDescription,
  GenerateImageAlt,
  GenerateSeo,
  GenerateTitle,
  OptimizeFullProduct,
} from './ai-generate'
import { ProductChannelsCard } from './channels-card'

export type { Product }

const back = { to: '/admin/products', label: 'Products' } as const

export function ProductDetail({ id, currency }: { id: string; currency: string }) {
  const product = useQuery(orpc.admin.products.get.queryOptions({ input: { id } }))
  // Needed for the form's defaults, so the editor waits for it
  const definitions = useQuery(orpc.admin.customFields.list.queryOptions({ input: { resource: 'product' } }))

  if (product.isPending || definitions.isPending) {
    return (
      <div className="space-y-4">
        <PageHeader back={back} title={<Skeleton className="h-8 w-64" />} />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }
  if (product.error) return <LoadError error={product.error} noun="Product" back={back} />

  // key: fresh form defaults if another product loads into this view
  return (
    <ProductEditor
      key={product.data.id}
      product={product.data}
      definitions={definitions.data ?? []}
      currency={currency}
    />
  )
}

function ProductEditor({
  product,
  definitions,
  currency,
}: {
  product: Product
  definitions: CustomFieldDefinition[]
  currency: string
}) {
  const { t } = useAdminLocale()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const productKey = orpc.admin.products.get.queryKey({ input: { id: product.id } })

  const form = useZodForm(productEditorSchema, { defaultValues: productToFormValues(product, definitions) })
  const collectionsQuery = useQuery(orpc.admin.collections.list.queryOptions({ input: { limit: 100 } }))

  const updateProduct = useMutation(orpc.admin.products.update.mutationOptions())
  const setVariantsMutation = useMutation(orpc.admin.products.setVariants.mutationOptions())
  const updateVariantMutation = useMutation(orpc.admin.products.updateVariant.mutationOptions())
  const createProduct = useMutation(orpc.admin.products.create.mutationOptions())
  const addToCollection = useMutation(orpc.admin.collections.addProduct.mutationOptions())
  const removeFromCollection = useMutation(orpc.admin.collections.removeProduct.mutationOptions())

  // Pricing & variants local draft (committed on Save, reverted on Discard)
  const [savedOptions, setSavedOptions] = useState<OptionDraft[]>(() => productToOptionsDraft(product))
  const [savedVariants, setSavedVariants] = useState<VariantDraft[]>(() => productToVariantsDraft(product))
  const [options, setOptions] = useState<OptionDraft[]>(savedOptions)
  const [variants, setVariants] = useState<VariantDraft[]>(savedVariants)
  const [variantsError, setVariantsError] = useState<string | null>(null)
  const [savingAll, setSavingAll] = useState(false)
  const [savingMedia, setSavingMedia] = useState(false)

  // Collection memberships: derive baseline IDs from product.collectionSlugs once collections load
  const savedCollectionIds = useMemo(() => {
    const list = collectionsQuery.data ?? []
    const slugSet = new Set(product.collectionSlugs)
    return list.filter((c) => slugSet.has(c.slug)).map((c) => c.id)
  }, [collectionsQuery.data, product.collectionSlugs])
  const [draftCollectionIds, setDraftCollectionIds] = useState<string[] | null>(null)
  const activeCollectionIds = draftCollectionIds ?? savedCollectionIds

  const variantsDirty = !areVariantsStateEqual(options, variants, savedOptions, savedVariants)
  const collectionsDirty =
    draftCollectionIds !== null && !areStringSetsEqual(draftCollectionIds, savedCollectionIds)
  const { isDirty: formDirty, isSubmitting, dirtyFields } = form.formState
  const isDirty = formDirty || variantsDirty || collectionsDirty
  const busy = isSubmitting || savingAll

  const syncVariantsFromProduct = useCallback((fresh: Product) => {
    const nextOptions = productToOptionsDraft(fresh)
    const nextVariants = productToVariantsDraft(fresh)
    setSavedOptions(nextOptions)
    setSavedVariants(nextVariants)
    setOptions(nextOptions)
    setVariants(nextVariants)
    setVariantsError(null)
  }, [])

  const handleDiscard = () => {
    form.reset()
    setOptions(savedOptions)
    setVariants(savedVariants)
    setDraftCollectionIds(null)
    setVariantsError(null)
  }

  // Media saves right away (like Shopify's media) so AI alt-text and storefront thumbnails stay in sync
  const saveImages = async (nextImages: ProductImageItem[]) => {
    setSavingMedia(true)
    try {
      const saved = await updateProduct.mutateAsync({
        id: product.id,
        images: nextImages.map(({ url, alt }) => ({ url, alt })),
      })
      queryClient.setQueryData(productKey, saved)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not save images'))
    } finally {
      setSavingMedia(false)
    }
  }

  const applyClassification = (suggestion: { productType: string; tags: string[]; collections: string[] }) => {
    if (suggestion.productType) form.setValue('productType', suggestion.productType, { shouldDirty: true })
    const tags = form.getValues('tags') ?? []
    form.setValue('tags', [...new Set([...tags, ...suggestion.tags])], { shouldDirty: true })

    if (suggestion.collections.length && collectionsQuery.data) {
      const matchedIds = suggestion.collections
        .map((handle) => collectionsQuery.data.find((c) => c.slug === handle)?.id)
        .filter((id): id is string => Boolean(id))
      if (matchedIds.length) {
        setDraftCollectionIds([...new Set([...activeCollectionIds, ...matchedIds])])
      }
    }
  }

  const handleDuplicate = async () => {
    try {
      const duplicated = await createProduct.mutateAsync({
        title: `${product.title} (${t('Copy')})`,
        status: 'draft',
        descriptionHtml: product.descriptionHtml,
        vendor: product.vendor,
        productType: product.productType,
        isGiftCard: product.isGiftCard,
        tags: product.tags,
        images: product.images.map(({ url, alt }) => ({ url, alt })),
        options: product.options.map((o) => ({ name: o.name, values: o.values })),
        variants: product.variants.map((v) => ({
          options: product.options.length ? v.options : undefined,
          priceCents: v.priceCents,
          compareAtPriceCents: v.compareAtPriceCents,
          // Omit SKU on duplicate to avoid uniqueness conflicts
          sku: null,
          inventoryQuantity: v.inventoryQuantity,
          imageUrl: v.imageUrl,
        })),
        ...(Object.keys(product.customFields).length > 0 && { customFields: product.customFields }),
      })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() })
      toast.success(t('Product duplicated as draft'))
      await navigate({ to: '/admin/products/$id', params: { id: duplicated.id } })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not duplicate product'))
    }
  }

  const onSubmit = form.handleSubmit(async ({ descriptionHtml, customFields: drafts, ...values }) => {
    setVariantsError(null)

    let validatedVariants: ReturnType<typeof validateOptionsAndVariants>['payload']
    if (variantsDirty) {
      const result = validateOptionsAndVariants(options, variants)
      if (result.error || !result.payload) {
        setVariantsError(result.error ?? 'Invalid pricing or variants')
        toast.error(t(result.error ?? 'Check pricing and variants'))
        return
      }
      validatedVariants = result.payload
    }

    const { error: cfError, updates: customFieldUpdates } = extractCustomFieldUpdates(
      definitions,
      drafts,
      dirtyFields.customFields,
    )
    if (cfError) return void toast.error(cfError)

    setSavingAll(true)
    try {
      let latest: Product = product

      // 1. Update core product fields when the form changed
      if (formDirty) {
        latest = await updateProduct.mutateAsync({
          id: product.id,
          ...values,
          ...(Object.keys(customFieldUpdates).length > 0 && { customFields: customFieldUpdates }),
          // Only replace the stored description when the rich-text field was edited.
          ...(dirtyFields.descriptionHtml && { descriptionHtml: descriptionHtml || null, description: null }),
        })
      }

      // 2. Update pricing / variants when changed
      if (variantsDirty && validatedVariants) {
        if (sameOptionStructure(options, savedOptions, variants, savedVariants)) {
          // Same structure: patch individual changed variants so inventory.updated webhooks fire accurately
          for (let i = 0; i < variants.length; i++) {
            const next = variants[i]!
            const prev = savedVariants[i]!
            if (!isVariantEqual(next, prev) && next.id) {
              const payload = validatedVariants.variants[i]!
              await updateVariantMutation.mutateAsync({
                variantId: next.id,
                priceCents: payload.priceCents,
                compareAtPriceCents: payload.compareAtPriceCents,
                sku: payload.sku,
                inventoryQuantity: payload.inventoryQuantity,
                imageUrl: payload.imageUrl,
              })
            }
          }
          latest = await queryClient.fetchQuery(orpc.admin.products.get.queryOptions({ input: { id: product.id } }))
        } else {
          latest = await setVariantsMutation.mutateAsync({
            id: product.id,
            options: validatedVariants.options,
            variants: validatedVariants.variants,
          })
        }
      }

      // 3. Sync collection memberships when changed
      if (collectionsDirty && draftCollectionIds) {
        const toAdd = draftCollectionIds.filter((id) => !savedCollectionIds.includes(id))
        const toRemove = savedCollectionIds.filter((id) => !draftCollectionIds.includes(id))
        await Promise.all([
          ...toAdd.map((id) => addToCollection.mutateAsync({ id, productId: product.id })),
          ...toRemove.map((id) => removeFromCollection.mutateAsync({ id, productId: product.id })),
        ])
        latest = await queryClient.fetchQuery(orpc.admin.products.get.queryOptions({ input: { id: product.id } }))
        await queryClient.invalidateQueries({ queryKey: orpc.admin.collections.key() })
      }

      queryClient.setQueryData(productKey, latest)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() })
      form.reset(productToFormValues(latest, definitions))
      syncVariantsFromProduct(latest)
      setDraftCollectionIds(null)
      toast.success('Product saved')
    } catch (error) {
      if (error instanceof Error && /\bSKU\b/i.test(error.message)) {
        setVariantsError(error.message)
        toast.error(error.message)
      } else {
        setServerError(form, error, { CONFLICT: 'slug' })
      }
    } finally {
      setSavingAll(false)
    }
  })

  // Cmd/Ctrl + S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (isDirty && !busy) void onSubmit()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isDirty, busy, onSubmit])

  const hasCustomSeo = Boolean(product.seoTitle || product.seoDescription)

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        back={back}
        title={
          <span className="flex items-center gap-3">
            {product.title}
            <Badge variant={product.status === 'active' ? 'default' : 'secondary'} className="capitalize">
              {t(product.status === 'active' ? 'Active' : product.status === 'draft' ? 'Draft' : 'Archived')}
            </Badge>
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            <OptimizeFullProduct
              productId={product.id}
              currentTitle={form.watch('title') || product.title}
              currentSlug={form.watch('slug') || product.slug}
              onApply={(patch) => {
                if (patch.title) form.setValue('title', patch.title, { shouldDirty: true })
                if (patch.slug) form.setValue('slug', patch.slug, { shouldDirty: true })
                if (patch.descriptionHtml) form.setValue('descriptionHtml', patch.descriptionHtml, { shouldDirty: true })
                if (patch.seo) {
                  form.setValue('seo.title', patch.seo.title, { shouldDirty: true })
                  form.setValue('seo.description', patch.seo.description, { shouldDirty: true })
                }
                if (patch.classification) applyClassification(patch.classification)
                toast.success('AI optimizations applied to draft — review and click Save')
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={createProduct.isPending}
              onClick={() => void handleDuplicate()}
            >
              <CopyIcon />
              {createProduct.isPending ? 'Duplicating…' : 'Duplicate'}
            </Button>
          </div>
        }
      />

      <form onSubmit={onSubmit} noValidate className="space-y-6">
        <UnsavedBar dirty={isDirty} saving={busy} onDiscard={handleDiscard} capture="save-product" />
        <FormError form={form} />

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <ProductBasicsCard
              control={form.control}
              titleAction={
                <GenerateTitle
                  productId={product.id}
                  onUse={(nextTitle) => form.setValue('title', nextTitle, { shouldDirty: true })}
                />
              }
              descriptionAction={
                <GenerateDescription
                  productId={product.id}
                  onUse={(html) => form.setValue('descriptionHtml', html, { shouldDirty: true })}
                />
              }
            />

            <ProductMediaCard
              productId={product.id}
              images={product.images}
              busy={savingMedia}
              onChange={saveImages}
              headerAction={
                <GenerateImageAlt
                  productId={product.id}
                  images={product.images}
                  onUse={async (alts) => {
                    const current = (queryClient.getQueryData<Product>(productKey) ?? product).images
                    const next = current.map((image, position) => ({
                      url: image.url,
                      alt: alts.find((a) => a.position === position)?.alt ?? image.alt,
                    }))
                    await saveImages(next)
                    toast.success(
                      alts.length === 1 ? 'Alt text saved' : `Alt text saved for ${alts.length} images`,
                    )
                  }}
                />
              }
            />

            <ProductPricingVariantsCard
              options={options}
              variants={variants}
              images={product.images}
              currency={currency}
              error={variantsError}
              onChange={(nextOptions, nextVariants) => {
                setOptions(nextOptions)
                setVariants(nextVariants)
                if (variantsError) setVariantsError(null)
              }}
              onAddProductImage={async (image) => {
                const current = (queryClient.getQueryData<Product>(productKey) ?? product).images
                await saveImages([...current, image])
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
                  options={PRODUCT_STATUS_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
                  description="Only active products are visible on storefronts."
                />
              </CardContent>
            </Card>

            <ProductChannelsCard productId={product.id} />

            <ProductOrganizationCard
              control={form.control}
              selectedCollectionIds={activeCollectionIds}
              onCollectionsChange={setDraftCollectionIds}
              headerAction={
                <GenerateClassification
                  productId={product.id}
                  onUse={applyClassification}
                />
              }
            />

            <CustomFieldsFormCard resource="product" control={form.control} />

            <ProductSeoCard
              control={form.control}
              errors={form.formState.errors}
              defaultExpanded={hasCustomSeo}
              headerAction={
                <GenerateSeo
                  productId={product.id}
                  onUse={(seo) => {
                    form.setValue('seo.title', seo.title, { shouldDirty: true })
                    form.setValue('seo.description', seo.description, { shouldDirty: true })
                  }}
                />
              }
            />
          </div>
        </div>
      </form>
    </div>
  )
}
