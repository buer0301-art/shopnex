// Settings → AI: tenant-level built-in AI configuration (set by tenant owners/admins, shared across all shops in
// the tenant). Saving checks the key & request Base URL with the provider first, so a broken setup never saves.
import { count, eq } from 'drizzle-orm'
import { shops } from '@shopnex/core/schema'
import type { Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import type { AiRunRequest, AiRunResponse } from '@shopnex/marketplace-sdk/ai'
import { isMultiTenant } from '@shopnex/tenancy'
import { assertPublicHost } from '@shopnex/webhooks/network'
import { AiError } from '../ai.errors'
import { aiSettings, type AiBuiltinProvider, type AiImageProvider } from '../ai.schema'
import { DEFAULT_GEMINI_BASE_URL } from './gemini'
import { IMAGE_PROVIDERS, runBuiltinImage, type ImageRunInput, type ImageRunOutput } from './image'
import type { Settings, StructuredPrompt } from './prompts'

export { IMAGE_PROVIDERS } from './image'
export type { AspectRatio, ImageRunInput, ImageRunOutput } from './image'
export { loadImage, tryLoadLocalOrDataImage, type LoadedImage } from './image-loader'
export { GenerationError, type StructuredPrompt } from './prompts'

/** What the settings page offers; models and defaultBaseUrl are suggestions, any custom gateway Base URL works */
export const PROVIDERS = {
  openai_compatible: {
    name: 'OpenAI Compatible (Custom Endpoint)',
    keyHint: 'OneAPI, NewAPI, DeepSeek, Qwen, OpenRouter, Ollama…',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'qwen-plus', 'gpt-4.1'],
    needsBaseUrl: true,
  },
  openai: {
    name: 'OpenAI',
    keyHint: 'platform.openai.com → API keys',
    defaultBaseUrl: 'https://api.openai.com/v1',
    models: ['gpt-6.1-sol'],
    needsBaseUrl: false,
  },
  anthropic: {
    name: 'Claude',
    keyHint: 'console.anthropic.com → API keys',
    defaultBaseUrl: 'https://api.anthropic.com',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    needsBaseUrl: false,
  },
  gemini: {
    name: 'Google Gemini',
    keyHint: 'aistudio.google.com → Get API key',
    defaultBaseUrl: DEFAULT_GEMINI_BASE_URL,
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    needsBaseUrl: false,
  },
} satisfies Record<
  AiBuiltinProvider,
  { name: string; keyHint: string; defaultBaseUrl: string; models: string[]; needsBaseUrl: boolean }
>

const defaultModel = (provider: AiBuiltinProvider) => {
  const [first] = PROVIDERS[provider].models
  if (!first) throw new Error(`No model is suggested for ${provider}`)
  return first
}

const defaultImageModel = (provider: AiImageProvider) => {
  const [first] = IMAGE_PROVIDERS[provider].models
  if (!first) throw new Error(`No image model is suggested for ${provider}`)
  return first
}

const given = (value: string | null | undefined) => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

interface BuiltinDriver {
  verify(apiKey: string, model: string, baseUrl?: string | null): Promise<void>
  run(apiKey: string, settings: Settings, request: AiRunRequest): Promise<AiRunResponse>
  runPrompt<T>(
    apiKey: string,
    settings: Settings,
    shopId: string,
    spec: StructuredPrompt<T>,
  ): Promise<{ output: T; usage?: AiRunResponse['usage'] }>
}

