import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { and, eq } from 'drizzle-orm'
import { shops } from '@shopnex/core/schema'
import { carts } from '@shopnex/cart/schema'
import { orderItems, orders } from '@shopnex/orders/schema'
import {
  CLIENT_ANALYTICS_EVENTS,
  clientAnalyticsBatch,
  type CartAnalyticsContext,
} from '@shopnex/storefront-sdk/analytics'
import { storefrontEvents } from '../src/analytics.schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { cartService, checkoutService } = await import('@shopnex/cart')
const { productService } = await import('@shopnex/catalog')
const { orderEvent, orderService } = await import('@shopnex/orders')
const { analyticsService: service, AnalyticsRateLimitError } = await import('../src')

const shop = 'default'
const other = 'test-analytics-other'
const period = { days: 7, timezone: 'UTC' } as const
const request = { ip: '192.0.2.1', userAgent: 'Mozilla/5.0' }
const id = { visitorId: 'visitor-one', sessionId: 'session-one', deviceType: 'mobile' } as const
const context: CartAnalyticsContext = { ...id, consent: { analytics: true, marketing: false }, updatedAt: Date.now() }
const base = { ...id, path: '/' }
const allEvents = (shopId: string) => db.select().from(storefrontEvents).where(eq(storefrontEvents.shopId, shopId))
let channelId: string
let a: Awaited<ReturnType<typeof productService.create>>
let b: typeof a

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: other, name: 'Other', slug: other })
  // The standard online store channel is lazily created when the catalog publishes.
  a = await productService.create(shop, { title: 'Mug', priceCents: 1300 }, db)
  b = await productService.create(shop, { title: 'Plate', priceCents: 1700 }, db)
  const result = await db.execute<{ id: string }>(
    await import('drizzle-orm').then(
      ({ sql }) => sql`select id from channels where shop_id = ${shop} and type = 'online_store'`,
    ),
  )
  channelId = result.rows[0]!.id
})

after(() => setImmediate(() => process.exit()))

test('public whitelist, tenant product ownership, sanitation, repeated IDs, bots and batch/IP limits', async () => {
  const alien = await productService.create(other, { title: 'Other tenant', priceCents: 1800 }, db)
  const rows = CLIENT_ANALYTICS_EVENTS.map((eventType) => ({
    ...base,
    eventType,
    eventId: randomUUID(),
    productId: a.id,
    path: '/checkout/cart_secret?email=demo@example.test',
    searchQuery: '  demo@example.test  ',
    occurredAt: '2000-01-01T00:00:00Z',
  }))
  for (const eventType of ['begin_checkout', 'order_placed', 'purchase']) {
    assert.equal(clientAnalyticsBatch.safeParse({ events: [{ ...base, eventType }] }).success, false)
  }
  assert.equal(clientAnalyticsBatch.safeParse({ events: Array.from({ length: 21 }, () => rows[0]) }).success, false)
  assert.deepEqual(await service.ingest(shop, rows, { ...request, userAgent: 'Googlebot' }, db), {
    accepted: 0,
    rejected: 0,
  })
  assert.deepEqual(await service.ingest(shop, [...rows, { ...rows[0]!, productId: alien.id }], request, db), {
    accepted: 6,
    rejected: 1,
  })
  await service.ingest(shop, rows, request, db)
  const stored = await allEvents(shop)
  assert.equal(stored.length, 6)
  assert.ok(
    stored.every(
      (row) =>
        row.path === '/checkout' &&
        row.searchQuery === null &&
        Math.abs(Date.now() - row.occurredAt.getTime()) < 10_000,
    ),
  )
  await service.ingest(other, [{ ...rows[0]!, productId: alien.id }], request, db)
  assert.equal((await allEvents(other)).length, 1)

  const disabled = { ...(await service.settings(other, db)), firstPartyEnabled: false, retentionDays: 90 } as const
  await service.updateSettings(other, disabled, db)
  assert.deepEqual(await service.ingest(other, [{ ...base, eventType: 'page_view' }], request, db), {
    accepted: 0,
    rejected: 0,
  })
  // Repeating a batch consumes quota even when each event already exists.
  const limited = { ...request, ip: '192.0.2.2' }
  for (let n = 0; n < 120; n++) await service.ingest(shop, [rows[0]!], limited, db)
  await assert.rejects(service.ingest(shop, [rows[0]!], limited, db), AnalyticsRateLimitError)
  assert.equal((await service.settings(shop, db)).retentionDays, 180)
  assert.equal((await service.behavior(other, period, db)).pageViews, 1)
})

