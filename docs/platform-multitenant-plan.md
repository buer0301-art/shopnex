# ShopNex Platform 与多租户后台需求计划

## 1. 文档信息

| 项目 | 内容 |
|---|---|
| 文档类型 | 产品需求与实施计划 |
| 状态 | 规划中，未代表功能已实现 |
| 目标版本 | 第一阶段平台化多租户版本 |
| 影响应用 | 新增 `apps/platform-ui`，调整 `apps/admin-ui` |
| 主要模块 | `core`、`auth`、`tenancy`、`api`、`db`、后台前端 |

### 事实边界

- **[已确认]** 当前仓库有一个 `apps/admin-ui`，其中包含店铺业务后台和 `Platform → Shops & users` 页面。
- **[已确认]** 当前系统已有 `superadmin` 平台角色、`TENANCY_MODE=multi`、店铺成员、活动店铺切换和 `ROOT_DOMAIN` 二级域名解析基础。
- **[已确认]** 现有业务数据以 `shopId` 隔离，店铺拥有商品、订单、客户、支付、主题、应用和设置等完整功能。
- **[已确认]** 当前后台没有统一的管理界面中英文翻译层，现有语言能力主要服务 storefront、checkout 和店铺内容翻译。
- **[推断]** 本需求应在现有店铺数据隔离基础上增加租户组织层，避免重写所有店铺业务模块。
- **[待验证]** 生产环境的 DNS、通配符证书、反向代理和 Platform 子域名由哪一套基础设施提供，实施前必须按部署环境确认。

## 2. 产品概述

ShopNex 需要从“一个包含多店铺能力的店铺后台”升级为“平台控制台 + 租户店铺后台”的多租户平台。

平台运营人员使用独立的 Platform 控制台管理项目主域名、租户、店铺、用户、权限和租户生命周期。每个租户可以拥有多个店铺，每个店铺继续使用现有完整的电商能力。租户管理员使用独立的店铺后台经营被授权的店铺。

平台主域名由 Platform 统一控制。创建店铺时，系统根据店铺二级域名前缀自动生成店铺地址，例如 `fashion.example.com`。店铺地址、DNS 状态和 SSL 状态由 Platform 管理和展示。

## 3. 目标与成功标准

### 3.1 产品目标

1. Platform 与租户店铺后台职责、入口、权限和部署边界完全分开。
2. 支持一个租户管理多个店铺，并按租户成员和店铺授权控制访问范围。
3. Platform 能配置项目主域名，并自动为店铺分配唯一二级域名。
4. 管理后台提供中文和英文，语言偏好按用户保存。
5. 现有店铺业务数据和功能保持可用，迁移后不扩大旧用户权限。

### 3.2 成功标准

- superadmin 可以从 Platform 配置并验证主域名。
- Platform 创建租户时自动创建首个店铺和管理员账号。
- 新店铺获得唯一、可解析、可展示的二级域名。
- 不同租户和不同店铺之间无法跨范围读取或修改业务数据。
- 普通租户成员无法进入 Platform。
- Platform 与租户后台均可切换中文和英文，刷新及重新登录后保持用户选择。
- 旧店铺迁移到默认租户后，店铺 ID、业务数据、域名和原店铺授权保持一致。
- 停用租户后，租户成员和店铺 storefront 不可访问，Platform 仍可恢复租户。

## 4. 用户与使用场景

### 4.1 Platform superadmin

负责项目级运营和安全管理，使用 Platform 完成：

- 配置项目主域名和检查 DNS/SSL。
- 创建租户、首个店铺和管理员账号。
- 查看租户、店铺和用户总览。
- 管理租户成员和店铺授权。
- 停用、恢复和归档租户。
- 以审计可追踪的代入会话进入店铺后台协助排查。

### 4.2 租户 owner/admin

负责一个租户内的经营组织，使用租户后台完成：

- 经营自己被授权的店铺。
- 管理商品、订单、客户、营销、支付、物流、主题、应用和设置。
- 按权限管理店铺成员。

租户 owner/admin 不得修改项目主域名，也不得绕过 Platform 创建租户。

### 4.3 店铺 member