const load = (provider: AiBuiltinProvider): Promise<BuiltinDriver> => {
  switch (provider) {
    case 'anthropic':
      return import('./claude')
    case 'openai':
      return import('./openai')
    case 'gemini':
      return import('./gemini')
    case 'openai_compatible':
      return import('./openai-compatible')
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function tenantSettingsRow(tenantId: string, conn: Conn) {
  const [row] = await conn.select().from(aiSettings).where(eq(aiSettings.tenantId, tenantId))
  return row ?? null
}

async function shopTenantSettingsRow(shopId: string, conn: Conn) {
  const [row] = await conn
    .select({ settings: aiSettings })
    .from(shops)
    .innerJoin(aiSettings, eq(aiSettings.tenantId, shops.tenantId))
    .where(eq(shops.id, shopId))
  return row?.settings ?? null
}

async function validateBaseUrl(rawUrl: string): Promise<string> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new AiError('BASE_URL_REQUIRED', 'Enter a valid http:// or https:// request Base URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiError('BASE_URL_REQUIRED', 'Base URL must start with http:// or https://')
  }
  if (isMultiTenant) {
    try {
      await assertPublicHost(parsed)
    } catch (error) {
      throw new AiError('INVALID_PROVIDER_URL', message(error))
    }
  }
  return rawUrl.replace(/\/+$/, '')
}

// Never returns any secret key, only whether one is saved, plus how many shops in this tenant share the config
export async function getSettings(tenantId: string, conn: Conn) {
  const [row, [shopCountRow]] = await Promise.all([
    tenantSettingsRow(tenantId, conn),
    conn.select({ n: count() }).from(shops).where(eq(shops.tenantId, tenantId)),
  ])
  return {
    tenantId,
    shopsCount: Number(shopCountRow?.n ?? 0),
    settings: row && {
      provider: row.provider,
      model: row.model,
      baseUrl: row.baseUrl,
      brandVoice: row.brandVoice,
      enabled: row.enabled,
      imageProvider: row.imageProvider,
      imageModel: row.imageModel,
      imageBaseUrl: row.imageBaseUrl,
      hasImageKey: Boolean(row.imageApiKey),
    },
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id: id as AiBuiltinProvider, ...p })),
    imageProviders: Object.entries(IMAGE_PROVIDERS).map(([id, p]) => ({ id: id as AiImageProvider, ...p })),
  }
}

export interface SettingsInput {
  provider: AiBuiltinProvider
  /** Omit to keep the saved key (only while the provider stays the same) */
  apiKey?: string
  /** Omit for the provider's default */
  model?: string
  /** Required when provider === 'openai_compatible'; optional custom request gateway URL otherwise */
  baseUrl?: string | null
  brandVoice?: string
  /** Optional explicit visual provider ('gemini' | 'openai'); null/empty follows main provider when supported */
  imageProvider?: AiImageProvider | null
  imageModel?: string | null
  imageBaseUrl?: string | null
  imageApiKey?: string
}

