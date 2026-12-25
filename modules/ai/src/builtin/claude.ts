// Claude (Anthropic API): one structured-output request per run. Loaded on first use (see ./index).
import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { AiRunRequest, AiRunResponse, AiUsage } from '@shopnex/marketplace-sdk/ai'
import { tryLoadLocalOrDataImage } from './image-loader'
import { GenerationError, SYSTEM, prompt, type Settings, type StructuredPrompt } from './prompts'

const client = (apiKey: string, baseUrl?: string | null) =>
  new Anthropic({ apiKey, ...(baseUrl ? { baseURL: baseUrl } : {}), timeout: 55_000, maxRetries: 0 })

/** Checks the key can use the model */
export async function verify(apiKey: string, model: string, baseUrl?: string | null) {
  await client(apiKey, baseUrl).models.retrieve(model)
}

function explain(error: unknown, model: string): never {
  if (error instanceof Anthropic.AuthenticationError) {
    throw new GenerationError('Anthropic rejected the API key. Enter a new one in Settings → AI.')
  }
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) {
    throw new GenerationError(`This API key can't use ${model}. Pick another model in Settings → AI.`)
  }
  if (error instanceof Anthropic.RateLimitError) {
    throw new GenerationError('Anthropic is rate limiting this API key. Try again in a minute.')
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    throw new GenerationError('Claude took too long to answer. Try again.')
  }
  if (error instanceof Anthropic.APIError) {
    throw new GenerationError(`Anthropic API error${error.status ? ` ${String(error.status)}` : ''}: ${error.message}`)
  }
  throw error
}

export async function runPrompt<T>(
  apiKey: string,
  settings: Settings,
  shopId: string,
  spec: StructuredPrompt<T>,
): Promise<{ output: T; usage?: AiUsage }> {
  const { schema, text, maxTokens, images = [], system = SYSTEM } = spec
  const imageBlocks = await Promise.all(
    images.map(async (url) => {
      const local = await tryLoadLocalOrDataImage(shopId, url)
      return local
        ? ({ type: 'image' as const, source: { type: 'base64' as const, media_type: local.mimeType, data: local.base64 } })
        : ({ type: 'image' as const, source: { type: 'url' as const, url } })
    }),
  )
  let response
  try {
    response = await client(apiKey, settings.baseUrl).beta.messages.parse({
      model: settings.model,
      max_tokens: maxTokens,
      output_config: { effort: 'low', format: betaZodOutputFormat(schema) },
      system,
      messages: [
        {
          role: 'user',
          content: [...imageBlocks, { type: 'text' as const, text }],
        },
      ],
      ...(!settings.model.startsWith('claude-haiku') && {
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default' as const,
      }),
    })
  } catch (error) {
    explain(error, settings.model)
  }

  if (response.stop_reason === 'refusal') throw new GenerationError('Claude declined to write this.')
  if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
    throw new GenerationError("Claude's answer was cut off or incomplete. Try again.")
  }
  return {
    output: response.parsed_output as T,
    usage: {
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    },
  }
}

export async function run(apiKey: string, settings: Settings, request: AiRunRequest): Promise<AiRunResponse> {
  return (await runPrompt(apiKey, settings, request.shopId, prompt(request, settings))) as AiRunResponse
}
