# P2 技术设计规格：A/港股免费基本面与公告数据补齐 + 可选同花顺扶摇连接器预设

> **状态**：Stage 2 · 定稿（已闭环 Design Review 1/1 全部 6 项 BLOCKER、5 项 MISSING_TEST 与 4 项 SUGGESTION）
> **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
> **核心约束**：零新增第三方 npm 依赖、严格单向包依赖（`@anchor/shared` ← `@anchor/bridge` ← `@anchor/web`）、严格 SSRF/重定向/响应上限防线、凭证隔离与全链路脱敏、出 Bridge 严格白名单投影、前端零底层协议术语。

---

## 1. 背景与目标

当前 Anchor 已有免 Key 的 A/港股行情、双列复权 K 线、中文检索与主力资金流（`eastmoney_fund_flow`），但研究 A 股（`600519.SS` / `000001.SZ` / `835185.BJ`）和港股（`0700.HK`）时，基本面与官方公告仍高度依赖 `yahoo_profile`（A/港股财报字段稀疏）或可选的 `longport_*` / `sec_statements`（美股专属）。

本设计分两部分补齐能力：
1. **免 Key A/港股基本面与公告工具（2 个高内聚内置 MCP 工具）**：
   - `cn_hk_fundamentals`（`source: "eastmoney:fundamentals"`）：提供 A 股（沪/深/京）多期核心财务指标 + 可选业绩预告，以及港股多期核心财务指标（严格分离未验证财报币种与 HKD 估值币种）。
   - `cn_hk_announcements`（`source: "eastmoney:announcements"`）：提供 A 股（沪/深/创业板/北交所）与港股官方公告列表元数据（显式标注 `full_text_unavailable`）。
2. **可选「同花顺扶摇」连接器预设模板（`fuyao`）**：
   - 泛化 `PassthroughMcpProxy` 的 Streamable HTTP 连接能力以支持自定义 Header（`X-api-key`）、自定义 `providerLabel` 与受控同域官方端点白名单（`https://fuyao.aicubes.cn/mcp/...`）。
   - 在 `~/.anchor/credentials.json` 持久化配置，接入 `credential-redaction.ts` 与 `GET/PUT /api/datasources`，并在设置页「连接器」新增「同花顺扶摇」卡片与独立保存的折叠配置面板。

---

## 2. 架构与安全不变量对齐（Anchor AGENTS.md）

1. **包依赖边界**：
   - `packages/shared`：仅新增 Zod schema（`fuyaoRuntimeSchema` / `datasourceConfigSchema.fuyao` / `updateDatasourcesRequestSchema.fuyao`），不引入任何 I/O。
   - `apps/bridge`：独占所有外部 HTTP 请求、凭证读写、Streamable HTTP 代理与 `evidence-view.ts` 白名单投影。
   - `apps/web`：仅消费 `@anchor/shared` 类型与 Bridge REST/WS 投影数据。
2. **零新增 npm 依赖**：所有东财 HTTP 请求复用 `safe-fetch.ts` + `rate-limiter.ts`；扶摇代理复用已有 `@modelcontextprotocol/sdk` 的 `StreamableHTTPClientTransport`。
3. **SSRF、路径遍历、Header 注入与重定向防线**：
   - 东财新增域名仅放行 `datacenter-web.eastmoney.com` 与 `np-anotice-stock.eastmoney.com`，强制 `https:`、默认端口、无内嵌凭证、`redirect: "error"`、8s 超时、4 MiB 上限，共享 `eastmoney` 1000ms 串行限流队列。
   - 同花顺扶摇 `validateFuyaoEndpointUrl(rawUrl: string): URL` 严格校验：
     - 拒绝 `rawUrl` 含 `\0`、任意 ASCII 控制字符（`[\x00-\x1f\x7f]`）或空白字符（`\s`），且长度 `<= 256`；
     - `parsed.protocol === "https:"`；
     - `parsed.hostname.toLowerCase() === "fuyao.aicubes.cn"`（注意：`rawUrl` 经 `new URL` 后若为 `fuyao.aicubes.cn.` 末尾带点，`parsed.hostname` 仍含 `.` 会被精确相等拦截）；
     - `parsed.port === ""`、`parsed.username === ""`、`parsed.password === ""`、`parsed.search === ""`、`parsed.hash === ""`；
     - `parsed.pathname` 严格匹配 `/^\/mcp\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/` 且 `parsed.pathname.length <= 128`（彻底阻断 `%2e%2e`、`.`、`..`、`\\`、空段、`//` 与空后缀 `/mcp/`）；
     - 底层 `fetch` 强制 `redirect: "error"` 且逐次断言 `new URL(url).href === endpoint.href`。
   - 同花顺扶摇 `apiKey` 严格校验可见 ASCII `/^[\x21-\x7e]{1,512}$/`（拒绝 `\r`、`\n`、空白与控制字符，杜绝 HTTP Header 注入）。
