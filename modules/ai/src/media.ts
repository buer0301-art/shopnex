// AI Visual & Media Studio: product photo retouching, two-step controllable in-image text translation, and
// promotional banner generation. Generated images are saved through @shopnex/files so originals are never overwritten.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Conn } from '@shopnex/db'
import { fileService } from '@shopnex/files'
import * as builtin from './builtin'
import type {
  aiMediaBannerInput,
  aiMediaDetectTextInput,
  aiMediaRetouchInput,
  aiMediaTranslateInput,
} from './ai.contract'
import { AiError } from './ai.errors'
import { aiGenerations } from './ai.schema'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function requireImageEngine(shopId: string, conn: Conn) {
  const engine = await builtin.activeImage(shopId, conn)
  if (!engine) {
    throw new AiError(
      'IMAGE_PROVIDER_UNAVAILABLE',
      'Turn on a visual engine (Google Gemini Nano Banana or OpenAI Image) in Settings → AI first.',
    )
  }
  return engine
}

async function saveGeneratedImage(
  shopId: string,
  meta: {
    capability: string
    subjectType: string
    subjectId?: string
    userId?: string | null
    filenamePrefix: string
    alt?: string
    inputSnapshot: unknown
  },
  runFn: () => Promise<builtin.ImageRunOutput>,
  conn: Conn,
) {
  const id = randomUUID()
  const started = Date.now()
  let generated: builtin.ImageRunOutput
  try {
    generated = await runFn()
  } catch (error) {
    const errorMessage = message(error).slice(0, 500)
    await conn.insert(aiGenerations).values({
      id,
      shopId,
      appId: null,
      capability: meta.capability,
      subjectType: meta.subjectType,
      subjectId: meta.subjectId ?? null,
      input: meta.inputSnapshot,
      status: 'failed',
      errorMessage,
      userId: meta.userId ?? null,
      durationMs: Date.now() - started,
    })
    throw new AiError('PROVIDER_FAILED', `Visual AI failed: ${errorMessage}`)
  }

  const ext = generated.mimeType.split('/')[1] ?? 'png'
  const filename = `${meta.filenamePrefix}-${id.slice(0, 8)}.${ext}`
  const webFile = new File([generated.bytes], filename, { type: generated.mimeType })
  const saved = await fileService.upload(shopId, webFile, { alt: meta.alt ?? null }, conn)

  await conn.insert(aiGenerations).values({
    id,
    shopId,
    appId: null,
    capability: meta.capability,
    subjectType: meta.subjectType,
    subjectId: meta.subjectId ?? null,
    input: meta.inputSnapshot,
    output: { fileId: saved.id, url: saved.url, filename: saved.filename },
    usage: generated.usage,
    status: 'succeeded',
    userId: meta.userId ?? null,
    durationMs: Date.now() - started,
  })

  return {
    generationId: id,
    fileId: saved.id,
    url: saved.url,
    filename: saved.filename,
  }
}

export async function status(shopId: string, conn: Conn) {
  const engine = await builtin.activeImage(shopId, conn)
  return {
    available: Boolean(engine),
    provider: engine?.name ?? null,
    model: engine?.model ?? null,
  }
}

export async function retouch(
  shopId: string,
  input: z.infer<typeof aiMediaRetouchInput>,
  userId: string | null | undefined,
  conn: Conn,
) {
  const engine = await requireImageEngine(shopId, conn)
  const source = await builtin.loadImage(shopId, input.imageUrl)

  const modeInstructions: Record<typeof input.mode, string> = {
    white_bg:
      'Isolate the main product cleanly on a pure solid studio white background (#FFFFFF) with subtle natural contact shadow. Keep the product geometry, logo, colors, textures and proportions 100% identical to the original photo.',
    scene: `Place this exact product naturally into a realistic commercial lifestyle scene: ${input.scenePreset || 'minimalist modern studio tabletop with soft natural daylight'}. Keep the product itself (shape, label, colors, details) 100% faithful to the original while matching realistic lighting, reflections and shadows.`,
    enhance:
      'Retouch and enhance this e-commerce product photo: balance studio lighting, sharpen material textures, remove dust, wrinkles or distracting background clutter while keeping the product strictly authentic.',
    expand: `Outpaint and extend the background naturally to fit a ${input.aspectRatio ?? '16:9'} frame without cropping, stretching or altering the product.`,
  }

  const prompt =
    `${modeInstructions[input.mode]}` +
    (input.instructions ? `\nAdditional instructions: ${input.instructions}` : '')

  return saveGeneratedImage(
    shopId,
    {
      capability: `media.retouch.${input.mode}`,
      subjectType: input.productId ? 'product' : 'file',
      subjectId: input.productId,
      userId,
      filenamePrefix: `ai-${input.mode.replace('_', '-')}`,
      inputSnapshot: {
        mode: input.mode,
        scenePreset: input.scenePreset,
        aspectRatio: input.aspectRatio,
        instructions: input.instructions,
      },
    },
    () =>
      engine.run({
        prompt,
        sourceImages: [source],
        aspectRatio: input.aspectRatio,
      }),
    conn,
  )
}