只能进入被授予的店铺，使用店铺业务功能。不能访问 Platform、其他未授权店铺或租户级管理操作。

## 5. 范围与优先级

### P0：第一阶段必须交付

- 独立 `platform-ui` 与租户 `admin-ui`。
- Platform superadmin 登录和独立权限边界。
- `tenants`、租户成员和店铺租户归属。
- 一个租户多个店铺。
- Platform 创建租户、自动创建首店和管理员账号。
- 一次性显示管理员临时密码，首次登录强制修改。
- 租户成员与店铺授权。
- 租户 active/suspended/archived 生命周期。
- Platform 主域名配置、验证和主域名状态展示。
- 店铺唯一二级域名自动分配、解析和访问拦截。
- Platform 和租户后台中文/英文切换。
- 现有数据迁移到默认租户。
- 审计日志、API 权限、构建和真实浏览器验收。

### P1：第一阶段完成后安排

- 多个项目主域名和主域名切换保留期。
- Platform 自动调用 DNS 服务商创建 DNS 记录。
- Platform 自动申请或续期通配符证书。
- 店铺自定义域名的 Platform 统一管理。
- 店铺二级域名前缀变更及旧地址迁移/重定向。
- 租户资源配额、套餐和计费。

### 明确不包含

- 第一阶段不实现订阅计费、账单、套餐或欠费停用。
- 第一阶段不重写商品、订单、客户等领域模块的数据隔离方式。
- 第一阶段不允许普通用户公开注册并自动创建租户。
- 第一阶段不提供物理删除租户及其业务数据。
- 不把 storefront 的顾客语言设置和后台操作员语言设置混为一体。

## 6. 需求矩阵

| ID | 需求 | 优先级 | 验收结果 |
|---|---|---:|---|
| REQ-001 | Platform 和租户管理后台是两个独立前端应用 | P0 | 两应用可独立构建、访问和做权限校验 |
| REQ-002 | 只有 superadmin 可访问 Platform | P0 | 普通用户访问 Platform 返回无权限或登录入口 |
| REQ-003 | 一个租户可包含多个店铺 | P0 | 同一租户下可创建第二家店铺且数据独立 |
| REQ-004 | 租户成员和店铺授权分层 | P0 | 成员只能进入获授店铺 |
| REQ-005 | Platform 创建租户时自动创建首店和管理员账号 | P0 | 单个事务完成租户、店铺、成员和默认数据初始化 |
| REQ-006 | 临时密码仅显示一次且首次登录必须修改 | P0 | 页面刷新或重复查询不再返回明文临时密码 |
| REQ-007 | 主域名由 Platform 控制 | P0 | 主域名配置不依赖租户后台设置 |
| REQ-008 | 每个店铺自动获得唯一二级域名 | P0 | 创建店铺后生成 `{subdomain}.{rootDomain}` |
| REQ-009 | 二级域名解析检查店铺状态并隔离数据 | P0 | 非法、重复、停用店铺域名无法进入店铺 |
| REQ-010 | 主域名支持 DNS/SSL 状态展示 | P0 | Platform 显示待验证、已验证或失败原因 |
| REQ-011 | Platform 与租户后台支持中英文 | P0 | 页面、导航、表单、错误和 Toast 可切换 |
| REQ-012 | 语言偏好按用户保存 | P0 | 重新登录和换设备后仍使用该用户语言 |
| REQ-013 | 现有店铺迁入默认租户 | P0 | 迁移幂等且不扩大旧成员权限 |
| REQ-014 | 租户支持停用、恢复和软归档 | P0 | 停用阻断租户访问，归档可恢复且数据保留 |
| REQ-015 | Platform 代入店铺具备短期凭证和审计 | P0 | 可进入、显示代入状态、退出并记录操作 |
| REQ-016 | 平台和域名变更进入审计日志 | P0 | 可查询操作者、目标、时间和结果 |

## 7. 产品结构

### 7.1 Platform 控制台

```text
Platform
├── Overview
├── Tenants
│   ├── Tenant list
│   ├── Create tenant
│   └── Tenant detail
│       ├── Overview
│       ├── Shops
│       ├── Members
│       ├── Shop access
│       ├── Status
│       └── Audit log
├── Shops
├── Users
├── Domains
│   ├── Primary domain
│   ├── DNS verification
│   ├── Wildcard DNS
│   └── SSL status
└── Platform settings
```

