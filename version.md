# 发布版本记录

> 修改本文件并推送到 `product` 分支后，GitHub Actions 会自动读取最上方一条版本号，构建 `linux/arm64` 镜像并部署到线上服务器。

## v1.1.0 (2026-12-29)
- 新增平台共享系统邮件（SMTP）配置与审计日志，支持商家默认继承平台邮件、切换自定义 SMTP 或关闭邮件（迁移 `0076`）。
- 同步上游 `shopnex-ai/shopnex` 核心更新（至 `0.20.0`）并完成多租户与中文后台适配：
  - 订单退款确认邮件、`order.refunded` Webhook 与退款弹窗「通知客户」开关（迁移 `0077`）。
  - 弃购（Abandoned Checkouts）列表页、Admin API 与 `checkout.abandoned` Webhook，补齐暂停店铺/封禁租户校验与多租户恢复链接（迁移 `0078`）。
  - 结账页地址自动补全（Google Places / Mapbox / Geoapify / France，迁移 `0079`）与自提点移动端详情折叠/地图链接。
  - Liquid `product.collections` 与多语言 `BreadcrumbList` 结构化数据、全部 13 套主题 `show_if` 字段联动、评价插件多语言（en/fr/de/es）。
  - 修复已下架商品在购物车设数量为 0 无法移除及 Safari/WebKit 特定币种小数位显示异常。

## v1.0.3 (2026-12-26)
- 优化主镜像 Dockerfile 为两阶段跨平台构建：在原生 `$BUILDPLATFORM` 完成 Vite/Astro/Tailwind 编译，彻底避免 QEMU 模拟编译 OOM 或超时取消，构建提速数倍。

## v1.0.2 (2026-12-25)
- 修复插件跨架构构建在 Alpine ARM64 QEMU 下的 SIGILL 崩溃问题（build 阶段改用原生 `$BUILDPLATFORM` 编译纯 JS 产物，运行镜像仍为原生 `linux/arm64`）。

## v1.0.1 (2026-12-25)
- 启用全部 5 个内置插件（Stripe、PayPal、Reviews、Shippo、CJ Dropshipping）并行 ARM64 自动打包与部署，并让插件子域名复用 15 年通配符 Origin TLS 回源证书。

## v1.0.0 (2026-12-25)
- 首次正式部署上线：多租户 SaaS 平台、Cloudflare 边缘缓存与域名 SSL 自动签发/自有证书管理、平台超管后台系统配置（Cloudflare / 源站回源证书 / R2 共享存储）。
