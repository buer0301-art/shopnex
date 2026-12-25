// Minimal, strictly-typed Chrome Manifest V3 declarations used by ShopNex Collector Extension

declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      tab?: tabs.Tab
      url?: string
      frameId?: number
    }

    const lastError: { message?: string } | undefined
    function getURL(path: string): string
    function sendMessage<TReq = unknown, TRes = unknown>(message: TReq): Promise<TRes>

    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined,
      ): void
      removeListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined,
      ): void
    }

    const onInstalled: {
      addListener(callback: (details: { reason: string }) => void): void
    }
  }

  namespace storage {
    interface StorageChange {
      oldValue?: unknown
      newValue?: unknown
    }

    interface StorageArea {
      get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>
      set(items: Record<string, unknown>): Promise<void>
      remove(keys: string | string[]): Promise<void>
      clear(): Promise<void>
    }

    const local: StorageArea
    const onChanged: {
      addListener(callback: (changes: Record<string, StorageChange>, areaName: string) => void): void
      removeListener(callback: (changes: Record<string, StorageChange>, areaName: string) => void): void
    }
  }

  namespace tabs {
    interface Tab {
      id?: number
      url?: string
      title?: string
      active?: boolean
      status?: 'loading' | 'complete' | 'unloaded'
      windowId?: number
    }

    function query(queryInfo: { active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean }): Promise<Tab[]>
    function get(tabId: number): Promise<Tab>
    function create(createProperties: { url: string; active?: boolean }): Promise<Tab>
    function remove(tabIds: number | number[]): Promise<void>
    function sendMessage<TReq = unknown, TRes = unknown>(tabId: number, message: TReq): Promise<TRes>

    const onUpdated: {
      addListener(
        callback: (tabId: number, changeInfo: { status?: string; url?: string }, tab: Tab) => void,
      ): void
      removeListener(
        callback: (tabId: number, changeInfo: { status?: string; url?: string }, tab: Tab) => void,
      ): void
    }

    const onActivated: {
      addListener(callback: (activeInfo: { tabId: number; windowId: number }) => void): void
      removeListener(callback: (activeInfo: { tabId: number; windowId: number }) => void): void
    }
  }

  namespace sidePanel {
    function setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>
    function open(options: { tabId?: number; windowId?: number }): Promise<void>
  }

  namespace action {
    const onClicked: {
      addListener(callback: (tab: tabs.Tab) => void): void
    }
  }

  namespace scripting {
    interface InjectionResult<T> {
      frameId: number
      result?: T
    }

    function executeScript<T = unknown>(injection: {
      target: { tabId: number }
      world?: 'ISOLATED' | 'MAIN'
      files?: string[]
      func?: () => T | Promise<T>
    }): Promise<InjectionResult<T>[]>
  }

  namespace declarativeNetRequest {
    interface RuleHeaderInfo {
      header: string
      operation: 'set' | 'remove' | 'append'
      value?: string
    }

    interface Rule {
      id: number
      priority?: number
      action: {
        type: 'modifyHeaders'
        requestHeaders?: RuleHeaderInfo[]
      }
      condition: {
        urlFilter?: string
        domains?: string[]
        requestDomains?: string[]
        resourceTypes?: string[]
      }
    }

    function updateDynamicRules(options: { removeRuleIds?: number[]; addRules?: Rule[] }): Promise<void>
  }
}
