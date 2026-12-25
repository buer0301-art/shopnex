// OpenAI (Responses API): one structured-output request per run. Loaded on first use (see ./index).
import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import type { AiRunRequest, AiRunResponse, AiUsage } from '@shopnex/marketplace-sdk/ai'
import { tryLoadLocalOrDataImage } from './image-loader'
import { GenerationError, SYSTEM, prompt, type Settings, type StructuredPrompt } from './prompts'

const client = (apiKey: string, baseUrl?: string | null) =>
  new OpenAI({ apiKey, ...(baseUrl ? { baseURL: baseUrl } : {}), timeout: 55_000, maxRetries: 0 })

/** Checks the key can use the model */
export async function verify(apiKey: string, model: string, baseUrl?: string | null) {
  await client(apiKey, baseUrl).models.retrieve(model)
}

function explain(error: unknown, model: string): never {
  if (error instanceof OpenAI.AuthenticationError) {
    throw new GenerationError('OpenAI rejected the API key. Enter a new one in Settings → AI.')
  }
  if (error instanceof OpenAI.PermissionDeniedError || error instanceof OpenAI.NotFoundError) {
    throw new GenerationError(`This API key can't use ${model}. Pick another model in Settings → AI.`)
  }
  if (error instanceof OpenAI.RateLimitError) {
    throw new GenerationError(
      'OpenAI is rate limiting this API key (or the account is out of credit). Try again later.',
    )
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    throw new GenerationError('OpenAI took too long to answer. Try again.')
  }
  if (error instanceof OpenAI.APIError) {
    throw new GenerationError(`OpenAI API error${error.status ? ` ${String(error.status)}` : ''}: ${error.message}`)
  }
  throw error
}

export async function runPrompt<T>(
  apiKey: string,
  settings: Settings,
  shopId: string,
  spec: StructuredPrompt<T>,
): Promise<{ output: T; usage?: AiUsage }> {
  const { name, schema, text, maxTokens, images = [], system = SYSTEM } = spec
  const resolvedImages = await Promise.all(
    images.map(async (url) => (await tryLoadLocalOrDataImage(shopId, url))?.dataUrl ?? url),
  )
  const ask = (reasoning: boolean) =>
    client(apiKey, settings.baseUrl).responses.parse({
      model: settings.model,
      instructions: system,
      input: resolvedImages.length
        ? [
            {
              role: 'user' as const,
              content: [
                { type: 'input_text' as const, text },
                ...resolvedImages.map((url) => ({ type: 'input_image' as const, image_url: url, detail: 'low' as const })),
              ],
            },
          ]
        : text,
      max_output_tokens: maxTokens,
      text: { format: zodTextFormat(schema, name) },
      ...(reasoning && { reasoning: { effort: 'low' as const } }),
      store: false,
    })
  let response
  try {
    response = await ask(true).catch((error: unknown) => {
      if (error instanceof OpenAI.BadRequestError && error.param?.startsWith('reasoning')) return ask(false)
      throw error
    })
  } catch (error) {
    explain(error, settings.model)
  }

  const refused = response.output.some(
    (item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'),
  )
  if (refused) throw new GenerationError('The model declined to write this.')
  if (response.status === 'incomplete' || !response.output_parsed) {
    throw new GenerationError("The model's answer was cut off or incomplete. Try again.")
  }
  return {
    output: response.output_parsed as T,
    usage: {
      model: response.model,
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
    },
  }
}

export async function run(apiKey: string, settings: Settings, request: AiRunRequest): Promise<AiRunResponse> {
  return (await runPrompt(apiKey, settings, request.shopId, prompt(request, settings))) as AiRunResponse
}
