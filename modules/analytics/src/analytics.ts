import { createHash } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { cartLines, carts, type Cart } from '@shopnex/cart/schema'
import { products, productVariants } from '@shopnex/catalog/schema'
import type { Conn } from '@shopnex/db'
import { createLogger } from '@shopnex/log'
import { orderAnalytics } from '@shopnex/orders'
import { orderItems, orders, type Order } from '@shopnex/orders/schema'
import {
  analyticsPath,
  cartAnalyticsContext,
  cleanAnalyticsText,
  DEVICE_TYPES,
  type CartAnalyticsContext,
  type ClientAnalyticsEvent,
  type PublicTracking,
} from '@shopnex/storefront-sdk/analytics'
import type { ReportPeriod, TrackingSettings } from './analytics.contract'
import { shopTrackingSettings, storefrontEvents, type SERVER_ANALYTICS_EVENTS } from './analytics.schema'

const log = createLogger('analytics')
const defaults: TrackingSettings = {
  firstPartyEnabled: true,
  ga4MeasurementId: null,
  metaPixelId: null,
  tiktokPixelId: null,
  retentionDays: 180,
}
const skipped = { accepted: 0, rejected: 0 }
const bot = /bot|crawler|spider|headless|lighthouse|prerender/i
const windowMs = 60_000
const MAX_LIMIT_BUCKETS = 10_000
const PER_IP_LIMIT = 120
const SHOP_FALLBACK_LIMIT = 3_000
const limits = new Map<string, number[]>()
let lastSweep = 0

export class AnalyticsRateLimitError extends Error {}

function consumeBucket(key: string, max: number, now: number) {
  if (now - lastSweep >= windowMs || limits.size >= MAX_LIMIT_BUCKETS) {
    for (const [k, recorded] of limits) {
      if ((recorded.at(-1) ?? 0) <= now - windowMs) limits.delete(k)
    }
    lastSweep = now
    while (limits.size >= MAX_LIMIT_BUCKETS) {
      const oldest = limits.keys().next().value
      if (oldest === undefined) break
      limits.delete(oldest)
    }
  }
  const hits = (limits.get(key) ?? []).filter((hit) => hit > now - windowMs)
  if (hits.length >= max) throw new AnalyticsRateLimitError('Too many analytics batches')
  hits.push(now)
  limits.delete(key)
  limits.set(key, hits)
}

function limit(shopId: string, ip: string | null, now: number) {
  // Multi-hop proxies without CLIENT_IP_HEADER yield ip === null; guard the shop overall without throttling all buyers at 2 QPS.
  if (ip) consumeBucket(JSON.stringify(['ip', shopId, ip]), PER_IP_LIMIT, now)
  consumeBucket(JSON.stringify(['shop', shopId]), SHOP_FALLBACK_LIMIT, now)
}

export async function settings(shopId: string, conn: Conn): Promise<TrackingSettings> {
  const [stored] = await conn
    .select({
      firstPartyEnabled: shopTrackingSettings.firstPartyEnabled,
      ga4MeasurementId: shopTrackingSettings.ga4MeasurementId,
      metaPixelId: shopTrackingSettings.metaPixelId,
      tiktokPixelId: shopTrackingSettings.tiktokPixelId,
      retentionDays: shopTrackingSettings.retentionDays,
    })
    .from(shopTrackingSettings)
    .where(eq(shopTrackingSettings.shopId, shopId))
  return stored ?? { ...defaults }
}

export async function publicSettings(shopId: string, conn: Conn): Promise<PublicTracking> {
  const { retentionDays: _, ...tracking } = await settings(shopId, conn)
  return tracking
}

export async function updateSettings(shopId: string, input: TrackingSettings, conn: Conn) {
  await conn
    .insert(shopTrackingSettings)
    .values({ shopId, ...input })
    .onConflictDoUpdate({
      target: shopTrackingSettings.shopId,
      set: { ...input, updatedAt: new Date() },
    })
  return input
}