### 7.2 租户店铺后台

保留现有 `admin-ui` 的店铺业务页面：

- Home、Orders、Products、Collections、Customers。
- Discounts、Gift cards、Online store、Translations、Apps、Automations。
- Shop settings、Staff、Languages、Domains、Payments、Shipping、Taxes、Storage、Email 和 Developers。

从租户后台移除 `Platform → Shops & users`。租户后台只能看到当前用户有权访问的店铺和业务页面。

## 8. 核心用户流程

```mermaid
flowchart TD
  A[Superadmin 登录 Platform] --> B{已配置主域名?}
  B -- 否 --> C[配置主域名]
  C --> D[添加 DNS 验证记录]
  D --> E[校验主域名与通配符 DNS]
  B -- 是 --> F[打开 Tenants]
  E --> F
  F --> G[创建租户]
  G --> H[创建首店与二级域名]
  H --> I[创建管理员账号]
  I --> J[一次性显示临时密码]
  J --> K[管理员登录租户后台]
  K --> L[首次修改密码]
  L --> M[进入店铺经营]
  F --> N[打开租户详情]
  N --> O[创建第二个店铺]
  O --> P[生成新的二级域名]
  N --> Q[授予成员店铺访问权]
  Q --> R{访问店铺}
  R -- 有授权 --> M
  R -- 无授权 --> S[拒绝访问]
  N --> T[停用租户]
  T --> U[店铺与成员访问被阻断]
  U --> V[Platform 恢复租户]
```

## 9. 核心功能规格

### 9.1 独立 Platform 应用

**触发与前置条件**：用户访问 Platform 域名或本地 Platform 端口。

**主流程**：Platform 使用独立布局、路由和 API 命名空间加载。认证成功后检查用户平台角色，只有 `superadmin` 进入平台首页。

**接口约束**：

- 新增 `apps/platform-ui`。
- Platform API 使用 `/api/platform/*` 逻辑命名空间。
- 租户业务 API 继续使用 `/api/admin/*` 逻辑命名空间。
- 两个应用共用认证基础设施，但回调地址、允许来源和导航边界分开配置。

**状态与错误**：

| 场景 | 系统表现 |
|---|---|
| 未登录 | 跳转 Platform 登录页 |
| 已登录但不是 superadmin | 返回无权限页，不显示平台数据 |
| 会话过期 | 清理本地状态并回到登录页 |
| Platform API 失败 | 显示可重试错误，不伪造空数据 |

### 9.2 租户和店铺创建

**输入**：租户名称、首店名称、货币、管理员姓名、管理员邮箱。

**处理**：在一个数据库事务中创建租户、店铺、租户 owner、首个店铺 owner、默认菜单和 Online Store channel。店铺二级域名前缀由输入 slug 或名称规范化生成，冲突时使用明确的唯一后缀。

**权限**：仅 Platform superadmin。

**幂等与并发**：使用唯一约束保护租户标识、店铺标识和邮箱。重复提交不得创建两套租户。失败时完整回滚。

**账号安全**：临时密码只在创建成功响应中返回一次，不写入日志和审计详情。管理员首次登录必须进入修改密码流程。

### 9.3 租户成员与店铺授权

**数据关系**：

```text
user
  └── tenantMembers ── tenant
                          └── shops
tenantMembers + shopMembers → 用户可访问的店铺
```

**规则**：

- 用户必须先是租户成员，再授予店铺访问权。
- 租户 owner/admin 可以管理租户成员和店铺授权。
- 店铺业务权限继续使用现有 owner/admin/member。
- 最后一个租户 owner 不能删除或降级。
- 移除租户成员时，同时撤销其租户下的店铺访问权。
- 租户成员不因加入租户自动获得全部店铺权限。

### 9.4 Platform 主域名管理

Platform 新增「Domains」页面，管理项目级主域名。

**主域名配置**：

