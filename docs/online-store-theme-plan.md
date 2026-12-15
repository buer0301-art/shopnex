# ShopNex 店铺装修（Online Store）功能完善需求与开发计划

## 1. 文档信息

| 项目 | 内容 |
|---|---|
| 文档类型 | 产品需求与实施计划 |
| 状态 | P0 / P1 / P2（T-01 ~ T-10）已全部完成实现与验证 |
| 影响应用 | `apps/admin-ui`、`templates/storefront` |
| 主要模块 | `modules/theme`、`modules/files`、`modules/languages`、`modules/ai`、`packages/storefront-sdk`、`packages/admin-i18n` |

### 事实边界

- **[已确认]** 项目已内置完整的 Shopify 风格店铺装修主干：多主题副本管理（`modules/theme`）、三栏可视化主题编辑器（`apps/admin-ui/src/screens/online-store/themes/[id]/theme-editor.tsx`）、Liquid 在线代码编辑器（`theme-code.tsx`）、导航菜单（最多 3 级）和自定义页面管理（`modules/content`），以及 `templates/storefront` 内置的 5 套 Liquid 主题（`ks-bootshop`、`storeplate`、`maison`、`shopco`、`hydrogen`）。
- **[已确认]** 当前 `image` 配置项（`setting-fields.tsx`）仅支持手动粘贴图片 URL，尚未接入 `modules/files` 上传与媒体库选图。
- **[已确认]** 当前可视化编辑器自动保存草稿（700ms 防抖），缺少单步撤销/重做（Undo/Redo）及区块/子块复制。
- **[已确认]** 当前 `ThemeSettingField`（`packages/storefront-sdk/src/theme.ts`）仅支持 10 种控件类型，缺少商品选择、富文本、站内链接选择器、菜单选择与视频字段。
- **[已确认]** 当前装修编辑器大部分界面文案写死英文；5 套内置主题的 `locales/` 仅包含 `en`、`de`、`es`、`fr`，缺少 `zh.json`；`modules/languages` 尚未接入主题装修文案的多语言翻译。
- **[已确认]** 内置 5 套主题中，4 套仅开放了 `home` 与 `static` 页面的区块编排（仅 `storeplate` 多了 `collection`）；预览页面路径（`preview-pages.ts`）固定取第一个商品/分类/页面，不支持切换预览对象，也不支持自定义页面模板。
- **[已确认]** 当前 `shop_themes` 仅保存一份 `draft` 与一份 `published`，缺少发布历史版本回滚；代码编辑器仅允许在 `snippets/` 新建文件，不支持 `assets/`、`locales/` 管理；`read_themes / write_themes` 尚未开放给第三方 App。

---

## 2. 产品概述

店铺装修（Online Store）已具备可用的基础形态，但商家在日常建站与运营中仍会在「上传图片、撤销误操作、挑选商品/站内链接、中文界面与中文主题、多页面装修、版本回滚」等高频环节受阻。

本计划围绕 **“无需懂代码即可高效装修完整电商独立站”** 的目标，在不大改现有 Liquid 主题与 `ThemeDocument` 架构的前提下，按 **P0（高频刚需）→ P1（全站装修与协作）→ P2（生态与高阶管理）** 分阶段补齐能力短板。

---

## 3. 目标与成功标准

### 3.1 产品目标

1. 消除商家装修过程中的高频阻断：可视化传图/选图、单步撤销/重做、复制区块、直接选商品与站内链接。
2. 补齐中文使用体验：后台装修编辑器完整中英文切换、内置主题支持中文语言包、支持主题装修文案多语言翻译。
3. 从“只能装修首页”升级为“全站核心页面均可编排”，支持自由切换预览对象、自定义页面模板与分享草稿预览链接。
4. 建立主题发布安全网与高阶扩展能力：支持发布历史快照与一键回滚、配置/主题包导入导出、增强代码编辑器及 App Blocks 扩展。

### 3.2 成功标准

