# 店铺埋点与用户行为分析开发需求文档（方案 B · v4 定稿）

> 版本：v4（已吸收两轮自审及 §8 外部评审的全部 P0 与关键 P1/P2 修正，恪守 KISS 原则，可直接进入开发）
> 状态：可执行定稿
> 涉及范围：`modules/analytics`（新建）、`modules/cart`、`modules/core`、`modules/privacy`、`modules/storefront`、`modules/api`、`packages/storefront-sdk`、`templates/storefront`、`apps/admin-ui`、`packages/admin-i18n`
> 定位：第一方自建轻量埋点 + 商家后台用户行为分析看板 + 第三方广告/统计像素（GA4 / Meta / TikTok）统一转发。

---

## 一、背景、现状与目标

### 1.1 代码现状与页面分工
- **现有能力**：
  - 商家后台首页（`apps/admin-ui/src/screens/home/home-dashboard.tsx` + `modules/orders/src/analytics.ts`）已提供 7 / 30 / 90 天订单维度的销售额、订单数、AOV、复购率与热销商品榜；
  - 前台已具备 Cookie 同意运行时（`templates/storefront/src/runtime/consent.ts`）；
  - 订单模块已提供事务内 `orderEvent` 钩子总线（`modules/orders/src/orders.hooks.ts`），客户数据擦除位于 `modules/privacy/src/privacy.ts`。
- **现状缺口**：缺少前台访客行为采集与分析能力，无法评估流量规模、漏斗转化、商品浏览转化率、流量渠道与站内搜索需求。
- **页面分工**：
  - **首页（`/admin`）**：继续聚焦「待办提醒 + 交易结果摘要」，并增加访客/转化率快捷跳转入口；
  - **数据分析（`/admin/analytics`）**：聚焦「流量趋势 + 5 步转化漏斗 + 商品转化诊断 + 渠道/设备分析 + 搜索热词洞察」。

### 1.2 核心设计目标
1. **零主题侵入**：基于 `/shopnex/tracker.js` 与 `@shopnex/storefront-sdk/cart` 单点接入，自动覆盖全部 5 套官方主题及未来自定义主题；
2. **全链路不丢单、不断流、零反向耦合**：通过 `carts.analytics_context` 解决跨 Origin 会话断裂；通过 `checkoutCompleted` + `orderEvent('order.paid')` 双钩子精准解耦下单与付清，彻底避免 `carts.order_id` 写入时序漏单与未支付弃单误报；
3. **合规与安全闭环**：拆分 `analytics` / `marketing` 授权状态，撤回授权同步清理服务端购物车上下文，结账路径脱敏，联动 GDPR 客户擦除；第三方 Pixel ID 严格正则白名单校验（杜绝 XSS）；
4. **完全通过全仓门禁**：通过 `pnpm modules:check`、`pnpm bundle:check`、`modules/api/tests/{modules,hooks}.test.ts`、`modules/db/tests/move-data.test.ts` 与全量 `typecheck`。

---

## 二、核心事件规范（9 类标准事件）

> **公开上报白名单**：客户端公开接口 `POST /api/v1/storefront/analytics/events` **仅允许接收前 6 类前端事件**；后 3 类结账/成交事件**仅由服务端业务流程写入**，客户端传参一律拒绝。

| # | 事件名 (`event_type`) | 来源 | 触发时机 | 关键业务字段 | 口径与去重说明 |
|---|---|---|---|---|---|
| 1 | `page_view` | 客户端（白名单） | 前台任意页面加载 | `path`, `page_type`, `referrer_host`, `utm_*`, `device_type` | 会话首条事件决定渠道归因（First-touch in Session） |
| 2 | `view_item` | 客户端（白名单） | 商品详情页加载 | `product_id`, `product_handle`, `value_cents`, `currency`, `path` | 读取服务端注入的 `#shopnex-page-context` JSON |
| 3 | `view_collection` | 客户端（白名单） | 商品分类/列表页加载（**不含 `/search`**） | `path`, `page_type='collection'` | `/search` 虽复用 `collection` 模板但不触发本事件 |
| 4 | `search` | 客户端（白名单） | `/search` 且 `?q=` 非空且**无翻页 `after` 参数** | `search_query`, `search_results`, `path` | 翻页不重复计新搜索；`search_results=0` 精准标识零结果 |
| 5 | `add_to_cart` | 客户端（白名单） | `storefront-sdk/cart` 加购/增数量成功 | `product_id`, `variant_id`, `quantity`, `value_cents`, `currency` | 监听 `shopnex:cart-change`，库存不足失败不误报 |
| 6 | `remove_from_cart` | 客户端（白名单） | `storefront-sdk/cart` 减数量/移除成功 | `product_id`, `variant_id`, `quantity` | 监听 `shopnex:cart-change` |
| 7 | `begin_checkout` | **仅服务端** | 首次打开活动托管结账页（`getCheckout`） | `cart_id`, `value_cents`, `currency`, `quantity`, `path='/checkout'` | 按 `(shop_id, cart_id, session_id)` 部分唯一索引幂等去重；路径脱敏不含 token |
| 8 | `order_placed` | **仅服务端** | 结账完成（`checkoutCompleted` 钩子） | `order_id`, `cart_id`, `value_cents`, `currency`, `quantity` | 覆盖所有成功提交的订单（含货到付款/银行转账/在线支付）；按 `(shop_id, order_id)` 去重 |
| 9 | `purchase` | **仅服务端** + 确认页 Pixel 补发 | 订单**实际付清**（`order.financialStatus === 'paid'`） | `order_id`, `cart_id`, `value_cents`, `currency`, `quantity` | 订单/会话级事件（`product_id=null`），按 `(shop_id, order_id)` 部分唯一索引幂等去重 |

