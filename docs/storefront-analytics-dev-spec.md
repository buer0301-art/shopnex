# 店铺埋点与用户行为分析开发规范（Implementation Spec）

> **文档定位**：本文件是面向研发/AI 编程代理（如 `gpt-6.2-sol`）的**单一可执行开发与验收规范（Single Source of Truth）**。请严格按本文定义的范围、架构边界、文件清单、数据契约、统计口径与验收红线执行，**不得擅自扩展二期范围，不得绕过任何工程门禁**。
> **关联背景文档**：需求演变与评审记录见 `docs/storefront-analytics-plan.md`（本文已吸收全部 v4 最终决策，开发以此文档为准）。

---

## 1. 需求范围（Scope）

### 1.1 本期必做（In-Scope）
1. **第一方轻量埋点采集与存储（新模块 `modules/analytics`）**：
   - 支持 **9 类标准事件**：6 类客户端公开白名单事件（`page_view`、`view_item`、`view_collection`、`search`、`add_to_cart`、`remove_from_cart`）+ 3 类仅服务端事件（`begin_checkout`、`order_placed`、`purchase`）；
   - 按 `shop_id` 严格多租户隔离，支持匿名 `visitor_id` + 30 分钟滚动 `session_id` + 渠道归因（`referrer_host` / `utm_*`）+ 设备类型 + 币种快照 + 客户端发生时间 `occurred_at`；
   - 支持 Bot UA 过滤、公开接口速率限制、路径与搜索词脱敏、数据库层幂等去重与按保留天数手动清理过期明细。
2. **多主题零侵入采集运行时（`templates/storefront` + `packages/storefront-sdk`）**：
   - 在 `templates/storefront/src/core/theme.ts` 注入 `#shopnex-page-context` JSON 与 `/shopnex/tracker.js`（预览模式 `?shopnex_preview=` 静默）；
   - 在 `packages/storefront-sdk/src/cart.ts` 统一派发 `shopnex:cart-change` 事件并透传 `x-shopnex-analytics` 请求头至 `carts.analytics_context`（自动覆盖全部 5 套官方主题，**禁止逐套修改主题业务代码**）；
   - 通过 `carts.analytics_context` 完成 Storefront → 托管结账页跨域会话缝合与授权状态传递；
   - 联动 `window.shopnexConsent`（拆分 `analytics` 与 `marketing` 授权位，撤回授权同步清理服务端 `carts.analytics_context`）；
   - 支持通过店铺域名参数 `?_sn_optout=1/0` 实现跨域自访排除；
   - 联动 GDPR 客户擦除（`modules/privacy/src/privacy.ts` 擦除购物车时清空 `analyticsContext`）。
3. **服务端结账与成交双钩子（`modules/cart` + `modules/analytics`）**：
   - 在 `apps/admin-ui/src/screens/checkout/functions.ts` 的 `getCheckout` 幂等落库 `begin_checkout`（脱敏路径 `/checkout`）；
   - 在 `modules/cart/src/cart.hooks.ts` 新增 `checkoutCompleted` 钩子并在 `checkout.ts` 的 `cartService.markCompleted(tx, cart.id, order)` **之后**触发；
   - `modules/analytics` 同时订阅 `checkoutCompleted`（落库 `order_placed`，若已付清同步落库 `purchase`）与 `orderEvent('order.paid')`（落库异步/手动收款 `purchase`）。
4. **第三方客户端像素转发（GA4 / Meta Pixel / TikTok Pixel）**：
   - 仅依据后台严格正则校验通过的纯 ID 动态加载官方脚本，复用 `@shopnex/storefront-sdk/money` 的 `moneyAmount` 换算金额；
   - 结账确认页仅在 `order.financialStatus === 'paid'` 且有对应授权时补发第三方 `purchase`（`localStorage` 24h TTL 按 `order.id` 防跨标签页/刷新重报）。
5. **商家后台界面与全量中文化（`apps/admin-ui` + `packages/admin-i18n`）**：
   - 新增一级菜单「数据分析」（`/admin/analytics`）：5 张 KPI 卡片 + 趋势折线图 + 5 步递进转化漏斗 + 同源商品行为表现榜 + 首触渠道/设备双栏 + 搜索热词榜（高亮零结果词）+ 无数据引导 + 首页联动入口；
   - 新增设置页「追踪与像素」（`/admin/settings/tracking`）：第一方开关、保留周期（90/180/365 天，默认 180 天）、清理按钮、跨域名自访排除快捷跳转、GA4/Meta/TikTok ID 配置；
   - 补全 `packages/admin-i18n/src/messages.ts` 全部中文翻译。