- 商家在装修编辑器中更换 Logo、Banner、轮播图全流程无需借助外部图床或复制粘贴 URL。
- 商家可在编辑器内使用 `Cmd/Ctrl + Z` 撤销、`Cmd/Ctrl + Shift + Z` 重做，并一键复制任意 Section 或 Block。
- 后台切换中文后，主题列表、可视化编辑器、代码编辑器及 5 套内置主题前台文案均无大面积英文残留。
- 商家可对商品页、分类页、内容页及自定义落地页进行区块编排，并在编辑器内切换预览任意商品/分类。
- 每次主题发布生成历史快照，支持 1 步回滚到历史已发布版本。

---

## 4. 范围与优先级

### P0：第一阶段必须交付（商家体验核心补齐）

1. **图片上传与店铺媒体库选图**：改造 `image` 配置项，接入 `modules/files` 上传与图库弹窗。
2. **撤销 / 重做（Undo / Redo）与区块/子块复制**：前端状态栈 + 快捷键 + 一键复制 Section / Block。
3. **补齐高频装修配置控件**：新增 `product`、`product_list`、`richtext`、`link_list`、增强 `url` 为站内链接选择器（商品/分类/页面/外链）。
4. **中文与多语言支持**：补全装修后台 `admin-i18n` 翻译、为 5 套内置主题新增 `zh.json`、打通 `modules/languages` 翻译主题装修文案。

### P1：第二阶段交付（全站装修、预览体验与 AI 赋能）

5. **全站页面装修与自定义模板**：为内置主题补齐 `product`、`collection`、`page`、`404` 页面的可编排区块；支持自定义页面模板（如活动专题页）与在编辑器内切换预览任意商品/分类/页面。
6. **预览体验增强与可分享预览链接**：支持平板/全屏视口、局部即时更新或更快刷新体验，以及生成可分享给团队审阅的限时预览链接。
7. **AI 辅助店铺装修**：接入 `modules/ai`，支持在装修编辑器中 AI 生成 Hero 标题/卖点文案与配色建议。

### P2：第三阶段交付（版本安全、代码进阶与 App 生态）

8. **发布历史版本回滚 & 主题导入/导出**：记录主题发布快照支持回滚；支持导入/导出配置 JSON 与主题 ZIP 包。
9. **在线代码编辑器增强**：支持在 `sections/`、`templates/` 新建文件，支持编辑/上传 `assets/` 与 `locales/`，增加代码搜索与 Diff 对比。
10. **App Blocks 与主题开放权限**：向第三方 App 开放 `read_themes` / `write_themes` 权限，并支持 App 注册可视化区块嵌入主题指定位置。

---

## 5. 需求矩阵

