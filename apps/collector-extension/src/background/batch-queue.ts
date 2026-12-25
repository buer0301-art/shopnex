import { fetchShopifyProductByUrl } from '../content/extractors/shopify'
import type { ApiResponse, ExtensionMessage } from '../shared/messages'
import { getAuthState, getBatchState, getPublishPreferences, INITIAL_BATCH_STATE, setBatchState } from '../shared/storage'
import type {
  BatchJobItem,
  BatchQueueState,
  ExtractedListItem,
  ExtractedProduct,
  PublishPreferences,
} from '../shared/types'
import { publishProductToShop } from './publish-service'

const VERIFICATION_URL_PATTERN =
  /sec\.1688\.com|login\.1688\.com|login\.taobao\.com|login\.aliexpress\.|punish|captcha|baxia|verify/i

let isWorkerLoopActive = false
let cancelRequested = false

function buildFallbackProductFromCard(item: ExtractedListItem): ExtractedProduct {
  return {
    sourceUrl: item.url,
    sourcePlatform: item.sourcePlatform,
    title: item.title,
    descriptionHtml: '',
    currency: item.currency,
    price: item.price ?? 0,
    images: item.imageUrl ? [{ url: item.imageUrl, selected: true }] : [],
    options: [],
    variants: [],
    tags: [item.sourcePlatform],
  }
}

async function waitForTabComplete(tabId: number, timeoutMs = 22_000): Promise<chrome.tabs.Tab | null> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId)
      if (tab.status === 'complete') {
        // Allow brief hydration window for SPA frameworks on 1688 / AliExpress
        await new Promise((r) => setTimeout(r, 1100))
        return await chrome.tabs.get(tabId)
      }
    } catch {
      return null
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return chrome.tabs.get(tabId).catch(() => null)
}

type DetailExtractOutcome =
  | { kind: 'ok'; product: ExtractedProduct }
  | { kind: 'verification_required'; message: string }

async function resolveFullProductForBatchItem(item: ExtractedListItem): Promise<DetailExtractOutcome> {
  // Fast path: Shopify JSON endpoint needs no browser tab at all
  if (item.sourcePlatform === 'shopify') {
    const viaJson = await fetchShopifyProductByUrl(item.url, item.currency)
    if (viaJson) return { kind: 'ok', product: viaJson }
  }

  // Controlled background tab extraction for 1688 / AliExpress / generic sites
  let createdTabId: number | undefined
  try {
    const tab = await chrome.tabs.create({ url: item.url, active: false })
    createdTabId = tab.id
    if (createdTabId === undefined) {
      return { kind: 'ok', product: buildFallbackProductFromCard(item) }
    }

    const loadedTab = await waitForTabComplete(createdTabId)
    const finalUrl = loadedTab?.url ?? ''

    // Never attempt to bypass login/CAPTCHA gates: pause cleanly and let the user handle it in the tab
    if (VERIFICATION_URL_PATTERN.test(finalUrl)) {
      createdTabId = undefined // Keep tab open for the user to inspect
      return {
        kind: 'verification_required',
        message: '源站要求完成人工访问验证或登录，请在已打开的标签页完成后点击“继续队列”',
      }
    }

    // Inject MAIN world bridge ignoring page CSP
    await chrome.scripting
      .executeScript({
        target: { tabId: createdTabId },
        world: 'MAIN',
        files: ['page-bridge.js'],
      })
      .catch(() => undefined)

    const response = await chrome.tabs
      .sendMessage<ExtensionMessage, ApiResponse<ExtractedProduct>>(createdTabId, {
        type: 'TAB_EXTRACT_DETAIL',
      })
      .catch(() => null)

    if (response?.ok) {
      // If detail page returned 0 price while list card had a clear price, preserve list price fallback
      if (response.data.price === 0 && item.price !== null && item.price > 0) {
        response.data.price = item.price
      }
      return { kind: 'ok', product: response.data }
    }

    return { kind: 'ok', product: buildFallbackProductFromCard(item) }
  } finally {
    if (createdTabId !== undefined) {
      await chrome.tabs.remove(createdTabId).catch(() => undefined)
    }
  }
}

async function updateItemInState(index: number, patch: Partial<BatchJobItem>): Promise<BatchQueueState> {
  const current = await getBatchState()
  const nextItems = current.items.map((it, idx) => (idx === index ? { ...it, ...patch } : it))
  const next: BatchQueueState = { ...current, items: nextItems }
  await setBatchState(next)
  return next
}

