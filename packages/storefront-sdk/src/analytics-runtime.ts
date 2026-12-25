export const GA4_ID_PATTERN = /^G-[A-Z0-9]{6,15}$/
export const META_ID_PATTERN = /^\d{10,20}$/
export const TIKTOK_ID_PATTERN = /^[A-Z0-9]{10,25}$/

const personalPattern = /@|\d{7,}/
function hasPersonalOrControlText(value: string) {
  if (personalPattern.test(value)) return true
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function cleanAnalyticsText(value: string | null | undefined, limit = 120) {
  const normalized = value?.trim().toLowerCase()
  return normalized && !hasPersonalOrControlText(normalized) ? normalized.slice(0, limit) : null
}

export function analyticsPath(raw: string) {
  const path = raw.split(/[?#]/, 1)[0] ?? '/'
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/'
  const safeSegments = path.split('/').map((part) => {
    try {
      const decoded = decodeURIComponent(part)
      if (decoded.includes('/') || decoded.includes('\\')) return '_'
      return hasPersonalOrControlText(decoded) || /^cart_/i.test(decoded) ? '_' : part
    } catch {
      return '_'
    }
  })
  // Also covers language-prefixed and percent-encoded checkout paths.
  if (safeSegments.slice(1, 3).some((part) => decodeURIComponent(part).toLowerCase() === 'checkout')) return '/checkout'
  return safeSegments.join('/').slice(0, 500) || '/'
}
