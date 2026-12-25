import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQueryClient } from '@tanstack/react-query'
import {
  ImageIcon,
  ImagePlusIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { REQUIRED_MARK } from '@/components/admin/form'
import { IMAGE_ACCEPT } from '@/components/admin/media-picker-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { formatMinorInput, toMinor } from '@/lib/money'
import { client, orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import {
  MAX_PRODUCT_OPTIONS,
  MAX_PRODUCT_VARIANTS,
  combinationsOf,
  createDefaultVariant,
  syncVariantsWithOptions,
  variantKeyOf,
  type OptionDraft,
  type ProductImageItem,
  type VariantDraft,
} from '../product-schema'

const OPTION_PRESETS = ['Size', 'Color', 'Material', 'Style'] as const

function InlineMoneyInput({
  value,
  onChange,
  currency,
  id,
  placeholder,
  ariaLabel,
  compact = false,
  invalid = false,
}: {
  value: number | null
  onChange: (cents: number | null) => void
  currency: string
  id?: string
  placeholder?: string
  ariaLabel?: string
  compact?: boolean
  invalid?: boolean
}) {
  const formatted = formatMinorInput(value, currency)
  const [text, setText] = useState(formatted)

  useEffect(() => {
    setText((current) => {
      const parsed = toMinor(current, currency)
      if (parsed === value) return current
      return formatted
    })
  }, [value, formatted, currency])

  return (
    <div className="relative">
      <span
        className={cn(
          'pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground',
          compact ? 'text-[11px]' : 'text-xs',
        )}
      >
        {currency}
      </span>
      <Input
        id={id}
        aria-label={ariaLabel}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        className={cn(
          'tabular-nums',
          compact ? 'h-8 pl-11 text-xs' : 'pl-12',
        )}
        onChange={(e) => {
          const raw = e.target.value
          setText(raw)
          const parsed = toMinor(raw, currency)
          if (parsed === null) onChange(null)
          else if (!Number.isNaN(parsed) && parsed >= 0) onChange(parsed)
        }}
        onBlur={() => {
          const parsed = toMinor(text, currency)
          if (parsed !== null && Number.isFinite(parsed) && parsed >= 0) {
            setText(formatMinorInput(parsed, currency))
          } else if (text.trim() === '') {
            setText('')
          } else {
            setText(formatted)
          }
        }}
      />
    </div>
  )
}

export function ProductPricingVariantsCard({
  options,
  variants,
  images,
  currency,
  error,
  onChange,
  onAddProductImage,
}: {
  options: OptionDraft[]
  variants: VariantDraft[]
  images: ProductImageItem[]
  currency: string
  error?: string | null
  onChange: (nextOptions: OptionDraft[], nextVariants: VariantDraft[]) => void
  onAddProductImage?: (image: ProductImageItem) => void | Promise<void>
}) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const priceId = useId()
  const compareId = useId()
  const skuId = useId()
  const stockId = useId()

  // Local typing state per option row so users can type before pressing Enter/comma
  const [typingByIndex, setTypingByIndex] = useState<string[]>([])
  const [variantFilter, setVariantFilter] = useState('')
  const [bulkPrice, setBulkPrice] = useState<number | null>(null)
  const [bulkCompareAt, setBulkCompareAt] = useState<number | null>(null)
  const [bulkStock, setBulkStock] = useState('')
  const [imagePickerIndex, setImagePickerIndex] = useState<number | null>(null)

  const hasOptionsPanel = options.length > 0
  const activeOptions = useMemo(
    () =>
      options
        .map((o) => ({ name: o.name.trim(), values: o.values.map((v) => v.trim()).filter(Boolean) }))
        .filter((o) => o.name && o.values.length > 0),
    [options],
  )
  const hasMultipleVariants = activeOptions.length > 0

  const defaultVariant = variants[0] ?? createDefaultVariant(null)

  const discountPercent = useMemo(() => {
    if (
      defaultVariant.priceCents != null &&
      defaultVariant.compareAtPriceCents != null &&
      defaultVariant.compareAtPriceCents > defaultVariant.priceCents &&
      defaultVariant.compareAtPriceCents > 0
    ) {
      return Math.round(
        ((defaultVariant.compareAtPriceCents - defaultVariant.priceCents) / defaultVariant.compareAtPriceCents) * 100,
      )
    }
    return null
  }, [defaultVariant.priceCents, defaultVariant.compareAtPriceCents])

  const updateDefaultVariant = (patch: Partial<VariantDraft>) => {
    const next = { ...defaultVariant, ...patch }
    onChange(options, [next])
  }

  const applyOptionDrafts = (nextOptions: OptionDraft[]) => {
    const nextVariants = syncVariantsWithOptions(nextOptions, variants)
    onChange(nextOptions, nextVariants)
  }

  const addOptionRow = () => {
    if (options.length >= MAX_PRODUCT_OPTIONS) return
    const used = new Set(options.map((o) => o.name.trim().toLowerCase()))
    const suggested = OPTION_PRESETS.find((preset) => !used.has(preset.toLowerCase())) ?? ''
    const next = [...options, { name: options.length === 0 ? '' : suggested, values: [] }]
    setTypingByIndex((prev) => [...prev, ''])
    onChange(next, variants)
  }

  const removeOptionRow = (index: number) => {
    const nextOptions = options.filter((_, i) => i !== index)
    setTypingByIndex((prev) => prev.filter((_, i) => i !== index))
    applyOptionDrafts(nextOptions)
  }

  const clearAllOptions = () => {
    setTypingByIndex([])
    setVariantFilter('')
    applyOptionDrafts([])
  }

  const updateOptionName = (index: number, name: string) => {
    const oldName = options[index]?.name.trim()
    const nextName = name.trim()
    const nextOptions = options.map((o, i) => (i === index ? { ...o, name } : o))

    // Carry existing variant values over when renaming an option so edits aren't lost
    let migratedVariants = variants
    if (oldName && nextName && oldName !== nextName) {
      migratedVariants = variants.map((v) => {
        if (!(oldName in v.options)) return v
        const { [oldName]: val, ...rest } = v.options
        return { ...v, options: { ...rest, [nextName]: val! } }
      })
    }
    onChange(nextOptions, syncVariantsWithOptions(nextOptions, migratedVariants))
  }

  const addOptionValues = (index: number, raw: string) => {
    const incoming = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    setTypingByIndex((prev) => {
      const copy = [...prev]
      copy[index] = ''
      return copy
    })
    if (!incoming.length) return
    const current = options[index]
    if (!current) return
    const merged = [...current.values]
    for (const val of incoming) {
      if (!merged.includes(val)) merged.push(val)
    }
    const nextOptions = options.map((o, i) => (i === index ? { ...o, values: merged } : o))
    applyOptionDrafts(nextOptions)
  }

  const removeOptionValue = (index: number, value: string) => {
    const nextOptions = options.map((o, i) =>
      i === index ? { ...o, values: o.values.filter((v) => v !== value) } : o,
    )
    applyOptionDrafts(nextOptions)
  }

  const updateVariantAt = (index: number, patch: Partial<VariantDraft>) => {
    const next = variants.map((v, i) => (i === index ? { ...v, ...patch } : v))
    onChange(options, next)
  }

  const removeVariantAt = (index: number) => {
    if (variants.length <= 1) {
      toast.error(t('A product needs at least one variant.'))
      return
    }
    const nextVariants = variants.filter((_, i) => i !== index)
    // Prune any option values that are no longer referenced by remaining variants
    const nextOptions = options
      .map((o) => {
        const trimmedName = o.name.trim()
        if (!trimmedName) return o
        return {
          ...o,
          values: o.values.filter((val) => nextVariants.some((v) => v.options[trimmedName] === val)),
        }
      })
      .filter((o) => o.values.length > 0)
    onChange(nextOptions, nextOptions.length ? nextVariants : syncVariantsWithOptions([], nextVariants))
  }

  const filteredVariants = useMemo(() => {
    const q = variantFilter.trim().toLowerCase()
    return variants
      .map((variant, index) => ({ variant, index }))
      .filter(({ variant }) => {
        if (!q) return true
        return (
          variant.title.toLowerCase().includes(q) ||
          (variant.sku?.toLowerCase().includes(q) ?? false)
        )
      })
  }, [variants, variantFilter])

  const applyBulkValues = () => {
    const hasStock = bulkStock.trim() !== ''
    const parsedStock = hasStock ? Number(bulkStock) : undefined
    if (hasStock && (!Number.isInteger(parsedStock) || parsedStock! < 0)) {
      toast.error(t('Inventory quantity must be a whole number of 0 or greater.'))
      return
    }
    if (bulkPrice === null && bulkCompareAt === null && !hasStock) return

    const targetIndices = new Set(filteredVariants.map((item) => item.index))
    const nextVariants = variants.map((v, i) => {
      if (!targetIndices.has(i)) return v
      return {
        ...v,
        ...(bulkPrice !== null && { priceCents: bulkPrice }),
        ...(bulkCompareAt !== null && { compareAtPriceCents: bulkCompareAt }),
        ...(hasStock && { inventoryQuantity: parsedStock! }),
      }
    })
    onChange(options, nextVariants)
    toast.success(t('Updated {count} variants', { count: targetIndices.size }))
  }

  const comboCount = activeOptions.length > 0 ? combinationsOf(activeOptions).length : 0
  const tooManyCombos = comboCount > MAX_PRODUCT_VARIANTS

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {hasMultipleVariants
            ? t('Options & variants ({count})', { count: variants.length })
            : t('Pricing & inventory')}
        </CardTitle>
        <CardDescription>
          {hasOptionsPanel
            ? 'Define options like size or color, then edit each variant directly in the table.'
            : 'Set the price, SKU and stock directly, or add options for multiple variants.'}
        </CardDescription>
        <CardAction>
          {hasOptionsPanel ? (
            <Button type="button" variant="ghost" size="sm" onClick={clearAllOptions}>
              Switch to single price
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={addOptionRow}>
              <PlusIcon />
              Add options
            </Button>
          )}
        </CardAction>
      </CardHeader>

      <CardContent className="space-y-5">
        {!hasMultipleVariants && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={priceId} className={REQUIRED_MARK}>
                  Price
                </FieldLabel>
                <InlineMoneyInput
                  id={priceId}
                  value={defaultVariant.priceCents}
                  onChange={(cents) => updateDefaultVariant({ priceCents: cents })}
                  currency={currency}
                  placeholder="0.00"
                  invalid={Boolean(error && defaultVariant.priceCents == null)}
                />
              </Field>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor={compareId}>Compare-at price</FieldLabel>
                  {discountPercent !== null && (
                    <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                      -{discountPercent}%
                    </Badge>
                  )}
                </div>
                <InlineMoneyInput
                  id={compareId}
                  value={defaultVariant.compareAtPriceCents}
                  onChange={(cents) => updateDefaultVariant({ compareAtPriceCents: cents })}
                  currency={currency}
                  placeholder="0.00"
                />
              </Field>
            </div>

            <Separator />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={skuId}>SKU</FieldLabel>
                <Input
                  id={skuId}
                  value={defaultVariant.sku ?? ''}
                  maxLength={100}
                  autoComplete="off"
                  placeholder={t('Optional, e.g. TSHIRT-WHT-M')}
                  onChange={(e) => updateDefaultVariant({ sku: e.target.value || null })}
                />
              </Field>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor={stockId}>Inventory</FieldLabel>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      className="size-3.5 accent-brand"
                      checked={defaultVariant.inventoryQuantity !== null}
                      onChange={(e) =>
                        updateDefaultVariant({ inventoryQuantity: e.target.checked ? 0 : null })
                      }
                    />
                    {t('Track quantity')}
                  </label>
                </div>
                {defaultVariant.inventoryQuantity !== null ? (
                  <Input
                    id={stockId}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    className="tabular-nums"
                    value={defaultVariant.inventoryQuantity}
                    onChange={(e) => {
                      const raw = e.target.value
                      if (raw === '') {
                        updateDefaultVariant({ inventoryQuantity: 0 })
                        return
                      }
                      const num = Math.max(0, Math.floor(Number(raw)))
                      if (Number.isFinite(num)) updateDefaultVariant({ inventoryQuantity: num })
                    }}
                  />
                ) : (
                  <div className="flex h-9 items-center rounded-md border border-dashed bg-muted/30 px-3 text-xs text-muted-foreground">
                    {t('Not tracked — always available to buy')}
                  </div>
                )}
              </Field>
            </div>
          </div>
        )}

        {hasOptionsPanel && (
          <div className="space-y-4">
            {!hasMultipleVariants && <Separator />}

            <div className="space-y-3">
              {options.map((option, index) => {
                const typing = typingByIndex[index] ?? ''
                const usedNames = new Set(
                  options.filter((_, i) => i !== index).map((o) => o.name.trim().toLowerCase()),
                )
                return (
                  <div key={index} className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label={t('Option {index} name', { index: index + 1 })}
                        placeholder={t('Option name, e.g. Size')}
                        value={option.name}
                        maxLength={60}
                        className="bg-background"
                        onChange={(e) => updateOptionName(index, e.target.value)}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('Remove option {index}', { index: index + 1 })}
                        onClick={() => removeOptionRow(index)}
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </div>

                    {!option.name.trim() && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">{t('Quick pick:')}</span>
                        {OPTION_PRESETS.filter((preset) => !usedNames.has(preset.toLowerCase())).map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => updateOptionName(index, preset)}
                            className="rounded-md border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                          >
                            {t(preset)}
                          </button>
                        ))}
                      </div>
                    )}

                    {option.values.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {option.values.map((value) => (
                          <Badge key={value} variant="secondary" className="h-6 gap-1 pr-1">
                            {value}
                            <button
                              type="button"
                              aria-label={t('Remove {value}', { value })}
                              className="rounded-full p-0.5 hover:bg-foreground/10"
                              onClick={() => removeOptionValue(index, value)}
                            >
                              <XIcon className="size-3" />
                            </button>
                          </Badge>
                        ))}
                      </div>
                    )}

                    <Input
                      aria-label={t('Option {index} values', { index: index + 1 })}
                      placeholder={t('Add values separated by comma or press Enter (e.g. S, M, L)')}
                      value={typing}
                      maxLength={120}
                      className="bg-background"
                      onChange={(e) => {
                        const text = e.target.value
                        if (text.includes(',') || text.includes('，')) {
                          addOptionValues(index, text)
                        } else {
                          setTypingByIndex((prev) => {
                            const copy = [...prev]
                            copy[index] = text
                            return copy
                          })
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addOptionValues(index, typing)
                        }
                      }}
                      onBlur={() => {
                        if (typing.trim()) addOptionValues(index, typing)
                      }}
                    />
                  </div>
                )
              })}

              {options.length < MAX_PRODUCT_OPTIONS && (
                <Button type="button" variant="outline" size="sm" onClick={addOptionRow}>
                  <PlusIcon />
                  Add another option
                </Button>
              )}

              {tooManyCombos && (
                <p className="text-xs text-destructive">
                  {t('These options make {count} variants; only the first {max} are shown. Reduce values to stay within the limit.', {
                    count: comboCount,
                    max: MAX_PRODUCT_VARIANTS,
                  })}
                </p>
              )}
            </div>

            {hasMultipleVariants && (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-end justify-between gap-2 rounded-lg border bg-muted/30 p-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="w-32 space-y-1">
                      <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                        <SparklesIcon className="size-3" />
                        {t('Bulk price')}
                      </span>
                      <InlineMoneyInput
                        value={bulkPrice}
                        onChange={setBulkPrice}
                        currency={currency}
                        placeholder="0.00"
                        compact
                        ariaLabel={t('Bulk price')}
                      />
                    </div>
                    <div className="w-32 space-y-1">
                      <span className="block text-[11px] font-medium text-muted-foreground">
                        {t('Bulk compare-at')}
                      </span>
                      <InlineMoneyInput
                        value={bulkCompareAt}
                        onChange={setBulkCompareAt}
                        currency={currency}
                        placeholder="0.00"
                        compact
                        ariaLabel={t('Bulk compare-at')}
                      />
                    </div>
                    <div className="w-24 space-y-1">
                      <span className="block text-[11px] font-medium text-muted-foreground">
                        {t('Bulk stock')}
                      </span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        value={bulkStock}
                        onChange={(e) => setBulkStock(e.target.value)}
                        placeholder={t('Qty')}
                        aria-label={t('Bulk stock')}
                        className="h-8 text-xs tabular-nums"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-8"
                      disabled={bulkPrice === null && bulkCompareAt === null && bulkStock.trim() === ''}
                      onClick={applyBulkValues}
                    >
                      {variantFilter.trim()
                        ? t('Apply to {count}', { count: filteredVariants.length })
                        : t('Apply to all')}
                    </Button>
                  </div>

                  {variants.length > 8 && (
                    <div className="relative w-full sm:w-48">
                      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={variantFilter}
                        onChange={(e) => setVariantFilter(e.target.value)}
                        placeholder={t('Filter variants…')}
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                        <th className="px-3 py-2">{t('Variant')}</th>
                        <th className="w-32 px-2 py-2">{t('Price')}</th>
                        <th className="w-32 px-2 py-2">{t('Compare-at')}</th>
                        <th className="w-32 px-2 py-2">{t('SKU')}</th>
                        <th className="w-28 px-2 py-2">{t('Available')}</th>
                        <th className="w-10 px-2 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredVariants.map(({ variant, index }) => (
                        <tr key={variantKeyOf(variant.options) || index} className="hover:bg-muted/20">
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => setImagePickerIndex(index)}
                                title={t('Choose variant image')}
                                className={cn(
                                  'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border text-muted-foreground transition-colors hover:border-foreground/40',
                                  !variant.imageUrl && 'border-dashed bg-muted/30',
                                )}
                              >
                                {variant.imageUrl ? (
                                  <img
                                    src={variant.imageUrl}
                                    alt=""
                                    referrerPolicy="no-referrer"
                                    className="size-full object-cover"
                                  />
                                ) : (
                                  <ImagePlusIcon className="size-3.5" />
                                )}
                              </button>
                              <span className="min-w-[80px] text-xs font-medium">{variant.title}</span>
                            </div>
                          </td>
                          <td className="px-2 py-2">
                            <InlineMoneyInput
                              value={variant.priceCents}
                              onChange={(cents) => updateVariantAt(index, { priceCents: cents })}
                              currency={currency}
                              placeholder="0.00"
                              compact
                              invalid={Boolean(error && variant.priceCents == null)}
                              ariaLabel={`${variant.title} ${t('Price')}`}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <InlineMoneyInput
                              value={variant.compareAtPriceCents}
                              onChange={(cents) => updateVariantAt(index, { compareAtPriceCents: cents })}
                              currency={currency}
                              placeholder="—"
                              compact
                              ariaLabel={`${variant.title} ${t('Compare-at')}`}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <Input
                              value={variant.sku ?? ''}
                              maxLength={100}
                              placeholder="—"
                              aria-label={`${variant.title} ${t('SKU')}`}
                              className="h-8 text-xs"
                              onChange={(e) => updateVariantAt(index, { sku: e.target.value || null })}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <Input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              step={1}
                              value={variant.inventoryQuantity ?? ''}
                              placeholder={t('Not tracked')}
                              aria-label={`${variant.title} ${t('Available')}`}
                              className="h-8 text-xs tabular-nums"
                              onChange={(e) => {
                                const raw = e.target.value
                                if (raw === '') {
                                  updateVariantAt(index, { inventoryQuantity: null })
                                  return
                                }
                                const num = Math.max(0, Math.floor(Number(raw)))
                                if (Number.isFinite(num)) updateVariantAt(index, { inventoryQuantity: num })
                              }}
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t('Remove variant {name}', { name: variant.title })}
                              disabled={variants.length <= 1}
                              onClick={() => removeVariantAt(index)}
                              className="size-7 text-muted-foreground hover:text-destructive"
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                      {filteredVariants.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-xs text-muted-foreground">
                            {t('No matching variants.')}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <FieldDescription>
                  Leave Available empty to sell a variant without tracking inventory.
                </FieldDescription>
              </div>
            )}
          </div>
        )}

        {error && <FieldError>{error}</FieldError>}
      </CardContent>

      <VariantImageDialog
        open={imagePickerIndex !== null}
        variant={imagePickerIndex !== null ? variants[imagePickerIndex] ?? null : null}
        images={images}
        onOpenChange={(open) => !open && setImagePickerIndex(null)}
        onSelect={(imageUrl) => {
          if (imagePickerIndex !== null) {
            updateVariantAt(imagePickerIndex, { imageUrl })
          }
          setImagePickerIndex(null)
        }}
        onUploadNew={async (file) => {
          const saved = await client.admin.files.upload({ file })
          await queryClient.invalidateQueries({ queryKey: orpc.admin.files.key() })
          await onAddProductImage?.({ url: saved.url, alt: saved.alt })
          if (imagePickerIndex !== null) {
            updateVariantAt(imagePickerIndex, { imageUrl: saved.url })
          }
          setImagePickerIndex(null)
        }}
      />
    </Card>
  )
}