async function runBatchLoop(preferencesSnapshot?: PublishPreferences): Promise<void> {
  if (isWorkerLoopActive) return
  isWorkerLoopActive = true
  cancelRequested = false

  try {
    const prefs = preferencesSnapshot ?? (await getPublishPreferences())

    while (!cancelRequested) {
      const auth = await getAuthState()
      const state = await getBatchState()
      if (!auth || !state.targetShopId) {
        await setBatchState({ ...state, running: false, pausedReason: '登录会话已失效，请重新登录' })
        break
      }

      const nextIdx = state.items.findIndex((i) => i.status === 'queued')
      if (nextIdx === -1) {
        await setBatchState({ ...state, running: false })
        break
      }

      const item = state.items[nextIdx]!
      await updateItemInState(nextIdx, {
        status: 'extracting',
        progressText: '正在提取商品完整规格与详情...',
        error: undefined,
      })

      const extracted = await resolveFullProductForBatchItem({
        id: item.url,
        url: item.url,
        title: item.title,
        imageUrl: item.imageUrl,
        priceText: '',
        price: item.fallbackPrice,
        sourcePlatform: item.sourcePlatform,
      })

      if (extracted.kind === 'verification_required') {
        const pausedState = await updateItemInState(nextIdx, {
          status: 'paused_verification',
          progressText: '等待人工完成源站验证',
        })
        await setBatchState({
          ...pausedState,
          running: false,
          pausedReason: extracted.message,
        })
        break
      }

      if (cancelRequested) break

      try {
        const published = await publishProductToShop({
          auth,
          shopId: state.targetShopId,
          product: extracted.product,
          preferences: prefs,
          onStage: (stageText) => {
            void updateItemInState(nextIdx, {
              status: stageText.includes('图片') ? 'uploading_images' : 'publishing',
              progressText: stageText,
            })
          },
        })

        await updateItemInState(nextIdx, {
          title: published.title,
          status: 'succeeded',
          progressText:
            published.totalImages > 0
              ? `已发布（转存图片 ${String(published.uploadedImages)}/${String(published.totalImages)}）`
              : '已发布',
          productId: published.productId,
          productSlug: published.slug,
          adminUrl: published.adminUrl,
          storefrontUrl: published.storefrontUrl,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : '发布失败'
        await updateItemInState(nextIdx, {
          status: 'failed',
          progressText: '发布失败',
          error: message,
        })
      }

      // Gentle pacing between items to respect target & source rate limits
      await new Promise((r) => setTimeout(r, 450))
    }
  } finally {
    isWorkerLoopActive = false
    if (cancelRequested) {
      const current = await getBatchState()
      await setBatchState({ ...current, running: false, pausedReason: '已手动停止批量队列' })
    }
  }
}

export async function startBatchQueue(
  shopId: string,
  items: ExtractedListItem[],
  preferences: PublishPreferences,
): Promise<BatchQueueState> {
  const auth = await getAuthState()
  const shop = auth?.shops.find((s) => s.id === shopId)
  if (!auth || !shop) {
    throw new Error('请先登录并选择有效的目标店铺')
  }
  if (items.length === 0) {
    throw new Error('请至少勾选 1 件待采集商品')
  }

  const nextState: BatchQueueState = {
    running: true,
    pausedReason: null,
    targetShopId: shop.id,
    targetShopName: shop.name,
    items: items.map((item) => ({
      url: item.url,
      title: item.title,
      imageUrl: item.imageUrl,
      fallbackPrice: item.price,
      sourcePlatform: item.sourcePlatform,
      status: 'queued',
      progressText: '排队等待中',
    })),
  }

  await setBatchState(nextState)
  void runBatchLoop(preferences)
  return nextState
}

export async function resumeBatchQueue(): Promise<BatchQueueState> {
  const current = await getBatchState()
  const nextItems = current.items.map((it) =>
    it.status === 'paused_verification' ? { ...it, status: 'queued' as const, progressText: '排队等待中' } : it,
  )
  const nextState: BatchQueueState = {
    ...current,
    running: true,
    pausedReason: null,
    items: nextItems,
  }
  await setBatchState(nextState)
  void runBatchLoop()
  return nextState
}

export async function retryFailedBatchItems(): Promise<BatchQueueState> {
  const current = await getBatchState()
  const nextItems = current.items.map((it) =>
    it.status === 'failed' || it.status === 'paused_verification'
      ? { ...it, status: 'queued' as const, progressText: '等待重试', error: undefined }
      : it,
  )
  const nextState: BatchQueueState = {
    ...current,
    running: true,
    pausedReason: null,
    items: nextItems,
  }
  await setBatchState(nextState)
  void runBatchLoop()
  return nextState
}

export async function cancelBatchQueue(): Promise<BatchQueueState> {
  cancelRequested = true
  const current = await getBatchState()
  const next: BatchQueueState = { ...current, running: false, pausedReason: '已停止队列' }
  await setBatchState(next)
  return next
}

export async function clearBatchQueue(): Promise<BatchQueueState> {
  cancelRequested = true
  await setBatchState(INITIAL_BATCH_STATE)
  return INITIAL_BATCH_STATE
}