### 1.2 明确不做（Out-of-Scope，严禁过度设计）
- ❌ 不新建独立的日级预聚合表或后台定时 Cron 清理任务（一期单表+复合索引+手动清理即可）；
- ❌ 不实现三套多触点归因模型（一期统一采用「会话首触归因」）；
- ❌ 不实现漏斗多分支路径图（一期用递进漏斗 + 标注真实 `view_item` 会话数）；
- ❌ 不实现第三方服务端补发（Meta Conversions API / GA4 Measurement Protocol）；
- ❌ 不实现统计失败独立重试队列或对账补录系统（使用事务 savepoint + 日志容错，绝不阻断主交易）；
- ❌ 不允许商家输入任意自定义 `<script>` / HTML 代码作为 Pixel 配置（仅允许白名单纯 ID）。

---

## 2. 技术约束与参考实现（必须遵守仓库现有范式）

开发前务必先阅读以下现有文件作为编码模板：
- **模块脚手架与导出**：`modules/languages/package.json`、`modules/languages/src/languages.module.ts`、`modules/languages/tests/module.test.ts`
- **事务内钩子与容错写法**：`modules/orders/src/orders.hooks.ts`、`modules/cart/src/cart.hooks.ts`、`modules/email/src/notifications.ts`（第 313–345 行 savepoint 模式）
- **时区处理与订单有效口径**：`modules/orders/src/analytics.ts`（第 22–60 行 `resolveTimezone` 与 `counted` 口径）
- **前台运行时构建与注入**：`templates/storefront/scripts/themes.mjs`、`templates/storefront/src/runtime/consent.ts`、`templates/storefront/src/pages/shopnex/consent.js.ts`、`templates/storefront/src/core/theme.ts`
- **后台仪表盘与图表组件**：`apps/admin-ui/src/screens/home/home-dashboard.tsx`、`apps/admin-ui/src/screens/settings/cookie-banner-card.tsx`
- **硬性代码红线**：
  1. 严禁使用 `any`；
  2. `*.schema.ts` 与 `*.contract.ts` 严禁导入 `@shopnex/db` 或任何 `node:*` 模块（否则 `pnpm bundle:check` 必败）；
  3. `modules/analytics/package.json` 必须包含非空 `"description"`，且 `dependencies` 必须与 `src/` 实际 `@shopnex/*` 导入和 `analytics.module.ts` 的 `dependsOn` 严格 1:1 一致（否则 `pnpm modules:check` 与 `modules/api/tests/modules.test.ts` 必败）；
  4. `admin.analytics` 必须与现有 `ordersModule.router.analytics` 合并挂载，严禁覆盖 `/admin/analytics/overview`；
  5. 公开密钥请求头必须使用 `packages/storefront-sdk/src/constants.ts` 导出的 `PUBLISHABLE_KEY_HEADER`（值为 `'x-shopnex-key'`），上报协议统一用 `fetch(..., { keepalive: true })`，禁止使用 `navigator.sendBeacon`。

---

## 3. 精确文件改动清单（File Map）

### 3.1 新建文件
| 文件路径 | 职责 |
|---|---|
| `modules/analytics/package.json` | 模块包定义（含 `description`、`exports`: `.` / `./schema` / `./contract` / `./router` / `./module`、`typecheck`/`test` 脚本） |
| `modules/analytics/tsconfig.json` | 与 `modules/languages/tsconfig.json` 保持一致 |
| `modules/analytics/src/analytics.schema.ts` | Drizzle 表定义 `storefrontEvents`、`shopTrackingSettings`、事件枚举与 `CartAnalyticsContext` / 校验常量（**浏览器安全**） |
| `modules/analytics/src/analytics.contract.ts` | Zod 输入/输出 Schema、Pixel ID 正则校验（**浏览器安全**） |
| `modules/analytics/src/analytics.ts` | 核心服务：事件白名单清洗/脱敏/Bot 过滤/限流/入库、5 大聚合查询、设置 CRUD、过期清理 |
| `modules/analytics/src/analytics.hooks.ts` | 订阅 `checkoutCompleted` 与 `orderEvent('order.paid')`（savepoint 容错，幂等写 `order_placed` 与 `purchase`） |
| `modules/analytics/src/analytics.router.ts` | 导出 `analytics`（`scoped('read_analytics')`）与 `tracking`（读 `scoped('read_analytics')`、写/清理 `shopManager`） |
| `modules/analytics/src/analytics.module.ts` | `defineModule({ name: 'analytics', dependsOn: [...], tables: { storefrontEvents, shopTrackingSettings }, router: { analytics, tracking } })` |
| `modules/analytics/src/index.ts` | 导出服务、错误类并加载 `./analytics.hooks` |
| `modules/analytics/tests/module.test.ts` | 校验 manifest 的 name、tables、router groups（对齐其他模块） |
| `modules/analytics/tests/analytics.test.ts` | 完整服务层单元测试（见第 7 节用例） |
| `modules/analytics/tests/router.test.ts` | 路由权限（`read_analytics` / `shopManager`）与输入校验测试 |
| `modules/db/migrations/0069_storefront_analytics.sql` | 由 `pnpm db:generate` 生成（执行前检查最新序号，若 0069 已占则顺延） |
| `templates/storefront/src/runtime/tracker.ts` | 前台埋点与第三方 Pixel 转发运行时 |
| `templates/storefront/src/core/tracker-script.ts` | 读取 `built/tracker.js` 并生成带版本 hash 的 `/shopnex/tracker.js?v=...`（仿 `consent-script.ts`） |
| `templates/storefront/src/pages/shopnex/tracker.js.ts` | 对外提供 `/shopnex/tracker.js`（仿 `consent.js.ts`） |
| `apps/admin-ui/src/routes/admin/analytics.tsx` | `/admin/analytics` 路由入口 |
| `apps/admin-ui/src/screens/analytics/analytics-dashboard.tsx` | 5 大分析看板 UI 组件 |
| `apps/admin-ui/src/routes/admin/settings/tracking.tsx` | `/admin/settings/tracking` 路由入口 |
| `apps/admin-ui/src/screens/settings/tracking-settings.tsx` | 追踪开关、保留周期、清理、跨域名自访排除与第三方 Pixel 设置 UI |