export async function purge(shopId: string, conn: Conn) {
  const result = await conn.execute<{ deleted: number }>(sql`
    with removed as (
      delete from storefront_events
      where shop_id = ${shopId} and occurred_at <
        (now() at time zone 'UTC') - make_interval(days => coalesce(
          (select retention_days from shop_tracking_settings where shop_id = ${shopId}), 180))
      returning 1
    ) select count(*)::int as deleted from removed`)
  return { deleted: result.rows[0]!.deleted }
}

function referrer(value?: string | null) {
  if (!value) return null
  try {
    const url = new URL(`https://${value}`)
    return url.host === value.toLowerCase() && /^[a-z0-9.-]+$/i.test(url.hostname) ? url.hostname : null
  } catch {
    return null
  }
}

function attribution(value: Pick<CartAnalyticsContext, 'referrerHost' | 'utmSource' | 'utmMedium' | 'utmCampaign'>) {
  return {
    referrerHost: referrer(value.referrerHost),
    utmSource: cleanAnalyticsText(value.utmSource),
    utmMedium: cleanAnalyticsText(value.utmMedium),
    utmCampaign: cleanAnalyticsText(value.utmCampaign),
  }
}

export function parseCartContext(
  header: string | null,
  userAgent: string | null,
): CartAnalyticsContext | null | undefined {
  if (header === 'revoke') return null
  if (!header || header.length > 2500 || !/^[\w-]+$/.test(header) || bot.test(userAgent ?? '')) return
  try {
    const parsed = cartAnalyticsContext.safeParse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')))
    if (!parsed.success) return
    const { consent } = parsed.data
    if (!consent.analytics && !consent.marketing) return null
    return { ...parsed.data, ...attribution(parsed.data), updatedAt: Date.now() }
  } catch {
    return undefined
  }
}

