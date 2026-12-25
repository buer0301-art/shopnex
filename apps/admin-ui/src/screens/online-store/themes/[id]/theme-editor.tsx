// Theme editor (Shopify-style): sections on the left, the real storefront in the middle, the selected
// section's (or the theme's) settings on the right. Every change autosaves the draft and reloads the
// preview; Publish makes the draft what buyers see (for an unpublished copy: it becomes the live theme).
import { useAdminLocale } from '@shopnex/admin-i18n/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeftIcon,
  CopyIcon,
  ExternalLinkIcon,
  HistoryIcon,
  Maximize2Icon,
  Minimize2Icon,
  MonitorIcon,
  PaletteIcon,
  Redo2Icon,
  Share2Icon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  Undo2Icon,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  APP_BLOCK_SECTION_DEFINITION,
  APP_BLOCK_SECTION_TYPE,
  MAX_SECTION_BLOCKS,
  THEME_PREVIEW_PARAM,
  THEME_STATIC_PAGE,
  applyPreset,
  resolveDocument,
  resolveGlobalSections,
  resolveSettings,
  type ThemeBlock,
  type ThemeDefinition,
  type ThemeDocument,
  type ThemeSection,
  type ThemeSettingValue,
} from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import { Workspace, WorkspaceBody } from '@/components/admin/workspace'
import { WorkspaceTabs } from '@/components/admin/workspace-tabs'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate } from '@/lib/format'
import { client, orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import { AiPageBuilderDialog, AiThemePalette } from './ai-theme'
import { PreviewFrame } from './preview-frame'
import { ThemeHeader, ThemeSaveStatus, ViewControls, type SaveState } from './theme-header'
import { ItemList, SectionList } from './section-list'
import { SettingFields } from './setting-fields'
import { StylePicker } from './style-picker'
import { PreviewPageSelect } from '../preview-page-select'
import { customPageKey, previewPagePath, type PreviewCatalog } from '../preview-pages'

const HOME = 'home'
const AUTOSAVE_MS = 700
const MAX_HISTORY = 50
const HISTORY_MERGE_MS = 400

type Props = {
  definition: ThemeDefinition
  previewCatalog: PreviewCatalog
  storefrontUrl: string
  /** The library copy being edited */
  theme: { id: string; name: string; live: boolean }
  initialDraft: ThemeDocument
  initialPublished: ThemeDocument | null
}

// jsonb doesn't keep key order, so compare documents with sorted keys
const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )

const newSectionId = () => `s${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
const newBlockId = () => `b${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`

export function ThemeEditor({
  definition: rawDefinition,
  previewCatalog,
  storefrontUrl,
  theme,
  initialDraft,
  initialPublished,
}: Props) {
  const { t, locale } = useAdminLocale()
  const definition = useMemo<ThemeDefinition>(
    () =>
      APP_BLOCK_SECTION_TYPE in rawDefinition.sections
        ? rawDefinition
        : {
            ...rawDefinition,
            sections: {
              ...rawDefinition.sections,
              [APP_BLOCK_SECTION_TYPE]: APP_BLOCK_SECTION_DEFINITION,
            },
          },
    [rawDefinition],
  )
  const id = theme.id
  const [live, setLive] = useState(theme.live)
  // As the storefront reads them (sections saved before blocks get theirs, the theme's global sections are complete), and
  // both the same way, so an untouched theme isn't "changed". Nothing is saved until the merchant edits.
  const [draft, setDraft] = useState(() => resolveDocument(definition, initialDraft))
  const [published, setPublished] = useState(() => initialPublished && resolveDocument(definition, initialPublished))
  const [page, setPage] = useState(HOME in definition.pages ? HOME : (Object.keys(definition.pages)[0] ?? HOME))
  const [previewTarget, setPreviewTarget] = useState<string | null>(null)
  const [customPageMode, setCustomPageMode] = useState(false)
  const [selected, setSelected] = useState<string | null>(null) // section id; null = theme settings
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null) // a block of the selected section
  const [device, setDevice] = useState<'desktop' | 'tablet' | 'mobile'>('desktop')
  const [fullscreen, setFullscreen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareHours, setShareHours] = useState('24')
  const [shareResult, setShareResult] = useState<{ url: string; expiresAt: Date } | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const queryClient = useQueryClient()
  // On a phone one pane is shown at a time; from md up all three are
  const [pane, setPane] = useState<'sections' | 'preview' | 'settings'>('sections')
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [reloadKey, setReloadKey] = useState(0)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [history, setHistory] = useState<{ past: ThemeDocument[]; future: ThemeDocument[] }>({ past: [], future: [] })
  const lastEditAt = useRef(0)

  // ── autosave: one request at a time, always the latest document ──
  const latest = useRef(draft)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const inFlight = useRef<Promise<void> | null>(null)
  const dirty = useRef(false)

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    if (inFlight.current) await inFlight.current
    if (!dirty.current) return true
    dirty.current = false
    setSaveState('saving')
    let ok = true
    inFlight.current = client.admin.themes
      .saveDraft({ id, document: latest.current })
      .then(() => {
        setReloadKey((k) => k + 1)
      })
      .catch((error) => {
        ok = false
        dirty.current = true
        toast.error(error instanceof Error ? error.message : t('Could not save'))
      })
      .finally(() => {
        inFlight.current = null
      })
    await inFlight.current
    // More edits may have arrived while saving
    if (ok && dirty.current) return flush()
    setSaveState(ok ? 'saved' : 'error')
    return ok
  }, [id, t])

  const applyDraft = useCallback(
    (next: ThemeDocument) => {
      latest.current = next
      dirty.current = true
      setDraft(next)
      setSaveState('pending')
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, AUTOSAVE_MS)
    },
    [flush],
  )

  const update = useCallback(
    (next: ThemeDocument, options?: { merge?: boolean }) => {
      const prev = latest.current
      const now = Date.now()
      const shouldMerge = options?.merge && now - lastEditAt.current < HISTORY_MERGE_MS
      lastEditAt.current = now
      setHistory((current) => {
        if (shouldMerge && current.past.length > 0) return { past: current.past, future: [] }
        const past = [...current.past.slice(-(MAX_HISTORY - 1)), prev]
        return { past, future: [] }
      })
      applyDraft(next)
    },
    [applyDraft],
  )

  const canUndo = history.past.length > 0
  const canRedo = history.future.length > 0

  const undo = useCallback(() => {
    setHistory((current) => {
      if (!current.past.length) return current
      const previous = current.past[current.past.length - 1]!
      const nextPast = current.past.slice(0, -1)
      const nextFuture = [latest.current, ...current.future].slice(0, MAX_HISTORY)
      lastEditAt.current = 0
      applyDraft(previous)
      return { past: nextPast, future: nextFuture }
    })
  }, [applyDraft])

  const redo = useCallback(() => {
    setHistory((current) => {
      if (!current.future.length) return current
      const [next, ...restFuture] = current.future
      const nextPast = [...current.past.slice(-(MAX_HISTORY - 1)), latest.current]
      lastEditAt.current = 0
      applyDraft(next!)
      return { past: nextPast, future: restFuture }
    })
  }, [applyDraft])

  // Keyboard shortcuts: Cmd/Ctrl+Z (undo), Cmd/Ctrl+Shift+Z or Ctrl+Y (redo) when not typing inside a field
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (!(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key === 'z' && !event.shiftKey) {
        if (!history.past.length) return
        event.preventDefault()
        undo()
      } else if ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey && !event.metaKey)) {
        if (!history.future.length) return
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [history.past.length, history.future.length, undo, redo])

  // Leaving with unsaved edits: let the browser ask
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current || inFlight.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  // ── document edits ──
  // A page the merchant hasn't edited yet shows the theme's default sections (as the storefront does)
  const activePageHandle =
    page === 'page'
      ? (previewCatalog.pages.find((p) => p.handle === previewTarget)?.handle ?? previewCatalog.pages[0]?.handle ?? null)
      : null
  const activePageKey = page === 'page' && customPageMode && activePageHandle ? customPageKey(activePageHandle) : page
  const pageSections = (id: string) => draft.pages[id]?.sections ?? definition.pages[id]?.sections ?? []
  const setPageSections = (id: string, next: ThemeSection[], options?: { merge?: boolean }) =>
    update({ ...draft, pages: { ...draft.pages, [id]: { sections: next } } }, options)
  const sections = pageSections(activePageKey)
  const setSections = (next: ThemeSection[], options?: { merge?: boolean }) => setPageSections(activePageKey, next, options)
  // The theme's global sections ({% section %}), pinned above every page's own: a group the merchant can edit and
  // hide here, whichever page is open. Which sections it holds is the theme's to say.
  const groupDefinition = definition.pages[THEME_STATIC_PAGE]
  // Complete: a theme saved before it had a global section (the footer) still lists it, as the storefront shows it
  const group = groupDefinition ? resolveGlobalSections(definition, draft.pages[THEME_STATIC_PAGE]?.sections) : []
  // Which list a global section is in is its definition's to say (the footer group, else the header's)
  const inFooter = (s: ThemeSection) => definition.sections[s.type]?.group === 'footer'
  const headerGroup = group.filter((s) => !inFooter(s))
  const footerGroup = group.filter(inFooter)
  const setGroup = (header: ThemeSection[], footer: ThemeSection[]) =>
    setPageSections(THEME_STATIC_PAGE, [...header, ...footer])
  const pagePath = previewPagePath(page, definition, previewCatalog, previewTarget)
  const sectionNames = Object.fromEntries(Object.entries(definition.sections).map(([type, def]) => [type, def.name]))
  // A group of global sections: fixed by the theme (no Add button), the merchant can reorder and hide them
  const groupList = (
    title: string | undefined,
    items: ThemeSection[],
    onChange: (next: ThemeSection[]) => void,
    className: string,
  ) =>
    items.length > 0 && (
      <div className={className}>
        <h2 className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
        <ItemList
          items={items}
          names={sectionNames}
          noun="section"
          addable={[]}
          canAdd={false}
          selectedId={selected}
          onSelect={(id) => {
            setSelected(id)
            setSelectedBlockId(null)
            setPane('settings')
          }}
          onChange={onChange}
          onAdd={() => {}}
        />
      </div>
    )

  function addSection(type: string) {
    const section: ThemeSection = {
      id: newSectionId(),
      type,
      settings: resolveSettings(definition.sections[type]!.settings),
    }
    // After the selected section, else at the end
    const index = sections.findIndex((s) => s.id === selected)
    const at = index === -1 ? sections.length : index + 1
    setSections([...sections.slice(0, at), section, ...sections.slice(at)])
    setSelected(section.id)
    setPane('settings')
  }

  function removeSection(id: string) {
    setSections(sections.filter((s) => s.id !== id))
    setSelected(null)
    setSelectedBlockId(null)
    setPane('sections')
  }

  function duplicateSection(sectionId: string) {
    const index = sections.findIndex((s) => s.id === sectionId)
    if (index === -1) return
    const source = sections[index]!
    const limit = definition.sections[source.type]?.limit
    if (limit != null && sections.filter((s) => s.type === source.type).length >= limit) return
    const copy: ThemeSection = {
      ...source,
      id: newSectionId(),
      settings: structuredClone(source.settings),
      ...(source.blocks && {
        blocks: source.blocks.map((b) => ({
          ...b,
          id: newBlockId(),
          settings: structuredClone(b.settings),
        })),
      }),
    }
    setSections([...sections.slice(0, index + 1), copy, ...sections.slice(index + 1)])
    setSelected(copy.id)
    setSelectedBlockId(null)
    setPane('settings')
  }

  const inPage = sections.some((s) => s.id === selected)
  const selectedSection = (inPage ? sections : group).find((s) => s.id === selected) ?? null
  // A section of the group is saved on the global page, whichever page is open
  const isGlobal = !!selectedSection && !inPage
  const ownerSections = isGlobal ? group : sections
  const setOwnerSections = (next: ThemeSection[], options?: { merge?: boolean }) =>
    setPageSections(isGlobal ? THEME_STATIC_PAGE : activePageKey, next, options)
  const selectedDefinition = selectedSection ? definition.sections[selectedSection.type] : undefined

  function setSectionSetting(id: string, value: ThemeSettingValue) {
    if (!selectedSection || !selectedDefinition) return
    const settings = { ...resolveSettings(selectedDefinition.settings, selectedSection.settings), [id]: value }
    setOwnerSections(
      ownerSections.map((s) => (s.id === selectedSection.id ? { ...s, settings } : s)),
      { merge: typeof value === 'string' },
    )
  }

  // ── blocks of the selected section ──
  const blocks = selectedSection?.blocks ?? []
  const setBlocks = (next: ThemeBlock[], options?: { merge?: boolean }) => {
    if (!selectedSection) return
    setOwnerSections(
      ownerSections.map((s) => (s.id === selectedSection.id ? { ...s, blocks: next } : s)),
      options,
    )
  }
  const selectedBlock = blocks.find((b) => b.id === selectedBlockId) ?? null
  const blockDefinition = selectedBlock ? selectedDefinition?.blocks[selectedBlock.type] : undefined
  const blockTypes = Object.entries(selectedDefinition?.blocks ?? {})
  const blocksFull = blocks.length >= (selectedDefinition?.max_blocks ?? MAX_SECTION_BLOCKS)

  function addBlock(type: string) {
    const definitionOfType = selectedDefinition?.blocks[type]
    if (!definitionOfType) return
    const block: ThemeBlock = { id: newBlockId(), type, settings: resolveSettings(definitionOfType.settings) }
    setBlocks([...blocks, block])
    setSelectedBlockId(block.id)
  }

  // A click on a section (or one of its blocks) in the preview opens it here
  function pick(sectionId: string, blockId?: string) {
    if (!sections.some((s) => s.id === sectionId) && !group.some((s) => s.id === sectionId)) return
    setSelected(sectionId)
    setSelectedBlockId(blockId ?? null)
    setPane('settings')
  }

  function removeBlock(id: string) {
    setBlocks(blocks.filter((b) => b.id !== id))
    setSelectedBlockId(null)
  }

  function duplicateBlock(blockId: string) {
    if (blocksFull) return
    const index = blocks.findIndex((b) => b.id === blockId)
    if (index === -1) return
    const source = blocks[index]!
    const limit = selectedDefinition?.blocks[source.type]?.limit
    if (limit != null && blocks.filter((b) => b.type === source.type).length >= limit) return
    const copy: ThemeBlock = {
      ...source,
      id: newBlockId(),
      settings: structuredClone(source.settings),
    }
    setBlocks([...blocks.slice(0, index + 1), copy, ...blocks.slice(index + 1)])
    setSelectedBlockId(copy.id)
  }

  function setBlockSetting(id: string, value: ThemeSettingValue) {
    if (!selectedBlock || !blockDefinition) return
    const settings = { ...resolveSettings(blockDefinition.settings, selectedBlock.settings), [id]: value }
    setBlocks(
      blocks.map((b) => (b.id === selectedBlock.id ? { ...b, settings } : b)),
      { merge: typeof value === 'string' },
    )
  }

  function setThemeSetting(id: string, value: ThemeSettingValue) {
    update(
      { ...draft, settings: { ...resolveSettings(definition.settings, draft.settings), [id]: value } },
      { merge: typeof value === 'string' },
    )
  }

  function applyThemeSettingsPatch(patch: Record<string, ThemeSettingValue>) {
    update({ ...draft, settings: { ...resolveSettings(definition.settings, draft.settings), ...patch } })
  }

  function setStyle(presetId: string | null) {
    update(applyPreset(definition, draft, presetId))
  }

  // ── publish / discard ──
  // An unpublished copy can always be published: that makes it the live theme
  const unpublished = !live || published === null || stable(draft) !== stable(published)

  const publish = useMutation({
    mutationFn: async () => {
      // Always save first: a shop that never edited has no draft on the server yet
      dirty.current = true
      if (!(await flush())) throw new Error(t('Save failed, so nothing was published'))
      return client.admin.themes.publish({ id })
    },
    onSuccess: () => {
      setPublished(latest.current)
      setConfirmPublish(false)
      toast.success(
        live ? t('Published: your storefront shows these changes now') : t('{name} is now your live theme', { name: theme.name }),
      )
      setLive(true)
      void queryClient.invalidateQueries({ queryKey: orpc.admin.themes.revisions.queryKey({ input: { id } }) })
    },
    onError: (error) => toast.error(error.message),
  })

  const discard = useMutation({
    mutationFn: async () => {
      clearTimeout(timer.current)
      dirty.current = false
      if (inFlight.current) await inFlight.current
      return client.admin.themes.discardDraft({ id })
    },
    onSuccess: ({ draft: saved }) => {
      const restored = resolveDocument(definition, saved)
      latest.current = restored
      setDraft(restored)
      setHistory({ past: [], future: [] })
      lastEditAt.current = 0
      setSaveState('saved')
      setSelected(null)
      setSelectedBlockId(null)
      setConfirmDiscard(false)
      setReloadKey((k) => k + 1)
      toast.success(t('Changes discarded'))
    },
    onError: (error) => toast.error(error.message),
  })

  const createShareLink = useMutation({
    mutationFn: async (ttlHours: number) => {
      if (dirty.current) await flush()
      const { token, expiresAt } = await client.admin.themes.previewToken({ id, ttlHours })
      const url = `${storefrontUrl.replace(/\/$/, '')}${pagePath}?${THEME_PREVIEW_PARAM}=${encodeURIComponent(token)}`
      return { url, expiresAt }
    },
    onSuccess: (result) => setShareResult(result),
    onError: (error) => toast.error(error instanceof Error ? error.message : t('Could not create preview link')),
  })

  const revisions = useQuery({
    ...orpc.admin.themes.revisions.queryOptions({ input: { id } }),
    enabled: historyOpen,
  })

  const restoreRevision = useMutation({
    mutationFn: async ({ revisionId, publishNow }: { revisionId: string; publishNow: boolean }) => {
      clearTimeout(timer.current)
      dirty.current = false
      if (inFlight.current) await inFlight.current
      return client.admin.themes.restoreRevision({ id, revisionId, publish: publishNow })
    },
    onSuccess: (result, vars) => {
      const restored = resolveDocument(definition, result.draft)
      latest.current = restored
      setDraft(restored)
      if (vars.publishNow) {
        setPublished(restored)
        setLive(true)
      }
      setHistory({ past: [], future: [] })
      lastEditAt.current = 0
      setSaveState('saved')
      setSelected(null)
      setSelectedBlockId(null)
      setReloadKey((k) => k + 1)
      setHistoryOpen(false)
      void queryClient.invalidateQueries({ queryKey: orpc.admin.themes.revisions.queryKey({ input: { id } }) })
      toast.success(vars.publishNow ? t('Rolled back and published') : t('Revision restored to draft'))
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : t('Could not restore revision')),
  })

  return (
    // Fill the dashboard's content area edge to edge (its header is h-12, padding p-4 / md:p-6)
    <Workspace>
      {/* Title and actions go in the admin's top bar, like every other page */}
      <ThemeHeader
        id={id}
        mode="visual"
        name={`${theme.name} · ${definition.pages[page]?.name ?? page}`}
        live={live}
        actions={
          <>
            <ThemeSaveStatus state={saveState} live={live} unpublished={unpublished} />
            <AiPageBuilderDialog
              themeId={id}
              pageKey={activePageKey}
              pageName={definition.pages[page]?.name ?? page}
              definition={definition}
              document={draft}
              onApply={(nextDoc) => {
                setSelected(null)
                setSelectedBlockId(null)
                update(nextDoc)
              }}
            />
            <ViewControls>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={!canUndo}
                onClick={undo}
                aria-label={t('Undo')}
                title={t('Undo')}
              >
                <Undo2Icon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={!canRedo}
                onClick={redo}
                aria-label={t('Redo')}
                title={t('Redo')}
              >
                <Redo2Icon />
              </Button>
            </ViewControls>
            <ViewControls className="max-md:hidden">
              {(['desktop', 'tablet', 'mobile'] as const).map((d) => (
                <Button
                  key={d}
                  variant={device === d ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  onClick={() => setDevice(d)}
                  aria-label={
                    d === 'desktop' ? t('Desktop preview') : d === 'tablet' ? t('Tablet preview') : t('Mobile preview')
                  }
                  title={
                    d === 'desktop' ? t('Desktop preview') : d === 'tablet' ? t('Tablet preview') : t('Mobile preview')
                  }
                >
                  {d === 'desktop' ? <MonitorIcon /> : d === 'tablet' ? <TabletIcon /> : <SmartphoneIcon />}
                </Button>
              ))}
              <Button
                variant={fullscreen ? 'secondary' : 'ghost'}
                size="icon-sm"
                onClick={() => setFullscreen((f) => !f)}
                aria-label={fullscreen ? t('Exit fullscreen') : t('Fullscreen preview')}
                title={fullscreen ? t('Exit fullscreen') : t('Fullscreen preview')}
              >
                {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
              </Button>
            </ViewControls>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setHistoryOpen(true)}
              aria-label={t('Version history')}
              title={t('Version history')}
            >
              <HistoryIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setShareResult(null)
                setShareOpen(true)
                createShareLink.mutate(Number(shareHours))
              }}
              aria-label={t('Share preview')}
              title={t('Share preview')}
            >
              <Share2Icon />
            </Button>
            {live && published && unpublished && (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(true)}>
                {t('Discard')}
              </Button>
            )}
            <Button
              size="sm"
              disabled={!unpublished || publish.isPending}
              onClick={() => (live ? publish.mutate() : setConfirmPublish(true))}
            >
              {publish.isPending ? t('Publishing…') : t('Publish')}
            </Button>
          </>
        }
      />

      <WorkspaceTabs
        tabs={[
          { id: 'sections', label: t('Sections') },
          { id: 'preview', label: t('Preview') },
          { id: 'settings', label: t('Settings') },
        ]}
        value={pane}
        onChange={setPane}
      />

      <WorkspaceBody>
        <aside
          className={cn(
            'w-full shrink-0 space-y-4 overflow-y-auto border-r p-3 md:w-64',
            pane !== 'sections' && 'max-md:hidden',
            fullscreen && 'md:hidden',
          )}
        >
          <div>
            {definition.pages && (
              <PreviewPageSelect
                definition={definition}
                catalog={previewCatalog}
                value={page}
                targetHandle={previewTarget}
                onChange={(value) => {
                  setPage(value)
                  setPreviewTarget(null)
                  setCustomPageMode(false)
                  setSelected(null)
                  setSelectedBlockId(null)
                }}
                onTargetChange={(handle) => {
                  setPreviewTarget(handle)
                  setSelected(null)
                  setSelectedBlockId(null)
                }}
                className="mb-3 w-full"
              />
            )}
            {page === 'page' && activePageHandle && (
              <label className="mb-3 flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={customPageMode}
                  onChange={(e) => {
                    setCustomPageMode(e.target.checked)
                    setSelected(null)
                    setSelectedBlockId(null)
                  }}
                  className="size-3.5 accent-primary"
                />
                <span>{t('Custom layout for this page only')}</span>
              </label>
            )}
            {groupList(groupDefinition?.name ? t(groupDefinition.name) : undefined, headerGroup, (next) => setGroup(next, footerGroup), 'mb-4')}
            <h2 className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('Sections')}</h2>
            <SectionList
              definition={definition}
              sections={sections}
              selectedId={selected}
              onSelect={(id) => {
                setSelected(id)
                setSelectedBlockId(null)
                setPane('settings')
              }}
              onChange={setSections}
              onAdd={addSection}
              onDuplicate={duplicateSection}
            />
            {groupList(t('Footer'), footerGroup, (next) => setGroup(headerGroup, next), 'mt-4')}
          </div>
          <button
            type="button"
            onClick={() => {
              setSelected(null)
              setSelectedBlockId(null)
              setPane('settings')
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm font-medium',
              selected === null && 'border-primary ring-1 ring-primary',
            )}
          >
            <PaletteIcon className="size-4 text-muted-foreground" />
            {t('Theme settings')}
          </button>
        </aside>

        <main className={cn('min-w-0 flex-1', pane !== 'preview' && 'max-md:hidden')}>
          <PreviewFrame
            storefrontUrl={storefrontUrl}
            copyId={id}
            reloadKey={reloadKey}
            selectedSectionId={selected}
            selectedBlockId={selectedBlockId}
            onPick={pick}
            path={pagePath}
            device={device}
          />
        </main>

        <aside
          className={cn(
            'w-full shrink-0 overflow-y-auto border-l p-4 md:w-80',
            pane !== 'settings' && 'max-md:hidden',
            fullscreen && 'md:hidden',
          )}
        >
          {selectedSection && selectedBlock ? (
            <div className="space-y-4">
              <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setSelectedBlockId(null)}>
                <ChevronLeftIcon />
                {selectedDefinition?.name ?? t('Section')}
              </Button>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">
                  {blockDefinition?.name ?? t('Unknown block ({type})', { type: selectedBlock.type })}
                </h2>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => removeBlock(selectedBlock.id)}
                  aria-label={t('Remove block')}
                  title={t('Remove block')}
                >
                  <Trash2Icon />
                </Button>
              </div>
              {blockDefinition ? (
                <SettingFields
                  fields={blockDefinition.settings}
                  values={resolveSettings(blockDefinition.settings, selectedBlock.settings)}
                  onChange={setBlockSetting}
                  themeId={id}
                  sectionName={selectedDefinition?.name}
                  storefrontUrl={storefrontUrl}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t('The theme no longer has this block, so the storefront skips it. You can remove it.')}
                </p>
              )}
            </div>
          ) : selectedSection ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">
                  {selectedDefinition?.name ?? t('Unknown section ({type})', { type: selectedSection.type })}
                </h2>
                {!isGlobal && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => removeSection(selectedSection.id)}
                    aria-label={t('Remove section')}
                    title={t('Remove section')}
                  >
                    <Trash2Icon />
                  </Button>
                )}
              </div>
              {selectedDefinition ? (
                <>
                  {selectedDefinition.settings.length > 0 || blockTypes.length === 0 ? (
                    <SettingFields
                      fields={selectedDefinition.settings}
                      values={resolveSettings(selectedDefinition.settings, selectedSection.settings)}
                      onChange={setSectionSetting}
                      themeId={id}
                      sectionName={selectedDefinition.name}
                      storefrontUrl={storefrontUrl}
                    />
                  ) : null}
                  {blockTypes.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('Blocks')}
                      </h3>
                      <ItemList
                        items={blocks}
                        names={Object.fromEntries(blockTypes.map(([type, def]) => [type, def.name]))}
                        noun="block"
                        addable={blockTypes.map(([type, def]) => ({
                          type,
                          name: def.name,
                          full: def.limit != null && blocks.filter((b) => b.type === type).length >= def.limit,
                        }))}
                        disableAdd={blocksFull}
                        onDuplicate={duplicateBlock}
                        canDuplicate={(block) => {
                          if (blocksFull) return false
                          const limit = selectedDefinition.blocks[block.type]?.limit
                          return limit == null || blocks.filter((b) => b.type === block.type).length < limit
                        }}
                        onRemove={removeBlock}
                        selectedId={selectedBlockId}
                        onSelect={setSelectedBlockId}
                        onChange={setBlocks}
                        onAdd={addBlock}
                      />
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t('The theme no longer has this section, so the storefront skips it. You can remove it.')}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{t('Theme settings')}</h2>
                <AiThemePalette
                  themeId={id}
                  colorFields={definition.settings.filter((f) => f.type === 'color')}
                  onApply={applyThemeSettingsPatch}
                />
              </div>
              <StylePicker definition={definition} current={draft.preset} onApply={setStyle} />
              <SettingFields
                fields={definition.settings}
                values={resolveSettings(definition.settings, draft.settings)}
                onChange={setThemeSetting}
                themeId={id}
                storefrontUrl={storefrontUrl}
              />
            </div>
          )}
        </aside>
      </WorkspaceBody>

      <Dialog open={confirmPublish} onOpenChange={setConfirmPublish}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Publish {name}?', { name: theme.name })}</DialogTitle>
            <DialogDescription>
              {t('It replaces your current theme, so buyers see it right away. The theme it replaces stays in your library.')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button disabled={publish.isPending} onClick={() => publish.mutate()}>
              {publish.isPending ? t('Publishing…') : t('Publish')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Discard unpublished changes?')}</DialogTitle>
            <DialogDescription>{t('The editor goes back to what your storefront shows now.')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t('Keep editing')}</DialogClose>
            <Button variant="destructive" disabled={discard.isPending} onClick={() => discard.mutate()}>
              {t('Discard changes')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Share preview link')}</DialogTitle>
            <DialogDescription>
              {t('Anyone with this link can view your current draft without admin access.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Select
                items={[
                  { value: '1', label: t('Expires in 1 hour') },
                  { value: '24', label: t('Expires in 24 hours') },
                  { value: '168', label: t('Expires in 7 days') },
                ]}
                value={shareHours}
                onValueChange={(next) => {
                  if (!next) return
                  setShareHours(String(next))
                  createShareLink.mutate(Number(next))
                }}
              >
                <SelectTrigger className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">{t('Expires in 1 hour')}</SelectItem>
                  <SelectItem value="24">{t('Expires in 24 hours')}</SelectItem>
                  <SelectItem value="168">{t('Expires in 7 days')}</SelectItem>
                </SelectContent>
              </Select>
              {shareResult && (
                <span className="text-xs text-muted-foreground">
                  {t('Valid until {date}', { date: formatDate(shareResult.expiresAt, locale) })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input readOnly value={shareResult?.url ?? (createShareLink.isPending ? t('Generating link…') : '')} className="font-mono text-xs" />
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={!shareResult}
                onClick={async () => {
                  if (!shareResult) return
                  await navigator.clipboard.writeText(shareResult.url)
                  toast.success(t('Preview link copied'))
                }}
                aria-label={t('Copy link')}
                title={t('Copy link')}
              >
                <CopyIcon />
              </Button>
              {shareResult && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  nativeButton={false}
                  render={<a href={shareResult.url} target="_blank" rel="noopener noreferrer" />}
                  aria-label={t('Open preview')}
                  title={t('Open preview')}
                >
                  <ExternalLinkIcon />
                </Button>
              )}
            </div>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t('Close')}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Version history')}</DialogTitle>
            <DialogDescription>
              {t('Published snapshots of this theme. Restore one to your draft or roll back immediately.')}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {revisions.isPending ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('Loading…')}</p>
            ) : !revisions.data?.length ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('No published versions yet.')}</p>
            ) : (
              revisions.data.map((rev, index) => (
                <div key={rev.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {formatDate(rev.createdAt, locale)}
                      {index === 0 && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">({t('Latest')})</span>
                      )}
                    </p>
                    {rev.note && <p className="truncate text-xs text-muted-foreground">{rev.note}</p>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={restoreRevision.isPending}
                      onClick={() => restoreRevision.mutate({ revisionId: rev.id, publishNow: false })}
                    >
                      {t('Restore draft')}
                    </Button>
                    <Button
                      size="xs"
                      disabled={restoreRevision.isPending}
                      onClick={() => restoreRevision.mutate({ revisionId: rev.id, publishNow: true })}
                    >
                      {t('Rollback & publish')}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t('Close')}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Workspace>
  )
}
