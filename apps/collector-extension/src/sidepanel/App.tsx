import { FileText, ListChecks, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { sendRuntimeMessage, type ExtensionMessage } from '../shared/messages'
import {
  DEFAULT_PREFERENCES,
  getAuthState,
  getBatchState,
  getPublishPreferences,
  INITIAL_BATCH_STATE,
  savePublishPreferences,
  STORAGE_KEYS,
} from '../shared/storage'
import type {
  BatchQueueState,
  ExtensionAuthState,
  ExtractedProduct,
  PageContextSnapshot,
  PublishPreferences,
  ShopCollection,
} from '../shared/types'
import { BatchPanel } from './components/BatchPanel'
import { LoginView } from './components/LoginView'
import { PricingBar } from './components/PricingBar'
import { ShopSelector } from './components/ShopSelector'
import { SingleEditor } from './components/SingleEditor'

type WorkbenchTab = 'single' | 'batch'

export function App() {
  const [initializing, setInitializing] = useState(true)
  const [auth, setAuth] = useState<ExtensionAuthState | null>(null)
  const [refreshingSession, setRefreshingSession] = useState(false)
  const [collections, setCollections] = useState<ShopCollection[]>([])
  const [preferences, setPreferences] = useState<PublishPreferences>(DEFAULT_PREFERENCES)
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('single')

  const [pageContext, setPageContext] = useState<PageContextSnapshot | null>(null)
  const [currentProduct, setCurrentProduct] = useState<ExtractedProduct | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [extractError, setExtractError] = useState<string | null>(null)
  const [batchState, setBatchState] = useState<BatchQueueState>(INITIAL_BATCH_STATE)

  const selectedShop =
    auth?.shops.find((s) => s.id === auth.selectedShopId) ?? auth?.shops[0] ?? null

  const loadCollectionsForShop = useCallback(async (shopId: string) => {
    const res = await sendRuntimeMessage<ShopCollection[]>({
      type: 'SHOP_LIST_COLLECTIONS',
      shopId,
    })
    if (res.ok) {
      setCollections(res.data)
    } else {
      setCollections([])
    }
  }, [])

  const inspectActiveTab = useCallback(async (autoExtractDetail = false) => {
    const ctxRes = await sendRuntimeMessage<PageContextSnapshot>({ type: 'TAB_GET_CONTEXT' })
    if (!ctxRes.ok) {
      setPageContext(null)
      return
    }
    setPageContext(ctxRes.data)
    if (ctxRes.data.listModeEnabled || ctxRes.data.selectedUrls.length > 0) {
      setActiveTab('batch')
      return
    }
    if (ctxRes.data.pageKind === 'detail' && autoExtractDetail) {
      setExtracting(true)
      setExtractError(null)
      const detailRes = await sendRuntimeMessage<ExtractedProduct>({ type: 'TAB_EXTRACT_DETAIL' })
      setExtracting(false)
      if (detailRes.ok) {
        setCurrentProduct(detailRes.data)
      }
    }
  }, [])

  const extractCurrentTabDetail = useCallback(async () => {
    setExtracting(true)
    setExtractError(null)
    try {
      const res = await sendRuntimeMessage<ExtractedProduct>({ type: 'TAB_EXTRACT_DETAIL' })
      if (!res.ok) {
        setExtractError(res.error)
        return
      }
      setCurrentProduct(res.data)
    } finally {
      setExtracting(false)
    }
  }, [])

  // Initial bootstrap
  useEffect(() => {
    void (async () => {
      const [savedAuth, savedPrefs, savedBatch] = await Promise.all([
        getAuthState(),
        getPublishPreferences(),
        getBatchState(),
      ])
      setPreferences(savedPrefs)
      setBatchState(savedBatch)
      if (savedBatch.running) {
        setActiveTab('batch')
      }

      if (savedAuth) {
        setAuth(savedAuth)
        const refreshRes = await sendRuntimeMessage<ExtensionAuthState>({ type: 'AUTH_REFRESH_SESSION' })
        if (refreshRes.ok) {
          setAuth(refreshRes.data)
        } else if (refreshRes.status === 401) {
          setAuth(null)
        }
      }
      setInitializing(false)
      void inspectActiveTab(true)
    })()
  }, [inspectActiveTab])

  // Load collections whenever selected shop changes
  useEffect(() => {
    if (!selectedShop) {
      setCollections([])
      return
    }
    void loadCollectionsForShop(selectedShop.id)
  }, [selectedShop, loadCollectionsForShop])

  // Subscribe to storage updates (batch queue live progress) & runtime messages (list checkbox clicks)
  useEffect(() => {
    if (typeof chrome === 'undefined') return undefined

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return
      const batchChange = changes[STORAGE_KEYS.BATCH]
      if (batchChange?.newValue) {
        setBatchState(batchChange.newValue as BatchQueueState)
      }
    }

    const handleRuntimeMessage = (rawMsg: unknown) => {
      const msg = rawMsg as ExtensionMessage | undefined
      if (!msg) return undefined
      if (msg.type === 'CONTENT_SELECTION_CHANGED') {
        setPageContext((prev) =>
          prev
            ? { ...prev, listModeEnabled: true, listItems: msg.items, selectedUrls: msg.selectedUrls }
            : {
                url: '',
                platform: msg.items[0]?.sourcePlatform ?? 'generic',
                pageKind: 'list',
                listModeEnabled: true,
                listItems: msg.items,
                selectedUrls: msg.selectedUrls,
              },
        )
      } else if (msg.type === 'CONTENT_OPEN_SIDEPANEL') {
        if (msg.mode === 'batch') {
          setActiveTab('batch')
          void inspectActiveTab(false)
        } else if (msg.mode === 'single') {
          setActiveTab('single')
          void extractCurrentTabDetail()
        }
      }
      return undefined
    }

    const handleTabActivated = () => {
      void inspectActiveTab(false)
    }

    const handleTabUpdated = (_tabId: number, changeInfo: { status?: string }, tab: chrome.tabs.Tab) => {
      if (changeInfo.status === 'complete' && tab.active) {
        void inspectActiveTab(false)
      }
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    chrome.runtime.onMessage.addListener(handleRuntimeMessage)
    chrome.tabs.onActivated.addListener(handleTabActivated)
    chrome.tabs.onUpdated.addListener(handleTabUpdated)

    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange)
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage)
      chrome.tabs.onActivated.removeListener(handleTabActivated)
      chrome.tabs.onUpdated.removeListener(handleTabUpdated)
    }
  }, [inspectActiveTab, extractCurrentTabDetail])

  async function handleSelectShop(shopId: string) {
    const res = await sendRuntimeMessage<ExtensionAuthState>({ type: 'SHOP_SELECT', shopId })
    if (res.ok) {
      setAuth(res.data)
      // Clear previous shop's collection selection
      const nextPrefs = { ...preferences, collectionId: null }
      setPreferences(nextPrefs)
      void savePublishPreferences(nextPrefs)
    }
  }

  function handlePreferencesChange(next: PublishPreferences) {
    setPreferences(next)
    void savePublishPreferences(next)
  }

  async function handleRefreshSession() {
    setRefreshingSession(true)
    try {
      const res = await sendRuntimeMessage<ExtensionAuthState>({ type: 'AUTH_REFRESH_SESSION' })
      if (res.ok) {
        setAuth(res.data)
      } else if (res.status === 401) {
        setAuth(null)
      }
    } finally {
      setRefreshingSession(false)
    }
  }

  async function handleLogout() {
    await sendRuntimeMessage({ type: 'AUTH_LOGOUT' })
    setAuth(null)
    setCurrentProduct(null)
  }

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center text-xs text-slate-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-blue-600" />
        <span>正在加载工作台...</span>
      </div>
    )
  }

  if (!auth) {
    return <LoginView onLoggedIn={(nextAuth) => setAuth(nextAuth)} />
  }

  const selectedListCount = pageContext?.selectedUrls.length ?? 0

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <ShopSelector
        auth={auth}
        selectedShop={selectedShop}
        collections={collections}
        selectedCollectionId={preferences.collectionId}
        refreshing={refreshingSession}
        onSelectShop={(id) => void handleSelectShop(id)}
        onSelectCollection={(colId) => handlePreferencesChange({ ...preferences, collectionId: colId })}
        onRefreshSession={() => void handleRefreshSession()}
        onLogout={() => void handleLogout()}
      />

      <PricingBar
        preferences={preferences}
        targetCurrency={selectedShop?.currency ?? 'USD'}
        sourceCurrency={currentProduct?.currency}
        onChange={handlePreferencesChange}
      />

      {/* Mode Switch Tabs */}
      <div className="grid grid-cols-2 border-b border-slate-200 bg-white px-3.5 pt-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('single')}
          className={`flex cursor-pointer items-center justify-center gap-1.5 border-b-2 pb-2 text-xs font-semibold transition ${
            activeTab === 'single'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <FileText className="h-3.5 w-3.5" />
          <span>单品采集编辑</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('batch')}
          className={`flex cursor-pointer items-center justify-center gap-1.5 border-b-2 pb-2 text-xs font-semibold transition ${
            activeTab === 'batch'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <ListChecks className="h-3.5 w-3.5" />
          <span>列表批量采集</span>
          {selectedListCount > 0 || batchState.running ? (
            <span className="rounded-full bg-blue-600 px-1.5 py-0.2 text-[10px] text-white">
              {batchState.running ? '运行中' : selectedListCount}
            </span>
          ) : null}
        </button>
      </div>

      {activeTab === 'single' ? (
        <SingleEditor
          selectedShop={selectedShop}
          product={currentProduct}
          extracting={extracting}
          extractError={extractError}
          preferences={preferences}
          onExtractCurrentTab={() => void extractCurrentTabDetail()}
          onChangeProduct={setCurrentProduct}
        />
      ) : (
        <BatchPanel
          selectedShop={selectedShop}
          pageContext={pageContext}
          preferences={preferences}
          batchState={batchState}
          onPageContextUpdated={setPageContext}
          onBatchStateUpdated={setBatchState}
        />
      )}
    </div>
  )
}