function VariantImageDialog({
  open,
  variant,
  images,
  onOpenChange,
  onSelect,
  onUploadNew,
}: {
  open: boolean
  variant: VariantDraft | null
  images: ProductImageItem[]
  onOpenChange: (open: boolean) => void
  onSelect: (imageUrl: string | null) => void
  onUploadNew: (file: File) => Promise<void>
}) {
  const { t } = useAdminLocale()
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const [first, ...others] = images
  const current = variant?.imageUrl ?? null
  const isDefault = current === null || current === first?.url

  const handleUpload = async (file: File) => {
    setUploading(true)
    try {
      await onUploadNew(file)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Could not add the image'))
    } finally {
      setUploading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{variant ? t('Variant image — {name}', { name: variant.title }) : t('Variant image')}</DialogTitle>
          <DialogDescription>
            Shown when a customer picks this variant. “Default” uses the product’s cover image.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-2.5 py-2" role="radiogroup" aria-label={t('Variant image')}>
          <button
            type="button"
            role="radio"
            aria-checked={isDefault}
            onClick={() => onSelect(null)}
            className={cn(
              'relative flex size-16 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md border text-[11px] text-muted-foreground',
              isDefault && 'ring-2 ring-primary',
            )}
          >
            {first ? (
              <>
                <img src={first.url} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
                <span className="absolute inset-x-0 bottom-0 bg-background/85 py-0.5 text-center text-[10px] leading-tight text-foreground">
                  {t('Default')}
                </span>
              </>
            ) : (
              <>
                <ImageIcon className="size-4" />
                {t('Default')}
              </>
            )}
          </button>

          {others.map((image, i) => (
            <button
              key={image.id ?? `${image.url}-${i}`}
              type="button"
              role="radio"
              aria-checked={current === image.url}
              onClick={() => onSelect(image.url)}
              className={cn(
                'size-16 overflow-hidden rounded-md border',
                current === image.url && 'ring-2 ring-primary',
              )}
            >
              <img src={image.url} alt={image.alt ?? ''} referrerPolicy="no-referrer" className="size-full object-cover" />
            </button>
          ))}

          <button
            type="button"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className="flex size-16 flex-col items-center justify-center gap-0.5 rounded-md border border-dashed bg-muted/30 text-[11px] text-muted-foreground hover:border-foreground/40"
          >
            <ImagePlusIcon className="size-4" />
            {uploading ? t('Adding…') : t('Upload')}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={IMAGE_ACCEPT}
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleUpload(file)
              e.target.value = ''
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
