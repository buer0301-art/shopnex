# 发布版本记录

> 修改本文件并推送到 `product` 分支后，GitHub Actions 会自动读取最上方一条版本号，构建 `linux/arm64` 镜像并部署到线上服务器。

## v1.0.3 (2026-12-26)
- 优化主镜像 Dockerfile 为两阶段跨平台构建：在原生 `$BUILDPLATFORM` 完成 Vite/Astro/Tailwind 编译，彻底避免 QEMU 模拟编译 OOM 或超时取消，构建提速数倍。

## v1.0.2 (2026-12-25)
- 修复插件跨架构构建在 Alpine ARM64 QEMU 下的 SIGILL 崩溃问题（build 阶段改用原生 `$BUILDPLATFORM` 编译纯 JS 产物，运行镜像仍为原生 `linux/arm64`）。

## v1.0.1 (2026-12-25)
- 启用全部 5 个内置插件（Stripe、PayPal、Reviews、Shippo、CJ Dropshipping）并行 ARM64 自动打包与部署，并让插件子域名复用 15 年通配符 Origin TLS 回源证书。

## v1.0.0 (2026-12-25)
- 首次正式部署上线：多租户 SaaS 平台、Cloudflare 边缘缓存与域名 SSL 自动签发/自有证书管理、平台超管后台系统配置（Cloudflare / 源站回源证书 / R2 共享存储）。