4. **凭证隔离与交叉脱敏**：
   - 扶摇 `apiKey` 仅落盘 `~/.anchor/credentials.json`（`0600` 原子写入），加入 `credentialValues()` 参与全链路脱敏；
   - `http-ws-server.ts` 更新配置时，**无条件**对 `longport` 与 `fuyao` 同时调用 `rememberCredentials(updated)`，确保任一代理报错/落库都能脱敏双方所有已知密钥；
   - Bridge 启动时（`apps/bridge/src/index.ts`）同时执行 `void longport.refresh()` 与 `void fuyao.refresh()` 自动恢复已启用连接；
   - `GET /api/datasources` 仅返回 `configured` 与 `masked: "****"`，永不回传明文；严禁注入 ACP 子进程环境变量或落入 `event_log` / `evidence_records`。
5. **只读工具纵深物理隔离与权限边界**：
   - 扶摇连接器前缀固定 `ths_fuyao_`，在 `tools/list` 与 `tools/call` 双阶段执行**只读语义 + 写操作词根黑名单双重纵深防御**：
     - 字符集与长度校验：仅允许 `/^[a-zA-Z0-9_-]{1,64}$/`；
     - 危险写/交易/资金/变更词根黑名单（同时检查全小写子串与按 `_`/`-`/驼峰拆分的词干）：
       `order`, `orders`, `trade`, `trading`, `buy`, `sell`, `entrust`, `weituo`, `xiadan`, `chedan`, `liquidate`, `redeem`, `subscribe`, `purchase`, `borrow`, `repay`, `transfer`, `withdraw`, `deposit`, `cancel`, `delete`, `remove`, `modify`, `update`, `create`, `place`, `submit`, `execute`, `rebalance`, `pay`, `send`, `write`, `close_position`, `open_position`, `set_`, `post_`, `put_`, `patch_`, `mutate`, `revoke`, `reset`, `upsert`, `swap`, `sign`；
     - 单连接器最多暴露 `MAX_FUYAO_TOOLS = 40` 个工具。
   - **Specialist 权限边界**：遵循 `server.ts` 的 `isToolAllowedForRun` 静态白名单设计，`ths_fuyao_*` 动态工具**仅主研究 Agent 可调用**（`run.specialistToolAllowlist === undefined`），不向任何 specialist 注入通配前缀。
   - **`ths_fuyao:*` 出站投影契约**：在 `evidence-view.ts` 中沿用 `longport:*` 非白名单工具的既有安全模式——保持 `rawPayload: null`，仅通过经脱敏/清洗的 `title`、`summary`、`asOf` 出站，严禁裸透传未知上游载荷。
6. **数据诚实与防串股不变量**：
   - A/港股财务指标统一按 `SECURITY_CODE` 过滤（兼容北交所历史 `.NQ` 后缀），请求构造使用 `URLSearchParams` 并断言 `/^\d{5,6}$/.test(normalized.baseCode)` 与合法整数范围；逐行强校验 `row.SECURITY_CODE === normalized.baseCode`，丢弃不匹配行。
   - **港股币种分离**：港股结果中 `reportingCurrency` 固定为 `null`，`valuationCurrency` 为 `"HKD"`，`forecasts` 固定为 `[]`，并在 `coverage.gaps` 强制包含 `"reporting_currency_unverified"` 与 `"forecast_not_supported_for_hk"`；A 股确认 `row.CURRENCY === "CNY"` 时输出 `reportingCurrency: "CNY"`，否则置 `null` 并记录 `"reporting_currency_unverified"`。
   - 公告仅返回元数据与受控官方链接，不抓取正文或 PDF，`coverage.gaps` 固定包含 `"full_text_unavailable"`。

