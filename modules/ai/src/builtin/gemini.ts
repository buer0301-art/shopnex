// Google Gemini (REST API via native fetch): zero extra SDK dependencies, supports custom gateway/proxy Base URL,
// structured JSON schema outputs, and inline base64 multimodal vision.
import { z } from 'zod'
import type { AiRunRequest, AiRunResponse, AiUsage } from '@shopnex/marketplace-sdk/ai'
import { loadImage } from './image-loader'
import { GenerationError, SYSTEM, prompt, type Settings, type StructuredPrompt } from './prompts'

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

export function resolveGeminiBaseUrl(customBaseUrl?: string | null): string {
  const trimmed = customBaseUrl?.trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_GEMINI_BASE_URL
  // If the admin entered the root gateway origin (e.g. https://gemini-gateway.example.com) without /v1beta, append it
  if (!/\/v1(?:beta|alpha)?$/i.test(trimmed)) {
    return `${trimmed}/v1beta`
  }
  return trimmed
}

function stripUnsupportedSchemaKeywords(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(stripUnsupportedSchemaKeywords)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$schema' || k === 'additionalProperties') continue
    out[k] = stripUnsupportedSchemaKeywords(v)
  }
  return out
}

function explainHttpError(status: number, bodyText: string, model: string): never {
  let detail = bodyText.slice(0, 240)
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } }
    if (parsed.error?.message) detail = parsed.error.message
  } catch {
    // keep raw slice
  }
  if (status === 400 && /api_key_invalid|api key not valid/i.test(detail)) {
    throw new GenerationError('Google Gemini rejected the API key. Enter a valid key in Settings → AI.')
  }
  if (status === 401 || status === 403) {
    throw new GenerationError(`Gemini rejected the API key or denied access to ${model}.`)
  }
  if (status === 404) {
    throw new GenerationError(`Gemini model "${model}" was not found. Pick another model in Settings → AI.`)
  }
  if (status === 429) {
    throw new GenerationError('Gemini is rate limiting this API key (or quota is exhausted). Try again shortly.')
  }
  throw new GenerationError(`Gemini API error ${String(status)}: ${detail}`)
}

/** Checks the key and endpoint can access the model */
export async function verify(apiKey: string, model: string, baseUrl?: string | null) {
  const base = resolveGeminiBaseUrl(baseUrl)
  const res = await fetch(`${base}/models/${encodeURIComponent(model)}`, {
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) {
    explainHttpError(res.status, await res.text(), model)
  }
}

interface GeminiResponse {
  candidates?: {
    finishReason?: string
    content?: {
      parts?: { text?: string }[]
    }
  }[]
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
  }
}

export async function runPrompt<T>(
  apiKey: string,
  settings: Settings,
  shopId: string,
  spec: StructuredPrompt<T>,
): Promise<{ output: T; usage?: AiUsage }> {
  const { schema, text, maxTokens, images = [], system = SYSTEM } = spec
  const base = resolveGeminiBaseUrl(settings.baseUrl)

  const loadedImages = await Promise.all(images.map((url) => loadImage(shopId, url).catch(() => null)))
  const imageParts = loadedImages
    .filter((img): img is NonNullable<typeof img> => img !== null)
    .map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } }))

  const jsonSchema = stripUnsupportedSchemaKeywords(z.toJSONSchema(schema))

  const res = await fetch(`${base}/models/${encodeURIComponent(settings.model)}:generateContent`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: [...imageParts, { text }],
        },
      ],
      generationConfig: {
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
        responseJsonSchema: jsonSchema,
      },
    }),
    signal: AbortSignal.timeout(55_000),
  })

  const rawBody = await res.text()
  if (!res.ok) explainHttpError(res.status, rawBody, settings.model)

  let data: GeminiResponse
  try {
    data = JSON.parse(rawBody) as GeminiResponse
  } catch {
    throw new GenerationError('Gemini answered with invalid JSON.')
  }

  const candidate = data.candidates?.[0]
  if (candidate?.finishReason === 'SAFETY' || candidate?.finishReason === 'PROHIBITED_CONTENT') {
    throw new GenerationError('Gemini declined to generate this content.')
  }
  const answerText = candidate?.content?.parts?.map((p) => p.text ?? '').join('').trim()
  if (!answerText) {
    throw new GenerationError("Gemini's answer was empty or cut off. Try again.")
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(answerText)
  } catch {
    throw new GenerationError("Gemini's structured output was cut off. Try again.")
  }

  const checked = schema.safeParse(parsedJson)
  if (!checked.success) {
    throw new GenerationError(`Gemini output mismatch: ${checked.error.issues[0]?.message ?? 'invalid format'}`)
  }

  return {
    output: checked.data,
    usage: {
      model: settings.model,
      inputTokens: data.usageMetadata?.promptTokenCount,
      outputTokens: data.usageMetadata?.candidatesTokenCount,
    },
  }
}

export async function run(apiKey: string, settings: Settings, request: AiRunRequest): Promise<AiRunResponse> {
  return (await runPrompt(apiKey, settings, request.shopId, prompt(request, settings))) as AiRunResponse
}
