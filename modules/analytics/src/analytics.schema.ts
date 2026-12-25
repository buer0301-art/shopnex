import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'
import { CLIENT_ANALYTICS_EVENTS, DEVICE_TYPES } from '@shopnex/storefront-sdk/analytics'

export { CLIENT_ANALYTICS_EVENTS, DEVICE_TYPES, type CartAnalyticsContext } from '@shopnex/storefront-sdk/analytics'
export const SERVER_ANALYTICS_EVENTS = ['begin_checkout', 'order_placed', 'purchase'] as const
export const ANALYTICS_EVENTS = [...CLIENT_ANALYTICS_EVENTS, ...SERVER_ANALYTICS_EVENTS] as const
export type AnalyticsEventType = (typeof ANALYTICS_EVENTS)[number]
export type DeviceType = (typeof DEVICE_TYPES)[number]

export const RETENTION_DAYS = [90, 180, 365] as const
export type RetentionDays = (typeof RETENTION_DAYS)[number]

export const storefrontEvents = pgTable(
  'storefront_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    eventType: text('event_type').$type<AnalyticsEventType>().notNull(),
    visitorId: text('visitor_id').notNull(),
    sessionId: text('session_id').notNull(),
    path: text('path').notNull(),
    pageType: text('page_type'),
    productId: uuid('product_id'),
    productHandle: text('product_handle'),
    variantId: uuid('variant_id'),
    cartId: uuid('cart_id'),
    orderId: uuid('order_id'),
    searchQuery: text('search_query'),
    searchResults: integer('search_results'),
    valueCents: integer('value_cents'),
    currency: text('currency'),
    quantity: integer('quantity'),
    referrerHost: text('referrer_host'),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    deviceType: text('device_type').$type<DeviceType>().notNull(),
    occurredAt: timestamp('occurred_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'storefront_events_type_check',
      sql`${t.eventType} in (${sql.join(
        ANALYTICS_EVENTS.map((e) => sql.raw(`'${e}'`)),
        sql`, `,
      )})`,
    ),
    check('storefront_events_device_check', sql`${t.deviceType} in ('desktop', 'tablet', 'mobile')`),
    index('storefront_events_shop_occurred_type_idx').on(t.shopId, t.occurredAt, t.eventType),
    index('storefront_events_shop_type_occurred_idx').on(t.shopId, t.eventType, t.occurredAt),
    index('storefront_events_shop_product_occurred_idx').on(t.shopId, t.productId, t.occurredAt),
    index('storefront_events_shop_session_idx').on(t.shopId, t.sessionId, t.occurredAt),
    uniqueIndex('storefront_events_purchase_order_uniq')
      .on(t.shopId, t.orderId)
      .where(sql`${t.eventType} = 'purchase' and ${t.orderId} is not null`),
    uniqueIndex('storefront_events_placed_order_uniq')
      .on(t.shopId, t.orderId)
      .where(sql`${t.eventType} = 'order_placed' and ${t.orderId} is not null`),
    uniqueIndex('storefront_events_checkout_cart_uniq')
      .on(t.shopId, t.cartId, t.sessionId)
      .where(sql`${t.eventType} = 'begin_checkout' and ${t.cartId} is not null`),
  ],
)

export const shopTrackingSettings = pgTable(
  'shop_tracking_settings',
  {
    shopId: text('shop_id')
      .primaryKey()
      .references(() => shops.id, { onDelete: 'cascade' }),
    firstPartyEnabled: boolean('first_party_enabled').notNull().default(true),
    ga4MeasurementId: text('ga4_measurement_id'),
    metaPixelId: text('meta_pixel_id'),
    tiktokPixelId: text('tiktok_pixel_id'),
    retentionDays: integer('retention_days').$type<RetentionDays>().notNull().default(180),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [check('shop_tracking_settings_retention_check', sql`${t.retentionDays} in (90, 180, 365)`)],
)
