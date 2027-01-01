# AGENTS.md — Anchor 研发规范与架构不变量

本文档是 **Anchor** 仓库的唯一工程规范来源。任何人类工程师或 Coding Agent 在编写、重构、评审代码前，必须严格遵守以下架构红线、编码标准、安全不变量与验证门禁。

正式设计基线见：[docs/designs/acp-financial-workbench-design.md](./docs/designs/acp-financial-workbench-design.md)。

---

## 1. 架构红线（Architecture Invariants）

1. **严格单向包依赖（Monorepo DAG）**
   * `packages/shared`（`@anchor/shared`）：仅允许依赖 `zod`，**严禁**引入任何 HTTP/SQLite/Vue/Node I/O 或框架依赖。
   * `apps/bridge`（`@anchor/bridge`）：唯一拥有 SQLite 连接、ACP 子进程生命周期、外部 MCP 连接/子进程与本地凭证读取权限的包。
   * `apps/web`（`@anchor/web`）：纯前端包，仅允许依赖 `@anchor/shared` 与前端渲染/UI 库；**严禁**导入 `@anchor/bridge`、`better-sqlite3` 或任何后端路径（由 `biome.json` 的 `noRestrictedImports` 强制拦截）。
2. **单一 MCP 端点与薄透传代理原则**
   * Bridge **只能**向 ACP Agent 注入 1 个本地 MCP 端点（`/mcp/<128-bit-run-id>` 或其 `stdio-shim`）；不得注入外部券商 MCP（如 `longport-mcp`）。Codex 通过进程级配置注入，不重复发送 `session/new` descriptor。用户自配服务不属于 Bridge 的控制边界。
   * 外部可选 MCP 统一走**薄透传代理（Thin Passthrough Proxy）**：不做跨源业务 Schema 统一清洗，只负责 `tools/list` 白名单物理过滤、凭证隔离、`tools/call` 自动哈希落库 SQLite 铸造 `ev_<8hex>`、响应截断（<= 12 KB）与失败自动写入 `DataGapRecord`。
   * **禁止**新增让 LLM 手动搬运原始数据的 `record_evidence` / `record_data_gap` 工具。
3. **MCP SDK 底层注册模式（Pre-Zod 引用解析）**
   * 所有需要支持 `{"ref":"ev_<8hex>","path":"..."}` 按引用传参的量化计算工具，必须使用 `@modelcontextprotocol/sdk` **底层 `Server` API**（`ListToolsRequestSchema` / `CallToolRequestSchema`），在 `CallToolRequestSchema` 入口先执行 `resolveReferences` 再进行 Zod 校验，禁止使用会在 handler 之前执行 Zod 校验的高阶 `McpServer.registerTool()`。
4. **单温会话 + SQLite 账本检查点**
   * Phase 1 每次研究使用 1 个温 ACP 会话，不引入多 Stage 状态机；SQLite `evidence_records` 即为天然细粒度检查点。
   * 数据库驱动锁定为 `better-sqlite3`，必须开启 `PRAGMA journal_mode = WAL`、`PRAGMA busy_timeout = 5000`、`PRAGMA foreign_keys = ON`。
   * **SQLite v6 `AWAITING_CLARIFICATION` 澄清状态机**：`research_sessions.status` 与 `session_turns.status` 支持 `AWAITING_CLARIFICATION`，`clarification_sets` 表支持 `('created','pending','answered','cancelled')` 与 `answers_json` 持久化（v2–v5 无损迁移至 `user_version = 6` 后执行 `PRAGMA foreign_key_check`）。主研究调用 `ask_user` 后，先原子清理运行态并落库 `AWAITING_CLARIFICATION` 再广播 `question.asked` 与 `session.state`（跳过报告门禁与 `run.failed`）；Bridge 重启保留未过期澄清，过期或取消自动收敛为 `INTERRUPTED`；提交答案前预校验引擎可用性并阻断并发 `startTurn`/`resumeRun`（HTTP 409），续跑强制 `allowClarification: false` 并保留原 `approvedPlanTurnId` 与 `requestedConfig`。
   * **SQLite v7 个人投研资产库（`theses`）**：`SCHEMA_USER_VERSION = 7` 新增 `theses` 表及 `(status, updated_at DESC)`、`(symbol, status, updated_at DESC)` 索引（v6 无损幂等建表后升至 `user_version = 7` 并执行 `PRAGMA foreign_key_check`）；外键 `source_session_id` / `source_turn_id` 采用 `ON DELETE SET NULL` 并在写入时对孤儿或跨会话引用自动置空；`/api/theses` 与 `/api/theses/:id` 完整受回环 Cookie 鉴权、同源 `Origin` CSRF 防护、`Cache-Control: no-store` 与 Zod 严格校验约束，前端「当时 vs 现在」涨跌幅严格遵循同币种隔离。