---

## 3. 模块一：免 Key A/港股基本面与公告（Bridge）

### 3.1 `safe-fetch.ts` 与 `symbol-normalizer.ts` 扩展
- `apps/bridge/src/mcp/providers/safe-fetch.ts`：
  - `HOST_TO_THROTTLE_KEY` 新增：
    - `["datacenter-web.eastmoney.com", "eastmoney"]`
    - `["np-anotice-stock.eastmoney.com", "eastmoney"]`
- `apps/bridge/src/mcp/providers/symbol-normalizer.ts`：
  - `MarketEvidenceKind` 扩展为 `"quote" | "price_history" | "fund_flow" | "fundamentals" | "announcements"`。
  - `EVIDENCE_KIND_TITLE` 新增：`fundamentals: "Fundamentals"`, `announcements: "Announcements"`。
  - `expectedMarketUrl("eastmoney", symbol, kind)`：
    - `fundamentals`：
      - `a_share` → `https://data.eastmoney.com/bbsj/yjbb/${normalized.baseCode}.html`
      - `hk_equity` → `https://quote.eastmoney.com/hk/${normalized.baseCode}.html`
      - 其他市场 → **显式抛出 `DataSourceError`**（不落入 `us_equity` 等其他分支）。
    - `announcements`：
      - `a_share` / `hk_equity` → `https://data.eastmoney.com/notices/stock/${normalized.baseCode}.html`
      - 其他市场 → **显式抛出 `DataSourceError`**。

### 3.2 新增 Provider：`apps/bridge/src/mcp/providers/eastmoney-fundamentals.ts`
Export 常量与函数：
- `EASTMONEY_FUNDAMENTALS_SOURCE = "eastmoney:fundamentals"`
- `EASTMONEY_ANNOUNCEMENTS_SOURCE = "eastmoney:announcements"`
- `DEFAULT_FUNDAMENTALS_PERIODS = 6`（整数范围 `1..12`）
- `MAX_FORECAST_ITEMS = 6`
- `DEFAULT_ANNOUNCEMENTS_LIMIT = 10`（整数范围 `1..20`，`page` 整数范围 `1..5`）

#### (A) `fetchEastmoneyFundamentals(options)`
- **入参**：`{ ticker: string; periods?: number; includeForecast?: boolean; fetchImpl?; rateLimiter?; minIntervalMs?; timeoutMs?; signal?; now? }`
- **前置校验**：仅支持 `a_share` / `hk_equity`，断言 `/^\d{5,6}$/.test(normalized.baseCode)` 与 `periods` 整数范围；否则抛 `DataSourceError`。
- **上游请求**（全部通过 `URLSearchParams` 构造）：
  1. A 股主要财务指标：`reportName=RPT_F10_FINANCE_MAINFINADATA`，`filter=(SECURITY_CODE="<baseCode>")`，`pageSize=<periods>`，`sortTypes=-1`，`sortColumns=REPORT_DATE`。
  2. A 股业绩预告（`market === "a_share" && includeForecast !== false` 时追加；失败或空结果不影响主指标，仅在 `coverage.gaps` 记录 `"forecast_unavailable"` 或 `"forecast_empty"`）：`reportName=RPT_PUBLIC_OP_NEWPREDICT`，`filter=(SECURITY_CODE="<baseCode>")`，`pageSize=6`，`sortTypes=-1`，`sortColumns=REPORT_DATE`。
  3. 港股主要财务指标：`reportName=RPT_HKF10_FN_MAININDICATOR`，`filter=(SECURITY_CODE="<baseCode>")`，`pageSize=<periods>`，`sortTypes=-1`，`sortColumns=REPORT_DATE`。