- superadmin 输入一个根域名，例如 `example.com`。
- 系统规范化大小写、协议、端口和末尾点，并拒绝 IP、路径、非法字符和无效顶级域名。
- 新主域名保存为待验证状态。
- 系统生成一次性验证 token，要求在 `_shopnex-challenge.example.com` 添加 TXT 记录。
- 验证成功后才能为店铺开放系统二级域名。
- 运行时主域名以数据库配置为准，`ROOT_DOMAIN` 仅作为首次初始化默认值。

**通配符 DNS**：

- Platform 显示店铺解析所需的 `*.example.com` 配置。
- 系统检查通配符 DNS 是否指向部署配置的公共入口。
- 公共入口不能在需求文档中写死，部署时通过环境配置提供。
- 未配置 DNS 服务商自动写入能力时，Platform 只负责检查和展示，不直接修改外部 DNS。

**SSL**：

- Platform 显示 SSL 状态为 `未检查`、`有效`、`即将过期` 或 `失败`。
- 证书签发由反向代理、CDN 或部署平台负责。
- Platform 读取可验证的证书状态并展示失败原因，不能把 DNS 检查成功误报为证书成功。

**主域名变更**：

- 变更前显示所有受影响的店铺地址。
- 新域名验证成功后才允许设为 primary。
- 新 primary 生效后，新生成的店铺地址使用新域名。
- 旧域名不再生成新的店铺地址。旧域名若需继续使用，必须显式保留为 secondary，属于 P1。
- 变更必须二次确认并写入审计日志。

### 9.5 店铺二级域名

**生成规则**：

```text
https://{subdomain}.{primaryRootDomain}
```

- 每个店铺创建时自动分配唯一 `subdomain`。
- 使用小写字母、数字和连字符，长度遵循现有 hostname label 限制。
- `admin`、`platform`、`api`、`www`、`checkout`、`docs` 等平台保留词不可用。
- 店铺名称修改不改变二级域名前缀。
- P0 中二级域名前缀创建后不可由租户修改，Platform 重新分配属于 P1。
- 现有有效自定义域名继续保留，但不能使用 Platform 主域名下的子域名。

**数据**：

- `shops.tenantId` 记录租户归属。
- `shops.subdomain` 记录系统二级域名前缀，唯一且非空。
- 现有 `shops.slug` 迁移时回填为 `subdomain` 的初始值，旧 API 保留兼容读取。
- `storefrontUrl` 由主域名和 subdomain 计算，不允许租户任意覆盖。

**解析**：

1. 读取请求 Host。
2. 判断 Host 是否位于当前 primary root domain 下。
3. 提取二级域名前缀。
4. 查询对应店铺。
5. 检查店铺和租户状态是否为 active。
6. 将请求绑定到目标 shop，所有业务查询继续使用该 shopId。
7. 未匹配、未验证、停用或归档时返回统一错误页。

### 9.6 后台中英文

**语言值**：`en` 和 `zh-CN`。

**优先级**：用户保存的语言 > 浏览器语言 > 英文默认值。

**覆盖范围**：两个后台的登录、账号、导航、标题、表单、表格、空状态、加载、确认弹窗、成功提示、失败提示和权限页面。日期、数字和货币格式跟随界面语言。

**实现约束**：建立共享的类型化词典包，英文作为源词典，中文缺失时回退英文，并提供词条完整性检查。storefront 和 checkout 的顾客语言继续使用现有独立机制。

### 9.7 安全代入店铺

- Platform 创建一次性短期代入凭证，绑定操作者、租户、店铺、来源应用和过期时间。
- 租户后台只接受未使用、未过期且来源合法的凭证。
- 建立代入会话后显示明显的“Platform 代入中”提示和返回 Platform 操作。
- 代入会话不能改变 Platform superadmin 的平台角色，也不能被普通用户伪造。
- 创建、成功、失败、退出代入均写入审计日志。

## 10. 数据与接口约束

### 10.1 主要数据表