// Scope a public event ID to the shop before using the database primary key.
function eventKey(shopId: string, eventId: string) {
  const hex = createHash('sha256')
    .update(JSON.stringify([shopId, eventId.toLowerCase()]))
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export async function ingest(
  shopId: string,
  events: ClientAnalyticsEvent[],
  request: { ip: string | null; userAgent: string | null },
  conn: Conn,
) {
  if (bot.test(request.userAgent ?? '') || !(await settings(shopId, conn)).firstPartyEnabled) return skipped
  const now = new Date()
  limit(shopId, request.ip, now.getTime())

  const productIds = [...new Set(events.flatMap((event) => (event.productId ? [event.productId.toLowerCase()] : [])))]
  const variantIds = [...new Set(events.flatMap((event) => (event.variantId ? [event.variantId.toLowerCase()] : [])))]
  const productRows = productIds.length
    ? await conn
        .select({ id: products.id, handle: products.slug })
        .from(products)
        .where(and(eq(products.shopId, shopId), inArray(products.id, productIds)))
    : []
  const variantRows = variantIds.length
    ? await conn
        .select({ id: productVariants.id, productId: products.id })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(and(eq(products.shopId, shopId), inArray(productVariants.id, variantIds)))
    : []
  const known = new Map(productRows.map((row) => [row.id, row.handle]))
  const variants = new Map(variantRows.map((row) => [row.id, row.productId]))
  let rejected = 0
  const rows: (typeof storefrontEvents.$inferInsert)[] = []
  for (const event of events) {
    const productId = event.productId?.toLowerCase()
    const variantId = event.variantId?.toLowerCase()
    const variantProduct = variantId ? variants.get(variantId) : undefined
    if (
      (productId && !known.has(productId)) ||
      (variantId && (!variantProduct || (productId && variantProduct !== productId)))
    ) {
      rejected++
      continue
    }
    const time = event.occurredAt ? new Date(event.occurredAt) : now
    rows.push({
      id: event.eventId ? eventKey(shopId, event.eventId) : undefined,
      shopId,
      eventType: event.eventType,
      visitorId: event.visitorId,
      sessionId: event.sessionId,
      path: analyticsPath(event.path),
      pageType: cleanAnalyticsText(event.pageType, 48),
      productId,
      productHandle: productId ? known.get(productId) : null,
      variantId,
      searchQuery: event.eventType === 'search' ? cleanAnalyticsText(event.searchQuery) : null,
      searchResults: event.eventType === 'search' ? event.searchResults : undefined,
      valueCents: event.valueCents,
      currency: event.currency,
      quantity: event.quantity,
      ...attribution(event),
      deviceType: event.deviceType,
      occurredAt: Math.abs(time.getTime() - now.getTime()) <= 300_000 ? time : now,
    })
  }
  if (rows.length) await conn.insert(storefrontEvents).values(rows).onConflictDoNothing()
  return { accepted: rows.length, rejected }
}

type ServerEvent = (typeof SERVER_ANALYTICS_EVENTS)[number]
type OrderSnapshot = Pick<Order, 'id' | 'currency' | 'totalCents' | 'financialStatus'>

async function record(
  conn: Conn,
  cart: Cart,
  eventType: ServerEvent,
  currency: string,
  extra: { order?: OrderSnapshot; valueCents?: number | null; quantity?: number | null } = {},
) {
  const context = cart.analyticsContext
  if (!context?.consent.analytics || !(await settings(cart.shopId, conn)).firstPartyEnabled) return
  await conn
    .insert(storefrontEvents)
    .values({
      shopId: cart.shopId,
      eventType,
      visitorId: context.visitorId,
      sessionId: context.sessionId,
      deviceType: context.deviceType,
      ...attribution(context),
      path: '/checkout',
      pageType: 'checkout',
      cartId: cart.id,
      orderId: extra.order?.id,
      valueCents: extra.valueCents ?? extra.order?.totalCents ?? undefined,
      quantity: extra.quantity ?? undefined,
      occurredAt: new Date(),
      currency,
    })
    .onConflictDoNothing()
}

async function safely(shopId: string, conn: Conn, work: (tx: Conn) => Promise<void>) {
  try {
    // A savepoint rolls back a failed analytics statement without aborting checkout or payment.
    await conn.transaction(work)
  } catch (err) {
    log.error({ err, shopId }, 'Could not record checkout analytics')
  }
}

async function orderQuantity(conn: Conn, orderId: string) {
  const [sum] = await conn
    .select({ quantity: sql<number | null>`sum(${orderItems.quantity})::int` })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
  return sum?.quantity ?? null
}

export async function beginCheckout(cart: Cart, currency: string, conn: Conn) {
  if (cart.status !== 'active' || !cart.analyticsContext?.consent.analytics) return
  await safely(cart.shopId, conn, async (tx) => {
    const [current] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.id, cart.id), eq(carts.shopId, cart.shopId), eq(carts.status, 'active')))
    if (!current?.analyticsContext?.consent.analytics) return
    const [totals] = await tx
      .select({
        valueCents: sql<number | null>`sum(${cartLines.quantity} * ${productVariants.priceCents})::int`,
        quantity: sql<number | null>`sum(${cartLines.quantity})::int`,
      })
      .from(cartLines)
      .innerJoin(productVariants, eq(productVariants.id, cartLines.variantId))
      .where(eq(cartLines.cartId, current.id))
    await record(tx, current, 'begin_checkout', currency, {
      valueCents: totals?.valueCents ?? null,
      quantity: totals?.quantity ?? null,
    })
  })
}

export async function checkoutPlaced(shopId: string, cartId: string, orderId: string, conn: Conn) {
  await safely(shopId, conn, async (tx) => {
    const [cart] = await tx
      .select()
      .from(carts)
      .where(
        and(eq(carts.shopId, shopId), eq(carts.id, cartId), eq(carts.orderId, orderId), eq(carts.status, 'completed')),
      )
    if (!cart?.analyticsContext?.consent.analytics) return
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.shopId, shopId), eq(orders.id, orderId)))
    if (!order) return
    const quantity = await orderQuantity(tx, order.id)
    await record(tx, cart, 'order_placed', order.currency, { order, quantity })
    if (order.financialStatus === 'paid') await record(tx, cart, 'purchase', order.currency, { order, quantity })
  })
}

export async function orderPaid(shopId: string, load: () => Promise<OrderSnapshot | null>, conn: Conn) {
  await safely(shopId, conn, async (tx) => {
    const order = await load()
    if (order?.financialStatus !== 'paid') return
    const [cart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.shopId, shopId), eq(carts.orderId, order.id), eq(carts.status, 'completed')))
    if (!cart) return
    const quantity = await orderQuantity(tx, order.id)
    await record(tx, cart, 'purchase', order.currency, { order, quantity })
  })
}