5. **前端双平面渲染与状态管理**
   * `apps/web` 技术栈锁定为 **Vue 3 (`<script setup lang="ts">`) + Vite + Tailwind CSS + shadcn-vue**，状态管理使用纯 Vue Composition API 单例 Composable（`ref`/`reactive`），**禁止引入 Pinia**。
   * UI 进度时间线、工具状态与 Citation Drawer 必须由 `WorkbenchEvent` 结构化状态面驱动，**严禁**通过正则解析原始 ACP 聊天文本推断进度。独立 MCP 调用 ID 用于实时/回放去重，旧事件无 ID 时不得冒称精确调用次数；本轮新增证据以全 session 首次记录及既往冻结快照去重，跨轮同 ID 幂等取数计为复用。
6. **研究配置与报告门禁**
   * 默认仅启用 Codex，`agy` 需显式开启；新研究、追问、恢复及专家启动统一执行服务端启用门禁。模型与强度来自实际 ACP catalog，每轮配置需回读确认，禁止静默降级或以请求值冒充实际值。
   * 最终正文只取唯一完整的 `<anchor-final>` 边界段；Auto 必须正常结束、非空且直接引用至少一条真实 `data`、零缺失引用方可保存成功快照。Plan 可无引用，但不得有缺失引用，不得标作有效研究。失败不得覆盖既有成功快照。 Auto 主研究员每轮必须在正文同一最终消息中紧接唯一完整的 `<anchor-overview>` JSON 边界段（version:1），按证据填充四模块，证据不足允许省略模块或仅输出 version；服务端成功快照仍可选保存 researchOverview（四模块严格 Zod，数值有限，百分点与单位显式）；仅允许正文审计且同 session 冻结的引用（含 prior-turn），data_gap 仅说明缺失，非法可选 DTO 回退 Markdown。行情 marketSnapshots 由受控 Yahoo 数据证据投影，响应 ticker、请求标题和来源 URL 一致且币种、截止时间有效，必须有 provider 显式 marketTimeKnown/marketSymbolKnown=true（旧记录缺标记不生成结构化行情或行情指标），日线最多一年且唯一有序；通用 rawPayload 预览仍限 30 项。旧 SQLite/REST/WS bundle 可缺可选字段。 quant:risk 的风险计算仅在服务端记录实际使用的日期/收盘价来自同一证据（整对象或同路径切片）且该证据匹配已审计冻结历史行情时，才标为历史行情计算；普通 inputEvidenceIds 或旧记录缺少价格溯源均不足以确认。 结构化分析中的 quant:risk depth_pct 与 quant:indicators RSI 必须匹配对应计算原值、单位及证据 asOf；RSI 安全投影仅保留经校验的指标周期、列名、latest.value 与 latest.date，保留观测日期和原数值精度。无可展示模块时默认显示 Markdown，已审计冻结行情仍可展示。