### 通用匿名上下文属性
- `visitor_id`：前端生成的随机匿名访客标识（无任何 PII，存于 `localStorage`）
- `session_id`：30 分钟无操作自动滚动的会话标识
- `device_type`：`desktop` | `tablet` | `mobile`
- `referrer_host`：外部引荐域名（站内同域跳转自动忽略）
- `utm_source` / `utm_medium` / `utm_campaign`：着陆页推广参数（截断且清洗常见敏感字符，会话内保持）
- `occurred_at`：客户端事件发生时间（服务端校验在 ±5 分钟内采纳，超界则回退服务端时间，保证同批上报事件顺序准确）

---

## 三、数据模型设计（与现有 Schema 严格对齐）

数据库迁移：按当前最新迁移号顺延（基线为 `0068`，预计 `modules/db/migrations/0069_storefront_analytics.sql`，生成前确认空闲编号）。所有外键单向指向 `shops(id)`，无环、无自引用，兼容 `move-data.test.ts`。

### 3.1 扩展现有 `carts` 表（`modules/cart/src/cart.schema.ts`）
新增 1 个可空列 `analytics_context jsonb`（默认 `null`），用于在 Storefront 与托管结账页跨 Origin 或外部支付回调时缝合会话并传递有效授权状态：
```ts
export interface CartAnalyticsContext {
  visitorId: string
  sessionId: string
  referrerHost?: string | null
  utmSource?: string | null
  utmMedium?: string | null
  utmCampaign?: string | null
  deviceType: 'desktop' | 'tablet' | 'mobile'
  /** 分别记录统计与营销授权位，供结账与确认页校验 */
  consent: { analytics: boolean; marketing: boolean }
  /** 上下文最近同步时间（毫秒时间戳），用于旧购物车跨天刷新判定 */
  updatedAt: number
}
```
- 访客拒绝全部非必要 Cookie、或处于预览/自访排除模式时，前端不传上下文（撤回授权时显式发清理标记将其置 `null`）。
- 联动 GDPR 擦除：`modules/privacy/src/privacy.ts` 擦除客户购物车时同步执行 `analyticsContext: null`。

### 3.2 新建 `storefront_events` 表（`modules/analytics/src/analytics.schema.ts`）
> 与现有 Schema 严格一致：`shops.id` 为 `text`；`products.id`、`product_variants.id`、`carts.id`、`orders.id` 均为 **`uuid`**。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `uuid` PK | 事件主键 |
| `shop_id` | `text` FK → `shops.id` (CASCADE) | 所属店铺 |
| `event_type` | `text` NOT NULL | 9 类标准事件（加 CHECK 约束） |
| `visitor_id` | `text` NOT NULL | 匿名访客 ID |
| `session_id` | `text` NOT NULL | 会话 ID |
| `path` | `text` NOT NULL | 脱敏路径模板（如 `/checkout`，严禁存 `/checkout/{token}`） |
| `page_type` | `text` | 页面类型（`index`/`product`/`collection`/`search`/`page`/`checkout`） |
| `product_id` | `uuid` | 关联商品 UUID（不设级联删以保留历史统计；`order_placed`/`purchase` 置 `null`） |
| `product_handle` | `text` | 商品 handle 快照（商品删除后仍可展示标识） |
| `variant_id` | `uuid` | 关联规格 UUID |
| `cart_id` | `uuid` | 内部购物车 UUID（`carts.id`，绝不存 bearer `token`） |
| `order_id` | `uuid` | 订单 UUID（`order_placed` / `purchase`） |
| `search_query` | `text` | 搜索词（trim + 小写归一化，截断 120 字，过滤邮箱/手机号特征） |
| `search_results` | `integer` | 首屏命中条数（`0` 代表零结果搜索） |
| `value_cents` | `integer` | 金额（最小货币单位） |
| `currency` | `text` | ISO 4217 币种快照（如 `USD`、`JPY`，配合 SDK `moneyAmount` 换算） |
| `quantity` | `integer` | 件数 |
| `referrer_host` | `text` | 外部来源域名 |
| `utm_source` | `text` | 推广来源（截断 100 字） |
| `utm_medium` | `text` | 推广媒介（截断 100 字） |
| `utm_campaign` | `text` | 推广活动（截断 120 字） |
| `device_type` | `text` NOT NULL | `desktop` / `tablet` / `mobile` |
| `occurred_at` | `timestamp` NOT NULL | 事件发生时间（校验偏移后写入，用于精准排序） |
| `created_at` | `timestamp` NOT NULL | 服务端入库时间 |

