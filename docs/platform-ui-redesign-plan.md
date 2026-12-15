# 平台后台（Platform UI）重构开发计划

> 范围：`apps/platform-ui` 及少量后端只读字段增强（`modules/tenancy`、`packages/admin-i18n`）
> 目标：解决当前平台后台布局割裂、信息密度失衡、交互不便等问题，打造与商家后台（`apps/admin-ui`）风格统一的现代简洁 SaaS 管理控制台。

---

## 一、设计原则

1. **视觉统一**：采用无衬线字体体系、中性浅灰画布（`#f6f7f9`）+ 纯白卡片、品牌墨绿主色调（`#1f513b`）、`lucide-react` 统一图标系统与清晰的状态徽标分层。
2. **KISS 轻量化**：保持 `apps/platform-ui` 轻巧无冗余，封装高复用组件（`PageHeader`、`Tabs`、`Card`、`Badge`、`Drawer`、`ConfirmDialog`、`Toast`、`CopyButton`、`Skeleton`、`EmptyState`、`Pagination`）。
3. **高效率交互**：列表核心字段一目了然、危险操作独立隔离与二次确认、常用复制项一键复制、操作结果统一 Toast 提示。

---

## 二、任务清单

### 阶段 1：基础设施、设计系统与布局框架
- [x] **P-01 依赖与后端增强**
  - 为 `apps/platform-ui` 引入 `lucide-react`；
  - 检查 `modules/tenancy/src/platform.ts` 与 `platform.contract.ts`，为租户列表补充已建店铺数 `shops`（可选/默认兼容），并修正店铺列表 `status` 展示（`active`/`paused` vs 租户状态）；
  - 补齐 `packages/admin-i18n/src/messages.ts` 平台后台新增中文文案。
- [x] **P-02 重构全局样式与通用组件库（`styles.css` + `ui.tsx` + `toast.tsx`）**
  - 全面替换 Georgia 超大衬线标题与简陋表单控件样式，建立统一 Design Tokens；
  - 实现 `ToastProvider`（全局成功/错误轻提示）、`CopyButton`（一键复制）、`Tabs`（标准底部指示条）、`ConfirmDialog`（危险操作二次确认）、`Skeleton`（表格/卡片骨架屏）、`EmptyState`（带图标与引导按钮）、升级 `Drawer` / `Status` / `ListFilter`（含状态胶囊筛选与清空按钮）/ `Pager`。
- [x] **P-03 重构主框架布局（`routes/_console.tsx` & `routes/__root.tsx`）**
  - 左侧固定导航栏（240px，移动端折叠抽屉）：品牌徽标 + 分组图标导航（总览、租户管理、店铺管理、用户管理、域名与路由、平台设置）+ 底部账号区（头像/邮箱、语言切换、打开商家后台快捷入口、退出登录）；
  - 顶部上下文栏（56px）：动态面包屑导航 + 页面快捷提示。

### 阶段 2：核心运营页面重构
- [x] **P-04 平台总览页（`routes/_console/index.tsx`）**
  - 4 张增强 KPI 卡片：展示总数的同时接入 `newShops` / `newUsers` / `recentDays` 近期新增徽标，支持点击直达；
  - 快捷操作区（创建租户、配置域名、查看待验证域名）；
  - 优化「最近租户」「最近店铺」双栏卡片（状态徽标、店铺归属、直达详情或进入店铺后台）。
- [x] **P-05 租户列表与详情（`tenants.index.tsx` & `tenants.$tenantId.tsx`）**
  - 租户列表：增加状态筛选胶囊、店铺配额使用进度（`used / maxShops`）、快捷查看详情入口；创建租户抽屉改为三段式分组表单（租户基础信息 / 初始店铺 / 初始管理员）+ 常用币种下拉；
  - 租户详情：顶部摘要卡片（名称、状态徽标、配额进度条、快捷编辑/停用/归档操作）+ 标准 Tab 栏（概览 / 店铺 / 成员 / 审计日志）；
  - 成员 Tab：彩色角色徽标（Owner / Admin / Member）、快捷改角色与安全移除确认弹窗；
  - 审计日志 Tab：中文化动作标签、操作者可读标识与可展开格式化详情（替代原始单行 JSON）。
- [x] **P-06 店铺全局管理（`shops.tsx` & `enter-shop.tsx`）**
  - 修复店铺状态徽标映射（正确区分店铺状态 `active/paused` 与租户状态）；
  - 补充店主邮箱、币种、前台地址链接（支持复制与新窗口打开），优化「进入店铺后台」操作按钮样式。

### 阶段 3：用户、域名、设置与登录页焕新
- [x] **P-07 用户管理（`users.index.tsx` & `users.$userId.tsx`）**
  - 改为列表页原位滑出详情抽屉（点击用户直接在当前列表上方滑出抽屉，同时保留 `/users/$userId` 直链兼容）；
  - 抽屉内分区展示：用户信息卡 / 所属租户与店铺统计 / 安全操作（重置密码 + 一键复制）/ 红色危险操作区（封禁与解封）。
- [x] **P-08 域名与路由配置（`domains.tsx`）**
  - 顶部双栏卡片展示「当前主域名」与「候选域名配置」；
  - 3 步验证流程引导 + TXT/CNAME 记录一键复制按钮 + DNS/SSL 检查状态徽标；
  - 下方店铺访问地址列表支持搜索、复制与跳转。
- [x] **P-09 登录页与平台设置页（`login.tsx` & `settings.tsx`）**
  - 现代居中卡片登录页；
  - 设置页整合管理员账号卡片、界面语言切换、平台访问入口与配置概览。

### 阶段 4：质量与浏览器验收
- [x] **P-10 类型检查、单元测试与浏览器实测**
  - 运行 `@shopnex/tenancy`、`@shopnex/admin-i18n`、`@shopnex/platform-ui` 的 typecheck 与相关单测；
  - 使用浏览器实测 `http://localhost:3001` 全部页面、抽屉、Tab、复制与中文化展示，0 控制台报错。