7. **行情研究价格基准**：Yahoo 历史顶层 OHLCV 保留 provider_close 口径及原图表用途；独立 adjusted 对象仅使用 Yahoo adjclose，OHLC 采用同一复权因子，缺价为 null。交易日期按有效交易所时区转换；未知时区仅允许 UTC 原始行情回退，研究不能确认。以不晚于请求时间的 Yahoo regularMarketTime 的交易所日期为研究截止日；截止日须有与该日对应的交易时段且供应商时间达到收盘才能确认完成，跨请求日期的陈旧盘中观测继续排除，时段不匹配时保守判为未知；按后续观测判断暂定/最终状态，未完成或无法确认的最新观测排除出 adjusted。coverage.complete 固定 null，明确区分已观察缺价和可能缺失工作日（含休市）；加密货币按自然日识别缺口。日线证券 252、加密货币 365，5d 分别 50.4/73，周/月/季度 52/12/4。量化收益、风险、技术指标采用 adjusted 整对象或相同证据、基准和切片的列引用；风险/组合/优化拒绝明确非日线、频次/币种冲突、收益率水平误作价格及已知复权缺值；多个已确认价格序列在共同窗口观测日不一致时拒绝收益/风险计算；组合先校验持仓自身窗口，再校验其交集与 benchmark 的比较窗口。引用解析递归拒绝 __proto__、constructor、prototype 危险键及非 JSON 记录原型，解析记录仅复制自有字段并使用无原型对象，证据内嵌引用保持字面数据。Yahoo 价格引用仅接受已验证整对象或同基准同单次切片的列，不接受链式切片、单点引用拼接或语义不明的计算派生。quant_series 对齐列保留原始价格证据、频次、币种、类型、逐日状态及窗口内部删点标志；下游仅接受配对 dates/columns[N]（同单次切片），含内部删点时拒绝收益/风险。旧/手工输入仍可计算，priceInputs 标记基准 unknown，引用日期的情景计算不获得价格溯源。priceInputs 由服务端生成，标记证据、基准、频次、币种、观测数、覆盖未知与末日状态；复权确认源自 native Yahoo data 记录或其可验证对齐列。冻结行情可选 adjustedSeries（逐日状态及 null 缺价，最多 367 点）与 marketDate；原 provider_close 图表独立展示，历史风险确认必须与冻结复权序列及计算窗口匹配。旧报告兼容。