### 3.2 修改文件
| 文件路径 | 修改要点 |
|---|---|
| `modules/core/src/core.schema.ts` | 在 `API_SCOPES` 与 `SCOPE_DESCRIPTIONS` 新增 `read_analytics` |
| `modules/cart/src/cart.schema.ts` | `carts` 表新增 `analyticsContext: jsonb('analytics_context').$type<CartAnalyticsContext \| null>()`（默认 `null`） |
| `modules/cart/src/cart.hooks.ts` | 新增并导出 `checkoutCompleted = defineHook<{ shopId: string; cartId: string; orderId: string }, Conn>('checkout.completed')` |
| `modules/cart/src/cart.ts` | `create` / `addLines` / `updateLines` 支持写入或清空（`null`）`carts.analyticsContext` |
| `modules/cart/src/checkout.ts` | 在第 525 行 `await cartService.markCompleted(tx, cart.id, order)` **之后**调用 `await checkoutCompleted.run(tx, { shopId, cartId: cart.id, orderId: order.id })` |
| `modules/privacy/src/privacy.ts` | 擦除客户购物车时（第 258 行）改为 `.set({ email: null, customerId: null, analyticsContext: null })` |
| `packages/storefront-sdk/src/constants.ts` | 新增 `ANALYTICS_CONTEXT_HEADER = 'x-shopnex-analytics'` |
| `packages/storefront-sdk/src/schemas.ts` & `contract.ts` | `shop.get` 增加 `tracking` 输出字段；新增 `analytics.events` (`POST /storefront/analytics/events`) 契约 |
| `packages/storefront-sdk/src/cart.ts` | `addToCart` / `setLineQuantity` 成功后派发 `shopnex:cart-change`；`POST`/`PATCH` 请求读取 `window.__shopnexAnalyticsHeader?.()` 附带 `x-shopnex-analytics` 请求头 |
| `modules/storefront/package.json` & `src/storefront.router.ts` | 引入 `@shopnex/analytics`；实现 `shop.get` 的 `tracking` 字段、`analytics.events` 上报接口、并在 `cart.create`/`linesAdd`/`linesUpdate` 解析 `x-shopnex-analytics`（含 `'revoke'` 清理指令）同步至 `carts.analyticsContext` |
| `modules/api/package.json`、`src/router.ts`、`src/openapi-locales.ts` | 引入 `@shopnex/analytics`；合并挂载 `admin.analytics`（`{ ...ordersModule.router.analytics, ...analyticsModule.router.analytics }`）并新增 `admin.tracking`；在 `openapi-locales.ts` 补齐 `'Admin · Tracking': '后台 · 追踪与像素'` |
| `modules/api/tests/hooks.test.ts` | 更新 `orderEvent.listeners` 断言加入 `'analytics.purchase'`，新增 `checkoutCompleted.listeners` 断言 `['analytics.checkout']` |
| `templates/storefront/scripts/themes.mjs` | `scripts` 数组新增 `tracker`（`src/runtime/tracker.ts` → `built/tracker.js`） |
| `templates/storefront/src/core/theme.ts` | 非预览态 `contentForHeader` 注入 `#shopnex-page-context` JSON（含 `tracking` 公开配置、`pageType`、商品/分类/搜索信息）及 `<script type="module" src="${trackerScriptUrl()}"></script>` |
| `apps/admin-ui/src/screens/checkout/functions.ts` & `checkout-page.tsx` | `getCheckout` 加载活动结账页时幂等记录 `begin_checkout`（脱敏路径 `/checkout`），并返回最小 `tracking` + `consent` 信息供确认页在 `order.financialStatus === 'paid'` 时补发第三方 Pixel |
| `apps/admin-ui/src/lib/scopes.ts` | `SCOPE_RESOURCES` 新增 `{ key: 'analytics', label: 'Analytics', hint: 'Storefront traffic, funnel and behavior analytics' }` |
| `apps/admin-ui/src/components/admin/nav.ts` & `use-nav-filter.ts` | 主菜单新增 `/admin/analytics`（位于 Home 下方）；设置菜单新增 `/admin/settings/tracking`（`Shop` 分组下） |
| `apps/admin-ui/src/screens/home/home-dashboard.tsx` | 增加跳转 `/admin/analytics` 的行为分析摘要/快捷入口 |
| `packages/admin-i18n/src/messages.ts` | 补齐所有新增文案的 `zhCN`（及必要的 `en`）翻译，确保无重复 key |
| `docs/architecture.md` | 运行 `node scripts/modules-check.mjs --write` 自动更新 |

