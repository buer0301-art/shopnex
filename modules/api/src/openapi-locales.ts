export type ApiLocale = 'en' | 'zh-CN'

const descriptions = {
  en: [
    '**Storefront** endpoints are public. Send your publishable key (`pk_…`, created in the admin) in the',
    '`x-shopnex-key` header; it is optional in single-tenant mode or on the shop\'s own domain.',
    '',
    '**Admin** endpoints use the admin session cookie: sign in to the admin in this browser to try them here.',
    'Apps and integrations send an API token instead (`Authorization: Bearer sk_…`, Settings → API tokens).',
    'A token only reaches products, collections, orders, customers, the shop and its own webhooks, as its scopes',
    'allow (`read_*` / `write_*`; write includes read). Settings, staff, keys and tokens stay staff-only.',
  ].join('\n'),
  'zh-CN': [
    '**店铺前台** 接口公开可用。请在 `x-shopnex-key` 请求头中发送发布密钥（`pk_…`，可在店铺后台创建）。',
    '单租户模式或通过店铺自己的域名访问时，可以省略该密钥。',
    '',
    '**店铺后台** 接口使用后台会话 Cookie。请先在当前浏览器登录后台，然后即可在此试用接口。',
    '应用和集成请改用 API 令牌（`Authorization: Bearer sk_…`，在“设置 → API 令牌”中创建）。',
    '令牌只能按其权限范围访问商品、商品系列、订单、客户、店铺及店铺自己的 Webhook。',
    '权限范围为 `read_*` 或 `write_*`，其中写权限包含读取权限。设置、员工、密钥和令牌管理仅限员工使用。',
  ].join('\n'),
} satisfies Record<ApiLocale, string>

const tagNames: Record<string, string> = {
  System: '系统',
  OAuth: 'OAuth 授权',
  Marketplace: '应用市场',
  Platform: '平台',
  'Storefront · Analytics': '前台 · 数据分析',
  'Storefront · Shop': '前台 · 店铺',
  'Storefront · Products': '前台 · 商品',
  'Storefront · Collections': '前台 · 商品系列',
  'Storefront · Pages': '前台 · 页面',
  'Storefront · Navigation': '前台 · 导航',
  'Storefront · Cart': '前台 · 购物车',
  'Storefront · Theme': '前台 · 主题',
  'Storefront · Customer': '前台 · 客户',
  'Storefront · Checkout': '前台 · 结账',
  'Admin · Account': '后台 · 账号',
  'Admin · Extension': '后台 · 浏览器插件',
  'Admin · Tenants': '后台 · 租户',
  'Admin · Shop': '后台 · 店铺',
  'Admin · Products': '后台 · 商品',
  'Admin · Collections': '后台 · 商品系列',
  'Admin · Custom fields': '后台 · 自定义字段',
  'Admin · Languages': '后台 · 语言',
  'Admin · Customers': '后台 · 客户',
  'Admin · Orders': '后台 · 订单',
  'Admin · Tracking': '后台 · 追踪与像素',
  'Admin · Analytics': '后台 · 分析',
  'Admin · Discounts': '后台 · 折扣',
  'Admin · Gift cards': '后台 · 礼品卡',
  'Admin · Store import': '后台 · 店铺导入',
  'Admin · Themes': '后台 · 主题',
  'Admin · Navigation': '后台 · 导航',
  'Admin · Pages': '后台 · 页面',
  'Admin · Files': '后台 · 文件',
  'Admin · Channels': '后台 · 销售渠道',
  'Admin · Domains': '后台 · 域名',
  'Admin · Storefront keys': '后台 · 前台密钥',
  'Admin · Staff': '后台 · 员工',
  'Admin · Platform': '后台 · 平台',
  'Admin · Storage': '后台 · 存储',
  'Admin · Email': '后台 · 邮件',
  'Admin · Shipping': '后台 · 配送',
  'Admin · Carrier apps': '后台 · 物流应用',
  'Admin · Payments': '后台 · 支付',
  'Admin · Payments apps': '后台 · 支付应用',
  'Admin · Taxes': '后台 · 税费',
  'Admin · AI': '后台 · AI',
  'Admin · AI apps': '后台 · AI 应用',
  'Admin · Email templates': '后台 · 邮件模板',
  'Admin · Webhooks': '后台 · Webhook',
  'Admin · Automations': '后台 · 自动化',
  'Admin · API tokens': '后台 · API 令牌',
  'Admin · Apps': '后台 · 应用',
  'Admin · Storefront apps': '后台 · 前台应用',
  'Admin · App registry': '后台 · 应用注册表',
  'Admin · App data': '后台 · 应用数据',
  'Admin · Marketplace': '后台 · 应用市场',
}

export interface OpenApiSpec {
  info?: { title?: string; description?: string }
  tags?: { name: string }[]
  paths?: Record<string, object | undefined>
  components?: { securitySchemes?: Record<string, object> }
}

export function localizeOpenApiSpec<T extends OpenApiSpec>(spec: T, locale: ApiLocale): T {
  if (locale === 'en') return spec

  const localized = structuredClone(spec)
  if (localized.info) {
    localized.info.title = 'ShopNex API（简体中文）'
    localized.info.description = descriptions['zh-CN']
  }
  if (localized.tags) localized.tags = localized.tags.map((tag) => ({ ...tag, name: tagNames[tag.name] ?? tag.name }))
  for (const path of Object.values(localized.paths ?? {})) {
    for (const operation of Object.values(path ?? {})) {
      if (!operation || typeof operation !== 'object' || !('tags' in operation)) continue
      const taggedOperation = operation as { tags?: string[] }
      if (taggedOperation.tags) taggedOperation.tags = taggedOperation.tags.map((tag) => tagNames[tag] ?? tag)
    }
  }
  const securitySchemes = localized.components?.securitySchemes
  if (securitySchemes?.publishableKey && !('$ref' in securitySchemes.publishableKey)) {
    securitySchemes.publishableKey = { ...securitySchemes.publishableKey, description: '店铺前台发布密钥（pk_…）' }
  }
  if (securitySchemes?.apiToken && !('$ref' in securitySchemes.apiToken)) {
    securitySchemes.apiToken = { ...securitySchemes.apiToken, description: '店铺后台 API 令牌（sk_…）' }
  }
  return localized
}
