// OpenAI-Compatible Chat Completions provider (DeepSeek, Qwen, OpenRouter, SiliconFlow, Ollama, vLLM, etc.):
// Uses standard /chat/completions with JSON schema prompt instructions + Zod validation for maximum gateway compatibility.
import OpenAI from 'openai'
import { z } from 'zod'
import type { AiRunRequest, AiRunResponse, AiUsage } from '@shopnex/marketplace-sdk/ai'
import { tryLoadLocalOrDataImage } from './image-loader'
import { GenerationError, SYSTEM, prompt, type Settings, type StructuredPrompt } from './prompts'

const client = (apiKey: string, baseUrl?: string | null) =>
  new OpenAI({
    apiKey,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
    timeout: 55_000,
    maxRetries: 0,
  })

function explain(error: unknown, model: string): never {
  if (error instanceof OpenAI.AuthenticationError) {
    throw new GenerationError('The provider rejected the API key. Check Settings → AI.')
  }
  if (error instanceof OpenAI.PermissionDeniedError || error instanceof OpenAI.NotFoundError) {
    throw new GenerationError(`This endpoint cannot use model "${model}". Check the model name and Base URL.`)
  }
  if (error instanceof OpenAI.RateLimitError) {
    throw new GenerationError('Rate limit reached (or insufficient balance) on the AI endpoint. Try again later.')
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    throw new GenerationError('The AI endpoint timed out. Try again.')
  }
  if (error instanceof OpenAI.APIError) {
    throw new GenerationError(`AI endpoint error${error.status ? ` ${String(error.status)}` : ''}: ${error.message}`)
  }
  throw error
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1))
    }
    throw new GenerationError('The model did not return valid JSON.')
  }
}

export async function verify(apiKey: string, model: string, baseUrl?: string | null) {
  const sdk = client(apiKey, baseUrl)
  try {
    await sdk.models.retrieve(model)
    return
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError) explain(error, model)
  }
  try {
    await sdk.chat.completions.create({
      model,
      messages: [{ role: 'user', content: 'Reply with ok' }],
      max_tokens: 4,
    })
  } catch (error) {
    explain(error, model)
  }
}

export async function runPrompt<T>(
  apiKey: string,
  settings: Settings,
  shopId: string,
  spec: StructuredPrompt<T>,
): Promise<{ output: T; usage?: AiUsage }> {
  const { schema, text, maxTokens, images = [], system = SYSTEM } = spec
  const jsonSchema = z.toJSONSchema(schema)
  const systemWithSchema =
    `${system}\n\n` +
    `IMPORTANT: Respond ONLY with a single valid JSON object matching this JSON Schema (no markdown fences, no commentary):\n` +
    JSON.stringify(jsonSchema)

  const resolvedUrls = await Promise.all(
    images.map(async (url) => (await tryLoadLocalOrDataImage(shopId, url))?.dataUrl ?? url),
  )

  const sdk = client(apiKey, settings.baseUrl)
  const userContent: OpenAI.Chat.Completions.ChatCompletionContentPart[] | string = resolvedUrls.length
    ? [
        { type: 'text', text },
        ...resolvedUrls.map((url) => ({
          type: 'image_url' as const,
          image_url: { url, detail: 'low' as const },
        })),
      ]
    : text

  const ask = (jsonMode: boolean) =>
    sdk.chat.completions.create({
      model: settings.model,
      messages: [
        { role: 'system', content: systemWithSchema },
        { role: 'user', content: userContent },
      ],
      max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
    })

  let completion
  try {
    completion = await ask(true).catch((error: unknown) => {
      if (error instanceof OpenAI.BadRequestError) return ask(false)
      throw error
    })
  } catch (error) {
    explain(error, settings.model)
  }

  const rawContent = completion.choices[0]?.message?.content
  if (!rawContent) {
    throw new GenerationError("The model's answer was empty or cut off. Try again.")
  }

  const parsed = extractJsonObject(rawContent)
  const checked = schema.safeParse(parsed)
  if (!checked.success) {
    throw new GenerationError(`The model's JSON didn't match the expected format: ${checked.error.issues[0]?.message ?? ''}`)
  }

  return {
    output: checked.data,
    usage: {
      model: completion.model || settings.model,
      inputTokens: completion.usage?.prompt_tokens,
      outputTokens: completion.usage?.completion_tokens,
    },
  }
}

export async function run(apiKey: string, settings: Settings, request: AiRunRequest): Promise<AiRunResponse> {
  return (await runPrompt(apiKey, settings, request.shopId, prompt(request, settings))) as AiRunResponse
}
