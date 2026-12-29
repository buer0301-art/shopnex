// One input per theme setting field type (ThemeSettingField in @shopnex/storefront-sdk/theme).
// Controlled: values live in the theme document, every change autosaves.
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon, ImageIcon, Link2Icon, PlusIcon, UploadIcon, XIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isSettingShown } from '@shopnex/storefront-sdk/theme'
import type { ThemeSettingField, ThemeSettingValue, ThemeSettings } from '@shopnex/storefront-sdk/theme'
import { IMAGE_ACCEPT, MediaPickerDialog } from '@/components/admin/media-picker-dialog'
import { RichTextEditor } from '@/components/admin/rich-text-editor'
import { AiThemeCopy } from './ai-theme'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { client, orpc } from '@/lib/orpc'

// Select items can't be empty strings
const NONE = '__none'
// ThemeSettingValue's limit for strings
const MAX_CODE_LENGTH = 10_000

export function SettingFields({
  fields,
  values,
  onChange,
  themeId,
  sectionName,
  storefrontUrl,
}: {
  fields: readonly ThemeSettingField[]
  /** Resolved: every field has a value */
  values: ThemeSettings
  onChange: (id: string, value: ThemeSettingValue) => void
  themeId?: string
  sectionName?: string
  storefrontUrl?: string
}) {
  const { t } = useAdminLocale()
  if (!fields.length) return <p className="text-sm text-muted-foreground">{t('This section has no settings.')}</p>
  const runs: { group?: string; fields: ThemeSettingField[] }[] = []
  // A field with `show_if` waits for the setting it names to have a value
  for (const f of fields.filter((field) => isSettingShown(field, values))) {
    const last = runs.at(-1)
    if (last && last.group === f.group) last.fields.push(f)
    else runs.push({ group: f.group, fields: [f] })
  }
  return (
    <FieldGroup>
      {runs.map((run, index) => {
        const items = run.fields.map((f) => (
          <SettingField
            key={f.id}
            field={f}
            value={values[f.id] ?? null}
            onChange={(v) => onChange(f.id, v)}
            themeId={themeId}
            sectionName={sectionName}
            storefrontUrl={storefrontUrl}
          />
        ))
        // Fields with a group, next to each other, fold into a drop-down named after the group; the first starts open
        return run.group ? (
          <details key={run.fields[0]!.id} open={index === 0} className="group rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
              {run.group}
              <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="space-y-4 border-t p-3">{items}</div>
          </details>
        ) : (
          items
        )
      })}
    </FieldGroup>
  )
}

