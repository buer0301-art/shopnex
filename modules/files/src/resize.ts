// Resized copies of local images (`/api/files/<key>?width=600`): made on the first request, kept on disk after.
// S3 files are served by the bucket and are not resized.
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { localPath, RESIZE_WIDTHS, resizedPath } from './storage'

// sharp is native code: the packaged npx build (plain JavaScript, one file for every OS) ships no binary for it, so it is
// loaded on first use and without it the original is served
let sharpModule: Promise<typeof import('sharp') | null> | undefined
const loadSharp = () =>
  (sharpModule ??= import('sharp').then(
    (m) => m,
    () => null,
  ))

export const WIDTHS = RESIZE_WIDTHS

/** Standard responsive WebP tiers pre-generated on upload for S3 / Cloudflare R2 ($0 transformation fees) */
export const CLOUD_RESIZE_WIDTHS = [400, 800, 1600] as const

export function cloudVariantKey(originalKey: string, width: number): string {
  if (originalKey.startsWith('v1/')) {
    const withoutV1 = originalKey.slice(3)
    return `v1/.resized/${withoutV1.replace(/\.[a-z0-9]+$/, `-${String(width)}.webp`)}`
  }
  const slash = originalKey.lastIndexOf('/')
  const dir = slash === -1 ? '' : `${originalKey.slice(0, slash)}/`
  const filename = slash === -1 ? originalKey : originalKey.slice(slash + 1)
  return `${dir}.resized/${filename.replace(/\.[a-z0-9]+$/, `-${String(width)}.webp`)}`
}

export async function buildCloudWebpVariants(
  bytes: Uint8Array,
  mimeType: string,
): Promise<Array<{ width: number; body: Uint8Array<ArrayBuffer> }> | null> {
  if (mimeType === 'image/gif') return null
  try {
    const sharp = (await loadSharp())?.default
    if (!sharp) return null
    const variants = await Promise.all(
      CLOUD_RESIZE_WIDTHS.map(async (width) => {
        const buf = await sharp(bytes)
          .rotate()
          .resize({ width, withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer()
        const body = new Uint8Array(buf.byteLength)
        body.set(buf)
        return { width, body }
      }),
    )
    return variants
  } catch {
    return null
  }
}

/** The width to serve for `?width=`: the smallest step that covers it, or null when it isn't a positive number */
export function snapWidth(raw: unknown) {
  const width = Number(raw)
  if (!Number.isFinite(width) || width <= 0) return null
  return WIDTHS.find((step) => step >= width) ?? WIDTHS[WIDTHS.length - 1]
}

const MAX_INPUT_PIXELS = 64_000_000
const inflight = new Map<string, Promise<boolean>>()

async function generateResizedCopy(original: string, copy: string, width: number) {
  const existing = inflight.get(copy)
  if (existing) return existing
  const task = (async () => {
    try {
      const sharp = (await loadSharp())?.default
      if (!sharp) return false
      if (await stat(copy).catch(() => null)) return true
      const bytes = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS, animated: true })
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp()
        .toBuffer()
      await mkdir(path.dirname(copy), { recursive: true })
      const temp = `${copy}.${String(process.pid)}.${randomUUID()}.tmp`
      try {
        await writeFile(temp, bytes)
        await rename(temp, copy)
      } finally {
        await rm(temp, { force: true })
      }
      return true
    } catch {
      return false
    } finally {
      inflight.delete(copy)
    }
  })()
  inflight.set(copy, task)
  return task
}

/** A WebP copy at most `width` px wide (never enlarged, rotated as the photo says), or null to serve the original: no such file, an animated GIF, bytes sharp can't read */
export async function readResizedFile(key: string, width: number) {
  if (key.endsWith('.gif')) return null
  const original = localPath(key)
  const copy = resizedPath(key, width)
  try {
    let info = await stat(copy).catch(() => null)
    if (!info) {
      if (!(await generateResizedCopy(original, copy, width))) return null
      info = await stat(copy).catch(() => null)
      if (!info) return null
    }
    return { size: info.size, body: Readable.toWeb(createReadStream(copy)) as ReadableStream<Uint8Array> }
  } catch {
    return null
  }
}