const rate = (numerator: number, denominator: number) => (denominator ? numerator / denominator : null)
// Drizzle writes Date parameters to `timestamp without time zone` as UTC wall time; DEFAULT now() columns
// (such as orders.created_at) store wall time in the database session's timezone.
const dayOf = (field: ReturnType<typeof sql>, zone: string) =>
  sql`((${field} at time zone 'UTC') at time zone ${zone})::date`
const countedOrder = sql`o.cancelled_at is null and o.financial_status in ('paid', 'partially_refunded')`
const validPurchase = (shopId: string, orderIdCol: ReturnType<typeof sql>, eventTypeCol: ReturnType<typeof sql>) =>
  sql`(${eventTypeCol} = 'purchase' and (${orderIdCol} is null or exists (
    select 1 from orders o where o.id = ${orderIdCol} and o.shop_id = ${shopId} and ${countedOrder}
  )))`

async function period(input: ReportPeriod, conn: Conn) {
  const zone = await orderAnalytics.resolveTimezone(input.timezone, conn)
  const today = sql`(now() at time zone ${zone})::date`
  const start = sql`(${today} - ${input.days - 1}::int)`
  const previousStart = sql`(${start} - ${input.days}::int)`
  const bound = (day: ReturnType<typeof sql>) => sql`(${day}::timestamp at time zone ${zone})`
  const tomorrow = bound(sql`(${today} + 1)`)
  const within = (field: ReturnType<typeof sql>, previous = false) =>
    sql`${field} >= (${bound(previous ? previousStart : start)} at time zone 'UTC') and ${field} < (${tomorrow} at time zone 'UTC')`
  const withinSessionTime = (field: ReturnType<typeof sql>) =>
    sql`${field} >= (${bound(start)})::timestamp and ${field} < (${tomorrow})::timestamp`
  return { zone, today, start, previousStart, within, withinSessionTime }
}

const occurred = sql`occurred_at`

export async function behavior(shopId: string, input: ReportPeriod, conn: Conn) {
  const { zone, today, start, previousStart, within } = await period(input, conn)
  type Row = {
    current: boolean
    pageViews: number
    visitors: number
    sessions: number
    bounces: number
    conversions: number
  }
  const validEventPurchase = validPurchase(shopId, sql`order_id`, sql`event_type`)
  const totals = await conn.execute<Row>(sql`
    with events as (
      select visitor_id, session_id, event_type, order_id, ${dayOf(occurred, zone)} >= ${start} as current
      from storefront_events where shop_id = ${shopId} and ${within(occurred, true)}
    ), by_session as (
      select current, session_id,
        count(*) filter (where event_type = 'page_view')::int as pv,
        bool_or(event_type in ('search','add_to_cart','remove_from_cart','begin_checkout','order_placed','purchase')) as interacted,
        bool_or(${validEventPurchase}) as converted
      from events group by current, session_id
    )
    select current, coalesce(sum(pv), 0)::int as "pageViews",
      (select count(distinct e.visitor_id)::int from events e where e.current = s.current) as visitors,
      count(*)::int as sessions, count(*) filter (where pv = 1 and not interacted)::int as bounces,
      count(*) filter (where converted)::int as conversions
    from by_session s group by current`)
  const series = await conn.execute<{
    day: string
    pageViews: number
    visitors: number
    sessions: number
    conversions: number
  }>(sql`
    with daily as (
      select ${dayOf(occurred, zone)} as day,
        count(*) filter (where event_type = 'page_view')::int as pv,
        count(distinct visitor_id)::int as uv, count(distinct session_id)::int as sessions,
        count(distinct session_id) filter (where ${validEventPurchase})::int as conversions
      from storefront_events where shop_id = ${shopId} and ${within(occurred)}
      group by 1
    )
    select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(pv, 0) as "pageViews",
      coalesce(uv, 0) as visitors, coalesce(sessions, 0) as sessions, coalesce(conversions, 0) as conversions
    from generate_series(${start}::timestamp, ${today}::timestamp, interval '1 day') d(day)
    left join daily using (day) order by d.day`)
  const [coverage] = (
    await conn.execute<{ complete: boolean }>(sql`
    select coalesce(${dayOf(sql`min(occurred_at)`, zone)} <= ${previousStart}, false) as complete
    from storefront_events where shop_id = ${shopId}`)
  ).rows

  function metrics(row?: Row) {
    const sessions = row?.sessions ?? 0
    return {
      pageViews: row?.pageViews ?? 0,
      visitors: row?.visitors ?? 0,
      sessions,
      bounceRate: rate(row?.bounces ?? 0, sessions),
      conversionRate: rate(row?.conversions ?? 0, sessions),
    }
  }

  return {
    ...metrics(totals.rows.find((row) => row.current)),
    hasCompletePreviousPeriod: coverage!.complete,
    previous: coverage!.complete ? metrics(totals.rows.find((row) => !row.current)) : null,
    series: series.rows,
  }
}

