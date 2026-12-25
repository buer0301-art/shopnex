import type {
  BatchQueueState,
  ExtensionAuthState,
  ExtractedListItem,
  ExtractedProduct,
  PageContextSnapshot,
  PublishPreferences,
  PublishSingleResult,
  ShopCollection,
} from './types'

export type ExtensionMessage =
  // Auth & Shop Context (SidePanel -> Background)
  | { type: 'AUTH_LOGIN'; instanceUrl: string; email: string; password: string }
  | { type: 'AUTH_REFRESH_SESSION' }
  | { type: 'AUTH_LOGOUT' }
  | { type: 'SHOP_SELECT'; shopId: string }
  | { type: 'SHOP_LIST_COLLECTIONS'; shopId: string }
  // Extraction & Page Control (SidePanel / Background <-> Content Script)
  | { type: 'TAB_GET_CONTEXT'; tabId?: number }
  | { type: 'TAB_EXTRACT_DETAIL'; tabId?: number }
  | { type: 'TAB_TOGGLE_LIST_MODE'; tabId?: number; enabled: boolean }
  | { type: 'TAB_SET_SELECTED_ITEMS'; tabId?: number; urls: string[] }
  // Content Script -> Background notifications
  | { type: 'CONTENT_OPEN_SIDEPANEL'; mode?: 'single' | 'batch' }
  | { type: 'CONTENT_SELECTION_CHANGED'; items: ExtractedListItem[]; selectedUrls: string[] }
  | { type: 'CONTENT_RUN_MAIN_BRIDGE' }
  // Publishing (SidePanel -> Background)
  | {
      type: 'PUBLISH_SINGLE'
      shopId: string
      product: ExtractedProduct
      preferences: PublishPreferences
    }
  | {
      type: 'BATCH_START'
      shopId: string
      items: ExtractedListItem[]
      preferences: PublishPreferences
    }
  | { type: 'BATCH_RESUME' }
  | { type: 'BATCH_CANCEL' }
  | { type: 'BATCH_CLEAR' }
  | { type: 'BATCH_RETRY_FAILED' }

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string; status?: number }

export type AuthLoginResponse = ApiResponse<ExtensionAuthState>
export type CollectionsResponse = ApiResponse<ShopCollection[]>
export type ExtractDetailResponse = ApiResponse<ExtractedProduct>
export type PageContextResponse = ApiResponse<PageContextSnapshot>
export type PublishSingleResponse = ApiResponse<PublishSingleResult>
export type BatchQueueResponse = ApiResponse<BatchQueueState>

export async function sendRuntimeMessage<T>(message: ExtensionMessage): Promise<ApiResponse<T>> {
  try {
    const res = await chrome.runtime.sendMessage<ExtensionMessage, ApiResponse<T> | undefined>(message)
    if (!res) {
      return { ok: false, error: '插件后台未响应，请刷新页面后重试' }
    }
    return res
  } catch (err) {
    const msg = err instanceof Error ? err.message : '消息通信失败'
    return { ok: false, error: msg }
  }
}