**索引设计**：
- `storefront_events_shop_occurred_type_idx (shop_id, occurred_at, event_type)`
- `storefront_events_shop_type_occurred_idx (shop_id, event_type, occurred_at)`
- `storefront_events_shop_product_occurred_idx (shop_id, product_id, occurred_at)`
- `storefront_events_shop_session_idx (shop_id, session_id, occurred_at)`
- 部分唯一索引 1：`storefront_events_purchase_order_uniq (shop_id, order_id) WHERE event_type = 'purchase' AND order_id IS NOT NULL`
- 部分唯一索引 2：`storefront_events_placed_order_uniq (shop_id, order_id) WHERE event_type = 'order_placed' AND order_id IS NOT NULL`
- 部分唯一索引 3：`storefront_events_checkout_cart_uniq (shop_id, cart_id, session_id) WHERE event_type = 'begin_checkout' AND cart_id IS NOT NULL`

### 3.3 新建 `shop_tracking_settings` 表（`modules/analytics/src/analytics.schema.ts`）
| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `shop_id` | `text` PK, FK → `shops.id` (CASCADE) | - | 店铺主键 |
| `first_party_enabled` | `boolean` NOT NULL | `true` | 是否开启第一方埋点 |
| `ga4_measurement_id` | `text` | `null` | 严格正则校验 `^G-[A-Z0-9]{6,15}$` |
| `meta_pixel_id` | `text` | `null` | 严格正则校验 `^\d{10,20}$` |
| `tiktok_pixel_id` | `text` | `null` | 严格正则校验 `^[A-Z0-9]{10,25}$` |
| `retention_days` | `integer` NOT NULL | `180` | 保留周期（`90 / 180 / 365`，默认 180 天完整覆盖 90 天环比） |
| `updated_at` | `timestamp` NOT NULL | `now()` | 更新时间 |

---

## 四、全链路采集架构、统计口径与接入边界

### 4.1 服务端页面上下文注入（零 DOM 爬虫）
在 `templates/storefront/src/core/theme.ts` 的 `contentForHeader` 中（非预览态）注入轻量 `<script type="application/json" id="shopnex-page-context">`：
- **商品页**：`{ pageType: 'product', productId, productHandle, priceCents, currency }`
- **分类页（非搜索）**：`{ pageType: 'collection', collectionHandle }`
- **搜索页（`/search`）**：`{ pageType: 'search', searchQuery, resultCount: page.products.length, isPaginated: Boolean(url.searchParams.get('after')) }`（复用游标分页首屏长度，不加 `COUNT(*)`；翻页时不重复触发 `search`）
- **其他页**：`{ pageType }`

### 4.2 零主题侵入的购物车钩子与旧购物车会话刷新
- 不修改 5 套主题业务源码，仅升级 `packages/storefront-sdk/src/cart.ts`：
  1. `addToCart()` 和 `setLineQuantity()` 成功后，对比前后 `$cart` 行变化，派发 `window.dispatchEvent(new CustomEvent('shopnex:cart-change', { detail }))`；
  2. 发起 `POST /storefront/carts`、`POST /storefront/carts/:id/lines` 和 **`PATCH /storefront/carts/:id/lines`** 时，若存在有效授权上下文则附带请求头 `x-shopnex-analytics`（base64url JSON），自动写入/刷新 `carts.analytics_context`（解决旧购物车跨天重新加减商品时沿用过期会话的问题）；
  3. 买家点击结账链接前或撤回 Cookie 授权时，若本地有 `cart.id`（即 `token`），`tracker.js` 主动调用轻量同步（撤回时发送 `x-shopnex-analytics: revoke` 清除 `carts.analytics_context`），确保撤回授权后服务端立即停止追踪。