---

## 4. 数据结构、接口契约与核心公式

### 4.1 数据库表（`modules/analytics/src/analytics.schema.ts`）
1. **事件枚举**：
   - `CLIENT_ANALYTICS_EVENTS = ['page_view', 'view_item', 'view_collection', 'search', 'add_to_cart', 'remove_from_cart'] as const`
   - `SERVER_ANALYTICS_EVENTS = ['begin_checkout', 'order_placed', 'purchase'] as const`
   - `ANALYTICS_EVENTS = [...CLIENT_ANALYTICS_EVENTS, ...SERVER_ANALYTICS_EVENTS] as const`
   - `DEVICE_TYPES = ['desktop', 'tablet', 'mobile'] as const`
2. **`storefront_events` 表关键列与约束**：
   - `id`: `uuid().primaryKey().defaultRandom()`
   - `shopId`: `text('shop_id').notNull().references(() => shops.id, { onDelete: 'cascade' })`
   - `eventType`: `text('event_type').$type<AnalyticsEventType>().notNull()` + `check` 约束
   - `visitorId`: `text('visitor_id').notNull()`
   - `sessionId`: `text('session_id').notNull()`
   - `path`: `text('path').notNull()`（脱敏路径，`/checkout/*` 强制存为 `'/checkout'`）
   - `pageType`: `text('page_type')`
   - `productId`: `uuid('product_id')`（不加外键级联删除，保留历史统计；`order_placed`/`purchase` 固定 `null`）
   - `productHandle`: `text('product_handle')`
   - `variantId`: `uuid('variant_id')`
   - `cartId`: `uuid('cart_id')`（存内部 `carts.id` UUID，绝不存 bearer `token`）
   - `orderId`: `uuid('order_id')`
   - `searchQuery`: `text('search_query')`（trim + lowercase + 截断 120 字；若匹配邮箱或 7 位以上连续数字则脱敏为 `null` 或替换）
   - `searchResults`: `integer('search_results')`
   - `valueCents`: `integer('value_cents')`
   - `currency`: `text('currency')`
   - `quantity`: `integer('quantity')`
   - `referrerHost`: `text('referrer_host')`
   - `utmSource` / `utmMedium` / `utmCampaign`: `text(...)`
   - `deviceType`: `text('device_type').$type<DeviceType>().notNull()`
   - `occurredAt`: `timestamp('occurred_at').notNull().defaultNow()`
   - `createdAt`: `timestamp('created_at').notNull().defaultNow()`
   - **索引**：
     - `index('storefront_events_shop_occurred_type_idx').on(t.shopId, t.occurredAt, t.eventType)`
     - `index('storefront_events_shop_type_occurred_idx').on(t.shopId, t.eventType, t.occurredAt)`
     - `index('storefront_events_shop_product_occurred_idx').on(t.shopId, t.productId, t.occurredAt)`
     - `index('storefront_events_shop_session_idx').on(t.shopId, t.sessionId, t.occurredAt)`
     - `uniqueIndex('storefront_events_purchase_order_uniq').on(t.shopId, t.orderId).where(sql\`${t.eventType} = 'purchase' and ${t.orderId} is not null\`)`
     - `uniqueIndex('storefront_events_placed_order_uniq').on(t.shopId, t.orderId).where(sql\`${t.eventType} = 'order_placed' and ${t.orderId} is not null\`)`
     - `uniqueIndex('storefront_events_checkout_cart_uniq').on(t.shopId, t.cartId, t.sessionId).where(sql\`${t.eventType} = 'begin_checkout' and ${t.cartId} is not null\`)`