export async function save(tenantId: string, input: SettingsInput, conn: Conn) {
  const current = await tenantSettingsRow(tenantId, conn)
  const sameProvider = current?.provider === input.provider
  const apiKey = given(input.apiKey) ?? (sameProvider ? decryptSecret(current.apiKey) : null)
  if (!apiKey) throw new AiError('KEY_REQUIRED', `Enter your ${PROVIDERS[input.provider].name} API key`)

  const rawBaseUrl =
    input.baseUrl === '' || input.baseUrl === null
      ? null
      : (given(input.baseUrl) ?? (sameProvider ? current.baseUrl : null))

  if (PROVIDERS[input.provider].needsBaseUrl && !rawBaseUrl) {
    throw new AiError('BASE_URL_REQUIRED', 'Enter the AI request Base URL (e.g. https://api.deepseek.com/v1)')
  }
  const baseUrl = rawBaseUrl ? await validateBaseUrl(rawBaseUrl) : null

  const model = given(input.model) ?? (sameProvider ? current.model : defaultModel(input.provider))

  // Resolve optional visual/media provider settings
  const imageProvider =
    input.imageProvider === undefined ? (current?.imageProvider ?? null) : (input.imageProvider ?? null)
  let imageModel: string | null = null
  let imageBaseUrl: string | null = null
  let encryptedImageKey: string | null = null

  if (imageProvider) {
    const sameImageProvider = current?.imageProvider === imageProvider
    imageModel =
      given(input.imageModel) ??
      (sameImageProvider && current.imageModel ? current.imageModel : defaultImageModel(imageProvider))
    const rawImgBase =
      input.imageBaseUrl === '' || input.imageBaseUrl === null
        ? null
        : (given(input.imageBaseUrl) ?? (sameImageProvider ? current.imageBaseUrl : null))
    imageBaseUrl = rawImgBase ? await validateBaseUrl(rawImgBase) : null

    const rawImageKey =
      given(input.imageApiKey) ??
      (sameImageProvider && current.imageApiKey ? decryptSecret(current.imageApiKey) : null)

    if (!rawImageKey && imageProvider !== input.provider) {
      throw new AiError(
        'KEY_REQUIRED',
        `Enter your ${IMAGE_PROVIDERS[imageProvider].name} API key for visual generation`,
      )
    }
    encryptedImageKey = rawImageKey ? encryptSecret(rawImageKey) : null
  }

  try {
    await (await load(input.provider)).verify(apiKey, model, baseUrl)
  } catch (error) {
    throw new AiError('INVALID_PROVIDER_KEY', `Couldn't use ${model} with this key/URL: ${message(error)}`)
  }

  const values = {
    provider: input.provider,
    model,
    baseUrl,
    brandVoice: input.brandVoice ?? current?.brandVoice ?? '',
    apiKey: encryptSecret(apiKey),
    imageProvider,
    imageModel,
    imageBaseUrl,
    imageApiKey: encryptedImageKey,
    enabled: true,
  }
  await conn
    .insert(aiSettings)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({ target: aiSettings.tenantId, set: { ...values, updatedAt: new Date() } })
  return getSettings(tenantId, conn)
}

/** Built-in AI off across all shops in the tenant: keeps the saved key for when it's turned back on */
export async function turnOff(tenantId: string, conn: Conn) {
  await conn
    .update(aiSettings)
    .set({ enabled: false, updatedAt: new Date() })
    .where(eq(aiSettings.tenantId, tenantId))
  return getSettings(tenantId, conn)
}

/** Resolves the tenant's shared built-in provider for any shop belonging to that tenant; null when off */
export async function active(shopId: string, conn: Conn) {
  const row = await shopTenantSettingsRow(shopId, conn)
  if (!row?.enabled) return null
  const settings: Settings = {
    provider: row.provider,
    model: row.model,
    baseUrl: row.baseUrl,
    brandVoice: row.brandVoice,
  }
  return {
    name: PROVIDERS[row.provider].name,
    provider: row.provider,
    model: row.model,
    brandVoice: row.brandVoice,
    run: async (request: AiRunRequest): Promise<AiRunResponse> =>
      (await load(row.provider)).run(decryptSecret(row.apiKey), settings, request),
    runStructured: async <T>(spec: StructuredPrompt<T>) =>
      (await load(row.provider)).runPrompt(decryptSecret(row.apiKey), settings, shopId, spec),
  }
}

/** Resolves the tenant's shared built-in visual/image engine for any shop belonging to that tenant */
export async function activeImage(shopId: string, conn: Conn) {
  const row = await shopTenantSettingsRow(shopId, conn)
  if (!row?.enabled) return null

  const implicitProvider: AiImageProvider | null =
    row.provider === 'gemini' || row.provider === 'openai' ? row.provider : null
  const provider = row.imageProvider ?? implicitProvider
  if (!provider) return null

  const apiKey = row.imageApiKey
    ? decryptSecret(row.imageApiKey)
    : provider === row.provider
      ? decryptSecret(row.apiKey)
      : null
  if (!apiKey) return null

  const model = row.imageModel?.trim() || defaultImageModel(provider)
  const baseUrl = row.imageBaseUrl ?? (provider === row.provider ? row.baseUrl : null)

  return {
    name: IMAGE_PROVIDERS[provider].name,
    provider,
    model,
    run: (input: ImageRunInput): Promise<ImageRunOutput> =>
      runBuiltinImage({ provider, model, apiKey, baseUrl }, input),
  }
}