### 4.3 前台运行时 `/shopnex/tracker.js`
- 源码位于 `templates/storefront/src/runtime/tracker.ts`，接入 `templates/storefront/scripts/themes.mjs` 构建链路，由 `src/pages/shopnex/tracker.js.ts` 提供服务。
- **入口优先级（首屏前执行）**：
  1. **预览模式静默**：检测到 `?shopnex_preview=` 直接退出；
  2. **跨域自访排除参数处理**：检测到 URL 含 `?_sn_optout=1` 或 `?_sn_optout=0`，第一时间在**当前店铺 Origin** 写入或删除 `localStorage.shopnex_analytics_optout`，并调用 `history.replaceState` 剥离该参数；若当前已排除则直接退出（不采首屏）；
  3. **Cookie 同意联动**：读取并监听 `window.shopnexConsent`：
     - 店铺开启 Cookie Banner 时：第一方采集与 GA4 严格校验 `consent.analytics === true`；Meta / TikTok 严格校验 `consent.marketing === true`；撤回授权时立即清空待发队列并清理服务端 `carts.analytics_context`；
     - 未开启 Banner 时：按店铺 `tracking` 配置直接生效。
- **上报协议（统一 `fetch keepalive`）**：
  - 前端队列缓冲（最多 10 条或 1.5s 刷出，并在 `visibilitychange` / `pagehide` 刷出），统一调用：
    `fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(publishableKey && { 'x-shopnex-key': publishableKey }) }, body, keepalive: true })`
  - 严格对齐 `packages/storefront-sdk/src/constants.ts` 的 `PUBLISHABLE_KEY_HEADER = 'x-shopnex-key'`，完全兼容多租户同源代理与单店/无头跨域部署。

### 4.4 结账与服务端成交双钩子（彻底解决时序漏单与未付误报）
1. **发起结账（`begin_checkout`）**：
   - 在 `apps/admin-ui/src/screens/checkout/functions.ts` 的 `getCheckout` 加载活动结账页（`kind === 'checkout'`）时，若店铺开启第一方埋点且 `cart.analyticsContext?.consent.analytics` 为真，使用内部 UUID `cart.id` 与脱敏路径 `'/checkout'` 执行 `INSERT ... ON CONFLICT DO NOTHING`（依靠 `storefront_events_checkout_cart_uniq` 幂等去重）。
2. **下单与付清（`order_placed` + `purchase`）**：
   - 在 `modules/cart/src/cart.hooks.ts` 新增通用钩子 `checkoutCompleted`（在 `modules/cart/src/checkout.ts` 第 525 行 `cartService.markCompleted(tx, cart.id, order)` **之后**触发，携带 `{ shopId, cartId, orderId }`）；
   - `modules/analytics` 通过 `analytics.hooks.ts` 同时监听两个钩子（均包裹在 savepoint + `try/catch` 中，记录日志绝不阻断主交易事务）：
     - **`checkoutCompleted`**：此时 `carts.order_id` 已可靠落库。读取购物车 `analytics_context`（校验 `consent.analytics` 与店铺开关）及最终 `order` 状态：写入 `order_placed`；若订单此刻已付清（`order.financialStatus === 'paid'`，例如礼品卡全额支付或 0 元单），**同步写入 `purchase`**；
     - **`orderEvent` (`event === 'order.paid'`)**：处理异步支付应用（Stripe / PayPal 回调）以及货到付款/银行转账的后台手动确认收款。通过 `carts.order_id = order.id` 查出关联购物车（此时必已存在）与 `analytics_context`，若授权有效则幂等写入 `purchase`。
3. **第三方客户端 Pixel 映射与确认页补发**：
   - 确认页（`kind === 'confirmation'`）仅在 **`order.financialStatus === 'paid'`** 且 `cart.analyticsContext?.consent.marketing`（Meta/TikTok）或 `consent.analytics`（GA4）有效时，复用现有轮询机制（`offsite-payment.tsx`）等订单付清后触发第三方 `purchase`；并用 `localStorage`（带 24h TTL，解决多标签页与刷新去重）按 `order.id` 防重。
   - **三平台标准事件映射契约**（金额统一使用 `packages/storefront-sdk/src/money.ts:moneyAmount` 按 `currency` 换算为标准十进制，绝不发送 `/checkout/{token}` 原路径）：

   | 内部事件 | GA4 (`gtag`) | Meta Pixel (`fbq`) | TikTok Pixel (`ttq`) | 携带核心字段 |
   |---|---|---|---|---|
   | `page_view` | `page_view`（关闭自动重报） | `PageView` | `ttq.page()` | `page_location`(脱敏), `page_title` |
   | `view_item` | `view_item` | `ViewContent` | `ViewContent` | `currency`, `value`, `items: [{ item_id, item_name }]` |
   | `search` | `search` | `Search` | `Search` | `search_term` |
   | `add_to_cart` | `add_to_cart` | `AddToCart` | `AddToCart` | `currency`, `value`, `items` |
   | `begin_checkout` | `begin_checkout` | `InitiateCheckout` | `InitiateCheckout` | `currency`, `value`, `num_items` |
   | `purchase`（仅付清） | `purchase` | `Purchase` | `CompletePayment` | `transaction_id`/`event_id`=`order.id`, `currency`, `value`, `items` |

   - **明确交付边界**：买家在外部支付页付款后直接关闭浏览器未回跳确认页时，**第一方服务端 100% 准确入库**，第三方客户端 Pixel 可能漏报（服务端 Conversions API / Measurement Protocol 补发归入二期）。