3. **`shop_tracking_settings` 表**：
   - `shopId`: `text('shop_id').primaryKey().references(() => shops.id, { onDelete: 'cascade' })`
   - `firstPartyEnabled`: `boolean('first_party_enabled').notNull().default(true)`
   - `ga4MeasurementId`: `text('ga4_measurement_id')`（正则 `/^G-[A-Z0-9]{6,15}$/`）
   - `metaPixelId`: `text('meta_pixel_id')`（正则 `/^\d{10,20}$/`）
   - `tiktokPixelId`: `text('tiktok_pixel_id')`（正则 `/^[A-Z0-9]{10,25}$/`）
   - `retentionDays`: `integer('retention_days').notNull().default(180)`（枚举 `90 | 180 | 365`）
   - `updatedAt`: `timestamp('updated_at').notNull().defaultNow()`

### 4.2 上报与校验规则
- `POST /api/v1/storefront/analytics/events` 输入：
  ```ts
  {
    events: Array<{
      eventType: 'page_view' | 'view_item' | 'view_collection' | 'search' | 'add_to_cart' | 'remove_from_cart'
      visitorId: string // 8..64 chars, /^[A-Za-z0-9_-]+$/
      sessionId: string // 8..64 chars, /^[A-Za-z0-9_-]+$/
      path: string // 须以 '/' 开头，服务端剔除 query 并把 /checkout/* 归一化为 /checkout
      pageType?: string
      productId?: string // UUID，服务端校验属于当前 shopId
      productHandle?: string
      variantId?: string // UUID
      searchQuery?: string
      searchResults?: number // int >= 0
      valueCents?: number // int >= 0
      currency?: string // 3 位大写字母
      quantity?: number // int >= 1
      referrerHost?: string
      utmSource?: string
      utmMedium?: string
      utmCampaign?: string
      deviceType: 'desktop' | 'tablet' | 'mobile'
      occurredAt?: string // ISO 时间戳；若与服务器当前时间差 <= 5 分钟则采纳，否则回退 now()
    }> // min 1, max 20
  }
  ```
- **防刷与静默规则**：
  - 若 `shop_tracking_settings.firstPartyEnabled === false`：直接返回 `{ accepted: 0, rejected: 0 }`；
  - 若 `User-Agent` 匹配 `/bot|crawler|spider|headless|lighthouse|prerender/i`：直接返回 `{ accepted: 0, rejected: 0 }`；
  - IP + `shopId` 速率限制（复用 `modules/auth/src/rate-limit.ts` 同样模式或内存滑动窗口，例如每分钟每 IP+店铺最多 120 批），超限返回 `429`；
  - 若客户端传入 `begin_checkout` / `order_placed` / `purchase`：Zod 白名单直接 `400` 拒绝；
  - 若单批中部分事件含不属于当前店铺的 `productId`：丢弃该非法 `productId` 或拒绝该条并在 `rejected` 计数，不阻断合法条入库。

### 4.3 5 大报表严格计算口径（必须与此处完全一致）
所有时间切分均复用 `modules/orders/src/analytics.ts` 的 `resolveTimezone`（按访客时区切整天，支持 `days: 7 | 30 | 90`）。

1. **行为概览 (`GET /admin/analytics/behavior`)**：
   - `pageViews`：`COUNT(*)` where `event_type = 'page_view'`
   - `visitors`：`COUNT(DISTINCT visitor_id)`
   - `sessions`：`COUNT(DISTINCT session_id)`
   - `bounceRate`：`单次 page_view 且无 search/add_to_cart/begin_checkout/order_placed/purchase 互动的会话数 ÷ sessions`（`sessions === 0` 返回 `null`）
   - `conversionRate`：`有 purchase 事件的去重 session_id 数 ÷ sessions`（`sessions === 0` 返回 `null`）
   - `hasCompletePreviousPeriod`：`earliestOccurredAt !== null && earliestLocalDate <= previousStart`；为 `false` 时前端不显示环比涨跌幅，显示 `—` 并提示数据积累中。
   - `series`：按日补零序列（`day`, `pageViews`, `visitors`, `sessions`, `conversions`）。

2. **5 步递进漏斗 (`GET /admin/analytics/funnel`)**：
   - 先统计各步实际独立去重会话集合 `S_purchase`, `S_checkout`, `S_cart`, `S_view`, `S_all`；
   - 严格递进达成集合：
     - `step5 = S_purchase`
     - `step4 = S_checkout ∪ step5`
     - `step3 = S_cart ∪ step4`
     - `step2 = S_view ∪ step3`
     - `step1 = S_all ∪ step2`
   - 同时返回每步的 `sessions`（递进达成数）、`rawSessions`（真实独立行为会话数）、`stepRate`（相对上一步转化率，分母 0 为 `null`）、`overallRate`（相对 step1 转化率）。