test('checkout starts once and a real manual payment yields one purchase across repeat notifications', async () => {
  const view = await cartService.create(
    shop,
    channelId,
    db,
    [
      { variantId: a.variants[0]!.id, quantity: 1 },
      { variantId: b.variants[0]!.id, quantity: 2 },
    ],
    null,
    context,
  )
  const cart = (await cartService.findByToken(shop, view.token, db))!
  await service.beginCheckout(cart, 'USD', db)
  await service.beginCheckout(cart, 'USD', db)
  const started = (await allEvents(shop)).filter((row) => row.eventType === 'begin_checkout')
  assert.deepEqual(
    started.map((row) => [row.cartId, row.path]),
    [[cart.id, '/checkout']],
  )
  const { orderId } = await checkoutService.complete(
    shop,
    cart.token,
    {
      email: 'buyer@example.test',
      shippingAddress: checkoutService.toMailingAddress({
        lastName: 'Buyer',
        address1: '1 Test St',
        city: 'Testville',
        countryCode: 'US',
      }),
    },
    { returnUrl: 'http://localhost:3000/checkout/return' },
    db,
  )
  const events = async () =>
    (await allEvents(shop))
      .filter((row) => row.orderId === orderId)
      .map((row) => row.eventType)
      .sort()
  assert.deepEqual(await events(), ['order_placed'])
  await orderService.markAsPaid(shop, orderId, db)
  await db.transaction((tx) =>
    orderEvent.run(tx, { shopId: shop, event: 'order.paid', load: () => orderService.getById(shop, orderId, tx) }),
  )
  assert.deepEqual(await events(), ['order_placed', 'purchase'])

  const byProduct = await service.productReport(shop, { ...period, sort: 'views' }, db)
  assert.equal(byProduct.find((row) => row.productId === a.id)?.conversionRate, 1)
  assert.equal(byProduct.find((row) => row.productId === b.id)?.conversionRate, null)
  assert.deepEqual(
    byProduct.map((row) => [row.paidOrders, row.unitsSold]),
    [
      [1, 1],
      [1, 2],
    ],
  )

  const untracked = await cartService.create(shop, channelId, db, [{ variantId: a.variants[0]!.id, quantity: 1 }])
  const offline = await checkoutService.complete(
    shop,
    untracked.token,
    { email: 'private-buyer@example.test' },
    { returnUrl: 'http://localhost:3000/checkout/return' },
    db,
  )
  await orderService.markAsPaid(shop, offline.orderId, db)
  assert.equal(
    (await allEvents(shop)).some((row) => row.orderId === offline.orderId),
    false,
  )
  const mug = (await service.productReport(shop, { ...period, sort: 'views' }, db)).find(
    (row) => row.productId === a.id,
  )
  assert.deepEqual([mug?.paidOrders, mug?.viewSessions, mug?.convertedSessions, mug?.conversionRate], [2, 1, 1, 1])
})

test('already-paid checkout completion, full-funnel sets, first touch and search, retention and period coverage', async () => {
  const untracked = await cartService.create(shop, channelId, db)
  const quick = { ...context, visitorId: 'quick-visitor', sessionId: 'quick-session' }
  const cart = await cartService.create(shop, channelId, db, [], null, quick)
  const [paid] = await db
    .insert(orders)
    .values({
      shopId: shop,
      channelId,
      orderNumber: 4999,
      email: 'buyer@example.test',
      subtotalCents: 1200,
      totalCents: 1200,
      financialStatus: 'paid',
    })
    .returning()
  await db
    .insert(orderItems)
    .values({ orderId: paid!.id, productId: a.id, quantity: 3, title: a.title, unitPriceCents: 400 })
  const { checkoutCompleted } = await import('@shopnex/cart')
  const cartId = (await cartService.findByToken(shop, cart.token, db))!.id
  await db.transaction(async (tx) => {
    await checkoutCompleted.run(tx, { shopId: shop, cartId, orderId: paid!.id })
    assert.equal((await tx.select().from(storefrontEvents).where(eq(storefrontEvents.orderId, paid!.id))).length, 0)
    await cartService.markCompleted(tx, cartId, paid!)
    await checkoutCompleted.run(tx, { shopId: shop, cartId, orderId: paid!.id })
  })
  const quickEvents = (await allEvents(shop)).filter((row) => row.sessionId === quick.sessionId)
  assert.deepEqual(quickEvents.map((row) => row.eventType).sort(), ['order_placed', 'purchase'])
  const steps = await service.funnel(shop, period, db)
  assert.deepEqual(
    steps.map((step) => step.sessions),
    [2, 2, 2, 2, 2],
  )
  assert.equal(steps[1]?.rawSessions, 1)
  assert.ok(steps.every((step) => step.stepRate === 1))
  await service.ingest(
    shop,
    [
      { ...base, eventType: 'search', searchQuery: '  Blue MUG  ', searchResults: 0, utmSource: 'late-touch' },
      { ...base, eventType: 'search', searchQuery: 'blue mug', searchResults: 2, utmSource: 'late-touch' },
    ],
    request,
    db,
  )
  assert.deepEqual(await service.searches(shop, { ...period, zeroOnly: true }, db), [
    { query: 'blue mug', searches: 2, zeroResultCount: 1, zeroResultRate: 0.5 },
  ])
  assert.deepEqual(
    (await service.sources(shop, period, db)).sources.map((row) => [row.source, row.sessions]),
    [['direct', 2]],
  )
  const incomplete = await service.behavior(shop, period, db)
  assert.equal(incomplete.series.length, 7)
  assert.equal(incomplete.previous, null)
  const old = new Date(Date.now() - 200 * 86_400_000)
  await db.insert(storefrontEvents).values(
    [shop, other].map((shopId) => ({
      ...id,
      shopId,
      eventType: 'page_view' as const,
      path: '/',
      occurredAt: old,
    })),
  )
  assert.equal((await service.behavior(shop, period, db)).hasCompletePreviousPeriod, true)
  assert.deepEqual(await service.purge(shop, db), { deleted: 1 })
  assert.equal((await allEvents(other)).length, 2)

  await cartService.setAnalyticsContext(shop, untracked.token, context, db)
  await cartService.setAnalyticsContext(shop, untracked.token, service.parseCartContext('revoke', null)!, db)
  const [cleared] = await db
    .select()
    .from(carts)
    .where(and(eq(carts.shopId, shop), eq(carts.token, untracked.token)))
  assert.equal(cleared?.analyticsContext, null)
})