### 4.5 接入场景边界说明
- **5 套官方主题**：全自动生效，无需商家修改任何主题代码。
- **商家自定义 Liquid 主题**：只要包含标准 `{{ content_for_header }}` 并使用 `@shopnex/storefront-sdk/cart`，即可全量生效。
- **外部无头店铺（Headless）**：通过 `x-shopnex-key` 可调用公开上报接口上报 6 类浏览/加购事件；若直接调用 `POST /storefront/checkout/complete` 绕过托管结账页，服务端仅记录可观察到的 `order_placed` / `purchase`（不虚增 `begin_checkout`）。

### 4.6 严谨统计口径
1. **跳出率公式**：
   - `跳出率 = 仅含 1 次 page_view 且无任何 view_item 以外互动（无 search / add_to_cart / begin_checkout / order_placed / purchase）的会话数 ÷ 总会话数`（总会话数为 0 时显示 `—`）。
2. **环比数据完整性保护**：
   - 7 / 30 / 90 天环比分别需要连续 14 / 60 / 180 天数据；默认保留期设为 180 天；
   - 若店铺最早事件时间晚于上期起点，**不展示误导性涨跌幅（显示 `—` 并附带「历史数据积累中」提示）**。
3. **5 步漏斗口径**：
   - 递进漏斗（`访问店铺 → 浏览商品 → 加入购物车 → 发起结账 → 支付成功`）采用递进达成会话集合（保证单调递减、转化率 ∈ `[0%, 100%]`），UI 明确标注 **「到达该步或后续步骤」**，并在「浏览商品」旁附注真实 `view_item` 会话数（透明区分列表快捷加购）。
4. **商品行为表现榜（同源同口径）**：
   - **订单系统指标（独立列）**：`实际成交单数`、`售出件数`（取自 `order_items JOIN orders`，有效付清/未取消订单，同单多规格只计 1 单、件数求和；若商品已删用快照标题/handle 兜底）；
   - **同源行为转化指标（绝不跨人群相除）**：
     - `浏览会话数`：有 `view_item` 该商品的去重 `session_id`；
     - `浏览后加购率`：同一会话内浏览并加购该商品的会话数 ÷ `浏览会话数`；
     - `浏览转化率`：同一会话内浏览该商品且对应订单包含该商品并付清的会话数 ÷ `浏览会话数`（分母为 0 显示 `—`）。
5. **渠道归因**：一期采用简洁的 **「会话首触归因（First-touch in Session）」**，按每个 `session_id` 的 `occurred_at ASC` 首条事件确定渠道。

### 4.7 全仓工程门禁清单（硬性要求）
1. **`pnpm modules:check`**：`modules/analytics/src/analytics.module.ts` 的 `dependsOn` 与 `package.json` 严格一致；补齐 `modules/analytics/tests/module.test.ts`；执行 `node scripts/modules-check.mjs --write` 更新 `docs/architecture.md`。
2. **`pnpm bundle:check`**：`analytics.schema.ts` 与 `analytics.contract.ts` 保持 100% 浏览器安全（严禁导入 `@shopnex/db` 或 `node:*`）。
3. **`modules/api/tests/modules.test.ts`**：`modules/analytics/package.json` 必须含非空 `"description"`。
4. **`modules/api/tests/hooks.test.ts`**：同步更新 `orderEvent.listeners`（加入 `'analytics.purchase'`）与新增 `checkoutCompleted.listeners` 断言。
5. **`modules/api/src/router.ts` & `openapi-locales.ts`**：`admin.analytics` 与 `ordersModule.router.analytics` 合并挂载；为新增 `'Admin · Tracking'` Tag 补齐 `zh-CN` 翻译。
6. **`modules/db/tests/move-data.test.ts`**：验证新表外键无环且通过跨库搬迁测试。
7. **防刷与防爬虫**：公开上报接口过滤爬虫 UA、仅放行 6 类白名单事件、单批上限 20 条、字段截断清洗并接入 IP + 店铺速率限制。

---

## 五、API 契约与权限设计

### 5.1 权限模型（沿用仓库现有 `orpc.ts` 体系）
- 在 `modules/core/src/core.schema.ts` 新增 `read_analytics` Scope（同步更新 `apps/admin-ui/src/lib/scopes.ts`）；
- **报表只读接口**：使用 `scoped('read_analytics')`；
- **追踪与 Pixel 配置修改 / 数据清理**：沿用现有 `shopManager`（允许店铺 `owner` / `admin` 与 `superadmin`，与后台其他设置页保持一致）。

