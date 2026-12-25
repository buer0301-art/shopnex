import type { ApiResponse, ExtensionMessage } from '../shared/messages'
import type { ExtractedListItem, ExtractedProduct, PageContextSnapshot } from '../shared/types'
import {
  extractProductFromPage,
  inspectPage,
  scanListCardsFromPage,
} from './extractors/registry'
import type { ScannedListCard } from './extractors/generic'
import type { PageBridgeSnapshot } from './page-bridge'

const HOST_ID = 'shopnex-collector-floating-host'
const BADGE_ATTR = 'data-shopnex-card-badge'
const CARD_MARK_ATTR = 'data-shopnex-card-bound'

let listModeEnabled = false
let dismissedFloating = false
let selectedUrlSet = new Set<string>()
let cachedCards: ScannedListCard[] = []
let lastKnownUrl = window.location.href

function readBridgeSnapshot(): PageBridgeSnapshot | null {
  const raw = document.documentElement.dataset.shopnexPageState
  if (!raw) return null
  try {
    return JSON.parse(raw) as PageBridgeSnapshot
  } catch {
    return null
  }
}

async function ensureBridgeCaptured(): Promise<PageBridgeSnapshot | null> {
  const host = window.location.hostname
  if (!/1688\.com|aliexpress\./i.test(host) && !document.querySelector('script[src*="shopify"]')) {
    return readBridgeSnapshot()
  }
  try {
    await chrome.runtime.sendMessage<ExtensionMessage, unknown>({ type: 'CONTENT_RUN_MAIN_BRIDGE' })
  } catch {
    // Fallback to DOM extraction if background injection is unavailable
  }
  return readBridgeSnapshot()
}

function isShopNexAdminPage(): boolean {
  const path = window.location.pathname
  return path === '/admin' || path.startsWith('/admin/')
}

function refreshScannedCards(): ScannedListCard[] {
  const url = new URL(window.location.href)
  cachedCards = scanListCardsFromPage(document, url, readBridgeSnapshot())
  return cachedCards
}

function buildContextSnapshot(): PageContextSnapshot {
  const url = new URL(window.location.href)
  const bridge = readBridgeSnapshot()
  const { platform, pageKind } = inspectPage(url, document, bridge)
  const cards = pageKind === 'list' || listModeEnabled ? refreshScannedCards() : []
  const items: ExtractedListItem[] = cards.map((c) => c.item)

  return {
    url: url.href,
    platform,
    pageKind: cards.length >= 2 && pageKind === 'unknown' ? 'list' : pageKind,
    listModeEnabled,
    listItems: items,
    selectedUrls: [...selectedUrlSet],
  }
}

function notifySelectionChanged() {
  const items = cachedCards.map((c) => c.item)
  chrome.runtime
    .sendMessage<ExtensionMessage, unknown>({
      type: 'CONTENT_SELECTION_CHANGED',
      items,
      selectedUrls: [...selectedUrlSet],
    })
    .catch(() => undefined)
}

function clearCardOverlays() {
  for (const badge of document.querySelectorAll(`[${BADGE_ATTR}]`)) {
    badge.remove()
  }
  for (const el of document.querySelectorAll<HTMLElement>(`[${CARD_MARK_ATTR}]`)) {
    if (el.dataset.shopnexAddedRelative === '1') {
      el.style.position = ''
      delete el.dataset.shopnexAddedRelative
    }
    el.style.outline = ''
    el.style.outlineOffset = ''
    el.removeAttribute(CARD_MARK_ATTR)
  }
}