| 编号 | 需求模块 | 优先级 | 状态 | 涉及模块 / 文件 | 核心交付物 |
|---|---|---|---|---|---|
| T-01 | 图片上传与媒体库选图 | P0 | 已完成 | `modules/files`、`media-picker-dialog.tsx`、`setting-fields.tsx` | 通用媒体库选择器组件 + 装修 `image` 控件升级 |
| T-02 | 撤销/重做与区块复制 | P0 | 已完成 | `theme-editor.tsx`、`section-list.tsx`、`theme-header.tsx` | 编辑历史栈、快捷键、Section/Block 复制按钮 |
| T-03 | 增强装修配置控件 | P0 | 已完成 | `packages/storefront-sdk/src/theme.ts`、`setting-fields.tsx`、`templates/storefront/src/core/drops.ts` | `product` / `product_list` / `richtext` / `link_list` / 站内 `url` 选择器 |
| T-04 | 后台、主题与装修文案中文化 | P0 | 已完成 | `packages/admin-i18n`、`apps/admin-ui/src/screens/online-store/themes/**`、`templates/storefront/themes/*/locales/`、`modules/languages`、`modules/storefront` | 后台编辑器全量 i18n、5 套主题与账号页 `zh.json`、主题内容多语言翻译 |
| T-05 | 全站可装修页面与预览对象切换 | P1 | 已完成 | `templates/storefront/themes/*/templates/*.liquid`、`preview-pages.ts`、`preview-page-select.tsx`、`theme.ts`、`theme-editor.tsx` | 全站核心页面区块化、指定商品/分类/页面预览切换、自定义页面模板 |
| T-06 | 预览视口扩展与可分享预览链接 | P1 | 已完成 | `theme-editor.tsx`、`preview-frame.tsx`、`modules/theme/src/preview.ts`、`theme.router.ts` | 平板/全屏视口、限时可分享预览链接（含复制与过期时间） |
| T-07 | AI 辅助装修文案与风格生成 | P1 | 已完成 | `packages/marketplace-sdk/src/ai.ts`、`modules/ai`、`ai-theme.tsx`、`setting-fields.tsx`、`theme-editor.tsx` | 区块文案 AI 生成与改写、主题配色方案 AI 推荐 |
| T-08 | 发布历史快照回滚与导入导出 | P2 | 已完成 | `modules/theme/src/theme.schema.ts`、`themes.ts`、`theme.router.ts`、`theme-menu.tsx`、`theme-dialogs.tsx`、`0068_theme_revisions.sql` | `shop_theme_revisions` 表与回滚接口、配置 JSON 导入导出 |
| T-09 | 在线代码编辑器增强 | P2 | 已完成 | `theme-code.tsx`、`modules/theme/src/code.ts`、`theme.router.ts`、`packages/storefront-sdk/src/theme.ts` | 支持新建 section/template/snippet/locale/asset、搜索与 Diff 视图 |
| T-10 | App Blocks 与主题开放权限 | P2 | 已完成 | `modules/core/src/core.schema.ts`、`modules/theme/src/theme.router.ts`、`packages/storefront-sdk/src/theme.ts`、`templates/storefront/src/core/{theme,liquid}.ts` | `read_themes`/`write_themes` 权限、App Block 可视化拖放挂载 |

---

## 6. 核心功能规格

### 6.1 图片上传与媒体库选图（T-01）

- 在 `SettingField` 的 `type === 'image'` 控件中提供三种方式：
  1. **直接上传**：调用现有文件上传接口（`modules/files`），上传成功后回填可访问 URL；
  2. **从媒体库选择**：打开店铺已上传图片列表弹窗，支持按文件名搜索与缩略图预览；
  3. **粘贴外链（保留兼容）**：支持切换或直接输入外部图片 URL，并提供一键清空与裁剪/预览缩略图。
- 兼容多租户存储（平台共享存储或店铺私有 S3 存储）。

### 6.2 撤销 / 重做与区块复制（T-02）

- 在 `ThemeEditor` 中维护内存编辑栈（上限建议 50 步，合并 300ms 内同一字段的连续打字操作）：
  - 顶部工具栏增加「撤销」「重做」按钮，并绑定 `Cmd/Ctrl + Z`、`Cmd/Ctrl + Shift + Z`（或 `Ctrl + Y`）；
  - 每次撤销/重做同步触发草稿自动保存与预览刷新；
  - 切换页面或选中项不清空历史栈，执行「Discard（放弃全部改动）」后重置历史栈。
- 在 `SectionList` / `ItemList` 每行增加「复制」操作：
  - 深拷贝当前 Section（含其所有 Blocks，重新生成唯一 `id`）并插入到当前项下方；
  - 受 `limit` / `max_blocks` 限制时禁用复制按钮并给出提示。

### 6.3 高频配置控件扩展（T-03）

在 `packages/storefront-sdk/src/theme.ts` 的 `ThemeSettingField` 中新增并在 `setting-fields.tsx` 与 `templates/storefront/src/core/drops.ts` 同步支持：

- `product`：单品选择（搜索店铺商品，存储商品 `handle`，Liquid 侧解析为 `ProductDrop`）。
- `product_list`：多品选择（支持 `limit` 上限与排序，存储 `handle[]`，Liquid 侧解析为 `ProductDrop[]`）。
- `richtext`：复用后台已有的 `RichTextEditor` 组件（支持加粗、斜体、链接、列表），前端渲染做安全 HTML 输出。
- `link_list`：选择店铺导航菜单（存储菜单 `handle`，Liquid 侧通过 `linklists[handle]` 解析）。
- `url` 控件增强：在输入框旁提供站内资源快捷选择（首页、商品、集合、内容页、自定义外链），复用 `menu-item-dialog.tsx` 的选择交互模式。
- `video`（可选 P0 末期）：支持上传短视频或粘贴嵌入链接。

