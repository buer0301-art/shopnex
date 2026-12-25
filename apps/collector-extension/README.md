# ShopZero 商品采集助手（Chrome / Edge 浏览器插件）

基于 Manifest V3 构建的 ShopZero 官方商品采集浏览器插件，支持租户账号登录并将商品发布到租户名下**指定的任意店铺**。

## 核心特性

- **多租户登录与指定店铺投递**：使用独立插件令牌（`X-Extension-Token`）与单次请求店铺上下文（`X-Shop-Id`），支持随时切换租户名下的不同店铺与商品集合（Collections），不会干扰浏览器后台网页正在操作的当前店铺会话。
- **四大渠道开箱即采**：
  - **Shopify 独立站**：无损提取完整多规格 SKU、价格、原图与详情 HTML
  - **1688 货源网**：支持阶梯价、多维 SKU 规格矩阵与 `alicdn` 高清原图还原
  - **AliExpress 速卖通**：支持多规格价格矩阵与高清主图还原
  - **通用独立站**：基于 Schema.org `JSON-LD`、OpenGraph 与启发式 DOM 提取
- **单品精细编辑 + 列表/搜索页批量勾选**：既可在商品详情页对照侧边栏选图改价发布，也可在搜索/分类列表页开启网页商品卡片勾选框，一键批量采集并队列发布。
- **防盗链图片转存 & 货源链接留存**：默认在浏览器端自动抓取源站主图与规格图转存至目标店铺存储（本地或 S3），并自动将采购链接写入商品后台私有自定义字段 `source_url`。

## 构建与本地加载指南

1. **构建插件生产包**
   ```sh
   pnpm --filter @shopnex/collector-extension build
   ```
   构建产物位于 `apps/collector-extension/dist/`。

2. **加载到 Chrome / Edge 浏览器**
   - 打开 `chrome://extensions`（或 `edge://extensions`）
   - 开启右上角 **开发者模式（Developer mode）**
   - 点击左上角 **加载已解压的扩展程序（Load unpacked）**
   - 选择目录：`apps/collector-extension/dist`

3. **登录并采集发布**
   - 点击浏览器右上角 **ShopZero 商品采集助手** 图标打开右侧常驻工作台（Side Panel）
   - 输入您的 ShopZero 后台地址（如本地开发 `http://localhost:3000`）及租户账号邮箱密码登录
   - 在顶部下拉框选择**目标店铺**，打开任意支持站点的商品详情页或商品列表页即可开始采集发布