8. **SEC 多期财报**：sec_statements 复用 SEC 公共 JSON 请求、CIK 映射、UA 与限频。校验 Company Facts 与 submissions 的 CIK 及 accession/form/filed/reportDate；按实际财期与申报归属，不用比较事实的 fy/fp 重标历史期间。年度/独立季各最多三期，独占期末游标；覆盖仅 submissions.recent，标准 US GAAP，未确认期界、币种、修订或科目返回 null。同财年连续累计、同 tag 和 unit 且修订可确认方可差分，Q4 为全年减前三季累计；独立季须与可用累计及前期值、最新修订相容；EPS、加权股份、比率与存量禁止差分。现金 Capex 为真实付款；完整债务需短长债和融资租赁的无重叠、同申报口径，排除经营租赁，分类合计不得低于已知不重叠明细下界；区分无明细与已申报但值、币种或存量口径歧义，后者记录 ambiguousDebtFields 并拒绝派生债务；仅完整债务与同申报现金等价物可求 netDebt。全空目标页落 data_gap 并保留 nextAfter，游标耗尽成功返回空页且无 data 证据，部分页保留有效科目与 null；逐项原值及来源随证据落库；公共证据投影限制字段、值、来源 URL、请求标的与 CIK，派生债务依据通过投影的独立科目重新分类、复算并校验完整来源，一致保留日期、单位、派生方法与出处。旧工具及历史报告保持兼容。
8. **Yahoo 公司画像与分析师预期**：yahoo_profile / yahoo_estimates 使用独立 CookieJar、固定 quoteSummary 模块及 15 秒取消截止。必须核验 price.symbol 与请求标的一致；保留模块币种、供应商财期、GAAP/non-GAAP、相对月份及原始有限数值，比例为 fraction（debtToEquity 为百分比）。asOf/collectedAt 为采集时点，observedAt 未知，quoteMarketTime 仅为报价观测。未知字段、无覆盖及格式异常均明示；显式零分析师覆盖清除同组冲突共识（含 EPS 趋势/修正），保留零计数和缺口。预测财期需通过采集日时效、同类相邻财期唯一性和时序校验，允许已结束待发布财期；季与财年可同日。无日历日期的有效共识及仅含资产/收益率的 ETF 仍保留，明确未知币种、财期及单位。部分取数保留 data 及关联 data_gap，缺值不填零。全量有界结构化 payload 落库，12KB 预览与 get_evidence 召回；冻结及事件投影仅通过身份、规范 Yahoo URL、日期、数值和枚举白名单，供应商自由文本仅供研究 MCP 读取。
9. **证据 DCF**：quant_dcf 证据模式要求同 session 原生 sec:statements data 类型的年度 cash_flow 与 balance_sheet 整条 ref，加显式 period_end；核验 CIK、实际财期、币种、申报及修订相容性，拒绝组合路径、手工报表与无效来源。FCFF=CFO−abs(现金 Capex)+税后经营利息，只有同申报 US GAAP InterestPaidNet 可自动确认（DQC 0065），无证据须显式分类/利息假设或提供 base/flows；融资分类加回0、税率[0,100]。完整净债务才自动使用，不补缺值；base/flows、net_debt 显式覆盖标假设。市场权重/股数使用同币种有时点的显式假设或可信同标的 Yahoo marketCap；账面债务不自动冒充 WACC 市值。保存 dcfInputs 原值、实际使用参数、假设、证据路径和来源，公共投影仅白名单，旧数值模式兼容。
10. **Yahoo 公司画像与分析师预期**：yahoo_profile / yahoo_estimates 使用独立 CookieJar、固定 quoteSummary 模块及 15 秒取消截止。必须核验 price.symbol 与请求标的一致；保留模块币种、供应商财期、GAAP/non-GAAP、相对月份及原始有限数值，比例为 fraction（debtToEquity 为百分比）。asOf/collectedAt 为采集时点，observedAt 未知，quoteMarketTime 仅为报价观测。未知字段、无覆盖及格式异常均明示；显式零分析师覆盖清除同组冲突共识（含 EPS 趋势/修正），保留零计数和缺口。预测财期需通过采集日时效、同类相邻财期唯一性和时序校验，允许已结束待发布财期；季与财年可同日。无日历日期的有效共识及仅含资产/收益率的 ETF 仍保留，明确未知币种、财期及单位。部分取数保留 data 及关联 data_gap，缺值不填零。全量有界结构化 payload 落库，12KB 预览与 get_evidence 召回；冻结及事件投影仅通过身份、规范 Yahoo URL、日期、数值和枚举白名单，供应商自由文本仅供研究 MCP 读取。
10. **证券检索、新闻和公司行动**：研究 MCP 的 yahoo_find_instrument、yahoo_news、yahoo_corporate_actions 复用 Yahoo 4.0.6 search/chart，自动落库并保持 12 KB 预览与同 session 引用。搜索最多12标的，新闻最多20条、仅有界标题/发布者/供应商真实发布时间/相关标的和原始公开 Yahoo 文章链接（HTTPS、已知文章路径、无账号信息/端口/查询/片段），不得自动访问文章 URL；新闻原始 providerPublishTime 在 SDK Date 转换前严格校验完整 UTC 日期时间或合法 epoch seconds（含 raw 数值），非法自然日和仅日期等精度不足的值置 null 并标记 publication_time_unknown；全文、历史分页和情绪/影响结构化数据明确缺口。公司行动 UTC 起始含/结束不含、最多3660天、每类100项，真实事件时间及交易所日期独立，分红使用 chart 币种及 Yahoo 报告金额，支付日/原宣告金额未知；events.splits 为供应商价格调整事件（可能包含分拆等），保留 splits/splitRatio 路径及实际正比例，逐项 actionType=unverified，并标明 splitsBasis 与 adjustment_action_type_unverified 缺口。名称优先有效全名、其次有效简称，交易所显示名称无效回退代码；未知币种/非字符串或无效时区保留 null，覆盖未知，空结果或请求失败自动 data_gap。RP-01 adjusted 收益不重复计入分红。采集时间独立，asOfBasis 明示观测或采集口径。REST/WS/冻结重新验证白名单，同步重算新闻缺口、观测时间和公开 asOf，普通公司行动预览每类最多30项，旧记录兼容；上游错误只返回安全诊断。

