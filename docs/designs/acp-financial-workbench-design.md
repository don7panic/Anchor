# Standalone ACP-Driven Financial Research Web Workbench

* **Author:** don7panic
* **Status:** Proposed (Revised after Consolidated EGM Review)
* **Date:** 2026-12-19

--------------------------------------------------------------------------------

## Overview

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
  * **引用编号引擎**：从 [TradingAgents](https://github.com/TauricResearch/TradingAgents)（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`，Apache-2.0）移植 `src/contracts/citations.ts`（`citedIds`、`numberCitations`）与 `src/tools/evidence-store.ts`（`citationsOf`），将正则从 `e[1-9]\d*` 改为 `/ev_[0-9a-f]{8}/g` 并移除数字范围展开（哈希 ID 不可做整数区间展开），适配本项目的 `EvidenceRecord` 字段。

#### B. Bridge 托管的单 MCP 端点与薄透传代理（`apps/bridge` 内嵌）
* **单一能力路径鉴权**：监听 `http://127.0.0.1:<port>/mcp/<run_id>`，其中 `<run_id>` 为每次 ACP 会话生成的 128-bit 密码学随机十六进制串（在内存中映射至 `session_id`）。端点强制校验 `Host: 127.0.0.1:<port>` 并拒绝任何携带 `Origin` 头的请求（防止浏览器 DNS Rebinding 与跨站请求）。针对仅支持 `stdio` MCP 的 ACP Agent，提供薄 `stdio-shim` 进程通过环境变量 `ANCHOR_MCP_URL` 转发至同一本地 HTTP 端点。
* **内置纯 Node 22 默认数据源（零 Python/`uvx` 依赖）**：
  * `yahoo_quote` / `yahoo_price_history`：基于 `yahoo-finance2` npm 包，输出结构化数值数组（`dates`、`closes` 等），与量化工具输入直接对齐。
  * `sec_company_facts` / `sec_filings`：使用 Node 原生 `fetch` 调用 SEC EDGAR 官方 JSON 接口（强制携带用户配置的合规 `User-Agent` 并做 <= 8 req/s 令牌桶限流），返回带 SEC 原文 URL 的结构化财报摘要与关键科目。
* **内置确定性量化计算工具（按引用传参）**：
  * Phase 1 仅移植 CUJ 1 所需的 **3 个零外部依赖纯数学模块**（均来自 `TradingAgents/src/compute/` @ `1d94c9c3`）：`series.ts`、`valuation.ts`（`dcfOf` / `waccOf`，原生接受纯数值数组，无 XBRL 硬编码）、`risk.ts`（收益率、波动率、夏普、最大回撤、VaR）。
  * 移植 `TradingAgents/src/tools/references.ts`（`resolveReferences`），将 `ID` 正则改为 `/^ev_[0-9a-f]{8}$/`，移除原引擎特有的 `at: { run, step }` / `pending` / `localOnly` 检查，改为直接从 SQLite 按 `(session_id, evidence_id)` 读取原始载荷。
  * **MCP SDK 底层注册模式**：使用 `@modelcontextprotocol/sdk` **底层 `Server` API**（`setRequestHandler(ListToolsRequestSchema, ...)` 与 `CallToolRequestSchema`），避免高阶 `McpServer.registerTool()` 在 handler 之前执行 Zod 校验而拒绝 `{"ref": "ev_<8hex>", "path": "..."}` 传参。每个量化工具在 `CallToolRequestSchema` 入口先执行 `resolveReferences`，再进行 Zod 校验与计算。
* **外部可选 MCP 薄透传代理（针对 `longport-mcp` 等）**：
  * `apps/bridge` 使用 `@modelcontextprotocol/sdk` 的 `Client` 自行拉起并托管已启用的外部 MCP 子进程（凭证仅通过 Bridge 注入该子进程环境，不暴露给 ACP Agent）。
  * **`tools/list` 物理过滤**：仅合并暴露预设只读白名单中的工具（命名空间加前缀 `longport_`）；所有交易/下单/撤单/资金写工具在列表层即被剔除，Agent 不可见。
  * **`tools/call` 自动落库与截断**：校验工具名必须在白名单内后原样转发调用。拿到原始响应后在 Bridge 侧计算 `evidence_id = "ev_" + sha256(session_id + ":" + canonicalJson(payload)).slice(0, 8)`（按 `(session_id, evidence_id)` 幂等去重写入 SQLite），向前端推送 `evidence.recorded` 事件，仅向 Agent 返回 `{ evidenceId, source, asOf, preview }`（正文硬上限 **12 KB**，超出部分提示 Agent 通过 `get_evidence(evidenceId, path)` 切片按需读取）。若上游调用失败或限流，代理自动写入一条 `kind: "data_gap"` 的 `EvidenceRecord` 并返回其 `ev_<8hex>` 句柄，不再需要 Agent 手动调用 `record_evidence` 或 `record_data_gap`。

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
  * 启动时 `cli.ts` 生成 256-bit 一次性启动令牌并打开 `http://127.0.0.1:<port>/auth/bootstrap?token=<once>`；服务端校验后签发 `HttpOnly; SameSite=Strict; Path=/` 会话 Cookie 并重定向至 `/`。后续所有 REST 与 WebSocket 请求统一通过 Cookie + 严格 `Host`/`Origin` 头校验，原生兼容浏览器 `WebSocket` API 与关闭标签页重开场景。

#### D. 专属金融 Web 工作台（`apps/web`）
* **技术栈**：Vue 3 + Vite + Tailwind CSS + shadcn-vue，状态管理直接使用 **Vue 3 Composition API 单例 Composable（`ref`/`reactive`）**，不引入 Pinia；Markdown 渲染采用 `marked` + `DOMPurify`。
* **产品信息架构：极简双栏 + 3 态互斥主画布（渐进式披露）**：
  * **左侧常驻侧栏（桌面端固定窄栏，移动端抽屉）**：顶部 `+ 新建研究` 主按钮、历史研报列表（标题、标的徽章、状态点）、底部紧凑**环境状态胶囊**（点击在抽屉中打开环境预检或数据源设置，平时不占用主画布）。
  * **状态 1 — 研究启动页（Home）**：主画布仅呈现居中 Hero 标题 + 统一研究输入框（底栏内联切换研究深度、AI 引擎与可选标的）+ 3 个一键示例快捷卡片，**绝不堆叠空的报告区、空进度面板或原始日志**；若检测到 401 未鉴权（直接访问 `/` 未走 Bootstrap 链接）或无可用本地 AI 引擎，在输入框上方展示单条清晰的可操作引导卡。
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
开启 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA user_version = 1;`：
* `research_sessions`: `id TEXT PRIMARY KEY, title TEXT NOT NULL, ticker TEXT, status TEXT NOT NULL CHECK(status IN ('IDLE','RUNNING','PAUSED_QUOTA','INTERRUPTED','COMPLETED','FAILED')), preferred_agent TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`
* `event_log`: `seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL`（索引：`idx_event_log_session_seq (session_id, seq)`）
* `evidence_records`: `evidence_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('data','compute','data_gap')), source TEXT NOT NULL, title TEXT NOT NULL, url TEXT, as_of TEXT NOT NULL, summary TEXT NOT NULL, payload_json TEXT NOT NULL, content_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, evidence_id)`
* `report_snapshots`: `id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE, schema_version INTEGER NOT NULL, bundle_json TEXT NOT NULL, created_at TEXT NOT NULL`

#### 2. HTTP REST & WebSocket 契约（`apps/bridge/src/server/http-ws-server.ts`）
* **鉴权**：`GET /auth/bootstrap?token=<once>` 校验一次性令牌后设置 `Set-Cookie: anchor_sid=<signed>; HttpOnly; SameSite=Strict; Path=/` 并 302 重定向至 `/`；其余 `/api/*` 与 `/ws` 均校验 Cookie + `Host: 127.0.0.1:<port>` + 同源 `Origin`，失败返回 `401` / `403`。
* **REST API**：
  * `GET /api/preflight` → `{ agents: [{ id, available, command, authenticatedHint }], datasources: { yahoo: true, secEdgar: { configured, userAgentSet }, longport: { configured } } }`
  * `GET /api/sessions` / `POST /api/sessions`（`{ title?, ticker?, prompt, agentId, skillId }`）→ 创建并启动 `Research Session`
  * `GET /api/sessions/:id` → 返回会话详情、最新 `ReportBundle` 与全部 `evidence_records` 元数据
  * `POST /api/sessions/:id/resume`（`{ agentId? }`）→ 切换或沿用引擎从 SQLite 证据账本续跑
  * `POST /api/sessions/:id/cancel` → 终止当前 ACP 进程组
  * `GET /api/datasources` / `PUT /api/datasources` → 读写 `~/.anchor/credentials.json`（GET 返回脱敏掩码）
* **WebSocket（`GET /ws`）**：
  * 客户端帧：`{ type: "subscribe", sessionId, lastSeq }`、`{ type: "ping" }`
  * 服务端帧：`{ type: "event", event: WorkbenchEvent }`、`{ type: "pong" }`

#### 3. Bridge MCP 工具清单（`apps/bridge/src/mcp/`，底层 `Server` API）
* **内置数据源工具**：`yahoo_quote`、`yahoo_price_history`、`sec_company_facts`、`sec_filings`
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
    * **Proposed Changes**: 绑定 `127.0.0.1:<port>`，实现一次性 Bootstrap Cookie 鉴权、同源托管 `apps/web/dist`、REST API 与 WebSocket `lastSeq` 回放；`cli.ts` 统一启动数据库、MCP 服务、HTTP/WS 服务并打开浏览器。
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