3. **商品行为表现榜 (`GET /admin/analytics/products`)**：
   - **订单系统独立统计**（来自 `order_items JOIN orders`，限定 `orders.shop_id = shopId`、`orders.cancelled_at is null`、`orders.financial_status = 'paid'` 或有效口径且限定在线商店渠道）：
     - `paidOrders`（`COUNT(DISTINCT orders.id)`，同单多规格只计 1 单）
     - `unitsSold`（`SUM(order_items.quantity)`）
   - **同源行为转化指标**（绝不跨人群相除）：
     - `viewSessions`：周期内有 `view_item` 该商品的去重 `session_id` 数；
     - `addToCartSessions`：上述 `viewSessions` 集合中同时有 `add_to_cart` 该商品的会话数；
     - `convertedSessions`：上述 `viewSessions` 集合中存在 `purchase` 事件且对应 `order_items.product_id` 包含该商品的会话数；
     - `addToCartRate = viewSessions > 0 ? addToCartSessions / viewSessions : null`；
     - `conversionRate = viewSessions > 0 ? convertedSessions / viewSessions : null`。
   - 排序支持：`views`（默认按浏览会话降序）与 `low_conversion`（过滤 `viewSessions >= 5` 按浏览转化率升序、浏览量降序）。

4. **流量来源与设备 (`GET /admin/analytics/sources`)**：
   - 先用 `DISTINCT ON (session_id) ... ORDER BY session_id, occurred_at ASC, id ASC` 取每个会话首条事件；
   - 来源名称规则：优先 `utm_source`（若带 `utm_medium` 拼为 `utm_source / utm_medium`）→ 其次 `referrer_host` → 否则 `'direct'`；
   - 返回 Top 10 来源（`source`, `sessions`, `share`, `conversions`, `conversionRate`）与 3 类设备分布（`desktop` / `mobile` / `tablet`）。

5. **站内搜索热词 (`GET /admin/analytics/searches`)**：
   - 过滤 `event_type = 'search' AND search_query IS NOT NULL AND search_query <> ''`；
   - 按 `search_query` 聚合：`searches`（总搜索次数）、`zeroResultCount`（`search_results = 0` 次数）、`zeroResultRate`；返回 Top 20（支持筛选「仅看零结果」）。

---

## 5. 前端运行时与 Pixel 转发细则

### 5.1 `/shopnex/tracker.js` 执行流
1. **立即退出**：检测到 URL 含 `shopnex_preview=` 参数，直接 `return`；
2. **跨域自访排除处理（必须在采首屏前完成）**：
   - 检查 `URLSearchParams.get('_sn_optout')`：
     - 值为 `'1'` → 写入 `localStorage.setItem('shopnex_analytics_optout', '1')`，清理 URL 参数（`history.replaceState`），直接 `return`；
     - 值为 `'0'` → 删除 `localStorage.removeItem('shopnex_analytics_optout')`，清理 URL 参数，继续正常执行；
   - 若 `localStorage.getItem('shopnex_analytics_optout') === '1'` → 直接 `return`。
3. **身份与会话管理**：
   - `visitor_id`：`localStorage` 键 `shopnex_vid`（不存在则 `crypto.randomUUID()`）；
   - `session_id`：`localStorage` 键 `shopnex_sid` + `shopnex_sid_ts`（超 30 分钟重新生成新 `session_id` 并以当前着陆 URL 重新记录 `referrer_host` / `utm_*`）；
   - 暴露 `window.__shopnexAnalyticsHeader = () => string | null` 给 `@shopnex/storefront-sdk/cart`：
     - 若处于排除态或无授权，返回 `null`；
     - 否则返回 `CartAnalyticsContext` 的 base64url JSON。
4. **授权监听与撤回清理**：
   - 监听 `document.addEventListener('shopnex:consent', ...)`：
     - 若 `analytics` 从 `true` 变为 `false`：立刻清空内存队列；若 `localStorage.getItem('shopnex-cart')` 存在，向 `PATCH /api/v1/storefront/carts/{token}/lines` 或轻量头传 `x-shopnex-analytics: revoke`（或单独轻量清理调用）清除服务端 `carts.analytics_context`；
     - 若 `analytics` / `marketing` 从 `false` 变为 `true`：按需初始化对应第三方 Pixel 脚本并补发当前页事件。