- **响应校验**：拦截 HTML/空响应/非 JSON；`code === 9201` 视为空结果（`coverage.empty = true`、`gaps` 含 `"empty_result"`）；其他非 0 `code` 抛 `DataSourceError`；逐行校验 `SECURITY_CODE === normalized.baseCode` 与合法自然日 `YYYY-MM-DD`。
- **自由文本清洗**：所有字符串字段（`name <= 64`、`reportType <= 32`、`metricName <= 48`、`forecastType <= 24`、`summary <= 240`）统一剔除 ASCII 控制字符与 BiDi 控制字符（`[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]`）并移除 `<` / `>` 后截断。
- **白名单输出结构（`EastmoneyFundamentalsResult`）**：
  - `provider: "eastmoney"`, `market: "a_share" | "hk_equity"`, `ticker`, `securityCode`, `name`, `reportingCurrency: "CNY" | null`, `valuationCurrency: "CNY" | "HKD"`, `periods[]`（标准化 26 个有限数/null 指标 + `reportDate`/`reportType`/`noticeDate`）, `forecasts[]`（A 股最多 6 条，港股恒为 `[]`）, `asOf`, `sourceUrl`, `coverage`（`source`, `requestedPeriods`, `returnedPeriods`, `returnedForecasts`, `droppedMalformedRows`, `empty`, `gaps[]`）。
  - `gaps` 枚举白名单：`reporting_currency_unverified | forecast_not_supported_for_hk | forecast_unavailable | forecast_empty | empty_result | all_rows_malformed`。

#### (B) `fetchEastmoneyAnnouncements(options)`
- **入参**：`{ ticker: string; limit?: number; page?: number; category?: AnnouncementCategory; fetchImpl?; rateLimiter?; minIntervalMs?; timeoutMs?; signal?; now? }`
  - `category`：`"all" | "financial_report" | "major_event" | "financing"` → `f_node`: `"0" | "1" | "5" | "2"`（港股统一传 `"0"`，非 `"all"` 时记录 `"category_filter_ignored_for_hk"`）。
- **上游请求**（通过 `URLSearchParams` 构造）：
  - A 股：`ann_type=SHA,CYB,SZA,BJA`，`stock_list=<baseCode>`；
  - 港股：`ann_type=H`，`stock_list=<baseCode>`；
- **单条公告校验**：
  - `artCode` 必须匹配 `/^AN[A-Za-z0-9]{10,32}$/`；
  - `title` 清洗控制字符/BiDi/`<`/`>` 后非空且 `<= 200`；
  - `noticeDate` 为合法 `YYYY-MM-DD`；
  - `publishedAt` 若存在须通过合法日期时间校验（`YYYY-MM-DD HH:mm:ss` 且合法自然日与 `00:00:00..23:59:59`），否则置 `null`；
  - `categories` 最多 5 项，每项清洗后 `<= 40`；
  - `url` 固定构造为 `https://data.eastmoney.com/notices/detail/${securityCode}/${artCode}.html`。
- **`coverage.gaps` 枚举白名单**：`full_text_unavailable`（必含）`| empty_result | all_rows_malformed | category_filter_ignored_for_hk`。

### 3.3 MCP 工具注册与 `evidence-view.ts` 加固投影
- `apps/bridge/src/mcp/server.ts`：
  - 注册 `cn_hk_fundamentals` 与 `cn_hk_announcements`，加入 `DEDUP_CACHEABLE_TOOLS` 与 `BuiltinDataProviders` 可选注入接口。
  - 空结果或上游错误走 `recordDataGap`；有效结果走 `recordAndFormatDataTool`。
