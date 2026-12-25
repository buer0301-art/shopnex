import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type ChangeEvent } from 'react'
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import {
  CheckCircle2Icon,
  DownloadIcon,
  Edit3Icon,
  ExternalLinkIcon,
  EyeIcon,
  LayoutTemplateIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
} from 'lucide-react'
import { client, errorMessage, type Input, type Output } from '@/rpc-client'
import { useToast } from '@/toast'
import {
  Badge,
  ConfirmDialog,
  Drawer,
  Empty,
  Field,
  Form,
  formText,
  ListFilter,
  MutationResult,
  PageHeader,
  Pager,
  QueryResult,
  Status,
  Table,
  useList,
} from '@/ui'

export const Route = createFileRoute('/_console/templates')({ component: TemplatesPage })

type TemplateListOutput = Output['templates']['list']
type TemplateItem = TemplateListOutput['items'][number]
type BuiltinThemeMeta = TemplateListOutput['builtinThemes'][number]
type TemplateCategory = TemplateItem['category']
type TemplateSource = TemplateItem['source']
type TemplateStatus = TemplateItem['status']
type TemplateBundle = Output['templates']['export']

const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  'general',
  'fashion',
  'beauty',
  'home',
  'electronics',
  'food',
  'outdoor',
  'jewelry',
]

const CATEGORY_LABELS: Record<TemplateCategory, string> = {
  general: 'Category: general',
  fashion: 'Category: fashion',
  beauty: 'Category: beauty',
  home: 'Category: home',
  electronics: 'Category: electronics',
  food: 'Category: food',
  outdoor: 'Category: outdoor',
  jewelry: 'Category: jewelry',
}

const TEMPLATE_STATUS_FILTERS: Record<TemplateStatus, string> = {
  active: 'Enabled',
  disabled: 'Disabled',
}

const templatesQueryKey = ['platform', 'templates']

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

function TemplateThumbnail({
  src,
  name,
  onClick,
}: {
  src: string | null
  name: string
  onClick?: () => void
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(src && failedSrc !== src)
  return (
    <div className="template-thumb" onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}>
      {showImage ? (
        <img src={src!} alt={name} loading="lazy" onError={() => setFailedSrc(src)} />
      ) : (
        <span>{name.slice(0, 2).toUpperCase()}</span>
      )}
    </div>
  )
}