```text
tenants
- id: text, primary key
- name: text, required
- slug: text, unique, required
- status: active | suspended | archived
- created_at, updated_at, suspended_at, archived_at

tenant_members
- id: text, primary key
- tenant_id: text, foreign key
- user_id: text, foreign key
- role: owner | admin | member
- created_at, updated_at
- unique(tenant_id, user_id)

shops
- tenant_id: text, foreign key, required
- subdomain: text, unique, required

platform_domains
- id: text, primary key
- root_domain: text, unique
- status: pending | verified | disabled
- is_primary: boolean
- verification_token: text
- verified_at, ssl_checked_at, created_at, updated_at

admin_audit_logs
- id
- actor_user_id
- action
- resource_type
- resource_id
- tenant_id, shop_id
- metadata_json, created_at
```

用户表增加后台语言字段，例如 `admin_locale`。临时密码不增加明文存储字段，首次修改密码状态通过认证账户状态或独立的布尔字段实现，具体取现有 Better Auth 兼容方案。

### 10.2 Platform API

```text
platform.overview
platform.tenants.list
platform.tenants.get
platform.tenants.create
platform.tenants.update
platform.tenants.suspend
platform.tenants.resume
platform.tenants.archive
platform.tenants.restore
platform.tenants.shops.list
platform.tenants.shops.create
platform.tenants.members.list
platform.tenants.members.add
platform.tenants.members.updateRole
platform.tenants.members.remove
platform.users.list
platform.users.get
platform.users.ban
platform.users.unban
platform.domains.get
platform.domains.configure
platform.domains.verify
platform.domains.checkDns
platform.domains.checkSsl
platform.impersonation.create
platform.impersonation.revoke
```

### 10.3 共享后台偏好 API

```text
admin.me.preferences.get
admin.me.preferences.update
```

所有输入和输出使用 Zod contract。列表接口支持搜索、状态筛选和分页，写接口必须具备权限校验、唯一约束和重复提交保护。

## 11. 页面与交互结构

### Platform 首页

```text
┌──────────────────────────────────────────────────────────┐
│ Platform logo     Overview  Tenants  Shops  Users  Domains │
├──────────────────────────────────────────────────────────┤
│ Active tenants │ Shops │ Users │ Pending domain checks    │
├──────────────────────────────────────────────────────────┤
│ Recent tenants / recent shops / system alerts             │
└──────────────────────────────────────────────────────────┘
```

### 租户详情

```text
┌──────────────────────────────────────────────────────────┐
│ Tenant name     Active      [Create shop] [Suspend]       │
├──────────────────────────────────────────────────────────┤
│ Overview | Shops | Members | Access | Audit               │
├──────────────────────────────────────────────────────────┤
│ Shop name │ Subdomain │ Status │ Members │ [Enter shop]   │
└──────────────────────────────────────────────────────────┘
```

### 域名管理

```text
┌──────────────────────────────────────────────────────────┐
│ Primary domain                                             │
│ example.com                         Verified               │
│ TXT challenge / Wildcard DNS / SSL status                  │
│ [Verify] [Change primary domain]                            │
├──────────────────────────────────────────────────────────┤
│ Generated shop URLs                                       │
│ fashion.example.com    Active                              │
│ toys.example.com       Active                              │
└──────────────────────────────────────────────────────────┘
```

## 12. 文案规范

- Platform 使用“租户”“店铺”“成员”“平台管理员”等稳定词汇，不把 tenant 和 shop 混称。
- 域名未验证时提示：“请先完成主域名验证，店铺二级域名暂不可用。”
- 通配符 DNS 未生效时提示：“主域名已验证，但 `*.example.com` 尚未指向当前部署入口。”
- 店铺停用时提示：“该店铺已停用，暂时无法访问。”
- 无店铺授权时提示：“你已加入该租户，但尚未获得任何店铺访问权限。”
- 临时密码提示：“临时密码只显示一次，请立即保存。首次登录后必须修改密码。”
- 所有错误保留真实可诊断状态，用户文案不显示敏感凭据或内部异常堆栈。

## 13. 非功能要求

### 安全

- Platform API 和页面必须独立执行 superadmin 校验。
- 租户状态校验必须位于 API 业务入口，不能只依赖前端隐藏按钮。
- 主域名和二级域名解析不能接受客户端传入的 shopId 作为唯一授权依据。
- 代入凭证必须短期、一次性、不可重放，并绑定目标和来源。
- 临时密码不写日志，不出现在 URL、审计 metadata 或错误信息中。
- DNS 检查使用可信解析路径，不能把客户端提供的 Host 当作管理权限。