function syncCardOverlays() {
  if (!listModeEnabled) {
    clearCardOverlays()
    return
  }

  const cards = refreshScannedCards()
  for (const { element, item } of cards) {
    if (!(element instanceof HTMLElement)) continue
    const computedPos = window.getComputedStyle(element).position
    if (computedPos === 'static') {
      element.style.position = 'relative'
      element.dataset.shopnexAddedRelative = '1'
    }
    element.setAttribute(CARD_MARK_ATTR, item.url)

    const isSelected = selectedUrlSet.has(item.url)
    element.style.outline = isSelected ? '2.5px solid #2563eb' : '1px dashed rgba(37, 99, 235, 0.35)'
    element.style.outlineOffset = '2px'

    let badge = element.querySelector<HTMLButtonElement>(`button[${BADGE_ATTR}]`)
    if (!badge) {
      badge = document.createElement('button')
      badge.type = 'button'
      badge.setAttribute(BADGE_ATTR, '1')
      Object.assign(badge.style, {
        position: 'absolute',
        top: '8px',
        left: '8px',
        zIndex: '2147483640',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        padding: '4px 9px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: '600',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        cursor: 'pointer',
        border: 'none',
        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.22)',
        transition: 'all 0.15s ease',
      })
      badge.addEventListener(
        'click',
        (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          if (selectedUrlSet.has(item.url)) {
            selectedUrlSet.delete(item.url)
          } else {
            selectedUrlSet.add(item.url)
          }
          syncCardOverlays()
          renderFloatingBar()
          notifySelectionChanged()
        },
        true,
      )
      element.appendChild(badge)
    }

    badge.textContent = isSelected ? '✓ 已选采集' : '+ 勾选采集'
    badge.style.background = isSelected ? '#2563eb' : 'rgba(15, 23, 42, 0.82)'
    badge.style.color = '#ffffff'
  }
}

function renderFloatingBar() {
  if (isShopNexAdminPage() || dismissedFloating) {
    document.getElementById(HOST_ID)?.remove()
    return
  }

  const snapshot = buildContextSnapshot()
  if (snapshot.pageKind === 'unknown' && !listModeEnabled) {
    document.getElementById(HOST_ID)?.remove()
    return
  }

  let host = document.getElementById(HOST_ID)
  if (!host) {
    host = document.createElement('div')
    host.id = HOST_ID
    Object.assign(host.style, {
      position: 'fixed',
      right: '18px',
      bottom: '22px',
      zIndex: '2147483646',
    })
    host.attachShadow({ mode: 'open' })
    document.documentElement.appendChild(host)
  }

  const shadow = host.shadowRoot
  if (!shadow) return

  const totalCount = snapshot.listItems.length
  const selectedCount = selectedUrlSet.size

  shadow.innerHTML = `
    <style>
      .bar {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: #0f172a;
        color: #f8fafc;
        padding: 7px 12px;
        border-radius: 999px;
        box-shadow: 0 10px 25px rgba(15, 23, 42, 0.28), 0 0 0 1px rgba(255,255,255,0.1);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        user-select: none;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #f97316;
      }
      button {
        border: none;
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: opacity 0.15s;
      }
      button:hover { opacity: 0.92; }
      .primary {
        background: linear-gradient(135deg, #ea580c, #f97316);
        color: #fff;
      }
      .secondary {
        background: rgba(255, 255, 255, 0.12);
        color: #e2e8f0;
      }
      .close {
        background: transparent;
        color: #94a3b8;
        padding: 2px 6px;
        font-size: 14px;
      }
    </style>
    <div class="bar">
      <span class="dot"></span>
      <span style="font-weight:600;">ShopZero</span>
      ${
        snapshot.pageKind === 'detail' && !listModeEnabled
          ? `<button class="primary" id="btn-collect-single">采集此商品</button>`
          : listModeEnabled
            ? `
              <button class="secondary" id="btn-toggle-all">${selectedCount === totalCount && totalCount > 0 ? '取消全选' : `全选 (${String(totalCount)})`}</button>
              <button class="primary" id="btn-open-batch">已选 ${String(selectedCount)} 件 · 去发布</button>
              <button class="secondary" id="btn-exit-list">退出勾选</button>
            `
            : `<button class="primary" id="btn-enter-list">批量勾选采集 (${String(totalCount)} 件)</button>`
      }
      <button class="close" id="btn-dismiss" title="隐藏悬浮栏">×</button>
    </div>
  `

  shadow.getElementById('btn-collect-single')?.addEventListener('click', () => {
    chrome.runtime
      .sendMessage<ExtensionMessage, unknown>({ type: 'CONTENT_OPEN_SIDEPANEL', mode: 'single' })
      .catch(() => undefined)
  })

  shadow.getElementById('btn-enter-list')?.addEventListener('click', () => {
    listModeEnabled = true
    syncCardOverlays()
    renderFloatingBar()
    notifySelectionChanged()
    chrome.runtime
      .sendMessage<ExtensionMessage, unknown>({ type: 'CONTENT_OPEN_SIDEPANEL', mode: 'batch' })
      .catch(() => undefined)
  })

  shadow.getElementById('btn-toggle-all')?.addEventListener('click', () => {
    const items = refreshScannedCards().map((c) => c.item)
    if (selectedUrlSet.size === items.length && items.length > 0) {
      selectedUrlSet.clear()
    } else {
      selectedUrlSet = new Set(items.map((i) => i.url))
    }
    syncCardOverlays()
    renderFloatingBar()
    notifySelectionChanged()
  })

  shadow.getElementById('btn-open-batch')?.addEventListener('click', () => {
    chrome.runtime
      .sendMessage<ExtensionMessage, unknown>({ type: 'CONTENT_OPEN_SIDEPANEL', mode: 'batch' })
      .catch(() => undefined)
  })

  shadow.getElementById('btn-exit-list')?.addEventListener('click', () => {
    listModeEnabled = false
    selectedUrlSet.clear()
    syncCardOverlays()
    renderFloatingBar()
    notifySelectionChanged()
  })

  shadow.getElementById('btn-dismiss')?.addEventListener('click', () => {
    dismissedFloating = true
    renderFloatingBar()
  })
}

