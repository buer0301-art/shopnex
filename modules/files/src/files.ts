// The shop's file library (uploaded images). Business logic only; every query is scoped by shopId.
import { randomUUID } from 'node:crypto'
import { and, count as countFn, desc, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import { FilesError } from './files.errors'
import { IMAGE_TYPES, sniffImage } from './sniff'
import { activeStorage, providersFor } from './backends'
import { CLOUD_RESIZE_WIDTHS, buildCloudWebpVariants, cloudVariantKey } from './resize'
import { files, type StoredFile } from './files.schema'
import type { StorageProvider } from './storage'

export const MAX_FILE_SIZE = 20 * 1024 * 1024

export type FileWithUrl = StoredFile & { url: string }

// A file always points at a backend that exists: its row is only removed with the files that use it
function providerOf(providers: Map<string, StorageProvider>, row: StoredFile) {
  const provider = providers.get(row.storage)
  if (!provider) throw new Error(`The storage ${row.storage} of file ${row.id} is gone`)
  return provider
}

// Rows of one shop, with the URL their backend serves them at
async function withUrls(shopId: string, rows: StoredFile[], conn: Conn): Promise<FileWithUrl[]> {
  const providers = await providersFor(
    shopId,
    rows.map((r) => r.storage),
    conn,
  )
  return rows.map((row) => ({ ...row, url: providerOf(providers, row).url(row.key) }))
}

export async function list(shopId: string, opts: { limit: number; offset: number }, conn: Conn) {
  const rows = await conn
    .select()
    .from(files)
    .where(eq(files.shopId, shopId))
    .orderBy(desc(files.createdAt))
    .limit(opts.limit)
    .offset(opts.offset)
  return withUrls(shopId, rows, conn)
}

export async function count(shopId: string, conn: Conn) {
  const [row] = await conn.select({ n: countFn() }).from(files).where(eq(files.shopId, shopId))
  return row?.n ?? 0
}

export async function upload(shopId: string, file: File, opts: { alt?: string | null }, conn: Conn) {
  if (file.size > MAX_FILE_SIZE) {
    throw new FilesError('FILE_TOO_LARGE', `Files can be up to ${String(MAX_FILE_SIZE / 1024 / 1024)} MB`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mimeType = sniffImage(bytes)
  if (!mimeType) throw new FilesError('UNSUPPORTED_TYPE', 'Upload a JPEG, PNG, GIF, WebP or AVIF image')

  const storage = await activeStorage(shopId, conn)
  const [shop] = await conn.select({ tenantId: shops.tenantId }).from(shops).where(eq(shops.id, shopId))
  if (!shop || ![shop.tenantId, shopId].every((id) => /^[A-Za-z0-9_-]+$/.test(id))) {
    throw new FilesError('STORAGE_FAILED', 'Invalid storage namespace')
  }
  const prefix = `${shop.tenantId}/${shopId}`
  const id = randomUUID()
  const ext = IMAGE_TYPES[mimeType]
  const cloudVariants = storage.name !== 'local' ? await buildCloudWebpVariants(bytes, mimeType) : null
  const key = `${prefix}/${id}.${ext}`

  const uploadedKeys: string[] = []
  try {
    if (cloudVariants) {
      await Promise.all(
        cloudVariants.map(async (variant) => {
          const vKey = cloudVariantKey(key, variant.width)
          await storage.put(vKey, variant.body, 'image/webp')
          uploadedKeys.push(vKey)
        }),
      )
    }
    await storage.put(key, bytes, mimeType)
    uploadedKeys.push(key)

    const [row] = await conn
      .insert(files)
      .values({
        shopId,
        storage: storage.name,
        key,
        filename: file.name.slice(0, 255) || 'upload',
        mimeType,
        size: bytes.byteLength,
        alt: opts.alt ?? null,
      })
      .returning()
    if (!row) throw new Error('The file was not saved')
    return { ...row, url: storage.url(key) }
  } catch (error) {
    await Promise.all(uploadedKeys.map((k) => storage.delete(k).catch(() => undefined)))
    throw error
  }
}

// Removes the bytes too. Products still pointing at the URL show a broken image.
export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select().from(files)
    .where(and(eq(files.shopId, shopId), eq(files.id, id)))
  if (!row) return null
  const provider = providerOf(await providersFor(shopId, [row.storage], conn), row)
  await provider.delete(row.key)
  if (row.storage !== 'local' && !row.key.toLowerCase().endsWith('.gif')) {
    await Promise.all(
      CLOUD_RESIZE_WIDTHS.map((width) => provider.delete(cloudVariantKey(row.key, width)).catch(() => undefined)),
    )
  }
  await conn.delete(files).where(and(eq(files.shopId, shopId), eq(files.id, id)))
  return { ...row, url: provider.url(row.key) }
}
