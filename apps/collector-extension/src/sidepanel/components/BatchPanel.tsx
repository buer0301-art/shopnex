import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  ListChecks,
  Loader2,
  Play,
  RotateCcw,
  ScanSearch,
  Square,
  StopCircle,
  Trash2,
  XCircle,
} from 'lucide-react'
import { useState } from 'react'
import { sendRuntimeMessage } from '../../shared/messages'
import { applyPricingRule } from '../../shared/pricing'
import type {
  BatchQueueState,
  ExtensionShop,
  ExtractedListItem,
  PageContextSnapshot,
  PublishPreferences,
} from '../../shared/types'

interface BatchPanelProps {
  selectedShop: ExtensionShop | null
  pageContext: PageContextSnapshot | null
  preferences: PublishPreferences
  batchState: BatchQueueState
  onPageContextUpdated: (snapshot: PageContextSnapshot) => void
  onBatchStateUpdated: (state: BatchQueueState) => void
}

export function BatchPanel({
  selectedShop,
  pageContext,
  preferences,
  batchState,
  onPageContextUpdated,
  onBatchStateUpdated,
}: BatchPanelProps) {
  const [scanning, setScanning] = useState(false)
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const listItems = pageContext?.listItems ?? []
  const selectedUrls = new Set(pageContext?.selectedUrls ?? [])
  const targetCurrency = selectedShop?.currency ?? 'USD'

  async function togglePageListMode(enabled: boolean) {
    setScanning(true)
    setActionError(null)
    try {
      const res = await sendRuntimeMessage<PageContextSnapshot>({
        type: 'TAB_TOGGLE_LIST_MODE',
        enabled,
      })
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      onPageContextUpdated(res.data)
    } finally {
      setScanning(false)
    }
  }

  async function syncSelectedUrls(nextUrls: string[]) {
    const res = await sendRuntimeMessage<PageContextSnapshot>({
      type: 'TAB_SET_SELECTED_ITEMS',
      urls: nextUrls,
    })
    if (res.ok) {
      onPageContextUpdated(res.data)
    }
  }

  function toggleOneItem(item: ExtractedListItem) {
    const next = new Set(selectedUrls)
    if (next.has(item.url)) {
      next.delete(item.url)
    } else {
      next.add(item.url)
    }
    void syncSelectedUrls([...next])
  }

  function selectAllOrClear() {
    if (selectedUrls.size === listItems.length && listItems.length > 0) {
      void syncSelectedUrls([])
    } else {
      void syncSelectedUrls(listItems.map((i) => i.url))
    }
  }

  async function handleStartBatch() {
    if (!selectedShop) return
    const chosen = listItems.filter((i) => selectedUrls.has(i.url))
    if (chosen.length === 0) {
      setActionError('请至少勾选 1 件商品后再启动批量采集')
      return
    }
    setStarting(true)
    setActionError(null)
    try {
      const res = await sendRuntimeMessage<BatchQueueState>({
        type: 'BATCH_START',
        shopId: selectedShop.id,
        items: chosen,
        preferences,
      })
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      onBatchStateUpdated(res.data)
    } finally {
      setStarting(false)
    }
  }

  async function handleQueueControl(type: 'BATCH_RESUME' | 'BATCH_CANCEL' | 'BATCH_CLEAR' | 'BATCH_RETRY_FAILED') {
    const res = await sendRuntimeMessage<BatchQueueState>({ type })
    if (res.ok) {
      onBatchStateUpdated(res.data)
    }
  }

  const completedCount = batchState.items.filter((i) => i.status === 'succeeded').length
  const failedCount = batchState.items.filter((i) => i.status === 'failed').length

  return (
    <div className="flex flex-1 flex-col space-y-3.5 overflow-y-auto p-3.5">
      {/* Section 1: Active Batch Queue Monitor (shown when items exist in queue) */}
      {batchState.items.length > 0 ? (
        <div className="rounded-xl border border-blue-200 bg-white p-3 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-slate-900">
                批量发布队列 → {batchState.targetShopName ?? '目标店铺'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                成功 {completedCount} / {batchState.items.length} 件
                {failedCount > 0 ? ` · 失败 ${String(failedCount)} 件` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {batchState.running ? (
                <button
                  type="button"
                  onClick={() => void handleQueueControl('BATCH_CANCEL')}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
                >
                  <StopCircle className="h-3 w-3" />
                  <span>停止</span>
                </button>
              ) : (
                <>
                  {failedCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => void handleQueueControl('BATCH_RETRY_FAILED')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>重试失败</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleQueueControl('BATCH_CLEAR')}
                    title="清空队列记录"
                    className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Progress Bar */}
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-blue-600 transition-all"
              style={{
                width: `${String(Math.round((completedCount / Math.max(1, batchState.items.length)) * 100))}%`,
              }}
            />
          </div>

          {batchState.pausedReason ? (
            <div className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>{batchState.pausedReason}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleQueueControl('BATCH_RESUME')}
                className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
              >
                <Play className="h-3 w-3" />
                <span>继续执行队列</span>
              </button>
            </div>
          ) : null}

          <div className="mt-2.5 max-h-52 space-y-1.5 overflow-y-auto">
            {batchState.items.map((job) => (
              <div
                key={job.url}
                className="flex items-center gap-2 rounded-lg border border-slate-100 bg-slate-50/70 p-2 text-[11px]"
              >
                {job.imageUrl ? (
                  <img src={job.imageUrl} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" />
                ) : (
                  <div className="h-9 w-9 shrink-0 rounded-md bg-slate-200" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-slate-800">{job.title}</div>
                  <div className="mt-0.5 flex items-center gap-1 text-[10px]">
                    {job.status === 'succeeded' ? (
                      <span className="inline-flex items-center gap-0.5 font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        {job.progressText}
                      </span>
                    ) : job.status === 'failed' ? (
                      <span className="inline-flex items-center gap-0.5 text-red-600">
                        <XCircle className="h-3 w-3" />
                        {job.error || '发布失败'}
                      </span>
                    ) : job.status === 'extracting' ||
                      job.status === 'uploading_images' ||
                      job.status === 'publishing' ? (
                      <span className="inline-flex items-center gap-1 font-medium text-blue-600">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        {job.progressText}
                      </span>
                    ) : (
                      <span className="text-slate-500">{job.progressText}</span>
                    )}
                  </div>
                </div>
                {job.adminUrl ? (
                  <a
                    href={job.adminUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="在店铺后台查看商品"
                    className="shrink-0 rounded-md bg-white p-1.5 text-blue-600 ring-1 ring-slate-200 hover:bg-blue-50"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Section 2: Current List/Search Page Scanner & Picker */}
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <ListChecks className="h-4 w-4 text-blue-600" />
            <span>本页商品列表 ({listItems.length} 件)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void togglePageListMode(!(pageContext?.listModeEnabled ?? false))}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                pageContext?.listModeEnabled
                  ? 'bg-slate-200 text-slate-800 hover:bg-slate-300'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              <ScanSearch className="h-3 w-3" />
              <span>{pageContext?.listModeEnabled ? '关闭网页勾选框' : '扫描并开启网页勾选'}</span>
            </button>
          </div>
        </div>

        {actionError ? (
          <div className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">
            {actionError}
          </div>
        ) : null}

        {listItems.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            打开 Shopify 集合页、1688 搜索/店铺页、速卖通搜索页或独立站分类列表页，点击“扫描并开启网页勾选”即可在网页卡片或此处批量勾选商品。
          </div>
        ) : (
          <>
            <div className="mt-2.5 flex items-center justify-between border-y border-slate-100 py-1.5 text-[11px]">
              <button
                type="button"
                onClick={selectAllOrClear}
                className="inline-flex cursor-pointer items-center gap-1 font-medium text-blue-600 hover:underline"
              >
                {selectedUrls.size === listItems.length ? (
                  <>
                    <CheckSquare className="h-3.5 w-3.5" />
                    <span>取消全选</span>
                  </>
                ) : (
                  <>
                    <Square className="h-3.5 w-3.5" />
                    <span>全选本页 ({listItems.length} 件)</span>
                  </>
                )}
              </button>
              <span className="text-slate-500">已勾选 {selectedUrls.size} 件</span>
            </div>

            <div className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
              {listItems.map((item) => {
                const checked = selectedUrls.has(item.url)
                const converted =
                  item.price !== null ? applyPricingRule(item.price, preferences.pricing) : null
                return (
                  <div
                    key={item.url}
                    onClick={() => toggleOneItem(item)}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-2 transition ${
                      checked ? 'border-blue-500 bg-blue-50/40' : 'border-slate-100 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => undefined}
                      className="h-3.5 w-3.5 shrink-0 accent-blue-600"
                    />
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
                    ) : (
                      <div className="h-10 w-10 shrink-0 rounded-md bg-slate-100" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-slate-800">{item.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px]">
                        {item.priceText ? <span className="text-slate-400">源价 {item.priceText}</span> : null}
                        {converted !== null ? (
                          <span className="font-semibold text-blue-700">
                            → {targetCurrency} {converted.toFixed(2)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            <button
              type="button"
              disabled={starting || batchState.running || selectedUrls.size === 0 || !selectedShop}
              onClick={() => void handleStartBatch()}
              className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {starting || batchState.running ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>
                {batchState.running
                  ? '批量采集队列运行中...'
                  : selectedShop
                    ? `批量采集并发布 (${String(selectedUrls.size)} 件) →「${selectedShop.name}」`
                    : '请先选择目标店铺'}
              </span>
            </button>
          </>
        )}
      </div>
    </div>
  )
}
