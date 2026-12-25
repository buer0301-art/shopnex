import { z } from 'zod'
import { publicTracking } from '@shopnex/storefront-sdk/analytics'
import { DEVICE_TYPES, RETENTION_DAYS } from './analytics.schema'

export const trackingSettings = publicTracking.extend({ retentionDays: z.literal(RETENTION_DAYS) })
export type TrackingSettings = z.infer<typeof trackingSettings>

export const periodInput = z.object({
  days: z.coerce
    .number()
    .pipe(z.literal([7, 30, 90]))
    .default(30),
  timezone: z.string().min(1).max(100).default('UTC'),
})
export type ReportPeriod = z.infer<typeof periodInput>
export const productReportInput = periodInput.extend({ sort: z.enum(['views', 'low_conversion']).default('views') })
export const searchReportInput = periodInput.extend({ zeroOnly: z.stringbool().or(z.boolean()).default(false) })

const count = z.number().int().nonnegative()
const rate = z.number().min(0).max(1).nullable()
const counts = z.object({ pageViews: count, visitors: count, sessions: count })
const totals = counts.extend({ bounceRate: rate, conversionRate: rate })
export const behaviorOutput = totals.extend({
  hasCompletePreviousPeriod: z.boolean(),
  previous: totals.nullable(),
  series: z.array(counts.extend({ day: z.string(), conversions: count })),
})

export const funnelOutput = z.array(
  z.object({
    step: z.enum(['visits', 'view_item', 'add_to_cart', 'begin_checkout', 'purchase']),
    sessions: count,
    rawSessions: count,
    stepRate: rate,
    overallRate: rate,
  }),
)

export const productsOutput = z.array(
  z.object({
    productId: z.uuid(),
    title: z.string(),
    viewSessions: count,
    addToCartSessions: count,
    convertedSessions: count,
    addToCartRate: rate,
    conversionRate: rate,
    paidOrders: count,
    unitsSold: count,
  }),
)

export const sourcesOutput = z.object({
  sources: z.array(
    z.object({ source: z.string(), sessions: count, share: rate, conversions: count, conversionRate: rate }),
  ),
  devices: z.array(z.object({ deviceType: z.enum(DEVICE_TYPES), sessions: count, share: rate })),
})

export const searchesOutput = z.array(
  z.object({
    query: z.string(),
    searches: count,
    zeroResultCount: count,
    zeroResultRate: rate,
  }),
)
export const purgeOutput = z.object({ deleted: count })