test('a gift card paying the full checkout writes both server events and keeps the cart session', async () => {
  const { giftCardService } = await import('@shopnex/gift-cards')
  const { code } = await giftCardService.issue(shop, { amountCents: 5000 }, db)
  const view = await cartService.create(
    shop,
    channelId,
    db,
    [{ variantId: a.variants[0]!.id, quantity: 1 }],
    null,
    context,
  )
  const placed = await checkoutService.complete(
    shop,
    view.token,
    { email: 'gift-buyer@example.test', giftCardCode: code },
    { returnUrl: 'http://localhost:3000/checkout/return' },
    db,
  )
  assert.equal((await orderService.getById(shop, placed.orderId, db))?.financialStatus, 'paid')
  const linkedCart = await cartService.findByToken(shop, view.token, db)
  const events = await db.select().from(storefrontEvents).where(eq(storefrontEvents.orderId, placed.orderId))
  assert.deepEqual(events.map((event) => event.eventType).sort(), ['order_placed', 'purchase'])
  assert.ok(events.every((event) => event.cartId === linkedCart?.id && event.sessionId === context.sessionId))
})

test('the online payment resolver records a late purchase from pending, rejected or expired sessions', async () => {
  const { apps } = await import('@shopnex/core/schema')
  const { paymentSessions } = await import('@shopnex/payments/schema')
  const { paymentService } = await import('@shopnex/payments')
  const { checkoutCompleted } = await import('@shopnex/cart')
  const [app] = await db
    .insert(apps)
    .values({
      name: 'Test payment provider',
      appUrl: 'https://provider.example.test',
      clientId: 'app_fake_analytics',
      redirectUrls: [],
      scopes: ['write_payment_sessions'],
    })
    .returning()
  for (const [index, status] of (['pending', 'rejected', 'expired'] as const).entries()) {
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop,
        channelId,
        orderNumber: 6000 + index,
        email: 'buyer@example.test',
        subtotalCents: 500,
        totalCents: 500,
        paymentGateway: 'demo-online',
      })
      .returning()
    const view = await cartService.create(shop, channelId, db, [], null, context)
    const cart = (await cartService.findByToken(shop, view.token, db))!
    await db.transaction(async (tx) => {
      await cartService.markCompleted(tx, cart.id, order!)
      await checkoutCompleted.run(tx, { shopId: shop, cartId: cart.id, orderId: order!.id })
    })
    const [payment] = await db
      .insert(paymentSessions)
      .values({
        orderId: order!.id,
        appId: app!.id,
        shopId: shop,
        amountCents: 500,
        currency: 'USD',
        kind: 'payment',
        status,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()
    const events = async () =>
      (await db.select().from(storefrontEvents).where(eq(storefrontEvents.orderId, order!.id)))
        .map((row) => row.eventType)
        .sort()
    assert.deepEqual(await events(), ['order_placed'])
    await paymentService.resolve(shop, app!.id, payment!.id, {}, db)
    await paymentService.resolve(shop, app!.id, payment!.id, {}, db)
    assert.deepEqual(await events(), ['order_placed', 'purchase'])
  }
})