const detectTextSchema = z.object({
  segments: z
    .array(
      z.object({
        original: z.string().describe('Exact visible callout/overlay text found on the product image'),
        translated: z.string().describe('Concise, natural e-commerce marketing translation in the target language'),
      }),
    )
    .describe('All marketing overlay text blocks, callouts or size-chart labels visible in the image (skip tiny unreadable brand watermarks)'),
})

/** Step 1 of image translation: OCR extract visible text overlays and propose editable translations */
export async function detectText(
  shopId: string,
  input: z.infer<typeof aiMediaDetectTextInput>,
  conn: Conn,
) {
  const textAi = await builtin.active(shopId, conn)
  if (!textAi) {
    throw new AiError('CAPABILITY_UNAVAILABLE', 'Turn on AI in Settings → AI first.')
  }
  // Ensure the image is valid/reachable up front
  const loaded = await builtin.loadImage(shopId, input.imageUrl)

  try {
    const { output } = await textAi.runStructured({
      name: 'detect_image_text',
      system:
        'You extract visible marketing text overlays, feature callouts and labels from e-commerce images and translate them concisely for localized product images.',
      schema: detectTextSchema,
      text: `Extract every visible marketing text overlay or callout in this image and translate each into ${input.targetLanguage}. Keep translations concise so they fit the same visual space.`,
      maxTokens: 2048,
      images: [loaded.dataUrl],
    })
    return {
      segments: output.segments
        .map((s) => ({ original: s.original.trim(), translated: s.translated.trim() }))
        .filter((s) => s.original && s.translated),
    }
  } catch (error) {
    throw new AiError('PROVIDER_FAILED', `Could not read text from image: ${message(error)}`)
  }
}

/** Step 2 of image translation: in-place erase original text preserving background texture and render reviewed translations */
export async function translateImage(
  shopId: string,
  input: z.infer<typeof aiMediaTranslateInput>,
  userId: string | null | undefined,
  conn: Conn,
) {
  const engine = await requireImageEngine(shopId, conn)
  const source = await builtin.loadImage(shopId, input.imageUrl)

  const mappingLines =
    input.segments.length > 0
      ? input.segments.map((s, idx) => `${String(idx + 1)}. Replace "${s.original}" → "${s.translated}"`).join('\n')
      : `Translate all visible text overlays into ${input.targetLanguage}.`

  const prompt =
    `Edit this e-commerce image by translating its visible text overlays into ${input.targetLanguage}.\n` +
    `Keep the product, layout, icons, callout lines and background textures 100% identical. Cleanly erase the original text, reconstruct the underlying background seamlessly, and typeset the translated text in the exact same position, color, hierarchy and font style:\n` +
    mappingLines +
    (input.instructions ? `\nExtra typesetting instructions: ${input.instructions}` : '')

  return saveGeneratedImage(
    shopId,
    {
      capability: 'media.translate',
      subjectType: input.productId ? 'product' : 'file',
      subjectId: input.productId,
      userId,
      filenamePrefix: `ai-translated-${input.targetLanguage.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      inputSnapshot: {
        targetLanguage: input.targetLanguage,
        segmentsCount: input.segments.length,
        instructions: input.instructions,
      },
    },
    () =>
      engine.run({
        prompt,
        sourceImages: [source],
      }),
    conn,
  )
}

export async function generateBanner(
  shopId: string,
  input: z.infer<typeof aiMediaBannerInput>,
  userId: string | null | undefined,
  conn: Conn,
) {
  const engine = await requireImageEngine(shopId, conn)
  const textAi = await builtin.active(shopId, conn)
  const refs = await Promise.all(
    (input.referenceImageUrls ?? []).map((url) => builtin.loadImage(shopId, url)),
  )

  const typographyRule =
    input.mode === 'poster_with_text' && (input.headline || input.subheadline)
      ? `Render bold, editorial typography cleanly on the banner:` +
        (input.headline ? ` Headline: "${input.headline}".` : '') +
        (input.subheadline ? ` Subheadline: "${input.subheadline}".` : '')
      : 'Do NOT render any text, letters, watermarks or buttons on the image; leave clean negative space suitable for responsive HTML hero headline overlay.'

  const prompt =
    `Create a high-converting DTC e-commerce promotional banner (${input.aspectRatio} aspect ratio).\n` +
    `Visual theme & art direction: ${input.themePrompt}.\n` +
    (refs.length > 0
      ? 'Feature the exact product(s) from the provided reference photo(s) as the hero centerpiece with cohesive commercial lighting.\n'
      : '') +
    (textAi?.brandVoice ? `Brand aesthetic & voice: ${textAi.brandVoice}.\n` : '') +
    typographyRule

  return saveGeneratedImage(
    shopId,
    {
      capability: 'media.banner',
      subjectType: input.productId ? 'product' : 'shop',
      subjectId: input.productId,
      userId,
      filenamePrefix: 'ai-banner',
      alt: input.headline?.trim() || input.themePrompt.slice(0, 120),
      inputSnapshot: {
        themePrompt: input.themePrompt,
        headline: input.headline,
        subheadline: input.subheadline,
        aspectRatio: input.aspectRatio,
        mode: input.mode,
        referenceCount: refs.length,
      },
    },
    () =>
      engine.run({
        prompt,
        sourceImages: refs.length > 0 ? refs : undefined,
        aspectRatio: input.aspectRatio,
      }),
    conn,
  )
}