### 6.4 中文与多语言支持（T-04）

- **后台编辑器国际化**：补齐 `theme-editor.tsx`、`theme-header.tsx`、`theme-code.tsx`、`section-list.tsx`、`setting-fields.tsx`、`style-picker.tsx`、`theme-menu.tsx`、`theme-dialogs.tsx`、`preview-pages.ts` 等文件对 `useAdminLocale()` 的接入，并在 `packages/admin-i18n/src/messages.ts` 补齐中文词条。
- **内置主题中文语言包**：为 `ks-bootshop`、`storeplate`、`maison`、`shopco`、`hydrogen` 均新增 `locales/zh.json`（及 `zh-CN` 回退映射），覆盖购物车、搜索、筛选、商品详情、账号、结账按钮、404 等所有主题词条。
- **装修文案多语言翻译**：扩展 `modules/languages` 翻译实体支持 `theme_document`（或按主题文本路径索引），允许商家在「翻译」工作台为不同已发布语言翻译主题设置与区块中的文本字段，Storefront 渲染时按访客当前语言自动覆盖。

### 6.5 全站页面装修与预览切换（T-05）

- 在 `preview-page-select.tsx` 中支持两级选择：先选页面类型（首页、商品页、分类页、内容页、404），再允许从店铺目录中挑选具体要预览的商品/分类/内容页（不再写死取第 1 条）。
- 逐步为内置主题的 `product.liquid`、`collection.liquid`、`page.liquid`、`404.liquid` 接入 `{% sections %}` 区块渲染，使商家可以在商品详情页上下方自由添加推荐商品、FAQ、图文说明等区块。
- 支持创建基于页面类型的**自定义页面模板**（如活动落地页 `landing-*`），并在内容页/商品/分类编辑页中允许选择绑定的模板。

### 6.6 预览视口与可分享预览链接（T-06）

- 预览工具栏支持「桌面端 / 平板端（768px）/ 移动端（390px）/ 全屏」切换。
- 提供「分享预览链接」按钮：调用 `admin.themes.previewToken` 生成带过期时间（如 24 小时或 7 天可配）的只读预览链接，方便运营/设计发给团队成员直接在浏览器查看草稿效果。

### 6.7 AI 辅助装修（T-07）

- 复用 `modules/ai` 的配置与能力：
  - 在 `text` / `textarea` / `richtext` 字段旁提供轻量「AI 撰写/改写」入口，结合当前店铺名称、行业与商品信息生成标题、副标题、公告文案；
  - 在主题设置面板提供「AI 配色建议」，基于品牌描述生成主色、背景色、文字色组合并一键应用到草稿。

### 6.8 发布历史回滚与导入导出（T-08）

- 新增 `shop_theme_revisions` 表（按 `shopId` + `themeId` 存储历史发布快照：`document`、`files`、`publishedBy`、`publishedAt`、`note`，默认保留最近 20 个版本）。
- 主题编辑器与主题菜单中增加「版本历史」抽屉，支持预览历史快照与一键恢复为草稿或直接回滚发布。
- 主题菜单支持「导出配置 JSON / 导入配置 JSON」（严格经过 `ThemeDocument` Zod 校验与 `withoutCodeSettings` 安全过滤）；P2 后期评估支持标准 ZIP 主题包导入/导出。

### 6.9 在线代码编辑器增强（T-09）

- 放开在 `sections/`、`templates/` 目录新建 `.liquid` 文件（配合 `theme.json` schema 校验）。
- 扩展支持查看/编辑 `locales/*.json`（带 JSON 校验）及管理 `assets/` 静态资源文件。
- 增加编辑器内「全文搜索」与「与主题原文件 Diff 对比」视图。

### 6.10 App Blocks 与开放权限（T-10）

- 在 `modules/theme/src/theme.router.ts` 与 OAuth Scope 中支持 `read_themes` / `write_themes` 权限范围。
- 允许已安装 App 在清单中声明可视化的 App Block（含 `settings` schema 与渲染模板/脚本），商家可在可视化编辑器中将 App Block 拖放到页面或商品详情指定区块位置。