### 5.2 Storefront 公开接口（`modules/storefront` + `packages/storefront-sdk`）
- `POST /api/v1/storefront/analytics/events`：仅接受 6 类白名单前端事件，校验字段/商品归属，返回 `{ accepted, rejected }`
- `GET /api/v1/storefront/shop`：扩展 `tracking` 字段（`{ firstPartyEnabled, ga4MeasurementId, metaPixelId, tiktokPixelId }`）

### 5.3 Admin 后台接口（合并挂载至 `admin.analytics` 与新增 `admin.tracking`）
- `GET /api/v1/admin/analytics/behavior`（`scoped('read_analytics')`）：`days` (7/30/90) + `timezone`，返回 PV、UV、会话数、跳出率、整站下单/付清转化率、环比数据（带 `hasCompletePreviousPeriod` 标记）及按日趋势序列
- `GET /api/v1/admin/analytics/funnel`（`scoped('read_analytics')`）：5 步递进漏斗 + 各步实际独立行为会话数参考
- `GET /api/v1/admin/analytics/products`（`scoped('read_analytics')`）：商品表现榜（浏览会话、浏览后加购率、同源浏览转化率、实际成交单数与售出件数）
- `GET /api/v1/admin/analytics/sources`（`scoped('read_analytics')`）：首触渠道来源 Top 榜与设备分布
- `GET /api/v1/admin/analytics/searches`（`scoped('read_analytics')`）：搜索热词榜（搜索次数、零结果次数、零结果率）
- `GET /api/v1/admin/tracking/settings`（`scoped('read_analytics')`）与 `PUT /api/v1/admin/tracking/settings`（`shopManager`）
- `POST /api/v1/admin/analytics/purge`（`shopManager`）：按保留天数立即清理过期明细事件

---

## 六、商家后台页面设计

### 6.1 「数据分析」（`/admin/analytics`）
- 左侧一级导航新增 **「数据分析」**（位于「首页」下方），顶部支持 `7 天 / 30 天 / 90 天` 切换及快捷跳转「追踪与像素设置」。
- **无数据引导**：当期无事件时展示友好引导卡（提示预览与自访排除模式不统计，提供「访问店铺」快捷链接）。
- **5 大核心区块**：
  1. **流量与转化概览（5 张 KPI 卡片 + 趋势折线图）**：浏览量（PV）、独立访客（UV）、会话数、跳出率、整站支付转化率（上期数据不足时不显示误导涨跌幅）；
  2. **5 步核心电商转化漏斗**：`访问店铺 → 浏览商品 → 加入购物车 → 发起结账 → 支付成功`（明确标注「到达该步或后续步骤」，并附注真实 `view_item` 会话数）；
  3. **商品行为表现榜**：商品名称、浏览会话、浏览后加购率、浏览转化率（同源口径）、实际成交单数与件数，支持按「高浏览低转化」排序；
  4. **流量来源与设备分布（双栏）**：来源渠道占比条（Direct / 外部引荐 / UTM 活动）+ 桌面/移动/平板占比；
  5. **站内搜索热词**：热门关键词、搜索次数、零结果次数、零结果率（高亮零结果热词辅助选品）。

### 6.2 「设置 → 追踪与像素」（`/admin/settings/tracking`）
- **第一方行为分析卡片**：启用开关、保留周期（90 / 180 / 365 天，默认 180 天）、手动清理过期数据按钮；
- **跨域名自访排除卡片**：提供「前往店铺并排除本设备」与「恢复本设备统计」快捷跳转按钮（携带 `?_sn_optout=1/0` 在目标店铺自身 Origin 下生效，按店铺独立生效）；
- **第三方像素卡片**：GA4 Measurement ID、Meta Pixel ID、TikTok Pixel ID 输入框（带实时正则格式校验），并提示其自动遵循「设置 → 常规 → Cookie 横幅」的访客授权。

---

## 七、分期任务清单与验收标准