async function handleExtractCurrentDetail(): Promise<ApiResponse<ExtractedProduct>> {
  try {
    const bridge = await ensureBridgeCaptured()
    const url = new URL(window.location.href)
    const product = await extractProductFromPage(document, url, bridge)
    return { ok: true, data: product }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '提取页面商品数据失败'
    return { ok: false, error: msg }
  }
}

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  const msg = rawMessage as ExtensionMessage | undefined
  if (!msg || typeof msg.type !== 'string') return undefined

  if (msg.type === 'TAB_GET_CONTEXT') {
    const snapshot = buildContextSnapshot()
    const res: ApiResponse<PageContextSnapshot> = { ok: true, data: snapshot }
    sendResponse(res)
    return false
  }

  if (msg.type === 'TAB_EXTRACT_DETAIL') {
    void handleExtractCurrentDetail().then((res) => sendResponse(res))
    return true
  }

  if (msg.type === 'TAB_TOGGLE_LIST_MODE') {
    listModeEnabled = msg.enabled
    if (!listModeEnabled) {
      selectedUrlSet.clear()
    }
    syncCardOverlays()
    renderFloatingBar()
    const res: ApiResponse<PageContextSnapshot> = { ok: true, data: buildContextSnapshot() }
    sendResponse(res)
    return false
  }

  if (msg.type === 'TAB_SET_SELECTED_ITEMS') {
    selectedUrlSet = new Set(msg.urls)
    if (msg.urls.length > 0 && !listModeEnabled) {
      listModeEnabled = true
    }
    syncCardOverlays()
    renderFloatingBar()
    const res: ApiResponse<PageContextSnapshot> = { ok: true, data: buildContextSnapshot() }
    sendResponse(res)
    return false
  }

  return undefined
})

// Bootstrap floating capsule & observe SPA navigations / infinite-scroll product cards
function initContentScript() {
  if (isShopNexAdminPage()) return

  void ensureBridgeCaptured().then(() => {
    renderFloatingBar()
  })

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const observer = new MutationObserver(() => {
    if (window.location.href !== lastKnownUrl) {
      lastKnownUrl = window.location.href
      selectedUrlSet.clear()
      listModeEnabled = false
      clearCardOverlays()
    }
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      if (listModeEnabled) {
        syncCardOverlays()
      }
      renderFloatingBar()
    }, 600)
  })

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true })
  }
}

initContentScript()
