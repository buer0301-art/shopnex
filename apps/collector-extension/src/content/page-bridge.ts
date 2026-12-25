// Executed in the target page's MAIN JavaScript world to capture hydrated product state from
// dynamic e-commerce globals (1688, AliExpress, Shopify) and store a sanitized snapshot on
// `document.documentElement.dataset.shopnexPageState` for the isolated Content Script.

export interface PageBridgeSnapshot {
  capturedAt: number
  alibaba1688?: Record<string, unknown>
  aliexpress?: Record<string, unknown>
  shopifyMeta?: Record<string, unknown>
}

function safeClone<T>(input: T, maxDepth = 6): unknown {
  const seen = new WeakSet<object>()

  function walk(val: unknown, depth: number): unknown {
    if (val === null || val === undefined) return val
    if (typeof val === 'string') return val.slice(0, 60_000)
    if (typeof val === 'number' || typeof val === 'boolean') return val
    if (typeof val !== 'object') return undefined
    if (depth > maxDepth) return undefined
    if (seen.has(val)) return undefined
    seen.add(val)

    if (Array.isArray(val)) {
      return val.slice(0, 250).map((item) => walk(item, depth + 1))
    }

    const out: Record<string, unknown> = {}
    const entries = Object.entries(val as Record<string, unknown>).slice(0, 120)
    for (const [k, v] of entries) {
      if (typeof v === 'function') continue
      const cloned = walk(v, depth + 1)
      if (cloned !== undefined) {
        out[k] = cloned
      }
    }
    return out
  }

  return walk(input, 0)
}

function captureGlobals(): PageBridgeSnapshot {
  const win = window as unknown as Record<string, unknown>
  const snapshot: PageBridgeSnapshot = {
    capturedAt: Date.now(),
  }

  // 1688 globals (__INIT_DATA, iDetailData, iDetailConfig, __STORE_DATA)
  const initData = win.__INIT_DATA as Record<string, unknown> | undefined
  const iDetailData = win.iDetailData as Record<string, unknown> | undefined
  const iDetailConfig = win.iDetailConfig as Record<string, unknown> | undefined
  if (initData || iDetailData || iDetailConfig) {
    snapshot.alibaba1688 = {
      globalData: safeClone(initData?.globalData),
      data: safeClone(initData?.data),
      iDetailData: safeClone(iDetailData),
      iDetailConfig: safeClone(iDetailConfig),
    }
  }

  // AliExpress globals (runParams, _dida_config_._init_data_)
  const runParams = win.runParams as Record<string, unknown> | undefined
  const dida = win._dida_config_ as Record<string, unknown> | undefined
  const didaInit = dida?._init_data_ as Record<string, unknown> | undefined
  if (runParams || didaInit) {
    snapshot.aliexpress = {
      runParamsData: safeClone(runParams?.data ?? runParams),
      didaData: safeClone(didaInit?.data ?? didaInit),
    }
  }

  // Shopify globals (ShopifyAnalytics.meta, window.meta)
  const shopifyAnalytics = win.ShopifyAnalytics as Record<string, unknown> | undefined
  const winMeta = win.meta as Record<string, unknown> | undefined
  if (win.Shopify || shopifyAnalytics?.meta || winMeta?.product) {
    snapshot.shopifyMeta = {
      isShopify: true,
      meta: safeClone(shopifyAnalytics?.meta ?? winMeta),
    }
  }

  return snapshot
}

try {
  const data = captureGlobals()
  const serialized = JSON.stringify(data)
  document.documentElement.dataset.shopnexPageState = serialized
  window.postMessage({ source: 'shopnex-collector-bridge', payload: data }, '*')
} catch {
  // Ignore page sandbox edge cases
}