- `apps/bridge/src/server/evidence-view.ts`：
  - `publicUrl()` 新增受控路径放行：
    - `data.eastmoney.com`：`/^\/bbsj\/yjbb\/\d{6}\.html$/`、`/^\/notices\/stock\/(?:\d{5}|\d{6})\.html$/`、`/^\/notices\/detail\/(?:\d{5}|\d{6})\/AN[A-Za-z0-9]{10,32}\.html$/`
  - 新增严格文本清洗辅助函数（拒绝/剥离 `<`、`>`、`\p{Cc}`、BiDi 控制字符）与以下两个投影函数：
    - `eastmoneyFundamentalsView(rawPayload)`：
      - 校验 `provider === "eastmoney"`、`market`、`ticker`（`FUND_FLOW_TICKER_RE`）、`securityCode` 与 `ticker` 一致性（A 股 6 位 / 港股 5 位前导补零一致）；
      - 跨字段 URL 校验：`sourceUrl` 必须精确等于 `a_share` → `https://data.eastmoney.com/bbsj/yjbb/${securityCode}.html` 或 `hk_equity` → `https://quote.eastmoney.com/hk/${securityCode}.html`；
      - 港股强制 `reportingCurrency === null`、`valuationCurrency === "HKD"`、`forecasts` 强制为 `[]`、`coverage.gaps` 强制包含 `"reporting_currency_unverified"`；
      - 截断 `periods <= 12`、`forecasts <= 6`，剔除一切非白名单字段。
    - `eastmoneyAnnouncementsView(rawPayload)`：
      - 校验 `provider === "eastmoney"`、`market`、`ticker`、`securityCode` 与 `ticker` 一致性；
      - 跨字段 URL 校验：`sourceUrl` 精确等于 `https://data.eastmoney.com/notices/stock/${securityCode}.html`；每条 `item.url` 必须精确等于 `https://data.eastmoney.com/notices/detail/${securityCode}/${item.artCode}.html`（不匹配即丢弃该条）；
      - 校验 `noticeDate` 合法日期、`publishedAt` 合法日期时间（非法置 `null`）、自由文本清洗与长度截断、`items <= 20`、`coverage.gaps` 强制包含 `"full_text_unavailable"`。
  - `ths_fuyao:*` 保持 `rawPayload: null`（不新增裸透传分支），与 `longport:*` 保持一致。
- `apps/bridge/src/mcp/providers/market-router.ts`：
  - 更新 `FREE_MARKET_SOURCE_DESCRIPTORS` 中 `eastmoney` 的 `capabilities` 与 `description`。

---

## 4. 模块二：可选「同花顺扶摇」连接器预设模板

### 4.1 预设与安全校验（`apps/bridge/src/config/mcp-presets.ts`）
- 导出常量：`FUYAO_DEFAULT_ENDPOINT_URL = "https://fuyao.aicubes.cn/mcp/a-share"`、`FUYAO_ALLOWED_HOST = "fuyao.aicubes.cn"`、`FUYAO_TOOL_PREFIX = "ths_fuyao_"`、`MAX_FUYAO_TOOLS = 40`。
- 导出 `validateFuyaoEndpointUrl(rawUrl: string): URL`、`validateFuyaoApiKey(rawKey: string): string`、`isFuyaoToolAllowed(toolName: string): boolean`（按第 2 节安全规则实现）。

### 4.2 凭证存储与共享契约
- `packages/shared/src/api.ts`：
  - 新增 `fuyaoRuntimeSchema`（`state: "disabled" | "unconfigured" | "connecting" | "ready" | "unauthorized" | "unavailable"`, `reachable`, `tools`, `guidance`）。
  - `datasourceConfigSchema` 增加可选 `fuyao`；`updateDatasourcesRequestSchema` 增加可选 `fuyao`（`enabled?`, `endpointUrl?`, `apiKey?`）。
- `apps/bridge/src/config/credentials.ts`：
  - `StoredCredentials` 新增 `fuyao?: { enabled?: boolean; endpointUrl?: string; apiKey?: string }`。
  - `parseStoredCredentials` / `save` / `updateFromRequest` 统一调用 `validateFuyaoEndpointUrl` 与 `validateFuyaoApiKey`。
  - `credentialValues()` 包含 `creds.fuyao?.apiKey`。
  - `getMaskedDatasourceConfig()` 返回脱敏后的 `fuyao` 配置。

### 4.3 Streamable HTTP 代理与 `FuyaoLifecycle`
- `apps/bridge/src/mcp/passthrough-proxy.ts`：
  - 新增 `PassthroughMcpProxy.connectStreamableHttp(options)`，支持 `endpointUrl`、`headers`、`providerLabel`（替换全部硬编码 `"Longbridge"` 报错文案，如 `"Unexpected ${providerLabel} endpoint"`、`"${providerLabel} authorization denied"`、`"${providerLabel} configuration changed"`）、`prefix`、`isToolAllowed`、`sourceNamespace`、`maxTools`、`secrets`、`fetch`、`signal`、`onConnectionFailure`。
  - `PassthroughMcpProxy` 构造函数接收 `providerLabel?: string` 与 `maxTools?: number`，在 `listAllowedTools()` 截断至 `maxTools` 并在 `callTool()` 同步强制校验 `catalog` 成员与 `isToolAllowed`。
  - `connectHosted()` 委托调用 `connectStreamableHttp()`（`providerLabel: "Longbridge"`），保持 Longbridge 100% 兼容。