export async function funnel(shopId: string, input: ReportPeriod, conn: Conn) {
  const { within } = await period(input, conn)
  const validEventPurchase = validPurchase(shopId, sql`order_id`, sql`event_type`)
  const [row] = (
    await conn.execute<{
      visits: number
      views: number
      carts: number
      checkouts: number
      purchases: number
      rawViews: number
      rawCarts: number
      rawCheckouts: number
    }>(sql`
    with sessions as (
      select session_id, bool_or(event_type = 'view_item') as viewed, bool_or(event_type = 'add_to_cart') as cart,
        bool_or(event_type = 'begin_checkout') as checkout, bool_or(${validEventPurchase}) as paid
      from storefront_events where shop_id = ${shopId} and ${within(occurred)} group by session_id
    )
    select count(*)::int as visits,
      count(*) filter (where viewed or cart or checkout or paid)::int as views,
      count(*) filter (where cart or checkout or paid)::int as carts,
      count(*) filter (where checkout or paid)::int as checkouts, count(*) filter (where paid)::int as purchases,
      count(*) filter (where viewed)::int as "rawViews", count(*) filter (where cart)::int as "rawCarts",
      count(*) filter (where checkout)::int as "rawCheckouts"
    from sessions`)
  ).rows
  const { visits, views, carts, checkouts, purchases, rawViews, rawCarts, rawCheckouts } = row!
  const steps = [
    ['visits', visits, visits],
    ['view_item', views, rawViews],
    ['add_to_cart', carts, rawCarts],
    ['begin_checkout', checkouts, rawCheckouts],
    ['purchase', purchases, purchases],
  ] as const
  return steps.map(([step, sessions, rawSessions], i) => ({
    step,
    sessions,
    rawSessions,
    stepRate: rate(sessions, steps[i - 1]?.[1] ?? visits),
    overallRate: rate(sessions, visits),
  }))
}