9. **Yahoo 可比估值与持仓**：yahoo_comps 仅接受 3–8 个用户明确指定 peers，规范化后去重并排除目标（仍需至少 3 个）；最多 9 个独立 profile 请求，共享 15 秒截止。核验股权标的身份、已知一致报价/summaryDetail/financialData 币种；仅比较固定 provider 字段，拒绝非正/极端倍数及已知非正分母，不混用 forwardPE 来源。逐指标独立有效样本数、中位数、最小/最大、目标溢折价百分比和排除原因，财期及估值方法未知明示，零样本返回 null；目标不可用写 gap，有效目标与部分失败并存。yahoo_ownership 固定 price、institutionOwnership、fundOwnership、majorHoldersBreakdown、insiderTransactions，各列表最多 30 条，核验标的、行身份、日期、数值与单位；报告日期、内部人交易日期与采集/报价时点分离，汇总日期未知、持仓价值币种未知及非完整 13F/Form 4 历史均为缺口。自由文本（组织、内部人及交易描述）仅 MCP 原始证据可读；公开投影重验标的、来源、有限值及固定字段。
11. **免费宏观数据源（FRED 公共 CSV）与 Yahoo 市场视图安全投影**：
   * `macro_series` 在 BLS 与 Treasury 之外扩展 13 个免 Key 白名单 FRED 序列（`GDPC1`、`PAYEMS`、`ICSA`、`PCEPILFE`、`CPILFESL`、`T10YIE`、`T5YIE`、`DFF`、`SOFR`、`T10Y2Y`、`BAMLH0A0HYM2`、`BAMLC0A0CM`、`VIXCLS`），固定请求 `https://fred.stlouisfed.org/graph/fredgraph.csv?id=<ID>`、`redirect: "error"`、15 秒超时与 10 MiB 响应上限，过滤 `"."`/非有限值并按输出窗口记录 `missingPeriods`。本地磁盘 TTL 缓存目录为 `ANCHOR_MARKET_DATA_DIR/macro`（缺省 `~/.anchor/market-data/macro`，`NODE_ENV === "test"` 默认禁用），采用 `.tmp` + `rename` 原子写入（TTL：daily 6h / weekly 24h / monthly & quarterly 72h），损坏 JSON 降级为实时拉取。
   * `markets` 预设扩展至 7 组（新增 `vix_term_structure`、`cross_asset`、`commodities`、`global_indices`），其中 `vix_term_structure` 基于 `^VIX` 与 `^VIX3M` 计算 `termStructure`（`contango`/`backwardation`/`flat`/`unknown` 及 5 点曲线）。
   * 出 Bridge 的 `evidence-view.ts` 对 `macro:series` 核验 `seriesId` 对应的 `source`/`frequency`/`unit`、合法 UTC 日期与精确 FRED CSV URL；对 `yahoo:markets` 执行 `yahooMarketsView` 严格白名单投影（`sampleScope.kind` 限 `user_symbols`/7 组预设/`yahoo_screener:<safe>`、`rows` 上限 50、固定 `https://finance.yahoo.com/markets/` 及 `termStructure` 4 态校验），剔除所有未知自由文本。