---

## 7. 数据与接口约束

- **向后兼容**：所有新增的 `ThemeSettingField` 类型必须在 `resolveSettings()` 与老版本主题中安全降级，不能破坏现有已保存的 `shop_themes.draft` 与 `published` JSONB 文档。
- **多租户隔离**：所有新增的媒体查询、版本历史表（`shop_theme_revisions`）、预览链接、主题翻译记录均必须严格携带并校验 `shopId`，严禁跨店读取。
- **安全边界**：
  - 导入的配置 JSON（及市场主题风格）继续沿用 `withoutCodeSettings()`，防止不受信任来源注入任意 `<script>` / HTML；
  - 富文本字段（`richtext`）在服务端保存与前台渲染前必须做 HTML 白名单清洗，避免 XSS；
  - 分享预览链接仅允许查看草稿渲染，不可携带任何后台管理权限。

---

## 8. 分阶段实施计划

### 阶段一（P0 — 核心装修体验升级）

1. **T-01**：实现通用媒体库选择器组件并升级 `setting-fields.tsx` 的 `image` 控件。
2. **T-02**：在 `theme-editor.tsx` 与 `section-list.tsx` 实现 Undo/Redo 历史栈、快捷键及 Section/Block 复制。
3. **T-03**：在 `@shopnex/storefront-sdk/theme`、后台面板与 Storefront Liquid Drops 中新增 `product`、`product_list`、`richtext`、`link_list` 与站内 `url` 选择器。
4. **T-04**：补齐装修后台中英文词条、5 套内置主题 `zh.json` 语言包，并对接 `modules/languages` 主题文案翻译。

### 阶段二（P1 — 全站编排与提效）

5. **T-05**：扩展内置主题支持商品/分类/内容页区块编排，升级编辑器页面预览对象选择器与自定义模板支持。
6. **T-06**：增加平板/全屏视口与限时可分享预览链接。
7. **T-07**：在区块文案与主题配色面板接入 `modules/ai`。

### 阶段三（P2 — 安全运维与生态扩展）

8. **T-08**：新增 `shop_theme_revisions` 迁移与发布历史回滚，支持配置 JSON 导入与主题包导入导出。
9. **T-09**：升级 `theme-code.tsx` 支持更多目录文件创建、静态资源/语言包管理、搜索与 Diff。
10. **T-10**：开放 `read_themes`/`write_themes` 权限并实现 App Blocks 拖放嵌入。

---

## 9. 验收标准

- **单元测试**：
  - `packages/storefront-sdk`：新增字段类型的 Zod 校验、`resolveSettings` 默认值与降级测试。
  - `modules/theme`：版本历史创建/回滚、多租户隔离、配置导入安全过滤（`withoutCodeSettings`）测试。
  - `modules/languages`：主题文档多语言覆盖读取测试。
- **端到端与人工验证**：
  - 在中文后台打开 `/admin/online-store` → 进入装修编辑器 → 上传图片替换 Banner → 新增并复制区块 → 撤销/重做 → 切换商品/分类预览 → 发布上线并验证前台生效。
  - 在多租户模式（`TENANCY_MODE=multi`）下确认 A 店铺的媒体库、草稿、预览链接和历史快照与 B 店铺完全隔离。
  - 按照仓库规范（`AGENTS.md`），每个可见的新特性 PR 附带关键状态截图。

---

## 10. 风险与依赖

- **图片存储配置依赖**：T-01 依赖店铺或平台已配置好文件存储（本地文件或 S3），未配置时应优雅降级回「粘贴图片 URL」并给出引导提示。
- **内置主题维护成本**：T-03、T-04、T-05 涉及 5 套内置主题的 `theme.json`、`locales/zh.json` 与模板改造，建议先以 `ks-bootshop` 和 `storeplate` 作为标杆完成，再批量同步其余 3 套主题。
- **主题多语言与 JSONB 结构的耦合**：区块 ID 变化或删除时，T-04 的翻译记录需做好失效清理与默认值回退，避免出现空白文案。