test('non-UTC database sessions bucket cross-midnight UTC events into the right local day, and refunded/cancelled orders match across product metrics', async () => {
  const { sql } = await import('drizzle-orm')
  const tzShop = 'test-analytics-tz'
  await db.insert(shops).values({ id: tzShop, name: 'TZ Shop', slug: tzShop })
  const item = await productService.create(tzShop, { title: 'Teapot', priceCents: 2400, status: 'active' }, db)
  const chResult = await db.execute<{ id: string }>(
    sql`insert into channels (shop_id, handle, name, type) values (${tzShop}, 'online-store', 'Online Store', 'online_store') returning id`,
  )
  const tzChannel = chResult.rows[0]!.id

  await db.execute(sql`SET TIME ZONE 'Asia/Shanghai'`)
  try {
    // Pick 02:00 Asia/Shanghai on today's Shanghai date (= 18:00 UTC on the previous calendar date).
    // If local time is before 02:00 Shanghai, use yesterday's 02:00 Shanghai so it stays < tomorrow bound.
    const shanghaiToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
    let crossMidnight = new Date(`${shanghaiToday}T02:00:00+08:00`)
    if (crossMidnight.getTime() > Date.now()) {
      crossMidnight = new Date(crossMidnight.getTime() - 86_400_000)
    }
    const expectedDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(crossMidnight)
    await db.insert(storefrontEvents).values({
      shopId: tzShop,
      eventType: 'page_view',
      visitorId: 'tz-visitor-1',
      sessionId: 'tz-session-1',
      path: '/',
      deviceType: 'desktop',
      occurredAt: crossMidnight,
    })
    const report = await service.behavior(tzShop, { days: 7, timezone: 'Asia/Shanghai' }, db)
    assert.equal(report.pageViews, 1)
    assert.equal(report.series.find((d) => d.day === expectedDay)?.pageViews, 1)

    // View + paid order on item, then transition through partially_refunded -> refunded -> cancelled
    await db.insert(storefrontEvents).values({
      shopId: tzShop,
      eventType: 'view_item',
      visitorId: 'tz-visitor-1',
      sessionId: 'tz-session-1',
      path: '/products/teapot',
      productId: item.id,
      deviceType: 'desktop',
      occurredAt: crossMidnight,
    })
    const [ord] = await db
      .insert(orders)
      .values({
        shopId: tzShop,
        channelId: tzChannel,
        orderNumber: 7001,
        email: 'tz@example.test',
        subtotalCents: 2400,
        totalCents: 2400,
        financialStatus: 'partially_refunded',
      })
      .returning()
    await db
      .insert(orderItems)
      .values({ orderId: ord!.id, productId: item.id, quantity: 2, title: item.title, unitPriceCents: 1200 })
    await db.insert(storefrontEvents).values({
      shopId: tzShop,
      eventType: 'purchase',
      visitorId: 'tz-visitor-1',
      sessionId: 'tz-session-1',
      path: '/checkout',
      orderId: ord!.id,
      deviceType: 'desktop',
      occurredAt: crossMidnight,
    })

    const partial = (await service.productReport(tzShop, { days: 7, timezone: 'Asia/Shanghai', sort: 'views' }, db))[0]
    assert.deepEqual(
      [partial?.paidOrders, partial?.unitsSold, partial?.convertedSessions, partial?.conversionRate],
      [1, 2, 1, 1],
    )

    await db.update(orders).set({ financialStatus: 'refunded' }).where(eq(orders.id, ord!.id))
    const refunded = (await service.productReport(tzShop, { days: 7, timezone: 'Asia/Shanghai', sort: 'views' }, db))[0]
    assert.deepEqual(
      [refunded?.paidOrders, refunded?.unitsSold, refunded?.convertedSessions, refunded?.conversionRate],
      [0, 0, 0, 0],
    )

    await db.update(orders).set({ financialStatus: 'paid', cancelledAt: new Date() }).where(eq(orders.id, ord!.id))
    const cancelled = (await service.productReport(tzShop, { days: 7, timezone: 'Asia/Shanghai', sort: 'views' }, db))[0]
    assert.deepEqual(
      [cancelled?.paidOrders, cancelled?.unitsSold, cancelled?.convertedSessions, cancelled?.conversionRate],
      [0, 0, 0, 0],
    )
  } finally {
    await db.execute(sql`SET TIME ZONE 'UTC'`)
  }
})
