// Built-in visual generation & editing engine (product retouching, in-image text translation, banner generation).
// Supports Google Gemini Image (Nano Banana) and OpenAI Image (gpt-image-1), including custom tenant Base URLs.
import OpenAI, { toFile } from 'openai'
import type { AiUsage } from '@shopnex/marketplace-sdk/ai'
import type { AiImageProvider } from '../ai.schema'
import { DEFAULT_GEMINI_BASE_URL, resolveGeminiBaseUrl } from './gemini'
import type { LoadedImage } from './image-loader'
import { GenerationError } from './prompts'

export const IMAGE_PROVIDERS = {
  gemini: {
    name: 'Google Gemini (Nano Banana)',
    keyHint: 'aistudio.google.com → Get API key',
    defaultBaseUrl: DEFAULT_GEMINI_BASE_URL,
    models: ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview'],
  },
  openai: {
    name: 'OpenAI Image',
    keyHint: 'platform.openai.com → API keys',
    defaultBaseUrl: 'https://api.openai.com/v1',
    models: ['gpt-image-1'],
  },
} satisfies Record<AiImageProvider, { name: string; keyHint: string; defaultBaseUrl: string; models: string[] }>

export type AspectRatio = '1:1' | '4:5' | '16:9' | '21:9'

export interface ImageRunInput {
  prompt: string
  sourceImages?: LoadedImage[]
  aspectRatio?: AspectRatio
}

export interface ImageRunOutput {
  bytes: Uint8Array<ArrayBuffer>
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  usage: AiUsage
}

export interface ImageEngineConfig {
  provider: AiImageProvider
  model: string
  apiKey: string
  baseUrl?: string | null
}

interface GeminiImageResponse {
  candidates?: {
    finishReason?: string
    content?: {
      parts?: {
        text?: string
        inlineData?: { mimeType?: string; data?: string }
      }[]
    }
  }[]
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
  }
}

async function runGeminiImage(config: ImageEngineConfig, input: ImageRunInput): Promise<ImageRunOutput> {
  const base = resolveGeminiBaseUrl(config.baseUrl)
  const parts = [
    ...(input.sourceImages ?? []).map((img) => ({
      inlineData: { mimeType: img.mimeType, data: img.base64 },
    })),
    { text: input.prompt },
  ]

  const call = (withAspect: boolean) =>
    fetch(`${base}/models/${encodeURIComponent(config.model)}:generateContent`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          ...(withAspect && input.aspectRatio ? { imageConfig: { aspectRatio: input.aspectRatio } } : {}),
        },
      }),
      signal: AbortSignal.timeout(110_000),
    })

  let res = await call(Boolean(input.aspectRatio))
  if (res.status === 400 && input.aspectRatio) {
    res = await call(false)
  }

  const raw = await res.text()
  if (!res.ok) {
    let detail = raw.slice(0, 240)
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } }
      if (parsed.error?.message) detail = parsed.error.message
    } catch {
      // keep raw
    }
    throw new GenerationError(`Gemini image generation failed (${String(res.status)}): ${detail}`)
  }

  const data = JSON.parse(raw) as GeminiImageResponse
  const candidate = data.candidates?.[0]
  if (candidate?.finishReason === 'SAFETY' || candidate?.finishReason === 'PROHIBITED_CONTENT') {
    throw new GenerationError('Gemini declined this image request due to safety filters.')
  }

  const imgPart = candidate?.content?.parts?.find((p) => p.inlineData?.data)
  if (!imgPart?.inlineData?.data) {
    throw new GenerationError('Gemini did not return an image. Try clarifying your instructions.')
  }

  const buf = Buffer.from(imgPart.inlineData.data, 'base64')
  const bytes = new Uint8Array(new ArrayBuffer(buf.byteLength))
  bytes.set(buf)
  const rawMime = imgPart.inlineData.mimeType?.toLowerCase()
  const mimeType =
    rawMime === 'image/jpeg' || rawMime === 'image/webp' ? rawMime : ('image/png' as const)

  return {
    bytes,
    mimeType,
    usage: {
      model: config.model,
      inputTokens: data.usageMetadata?.promptTokenCount,
      outputTokens: data.usageMetadata?.candidatesTokenCount,
    },
  }
}

function openaiSize(aspectRatio?: AspectRatio): '1024x1024' | '1536x1024' | '1024x1536' {
  if (aspectRatio === '16:9' || aspectRatio === '21:9') return '1536x1024'
  if (aspectRatio === '4:5') return '1024x1536'
  return '1024x1024'
}

async function runOpenAiImage(config: ImageEngineConfig, input: ImageRunInput): Promise<ImageRunOutput> {
  const sdk = new OpenAI({
    apiKey: config.apiKey,
    ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
    timeout: 110_000,
    maxRetries: 0,
  })
  const size = openaiSize(input.aspectRatio)
  const sources = input.sourceImages ?? []

  try {
    let b64: string | undefined
    if (sources.length > 0) {
      const files = await Promise.all(
        sources.map((src, idx) => {
          const ext = src.mimeType.split('/')[1] ?? 'png'
          return toFile(src.bytes, `source-${String(idx)}.${ext}`, { type: src.mimeType })
        }),
      )
      const edited = await sdk.images.edit({
        model: config.model,
        image: files.length === 1 ? files[0]! : files,
        prompt: input.prompt,
        size,
        n: 1,
      })
      b64 = edited.data?.[0]?.b64_json
    } else {
      const generated = await sdk.images.generate({
        model: config.model,
        prompt: input.prompt,
        size,
        n: 1,
      })
      b64 = generated.data?.[0]?.b64_json
    }

    if (!b64) {
      throw new GenerationError('OpenAI did not return image data.')
    }
    const buf = Buffer.from(b64, 'base64')
    const bytes = new Uint8Array(new ArrayBuffer(buf.byteLength))
    bytes.set(buf)

    return {
      bytes,
      mimeType: 'image/png',
      usage: { model: config.model },
    }
  } catch (error) {
    if (error instanceof GenerationError) throw error
    if (error instanceof OpenAI.APIError) {
      throw new GenerationError(`OpenAI image error${error.status ? ` ${String(error.status)}` : ''}: ${error.message}`)
    }
    throw error
  }
}

export async function runBuiltinImage(config: ImageEngineConfig, input: ImageRunInput): Promise<ImageRunOutput> {
  return config.provider === 'gemini' ? runGeminiImage(config, input) : runOpenAiImage(config, input)
}