### 数据与兼容

- 迁移必须可重复运行并支持失败回滚。
- 现有 shopId、订单、商品、客户、支付和应用关联保持不变。
- 现有自定义域名验证逻辑继续有效，系统二级域名不能被当作普通自定义域名认领。
- 运行时优先读取数据库 Platform 域名配置，环境变量只用于首次初始化和部署连接。

### 性能与可用性

- Platform 列表使用分页，不一次加载所有租户、店铺或用户。
- 二级域名解析使用唯一索引，避免逐店铺扫描。
- DNS/SSL 检查显示进行中状态，外部查询超时后可重试，不阻塞页面整体加载。
- 关键写操作显示明确的提交中、成功和失败状态，避免重复提交。

### 可访问性与多语言

- 语言选择器可用键盘操作，并有当前语言的可读标签。
- 页面 `lang` 属性跟随当前后台语言。
- 状态颜色之外同时提供文字和可访问名称。
- 中文和英文词条长度变化不能破坏核心表格和操作区布局。

## 14. 迁移与发布策略

### 阶段一：数据和权限基础

- 增加 tenants、tenant_members、platform_domains、审计表及 shops 关联字段。
- 编写默认租户迁移。
- 由 superadmin 指定默认租户负责人。
- 旧成员只保留原店铺权限，不因迁移获得跨店权限。
- 增加租户状态和授权校验。

### 阶段二：Platform API

- 实现租户、店铺、成员、用户和状态管理 API。
- 实现事务化创建租户、首店和管理员账号。
- 实现 Platform 主域名、TXT 验证、通配符 DNS 和 SSL 状态接口。
- 实现二级域名生成、唯一约束和 Host 解析。
- 实现审计日志和一次性代入会话。

### 阶段三：双后台前端

- 新建 `apps/platform-ui` 和独立构建入口。
- 迁移现有 Platform 页面并扩展租户、店铺、用户、域名管理。
- 从 `apps/admin-ui` 删除 Platform 导航和页面。
- 实现安全代入和退出代入。
- 配置 Platform 与 admin 的子域名、认证回调和本地端口。

### 阶段四：后台国际化

- 建立共享的后台翻译包和语言选择器。
- 接入用户级语言偏好。
- 覆盖两个后台的可见文本和格式化逻辑。
- 增加词条完整性检查和中英文浏览器验收。

### 阶段五：发布和回滚

- 先在测试数据库执行迁移演练和回滚演练。
- 在非生产环境配置 Platform 主域名、通配符 DNS 和证书。
- 验证两个应用的独立构建、登录、跨应用代入和店铺解析。
- 发布时保留旧 admin 登录入口的短期兼容跳转，确认迁移完成后再移除旧 Platform 路径。
- 任何迁移失败时停止发布，恢复应用版本并从数据库备份回滚。

## 15. 验收标准

### Platform 与权限

- **Given** 一个非 superadmin 用户，**When** 访问 Platform 页面或 Platform API，**Then** 不返回平台数据。
- **Given** 一个 superadmin，**When** 登录 Platform，**Then** 可以看到租户、店铺、用户和域名导航。
- **Given** 一个租户成员未获授某店铺，**When** 访问该店铺后台，**Then** 请求被拒绝且不能读取该店铺数据。
- **Given** 一个租户 admin，**When** 管理成员，**Then** 只能管理所属租户，不能修改项目主域名。

### 租户和店铺

- **Given** 有效创建表单，**When** superadmin 提交一次，**Then** 租户、首店、租户 owner、店铺 owner 和默认店铺数据一次完成。
- **Given** 相同请求重复提交，**When** 第二次到达，**Then** 不产生第二个租户或第二家首店。
- **Given** 初始化过程中任一步失败，**When** 事务结束，**Then** 不留下半成品租户、店铺或管理员账号。
- **Given** 管理员收到临时密码，**When** 首次登录，**Then** 必须修改密码后才能进入店铺后台。
- **Given** 临时密码已经展示或使用，**When** 再次查询创建结果，**Then** 不返回明文临时密码。

### 主域名与二级域名

