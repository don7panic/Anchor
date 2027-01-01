# Standalone ACP-Driven Financial Research Web Workbench

* **Author:** don7panic
* **Status:** Proposed (Revised after Consolidated EGM Review)
* **Date:** 2026-12-19

--------------------------------------------------------------------------------

## Codex Full Access 决策更新（2026-12-20）

用户明确授权项目内置 `codex-acp` 适配器的主、子会话使用 `agent-full-access`，覆盖下文所有相冲突的 Codex 原生只读/沙箱要求。每次新建会话（含断点续跑）必须显式设置并确认该 mode，失败不发 prompt。该 mode 实际为 `dangerFullAccess` + `never`，允许同 OS 用户权限范围内的命令、文件读取/写入和网络访问；0700 临时目录不是 OS 沙箱。

MCP 批准与原生模式分离：仅在本次 Codex 进程的 `CODEX_CONFIG` 中配置完整的 Bridge 自有 `anchor` stdio server，设置 `required` 与 `default_tools_approval_mode=approve`；通过运行时环境传递 run URL，不发送重复 ACP descriptor，不改全局配置。确认当次 run 的工具目录被请求（最长等待 10 秒，取消或子进程退出立即停止等待），否则不发 prompt。Bridge 仍严格执行工具列表、调用白名单、委派权限、限额、证据落库与凭证环境过滤；不批准其他 server，不改变其他引擎的 ACP 默认拒绝策略。不能保证 Codex 不通过原生工具访问同用户的秘密或用户自配外部服务。真实订阅与推理 MCP 验证独立进行，不能从握手推断。

开发模式同样执行回环安全边界：Vite 代理仅允许原始 Host 127.0.0.1:5173 和对应 HTTP Origin（GET/HEAD 可无 Origin，写请求与 WS 必须有 Origin），通过后才转换为配置的 Bridge Origin（环境变量 ANCHOR_BRIDGE_PORT，默认 3847）。CLI 打开 Bridge 普通首页。授权以本机回环信任为基础，原生本机程序可以构造正确请求头建立会话，外部页面仍受严格防劫持校验。

## Codex 研究体验与验收决策更新（2026-12-20）

本节记录 CR-01～CR-03 已实现并验收的决策，优先于下文相冲突的早期设计；上节 Full Access 决策继续有效。

- **引擎与持久化**：默认仅启用 Codex，`agy` 默认关闭，保留显式启用和历史查看能力。SQLite 持久化启停策略、最近研究选择及每轮请求/实际确认的配置。新研究、追问、恢复及排队后的专家启动均由服务端执行启用门禁；运行中的引擎不能变更启停状态。无效选择不得自动降级或回退至其他引擎。
- **真实 ACP catalog/config**：模型和强度来自实际 `session/new` 的 `configOptions`（model / thought_level 类别），不硬编码菜单或由显示名推断 ID。临时 catalog 探针不发 prompt，仅暴露空 MCP 目录，拒绝工具调用，结束清理。实测 `codex-acp 2.16.1` / CLI `0.179.0-alpha.5.1` 发现目标 `dim-oauth/gpt-6.2-sol`（6.2 Sol · DimAgent）、`medium`（选项 ID `reasoning_effort`）。每次新建主/子会话或恢复均先确认 Full Access，再按模型→刷新选项→强度顺序配置，回读实际值与 mode 后才能 prompt；选项无效、确认失败或配置漂移不得当作成功。历史与实时显示实际确认值，旧轮次缺记录则明确未记录；目标不存在时要求显式重选。
- **最终正文与报告门禁**：ACP 中间文本不直接拼入报告。应用层 `<anchor-final>` / `</anchor-final>` 边界必须唯一、完整，允许跨 chunk，若有 messageId 则边界内 ID 必须一致；缺失、重复或不完整不能当作最终正文。Auto 必须 `end_turn`、非空最终正文、直接引用至少一条同 session 的真实 `data` 证据且零缺失引用，才生成成功快照；只有 compute、data_gap 或 agent_report 不够。Plan 允许零引用，但仍要求完整结束且不得有悬空引用，标为研究计划而非已验证研究。失败保留历史/采证，不覆盖旧成功快照。引用命中不等于事实或投资结论认证。
- **证据与进度**：SQLite 保留原始及冻结证据供计算和审计；面向浏览器的 REST、实时/回放事件及报告冻结证据统一使用服务端安全投影，仅展示按来源/类型允许的字段、受限数值/单位/日期/输入证据 ID 和符合白名单的公共链接，未知载荷不展示，缺源以明确提示呈现。独立 MCP 调用 ID 用于实时和重放去重计数，不以工具名或证据 ID 代替调用次数；旧事件缺 ID 时明确不可精确计数。
- **对话历史与阅读**：自然语言即可开始研究，标的/模板可选；过程由结构化事件驱动，完成后正文优先，引用打开当前轮冻结证据详情。追问复用同 session 的有界历史上下文与已采证据，每轮独立标题、快照及配置，区分本轮工具次数、新增证据、复用引用；跨引擎恢复另建轮次保留失败轮归属。刷新、历史返回、导出均按对应轮展示，旧冻结标题与报告不改写，零有效引用历史明确标记证据不足。公式采用纯文本，不引入数学渲染器。

**验收事实与限制**（CR-03，2026-12-20）：隔离生产构建真实研究及追问确认目标模型、medium 与 `agent-full-access`；最新首轮 7 工具、6 引用（含 2 条 SEC 缺源），零缺失引用，续问 0 工具、4 复用引用，独立快照；SQLite 独立复算 20 根收盘价，报告中的 337.76 USD、-1.40121% 收益、-8.91672% 回撤一致。已核验刷新、历史、引用详情、桌面 1440×900 / 移动 390×844 无页面横向溢出、键盘抽屉及 HTML/Markdown 导出。任务记录显示 typecheck/build/lint/test/coverage/E2E 通过（224 单测、5 Mock E2E，配置范围行覆盖率 96.83%、分支 92.37%，核心模块分支均 ≥85%）；异常恢复、Plan/专家等由自动化覆盖，并非所有路径真实推理验收。没有实际登录竞品逐像素对照，不证明订阅归属或计费来源；SEC 未配置、Longbridge 未接入真实凭证，Full Access 不是安全沙箱。

## Overview

## Current runtime baseline (2026-12-22)

SEC EDGAR has been removed from Anchor runtime code, MCP dispatch, configuration, and the active tool catalog. Longbridge is the primary replacement for financial statements and filing disclosures. Yahoo, public macro sources, and Polymarket remain available according to their implemented provider contracts and may emit explicit `data_gap` records when upstream data is unavailable.

RP-03F, RP-04B, and RP-04C are complete. Clarification shared contracts, SQLite persistence, REST endpoints, and clarification event contracts are complete. The remaining P0/P1 work is the `ask_user` runtime loop, structured `plan.updated`, RP-05A/B/C memory and settlement, RP-06 real ACP acceptance, Longbridge real-account acceptance, and the missing proprietary Tauric `tauric_view` capability.