function SettingField({
  field: f,
  value,
  onChange,
  themeId,
  sectionName,
  storefrontUrl,
}: {
  field: ThemeSettingField
  value: ThemeSettingValue
  onChange: (value: ThemeSettingValue) => void
  themeId?: string
  sectionName?: string
  storefrontUrl?: string
}) {
  const id = useId()
  const text = typeof value === 'string' ? value : ''

  if (f.type === 'checkbox') {
    return (
      <Field>
        <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
            className="size-4 accent-primary"
          />
          {f.label}
        </label>
        {f.info && <FieldDescription>{f.info}</FieldDescription>}
      </Field>
    )
  }

  let input: React.ReactNode
  switch (f.type) {
    case 'textarea':
      input = <Textarea id={id} value={text} rows={4} onChange={(e) => onChange(e.target.value)} />
      break
    case 'code':
      input = (
        <div className="space-y-1">
          <Textarea
            id={id}
            value={text}
            rows={8}
            maxLength={MAX_CODE_LENGTH}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={f.language === 'css' ? '.my-class { color: #803f3b; }' : '<div>…</div>'}
            onChange={(e) => onChange(e.target.value)}
            className="font-mono text-xs"
          />
          <p className="text-right text-xs text-muted-foreground tabular-nums">
            {text.length.toLocaleString()} / {MAX_CODE_LENGTH.toLocaleString()}
          </p>
        </div>
      )
      break
    case 'color':
      input = (
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={f.label}
            value={text || '#000000'}
            onChange={(e) => onChange(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded border bg-transparent p-0.5"
          />
          <Input id={id} value={text} onChange={(e) => onChange(e.target.value)} className="font-mono" maxLength={7} />
        </div>
      )
      break
    case 'range': {
      const n = typeof value === 'number' ? value : f.min
      input = (
        <div className="flex items-center gap-3">
          <input
            id={id}
            type="range"
            min={f.min}
            max={f.max}
            step={f.step}
            value={n}
            onChange={(e) => onChange(Number(e.target.value))}
            className="flex-1 accent-primary"
          />
          <span className="w-12 text-right text-sm tabular-nums">
            {n}
            {f.unit}
          </span>
        </div>
      )
      break
    }
    case 'select':
      input = <Choice id={id} value={text} options={f.options} onChange={onChange} />
      break
    case 'collection':
      input = <CollectionChoice id={id} value={text} onChange={onChange} />
      break
    case 'product':
      input = <ProductChoice id={id} value={text} onChange={onChange} />
      break
    case 'product_list': {
      const selected = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
      input = <ProductListChoice id={id} value={selected} limit={f.limit} onChange={onChange} />
      break
    }
    case 'richtext':
      input = <RichTextEditor id={id} value={text} onChange={onChange} />
      break
    case 'link_list':
      input = <MenuChoice id={id} value={text} onChange={onChange} />
      break
    case 'url':
      input = <UrlChoice id={id} value={text} onChange={onChange} />
      break
    case 'image':
      input = <ImageChoice id={id} value={text} storefrontUrl={storefrontUrl} onChange={onChange} />
      break
    default:
      input = (
        <Input
          id={id}
          value={text}
          placeholder={f.type === 'text' ? f.placeholder : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )
  }

  const canAiCopy = f.type === 'text' || f.type === 'textarea' || f.type === 'richtext'

  return (
    <Field>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
        {canAiCopy && (
          <AiThemeCopy
            themeId={themeId}
            fieldLabel={f.label}
            sectionName={sectionName}
            currentText={text}
            richText={f.type === 'richtext'}
            onUse={onChange}
          />
        )}
      </div>
      {input}
      {f.info && <FieldDescription>{f.info}</FieldDescription>}
    </Field>
  )
}

function Choice({
  id,
  value,
  options,
  onChange,
}: {
  id: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const items = options.map((o) => ({ ...o, value: o.value || NONE }))
  return (
    <Select items={items} value={value || NONE} onValueChange={(v) => onChange(v === NONE ? '' : String(v))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function CollectionChoice({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useAdminLocale()
  const { data = [] } = useQuery(orpc.admin.collections.list.queryOptions({ input: { limit: 100, offset: 0 } }))
  const options = [{ value: '', label: t('None') }, ...data.map((c) => ({ value: c.slug, label: c.title }))]
  // A handle that no longer exists stays visible instead of silently reading "None"
  if (value && !data.some((c) => c.slug === value)) options.push({ value, label: `${value} (${t('not found')})` })
  return <Choice id={id} value={value} options={options} onChange={onChange} />
}

function ProductChoice({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useAdminLocale()
  const { data } = useQuery(orpc.admin.products.list.queryOptions({ input: { limit: 100, offset: 0 } }))
  const items = data?.items ?? []
  const options = [{ value: '', label: t('None') }, ...items.map((p) => ({ value: p.slug, label: p.title }))]
  if (value && !items.some((p) => p.slug === value)) options.push({ value, label: `${value} (${t('not found')})` })
  return <Choice id={id} value={value} options={options} onChange={onChange} />
}

function ProductListChoice({
  id,
  value,
  limit,
  onChange,
}: {
  id: string
  value: string[]
  limit?: number
  onChange: (value: string[]) => void
}) {
  const { t } = useAdminLocale()
  const { data } = useQuery(orpc.admin.products.list.queryOptions({ input: { limit: 100, offset: 0 } }))
  const items = data?.items ?? []
  const bySlug = new Map(items.map((p) => [p.slug, p.title]))
  const available = items.filter((p) => !value.includes(p.slug))
  const full = limit !== undefined && value.length >= limit

  return (
    <div id={id} className="space-y-2">
      {value.length > 0 ? (
        <ul className="space-y-1">
          {value.map((slug) => (
            <li key={slug} className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
              <span className="truncate">{bySlug.get(slug) ?? `${slug} (${t('not found')})`}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('Remove')}
                onClick={() => onChange(value.filter((item) => item !== slug))}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t('No products selected.')}</p>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" size="sm" className="w-full" disabled={full || available.length === 0} />
          }
        >
          <PlusIcon />
          {full ? t('Limit reached') : t('Add product')}
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-60 w-64 overflow-y-auto">
          {available.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => onChange([...value, p.slug])}>
              <span className="truncate">{p.title}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function MenuChoice({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useAdminLocale()
  const { data = [] } = useQuery(orpc.admin.menus.list.queryOptions())
  const options = [{ value: '', label: t('None') }, ...data.map((m) => ({ value: m.handle, label: m.title }))]
  if (value && !data.some((m) => m.handle === value)) options.push({ value, label: `${value} (${t('not found')})` })
  return <Choice id={id} value={value} options={options} onChange={onChange} />
}

function UrlChoice({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useAdminLocale()
  const { data: collections = [] } = useQuery(orpc.admin.collections.list.queryOptions({ input: { limit: 50, offset: 0 } }))
  const { data: pages = [] } = useQuery(orpc.admin.pages.list.queryOptions())
  const { data: productsData } = useQuery(orpc.admin.products.list.queryOptions({ input: { limit: 50, offset: 0 } }))
  const products = productsData?.items ?? []

  return (
    <div className="flex items-center gap-1.5">
      <Input
        id={id}
        value={value}
        placeholder={t('/collections/… or https://…')}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1"
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t('Choose link')}
              title={t('Choose link')}
            />
          }
        >
          <Link2Icon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 w-60 overflow-y-auto">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('Storefront')}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onChange('/')}>{t('Home page')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onChange('/products')}>{t('All products')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onChange('/search')}>{t('Search')}</DropdownMenuItem>
          </DropdownMenuGroup>
          {collections.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('Collections')}</DropdownMenuLabel>
                {collections.map((c) => (
                  <DropdownMenuItem key={c.id} onClick={() => onChange(`/collections/${c.slug}`)}>
                    <span className="truncate">{c.title}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
          {products.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('Products')}</DropdownMenuLabel>
                {products.map((p) => (
                  <DropdownMenuItem key={p.id} onClick={() => onChange(`/products/${p.slug}`)}>
                    <span className="truncate">{p.title}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
          {pages.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('Pages')}</DropdownMenuLabel>
                {pages.map((page) => (
                  <DropdownMenuItem key={page.id} onClick={() => onChange(`/pages/${page.handle}`)}>
                    <span className="truncate">{page.title}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const isPreviewableImageUrl = (value: string) => /^(https?:\/\/|\/)/.test(value.trim())

const resolvePreviewImageUrl = (value: string, storefrontUrl?: string) => {
  const trimmed = value.trim()
  if (trimmed.startsWith('/shopnex/') && storefrontUrl) {
    return `${storefrontUrl.replace(/\/$/, '')}${trimmed}`
  }
  return trimmed
}

function ImageChoice({
  id,
  value,
  storefrontUrl,
  onChange,
}: {
  id: string
  value: string
  storefrontUrl?: string
  onChange: (value: string) => void
}) {
  const { t } = useAdminLocale()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [uploading, setUploading] = useState(false)

  async function handleUpload(file: File | undefined) {
    if (!file) return
    setUploading(true)
    try {
      const saved = await client.admin.files.upload({ file })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.files.key() })
      onChange(saved.url)
      toast.success(t('Image uploaded'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Upload failed'))
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-2">
      {isPreviewableImageUrl(value) && (
        <div className="group relative overflow-hidden rounded-md border bg-muted">
          <img src={resolvePreviewImageUrl(value, storefrontUrl)} alt="" className="h-28 w-full object-cover" />
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            aria-label={t('Remove image')}
            title={t('Remove image')}
            onClick={() => onChange('')}
            className="absolute top-1.5 right-1.5 shadow-sm"
          >
            <XIcon />
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-1"
          disabled={uploading}
          onClick={() => fileInput.current?.click()}
        >
          <UploadIcon />
          {uploading ? t('Uploading…') : t('Upload image')}
        </Button>
        <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setLibraryOpen(true)}>
          <ImageIcon />
          {t('Media library')}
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
      <Input id={id} value={value} placeholder="https://…" onChange={(e) => onChange(e.target.value)} />
      <MediaPickerDialog open={libraryOpen} value={value} onOpenChange={setLibraryOpen} onSelect={onChange} />
    </div>
  )
}