12. **免费多市场数据源与零依赖受控 HTTP 路由**：
   * A/港股（腾讯 `qt.gtimg.cn`/`web.ifzq.gtimg.cn`、东方财富 `push2`/`push2his`/`searchapi`）、美股日线兜底（新浪 `stock.finance.sina.com.cn`）、加密货币现货（OKX V5 `www.okx.com`、Binance V3 `api.binance.com`）与 A/港股资金流（`eastmoney_fund_flow`）全部采用零新增第三方依赖的受控 `safe-fetch.ts`（HTTPS 域名白名单、`redirect: "error"`、`AbortSignal` 超时联动、4 MiB 响应上限、原生 `TextDecoder("gb18030")`）与全局共享 per-host 串行 `rate-limiter.ts`。
   * `market-router.ts` 按市场提供 `source: "auto"` 降级链与显式 `source` 指定（加密单源 3.5 秒超时快速降级 Yahoo）；`ParquetPriceStore` 按 `provider` 子目录隔离并同目录 `.tmp` 原子写入（仅 `yahoo` 只读兼容旧路径）。
   * 复权与币种不变量：腾讯/东财 K 线提供双列口径（不复权 `closes` + 后复权 `adjusted`）并排除盘中未收盘柱；新浪美股日线诚实标注 `priceBasis: "unadjusted"` 且 `price-inputs.ts` 禁止其进入复权收益/风险计算；OKX/Binance 如实标注 `currency: "USDT"` 且与 `USD` 严格隔离。`evidence-view.ts`、`market-snapshot.ts`、`research-overview.ts` 统一复用受控源集合与官方 HTTPS `publicUrl` 白名单投影。

---

## 2. 安全红线（Security Invariants — 不可妥协）

1. **实盘写操作物理隔离**：`longport-mcp` 等券商 MCP 的所有下单/撤单/资金写工具必须在 `tools/list` 阶段物理剔除且在 `tools/call` 阶段硬性拒绝；Phase 1 仅允许现有 14 项只读白名单与实际供应商 tools/list 的交集；直接调用也须通过交集校验。Bridge 启动、导入、配置保存刷新可选代理，禁用/更新立即撤销旧代理并清理连接，异步旧代际不可复活；连接及目录错误与内置数据工具隔离。配置状态、认证及实际目录分开返回，stdio 握手无法单独确认券商授权。上游目录、结果、异常、错误及所有落库载荷先脱敏已知凭证值和敏感授权字段；生产 stderr 只排空，发现配置元数据仅返回安全字段。Longbridge evidence.asOf 表示采集时间，供应商响应内观测时间保持原语义。
2. **凭证隔离**：Longbridge 凭证与 SEC `User-Agent` 仅存储于 `~/.anchor/credentials.json`（文件权限 `0600`），仅由 Bridge 对应数据源使用。Longbridge 官方在线模式固定 HTTPS https://mcp.longportapp.com/mcp，独立 OAuth access token 仅用于 Bearer HTTP 请求；兼容本机 stdio 模式仅向对应子进程注入既有三项凭证。禁止重定向或自动切换模式。**严禁**将任何密钥传给 ACP Agent 进程、写入 `event_log`/`evidence_records`/`report_snapshots`、或在 `GET /api/datasources` 返回明文。
3. **ACP 权限网关默认拒绝**：
   * `initialize` 必须声明零 `fs` / `terminal` 能力。
   * 所有 `session/request_permission` 回调走默认拒绝策略：仅放行发往本地 Anchor MCP 端点的只读工具调用，拒绝所有原生 `bash`/shell/文件写入请求并记录 `tool.denied` 事件。
   * **Codex Full Access 例外（用户授权）**：仅项目内置 `codex-acp` 主/子 runner 显式设置并确认 `agent-full-access`（`dangerFullAccess` + `never`），不支持则不发 prompt。原生命令、文件、网络不受 ACP 回调限制；临时目录不是 OS 沙箱，不能保证同用户秘密不可读。MCP 批准独立，仅批准进程级 `CODEX_CONFIG` 中完整受控的 `anchor` server，确认本次 run 工具目录可达。不得批准其他 server、放宽 Bridge 白名单/委派/限额或凭证过滤，不修改用户全局配置，不将 run URL 或凭证写入配置/日志。
   * **实测协议提示（`agy acp 1.5.32`）**：`agy acp` 发起 MCP 权限询问时，`toolCall.name === "call_mcp_tool"`，且 `toolCall.args` 包含 `ServerName` 与 `ToolName`，放行逻辑应精确校验 `ServerName`。
