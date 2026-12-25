import type { BatchQueueState, ExtensionAuthState, PublishPreferences } from './types'

export const STORAGE_KEYS = {
  AUTH: 'shopnex_collector_auth',
  PREFS: 'shopnex_collector_prefs',
  BATCH: 'shopnex_collector_batch',
  LAST_PRODUCT: 'shopnex_collector_last_product',
} as const

export const DEFAULT_PREFERENCES: PublishPreferences = {
  status: 'draft',
  transferImages: true,
  saveSourceUrl: true,
  collectionId: null,
  pricing: {
    multiplier: 1,
    fixedAddition: 0,
    roundTo99: false,
  },
}

export const INITIAL_BATCH_STATE: BatchQueueState = {
  running: false,
  pausedReason: null,
  targetShopId: null,
  targetShopName: null,
  items: [],
}

const memoryFallback = new Map<string, unknown>()

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)
}

async function readKey<T>(key: string): Promise<T | null> {
  if (!hasChromeStorage()) {
    return (memoryFallback.get(key) as T | undefined) ?? null
  }
  const data = await chrome.storage.local.get(key)
  return (data[key] as T | undefined) ?? null
}

async function writeKey<T>(key: string, value: T): Promise<void> {
  if (!hasChromeStorage()) {
    memoryFallback.set(key, value)
    return
  }
  await chrome.storage.local.set({ [key]: value })
}

async function removeKey(key: string): Promise<void> {
  if (!hasChromeStorage()) {
    memoryFallback.delete(key)
    return
  }
  await chrome.storage.local.remove(key)
}

export async function getAuthState(): Promise<ExtensionAuthState | null> {
  return readKey<ExtensionAuthState>(STORAGE_KEYS.AUTH)
}

export async function setAuthState(state: ExtensionAuthState | null): Promise<void> {
  if (!state) {
    await removeKey(STORAGE_KEYS.AUTH)
    return
  }
  await writeKey(STORAGE_KEYS.AUTH, state)
}

export async function getPublishPreferences(): Promise<PublishPreferences> {
  const saved = await readKey<Partial<PublishPreferences>>(STORAGE_KEYS.PREFS)
  if (!saved) return DEFAULT_PREFERENCES
  return {
    ...DEFAULT_PREFERENCES,
    ...saved,
    pricing: {
      ...DEFAULT_PREFERENCES.pricing,
      ...(saved.pricing ?? {}),
    },
  }
}

export async function savePublishPreferences(prefs: PublishPreferences): Promise<void> {
  await writeKey(STORAGE_KEYS.PREFS, prefs)
}

export async function getBatchState(): Promise<BatchQueueState> {
  return (await readKey<BatchQueueState>(STORAGE_KEYS.BATCH)) ?? INITIAL_BATCH_STATE
}

export async function setBatchState(state: BatchQueueState): Promise<void> {
  await writeKey(STORAGE_KEYS.BATCH, state)
}