export async function productReport(
  shopId: string,
  input: ReportPeriod & { sort: 'views' | 'low_conversion' },
  conn: Conn,
) {
  const { within, withinSessionTime } = await period(input, conn)
  const low = input.sort === 'low_conversion'
  const { rows } = await conn.execute<{
    productId: string
    title: string
    viewSessions: number
    addToCartSessions: number
    convertedSessions: number
    paidOrders: number
    unitsSold: number
  }>(sql`
    with events as (
      select product_id, session_id, event_type, order_id
      from storefront_events where shop_id = ${shopId} and ${within(occurred)}
        and event_type in ('view_item', 'add_to_cart', 'purchase')
    ), views as (
      select distinct product_id, session_id from events where event_type = 'view_item' and product_id is not null
    ), adds as (
      select distinct product_id, session_id from events where event_type = 'add_to_cart' and product_id is not null
    ), bought as (
      select distinct i.product_id, e.session_id from events e
      join orders o on o.id = e.order_id and o.shop_id = ${shopId}
      join order_items i on i.order_id = o.id
      where e.event_type = 'purchase' and ${countedOrder} and i.product_id is not null
    ), behavior as (
      select v.product_id, count(*)::int as views, count(a.session_id)::int as adds, count(b.session_id)::int as converted
      from views v left join adds a using (product_id, session_id) left join bought b using (product_id, session_id)
      group by v.product_id
    ), paid as (
      select i.product_id, min(i.title) as title, count(distinct o.id)::int as orders, sum(i.quantity)::int as units
      from orders o join channels c on c.id = o.channel_id and c.shop_id = o.shop_id
      join order_items i on i.order_id = o.id
      where o.shop_id = ${shopId} and ${countedOrder}
        and c.type = 'online_store' and i.product_id is not null and ${withinSessionTime(sql`o.created_at`)}
      group by i.product_id
    )
    select product_id as "productId", coalesce(p.title, paid.title, product_id::text) as title,
      coalesce(views, 0) as "viewSessions", coalesce(adds, 0) as "addToCartSessions",
      coalesce(converted, 0) as "convertedSessions", coalesce(orders, 0) as "paidOrders", coalesce(units, 0) as "unitsSold"
    from behavior full join paid using (product_id)
    left join products p on p.id = product_id and p.shop_id = ${shopId}
    ${
      low
        ? sql`where views >= 5 order by converted::double precision / views, views desc, product_id`
        : sql`order by coalesce(views, 0) desc, coalesce(orders, 0) desc, product_id`
    }
    limit 20`)
  return rows.map((row) => ({
    ...row,
    addToCartRate: rate(row.addToCartSessions, row.viewSessions),
    conversionRate: rate(row.convertedSessions, row.viewSessions),
  }))
}

export async function sources(shopId: string, input: ReportPeriod, conn: Conn) {
  const { within } = await period(input, conn)
  const validEventPurchase = validPurchase(shopId, sql`order_id`, sql`event_type`)
  type Group = { name: string; isDevice: boolean; sessions: number; conversions: number }
  const { rows } = await conn.execute<Group>(sql`
    with active as (
      select session_id, bool_or(${validEventPurchase}) as converted
      from storefront_events where shop_id = ${shopId} and ${within(occurred)}
      group by session_id
    ), first_touch as (
      select distinct on (e.session_id) e.session_id, a.converted, e.device_type,
        coalesce(e.utm_source || ' / ' || e.utm_medium, e.utm_source, e.referrer_host, 'direct') as source
      from active a join storefront_events e on e.shop_id = ${shopId} and e.session_id = a.session_id
      order by e.session_id, e.occurred_at, e.id
    )
    select coalesce(device_type, source) as name, grouping(source) = 1 as "isDevice",
      count(*)::int as sessions, count(*) filter (where converted)::int as conversions
    from first_touch group by grouping sets ((source), (device_type))
    order by sessions desc, name`)
  const total = rows.filter((row) => row.isDevice).reduce((sum, row) => sum + row.sessions, 0)
  return {
    sources: rows
      .filter((row) => !row.isDevice)
      .slice(0, 10)
      .map((row) => ({
        source: row.name,
        sessions: row.sessions,
        share: rate(row.sessions, total),
        conversions: row.conversions,
        conversionRate: rate(row.conversions, row.sessions),
      })),
    devices: DEVICE_TYPES.map((deviceType) => {
      const sessions = rows.find((row) => row.isDevice && row.name === deviceType)?.sessions ?? 0
      return { deviceType, sessions, share: rate(sessions, total) }
    }),
  }
}

export async function searches(shopId: string, input: ReportPeriod & { zeroOnly: boolean }, conn: Conn) {
  const { within } = await period(input, conn)
  const { rows } = await conn.execute<{ query: string; searches: number; zeroResultCount: number }>(sql`
    select search_query as query, count(*)::int as searches,
      count(*) filter (where search_results = 0)::int as "zeroResultCount"
    from storefront_events
    where shop_id = ${shopId} and ${within(occurred)} and event_type = 'search' and search_query <> ''
    group by search_query
    ${input.zeroOnly ? sql`having count(*) filter (where search_results = 0) > 0` : sql.empty()}
    order by searches desc, query limit 20`)
  return rows.map((row) => ({ ...row, zeroResultRate: rate(row.zeroResultCount, row.searches) }))
}