function TemplateBannerImage({ src, name }: { src: string | null; name: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(src && failedSrc !== src)
  return (
    <div className="template-preview-banner">
      {showImage ? (
        <img src={src!} alt={name} onError={() => setFailedSrc(src)} />
      ) : (
        <div className="row">
          <LayoutTemplateIcon size={20} />
          <span>{name}</span>
        </div>
      )}
    </div>
  )
}

function TemplateContentBadges({ stats }: { stats: TemplateItem['stats'] }) {
  const { t, number } = useAdminLocale()
  return (
    <div className="stat-tags">
      <Badge tone={stats.hasCustomTheme ? 'accent' : 'neutral'}>
        {t(stats.hasCustomTheme ? 'Custom theme settings' : 'Theme defaults')}
      </Badge>
      {stats.productsCount > 0 && (
        <Badge tone="info">{t('{count} products', { count: number(stats.productsCount) })}</Badge>
      )}
      {stats.collectionsCount > 0 && (
        <Badge tone="neutral">{t('{count} collections', { count: number(stats.collectionsCount) })}</Badge>
      )}
      {stats.customFieldsCount > 0 && (
        <Badge tone="neutral">{t('{count} fields', { count: number(stats.customFieldsCount) })}</Badge>
      )}
      {stats.pagesCount > 0 && (
        <Badge tone="neutral">{t('{count} pages', { count: number(stats.pagesCount) })}</Badge>
      )}
      {stats.customFilesCount > 0 && (
        <Badge tone="warning">{t('{count} code files', { count: number(stats.customFilesCount) })}</Badge>
      )}
    </div>
  )
}

function TemplatesPage() {
  const { t, number } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const list = useList()
  const [status, setStatus] = useState<TemplateStatus>()
  const [category, setCategory] = useState<TemplateCategory>()
  const [source, setSource] = useState<TemplateSource>()

  const [creating, setCreating] = useState(false)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [editing, setEditing] = useState<TemplateItem | null>(null)
  const [applying, setApplying] = useState<TemplateItem | null>(null)
  const [deleting, setDeleting] = useState<TemplateItem | null>(null)

  const queryInput = {
    ...list.input,
    limit: 50,
    status,
    category,
    source,
  }

  const query = useQuery({
    queryKey: [...templatesQueryKey, queryInput],
    queryFn: () => client.platform.templates.list(queryInput),
  })

  const invalidateTemplates = () => queryClient.invalidateQueries({ queryKey: templatesQueryKey })

  const syncBuiltin = useMutation({
    mutationFn: () => client.platform.templates.syncBuiltin(),
    onSuccess: async () => {
      toast.success(t('Built-in themes synced'))
      await invalidateTemplates()
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const setDefault = useMutation({
    mutationFn: (id: string) => client.platform.templates.setDefault({ id }),
    onSuccess: async () => {
      toast.success(t('Platform default updated'))
      await invalidateTemplates()
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const toggleStatus = useMutation({
    mutationFn: (vars: { id: string; status: TemplateStatus }) => client.platform.templates.setStatus(vars),
    onSuccess: async (_, vars) => {
      toast.success(t(vars.status === 'active' ? 'Template enabled' : 'Template disabled'))
      await invalidateTemplates()
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const exportTemplate = useMutation({
    mutationFn: async (item: TemplateItem) => {
      const bundle = await client.platform.templates.export({ id: item.id })
      downloadJsonFile(`shopnex-template-${item.slug}.json`, bundle)
    },
    onSuccess: () => toast.success(t('Template exported')),
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const importTemplate = useMutation({
    mutationFn: (bundle: TemplateBundle) => client.platform.templates.import({ bundle, status: 'active' }),
    onSuccess: async () => {
      toast.success(t('Template imported'))
      await invalidateTemplates()
    },
    onError: (err) => toast.error(errorMessage(err, t('Invalid template JSON file'))),
  })

  const deleteTemplate = useMutation({
    mutationFn: (id: string) => client.platform.templates.delete({ id }),
    onSuccess: async () => {
      setDeleting(null)
      toast.success(t('Template deleted'))
      await invalidateTemplates()
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as TemplateBundle
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !parsed.template) {
        toast.error(t('Invalid template JSON file'))
        return
      }
      importTemplate.mutate(parsed)
    } catch {
      toast.error(t('Invalid template JSON file'))
    }
  }

  const builtinThemes = query.data?.builtinThemes ?? []

  return (
    <div className="stack">
      <PageHeader
        title={t('Shop templates')}
        description={t('Manage built-in storefront themes and full-shop industry starter templates across the platform.')}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => void handleImportFile(e)}
        />
        <button
          type="button"
          disabled={syncBuiltin.isPending}
          onClick={() => syncBuiltin.mutate()}
        >
          <RefreshCwIcon size={14} />
          <span>{t('Sync built-in')}</span>
        </button>
        <button
          type="button"
          disabled={importTemplate.isPending}
          onClick={() => fileInputRef.current?.click()}
        >
          <UploadIcon size={14} />
          <span>{t('Import template JSON')}</span>
        </button>
        <button type="button" className="primary" onClick={() => setCreating(true)}>
          <PlusIcon size={15} />
          <span>{t('Create template')}</span>
        </button>
      </PageHeader>

      <ListFilter
        list={list}
        placeholder={t('Search templates by name, slug or base theme…')}
        statuses={TEMPLATE_STATUS_FILTERS}
        status={status}
        onStatus={setStatus}
        extra={
          <div className="row">
            <select
              className="toolbar-select"
              aria-label={t('Industry category')}
              value={category ?? ''}
              onChange={(e) => {
                list.setOffset(0)
                const val = e.currentTarget.value
                setCategory(val ? (val as TemplateCategory) : undefined)
              }}
            >
              <option value="">{t('All categories')}</option>
              {TEMPLATE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {t(CATEGORY_LABELS[cat])}
                </option>
              ))}
            </select>
            <select
              className="toolbar-select"
              aria-label={t('Source')}
              value={source ?? ''}
              onChange={(e) => {
                list.setOffset(0)
                const val = e.currentTarget.value
                setSource(val ? (val as TemplateSource) : undefined)
              }}
            >
              <option value="">{t('All sources')}</option>
              <option value="builtin">{t('Built-in theme')}</option>
              <option value="custom">{t('Custom blueprint')}</option>
            </select>
          </div>
        }
      />

      <QueryResult query={query}>
        {query.data?.items.length ? (
          <Table
            headings={[
              t('Shop template'),
              t('Industry category'),
              t('Included content'),
              t('Status'),
              t('Sort weight'),
              t('Shops using'),
              { label: t('Action'), align: 'end' },
            ]}
          >
            {query.data.items.map((item) => {
              const isActive = item.status === 'active'
              return (
                <tr key={item.id}>
                  <td>
                    <div className="template-cell">
                      <TemplateThumbnail
                        src={item.screenshotUrl}
                        name={item.name}
                        onClick={() => setViewingId(item.id)}
                      />
                      <div>
                        <div className="row">
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: 0, minHeight: 'auto', fontWeight: 600 }}
                            onClick={() => setViewingId(item.id)}
                          >
                            {item.name}
                          </button>
                          {item.isDefault && (
                            <Badge tone="accent">
                              <StarIcon size={11} style={{ marginRight: 3 }} />
                              {t('Default template')}
                            </Badge>
                          )}
                        </div>
                        <div className="cell-sub">
                          <span className="mono">{item.slug}</span>
                          <span> · </span>
                          <span>{t(item.source === 'builtin' ? 'Built-in theme' : 'Custom blueprint')}</span>
                          <span> ({item.baseThemeId})</span>
                        </div>
                        {item.description && (
                          <div className="cell-sub" style={{ maxWidth: 280 }}>
                            {item.description}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>
                    <Badge tone="neutral">{t(CATEGORY_LABELS[item.category])}</Badge>
                  </td>
                  <td>
                    <TemplateContentBadges stats={item.stats} />
                  </td>
                  <td>
                    <Status value={isActive ? 'active' : 'paused'} label={isActive ? 'Enabled' : 'Disabled'} />
                  </td>
                  <td className="mono">{number(item.sortOrder)}</td>
                  <td>
                    <div className="cell-primary">{number(item.shopsCount)}</div>
                    <div className="cell-sub">
                      {t('{shops} initialized · {live} live theme', {
                        shops: number(item.shopsCount),
                        live: number(item.liveThemeShopsCount),
                      })}
                    </div>
                  </td>
                  <td className="cell-actions">
                    <div className="actions" style={{ justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn-sm"
                        title={t('Preview')}
                        onClick={() => setViewingId(item.id)}
                      >
                        <EyeIcon size={13} />
                        <span>{t('Preview')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        title={t('Edit')}
                        onClick={() => setEditing(item)}
                      >
                        <Edit3Icon size={13} />
                        <span>{t('Edit')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        title={t('Apply to shop')}
                        onClick={() => setApplying(item)}
                      >
                        <SendIcon size={13} />
                        <span>{t('Apply to shop')}</span>
                      </button>
                      {!item.isDefault && isActive && (
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={setDefault.isPending}
                          onClick={() => setDefault.mutate(item.id)}
                        >
                          <StarIcon size={13} />
                          <span>{t('Set as default')}</span>
                        </button>
                      )}
                      {!item.isDefault && (
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={toggleStatus.isPending}
                          onClick={() =>
                            toggleStatus.mutate({
                              id: item.id,
                              status: isActive ? 'disabled' : 'active',
                            })
                          }
                        >
                          <span>{t(isActive ? 'Disable' : 'Enable')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost btn-icon"
                        title={t('Export JSON')}
                        aria-label={t('Export JSON')}
                        disabled={exportTemplate.isPending}
                        onClick={() => exportTemplate.mutate(item)}
                      >
                        <DownloadIcon size={14} />
                      </button>
                      {item.source === 'custom' && !item.isDefault && (
                        <button
                          type="button"
                          className="btn-ghost btn-icon"
                          title={t('Delete')}
                          aria-label={t('Delete')}
                          onClick={() => setDeleting(item)}
                        >
                          <Trash2Icon size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <Empty
            action={
              <button type="button" className="primary btn-sm" onClick={() => setCreating(true)}>
                <PlusIcon size={14} />
                <span>{t('Create template')}</span>
              </button>
            }
          />
        )}
        <Pager list={list} total={query.data?.total ?? 0} />
      </QueryResult>

      {creating && (
        <TemplateCreateDrawer
          builtinThemes={builtinThemes}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false)
            setViewingId(created.id)
          }}
        />
      )}

      {viewingId && (
        <TemplateDetailDrawer
          templateId={viewingId}
          onClose={() => setViewingId(null)}
          onEdit={(tpl) => {
            setViewingId(null)
            setEditing(tpl)
          }}
          onApply={(tpl) => {
            setViewingId(null)
            setApplying(tpl)
          }}
        />
      )}

      {editing && <TemplateEditDrawer template={editing} onClose={() => setEditing(null)} />}

      {applying && <TemplateApplyDrawer template={applying} onClose={() => setApplying(null)} />}

      {deleting && (
        <ConfirmDialog
          title={t('Delete template?')}
          description={t(
            'This permanently removes the custom template. Shops already initialized from it will not be affected.',
          )}
          confirmLabel={t('Delete')}
          danger
          pending={deleteTemplate.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => deleteTemplate.mutate(deleting.id)}
        />
      )}
    </div>
  )
}

function TemplateDetailDrawer({
  templateId,
  onClose,
  onEdit,
  onApply,
}: {
  templateId: string
  onClose: () => void
  onEdit: (item: TemplateItem) => void
  onApply: (item: TemplateItem) => void
}) {
  const { t, date, number } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const detailQuery = useQuery({
    queryKey: [...templatesQueryKey, 'detail', templateId],
    queryFn: () => client.platform.templates.get({ id: templateId }),
  })

  const syncFromShop = useMutation({
    mutationFn: () => client.platform.templates.syncFromShop({ id: templateId }),
    onSuccess: async () => {
      toast.success(t('Template synced from source shop'))
      await queryClient.invalidateQueries({ queryKey: templatesQueryKey })
    },
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const exportBundle = useMutation({
    mutationFn: async (slug: string) => {
      const bundle = await client.platform.templates.export({ id: templateId })
      downloadJsonFile(`shopnex-template-${slug}.json`, bundle)
    },
    onSuccess: () => toast.success(t('Template exported')),
    onError: (err) => toast.error(errorMessage(err, t('Unknown error'))),
  })

  const tpl = detailQuery.data

  return (
    <Drawer
      title={tpl?.name ?? t('Template details')}
      subtitle={tpl ? `${tpl.slug} · ${tpl.baseThemeId}` : undefined}
      onClose={onClose}
    >
      <QueryResult query={detailQuery} rows={5}>
        {tpl && (
          <div className="stack">
            <TemplateBannerImage src={tpl.screenshotUrl} name={tpl.name} />

            <div className="actions">
              {tpl.previewUrl ? (
                <a href={tpl.previewUrl} target="_blank" rel="noreferrer" className="btn primary btn-sm">
                  <span>{t('Open live preview')}</span>
                  <ExternalLinkIcon size={13} />
                </a>
              ) : (
                <span className="muted" style={{ fontSize: '0.82rem' }}>
                  {t('No live preview URL available')}
                </span>
              )}
              <button type="button" className="btn-sm" onClick={() => onEdit(tpl)}>
                <Edit3Icon size={13} />
                <span>{t('Edit')}</span>
              </button>
              <button type="button" className="btn-sm" onClick={() => onApply(tpl)}>
                <SendIcon size={13} />
                <span>{t('Apply to shop')}</span>
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={exportBundle.isPending}
                onClick={() => exportBundle.mutate(tpl.slug)}
              >
                <DownloadIcon size={13} />
                <span>{t('Export JSON')}</span>
              </button>
              {tpl.sourceShopId && (
                <button
                  type="button"
                  className="btn-sm"
                  disabled={syncFromShop.isPending}
                  onClick={() => syncFromShop.mutate()}
                >
                  <RefreshCwIcon size={13} />
                  <span>{t('Sync from source shop')}</span>
                </button>
              )}
            </div>

            <section className="card">
              <div className="card-body">
                <dl className="definition">
                  <dt>{t('Status')}</dt>
                  <dd className="row">
                    <Status
                      value={tpl.status === 'active' ? 'active' : 'paused'}
                      label={tpl.status === 'active' ? 'Enabled' : 'Disabled'}
                    />
                    {tpl.isDefault && <Badge tone="accent">{t('Default template')}</Badge>}
                  </dd>
                  <dt>{t('Industry category')}</dt>
                  <dd>{t(CATEGORY_LABELS[tpl.category])}</dd>
                  <dt>{t('Base theme')}</dt>
                  <dd>
                    <code>{tpl.baseThemeId}</code> ({t(tpl.source === 'builtin' ? 'Built-in theme' : 'Custom blueprint')})
                  </dd>
                  {tpl.sourceShopName && (
                    <>
                      <dt>{t('Source shop')}</dt>
                      <dd>{tpl.sourceShopName}</dd>
                    </>
                  )}
                  <dt>{t('Shops using')}</dt>
                  <dd>
                    {t('{shops} initialized · {live} live theme', {
                      shops: number(tpl.shopsCount),
                      live: number(tpl.liveThemeShopsCount),
                    })}
                  </dd>
                  <dt>{t('Sort weight')}</dt>
                  <dd>{number(tpl.sortOrder)}</dd>
                  <dt>{t('Updated')}</dt>
                  <dd>{date(tpl.updatedAt)}</dd>
                  {tpl.description && (
                    <>
                      <dt>{t('Description')}</dt>
                      <dd>{tpl.description}</dd>
                    </>
                  )}
                </dl>
              </div>
            </section>

            <section className="card">
              <div className="card-header">
                <h3>{t('Included content')}</h3>
              </div>
              <div className="card-body stack-sm">
                <TemplateContentBadges stats={tpl.stats} />
                {tpl.payload.collections && tpl.payload.collections.length > 0 && (
                  <div className="cell-sub">
                    <strong>{t('Collections')}: </strong>
                    {tpl.payload.collections.map((c) => c.title).join(', ')}
                  </div>
                )}
                {tpl.payload.products && tpl.payload.products.length > 0 && (
                  <div className="cell-sub">
                    <strong>{t('Products')}: </strong>
                    {tpl.payload.products
                      .slice(0, 12)
                      .map((p) => p.title)
                      .join(', ')}
                    {tpl.payload.products.length > 12 ? ` (+${tpl.payload.products.length - 12})` : ''}
                  </div>
                )}
                {tpl.payload.pages && tpl.payload.pages.length > 0 && (
                  <div className="cell-sub">
                    <strong>{t('Pages')}: </strong>
                    {tpl.payload.pages.map((p) => p.title).join(', ')}
                  </div>
                )}
                {tpl.payload.customFields && tpl.payload.customFields.length > 0 && (
                  <div className="cell-sub">
                    <strong>{t('Custom field definitions')}: </strong>
                    {tpl.payload.customFields.map((f) => `${f.resource}.${f.key}`).join(', ')}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </QueryResult>
    </Drawer>
  )
}

function TemplateCreateDrawer({
  builtinThemes,
  onClose,
  onCreated,
}: {
  builtinThemes: BuiltinThemeMeta[]
  onClose: () => void
  onCreated: (created: Output['templates']['create']) => void
}) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const [mode, setMode] = useState<'shop' | 'theme'>('shop')
  const [shopSearch, setShopSearch] = useState('')
  const [selectedShopId, setSelectedShopId] = useState('')
  const [templateName, setTemplateName] = useState('')

  const shopsQuery = useQuery({
    queryKey: ['platform', 'shops', 'picker', shopSearch],
    queryFn: () => client.platform.shops({ limit: 50, offset: 0, search: shopSearch.trim() || undefined }),
    enabled: mode === 'shop',
  })

  const create = useMutation({
    mutationFn: (input: Input['templates']['create']) => client.platform.templates.create(input),
    onSuccess: async (result) => {
      toast.success(t('Template created'))
      await queryClient.invalidateQueries({ queryKey: templatesQueryKey })
      onCreated(result)
    },
  })

  return (
    <Drawer
      title={t('Create template')}
      subtitle={t('Manage built-in storefront themes and full-shop industry starter templates across the platform.')}
      onClose={onClose}
    >
      <div className="stack">
        <div className="filter-pills" role="group">
          <button
            type="button"
            className="pill"
            data-active={mode === 'shop'}
            onClick={() => setMode('shop')}
          >
            {t('Extract from existing shop')}
          </button>
          <button
            type="button"
            className="pill"
            data-active={mode === 'theme'}
            onClick={() => setMode('theme')}
          >
            {t('Create from base theme')}
          </button>
        </div>

        <Form
          action="Create template"
          pending={create.isPending}
          submit={(data) => {
            const extract = {
              theme: data.has('extractTheme'),
              catalog: data.has('extractCatalog'),
              customFields: data.has('extractFields'),
              content: data.has('extractContent'),
            }
            if (mode === 'shop' && !extract.theme && !extract.catalog && !extract.customFields && !extract.content) {
              toast.error(t('Select at least one item to copy'))
              return
            }
            const slug = formText(data, 'slug') || undefined
            const baseThemeId = formText(data, 'baseThemeId') || undefined
            create.mutate({
              name: templateName.trim() || formText(data, 'name'),
              slug,
              category: formText(data, 'category') as TemplateCategory,
              description: formText(data, 'description'),
              screenshotUrl: formText(data, 'screenshotUrl') || null,
              previewUrl: formText(data, 'previewUrl') || null,
              sortOrder: Number(formText(data, 'sortOrder') || '100'),
              status: (formText(data, 'status') as TemplateStatus) || 'active',
              ...(mode === 'shop'
                ? {
                    sourceShopId: selectedShopId,
                    extract,
                  }
                : {
                    baseThemeId,
                  }),
            })
          }}
        >
          {mode === 'shop' ? (
            <div className="form-section">
              <div className="form-section-head">
                <span className="form-section-title">{t('Source shop')}</span>
              </div>
              <Field
                label={t('Search')}
                value={shopSearch}
                onChange={(e) => setShopSearch(e.currentTarget.value)}
                placeholder={t('Search shops…')}
              />
              <label className="field">
                <span className="field-label">{t('Source shop')}</span>
                <select
                  value={selectedShopId}
                  onChange={(e) => {
                    const nextId = e.currentTarget.value
                    setSelectedShopId(nextId)
                    const picked = shopsQuery.data?.items.find((s) => s.id === nextId)
                    if (picked && !templateName.trim()) {
                      setTemplateName(`${picked.name} Template`)
                    }
                  }}
                  required
                >
                  <option value="">{t('Choose a reference shop…')}</option>
                  {(shopsQuery.data?.items ?? []).map((shop) => (
                    <option key={shop.id} value={shop.id}>
                      {shop.name} ({shop.subdomain} · {shop.tenantName})
                    </option>
                  ))}
                </select>
              </label>

              <div className="stack-sm">
                <span className="field-label">{t('Content to extract')}</span>
                <label className="checkbox-row">
                  <input type="checkbox" name="extractTheme" defaultChecked />
                  <span>{t('Theme design & edited code')}</span>
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" name="extractCatalog" defaultChecked />
                  <span>{t('Sample products & collections')}</span>
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" name="extractFields" defaultChecked />
                  <span>{t('Custom field definitions')}</span>
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" name="extractContent" defaultChecked />
                  <span>{t('Pages & navigation menus')}</span>
                </label>
              </div>
            </div>
          ) : (
            <div className="form-section">
              <label className="field">
                <span className="field-label">{t('Base theme')}</span>
                <select name="baseThemeId" defaultValue={builtinThemes[0]?.id ?? 'ks-bootshop'} required>
                  {builtinThemes.map((th) => (
                    <option key={th.id} value={th.id}>
                      {th.name} ({th.id})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <div className="form-section">
            <div className="form-section-head">
              <span className="form-section-title">{t('Basic info')}</span>
            </div>
            <Field
              label={t('Name')}
              name="name"
              value={templateName}
              onChange={(e) => setTemplateName(e.currentTarget.value)}
              required
              maxLength={100}
              placeholder="Fashion Boutique Starter"
            />
            <div className="grid-2">
              <Field
                label={t('Template slug')}
                name="slug"
                maxLength={64}
                placeholder="fashion-boutique"
                hint={t('Leave empty to generate automatically from the title.')}
              />
              <label className="field">
                <span className="field-label">{t('Industry category')}</span>
                <select name="category" defaultValue="general">
                  {TEMPLATE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {t(CATEGORY_LABELS[cat])}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="field">
              <span className="field-label">{t('Description')}</span>
              <textarea name="description" rows={3} maxLength={500} />
            </label>

            <Field
              label={t('Cover image URL')}
              name="screenshotUrl"
              maxLength={1000}
              placeholder="https://..."
              hint={t('Leave blank to fall back to the built-in theme screenshot.')}
            />
            <Field
              label={t('Live demo / preview URL')}
              name="previewUrl"
              maxLength={1000}
              placeholder="https://..."
              hint={t('Leave blank to fall back to the source shop or storefront URL.')}
            />

            <div className="grid-2">
              <Field
                label={t('Sort weight')}
                name="sortOrder"
                type="number"
                min={0}
                max={99999}
                defaultValue={50}
                required
                hint={t('Lower numbers appear first in template pickers.')}
              />
              <label className="field">
                <span className="field-label">{t('Status')}</span>
                <select name="status" defaultValue="active">
                  <option value="active">{t('Enabled')}</option>
                  <option value="disabled">{t('Disabled')}</option>
                </select>
              </label>
            </div>
          </div>
        </Form>

        <MutationResult mutation={create} />
      </div>
    </Drawer>
  )
}

function TemplateEditDrawer({
  template,
  onClose,
}: {
  template: TemplateItem
  onClose: () => void
}) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [coverDraft, setCoverDraft] = useState(template.customScreenshotUrl ?? '')

  const update = useMutation({
    mutationFn: (input: Input['templates']['update']) => client.platform.templates.update(input),
    onSuccess: async () => {
      toast.success(t('Template updated'))
      await queryClient.invalidateQueries({ queryKey: templatesQueryKey })
      onClose()
    },
  })

  const previewCover = coverDraft.trim() || template.screenshotUrl

  return (
    <Drawer title={t('Edit template')} subtitle={`${template.slug} · ${template.baseThemeId}`} onClose={onClose}>
      <div className="stack">
        {previewCover && <TemplateBannerImage src={previewCover} name={template.name} />}

        <Form
          action="Save"
          pending={update.isPending}
          submit={(data) => {
            update.mutate({
              id: template.id,
              name: formText(data, 'name'),
              category: formText(data, 'category') as TemplateCategory,
              description: formText(data, 'description'),
              screenshotUrl: coverDraft.trim() || null,
              previewUrl: formText(data, 'previewUrl') || null,
              sortOrder: Number(formText(data, 'sortOrder') || '100'),
            })
          }}
        >
          <Field label={t('Name')} name="name" defaultValue={template.name} required maxLength={100} />

          <div className="grid-2">
            <label className="field">
              <span className="field-label">{t('Industry category')}</span>
              <select name="category" defaultValue={template.category}>
                {TEMPLATE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {t(CATEGORY_LABELS[cat])}
                  </option>
                ))}
              </select>
            </label>
            <Field
              label={t('Sort weight')}
              name="sortOrder"
              type="number"
              min={0}
              max={99999}
              defaultValue={template.sortOrder}
              required
              hint={t('Lower numbers appear first in template pickers.')}
            />
          </div>

          <label className="field">
            <span className="field-label">{t('Description')}</span>
            <textarea name="description" rows={3} maxLength={500} defaultValue={template.description} />
          </label>

          <Field
            label={t('Cover image URL')}
            name="screenshotUrl"
            value={coverDraft}
            onChange={(e) => setCoverDraft(e.currentTarget.value)}
            maxLength={1000}
            placeholder="https://..."
            hint={t('Leave blank to fall back to the built-in theme screenshot.')}
          />

          <Field
            label={t('Live demo / preview URL')}
            name="previewUrl"
            defaultValue={template.customPreviewUrl ?? ''}
            maxLength={1000}
            placeholder="https://..."
            hint={t('Leave blank to fall back to the source shop or storefront URL.')}
          />
        </Form>

        <MutationResult mutation={update} />
      </div>
    </Drawer>
  )
}

function TemplateApplyDrawer({
  template,
  onClose,
}: {
  template: TemplateItem
  onClose: () => void
}) {
  const { t } = useAdminLocale()
  const toast = useToast()
  const queryClient = useQueryClient()

  const [shopSearch, setShopSearch] = useState('')
  const [targetShopId, setTargetShopId] = useState('')
  const [doneResult, setDoneResult] = useState<Output['templates']['apply'] | null>(null)

  const shopsQuery = useQuery({
    queryKey: ['platform', 'shops', 'apply-picker', shopSearch],
    queryFn: () =>
      client.platform.shops({
        limit: 50,
        offset: 0,
        status: 'active',
        search: shopSearch.trim() || undefined,
      }),
  })

  const apply = useMutation({
    mutationFn: (input: Input['templates']['apply']) => client.platform.templates.apply(input),
    onSuccess: async (result) => {
      setDoneResult(result)
      toast.success(t('Template applied to shop'))
      await queryClient.invalidateQueries({ queryKey: templatesQueryKey })
    },
  })

  return (
    <Drawer
      title={t('Push template to shop')}
      subtitle={`${template.name} (${template.baseThemeId})`}
      onClose={onClose}
    >
      {doneResult ? (
        <div className="stack">
          <div className="alert" data-tone="success">
            <CheckCircle2Icon size={16} />
            <div>
              <strong>{t('Template applied to shop')}</strong>
              <div className="cell-sub">
                {t('Applied theme, +{products} products, +{collections} collections, +{pages} pages', {
                  products: doneResult.applied.productsCreated,
                  collections: doneResult.applied.collectionsCreated,
                  pages: doneResult.applied.pagesUpserted,
                })}
              </div>
            </div>
          </div>
          <div className="actions">
            <button type="button" className="primary" onClick={onClose}>
              {t('Done')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <p className="card-desc">
            {t("Initialize or update a target shop with this template's theme and starter data.")}
          </p>

          <Form
            action="Apply template"
            pending={apply.isPending}
            submit={(data) => {
              const options = {
                theme: data.has('applyTheme'),
                catalog: data.has('applyCatalog'),
                customFields: data.has('applyFields'),
                content: data.has('applyContent'),
                productStatus: (formText(data, 'productStatus') as 'active' | 'draft') || 'active',
              }
              if (!options.theme && !options.catalog && !options.customFields && !options.content) {
                toast.error(t('Select at least one item to copy'))
                return
              }
              apply.mutate({
                id: template.id,
                shopId: targetShopId,
                options,
              })
            }}
          >
            <Field
              label={t('Search')}
              value={shopSearch}
              onChange={(e) => setShopSearch(e.currentTarget.value)}
              placeholder={t('Search shops…')}
            />
            <label className="field">
              <span className="field-label">{t('Target shop')}</span>
              <select
                value={targetShopId}
                onChange={(e) => setTargetShopId(e.currentTarget.value)}
                required
              >
                <option value="">{t('Choose a target shop…')}</option>
                {(shopsQuery.data?.items ?? []).map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.name} ({shop.subdomain} · {shop.tenantName})
                  </option>
                ))}
              </select>
            </label>

            <div className="stack-sm">
              <span className="field-label">{t('Content to apply')}</span>
              <label className="checkbox-row">
                <input type="checkbox" name="applyTheme" defaultChecked />
                <span>{t('Theme design & edited code')}</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  name="applyCatalog"
                  defaultChecked={template.stats.productsCount > 0 || template.stats.collectionsCount > 0}
                />
                <span>{t('Sample products & collections')}</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  name="applyFields"
                  defaultChecked={template.stats.customFieldsCount > 0}
                />
                <span>{t('Custom field definitions')}</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  name="applyContent"
                  defaultChecked={template.stats.pagesCount > 0 || template.stats.menusCount > 0}
                />
                <span>{t('Pages & navigation menus')}</span>
              </label>
            </div>

            <label className="field">
              <span className="field-label">{t('Imported product status')}</span>
              <select name="productStatus" defaultValue="active">
                <option value="active">{t('Published (Active immediately)')}</option>
                <option value="draft">{t('Draft (Review before publishing)')}</option>
              </select>
            </label>
          </Form>

          <MutationResult mutation={apply} />
        </div>
      )}
    </Drawer>
  )
}
