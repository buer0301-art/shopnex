import { uploadImageToShop } from '../api/shopnex'
import type { ExtensionAuthState, ExtractedProduct } from '../shared/types'

const DNR_RULE_IDS = [8101, 8102]
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const SUPPORTED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
])

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

/**
 * Installs Manifest V3 declarativeNetRequest rules so background `fetch()` calls to Alibaba / AliExpress
 * CDNs carry valid source Referer headers instead of being rejected by hotlink protection.
 */
export async function installAntiHotlinkRules(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateDynamicRules) {
    return
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: DNR_RULE_IDS,
      addRules: [
        {
          id: 8101,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://detail.1688.com/' }],
          },
          condition: {
            requestDomains: ['cbu01.alicdn.com', 'cbu02.alicdn.com', 'img.alicdn.com', 'gw.alicdn.com'],
          },
        },
        {
          id: 8102,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.aliexpress.com/' }],
          },
          condition: {
            requestDomains: [
              'ae01.alicdn.com',
              'ae02.alicdn.com',
              'ae03.alicdn.com',
              'ae04.alicdn.com',
              'ae-pic-a1.aliexpress-media.com',
            ],
          },
        },
      ],
    })
  } catch {
    // Non-fatal if browser environment restricts dynamic rules
  }
}

function sniffMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69
  ) {
    return 'image/avif'
  }
  return null
}

async function fetchImageBlob(imageUrl: string): Promise<{ blob: Blob; ext: string } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 18_000)
  try {
    const res = await fetch(imageUrl, { signal: controller.signal, credentials: 'omit' })
    if (!res.ok) return null
    const buffer = await res.arrayBuffer()
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) return null

    const sniffed = sniffMimeFromBytes(new Uint8Array(buffer.slice(0, 16)))
    const headerType = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    const mime = sniffed ?? (SUPPORTED_IMAGE_TYPES.has(headerType) ? headerType : null)
    if (!mime) return null

    return {
      blob: new Blob([buffer], { type: mime }),
      ext: EXT_BY_MIME[mime] ?? 'jpg',
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function collectTransferCandidateUrls(product: ExtractedProduct): string[] {
  const urls: string[] = []
  const seen = new Set<string>()

  for (const img of product.images) {
    if (!img.selected || !/^https?:\/\//i.test(img.url)) continue
    if (!seen.has(img.url)) {
      seen.add(img.url)
      urls.push(img.url)
    }
    if (urls.length >= 20) break
  }

  for (const variant of product.variants) {
    if (variant.imageUrl && /^https?:\/\//i.test(variant.imageUrl) && !seen.has(variant.imageUrl)) {
      seen.add(variant.imageUrl)
      urls.push(variant.imageUrl)
    }
    if (urls.length >= 32) break
  }

  return urls
}

export async function transferProductImages(options: {
  auth: ExtensionAuthState
  shopId: string
  product: ExtractedProduct
  concurrency?: number
  onProgress?: (uploadedCount: number, totalCount: number) => void
}): Promise<{ remap: Map<string, string>; uploadedCount: number; totalCount: number }> {
  const urls = collectTransferCandidateUrls(options.product)
  const remap = new Map<string, string>()
  const totalCount = urls.length
  if (totalCount === 0) {
    return { remap, uploadedCount: 0, totalCount: 0 }
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 5))
  let nextIndex = 0
  let completed = 0
  let uploadedCount = 0

  async function worker() {
    while (nextIndex < urls.length) {
      const idx = nextIndex++
      const targetUrl = urls[idx]!
      const fetched = await fetchImageBlob(targetUrl)
      if (fetched) {
        try {
          const uploaded = await uploadImageToShop(
            options.auth,
            options.shopId,
            fetched.blob,
            `collected-${String(idx + 1)}.${fetched.ext}`,
            options.product.title,
          )
          // Ensure returned URL is absolute (local storage returns `/api/files/...`)
          const fullUrl = uploaded.url.startsWith('http')
            ? uploaded.url
            : `${options.auth.instanceUrl}${uploaded.url.startsWith('/') ? '' : '/'}${uploaded.url}`
          remap.set(targetUrl, fullUrl)
          uploadedCount++
        } catch {
          // Keep original external URL if single image upload fails
        }
      }
      completed++
      options.onProgress?.(completed, totalCount)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()))
  return { remap, uploadedCount, totalCount }
}