4. **回环鉴权与防劫持**：
   * `apps/bridge` 严禁绑定 `0.0.0.0`，只能监听 `127.0.0.1`。
   * 本机回环信任：普通首页通过同源 POST /auth/session 自动建立会话。必须校验精确回环 Host、必需同源 Origin，若有 Fetch Metadata 则仅允许 same-origin fetch（mode 为 cors 或 same-origin、dest 为 empty、无 Sec-Fetch-User）。返回 204/no-store，签发按 Bridge 端口命名的 HttpOnly; SameSite=Strict; Path=/ Cookie。保留一次性 Bootstrap 令牌兑换兼容。原生本机程序可构造正确请求头建立会话，外部网页不可借此获得授权。
   * REST 与 WebSocket 必须校验会话 Cookie + 严格 Host / Origin。GET/HEAD 可无 Origin，其他 HTTP 方法及 WS 必须有同源 Origin。Vite 开发代理只接受 127.0.0.1:5173 Host 及对应 Origin，校验后转换为配置的回环 Bridge Origin（ANCHOR_BRIDGE_PORT，默认 3847）。CLI 打开 Bridge 普通首页。
   * REST 仅对路由执行前的 Cookie 鉴权拒绝返回 401 + X-Anchor-Auth: session-required，客户端单飞建立会话，仅对该明确拒绝恢复并重试一次。WS 每次连接及重连前确认会话，按 lastSeq 回放。网络故障、超时和业务失败不得自动重放写操作。
   * 行情只读 REST（GET /api/market/search?q=…、GET /api/market/quote?symbol=…）沿用上述鉴权与 no-store，限制查询长度、字符、结果数，8 秒截止并取消上游请求；仅白名单投影公开标的、已确认币种及实际行情时间，失败返回统一数据源错误。其结果不进入研究账本或覆盖冻结报告。
   * Yahoo 正式研究使用独立客户端及 CookieJar；每个可取消的行情请求使用独立客户端及 CookieJar，避免共享 crumb 初始化 Promise 被其他请求的 AbortSignal 中断。前台会话导航使用代际与取消信号约束 REST/WS 状态更新，历史报价恢复使用只读 detail 查询。
   * MCP 端点 `/mcp/<128-bit-run-id>` 必须校验 `Host: 127.0.0.1:<port>` 并拒绝任何携带 `Origin` 头的请求。
5. **XSS 与链接清洗**：Markdown 正文、`frozenEvidence[]` 全部元数据（`title`、`summary`、`source`、`url`）在前端渲染与离线 HTML 导出时，必须经过 `DOMPurify` / HTML 转义清洗，外部链接仅允许 `http:` / `https:` 协议。研报 HTML 节点须经过清洗白名单，代码块按纯文本渲染，引用按钮与链接独立。证据通过 REST、实时/回放事件与冻结报告出 Bridge 时必须执行服务端字段和值的安全白名单投影及公共链接校验，禁止透传未知原始载荷；SEC company facts 允许格式受限的公开 ticker、CIK、财年及财期，与真实财务期间及证据归属一同展示；不得以此改写落库证据。SEC 正文仅使用对应 CIK 的 recent submissions 验证申报号、10-K/Q 类型、主文档和申报日，固定 HTTPS SEC Archive 路径，拒绝任何重定向及非法路径；共享限流，单次完整操作 12 秒、单响应解码前 24 MiB 上限。只保存可定位章节的纯文本，按连续 UTF-16 偏移分页（JSON 字符串内容最多 8 KiB），10-Q 风险章节范围为重大变化；章节边界需匹配独立标题及表单 Part，正文交叉引用保留，排除带页码目录、完整消费跨行标题并过滤隐藏子树；空章节或边界歧义记 data_gap。公共证据投影仅保留经校验的章节出处、范围、偏移和有界纯文本。
6. **子进程清理**：所有 ACP 与外部 MCP 子进程必须以 detached 进程组启动，取消/超时/退出时按进程组执行 `process.kill(-pid, "SIGTERM")` → 5s 宽限 → `SIGKILL`，禁止残留孤儿进程。

