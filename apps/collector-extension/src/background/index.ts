import {
  listShopCollections,
  loginToShopNex,
  logoutFromShopNex,
  refreshShopNexSession,
} from '../api/shopnex'
import type { ApiResponse, ExtensionMessage } from '../shared/messages'
import {
  getAuthState,
  savePublishPreferences,
  setAuthState,
} from '../shared/storage'
import {
  cancelBatchQueue,
  clearBatchQueue,
  resumeBatchQueue,
  retryFailedBatchItems,
  startBatchQueue,
} from './batch-queue'
import { installAntiHotlinkRules } from './image-transfer'
import { publishProductToShop } from './publish-service'

function setupSidePanelBehavior() {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined)
}

chrome.runtime.onInstalled.addListener(() => {
  setupSidePanelBehavior()
  void installAntiHotlinkRules()
})

setupSidePanelBehavior()
void installAntiHotlinkRules()

async function getActiveTabId(explicitTabId?: number): Promise<number> {
  if (typeof explicitTabId === 'number') return explicitTabId
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const tabId = tabs[0]?.id
  if (tabId === undefined) {
    throw new Error('未找到当前活动浏览器标签页')
  }
  return tabId
}

async function forwardToActiveTab<T>(explicitTabId: number | undefined, message: ExtensionMessage): Promise<ApiResponse<T>> {
  const tabId = await getActiveTabId(explicitTabId)
  // Ensure MAIN world bridge is captured on supported dynamic pages before querying detail
  if (message.type === 'TAB_EXTRACT_DETAIL') {
    await chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'MAIN',
        files: ['page-bridge.js'],
      })
      .catch(() => undefined)
  }

  try {
    const res = await chrome.tabs.sendMessage<ExtensionMessage, ApiResponse<T> | undefined>(tabId, message)
    if (!res) {
      return { ok: false, error: '当前页面不支持采集（请打开普通 http/https 商品网页并刷新重试）' }
    }
    return res
  } catch {
    // Content script might not be injected yet on a pre-opened tab: inject on demand and retry once
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      })
      const retried = await chrome.tabs.sendMessage<ExtensionMessage, ApiResponse<T> | undefined>(tabId, message)
      return retried ?? { ok: false, error: '无法连接页面采集脚本，请刷新当前商品页后重试' }
    } catch {
      return { ok: false, error: '当前浏览器系统页面无法注入采集脚本，请切换到商品网页' }
    }
  }
}

async function handleMessage(
  msg: ExtensionMessage,
  sender: chrome.runtime.MessageSender,
): Promise<ApiResponse<unknown>> {
  try {
    switch (msg.type) {
      case 'AUTH_LOGIN': {
        const state = await loginToShopNex(msg.instanceUrl, msg.email, msg.password)
        await setAuthState(state)
        return { ok: true, data: state }
      }

      case 'AUTH_REFRESH_SESSION': {
        const current = await getAuthState()
        if (!current) return { ok: false, error: '尚未登录', status: 401 }
        const refreshed = await refreshShopNexSession(current)
        await setAuthState(refreshed)
        return { ok: true, data: refreshed }
      }

      case 'AUTH_LOGOUT': {
        const current = await getAuthState()
        if (current) {
          await logoutFromShopNex(current)
        }
        await setAuthState(null)
        return { ok: true, data: { ok: true } }
      }

      case 'SHOP_SELECT': {
        const current = await getAuthState()
        if (!current) return { ok: false, error: '尚未登录', status: 401 }
        const updated = { ...current, selectedShopId: msg.shopId }
        await setAuthState(updated)
        return { ok: true, data: updated }
      }

      case 'SHOP_LIST_COLLECTIONS': {
        const current = await getAuthState()
        if (!current) return { ok: false, error: '尚未登录', status: 401 }
        const collections = await listShopCollections(current, msg.shopId)
        return { ok: true, data: collections }
      }

      case 'CONTENT_RUN_MAIN_BRIDGE': {
        const tabId = sender.tab?.id
        if (tabId !== undefined) {
          await chrome.scripting
            .executeScript({
              target: { tabId },
              world: 'MAIN',
              files: ['page-bridge.js'],
            })
            .catch(() => undefined)
        }
        return { ok: true, data: { injected: true } }
      }

      case 'CONTENT_OPEN_SIDEPANEL': {
        if (sender.tab?.windowId !== undefined) {
          await chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => undefined)
        } else if (sender.tab?.id !== undefined) {
          await chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => undefined)
        }
        return { ok: true, data: { opened: true } }
      }

      case 'CONTENT_SELECTION_CHANGED': {
        // Handled reactively by SidePanel's own runtime.onMessage listener as well
        return { ok: true, data: { received: true } }
      }

      case 'TAB_GET_CONTEXT':
      case 'TAB_EXTRACT_DETAIL':
      case 'TAB_TOGGLE_LIST_MODE':
      case 'TAB_SET_SELECTED_ITEMS': {
        return forwardToActiveTab(msg.tabId, msg)
      }

      case 'PUBLISH_SINGLE': {
        const current = await getAuthState()
        if (!current) return { ok: false, error: '登录已失效，请重新登录', status: 401 }
        await savePublishPreferences(msg.preferences)
        const result = await publishProductToShop({
          auth: current,
          shopId: msg.shopId,
          product: msg.product,
          preferences: msg.preferences,
        })
        return { ok: true, data: result }
      }

      case 'BATCH_START': {
        await savePublishPreferences(msg.preferences)
        const state = await startBatchQueue(msg.shopId, msg.items, msg.preferences)
        return { ok: true, data: state }
      }

      case 'BATCH_RESUME': {
        return { ok: true, data: await resumeBatchQueue() }
      }

      case 'BATCH_RETRY_FAILED': {
        return { ok: true, data: await retryFailedBatchItems() }
      }

      case 'BATCH_CANCEL': {
        return { ok: true, data: await cancelBatchQueue() }
      }

      case 'BATCH_CLEAR': {
        return { ok: true, data: await clearBatchQueue() }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : '操作执行失败'
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : undefined
    return { ok: false, error: message, status }
  }
}

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  const msg = rawMessage as ExtensionMessage | undefined
  if (!msg || typeof msg.type !== 'string') return undefined
  void handleMessage(msg, sender).then((res) => sendResponse(res))
  return true
})