5. **第三方 Pixel 转发映射**（金额统一用 `@shopnex/storefront-sdk/money` 的 `moneyAmount` 转为十进制数值）：
   - **GA4**（需 `ga4MeasurementId` + `analytics` 授权）：`gtag('config', id, { send_page_view: false })`，手动映射 `page_view`、`view_item`、`search`、`add_to_cart`、`remove_from_cart`、`begin_checkout`、`purchase`；
   - **Meta Pixel**（需 `metaPixelId` + `marketing` 授权）：映射 `PageView`、`ViewContent`、`Search`、`AddToCart`、`InitiateCheckout`、`Purchase`（携带 `eventID: order.id`）；
   - **TikTok Pixel**（需 `tiktokPixelId` + `marketing` 授权）：映射 `ttq.page()`、`ViewContent`、`Search`、`AddToCart`、`InitiateCheckout`、`CompletePayment`（携带 `event_id: order.id`）；
   - **脱敏要求**：发给第三方任何 `page_location` 均不得包含 `/checkout/{token}` 的 token 段（统一替换为 `/checkout`）。

---

## 6. 建议执行顺序与阶段验证命令

请严格按以下 4 个阶段推进，每个阶段完成即运行对应检查命令，全部通过再进入下一阶段：

### 阶段 1：后端模块、Schema、钩子与门禁
1. 修改 `modules/core/src/core.schema.ts`、`modules/cart/src/{cart.schema.ts,cart.hooks.ts,cart.ts,checkout.ts}`、`modules/privacy/src/privacy.ts`；
2. 创建完整 `modules/analytics`（`package.json`、`tsconfig.json`、`src/*`、`tests/*`）；
3. 更新 `packages/storefront-sdk`、`modules/storefront`、`modules/api`（含 `router.ts`、`openapi-locales.ts`、`tests/hooks.test.ts`）；
4. 执行迁移与门禁验证：
   ```bash
   pnpm install --prefer-offline
   pnpm db:generate
   pnpm db:migrate
   node scripts/modules-check.mjs --write
   pnpm modules:check
   pnpm bundle:check
   pnpm --filter @shopnex/analytics --filter @shopnex/cart --filter @shopnex/privacy --filter @shopnex/api --filter @shopnex/storefront-sdk typecheck
   pnpm --filter @shopnex/analytics --filter @shopnex/cart --filter @shopnex/privacy test
   pnpm --filter @shopnex/api test
   pnpm --filter @shopnex/db test
   ```

### 阶段 2：前台 SDK、运行时 `/shopnex/tracker.js` 与托管结账打点
1. 升级 `packages/storefront-sdk/src/cart.ts`（`shopnex:cart-change` + `x-shopnex-analytics` 请求头）；
2. 实现 `templates/storefront/src/runtime/tracker.ts`、`src/core/tracker-script.ts`、`src/pages/shopnex/tracker.js.ts`，更新 `scripts/themes.mjs` 与 `src/core/theme.ts`；
3. 升级 `apps/admin-ui/src/screens/checkout/functions.ts` 与 `checkout-page.tsx`（`begin_checkout` 服务端幂等落库 + 确认页付清态第三方 Pixel 防重补发）；
4. 运行构建与类型检查：
   ```bash
   node templates/storefront/scripts/themes.mjs
   ASTRO_TELEMETRY_DISABLED=1 pnpm --dir templates/storefront typecheck
   pnpm --dir templates/storefront test
   ```

### 阶段 3：商家后台看板、追踪设置与中文化
1. 更新 `apps/admin-ui/src/lib/scopes.ts`、`nav.ts`、`use-nav-filter.ts`；
2. 实现 `/admin/analytics`（`analytics-dashboard.tsx`）与 `/admin/settings/tracking`（`tracking-settings.tsx`），并在 `home-dashboard.tsx` 增加联动入口；
3. 补齐 `packages/admin-i18n/src/messages.ts` 全部中文翻译；
4. 运行检查：
   ```bash
   pnpm --filter @shopnex/admin-i18n --filter @shopnex/admin-ui typecheck
   pnpm bundle:check
   ```

### 阶段 4：全链路端到端验收
按第 7 节验收清单逐项执行并记录实测结果。

---

## 7. 验收标准（Definition of Done）

只有当以下 **全部门禁项 + 全部自动化测试 + 全部端到端验收项** 100% 通过，才算开发完成。

### 7.1 工程门禁红线（全部必须 0 错误退出）
- [ ] `pnpm modules:check` 通过（含 `docs/architecture.md` 最新依赖图一致）
- [ ] `pnpm bundle:check` 通过（0 服务端代码泄漏进浏览器包）
- [ ] 全量 TypeScript 检查通过（`@shopnex/core`、`@shopnex/cart`、`@shopnex/analytics`、`@shopnex/privacy`、`@shopnex/storefront`、`@shopnex/api`、`@shopnex/storefront-sdk`、`@shopnex/admin-i18n`、`@shopnex/admin-ui`、`templates/storefront`）
- [ ] 自动化测试全绿：`@shopnex/analytics`、`@shopnex/cart`、`@shopnex/privacy`、`@shopnex/api`（含 `modules.test.ts` 与 `hooks.test.ts`）、`@shopnex/db`（含 `move-data.test.ts`）、`@shopnex/storefront-sdk`、`templates/storefront`

