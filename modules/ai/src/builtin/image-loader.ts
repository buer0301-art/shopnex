// Safe image loading for multimodal & image-editing providers:
// 1. Local shop files (/api/files/<key>) are read directly from disk when owned by the requesting shop, so
//    localhost / self-hosted setups work without a public domain.
// 2. data:image/...;base64,... URIs are decoded in-memory (for browser uploads such as reference screenshots).
// 3. Remote http(s) URLs are fetched with SSRF protection (assertPublicHost in multi-tenant mode) and size caps.
import { readLocalFile, typeOfKey } from '@shopnex/files'
import { isMultiTenant } from '@shopnex/tenancy'
import { assertPublicHost } from '@shopnex/webhooks/network'
import { AiError } from '../ai.errors'

const MAX_IMAGE_BYTES = 12 * 1024 * 1024

const SUPPORTED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export interface LoadedImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
  bytes: Uint8Array<ArrayBuffer>
  base64: string
  dataUrl: string
}

const normalizeMime = (raw: string | null | undefined): LoadedImage['mimeType'] | null => {
  if (!raw) return null
  const clean = raw.split(';')[0]!.trim().toLowerCase()
  if (clean === 'image/jpg') return 'image/jpeg'
  return SUPPORTED_MIME.has(clean) ? (clean as LoadedImage['mimeType']) : null
}

function toLoadedImage(bytes: Uint8Array<ArrayBuffer>, mimeType: LoadedImage['mimeType']): LoadedImage {
  if (bytes.byteLength === 0) throw new AiError('INVALID_IMAGE_INPUT', 'Image is empty')
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new AiError('INVALID_IMAGE_INPUT', 'Image must be 12 MB or smaller')
  }
  const base64 = Buffer.from(bytes).toString('base64')
  return {
    mimeType,
    bytes,
    base64,
    dataUrl: `data:${mimeType};base64,${base64}`,
  }
}

async function streamToBytes(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        throw new AiError('INVALID_IMAGE_INPUT', 'Image must be 12 MB or smaller')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function extractLocalFileKey(shopId: string, rawUrl: string): string | null {
  let pathname = rawUrl
  if (/^https?:\/\//i.test(rawUrl)) {
    try {
      pathname = new URL(rawUrl).pathname
    } catch {
      return null
    }
  }
  const marker = '/api/files/'
  const idx = pathname.indexOf(marker)
  if (idx === -1) return null
  const key = decodeURIComponent(pathname.slice(idx + marker.length)).replace(/^\/+/, '')
  // Strictly scope local file reads to the current shop's prefix (<shopId>/<file> or <tenantId>/<shopId>/<file>)
  const segments = key.split('/')
  const owned =
    (segments.length === 2 && segments[0] === shopId) || (segments.length === 3 && segments[1] === shopId)
  if (!owned) return null
  return key
}

/** Reads local shop files or data: URIs into memory; returns null if it's an ordinary external URL */
export async function tryLoadLocalOrDataImage(shopId: string, source: string): Promise<LoadedImage | null> {
  const trimmed = source.trim()
  if (trimmed.startsWith('data:')) {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed)
    if (!match) throw new AiError('INVALID_IMAGE_INPUT', 'Invalid base64 image data URI')
    const mime = normalizeMime(match[1])
    if (!mime) throw new AiError('INVALID_IMAGE_INPUT', 'Unsupported image format (use JPEG, PNG, WebP or GIF)')
    const buf = Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64')
    const bytes = new Uint8Array(new ArrayBuffer(buf.byteLength))
    bytes.set(buf)
    return toLoadedImage(bytes, mime)
  }

  const localKey = extractLocalFileKey(shopId, trimmed)
  if (localKey) {
    const local = await readLocalFile(localKey)
    if (!local) return null
    const mime = normalizeMime(typeOfKey(localKey)) ?? 'image/jpeg'
    const bytes = await streamToBytes(local.body, MAX_IMAGE_BYTES)
    return toLoadedImage(bytes, mime)
  }

  return null
}

/** Loads any image (data URI, local shop file, or remote http/https URL) into bytes & base64 */
export async function loadImage(shopId: string, source: string): Promise<LoadedImage> {
  const direct = await tryLoadLocalOrDataImage(shopId, source)
  if (direct) return direct

  let parsed: URL
  try {
    parsed = new URL(source)
  } catch {
    throw new AiError('INVALID_IMAGE_INPUT', 'Invalid image URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiError('INVALID_IMAGE_INPUT', 'Image URL must use http or https')
  }
  if (isMultiTenant) {
    await assertPublicHost(parsed)
  }

  const res = await fetch(parsed, {
    redirect: isMultiTenant ? 'manual' : 'follow',
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok || !res.body) {
    throw new AiError('INVALID_IMAGE_INPUT', `Could not load image (HTTP ${String(res.status)})`)
  }
  const mime =
    normalizeMime(res.headers.get('content-type')) ??
    normalizeMime(typeOfKey(parsed.pathname)) ??
    'image/jpeg'
  const bytes = await streamToBytes(res.body as ReadableStream<Uint8Array>, MAX_IMAGE_BYTES)
  return toLoadedImage(bytes, mime)
}