- **Given** 未验证的主域名，**When** 创建店铺，**Then** 店铺创建可以保存但系统不开放二级域名访问，并明确显示阻塞原因。
- **Given** 已验证的 `example.com`，**When** 创建 `fashion` 店铺，**Then** 系统生成唯一的 `fashion.example.com`。
- **Given** `fashion` 已被占用或属于保留词，**When** 再次创建，**Then** 请求被拒绝并提示可修正原因。
- **Given** `fashion.example.com` 请求，**When** 对应店铺为 active，**Then** 请求只绑定到该店铺的 shopId。
- **Given** 对应店铺为 suspended 或 archived，**When** 请求 storefront，**Then** 返回停用状态页，不返回店铺内容。
- **Given** 主域名变更，**When** 新域名验证成功并确认生效，**Then** 生成的新店铺地址使用新根域名，旧域名行为符合配置状态且写入审计。
- **Given** 通配符 DNS 未指向部署入口，**When** 运行检查，**Then** Platform 显示 DNS 失败和检查结果，不误报已可用。
- **Given** DNS 成功但证书无效，**When** 运行 SSL 检查，**Then** Platform 单独显示 SSL 失败。

### 中英文

- **Given** 用户选择中文，**When** 刷新 Platform 或租户后台，**Then** 导航、页面标题、按钮、表单和提示显示中文。
- **Given** 用户重新登录或换设备，**When** 加载后台，**Then** 使用该用户上次保存的语言。
- **Given** 中文词典缺少某个键，**When** 渲染页面，**Then** 回退英文且完整性检查报告缺失键。
- **Given** storefront 顾客语言为中文，**When** 操作员把后台切换英文，**Then** storefront 和 checkout 顾客语言不被改变。

### 验证命令与真实验收

实施阶段至少运行：

```sh
pnpm modules:check
pnpm db:generate
pnpm typecheck
pnpm test
pnpm --filter @shopnex/admin-ui build
pnpm --filter @shopnex/platform-ui build
```

以上命令只能证明代码、模块和构建层面的结果。主域名、通配符 DNS、SSL、跨域登录、店铺 Host 解析和代入流程必须使用真实运行服务和浏览器会话验收，不能用静态页面、mock 或仅有 HTTP 200 代替。

## 16. 风险、依赖和待补充项

| 项目 | 影响 | 处理方式 |
|---|---|---|
| 主域名 DNS 服务商未知 | 无法确定自动写 DNS 的接口 | P0 只做 TXT/通配符检查；确定服务商后再做 P1 自动化 |
| 通配符证书由部署平台负责 | Platform 不能独立签发证书 | 展示检查结果，保留部署配置作为证据 |
| 两应用共享认证 Cookie | 影响跨子域登录和回跳 | 实施前锁定生产域名、Cookie Domain、SameSite、Secure 和回调白名单 |
| 现有 `ROOT_DOMAIN` 使用环境变量 | 与数据库主域名配置存在迁移冲突 | 迁移时初始化数据库配置，运行时以数据库为准 |
| 旧店铺 slug 可能不符合二级域名规则 | 可能无法直接回填 | 迁移报告列出冲突并生成可审阅的唯一 subdomain |
| 管理员邮件能力未作为依赖 | 临时密码不能默认通过邮件发送 | P0 只在创建结果页显示一次临时密码 |
| 旧 Platform 路径仍被书签使用 | 迁移后可能出现访问中断 | 发布阶段保留短期跳转并记录迁移完成状态 |

### 当前不阻塞实施的默认值

- 使用同一仓库的 `apps/platform-ui` 和现有 `apps/admin-ui`。
- 正式地址使用 `platform.example.com` 和 `admin.example.com`，本地使用独立端口。
- 一个租户可以有多个店铺，成员采用“租户成员 + 店铺授权”。
- 现有店铺全部迁移到一个默认租户，由 superadmin 指定默认租户负责人。
- 创建租户必须同时创建首店。
- 管理员账号临时密码只在创建结果中显示一次。
- 第一阶段不做计费和配额。
- Platform 主域名先做配置、TXT 验证、DNS/SSL 状态检查，不自动调用未知 DNS 服务商。