---

## 3. 代码风格与外部移植规范

1. **TypeScript 严格模式**：所有包继承 `tsconfig.base.json`（`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`）。禁止使用 `any`（除非在边界处紧跟 Zod `safeParse` 校验）和 `@ts-ignore`。
2. **格式化与 Lint**：统一使用 Biome（`pnpm lint` / `pnpm format`），2 空格缩进，行宽 100。
3. **证据 ID 规范**：全仓库统一使用 `ev_<8hex>`（`/^ev_[0-9a-f]{8}$/`），由 `ev_ + sha256(session_id + ":" + canonicalJson(payload)).slice(0, 8)` 生成，按 `(session_id, evidence_id)` 幂等去重。
4. **上游代码移植声明**：从 `TauricResearch/TradingAgents`（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`，Apache-2.0）移植的纯数学与引用模块，必须保留原文件顶部 Apache-2.0 版权头，并补充修改说明注释。
5. **面向用户的文案规范**：UI 与报错提示禁止暴露底层协议术语（用“AI 引擎 / 数据源”替代“ACP Agent / MCP Server”），所有错误必须归一化为 `ENGINE_QUOTA_OR_AUTH`、`DATA_SOURCE_ERROR` 或 `LOCAL_RUNTIME_ERROR` 并给出可执行修复指引。

---

## 4. ACP 实测基线（Verified Local Probe Facts）

2026-12-19 实测 `agy acp 1.5.32`（`pnpm probe:cli`）已确认以下行为，实现 `apps/bridge/src/acp/` 时直接对齐：
* 启动命令：`agy acp --stdio --sandbox`（在 `0700` 空临时目录启动）。
* 能力协商：`initialize` 返回 `agentCapabilities.mcpCapabilities.http === true`，原生支持 `session/new` 传入 `{ type: "http", name: "anchor", url: "http://127.0.0.1:<port>/mcp/<runId>", headers: [] }`。
* 握手细节：`agy acp` 在 `initialize` 前会向 MCP 端点发送 `server/discover` 与 `GET /.well-known/oauth-protected-resource...`，MCP HTTP 路由需对未知探测返回标准 `404` 或空 `{}` 而不报错中断。
* 扩展元数据：`session/new` 返回可用模型列表、`configOptions`（`model` / `thought_level` / `mode`），`session/prompt` 返回 `usage` 统计。

---

## 5. 提交前验证门禁（Definition of Done）

任何功能分支合入 `main` 前，必须满足以下全部条件：
1. `pnpm typecheck` 与 `pnpm build` 全包零错误；
2. `pnpm lint`（Biome 格式化 + 架构边界规则）零告警；
3. `pnpm test` 全部单元测试通过，且核心安全与数据模块（`citations`、`repository`、`passthrough-proxy`、`references`、`permission-gate`、`run-manager`）分支覆盖率 **>= 85%**（`pnpm test:coverage`）；
4. 涉及端到端流程或 UI 改动时，`pnpm test:e2e`（Playwright + Mock ACP）全量通过；
5. 涉及 ACP 协议或 CLI 适配改动时，按受影响引擎执行真实本机探针：agy 使用 `pnpm probe:cli`；Codex 使用 README 的隔离 catalog 诊断，实际确认选项及配置，涉及研究闭环时另做真实报告/追问验收。不得将 Mock E2E、握手或 catalog 成功当作真实研究或订阅计费验证；
6. 若改动涉及外部接口、数据库表结构或安全策略，必须同步更新 `docs/designs/acp-financial-workbench-design.md` 与本 `AGENTS.md`。
