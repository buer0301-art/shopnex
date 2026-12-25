import { z } from 'zod'
import { GA4_ID_PATTERN, META_ID_PATTERN, TIKTOK_ID_PATTERN } from './analytics-runtime'
export { analyticsPath, cleanAnalyticsText } from './analytics-runtime'

export const CLIENT_ANALYTICS_EVENTS = [
  'page_view',
  'view_item',
  'view_collection',
  'search',
  'add_to_cart',
  'remove_from_cart',
] as const
export const DEVICE_TYPES = ['desktop', 'tablet', 'mobile'] as const

const anonymousId = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)
const smallText = z.string().max(250)
const attribution = z.object({
  referrerHost: smallText.nullish(),
  utmSource: smallText.nullish(),
  utmMedium: smallText.nullish(),
  utmCampaign: smallText.nullish(),
})
const identity = z.object({
  visitorId: anonymousId,
  sessionId: anonymousId,
  deviceType: z.enum(DEVICE_TYPES),
})

export const analyticsConsent = z.object({ analytics: z.boolean(), marketing: z.boolean() })
export type AnalyticsConsent = z.infer<typeof analyticsConsent>

export const cartAnalyticsContext = identity.extend(attribution.shape).extend({
  consent: analyticsConsent,
  updatedAt: z.number().int().nonnegative(),
})
export type CartAnalyticsContext = z.infer<typeof cartAnalyticsContext>

export const clientAnalyticsEvent = identity.extend({
  eventType: z.enum(CLIENT_ANALYTICS_EVENTS),
  // Optional for existing headless clients. The browser assigns it once so a retry keeps the same ID.
  eventId: z.uuid().optional(),
  path: z.string().max(2000).startsWith('/'),
  pageType: smallText.optional(),
  productId: z.uuid().optional(),
  productHandle: smallText.optional(),
  variantId: z.uuid().optional(),
  searchQuery: z.string().max(2000).optional(),
  searchResults: z.int32().nonnegative().optional(),
  valueCents: z.int32().nonnegative().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  quantity: z.int32().positive().optional(),
  referrerHost: smallText.optional(),
  utmSource: smallText.optional(),
  utmMedium: smallText.optional(),
  utmCampaign: smallText.optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
})
export type ClientAnalyticsEvent = z.infer<typeof clientAnalyticsEvent>
export const clientAnalyticsBatch = z.object({ events: z.array(clientAnalyticsEvent).min(1).max(20) })
export const ingestAnalyticsOutput = z.object({ accepted: z.number().int(), rejected: z.number().int() })

export const ga4Id = z.string().regex(GA4_ID_PATTERN)
export const metaId = z.string().regex(META_ID_PATTERN)
export const tiktokId = z.string().regex(TIKTOK_ID_PATTERN)
export const publicTracking = z.object({
  firstPartyEnabled: z.boolean(),
  ga4MeasurementId: ga4Id.nullable(),
  metaPixelId: metaId.nullable(),
  tiktokPixelId: tiktokId.nullable(),
})
export type PublicTracking = z.infer<typeof publicTracking>