- 新建 `apps/bridge/src/mcp/fuyao-lifecycle.ts`：
  - 提供 `activeProxy`、`status`、`endpointUrl`、`rememberCredentials()`、`refresh()`、`listTools()`、`close()`。
  - 代际防复活（`generation` + `AbortController`），401/403 收敛为 `unauthorized` 并给中文指引，连接成功后暴露 `ths_fuyao_*` 只读工具。
- 接线：
  - `apps/bridge/src/index.ts`：实例化 `fuyao = new FuyaoLifecycle(credentialsStore, repository, options.fuyaoFetch)`，传入 `AnchorMcpHttpServer` 与 `AnchorHttpWsServer`，启动后立即执行 `void fuyao.refresh()`，在 `close()` 中调用 `await fuyao.close()`。
  - `apps/bridge/src/mcp/server.ts`：在 `ListToolsRequestSchema` 与 `handlePassthroughOrUnknown` 两处同步接入 `this.options.fuyao`（调用 `fuyao.listTools()` 与 `fuyao.activeProxy`），且仅当 `isToolAllowedForRun` 放行（主研究 Agent）时暴露/转发。
  - `apps/bridge/src/server/http-ws-server.ts`：`datasourceConfig()` 注入 `fuyao.status`；`handleUpdateDatasources()` 无条件调用 `longport?.rememberCredentials(updated)` 与 `fuyao?.rememberCredentials(updated)`，并按需刷新 `longport` / `fuyao`。

---

## 5. 模块三：Prompt/Skill 引导与前端人话化展示

### 5.1 Agent 引导（Bridge）
- `apps/bridge/src/agents/prompts.ts`：明确 A/港股优先调用 `cn_hk_fundamentals` 与 `cn_hk_announcements`（已连接 `ths_fuyao_*` 可补充官方三表与深度公告解读），不要仅依赖 `yahoo_profile` 落空；提示港股财报币种未验证与公告无正文限制；Plan 禁用词补充 `cn_hk_fundamentals`、`cn_hk_announcements`、`ths_fuyao_*`。
- `apps/bridge/src/agents/specialists.ts`：
  - `equity` 专家 `recommendedTools` 与说明新增 `cn_hk_fundamentals` 与 `cn_hk_announcements`；
  - `risk` 专家 `recommendedTools` 与说明新增 `cn_hk_announcements`（用于排查重大风险/监管/诉讼公告）。
- `apps/bridge/src/skills/catalog.ts`：在 `company-snapshot`、`earnings-preview`、`full-analysis` 等技能 `recommendedTools` 与 SOP 正文加入 `cn_hk_fundamentals` 与 `cn_hk_announcements`。

### 5.2 前端展示与设置页（Web）
- `apps/web/src/components/CitationReference.vue`：新增 `eastmoney:fundamentals` / `eastmoney:announcements` / `ths_fuyao` / `cn_hk_fundamentals` / `cn_hk_announcements` 中文映射及 `ths_fuyao:` / `ths_fuyao_` 前缀映射。
- `apps/web/src/components/StageTimeline.vue`：新增 `cn_hk_fundamentals` / `cn_hk_announcements` 中文动作文案、`eastmoney:fundamentals` / `eastmoney:announcements` 来源组名及 `ths_fuyao_` 前缀兜底 `"同花顺扶摇只读查询"`。
- `apps/web/src/components/SettingsPage.vue`：
  - 在「连接器」网格新增 `data-testid="datasource-fuyao-section"`「同花顺扶摇」卡片（A 股官方三表与公告解读）；
  - 独立配置表单与独立保存逻辑（与 Longbridge 解耦，修改扶摇不误触或阻断 Longbridge）：含启用开关、官方服务地址输入框（默认 `https://fuyao.aicubes.cn/mcp/a-share`，前端预校验同域 `/mcp/` 前缀）、**同花顺扶摇 API Key** 密码输入框（卡片及表单内零 `MCP` / `X-api-key` / `Streamable HTTP` 协议黑话），保存后立即清空明文输入框并展示 `runtime.guidance`。