### 7.2 核心业务自动化测试用例矩阵（必须全部由单元测试或集成测试覆盖）
| 编号 | 场景 | 必须断言的预期结果 |
|---|---|---|
| **AC-01** | 公开接口事件白名单与防刷 | 6 类白名单事件正常入库；提交 `begin_checkout`/`order_placed`/`purchase` 被 `400` 拒绝；Bot UA 返回 `accepted: 0`；超批（>20）或非法 `productId` 按规拒绝 |
| **AC-02** | 货到付款 / 银行转账下单与收款 | 下单后 `order_placed = 1, purchase = 0`；后台标记已付款后 `purchase = 1`，重复触发不增 |
| **AC-03** | 礼品卡全额支付 | 下单即付清：`order_placed = 1, purchase = 1`，均关联正确购物车会话（验证 `checkoutCompleted` 在 `markCompleted` 之后生效） |
| **AC-04** | 在线支付应用（pending / rejected / expired → paid） | `pending`/`rejected`/`expired` 时 `purchase = 0` 且确认页不报第三方 Pixel；收到 `order.paid` 回调后第一方 `purchase = 1` |
| **AC-05** | 结账页幂等与路径脱敏 | 多次调用 `getCheckout` 仅记录 1 条 `begin_checkout`；入库 `path` 严格为 `'/checkout'`（不含 token），`cart_id` 为内部 UUID |
| **AC-06** | 授权拆分与撤回清理 | 只同意 `analytics` 不同意 `marketing` 时不加载 Meta/TikTok；加购后撤回授权触发 `revoke` 将 `carts.analytics_context` 置 `null`，后续结账不再追踪 |
| **AC-07** | GDPR 客户数据擦除 | 调用 `privacyService.erase` 后，该客户关联购物车的 `analyticsContext` 被清空为 `null` |
| **AC-08** | 跨域自访排除 | 前台访问带 `?_sn_optout=1` 写入店铺域 `localStorage` 且首屏 0 上报、URL 剥离参数；带 `?_sn_optout=0` 后恢复正常采集 |
| **AC-09** | 搜索翻页去重与零结果 | `/search?q=shoes` 计 1 次 `search`（不计 `view_collection`）；`/search?q=shoes&after=xxx` 翻页不重复计 `search`；无匹配商品计 `search_results = 0` |
| **AC-10** | 漏斗单调性与快捷加购 | 首页快捷加购并成交时，`rawSessions(view_item) = 0`，递进漏斗严格单调递减且转化率 ∈ `[0%, 100%]` |
| **AC-11** | 一单多品与同源商品转化率 | 一笔订单买 A/B 两件商品，A/B 各自 `paidOrders = 1`；未授权访客下单计入 `paidOrders`，不计入同源 `conversionRate`（避免 >100%）；分母为 0 返回 `null` |
| **AC-12** | 环比完整性与多租户隔离 | 最早事件晚于上期起点时 `hasCompletePreviousPeriod = false`（前端显示 `—`）；A/B 两家店铺事件、设置与报表 100% 隔离 |
| **AC-13** | 权限与 Pixel ID 防 XSS | 普通员工无法调用 `PUT /admin/tracking/settings` 与 `purge`（403）；含 `<script>` 等非法 Pixel ID 被正则拒绝（400）；持 `read_analytics` Token 可读报表 |
| **AC-14** | 确认页第三方 Pixel 防重 | 确认页在 `financialStatus === 'paid'` 时正确调用 mock `gtag`/`fbq`/`ttq`（金额用 `moneyAmount` 换算，无 `/checkout/{token}`），刷新或同浏览器另一标签页打开不重复触发 |

### 7.3 浏览器实测验收红线
- [ ] 在真实本地环境（Storefront `:4321` + Admin `:3000`）走完一次完整买家路径：`访问首页 → 搜索有/无结果词 → 浏览商品详情 → 加购多件商品 → 进入结账页（刷新验证不重复） → 下单并确认收款`；
- [ ] 装修预览模式（`?shopnex_preview=`）访问前台确认 0 条埋点请求发出；
- [ ] 打开后台 `/admin/analytics`：5 张 KPI、趋势图、5 步漏斗、商品表现榜、渠道/设备分布、搜索热词（含零结果标红）全部正确渲染真实数据，中文界面完整，0 Console 报错、0 `>=400` 网络请求；
- [ ] 打开后台 `/admin/settings/tracking`：开关、保留周期保存、过期清理、Pixel ID 校验与跨域名自访排除按钮全部工作正常。