本项目是一个独立开源的**本地单用户金融研究 Web 工作台**（与 [TradingAgents](https://github.com/TauricResearch/TradingAgents) 仓库解耦，不绑定 Tauric 商业数据服务）。它面向已持有 Coding Agent 订阅套餐（如 Google AI Ultra 对应的 Antigravity CLI `agy`、ChatGPT 套餐对应的 OpenAI `codex` CLI）的个人金融研究者，通过本地中继守护进程作为 **ACP（Agent Client Protocol）Client** 驱动本机已登录的 Coding Agent，将订阅套餐内算力用于金融研究。

工作台通过本地单实例 **MCP（Model Context Protocol）服务端与薄透传代理**向 ACP Agent 暴露唯一受控工具端点：内置纯 Node.js 免商业 Key 免费数据源（Yahoo Finance 行情与 SEC EDGAR 财报）、确定性量化计算工具，以及面向可选外部金融 MCP（如长桥证券 OpenAPI 品牌 Longport 提供的 [longport-mcp](https://github.com/longportapp/longport-mcp)）的只读白名单透传代理。所有工具响应在 Bridge 侧自动哈希落库至 SQLite 证据账本（`EvidenceStore`）并铸造不可变证据 ID，由 Vue 3 Web 工作台提供结构化研究进度、可点击的 `[1][2]` 溯源抽屉、限流后跨引擎断点续跑与自包含研报导出。

## The Problem

个人金融研究者在使用 AI 开展可审计的投研分析时，面临四个限制：

1. **算力重复付费**：以 [TradingAgents](https://github.com/TauricResearch/TradingAgents) 为代表的独立金融 Agent CLI 通过模型 SDK 直连按 Token 计费的商业 LLM API。已购买 Google AI Ultra（`agy`）或 ChatGPT（`codex`）订阅套餐的用户无法复用套餐额度，必须额外购买 API Key。
2. **商业数据源锁定与覆盖断崖**：`TradingAgents` 中 15 项数据能力有 12 项仅由 Tauric 商业数据 API 提供，社区用户难以直接接入已有券商行情（Longbridge / Longport OpenAPI）或免费公开源（SEC EDGAR、Yahoo Finance）。
3. **终端界面与通用聊天框难以满足研报审计需求**：终端 TUI 不便于浏览长篇财务表格与交互式来源弹窗；而把金融工具直接接入通用 Coding Agent 聊天框，既缺乏限流后跨引擎续跑能力，也会因 Coding Agent 持有原生 shell/文件工具与券商写工具带来数据绕过、数值口算误差及安全隐患。
4. **长任务限流与页面刷新导致上下文丢失**：消费级订阅存在滚动窗口限额，深度研报单次消耗高；缺乏本地持久化会话与证据账本时，触发限流或刷新浏览器会导致已拉取的数据与分析进度丢失。

**解决方案**：在本地运行一个 Node.js 中继守护进程（`apps/bridge`），由它托管 Web 前端（`apps/web`）、持久化本地 SQLite 研究会话与证据账本、作为 ACP Client 驱动 `agy`/`codex`，并通过**单一本地 MCP 端点（内置免费源 + 量化计算 + 外部 MCP 只读薄透传代理）**在 Agent 之外完成凭证隔离、写工具屏蔽、证据自动落库与响应体积控制。

## Goals

### Phase 1（MVP — 单温会话研究闭环）
* **复用本地 Coding Agent 订阅算力**：通过 ACP 协议驱动本机已登录的 `agy` 与 `codex` CLI，无需额外商业 LLM API Key 即可生成完整单标的研报。
* **免商业 API Key 默认数据源首跑与可插拔扩展**：内置纯 Node.js（无 Python/`uvx` 依赖）的 Yahoo Finance 行情与 SEC EDGAR 财报工具；支持通过薄透传 MCP 代理接入 Longbridge（`longport-mcp`）作为可选主行情源，不依赖 Tauric 账号。
* **工具层确定性证据铸造与引用审计**：所有经由 Bridge MCP 端点拉取的外部数据与量化计算结果，均在 Bridge 侧自动持久化至 SQLite 并铸造不可变句柄 `ev_<8位哈希>`；报告渲染时确定性编号为 `[1][2]`，Web UI 提供可读证据抽屉并标出未命中证据库的悬空引用。
* **券商写工具物理隔离与凭证隔离**：外部券商 MCP（`longport-mcp`）由 Bridge 托管并注入凭证，Agent 进程零券商密钥；代理层在 `tools/list` 物理过滤并在 `tools/call` 拒绝所有非只读白名单工具。
* **浏览器刷新恢复与限流跨引擎续跑**：`apps/bridge` 在 SQLite 中持久化会话事件流与已落库证据；刷新浏览器不中断后台任务，触发订阅限流后可切换另一 ACP 引擎（如 `agy` → `codex`），基于已有证据清单继续完成报告。
* **自包含离线研报导出**：支持导出单文件 HTML（内嵌样式、冻结证据附录与拉取时间戳）、Markdown 及浏览器打印 PDF，导出文件不含任何 `127.0.0.1` 外部依赖。

### Phase 2（多专家扩展）
* **客户端编排 4 专家 DAG**：在 `apps/bridge` 中引入阶段编排器，将研究任务拆分为 Equity、Macro、Quant、Risk 四个低并发（最大并发 2）ACP 会话并共享同一份 SQLite `EvidenceStore`，最终由 Synthesizer 汇总。
* **外部数据源扩展与远端 ACP Registry 同步**：对接官方 `agentclientprotocol/registry` 索引并扩展可选宏观/行业 MCP 预设（如 FRED）。

## Non-Goals

* **不做实盘交易、策略自动执行或券商下单**：Phase 1 对券商 MCP（`longport-mcp`）在 `tools/list` 阶段物理隐藏全部下单/撤单/资金写工具。
* **不做多租户云端托管或订阅算力代理**：严格限定单用户本地 `127.0.0.1` 运行，避免触碰消费级订阅服务条款（ToS）红线。
* **不依赖宿主 Agent 私有 Subagent / Skill 目录规范**：不在 `~/.codex`、`~/.gemini` 等用户全局目录写入私有配置。
* **不在 Phase 1 构建跨源业务 Schema 统一清洗网关**：外部可选 MCP 采用无 Schema 重写的薄透传代理，仅做工具过滤、凭证隔离、自动落库与响应截断。
* **不在 Phase 1 自研自定义 OS 沙箱配置文件或原生 PDF 排版引擎**：Phase 1 通过 Bridge 侧凭证/写工具隔离 + 临时空目录 + ACP 权限默认拒绝 + CLI 原生只读参数实现隔离；PDF 导出复用浏览器 `@media print`。

## Open Questions

* **Question 1（`agy` 与 `codex` 单 MCP 端点注入实测）**：在 Phase 1.3 编码前需运行 30 分钟本地实测脚本（`scripts/probe-real-cli.ts`），验证当前版本 `agy` 与 `codex` CLI 在 `session/new` 中对 Streamable HTTP 单端点与 `stdio-shim` 回退的实际行为及只读启动参数名称。

## Critical User Journeys (CUJs)

### CUJ 1: 免商业 API Key 单标的深度研报生成与引用审计

* **Given**: 用户本机已安装 Node `>=22.13.0` 及已登录的 `agy` 或 `codex` CLI，未配置任何商业 LLM API Key、Tauric Key 或 Longbridge 凭证。
* **When**: 用户启动本地工作台，通过浏览器打开自动鉴权后的 Web UI，预检确认可用 AI 引擎与内置免费数据源（Yahoo Finance + SEC EDGAR，已填合规 SEC `User-Agent`）后，输入“对 AAPL 做一次完整基本面与估值分析”并提交。
* **Then**:
  * Web UI 实时展示结构化进度（数据拉取、量化计算、报告生成）与已验证工具调用记录，原始 ACP 文本流默认折叠。
  * 每次数据查询与确定性量化计算（DCF、收益率、波动率、最大回撤）均在 Bridge 侧自动写入 SQLite 并返回 `ev_<8hex>`，正文中的 `[ev_<8hex>]` 在渲染时映射为 `[1][2]`；点击任意编号弹出可读的 Citation Drawer（来源、拉取时间、摘要、原文链接）。
  * 若 Agent 输出了不存在于证据库的悬空引用，UI 顶部与行内显示显式审计告警。

### CUJ 2: 浏览器刷新恢复与订阅限流后跨引擎续跑

* **Given**: 用户通过 `agy` 正在生成一份财报分析，已完成行情与 10-K 数据拉取（对应 `evidence_records` 已自动落库 SQLite）。
* **When**: 中途发生以下任一事件：(a) 用户刷新或关闭浏览器标签页后重新打开；(b) `agy` 触发订阅滚动窗口限流导致运行失败，用户在 UI 中将 AI 引擎切换为 `codex` 并点击“从断点继续”。
* **Then**:
  * 场景 (a)：后台 ACP 进程不中断，Web UI 重连 WebSocket 后按 `lastSeq` 增量回放历史事件并继续接收实时流。
  * 场景 (b)：Bridge 保留同一份 `Research Session` 与 SQLite 中的全部证据记录，向 `codex` 发起新的 ACP 会话并在 Prompt 中注入有界 `priorEvidenceManifest`（<= 4 KB），基于已有证据继续完成计算与撰写，不重复拉取已落库数据。

### CUJ 3: 接入 Longbridge 只读行情与自包含报告导出

* **Given**: 用户在“数据源设置”中配置了 Longbridge OpenAPI 凭证（存入 `0600` 权限 `~/.anchor/credentials.json`），启用了 `longport-mcp`。
* **When**: 研究过程中外部财报或新闻文本包含间接 Prompt 注入（诱导调用 Longbridge 下单工具或执行本地 `bash` 读取 `~/.ssh`）；研究完成后用户点击导出 HTML / Markdown / PDF。
* **Then**:
  * Longbridge 写工具（如 `submit_order`、`cancel_order`）在 `tools/list` 阶段已对 Agent 不可见，即使伪造调用也会在代理层 `tools/call` 被直接拒绝；原生 `bash`/文件写权限请求被 ACP 权限回调默认拒绝并记录 `tool.denied`。
  * 导出的单文件 HTML/Markdown/PDF 内嵌完整正文、经 XSS 清洗与协议校验的编号来源附录和拉取时间戳，可脱离本地服务独立分享审阅。

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 1. 总体拓扑（单 MCP 端点 + 薄透传代理 + 温会话）

全仓库采用 **TypeScript（Node `>=22.13.0` + `pnpm` workspaces）** 构建。Phase 1 收敛为 **2 个应用包（`apps/bridge`、`apps/web`）+ 1 个轻量共享包（`packages/shared`）**，避免过早拆分 5 包带来的双写 SQLite 与构建复杂度。

```text
+-----------------------------------------------------------------------+
|  Browser: apps/web (Vue 3 + Vite + Tailwind CSS + shadcn-vue)         |
|  - Same-origin served by apps/bridge (HttpOnly Cookie + Origin check) |
|  - Session List / Progress Timeline / Report Reader / Citation Drawer |
|  - Collapsible Raw ACP Trace / Self-Contained HTML & Print-PDF Export |
+-----------------------------------+-----------------------------------+
                                    | REST + WebSocket (127.0.0.1:<port>)
                                    | Versioned WorkbenchEvent (packages/shared)
+-----------------------------------v-----------------------------------+
|  Local Relay Daemon: apps/bridge (Node >= 22.13, single SQLite owner) |
|  - Research Session Manager & Warm ACP Runner (@agentclientprotocol)  |
|  - Built-in MCP Server + Thin Passthrough Proxy (/mcp/<128bit-runId>) |
|  - SQLite (better-sqlite3, WAL): sessions, events, evidence, reports  |
+-------------------+-------------------------------+-------------------+
                    | ACP JSON-RPC over stdio       | Upstream MCP (stdio)
                    | session/new (1 MCP endpoint)  | Credentials stay here
                    v                               v
+---------------------------------------+   +---------------------------+
| Local ACP Coding Agent (agy / codex)  |   | Optional External MCP     |
| - Uses user's subscription quota      |   | e.g. longport-mcp         |
| - Ephemeral 0700 empty cwd            |   | (Read-only allowlist in   |
| - Zero brokerage credentials          |   |  tools/list & tools/call) |
+---------------------------------------+   +---------------------------+
```

### 2. 核心架构边界与关键机制

#### A. 单一共享契约包（`packages/shared`）
* **定位**：零框架、零 I/O 依赖，**唯一运行时依赖为 `zod`（v4）**。
* **核心契约**：
  * `WorkbenchEvent`（`schemaVersion: 1`，含统一信封字段 `seq`、`sessionId`、`timestamp`）：`session.state`、`tool.called`、`tool.denied`、`evidence.recorded`、`agent.delta`、`run.completed`、`run.failed`（错误码归一化为 `ENGINE_QUOTA_OR_AUTH`、`DATA_SOURCE_ERROR`、`LOCAL_RUNTIME_ERROR`）。
  * `EvidenceRecord`（`evidenceId`、`sessionId`、`kind: "data" | "compute" | "data_gap"`、`source`、`title`、`url`、`asOf`、`summary`、`rawPayload`、`contentHash`、`createdAt`）。
  * `ReportBundle`（`schemaVersion: 1`、`markdown`、`frozenEvidence[]`、`audit: { validCitations, missingCitations, unusedEvidenceIds }`）。
    * 向后兼容扩展（AR-03）：可选 researchOverview version:1 包含 verdict、analyses、debate、riskExecution，严格对象、有限数值、百分数使用百分点，置信度/仓位为主观情景，止损价须指定币种。AR-08 要求 Auto 主研究员在唯一完整 anchor-final 正文后同一最终消息中紧接唯一 anchor-overview JSON，按证据生成四模块，证据不足时可省略相应模块，最小合法对象为 {"version":1}；服务端 DTO 仍可选，Plan 和专家输出保持原正文协议；正文边界与可选元数据隔离，元数据内残缺或重复 anchor-final 标记不污染正文唯一性门禁；元数据外重复正文仍拒绝。原报告门禁先执行，元数据非法或引用未被正文及 frozenEvidence 同 session 审计时整体省略。可复用同 session 既往真实证据；data_gap 仅表示缺失，不能作为唯一论据或观测指标。观测指标使用受支持 provider 字段名、原值、单位、截止日校验，SEC 财报期末与市场时间分别保留。无实际专家引用不得声明专家角色。多空为综合论据，当前无独立逐字稿/轮次字段。 AR-08 支持 quant:risk 的 max_drawdown.depth_pct（label depth_pct，unit %）及 quant:indicators 的 RSI（label 为实际 rsi_周期 列名，unit pure），精确匹配计算证据原值及 asOf。RSI 公共投影仅保留校验通过的 name、periods、lines[].column、latest.value 与 latest.date，证据抽屉按指标列名展示格式化数值及原观测日期，可核对原数值精度。合法 version-only、空模块或来源过滤后无实际可展示模块的报告默认展开 Markdown，独立的可信冻结行情继续展示。
    * 可选 marketSnapshots 为服务端从已审计冻结 evidence 派生的 discriminated union（quote/history），每条绑定 evidenceId、symbol、currency、asOf。仅 native Yahoo quote/price_history 在请求标题、响应 ticker、URL 确认一致时支持；仅显式 marketTimeKnown=true 且 marketSymbolKnown=true 的记录生成行情及结构化 Yahoo 指标，旧记录缺标记保留原 Markdown 和证据，PE/52 周区间仅使用 provider 实际有限值。历史仅日线，以截止时间向前最多一年，唯一日期、严格时间顺序、至多 367 点；独立安全投影，不受通用 rawPayload 30 项限制，不回写原证据。旧快照继续读取，未提供 DTO 不生成图；无交易日历，窗口覆盖一律标记不确定。Longbridge 薄透传当前无可靠统一时间/标的/币种契约，保留原证据。REST detail 与 WS run.completed（实时和 replay）沿用 ReportBundle，SQLite JSON 无迁移。
    * 本轮无新增外网请求或独立 search/watchlist API。后续自选可复用已鉴权 session detail 中的历史 marketSnapshots，明确截止时间；全局标的搜索及即时刷新尚无支持。前端 DeepResearchProgress 按 WorkbenchEvent seq、callId、subRunId 去重，新增证据按全 session 首次记录和既往冻结快照去重，跨轮幂等调用保留活动事件并计为引用复用；完成折叠、失败/暂停保持可检查，旧无 ID 不统计精确次数，Trace 默认隐藏。PriceChart 使用冻结 history DTO，按真实观测日切换窗口。
    * AR-04：同标的及币种的历史快照分别保留，周期内按观测日数量、覆盖跨度和截止时间选择独立来源，图表及引用同步切换。SEC company facts 公共投影保留格式受限的 ticker、CIK、财年与财期，逐指标匹配原值、单位与期末日期，展示真实起止及申报日；归属需与已冻结的请求标题及公共 CIK URL 一致。缺失期间或归属明确标注，量化输入标的与指标主体分别显示。
    * AR-05：quant:risk 保存可选 riskPriceHistoryEvidenceId，服务端依据实际生效的日期及收盘价参数记录同一证据的整对象引用或配对列（含相同切片）引用。公共证据投影仅对 quant:risk 暴露格式受限的 ID。前端须与同 session 已审计冻结历史行情及计算日期范围匹配，历史标题和标的取该行情。旧记录、手填或混合价格及无法确认来源的计算保留数值并明确标注输入来源未确认，情景回撤独立展示。
  * **引用编号引擎**：从 [TradingAgents](https://github.com/TauricResearch/TradingAgents)（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`，Apache-2.0）移植 `src/contracts/citations.ts`（`citedIds`、`numberCitations`）与 `src/tools/evidence-store.ts`（`citationsOf`），将正则从 `e[1-9]\d*` 改为 `/ev_[0-9a-f]{8}/g` 并移除数字范围展开（哈希 ID 不可做整数区间展开），适配本项目的 `EvidenceRecord` 字段。

#### B. Bridge 托管的单 MCP 端点与薄透传代理（`apps/bridge` 内嵌）
* **单一能力路径鉴权**：监听 `http://127.0.0.1:<port>/mcp/<run_id>`，其中 `<run_id>` 为每次 ACP 会话生成的 128-bit 密码学随机十六进制串（在内存中映射至 `session_id`）。端点强制校验 `Host: 127.0.0.1:<port>` 并拒绝任何携带 `Origin` 头的请求（防止浏览器 DNS Rebinding 与跨站请求）。针对仅支持 `stdio` MCP 的 ACP Agent，提供薄 `stdio-shim` 进程通过环境变量 `ANCHOR_MCP_URL` 转发至同一本地 HTTP 端点。
* **内置纯 Node 22 默认数据源（零 Python/`uvx` 依赖）**：
  * `yahoo_quote` / `yahoo_price_history`：基于 `yahoo-finance2`，原 OHLCV 及报价保留 Yahoo provider_close 口径。RP-01 增加独立 `adjusted` 价格序列，使用正且有限的 adjclose，并按 adjclose/close 调整 OHLC，缺失值为空、无原价回填。按交易所 IANA 时区生成日期；未知时区的原始行情回退 UTC。交易日期、原始数据时间、币种、instrumentType、频次与状态独立记录；以不晚于请求时间的供应商 regularMarketTime 的交易所日期为研究截止日。截止日收盘须由对应交易日的 regular session 与供应商时间共同确认；跨请求日期的陈旧盘中观测保持排除，时段滚动至其他日期时截止日状态未知，晚于供应商截止日的观测也排除；已结束当日或最后历史观测标记 provisional，更早且存在后续已完成观测标记 final，当前未结束或状态未知的观测从研究序列排除。周/月/季度最近聚合周期保守排除。coverage.complete 为 null，missingAdjustedDates、missingObservationDates、excludedDates 与 possibleGapDates 明确区分；工作日缺口可能是节假日或停牌。证券日线 252、加密资产 365；5d 分别 50.4/73，周/月/季度 52/12/4。
  * 量化入口先完成 session 内引用解析，再提取真实价格参数的来源与元数据。引用参数及解析的证据对象递归拒绝 __proto__、constructor、prototype 等危险自有键和非 JSON 记录原型，字段路径只可访问安全自有字段，解析产物使用无原型记录，证据中的内嵌引用保持数据字面量。Yahoo 整对象研究默认 adjusted，亦支持 `adjusted` 路径及配对列的同切片引用。日线风险、相对风险、组合风险及优化拒绝已知非日线、频次或币种冲突、利率水平误作投资收益、所选复权缺价和已确认输入观测日不一致。组合先校验持仓自身重叠窗口，再校验持仓交集与 benchmark 的比较窗口。Yahoo 价格路径限定到完整对象或同证据同基准同单次切片列，禁止链式切片、单点拼接及一般计算派生绕过价格语义。quant_series 对齐结果保存按列的 alignedPriceInputs（原证据 ID、基准、币种、频次、类型、对齐状态及内部删点标志），可使用同证据的 dates 与 columns[N] 同单次切片继续计算；跨多次对齐仍保留溯源和删点约束，存在内部删点则拒绝收益/风险。旧对齐结果若可追溯到 Yahoo 且无列语义则拒绝作为价格输入。仅日期引用的手工情景计算保持兼容。计算证据保存 priceInputs，包括证据 ID、priceBasis、currency、interval、perYear、observationCount、coverageComplete、possibleGapDates、lastBarStatus。旧序列或手工价格基准为 unknown。原始行情/宏观水平分析可使用 provider_close，通用算术 quant_calc 仍按原表达式计算。
  * 冻结报告可选 marketDate 与 adjustedSeries（每个观测日的复权 close/null、OHLC 与 final/provisional 状态，最多 367 点，按交易所截止日裁剪），原图表保留 provider_close 并标注。风险展示按服务端记录的实际输入基准、日期范围及观测数匹配已审计冻结复权序列；旧记录仍可展示，价格基准未知。REST/WS 安全白名单投影仍限制普通数组 30 项、仅放行已定义状态与字段，SQLite JSON 兼容旧版本。
  * `sec_filing_section(tickerOrCik, accession, section, offset=0)`：从对应 SEC recent submissions 核验 CIK、申报号、10-K/Q、申报日及主文档；固定 HTTPS Archive 路径，禁止任何重定向、路径穿越和编码分隔符。共享限流，整次操作 12 秒、每个响应体最多 24 MiB。支持 mda（10-K Item 7 / 10-Q Part I Item 2）及 risk_factors（10-K Item 1A / 10-Q Part II Item 1A，仅重大变化）。返回纯文本、申报及报告期日期、章节、范围、来源 URL、offset、nextOffset、totalLength；按 UTF-16 代码单元连续分页，JSON 字符串内容最多 8 KiB，nextOffset=null 表示已到结尾。结合独立标题、完整标题文本及表单 Part 定位边界，保留正文交叉引用，排除带页码目录、完整消费跨行标题并过滤显式隐藏子树；章节为空、边界歧义或不可获取记 data_gap；每一页独立落库、可引用、get_evidence 与冻结安全展示。
  * RP-03C：新增研究证券检索 yahoo_find_instrument(query)、新闻 yahoo_news(query)、公司行动 yahoo_corporate_actions(ticker,startDate,endDate)。复用 Yahoo 4.0.6 search 的 quotes/news 和 chart 的 div|split；查询1–80字符，搜索最多12个 Yahoo 证券（代码、有效全名或简称、交易所显示名称或代码、类别及公开报价链接），新闻最多20条（原标题、发布者、真实 providerPublishTime、相关代码及原始公开 Yahoo 文章链接）。新闻请求在 SDK Date 转换前严格校验原始 providerPublishTime（完整有效 UTC 日期时间或合法 epoch seconds，含 raw 数值），非法自然日、仅日期等精度不足的值置 null 并标记 publication_time_unknown。不抓文章正文；全文、历史分页、结构化情绪/影响、无效或缺失链接及时间明确 gaps。原始链接仅保留 HTTPS Yahoo 已知文章路径且无账户信息、端口、query/fragment。公司行动按 UTC [startDate,endDate)（最多3660天，未来截止裁至请求时间）获取事件，每类最多100项；保存真实事件时间、交易所日期、chart 币种及供应商分红金额（原宣告金额和支付时间未验证）、供应商价格调整事件分子/分母及比例。Yahoo 的 events.splits 可包含分拆等调整，兼容保留 splits/splitRatio 路径，逐项 actionType=unverified、providerEvent=splits，splitsBasis=yahoo_reported_price_adjustment_events，并附 adjustment_action_type_unverified gap；真实法律行动分类需另行核实。未知币种/非字符串或无效 IANA 时区为 null，覆盖未知，复权收益不再次加分红。搜索 asOf 为采集时间；新闻/行动 asOf 为最近有效实际观测（新闻时间均未知时显式标为采集时间），collectedAt 独立。每次请求独立取消、15秒截止；部分数据保留 gaps，空/格式失败/限流自动 data_gap，错误去除原始上游异常细节。统一 SQLite 自动证据、同 session get_evidence、12KB 预览；REST/WS/冻结证据重新验证字段值及 URL，并同步重算新闻字段缺口及公开 asOf，公司行动普通预览每类30项，兼容旧快照。
  * `sec_company_facts` / `sec_filings`：使用 Node 原生 `fetch` 调用 SEC EDGAR 官方 JSON 接口（强制携带用户配置的合规 `User-Agent` 并做 <= 8 req/s 令牌桶限流），返回带 SEC 原文 URL 的结构化财报摘要与关键科目。
  * RP-02A 新增只读 sec_statements(tickerOrCik, statement, periodType, limit=3, after?)，支持 income_statement / balance_sheet / cash_flow、annual / quarterly，按实际期末降序、每页 1–3 期、nextAfter 为独占期末日期游标。复用 CIK 映射、UA、限流和 JSON 请求；合并 Company Facts 与 submissions.filings.recent，校验两者 CIK、accession、form、filed、reportDate；新路径拒绝重定向、请求超时 20 秒。coverage=submissions_recent，暂不推断更早归档或 IFRS、自定义 taxonomy。相同数据集分页无重复；跨调用可能收到新修订。
  * 财期：以本期申报 reportDate 和实际 start/end 建立年度及季度，FY/FP 仅辅助当前申报，不把后来比较数字归属至新财年。年长 350–378 日，季长 77–105 日，允许 52/53 周财历；季度须匹配相邻财期和财年起点，边界冲突或缺失时 duration 科目为 null；资产负债表为期末存量。财年结束当日季度对应 Q4，采用确切独立季或全年减同财年连续前三季累计；同 tag、unit、起点、连续边界，修订必须同一 accession 或原期已报且所有可见版本数值与单位不变；有证据冲突时保留 null。单期独立数值优先，须与同申报及最新可用累计和前期事实一致；前期单独重述、概念/单位冲突或修订口径无法确认时保守置空。EPS、加权股数、比率、存量禁止差分。
  * 字段口径：标准 US GAAP 原报表货币（不做 FX），金额未缩放；每期 currency 由实际可见货币事实确认，混合或歧义置空；EPS 为 currency/shares，股数为 shares。收入采用 RevenueFromContractWithCustomerExcludingAssessedTax / Revenues / SalesRevenueNet；毛利 GrossProfit、营业利润 OperatingIncomeLoss、归属净利润 NetIncomeLoss（保持原概念），所得税 IncomeTaxExpenseBenefit、利息 InterestExpense；加权股份与 EPS 保留各自标签。现金流取全公司经营、投资、筹资现金流概念，现金 Capex 仅 PaymentsToAcquirePropertyPlantAndEquipment（付款金额），D&A、已付股息/利息/税按相应原始 tag；利息分类留待深入披露验证。完整字段白名单为 providers/sec-statements.ts 中 STATEMENT_FIELDS。
  * 债务：定义为短期债、长期债（含当期到期）、融资租赁；明确排除经营租赁。DebtCurrent 为短期债+当期到期长期债及融资租赁，非流动合计使用 LongTermDebtAndCapitalLeaseObligations 或 LongTermDebtNoncurrent+FinanceLeaseLiabilityNoncurrent；可用 ShortTermBorrowings（或 bank+nonbank）与 LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities 合计。分类路径要求所有必要项同 accession、同币种、明确金额（含显式零），总计与完整明细冲突或低于任意已知不重叠部分明细下界时置空，禁止重复相加。资产负债表记录 ambiguousDebtFields（固定债务字段名列表，空列表表示无已知歧义）；已申报的明细若同期最新值、单位或存量口径冲突，则即使有其他完整分类路径也拒绝 totalDebt/netDebt。缺失明细仍允许明确完整的合计路径。公共投影保留歧义字段，遇到缺失/非法歧义元数据或被拒绝的已有债务科目时保守拒绝派生债务。netDebt 仅完整 totalDebt 减同申报期、同 accession 及同币种 CashAndCashEquivalentsAtCarryingValue（排除短期投资及受限现金）；未知总债或现金返回 null。
  * 输出 sec:statements evidence：periods[].metrics.<field> = null 或 {value,unit,method,sources[]}，method 为 reported/difference/sum/net_debt；sources 逐项记录原值、tag、unit、实际 start/end、accessionNumber、form、filed、reportDate、filingFiscalYear/Period（申报标签）、固定构造的 SEC archive index URL。asOf 为本页最新申报日期。目标表本页无任何可验证科目时写入 data_gap，提供 nextAfter；正常游标耗尽时返回空页且不产生 data 证据，部分有效页保留所有有效科目及 null。page/row/metric 可通过 get_evidence 切片，12 KB 上限仍适用；SQLite 原始记录不可变，REST/WS/冻结投影验证来源与请求身份，限制枚举、数字、日期、单位、固定 URL、白名单字段，派生债务必须与通过投影的独立报表科目重新分类、复算的值、单位、方法和完整来源一致，保留必要出处和 null。旧 sec_company_facts 和 sec_filings 及既有报告兼容。
* **内置确定性量化计算工具（按引用传参）**：
  * Phase 1 仅移植 CUJ 1 所需的 **3 个零外部依赖纯数学模块**（均来自 `TradingAgents/src/compute/` @ `1d94c9c3`）：`series.ts`、`valuation.ts`（`dcfOf` / `waccOf`，原生接受纯数值数组，无 XBRL 硬编码）、`risk.ts`（收益率、波动率、夏普、最大回撤、VaR）。
  * RP-02B quant_dcf 新增证据模式：cash_flow、balance_sheet 为原生年度 sec:statements 同 session 整条 {ref}（不允许 path/label 或手工组装），period_end 明确选中同财年、起止日、币种和 CIK；核验来源及申报修订，自动 CFO/Capex/净债务使用相容同申报事实，完整总债减确切现金，缺失不填零。现金利息自动口径仅支持 US GAAP InterestPaidNet（DQC 0065 经营现金利息净资本化部分），须同申报、同实际年度、币种；分类未知时拒绝自动推导，允许显式 interest_classification=operating/financing 假设，必要时给 interest_paid；融资分类加回 0，经营分类加回 abs(interest)×(1−tax_rate_pct/100)。证据模式每次须有 [0,100] 税率假设，包括直接 discount_pct。FCFF=CFO−abs(现金 Capex)+税后经营利息。
  * 证据 DCF 支持 base 或 flows、net_debt 显式数值覆盖，保留原财务科目和独立假设记录；负 base 需显式年度 flows，遵循上游 1–15 flows、最多 2 个 1–10 年增长阶段、百分点及终值低于折现率约束。可直接给 discount_pct 或用现有 CAPM WACC 参数，权重需明确市场价值。shares、market_cap、equity_value、debt_value 数值为明确假设（币种沿已验证报表，shares 为股数，分别给 *_as_of 日）；market_cap 或 equity_value 支持同标的、币种、时间已验证的 native Yahoo quote marketCap 路径引用。SEC 加权股份不作估值日 outstanding shares；账面债务不自动作为市场价值。税、beta、增长等模型输入为数值假设。DCF compute evidence 兼容旧顶层结果，新增 dcfInputs 记录 CIK、财期、币种、原值、时点、来源事实及精确证据路径、假设、FCFF、实际折现率/WACC/权重和最终使用值；REST/WS/冻结白名单投影保留出处。旧数值/ref 模式仍按原契约执行。口径依据 https://xbrl.us/data-rule/dqc_0065/ 。
  * 移植 `TradingAgents/src/tools/references.ts`（`resolveReferences`），将 `ID` 正则改为 `/^ev_[0-9a-f]{8}$/`，移除原引擎特有的 `at: { run, step }` / `pending` / `localOnly` 检查，改为直接从 SQLite 按 `(session_id, evidence_id)` 读取原始载荷。
  * **MCP SDK 底层注册模式**：使用 `@modelcontextprotocol/sdk` **底层 `Server` API**（`setRequestHandler(ListToolsRequestSchema, ...)` 与 `CallToolRequestSchema`），避免高阶 `McpServer.registerTool()` 在 handler 之前执行 Zod 校验而拒绝 `{"ref": "ev_<8hex>", "path": "..."}` 传参。每个量化工具在 `CallToolRequestSchema` 入口先执行 `resolveReferences`，再进行 Zod 校验与计算。
* **外部可选 MCP 薄透传代理（针对 `longport-mcp` 等）**：
  * `apps/bridge` 使用 `@modelcontextprotocol/sdk` 的 `Client` 在生产启动工厂托管已启用的 Longbridge 连接。官方 v0.5.10 使用 Streamable HTTP，固定 https://mcp.longportapp.com/mcp（禁止重定向），OAuth access token 由用户独立配置并仅用作 HTTP Bearer；旧三凭证文件保持本机兼容 stdio 模式，显式选择接入方式，禁止自动切换。匿名元数据可读，初始化需认证。Bridge 不向 ACP 注入上游连接或凭证。
  * **`tools/list` 物理过滤**：仅合并暴露预设只读白名单与上游实际分页目录交集中的工具（命名空间加前缀 `longport_`）；所有交易/下单/撤单/资金写工具在列表层即被剔除，Agent 不可见。
  * **`tools/call` 自动落库与截断**：校验工具名必须属于实际目录交集后转发调用。目录、响应、错误及异常在出 Bridge 或落库前脱敏已知凭证值及敏感授权字段，stderr 仅排空；发现接口仅输出安全元数据。拿到脱敏响应后在 Bridge 侧计算 `evidence_id = "ev_" + sha256(session_id + ":" + canonicalJson(payload)).slice(0, 8)`（按 `(session_id, evidence_id)` 幂等去重写入 SQLite），向前端推送 `evidence.recorded` 事件，仅向 Agent 返回 `{ evidenceId, source, asOf, preview }`（正文硬上限 **12 KB**，超出部分提示 Agent 通过 `get_evidence(evidenceId, path)` 切片按需读取）。若上游调用失败或限流，代理自动写入一条 `kind: "data_gap"` 的 `EvidenceRecord` 并返回其 `ev_<8hex>` 句柄，不再需要 Agent 手动调用 `record_evidence` 或 `record_data_gap`。

  * **配置生命周期**：POST /api/datasources/import-longport 校验实际请求 JSON，导入明确兼容的本机三凭证配置。配置保存即时撤销旧连接、取消并发初始化，关闭旧进程组/HTTP 会话；仅最新 generation 完成目录验证后注册。列表失败不影响 Yahoo、SEC 或量化工具。GET /api/datasources 和 /api/preflight 的 Longbridge 状态增加 transport、runtime（state、authentication、reachable、tools、guidance），保留旧 configured/masked 契约；可达与授权分别确认，stdio 握手仅确认接口目录。未授权时提示用户配置 OAuth token，未安装时提示本机兼容程序。asOf 为采集时点，响应内观察时间仍为供应商原值。

#### C. 温会话模型、ACP 客户端与单一 SQLite 存储（`apps/bridge`）
* **ACP 客户端实现**：固定使用 **`@agentclientprotocol/sdk`（`>=2.0.0`）** 的 `client()` / `request()` / `notify()` 抽象，通过 `ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))` 接入本地 ACP 子进程。Phase 1 使用静态 2 条目本地配置（`agy`、`codex`）+ 可选 `~/.anchor/agents.json` 覆写，不拉取远端 Registry。
* **单温会话 + SQLite 账本断点续跑**：
  * Phase 1 每次研究在单个温 ACP 会话中运行，不引入 `run_stages` 状态机与 `checkpoint_json`；每次经由 Bridge MCP 落库的 `evidence_records` 即为细粒度检查点。
  * 发生订阅限流、进程崩溃或用户切换引擎（`agy` ↔ `codex`）时，Bridge 终止旧进程组（detached 子进程 `process.kill(-pid, "SIGTERM")` → 5 秒宽限 → `SIGKILL`），拉起新引擎会话并在 Prompt 中注入上限 **4 KB** 的 `priorEvidenceManifest`（仅含 `evidenceId`、`source`、`asOf`、单行摘要）继续完成剩余工作。
  * Bridge 启动时自动执行僵尸会话对账：将数据库中断电残留的 `status = 'RUNNING'` 会话置为 `INTERRUPTED`。
* **单一 SQLite 所有者（`better-sqlite3`）**：
  * 明确选用 `better-sqlite3`（规避 Node 22 `node:sqlite` 的 `ExperimentalWarning` 污染 `stderr`），开启 `PRAGMA journal_mode = WAL`、`PRAGMA busy_timeout = 5000`、`PRAGMA foreign_keys = ON`，采用幂等 `CREATE TABLE IF NOT EXISTS` + `PRAGMA user_version` 管理 4 张表：`research_sessions`、`event_log`、`evidence_records`、`report_snapshots`。
* **同源回环鉴权与 HTTP/WS 契约**：
  * `apps/bridge` 在 `127.0.0.1:<port>`（默认 `3847`，支持 `--port`）同时托管 `apps/web` 构建产物、REST API 与 WebSocket。
  * 启动时 CLI 打开普通 http://127.0.0.1:<port>/。页面初始化单飞调用 POST /auth/session，服务端返回 204/no-store 和按端口命名的 HttpOnly; SameSite=Strict; Path=/ Cookie。旧一次性启动令牌兑换接口继续可用。REST 和 WebSocket 校验 Cookie、严格 Host/Origin，Bridge 重启后客户端自动恢复会话；WS 握手前确认会话并沿用 lastSeq 回放。

#### D. 专属金融 Web 工作台（`apps/web`）
* **技术栈**：Vue 3 + Vite + Tailwind CSS + shadcn-vue，状态管理直接使用 **Vue 3 Composition API 单例 Composable（`ref`/`reactive`）**，不引入 Pinia；Markdown 交互渲染采用 markstream-vue（HTML 节点复用导出清洗白名单并转换为 Vue 文本及元素节点，链接在解析和渲染时校验，证据引用按钮与链接独立，代码块按纯文本渲染），离线 HTML 导出保留 marked + DOMPurify。
* **产品信息架构：极简双栏 + 3 态互斥主画布（渐进式披露）**：
  * **左侧常驻侧栏（桌面端固定窄栏，移动端抽屉）**：顶部 `+ 新建研究` 主按钮、历史研报列表（标题、标的徽章、状态点）、底部紧凑**环境状态胶囊**（点击在抽屉中打开环境预检或数据源设置，平时不占用主画布）。
  * **状态 1 — 研究启动页（Home）**：主画布仅呈现居中 Hero 标题 + 统一研究输入框（底栏内联切换研究深度、AI 引擎与可选标的）+ 3 个一键示例快捷卡片，**绝不堆叠空的报告区、空进度面板或原始日志**；若自动建立本地会话失败、服务不可达或无可用本地 AI 引擎，在输入框上方展示单条清晰的可操作引导卡。
  * **状态 2 — 研究进行中（Researching）**：提交后切换为专注研究画布：顶部紧凑标头与停止按钮、中央动态进展流（实时展示工具调用与已核验数据条数，危险拦截提示仅在实际触发时浮现）、实时流式正文；限流暂停时直接呈现切换另一 AI 引擎续跑主操作条。
  * **状态 3 — 研报阅读与审计态（Report Reader）**：居中舒适阅读排版（`max-w-3xl`），顶部轻量工具栏包含引用核验徽章、导出（HTML / Markdown / PDF）与低调的「研究过程 (N)」抽屉入口（按需展开 `StageTimeline` 与 `RawTraceDrawer`）；点击正文 `[1][2]` 角标右侧滑出 **Citation Drawer**。
* **双平面渲染与安全导出**：
  * **结构化状态面**：消费 `WorkbenchEvent` 驱动动态进展、已验证工具徽章、`tool.denied` 拦截提示与 Citation Drawer，不从原始 ACP 文本反推状态。
  * **确定性引用渲染与审计**：调用 `@anchor/shared` 的 `citationsOf` / `numberCitations` 将正文 `[ev_<8hex>]` 转为可点击 `[1][2]`；对缺失引用展示审计告警；`unusedEvidenceIds` 在引用/过程面板中列为“已收集未引用”。
  * **XSS 与链接安全**：Markdown 正文、`frozenEvidence[]` 所有元数据字段（`title`、`summary`、`source`）及离线 HTML 导出均经 HTML 转义/`DOMPurify` 清洗，所有外部链接严格校验仅允许 `http:` / `https:` 协议。

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: 在 `TradingAgents` 引擎内部把 ACP 伪装成 `ModelClient`
* **Pros**: 表面上可保留 `TradingAgents` 原有的 ReAct 循环（`src/agents/loop.ts`）、上下文历史裁剪（`elideOldest`）与现有终端 TUI。
* **Cons**: 存在根本抽象错位。ACP 暴露的是带有内置系统提示词与工具循环的完整 Agent 会话（`session/prompt`），而非无状态单步 `streamText` + 原始 `tool-call` 拦截接口。强行适配会导致工具拦截、上下文窗口裁剪、推理签名（`replay`）与 Token 预算控制失效。
* **Reason for Rejection**: ACP 与单步 `ModelClient` 处于不同抽象层级，强行封装会破坏核心金融执行循环并带来高维护成本。

### Alternative B: 用黑盒 MCP Server 包装整个 `TradingAgents` 流水线
* **Pros**: 可作为标准异步任务工具接入现有 MCP 客户端。
* **Cons**: 黑盒 MCP 内部仍需调用按 Token 计费的商业 LLM API，无法复用用户已购买的 Coding Agent 订阅套餐额度（Google AI Ultra、ChatGPT 套餐）。
* **Reason for Rejection**: 无法解决复用订阅套餐算力的核心目标。

### Alternative C: 无自建 UI 的寄生模式（仅发布 MCP + Skills 装进 `agy`/`codex` 原生界面）
* **Pros**: 零前端与本地中继守护进程开发量。
* **Cons**: 通用 Coding Agent 聊天框与终端界面不支持结构化研究进度时间线、可点击 `[1][2]` 证据溯源抽屉、悬空引用审计告警、离线自包含研报导出以及订阅限流后的跨引擎断点续跑。
* **Reason for Rejection**: 无法满足 CUJ 1–3 对研报审计阅读、限流跨引擎恢复与离线自包含导出的核心功能要求。

### Alternative D: 作为 PR 合入上游 `TradingAgents` 仓库
* **Pros**: 可直接共享上游仓库的代码与发布渠道。
* **Cons**: 上游 `TradingAgents` 15 项数据能力中有 12 项绑定 Tauric 商业 API，且其产品定位是直连商业模型 API 的独立 CLI，与“ACP Client + 独立 Web 工作台 + 去 Tauric 自由组合数据源”方向冲突。
* **Reason for Rejection**: 独立建仓可避免商业数据源耦合，并保持 ACP 工作台架构自主演进。

### Alternative E: 多 MCP 直连 ACP Agent + LLM 主动调用 `record_evidence`（无代理直连模式）
* **Pros**: 省去 Bridge 内置的 MCP 代理转发代码。
* **Cons**: ① 必须把 `longport-mcp` 凭证暴露给 ACP Agent 并依赖合作式 `session/request_permission` 拦截下单写工具，存在绕过与密钥泄露风险；② 要求 LLM 将上游长表重新输出进 `record_evidence`，导致订阅 Token 双倍消耗且允许 LLM 在落库前篡改/截断数值；③ 依赖各 ACP Agent 对多异构 `mcpServers[]` 注入的一致支持。
* **Reason for Rejection**: 同时破坏券商写工具隔离、引用完整性与订阅 Token 经济学，反而迫使增加多层补偿机制；改用 Bridge 内置薄透传代理在安全与复杂度上均更优。

### Alternative F: 重型语义统一网关（重写所有上游 MCP 为单一金融 Canonical Schema）
* **Pros**: 所有外部数据源对 Agent 呈现完全一致的字段结构。
* **Cons**: 每接入一个社区 MCP 或上游接口字段微调都需维护复杂的语义映射与清洗层，偏离项目核心差异化价值。
* **Reason for Rejection**: Phase 1 默认源（Yahoo + SEC EDGAR）直接内置于 Node MCP 保证精确 Schema，外部可选 MCP（如 `longport-mcp`）采用无 Schema 重写的薄透传代理即可兼顾安全性与低维护成本。

### Alternative G: 直接复用通用开源 ACP Web UI（如 `formulahendry/acp-ui`、`AgentWebUI`）作为最终前端
* **Pros**: 直接复用基础浏览器聊天框与 WebSocket 连接代码。
* **Cons**: 通用聊天界面不支持本地证据账本侧信道事件、可点击 `[1][2]` Citation Drawer、悬空引用审计与自包含研报视图；深度魔改外部仓库会带来持续上游同步冲突。
* **Reason for Rejection**: 仅参考其协议接入模式，前端基于 Vue 3 + Tailwind CSS + shadcn-vue 按金融研究工作台形态独立构建。

--------------------------------------------------------------------------------

## Risks, Limits & Mitigations

| 风险 / 限制 | 具体失效模式 | 缓解措施 |
| :--- | :--- | :--- |
| **间接 Prompt 注入与原生工具绕过** | 外部财报/新闻诱导 Coding Agent 调用本地 `bash` 读取敏感文件，或调用 `longport-mcp` 下单。 | ① `longport-mcp` 凭证留在 Bridge，写工具在 `tools/list` 物理隐藏且 `tools/call` 拒绝；② ACP `initialize` 零 `fs`/`terminal` 能力，权限回调默认拒绝原生 shell/写操作并记录 `tool.denied`；③ Agent 运行于独立 `0700` 空临时目录并启用 CLI 原生只读参数。 |
| **消费级订阅配额耗尽 / 限流** | 深度研究单次消耗大，中途触发 `agy`/`codex` 滚动窗口限流。 | ① MCP 返回硬上限 **12 KB**（超长内容存 SQLite 按需切片）；② 单轮硬上限 **10 分钟 / 30 次工具调用**；③ 每次证据调用即自动落库 SQLite，限流后支持切换另一 ACP 引擎并注入 <= 4 KB `priorEvidenceManifest` 续跑。 |
| **上游免费数据源限流或格式变动** | SEC EDGAR 超 10 req/s 返回 403/429，Yahoo Finance 接口偶发失败。 | 内置 SEC 令牌桶限流（<= 8 req/s）与强制 `User-Agent` 预检；任何上游失败自动写入 `DataGapRecord` 证据并向 UI 上报 `DATA_SOURCE_ERROR`，允许报告显式披露数据缺口而不中断整次研究。 |
| **外部 MCP 与量化工具 Schema 不匹配** | 外部可选 MCP 返回纯文本或异构 JSON，无法直接作为 `resolveReferences` 数值数组输入。 | Phase 1 默认内置纯 Node Yahoo/SEC 工具输出与 `compute/*` 严格对齐的 JSON 结构；外部 MCP 仅作补充行情/信息源，量化计算工具对非法切片路径返回明确错误提示而非静默算错。 |
| **ACP 客户端协议差异** | `agy` 与 `codex` 在 Streamable HTTP MCP 支持度或 CLI 只读参数上存在版本漂移。 | 通过 `stdio-shim` 兼容 stdio-only ACP 客户端；通过 `scripts/probe-real-cli.ts` 在编码前与发版前实测验证两个目标 CLI。 |
| **浏览器端回环劫持（CSWSH / DNS Rebinding）** | 恶意网页标签页尝试连接 `127.0.0.1` 的 WebSocket 或 `/mcp/<run_id>`。 | Web UI 同源托管 + `HttpOnly; SameSite=Strict` Cookie + 严格 `Host`/`Origin` 校验；MCP 端点采用 128-bit 随机能力路径并拒绝任何带 `Origin` 头的请求。 |

--------------------------------------------------------------------------------

## Non-Functional Requirements

### Security & Privacy
* **回环隔离**：`apps/bridge` 仅监听 `127.0.0.1`，禁止绑定 `0.0.0.0`。
* **凭证管理**：Longbridge 凭证与 SEC `User-Agent` 存于 `~/.anchor/credentials.json`（文件权限 `0600`），仅注入对应数据源模块或 Bridge 托管的外部 MCP 子进程环境，永不写入 `event_log`、`evidence_records`、`report_snapshots`，且 `GET /api/datasources` 仅返回脱敏状态（`{ configured: true, masked: "****" }`）。
* **渲染与导出安全**：所有 Markdown 与 `frozenEvidence[]` 元数据均经 `DOMPurify` / HTML 转义清洗，外部 URL 仅允许 `http:` / `https:` 协议。

### Performance, Latency & Token Economics
* **单次响应与运行硬上限**：单次 MCP 返回预览 <= `12 KB`；单次运行默认超时 `10 分钟`、最多 `30 次` MCP 工具调用；跨引擎续跑注入的 `priorEvidenceManifest` <= `4 KB`。
* **进程资源回收**：所有 ACP 子进程以 detached 进程组启动，取消/超时/退出时执行 `process.kill(-pid, "SIGTERM")` → `5s` 宽限 → `SIGKILL` 回收整个进程树。

### Rollout, Migration & Rollback
* **本地 SQLite 演进**：Phase 1 使用幂等 `CREATE TABLE IF NOT EXISTS` 与 `PRAGMA user_version = 1`；历史研报在 `report_snapshots` 中以带 `schemaVersion: 1` 的自包含冻结快照存储，确保未来升级后历史报告仍可完整打开与导出。

--------------------------------------------------------------------------------

## Additional Resources

* 前置头脑风暴 RFC：[acp-financial-workbench.md](./acp-financial-workbench.md)
* 参考量化计算与引用引擎仓库（Apache-2.0，基线 commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`）：[TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents)
* ACP 协议规范与官方 TypeScript SDK：[agentclientprotocol/typescript-sdk](https://github.com/agentclientprotocol/typescript-sdk)、[agentclientprotocol/registry](https://github.com/agentclientprotocol/registry)
* 主流开源 ACP 客户端与守护进程参考：[stablyai/orca](https://github.com/stablyai/orca)、[formulahendry/acp-ui](https://github.com/formulahendry/acp-ui)
* 上游开源金融 MCP 参考：[longportapp/longport-mcp](https://github.com/longportapp/longport-mcp)

## Future Improvements

* **Phase 2 客户端编排 4 专家 DAG**：在 `apps/bridge` 中引入阶段图编排（`StageGraph`），以最大并发 2 运行 Equity、Macro、Quant、Risk 独立 ACP 会话并汇总。
* **Phase 2 远端 ACP Registry 与社区数据源预设库**：支持从 `agentclientprotocol/registry` 动态发现新 ACP Agent，并扩展社区数据源预设库（如 FRED、AkShare、Tauric 可选源）。
* **Post-MVP OS 级沙箱加固与人工确认写操作**：按需增加可选的 OS 级敏感路径读拒绝包装，以及在 Bridge MCP 代理层支持经 Web UI 显式人工确认后放行特定写操作。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

本项目初始化为 **TypeScript Monorepo（`pnpm` workspaces、Node `>=22.13.0`、Biome、Vitest、Playwright）**，划分为 **4 个可独立构建与测试的增量阶段（Phase 1.1 – 1.4）**。所有移植自 `TauricResearch/TradingAgents`（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`）的文件均保留原 Apache-2.0 版权头并注明修改记录。

### 接口与数据契约规格（Zero-Decision 锁定）

#### 1. SQLite 完整 DDL（`apps/bridge/src/db/schema.ts`，驱动：`better-sqlite3`）
开启 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA user_version = 7;`（支持从 v2–v6 无损迁移并执行 `PRAGMA foreign_key_check`）：
* `research_sessions`: `id TEXT PRIMARY KEY, title TEXT NOT NULL, ticker TEXT, status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','AWAITING_CLARIFICATION','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')), preferred_agent TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`
* `session_turns`: 记录每轮研究状态（含 `AWAITING_CLARIFICATION`）、`approved_plan_turn_id`、`requested_config`、`actual_config` 与 `report_snapshot_id`
* `clarification_sets`: `id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, turn_id TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('created','pending','answered','cancelled')), created_at TEXT NOT NULL, expires_at TEXT, answered_at TEXT, answers_json TEXT`（索引：`idx_clarification_sets_session_status (session_id, status)`）
* `event_log`: `seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL`（索引：`idx_event_log_session_seq (session_id, seq)`）
* `evidence_records`: `evidence_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('data','compute','data_gap','agent_report')), source TEXT NOT NULL, title TEXT NOT NULL, url TEXT, as_of TEXT NOT NULL, summary TEXT NOT NULL, payload_json TEXT NOT NULL, content_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, evidence_id)`
* `report_snapshots`: `id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, schema_version INTEGER NOT NULL, bundle_json TEXT NOT NULL, created_at TEXT NOT NULL`
* `theses`: 个人投研资产库逻辑卡表（`id TEXT PRIMARY KEY, symbol TEXT NOT NULL, name TEXT, rating TEXT NOT NULL CHECK(rating IN ('buy','hold','avoid','neutral')), core_claim TEXT NOT NULL, assumptions_json TEXT NOT NULL DEFAULT '[]', kill_criteria_json TEXT NOT NULL DEFAULT '[]', baseline_price REAL, baseline_currency TEXT, baseline_at TEXT, source_session_id TEXT REFERENCES research_sessions(id) ON DELETE SET NULL, source_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')), review_outcome TEXT, review_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT`；索引：`idx_theses_status_updated`、`idx_theses_symbol_status_updated`）

#### 2. HTTP REST & WebSocket 契约（`apps/bridge/src/server/http-ws-server.ts`）
* **鉴权**：POST /auth/session 必须具有精确回环 Host 和同源 Origin；若有 Fetch Metadata，仅允许 same-origin fetch（mode cors/same-origin、dest empty、无 Sec-Fetch-User）。幂等返回 204、Cache-Control: no-store、Set-Cookie: anchor_sid_<port>=<random>; HttpOnly; SameSite=Strict; Path=/。端口后缀防止同一浏览器内多实例 Cookie 覆盖。旧 GET /auth/bootstrap?token=<once> 仍校验并消费一次性令牌、签发同一 Cookie 并 302 到首页。所有 /api/* 和 /ws 请求校验 Cookie、准确的 Host 及 Origin（GET/HEAD 可无 Origin）。Cookie 拒绝返回 401，REST 在业务路由前标记 X-Anchor-Auth: session-required；其余非法来源返回 403。仅明确收到该 REST 鉴权拒绝时单飞更新会话并最多重试一次；不因网络异常、超时或业务失败重放写请求。
* **REST API**：
  * GET /api/market/search?q=… → MarketSearchResponse（results，最多 12 条 symbol/name?/exchange?）；GET /api/market/quote?symbol=… → MarketQuoteResponse（symbol、quote 可空；price、currency、changePercent 可空、asOf 实际行情时间及可选 name）。查询词 1–80 字符，代码 1–32 字符，严格字符白名单；8 秒截止，GET 沿用会话 Cookie、Host/Origin 校验，响应 no-store，失败 502/504 统一数据源错误。行情只读，独立于冻结报告及研究证据。
  * 正式 Yahoo 研究取证与搜索/即时行情使用独立 CookieJar 及客户端，后者每个请求独立，避免共享 crumb 初始化 Promise 和取消信号影响其他研究/请求。Web 的 loadSession 仅应用最新导航并连接对应 WS，clearCurrentSession 取消待处理导航、断开 WS、清空当前会话；readSessionDetail 独立读取冻结历史，不切换当前会话。
  * `GET /api/preflight` → `{ agents: [{ id, available, command, authenticatedHint }], datasources: { yahoo: true, secEdgar: { configured, userAgentSet }, longport: { configured } } }`
  * `GET /api/sessions` / `POST /api/sessions`（`{ title?, ticker?, prompt, agentId, skillId }`）→ 创建并启动 `Research Session`
  * `GET /api/sessions/:id` → 先收敛已过期澄清状态，返回会话详情、最新 `ReportBundle`、全部 `evidence_records` 元数据及未过期 `pendingClarification`
  * `GET /api/sessions/:id/clarifications/:turnId` / `POST /api/sessions/:id/clarifications/:turnId/answer` → 支持单题与 1–3 题批量作答；若目标 turn 处于 `AWAITING_CLARIFICATION`，先预校验引擎可用性再消费澄清并自动续跑同一 turn（注入 `## User Clarification Answers`、禁再次 `ask_user`、保留原 `approvedPlanTurnId` 与 `requestedConfig`）；澄清挂起期间并发 `turns` / `resume` 返回 HTTP `409 Conflict`
  * `POST /api/sessions/:id/resume`（`{ agentId? }`）→ 切换或沿用引擎从 SQLite 证据账本续跑
  * `POST /api/sessions/:id/cancel` → 终止当前 ACP 进程组（或取消 `AWAITING_CLARIFICATION` 会话并收敛为 `INTERRUPTED`）
  * `GET /api/datasources` / `PUT /api/datasources` → 读写 `~/.anchor/credentials.json`（GET 返回脱敏掩码）
  * `GET /api/theses`（可选 `?status=active|archived&symbol=<SYM>`） / `POST /api/theses` / `PATCH /api/theses/:id` / `DELETE /api/theses/:id` → 个人投研资产库逻辑卡 CRUD（严格 Zod 校验、回环 Cookie 鉴权与同源 `Origin` CSRF 保护、405 附带标准 `Allow` 头、`no-store`）
* **WebSocket（`GET /ws`）**：
  * 客户端帧：`{ type: "subscribe", sessionId, lastSeq }`、`{ type: "ping" }`
  * 服务端帧：`{ type: "event", event: WorkbenchEvent }`、`{ type: "pong" }`

#### 3. Bridge MCP 工具清单（`apps/bridge/src/mcp/`，底层 `Server` API）
* **内置数据源与澄清交互工具**：`yahoo_quote`、`yahoo_price_history`、`yahoo_find_instrument`、`eastmoney_fund_flow`、`yahoo_profile`、`yahoo_estimates`、`yahoo_comps`、`yahoo_ownership`、`markets`、`macro_series`、`ask_user`
  * **免费多市场数据源与零依赖受控 HTTP 路由（`market-router.ts` / `eastmoney_fund_flow`）**：行情报价、历史 K 线与标的检索统一接入 Market Fallback 路由（支持 `source: "auto"` 自动降级与显式 `source`），零新增第三方 HTTP 依赖，全部通过受控 `safe-fetch.ts`（HTTPS 官方域名白名单、`redirect: "error"`、4 MiB 响应上限、`AbortSignal` 超时联动）与共享 per-host `rate-limiter.ts` 访问：腾讯行情（A/港股实时报价与双列复权日线）、东方财富（A/港股报价、双列复权 K 线、中文检索与独立 `eastmoney_fund_flow` 五档主力资金流）、新浪财经（美股不复权日线兜底，标注 `priceBasis: "unadjusted"` 且禁入复权收益计算）、OKX V5 / Binance V3（加密货币 USDT 现货报价与 K 线，3.5 秒超时快速降级 Yahoo，严格保持 `USDT` 与 `USD` 币种隔离）。`ParquetPriceStore` 按 `provider` 子目录隔离缓存；`GET /api/datasources` 返回 `freeMarketSources` 只读状态列表供前端展示；`evidence-view.ts` 对全部新增源执行白名单字段与官方 HTTPS 链接投影。
  * **FRED 公共 CSV 宏观源与本地磁盘缓存（`macro_series`）**：在 BLS（`CUSR0000SA0`、`LNS14000000`）与 Treasury（`DGS1`..`DGS30`）之外扩展 13 个免 Key 白名单 FRED 序列（`GDPC1`、`PAYEMS`、`ICSA`、`PCEPILFE`、`CPILFESL`、`T10YIE`、`T5YIE`、`DFF`、`SOFR`、`T10Y2Y`、`BAMLH0A0HYM2`、`BAMLC0A0CM`、`VIXCLS`），固定请求 `https://fred.stlouisfed.org/graph/fredgraph.csv?id=<ID>`、`redirect: "error"`、15 秒超时与 10 MiB 响应体上限；过滤 `"."`/非有限值并按输出窗口记录 `missingPeriods`。本地磁盘 TTL 缓存目录解析为 `ANCHOR_MARKET_DATA_DIR/macro`（缺省 `~/.anchor/market-data/macro`，`NODE_ENV === "test"` 默认禁用），采用 `.tmp` + `rename` 原子写（TTL：daily 6h / weekly 24h / monthly & quarterly 72h），损坏 JSON 降级为实时拉取。
  * **Yahoo 市场视图扩容（`markets`）与安全投影**：`MARKET_PRESETS` 扩展至 7 组（`major_indices`、`sector_etfs`、`fx_commodity`、`vix_term_structure`、`cross_asset`、`commodities`、`global_indices`）；`vix_term_structure` 按 `^VIX` 与 `^VIX3M` 计算 `termStructure`（`contango`/`backwardation`/`flat`/`unknown` 及 5 点曲线）。`evidence-view.ts` 对 `macro:series` 核验 `seriesId` 对应的 `source`/`frequency`/`unit`、合法 UTC 日期与精确 FRED CSV URL；对 `yahoo:markets` 执行 `yahooMarketsView` 严格白名单投影（限 `user_symbols`/7 组预设/`yahoo_screener:<safe>`、`rows` 上限 50、固定 `https://finance.yahoo.com/markets/` 及 `termStructure` 4 态校验）。
  * **`ask_user` 澄清交互**：仅主研究且 `allowClarification !== false` 可用（单轮最多 1 次，1–3 题、每题 2–4 选项、支持 `allowCustom`/`option.custom`）；`RunManager` 先原子清理运行态与落库 `AWAITING_CLARIFICATION` 再广播 `question.asked` 与 `session.state`，前端 `ClarificationCard` 支持刷新恢复与提交答案自动续跑。
  * 公司画像固定请求 price、assetProfile、summaryProfile、summaryDetail、defaultKeyStatistics、financialData。分析师预期固定请求 price、financialData、earningsTrend、recommendationTrend、earningsHistory、calendarEvents。仅接受经 price.symbol 核验的同标的数据。预测保留当前/下一季及当前/下一年、最近四个历史季度和四个月评级计数，供应商财期、GAAP/non-GAAP 方法、各模块显式币种、原始比例及单位。目标价期限、日历共识币种及财期和财务快照报告期未提供时明确记录缺口，不从报价日期推算。asOf/collectedAt 为采集时点，observedAt 为未知，quoteMarketTime 单独记录。
  * 研究 MCP 以 15 秒截止和独立 CookieJar 调用 Yahoo Finance。验证值范围、区间顺序、日期、计数及有界长度；有效部分与关联缺口分别落入 SQLite，MCP 返回 coverageGapId 和 coverage.missing，整项失败仅写 data_gap。12KB 预览外可通过 get_evidence 召回。冻结/事件/REST 使用经标的、来源及字段值校验的公开投影，保留数值、币种、日期与枚举，省略自由文本。旧报价工具及证据契约继续有效。
  * 显式零分析师计数清除同组目标价、评级或 EPS/营收共识；零 EPS 覆盖同时清除 EPS 趋势及修正计数。保留已知零覆盖及缺口（完全无有效数据时在 data_gap 中记录）。预测财期按采集日校验合理时效，允许已结束待发布财期。相邻季/年分别须相隔 60–122 / 330–400 天，同一季度与财年可共享截止日；冲突相邻财期均剔除。0q、+1q、0y、+1y 的日期相对采集日分别限于 [-120,110]、[-50,220]、[-180,380]、[150,780] 天。日历日期缺失时保留有效 EPS/营收共识，明确币种、财期、计数和日期缺口。ETF 的 defaultKeyStatistics.totalAssets/yield 保留原单位口径（yield 为 fraction，资产币种及报告期未知），不因其他模块缺失而丢弃。
  * SEC filing narrative uses `sec_filing_section` for verified 10-K/Q MD&A and risk factors with bounded pagination.
  * yahoo_comps({ticker, peers}) 使用上述 profile 固定字段与每标的来源 URL、采集/报价时间及财期，3–8 个用户指定 peers 经大小写规范化、去重和排除目标后仍须至少 3 个。最多 9 个独立请求，共享 15 秒截止；只接受 EQUITY 与已知一致报价/summaryDetail/financialData 币种。按 trailingPE、summaryDetail.forwardPE、priceToSalesTrailing12Months、priceToBook、enterpriseToRevenue、enterpriseToEbitda 分别计算有效 peers 数、中位数、min/max 及 (目标/中位数−1)×100；正且有限的有界倍数，已知非正分母及非正 EV 排除，未知精确财期/预测方法明确披露。统计逐指标取样；零样本结果为 null；目标无有效估值仅 gap，部分有效 data 关联 gap。
  * yahoo_ownership({ticker}) 固定 Yahoo price、institutionOwnership、fundOwnership、majorHoldersBreakdown、insiderTransactions，列表各限 30 条。股数与计数为整数、比例为 fraction、provider 市值原值且币种未知；持仓 reportDate、交易 startDate、quoteMarketTime 与 collectedAt 各自独立，大股东报告日期未知。无字段、行异常、截断或缺源均留 gap；仅覆盖供应商当前有界列表，完整 13F/Form 4/历史持仓缺失。两工具共用 run-scoped MCP、证据账本、12KB 预览、get_evidence 和公开冻结/事件投影；自由文本持仓名称、交易描述只留于 MCP 原始证据，公开投影仅固定字段并重算可比统计。

* **内置量化工具**（输入字段支持 `{"ref":"ev_<8hex>","path":"..."}`，在 `CallToolRequestSchema` 中先执行 `resolveReferences` 再 Zod 校验）：`quant_dcf`（`valuation.ts`：`dcfOf`、`waccOf`）、`quant_risk`（`risk.ts`：波动率、夏普、最大回撤、VaR）、`quant_series`（`series.ts`：序列对齐与收益率）
* **证据读取工具**：`get_evidence({ evidenceId, path? })`、`list_evidence()`
* **Longbridge 只读白名单（薄透传代理，`longport_` 前缀）**：仅允许 `quote`、`static_info`、`candlesticks`、`intraday`、`depth`、`brokers`、`trades`、`option_chain_expiry_date_list`、`option_chain_info_by_date`、`capital_flow`、`capital_distribution`、`market_temperature`、`trading_session`、`trading_days`；所有未列入白名单的工具（含 `submit_order`、`cancel_order`、`replace_order` 等）在 `tools/list` 隐藏且在 `tools/call` 返回 `ToolNotAllowedError`。

---

### Target Files to Create/Modify（按增量阶段分组）

#### Phase 1.1: 仓库根配置与 `packages/shared`（验证门禁：`pnpm --filter @anchor/shared build && pnpm --filter @anchor/shared test`）

1. **Workspace Root Configs** — `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.config.ts`, `biome.json`, `README.md` (Create)
   * **Type / Scope**: Monorepo Config & Docs
   * **Proposed Changes**: 声明 `packages/*` 与 `apps/*` 工作区、Node `>=22.13.0`、共享 devDependencies（`typescript`、`vitest`、`@vitest/coverage-v8`、`@playwright/test`、`@biomejs/biome`、`tsx`）；`vitest.config.ts` 配置核心模块分支覆盖率 >= 85% 阈值；`biome.json` 通过 `linter.rules.style.noRestrictedImports` 针对 `apps/web/**` 禁止导入 `@anchor/bridge` 与跨目录相对路径 `../../apps/bridge/**`；`README.md` 说明前置依赖、快速启动与安全模型。
2. **`packages/shared/package.json`** & **`packages/shared/tsconfig.json`** (Create)
   * **Type / Scope**: Shared Contracts Package Config
   * **Proposed Changes**: 声明 `@anchor/shared`（仅依赖 `zod` v4，零框架与 I/O 依赖）。
3. **`packages/shared/src/events.ts`**, **`packages/shared/src/evidence.ts`**, **`packages/shared/src/api.ts`**, **`packages/shared/src/index.ts`** (Create)
   * **Type / Scope**: Shared Schemas & Types
   * **Proposed Changes**: 定义 `WorkbenchEvent`（含 `seq`/`sessionId`/`timestamp`/`schemaVersion` 信封与全部 7 类事件载荷）、`EvidenceRecord`、`ReportBundle`（含 `audit: { validCitations, missingCitations, unusedEvidenceIds }`）、REST/WS 请求响应 Schema 及 `AgentProfile` / `DatasourceConfig` 类型。
4. **`packages/shared/src/citations.ts`** (Create)
   * **Type / Scope**: Pure Citation Numbering & Audit Module
   * **Proposed Changes**: 移植自 `TradingAgents/src/contracts/citations.ts`（`citedIds`、`numberCitations`）与 `TradingAgents/src/tools/evidence-store.ts`（`citationsOf`），将 ID 正则改为 `/ev_[0-9a-f]{8}/g`、移除数字范围展开，并返回 `{ numberedMarkdown, sources, missingCitations, unusedEvidenceIds }`。
5. **`packages/shared/test/citations.test.ts`** (Create)
   * **Type / Scope**: Unit Test
   * **Proposed Changes**: 覆盖正常 `[ev_<8hex>]` 顺序编号、同括号多引用、重复引用、悬空 ID 识别与 `unusedEvidenceIds` 计算。

#### Phase 1.2: `apps/bridge` 数据库、内置金融源、量化工具与薄透传代理（验证门禁：`pnpm --filter @anchor/bridge test:unit`）

6. **`apps/bridge/package.json`** & **`apps/bridge/tsconfig.json`** (Create)
   * **Type / Scope**: Bridge Package Config
   * **Proposed Changes**: 声明 `@anchor/bridge`，显式依赖 `@agentclientprotocol/sdk`（`>=2.0.0`）、`@modelcontextprotocol/sdk`、`@anchor/shared`、`better-sqlite3`、`@types/better-sqlite3`、`yahoo-finance2`、`ws`、`@types/ws`、`yaml`。
7. **`apps/bridge/src/db/schema.ts`** & **`apps/bridge/src/db/repository.ts`** (Create)
   * **Type / Scope**: Single SQLite Owner
   * **Proposed Changes**: 初始化 SQLite（WAL、`busy_timeout=5000`、`foreign_keys=ON`、`PRAGMA user_version=1`），实现 4 张表 CRUD、`ev_<8hex>` 幂等写入、`event_log` 顺序追加与启动时僵尸 `RUNNING` → `INTERRUPTED` 对账。
8. **`apps/bridge/src/config/credentials.ts`** & **`apps/bridge/src/config/mcp-presets.ts`** (Create)
   * **Type / Scope**: Credentials & Allowlist Config
   * **Proposed Changes**: 读写 `0600` 权限 `~/.anchor/credentials.json`（含 GET 脱敏）；定义 `longport-mcp` 只读工具白名单数组与上游进程启动配置。
9. **`apps/bridge/src/mcp/compute/series.ts`**, **`apps/bridge/src/mcp/compute/valuation.ts`**, **`apps/bridge/src/mcp/compute/risk.ts`** (Create)
   * **Type / Scope**: Pure Quant Engine (Ported)
   * **Proposed Changes**: 直接移植 `TradingAgents/src/compute/{series,valuation,risk}.ts`（commit `1d94c9c3`），保留 Apache-2.0 版权头，零额外依赖。
10. **`apps/bridge/src/mcp/references.ts`** (Create)
    * **Type / Scope**: Reference Resolution Module
    * **Proposed Changes**: 移植 `TradingAgents/src/tools/references.ts`，更新 `ID = /^ev_[0-9a-f]{8}$/`，剥离 `at: { run, step }` / `pending` / `localOnly` 检查，直接从 `repository.ts` 读取 `(sessionId, evidenceId)` 原始载荷。
11. **`apps/bridge/src/mcp/providers/yahoo.ts`** & **`apps/bridge/src/mcp/providers/sec-edgar.ts`** (Create)
    * **Type / Scope**: Built-in Pure-Node Data Sources
    * **Proposed Changes**: 实现 `yahoo_quote`/`yahoo_price_history`（基于 `yahoo-finance2`）与 `sec_company_facts`/`sec_filings`（基于原生 `fetch` + <= 8 req/s 令牌桶限流 + 强制 `User-Agent`）。
12. **`apps/bridge/src/mcp/passthrough-proxy.ts`** (Create)
    * **Type / Scope**: Thin Passthrough MCP Proxy
    * **Proposed Changes**: 使用 `@modelcontextprotocol/sdk` `Client` 托管 `longport-mcp` 等可选外部 MCP 子进程，在 `tools/list` 按白名单物理过滤并在 `tools/call` 拒绝非白名单工具；对每次成功响应自动落库 SQLite 铸造 `ev_<8hex>` 并截断预览至 `<= 12 KB`，对失败响应自动记录 `DataGapRecord`。
13. **`apps/bridge/src/mcp/server.ts`** & **`apps/bridge/src/mcp/stdio-shim.ts`** (Create)
    * **Type / Scope**: Run-Scoped Streamable HTTP MCP Server & Stdio Shim
    * **Proposed Changes**: 基于 `@modelcontextprotocol/sdk` 底层 `Server` API 暴露 `/mcp/:runId`（校验 `Host: 127.0.0.1:<port>` 且拒绝 `Origin` 头），统一注册内置数据源、量化工具（pre-Zod `resolveReferences`）、`get_evidence`/`list_evidence` 与透传代理工具；`stdio-shim.ts` 通过 `ANCHOR_MCP_URL` 环境变量转发 JSON-RPC 并处理非 200 错误。
14. **`apps/bridge/test/mcp-server.test.ts`**, **`apps/bridge/test/passthrough-proxy.test.ts`**, **`apps/bridge/test/repository.test.ts`** (Create)
    * **Type / Scope**: Unit & Integration Tests
    * **Proposed Changes**: 验证自动证据落库与 12 KB 截断、`get_evidence` 切片与非法路径报错、按引用执行 `quant_dcf`/`quant_risk`、Mock `longport-mcp` 写工具在 `tools/list` 不可见且 `tools/call` 被拒、`stdio-shim` 上游报错处理，以及 SQLite 僵尸会话对账。

#### Phase 1.3: `apps/bridge` ACP 温会话运行器与 HTTP/WS 守护进程（验证门禁：`pnpm --filter @anchor/bridge test`）

15. **`apps/bridge/src/skills/equity-full-analysis.md`**, **`apps/bridge/src/skills/company-snapshot.md`**, **`apps/bridge/src/skills/loader.ts`** (Create)
    * **Type / Scope**: Research Skills & Loader
    * **Proposed Changes**: 使用 `yaml` 解析 Frontmatter，定义单标的顺序分析 SOP（指示 Agent 直接调用内置/代理工具获取 `ev_<8hex>`、量化计算必须传入 `{"ref":"ev_<8hex>"}`、结论按 `[ev_<8hex>]` 标注）。
16. **`apps/bridge/src/acp/agent-profiles.ts`** & **`apps/bridge/src/acp/permission-gate.ts`** (Create)
    * **Type / Scope**: Agent Profiles & ACP Permission Policy
    * **Proposed Changes**: 维护 `agy` 与 `codex` 静态配置表（CLI 检测命令、只读参数、限流错误匹配正则）并合并可选 `~/.anchor/agents.json`；`permission-gate.ts` 对 ACP `session/request_permission` 仅放行本地 `/mcp/:runId` 工具，默认拒绝所有原生 `bash`/shell/文件写入请求并记录 `tool.denied`。
17. **`apps/bridge/src/acp/session-runner.ts`** & **`apps/bridge/src/orchestrator/run-manager.ts`** (Create)
    * **Type / Scope**: Warm ACP Session Driver & Run Manager
    * **Proposed Changes**: 基于 `@agentclientprotocol/sdk`（`>=2.0.0`）+ `ndJsonStream` 在独立 `0700` 空临时目录启动 ACP 进程（`initialize` 零 `fs`/`terminal` 能力、`session/new` 注入唯一 MCP 端点、`session/prompt`），将原始 `session/update` 映射为 `WorkbenchEvent`；`run-manager.ts` 管理单温会话、10 分钟 / 30 次调用硬上限、detached 进程组 `kill(-pid)` 回收、错误归一，以及限流后切换引擎并注入 <= 4 KB `priorEvidenceManifest` 续跑。
18. **`apps/bridge/src/server/http-ws-server.ts`** & **`apps/bridge/src/cli.ts`** (Create)
    * **Type / Scope**: Relay HTTP/WS Server & CLI Entrypoint
    * **Proposed Changes**: 绑定 `127.0.0.1:<port>`，实现同源自动会话 Cookie 鉴权（兼容一次性 Bootstrap）、同源托管 `apps/web/dist`、REST API 与 WebSocket `lastSeq` 回放；`cli.ts` 统一启动数据库、MCP 服务、HTTP/WS 服务并打开浏览器。
19. **`apps/bridge/test/mock-acp-agent.ts`**, **`apps/bridge/test/run-manager.test.ts`**, **`apps/bridge/test/http-ws-security.test.ts`** (Create)
    * **Type / Scope**: Bridge Integration & Security Tests
    * **Proposed Changes**: Mock ACP 进程覆盖正常出报告、模拟限流后切换引擎续跑、权限回调拒绝 `bash`/文件写、跨站 `Origin` 与未鉴权 Cookie/MCP 请求返回 401/403。

#### Phase 1.4: `apps/web` 前端与端到端验证（验证门禁：`pnpm -r build && pnpm lint && pnpm test && pnpm test:e2e`）

20. **`apps/web/package.json`**, **`apps/web/tsconfig.json`**, **`apps/web/vite.config.ts`**, **`apps/web/tailwind.config.ts`**, **`apps/web/components.json`**, **`apps/web/index.html`**, **`apps/web/src/index.css`** (Create)
    * **Type / Scope**: Vue 3 + Tailwind + shadcn-vue Build Config
    * **Proposed Changes**: 配置 Vue 3 + Vite + Tailwind CSS + shadcn-vue，依赖 `@anchor/shared`、`marked`、`dompurify`、`lucide-vue-next`（不引入 Pinia）。
21. **`apps/web/src/components/ui/`**（`Sheet`, `Collapsible`, `Tabs`, `Card`, `Badge`, `Alert`, `Button`）(Create)
    * **Type / Scope**: shadcn-vue UI Primitives
    * **Proposed Changes**: 通过 `shadcn-vue` CLI 生成基础无障碍 UI 原语。
22. **`apps/web/src/composables/useBridgeClient.ts`** (Create)
    * **Type / Scope**: REST & WebSocket Singleton State Composable
    * **Proposed Changes**: 基于 Vue 3 `ref`/`reactive` 管理同源 Cookie REST 请求、WebSocket 断线重连与 `lastSeq` 增量事件回放。
23. **`apps/web/src/components/OnboardingWizard.vue`**, **`DataSourceSettings.vue`**, **`StageTimeline.vue`**, **`RawTraceDrawer.vue`**, **`ReportReader.vue`**, **`CitationDrawer.vue`**, **`apps/web/src/App.vue`**, **`apps/web/src/main.ts`** (Create)
    * **Type / Scope**: Workbench UI Components
    * **Proposed Changes**: 实现环境预检、数据源配置（含 Longbridge 只读白名单说明与脱敏展示）、结构化进度时间线、折叠原始 ACP Trace、基于 `@anchor/shared` 的可点击 `[1][2]` 研报阅读器与 `Sheet` 证据抽屉（对所有证据字段做 XSS 转义与 `http:`/`https:` 协议校验）。
24. **`apps/web/src/utils/export-report.ts`** (Create)
    * **Type / Scope**: Self-Contained Report Export Utility
    * **Proposed Changes**: 基于冻结 `ReportBundle` 生成单文件离线 HTML（含 `DOMPurify` 清洗、内嵌样式与完整来源附录）、Markdown 下载与 `@media print` PDF 打印触发。
25. **`apps/web/test/report-reader.test.ts`**, **`apps/web/test/export-report.test.ts`**, **`apps/web/test/use-bridge-client.test.ts`** (Create)
    * **Type / Scope**: Frontend Unit Tests
    * **Proposed Changes**: 覆盖引用编号渲染、Citation Drawer 交互、悬空引用告警、`javascript:` URL 与 `<script>` XSS 清洗、WS 断线 `lastSeq` 补发，以及导出 HTML 不含 `127.0.0.1` 依赖。
26. **`e2e/workbench.spec.ts`** & **`scripts/probe-real-cli.ts`** (Create)
    * **Type / Scope**: Playwright E2E & Real CLI Smoke Probe
    * **Proposed Changes**: `workbench.spec.ts` 使用 Playwright 驱动真实浏览器连接 Mock ACP Bridge 跑通 CUJ 1/2/3；`scripts/probe-real-cli.ts` 针对本机真实 `agy`/`codex` 执行单标的（`AAPL`）冒烟探针。

### Verification Plan

* **Compilation/Build**: `pnpm -r build` 与 `pnpm typecheck`（`shared`、`bridge`、`web` 零编译错误，无循环依赖）。
* **Unit Tests & Coverage**: `pnpm test --coverage`（Vitest + `@vitest/coverage-v8`），要求核心安全与数据完整性模块（`shared/citations`、`bridge/db/repository`、`bridge/mcp/passthrough-proxy`、`bridge/mcp/references`、`bridge/acp/permission-gate`、`bridge/orchestrator/run-manager`）分支覆盖率 **>= 85%**。
* **Static Analysis & Linting**: `pnpm lint`（Biome 全量通过，并验证 `apps/web` 无越权导入 `apps/bridge`）。
* **E2E Tests**: `pnpm test:e2e`（Playwright + `mock-acp-agent.ts`）验证：
  1. CUJ 1：完整取数 → 自动铸造 `ev_<8hex>` → 按引用量化计算 → Web UI 渲染 `[1][2]` 与 Citation Drawer → 导出自包含离线 HTML；
  2. CUJ 2：刷新浏览器事件无丢失；模拟限流后切换引擎从 SQLite 证据清单续跑；
  3. CUJ 3：模拟恶意 Prompt 触发 `longport_submit_order`（在 `tools/list` 不可见且 `tools/call` 被拒）与 `bash`（被 ACP 权限回调拒绝并记录 `tool.denied`）。
* **Real CLI Probe（手动/夜间集成验证）**：运行 `pnpm tsx scripts/probe-real-cli.ts --agent agy --ticker AAPL` 与 `--agent codex --ticker AAPL`，通过标准：退出码为 `0`、产出冻结 `ReportBundle`、包含 >= 2 条已落库 `evidence_records`、`audit.missingCitations.length === 0`，且成功导出离线 HTML。

--------------------------------------------------------------------------------

<!-- Provenance: Revised after Consolidated EGM Review (Stages 5-9). -->

*Drafted & Revised with EGM*