### 阶段 1：后端模块、Schema 迁移与全仓门禁对齐
- [ ] **A-01 模块初始化与迁移**：新建 `modules/analytics`（含非空 `description` 的 `package.json`、`analytics.schema.ts`、`analytics.module.ts`），在 `modules/cart/src/cart.schema.ts` 新增 `analytics_context jsonb`，在 `modules/cart/src/cart.hooks.ts` 新增 `checkoutCompleted` 钩子并在 `checkout.ts:markCompleted` 后触发；在 `modules/privacy/src/privacy.ts` 擦除购物车时同步清空 `analyticsContext`；在 `modules/core/src/core.schema.ts` 注册 `read_analytics` Scope；生成并应用数据库迁移。
- [ ] **A-02 采集服务、钩子与聚合查询**：实现 6 类白名单事件校验、Bot 过滤、限流、路径与搜索词脱敏、`occurredAt` 时序校正、幂等去重入库（`begin_checkout` / `order_placed` / `purchase`）、`analytics.hooks.ts` 订阅 `checkoutCompleted` 与 `orderEvent('order.paid')`（savepoint 容错）、5 大分析聚合查询（含环比数据完整度检测、严格同源商品转化率、首触渠道）、追踪配置 CRUD 与过期清理。
- [ ] **A-03 路由挂载、SDK 契约与全仓单测**：合并挂载 `admin.analytics` 与新增 `admin.tracking`，补齐 `openapi-locales.ts` 中文 Tag，挂载 `storefront.analytics.events` 与 `shop.tracking`，更新 `packages/storefront-sdk` 契约、更新 `docs/architecture.md` 与 `modules/api/tests/hooks.test.ts`，编写 `modules/analytics/tests/*.test.ts`，通过 `pnpm modules:check`、`pnpm bundle:check`、`move-data.test.ts` 与全仓相关单测。

### 阶段 2：前台埋点运行时与跨 Origin 会话缝合
- [ ] **A-04 SDK 购物车钩子与页面上下文**：升级 `packages/storefront-sdk/src/cart.ts`（派发 `shopnex:cart-change`、在 `POST`/`PATCH` 透传 `x-shopnex-analytics` 请求头至 `carts.analytics_context` 并支持 `revoke` 清理），在 `templates/storefront/src/core/theme.ts` 注入 `#shopnex-page-context` JSON（含 `isPaginated`）。
- [ ] **A-05 Storefront 运行时 `/shopnex/tracker.js`**：实现 `templates/storefront/src/runtime/tracker.ts`（`?_sn_optout=1/0` 优先处理、匿名访客/30min 会话、UTM/Referrer、批量 `fetch keepalive` + `x-shopnex-key`、预览静默、`analytics`/`marketing` 授权分离与撤回清理、GA4/Meta/TikTok 转发与 `moneyAmount` 换算），接入 `scripts/themes.mjs` 自动注入全部 5 套主题。
- [ ] **A-06 托管结账打点与确认页 Pixel**：在 `apps/admin-ui/src/screens/checkout/functions.ts` 的 `getCheckout` 幂等写入 `begin_checkout`（路径固定 `/checkout`）；确认页复用轮询等 `order.financialStatus === 'paid'` 且有授权时触发第三方 Pixel（`localStorage` 24h TTL 按 `order.id` 防跨标签页重报）。

### 阶段 3：商家后台看板、追踪设置与中文化
- [ ] **A-07 后台「数据分析」看板（`/admin/analytics`）**：实现 5 大看板区块、无数据引导、左侧导航接入及首页联动入口。
- [ ] **A-08 「设置 → 追踪与像素」（`/admin/settings/tracking`）与中文化**：实现配置表单、跨域名自访排除快捷跳转与过期清理，补全 `packages/admin-i18n/src/messages.ts` 全部中文文案。

### 阶段 4：全链路端到端验收
- [ ] **A-09 工程门禁与核心验收用例**：
  - 工程门禁：`typecheck`、`pnpm modules:check`、`pnpm bundle:check`、`modules/api/tests/{modules,hooks}.test.ts`、`modules/db/tests/move-data.test.ts` 及 `modules/analytics` 单元测试全绿。
  - 核心业务验收场景（自动化测试 + 本地浏览器实测）：
    1. **支付方式矩阵**：货到付款下单（`order_placed=1, purchase=0`）→ 后台确认收款（`purchase=1`，重复点击不增）；礼品卡全额支付（`order_placed=1, purchase=1`）；在线支付应用待支付/被拒/过期（`purchase=0`，第三方不报）→ 支付成功回调（`purchase=1`）；
    2. **幂等与防刷**：公开接口提交 `purchase`/`begin_checkout` 被拒绝；刷新/重算结账页多次 `begin_checkout` 仅 1 次；确认页多标签页/刷新第三方 `purchase` 仅发 1 次；
    3. **会话与隐私闭环**：加购后撤回 Cookie 授权立即清空 `carts.analytics_context`；只同意 `analytics` 拒绝 `marketing` 时不加载 Meta/TikTok；`/checkout/{token}` 入库脱敏为 `/checkout`；客户 GDPR 擦除后清空购物车 `analyticsContext`；
    4. **跨域自访排除**：后台点击「访问店铺并排除本设备」跳转前台生效、不记首屏，点击恢复后重新采集；
    5. **统计口径核对**：首页快捷加购并成交不虚增 `view_item`；一单多品准确计入各商品成交单数与件数；未授权访客下单不把商品浏览转化率拉超 100%；历史数据不足上期周期时环比显示 `—`；搜索翻页不重复计 `search`；跨店铺数据严格隔离；
    6. **后台 UI 验收**：浏览器实测 `/admin/analytics` 与 `/admin/settings/tracking` 全部图表、交互与中文展示，0 控制台报错与 5xx 请求。

---

## 八、v3 评审记录与 v4 闭环处置

以下记录 2026-12-15 针对 v3 文档（源码基线 `ac421937a8a855f3b06dc26cc0f6e82995953bde`）的评审结论及 v4 最终采纳处置：

| 编号 | 原评审发现 | v4 处置状态 | 对应章节 / 备注 |
|---|---|---|---|
| **P0-01** | `carts.order_id` 在 `order.created`/`order.paid` 之后写入，导致手动支付与礼品卡全额支付漏记成交 | ✅ **已采纳**（核心方案） | §4.4 / A-01：新增 `checkoutCompleted` 钩子在 `markCompleted` 后触发；异步对账补录队列留作二期（KISS） |
| **P0-02** | `payment.status` 无 `failed` 枚举，确认页误报未付款订单 | ✅ **已采纳** | §2 / §4.4：拆出 `order_placed` + `purchase` 专指 `financialStatus === 'paid'`，复用确认页轮询 |
| **P0-03** | 撤回 Cookie 授权未清除服务端 `carts.analytics_context` 且未拆 `analytics`/`marketing` 授权位 | ✅ **已采纳** | §3.1 / §4.2 / §4.3：拆分授权位，撤回时显式清理服务端上下文 |
| **P0-04** | 后台写入 `localStorage` 自访排除标记无法在店铺前台域名读取 | ✅ **已采纳** | §4.3 / §6.2：后台提供 `?_sn_optout=1/0` 跳转入口在目标店铺 Origin 读写 |
| **P1-01** | 旧购物车可能沿用过期会话 | ✅ **轻量折中采纳** | §3.1 / §4.2：`PATCH` 与结账前刷新有效会话；一期保持简洁「会话首触归因」，不做三套多触点归因 |
| **P1-02** | 递进漏斗可能让商家把快捷加购误认为真实商品详情浏览 | ✅ **轻量折中采纳** | §4.6 / §6.1：明确标为「到达该步或后续步骤」并附注真实 `view_item` 会话数；一期不拆多分支路径图 |
| **P1-03** | 商品转化率分子分母覆盖不同人群（未授权订单导致 >100%） | ✅ **已采纳** | §4.6：订单系统成交单数独立展示，转化率严格同源计算，分母 0 显示 `—` |
| **P1-04** | 90 天默认保留期不足以支撑 90 天完整环比 | ✅ **轻量折中采纳** | §3.3 / §4.6：默认保留期升至 180 天，上期数据不足时不展示涨跌幅；一期不建独立日聚合表与 Cron |
| **P1-05** | `/checkout/{token}` 含 bearer 凭据且 GDPR 擦除需联动购物车新增字段 | ✅ **已采纳** | §3.1 / §3.2 / A-01：路径脱敏为 `/checkout`、使用内部 `carts.id`、`privacy.ts` 同步清空 `analyticsContext` |
| **P1-06** | 公开上报接口缺少事件白名单 | ✅ **已采纳** | §2 / §5.2：公开接口仅放行 6 类前端事件，结账/成交类严格仅服务端产生 |
| **P1-07** | 请求头实际为 `x-shopnex-key`，且需明确无头店铺结账边界 | ✅ **已采纳** | §4.3 / §4.5：修正常量名并补齐官方主题 / 自定义主题 / 无头店铺边界说明 |
| **P1-08** | 第三方像素缺少逐平台事件映射与货币最小单位换算 | ✅ **轻量折中采纳** | §3.2 / §4.4：事件表加 `currency`、复用 `moneyAmount`、补齐三平台映射表；服务端 CAPI 补发归二期 |
| **P2-01** | 缺少跳出率公式 | ✅ **已采纳** | §4.6：明确单 `page_view` 且无互动会话 ÷ 总会话 |
| **P2-02** | 搜索复用 `collection` 模板，翻页会重复计搜索 | ✅ **已采纳** | §2 / §4.1：`/search` 仅在无 `after` 翻页参数时计 1 次 `search`，不触发 `view_collection` |
| **P2-03** | 批量上报同秒入库无法稳定还原事件顺序 | ✅ **已采纳** | §2 / §3.2：新增 `occurred_at`（校验 ±5 分钟偏移） |
| **P2-04** | 明确 `shopManager` 允许超管/Owner/Admin | ✅ **已采纳** | §5.1：沿用现有 `shopManager` 并补单测 |
| **P2-05** | 压测 SLA 指标与重试体系 | ⏸️ **二期保留（KISS）** | 一期遵循非阻塞上报与异常静默降级，暂不单独引入压测与重试框架 |
