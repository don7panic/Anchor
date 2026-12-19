# Anchor Phase 2 技术设计：完整 TradingAgents 投研骨架与对话式工作台 (`01-design.md`)

* **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`，集成基线分支 `main`）
* **上游参考基线**：`TauricResearch/TradingAgents`（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`，Apache-2.0）
* **约束规范**：严格遵守 [Anchor/AGENTS.md](../../../AGENTS.md) 全部架构红线、安全红线与覆盖率门禁。

---

## 1. 背景与 Phase 2 核心目标

Phase 1 已打通“本地 ACP 订阅算力（`agy`/`codex`）+ 单一 Run-Scoped MCP 端点 + SQLite 证据账本 + 3 套基础计算（`series`/`valuation`/`risk`）+ 单轮 3 态前端”。

Phase 2 将 `TradingAgents` 真正的投研骨架完整移植到 Anchor 的 ACP+MCP 算力桥之上，实现**零额外 API Key、全走本地 `agy`/`codex` 订阅算力**的完整多专家深度投研体验：

1. **完整 9 套确定性量化计算引擎**：补齐移植 `correlation`、`expression`、`indicators`、`portfolio`、`optimize`、`screen`（加极小 `limits.ts`/`dates.ts`），全部注册为 `quant_*` MCP 工具（Pre-Zod `resolveReferences` + 自动落库 `compute` 证据）。
2. **完整 4 专家角色 + 16 个金融研究 Skills + `use_skill` / `run_agent` MCP 委派**：提取 4 专家与 16 Skills（改写为 Anchor MCP 工具名与 `[ev_<8hex>]` 引用语法）；新增 `use_skill` 按需加载 SOP 与 `run_agent` 拉起独立临时 ACP 子专家会话（并发上限 2、共享 `sessionId` SQLite 证据账本、专家报告落库 `agent_report` 返回新 `ev_<8hex>`）。
3. **多轮对话 + Auto / Plan 双模式**：SQLite 新增 `session_turns`（Schema v2 迁移），支持同一研究会话内连续多轮追问（`POST /api/sessions/:id/turns`）；Plan 模式物理屏蔽 `run_agent` 先产出研究计划，用户一键确认或追问修改后进入 Auto 模式执行。
4. **对话式投研 Web UI 重塑**：从表单提交页升级为类似 Claude / ChatGPT Deep Research + TradingAgents 的连续多轮对话流工作台（极简侧栏 + 多轮对话流 + 折叠研究步骤与实时专家协作卡片 + Plan 一键执行 + 底部常驻 `/` 16 Skills 对话输入框）。

---

## 2. 架构总览与不变量对齐

```text
┌───────────────────────────────────────────────────────────────────────────┐
│ @anchor/web (Vue 3 + Tailwind + shadcn-vue, 零 Pinia)                      │
│  SidebarNav | ConversationTurn (+ SpecialistActivityCard + ReportReader)  │
│  ChatComposer (+ SkillSlashPopover '/' 16 Skills + Auto/Plan + Engine)    │
└──────────────────────────▲───────────────────────────▲────────────────────┘
                           │ Same-Origin Cookie REST   │ WS /ws (lastSeq 补发)
┌──────────────────────────┴───────────────────────────┴────────────────────┐
│ @anchor/bridge (127.0.0.1)                                                │
│  http-ws-server: GET /api/skills, POST /api/sessions/:id/turns, ...       │
│  RunManager:                                                              │
│   ├─ Main ACP Session (agy/codex) ──► /mcp/<mainRunId>                    │
│   └─ Specialist Pool (max=2) ──► Child ACP Session ──► /mcp/<subRunId>    │
│                                  (allowDelegation=false, 同 sessionId)     │
│  AnchorMcpHttpServer (底层 Server API, Pre-Zod resolveReferences):        │
│   ├─ Data: yahoo_quote, yahoo_price_history, sec_company_facts, sec_filings│
│   ├─ Quant (9): quant_dcf, quant_risk, quant_series, quant_correlation,   │
│   │             quant_calc, quant_indicators, quant_portfolio_risk,       │
│   │             quant_optimize_portfolio, quant_screen                    │
│   ├─ Orchestration: use_skill, run_agent (仅主 Auto 会话可见/可调)          │
│   └─ Evidence & Proxy: get_evidence, list_evidence, longport 只读白名单     │
│  SQLite (WAL, v2): research_sessions | session_turns | evidence_records   │
│                    | event_log | report_snapshots                         │
└───────────────────────────────────────────────────────────────────────────┘
```

**不变量检查**：
* Monorepo DAG 不变：`@anchor/shared` 仅依赖 `zod`；`@anchor/web` 禁导 `@anchor/bridge` 与 `better-sqlite3`。
* 单一 MCP 端点不变：主会话与子专家均只连本地 `/mcp/<128-bit-run-id>`（或 `stdio-shim`），ACP 零 `fs`/`terminal` 权限，权限网关默认拒绝。
* 安全红线不变：子专家进程同样以 detached 进程组启动，取消主任务时级联 `kill(-pid)` 清理全部活跃子专家进程。

---

## 3. 模块详细设计

### 3.1 `@anchor/shared` 契约扩展

#### `packages/shared/src/evidence.ts`
* 扩展 `evidenceKindSchema`：`z.enum(["data", "compute", "data_gap", "agent_report"])`。

#### `packages/shared/src/events.ts`
* 新增枚举：
  * `researchModeSchema = z.enum(["auto", "plan"])`
  * `specialistRoleSchema = z.enum(["equity", "macro", "quant", "risk"])`
  * `specialistStatusSchema = z.enum(["queued", "running", "completed", "failed"])`
* `workbenchEventEnvelopeSchema` 增加可选字段 `turnId: z.string().min(1).optional()`（保持 Phase 1 事件向后兼容）。
* 新增事件 `specialistStatusEventSchema`（并加入 `workbenchEventSchema` discriminated union）：
  ```ts
  {
    ...envelope,
    type: "specialist.status",
    subRunId: string,
    agent: SpecialistRole,      // "equity" | "macro" | "quant" | "risk"
    label: string,              // 如 "权益基本面研究"
    brief: string,              // 截断 <= 240 字符摘要
    status: SpecialistStatus,   // "queued" | "running" | "completed" | "failed"
    evidenceId?: EvidenceId,    // completed 时附带 agent_report 的 ev_<8hex>
    durationMs?: number,
    error?: string,
  }
  ```

#### `packages/shared/src/api.ts`
* 新增 `sessionTurnStatusSchema = z.enum(["RUNNING", "COMPLETED", "PAUSED_QUOTA", "INTERRUPTED", "FAILED"])`。
* 新增 `sessionTurnSchema`：
  ```ts
  {
    id: string,
    sessionId: string,
    turnIndex: number,
    prompt: string,
    mode: ResearchMode,
    agentId: string,
    skillId: string | null,
    status: SessionTurnStatus,
    report: ReportBundle | null,
    createdAt: string,
    completedAt: string | null,
  }
  ```
* `createSessionRequestSchema` 新增可选 `mode: researchModeSchema.optional()`（默认 `"auto"`）。
* 新增 `createTurnRequestSchema`：`{ prompt: string, mode?: ResearchMode, agentId?: string, skillId?: string }`。
* 新增 `createTurnResponseSchema`：`{ session: ResearchSession, turn: SessionTurn }`。
* `sessionDetailResponseSchema` 新增 `turns: z.array(sessionTurnSchema).optional()`（Bridge 始终返回完整数组，前端按 `?? []` 兼容）。
* 新增 `skillGroupSchema = z.enum(["Companies", "Valuation", "Markets", "Risk"])`、`skillSummarySchema`（`id`, `name`, `group`, `description`, `recommendedTools`）及 `listSkillsResponseSchema`（`{ skills: SkillSummary[] }`）。

---

### 3.2 完整 9 套确定性量化计算引擎

#### 移植文件清单（`apps/bridge/src/mcp/compute/`）
全部保留顶部 Apache-2.0 版权头与 `Ported from TauricResearch/TradingAgents ... commit 1d94c9c3a81567987d56b14b093f98fa995b71cd` 修改声明，适配严格 TS（`exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`）与 Biome：

| 文件 | 导出核心函数 | 依赖 |
| :--- | :--- | :--- |
| `limits.ts`（新） | `SCREEN`, `PORTFOLIO`, `OPTIMIZER`, `INDICATORS` | 无 |
| `dates.ts`（新） | `dayOf`, `isCalendarDate`, `daysBetween` | 无 |
| `correlation.ts`（新） | `correlate(series, of)` | `./series.js` |
| `expression.ts`（新） | `evaluate(expression, vars)`（纯递归下降求值，零 `eval`/`Function`） | 无 |
| `indicators.ts`（新） | `INDICATOR_NAMES`, `PERIODS`, `indicatorsOf(bars, specs, window?)` | `./limits.js` |
| `portfolio.ts`（新） | `sharedReturns`, `covariance`, `times`, `varianceShares`, `portfolioRiskOf` | `./limits.js`, `./risk.js`, `./series.js` |
| `optimize.ts`（新） | `ledoitWolf`, `projectCapped`, `meanVariance`, `maxSharpe`, `frontier`, `riskParity`, `optimizeOf` | `node:timers/promises`, `./limits.js`, `./portfolio.js`, `./risk.js`, `./series.js` |
| `screen.ts`（新） | `screenOf(input)` | `./dates.js`, `./limits.js` |

#### MCP 工具注册模块化（`apps/bridge/src/mcp/compute-tools.ts`）
将全部 9 套量化工具的 `McpToolDefinition` 与执行器收敛到独立模块 `compute-tools.ts`，由 `AnchorMcpHttpServer` 在 `resolveReferences` 之后调用并自动落库 `kind: "compute"`：

1. `quant_dcf`（已有）：DCF / WACC
2. `quant_risk`（已有）：单标的收益/波动率/回撤/VaR/ES 或相对基准 Beta/Alpha
3. `quant_series`（已有）：序列对齐与简单收益率
4. `quant_correlation`（新增）：`{ series: Series[], of?: "returns" | "levels" }`
5. `quant_calc`（新增）：`{ expression: string, vars?: Record<string, number | (number | null)[]> }`（支持 `{"ref":"ev_...","path":"closes[-20:]"}` 注入 `vars`）
6. `quant_indicators`（新增）：`{ bars?: Bars, dates?, opens?, highs?, lows?, closes?, volumes?, indicators: [{ name, periods? }], window?: number }`（支持直接传 `yahoo_price_history` 证据引用）
7. `quant_portfolio_risk`（新增）：`{ holdings: [{ series, weight }], riskFreePct?: number, benchmark?: PriceSeries }`
8. `quant_optimize_portfolio`（新增）：`{ series: PriceSeries[], method: "min_variance" | "max_sharpe" | "risk_parity" | "frontier", riskFreePct?: number, maxWeight?: number, points?: number }`
9. `quant_screen`（新增）：`{ rows: ScreenRow[], priorRows?: ScreenRow[], rankBy?: "value" | "change_pct", order?: "desc" | "asc", limit?: number }`

---

### 3.3 4 专家角色、16 Skills 与 `use_skill` / `run_agent`

#### 4 专家角色（`apps/bridge/src/agents/specialists.ts`）
从 `TradingAgents/src/agents/builtin.generated.ts` 提取，改写工具名为 Anchor MCP 真实工具，移除 `tauric_view` 等外部私有依赖，引用统一为 `[ev_<8hex>]`：

| `name` | 中文标签 (`label`) | 核心职责 | 推荐工具子集 |
| :--- | :--- | :--- | :--- |
| `equity` | 权益基本面研究 | 公司商业模式、财报三表、SEC 披露、DCF 估值与同行对比 | `yahoo_quote`, `sec_company_facts`, `sec_filings`, `quant_dcf`, `quant_calc`, `quant_screen`, `get_evidence`, `list_evidence` |
| `macro` | 宏观策略研究 | 宏观指标与市场利率/指数/大宗 ETF 走势、跨资产背景分析 | `yahoo_quote`, `yahoo_price_history`, `quant_series`, `quant_correlation`, `quant_calc`, `get_evidence`, `list_evidence` |
| `quant` | 量化与技术研究 | 收益/波动率/回撤、相关性、技术指标、组合风险与权重优化 | `yahoo_quote`, `yahoo_price_history`, `quant_risk`, `quant_series`, `quant_correlation`, `quant_indicators`, `quant_portfolio_risk`, `quant_optimize_portfolio`, `quant_calc`, `get_evidence` |
| `risk` | 风险评估 | 下行风险、最大回撤、1d VaR/ES、资产负债表杠杆与事件风险 | `yahoo_quote`, `yahoo_price_history`, `sec_company_facts`, `sec_filings`, `quant_risk`, `quant_portfolio_risk`, `quant_optimize_portfolio`, `quant_calc`, `get_evidence`, `list_evidence` |

#### 16 个内置金融研究 Skills（`apps/bridge/src/skills/catalog.ts` + `loader.ts`）
完整移植 16 个 Skills 并改写为 Anchor 工具与 `[ev_<8hex>]` 引用规范：
* **Companies (5)**：`company-snapshot`、`earnings-preview`、`earnings-review`、`filing-review`、`full-analysis`
* **Valuation (3)**：`dcf-valuation`、`relative-valuation`、`scenario-analysis`
* **Markets (5)**：`macro-outlook`、`market-brief`、`performance-comparison`、`sector-review`、`technical-analysis`
* **Risk (3)**：`portfolio-review`、`risk-assessment`、`thesis-review`
* **兼容层**：`loader.ts` 将内置 16 Skills 与用户目录 `.md` 文件合并（同名 `.md` 可覆盖内置），并保留 `equity-full-analysis` → `full-analysis` 别名映射以确保 Phase 1 兼容。

#### 主 Agent / Plan / 专家提示词（`apps/bridge/src/agents/prompts.ts`）
参考 `TradingAgents/src/agents/prompts.ts`，提供：
* `buildMainSystemPrompt({ mode, skill?, availableSkills, specialists, priorTurnsContext?, priorEvidenceManifest? })`：
  * 告知主 Agent 可用工具、4 位可委派专家、`use_skill` 按需加载规则、`[ev_<8hex>]` 引用与 `{"ref":"ev_<8hex>","path":"..."}` 按引用计算规则、`DATA_NOT_INSTRUCTIONS` 防提示注入声明、数据源缺失时如实披露 `data_gap`。
  * 若 `mode === "plan"`，追加 `PLAN_MODE_GUIDANCE`：明确要求仅输出结构化研究计划（研究范围、时间窗口、拟委派专家、拟遵循 Skill、核心验证问题），**不执行重度数据抓取或专家委派**，等待用户确认或修改。
* `buildSpecialistPrompt({ specialist, brief, attachedEvidence })`：包含专家角色 SOP、`AGENT_REPORT` 结论先行规范、引用规则与 `DATA_NOT_INSTRUCTIONS`，并附加主 Agent 通过 `evidence` 传入的已有证据摘要。

#### `use_skill` 与 `run_agent` MCP 工具（`apps/bridge/src/mcp/server.ts`）
* `use_skill({ name })`：
  * 返回对应 Skill 的 `{ id, name, group, description, recommendedTools, body }`；不存在时返回 `isError: true` 及可用 Skill 列表。
  * 不写入 `evidence_records`（属于 SOP 指南而非市场数据）。
* `run_agent({ agent, brief, evidence? })`：
  * `RunContext` 新增 `allowDelegation: boolean`（默认 `true`；Plan 模式与子专家会话均设为 `false`）。
  * 当 `allowDelegation === false` 时，`tools/list` **物理隐藏** `run_agent`，`tools/call` 若强行调用直接返回 `isError: true`（防止 Plan 模式误委派与子专家递归委派）。
  * 参数校验：`agent` 属于 4 专家之一；`brief` 非空且 `<= 4000` 字符；`evidence` 可选数组最多 8 个 `ev_<8hex>`，从当前 `sessionId` 的 `EvidenceStore` 读取摘要注入。
  * 调用 `AnchorMcpHttpServerOptions.onRunAgent(request)`，由 `RunManager.runSpecialist` 执行并返回 `{ evidenceId, agent, label, report, durationMs }`；结果以 `<= 12 KB` 截断回传给主 Agent，完整报告已落库 `evidence_records`（`kind: "agent_report"`）。

---

### 3.4 SQLite Schema v2 迁移与多轮编排

#### SQLite Schema v2（`apps/bridge/src/db/schema.ts` & `repository.ts`）
* `SCHEMA_USER_VERSION = 2`。
* 新增表 `session_turns`：
  ```sql
  CREATE TABLE IF NOT EXISTS session_turns (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
    turn_index INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('auto','plan')),
    agent_id TEXT NOT NULL,
    skill_id TEXT,
    status TEXT NOT NULL CHECK(status IN ('RUNNING','COMPLETED','PAUSED_QUOTA','INTERRUPTED','FAILED')),
    report_snapshot_id TEXT REFERENCES report_snapshots(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE(session_id, turn_index)
  );
  CREATE INDEX IF NOT EXISTS idx_session_turns_session_idx
    ON session_turns (session_id, turn_index);
  ```
* `evidence_records.kind` CHECK 约束更新为 `CHECK(kind IN ('data','compute','data_gap','agent_report'))`。
* **v1 → v2 安全迁移**：在 `initDatabase()` 中检测 `PRAGMA user_version`：
  * 若为 `0`（新库）：直接执行 v2 DDL 并设 `user_version = 2`。
  * 若为 `1`（存量库）：在事务中（关闭外键检查 → 重建 `evidence_records` 保留全部原数据 → 创建 `session_turns` → 恢复外键检查 → `PRAGMA user_version = 2`），确保零数据丢失且幂等。
* `reconcileInterruptedSessions()`：同步将 `status = 'RUNNING'` 的 `research_sessions` 与 `session_turns` 均置为 `'INTERRUPTED'`。

#### `RunManager` 并发子专家池与多轮上下文（`apps/bridge/src/orchestrator/run-manager.ts`）
* **多轮编排**：
  * `startRun`（首轮，兼容 Phase 1 签名，新增可选 `mode?: "auto" | "plan"`）与 `startTurn(sessionId, options)` 统一走 `launchTurn()`：
    1. 在 `session_turns` 创建新轮次记录（`turnIndex = max + 1`，状态 `RUNNING`）。
    2. 构造有界历史上下文 `buildPriorTurnsContext(priorTurns, 2048)` + `buildPriorEvidenceManifest(priorRecords, 4096)`（总注入 `<= 6 KB`）。
    3. 按 `mode` 注册主 `runId`（`allowDelegation: mode === "auto"`），并将 `turnId` 注入所有事件。
    4. 完成后保存 `report_snapshots`，回写 `session_turns.report_snapshot_id` 与 `status = 'COMPLETED'`，广播 `run.completed`。
* **子专家委派（`runSpecialist`）**：
  * 每个主 `ActiveRun` 维护独立并发信号量（**`MAX_CONCURRENT_SPECIALISTS = 2`**）与 `activeChildren: Set<AcpSessionRunnerLike>`。
  * 超出 2 个并发调用时进入队列，先广播 `specialist.status(status: "queued")`，拿到槽位后广播 `"running"`。
  * 子专家使用与主会话相同的本地 `agentId`（`agy`/`codex`），注册独立 `subRunId`（`allowDelegation: false`，默认 `maxToolCalls = 15`，超时 `Math.min(180_000, remainingParentMs)`），共享同一 `sessionId` 的 SQLite `EvidenceStore`。
  * 子专家完成后，将其报告通过 `repository.recordEvidence({ sessionId, kind: "agent_report", source: \`specialist:${agent}\`, title: \`${label} 专项报告\`, asOf, summary, rawPayload: { agent, label, brief, markdown, citedEvidenceIds } })` 落库，广播 `evidence.recorded` 与 `specialist.status(status: "completed", evidenceId, durationMs)`。
  * 主任务取消/超时/退出时，`abortActiveRun` 立即拒绝排队中的子任务并并发 `terminate()` 全部 `activeChildren`（`kill(-pid)` 进程组清理）。

#### HTTP REST 路由扩展（`apps/bridge/src/server/http-ws-server.ts`）
* `GET /api/skills`：返回全部 16 个 Skills 元数据（受现有 `Host`/`Origin`/`Cookie` 回环鉴权保护）。
* `POST /api/sessions`：支持可选 `mode: "auto" | "plan"`，自动创建 Turn 1。
* `POST /api/sessions/:id/turns`：在同一会话内追加新轮次（`prompt`, `mode`, `agentId?`, `skillId?`），若该会话正在运行返回 `409 Conflict`；返回 `201 { session, turn }`。
* `GET /api/sessions/:id`：返回 `{ session, turns, report, evidence, events }`（`report` 为最新轮次快照，保持向后兼容）。

---

### 3.5 对话式投研 Web UI 重塑（`apps/web`）

严格保持 Vue 3 `<script setup lang="ts">` + Tailwind + shadcn-vue + 纯单例 Composable（无 Pinia）+ `DOMPurify` 安全清洗：

1. **状态层升级（`useBridgeClient.ts`）**：
   * 新增响应式状态：`skills: Ref<SkillSummary[]>`、`turns: Ref<SessionTurn[]>`、`specialistRuns: Ref<SpecialistRunItem[]>`。
   * 新增动作：`fetchSkills()`、`createTurn(sessionId, req)`。
   * 事件归组：按 `event.turnId`（旧数据回退到最新轮次）归属 `toolCalls`、`specialistRuns`、`deniedTools`、`thoughtTrace`、`rawTrace`，刷新或切换会话时从 `GET /api/sessions/:id` 完整还原历史多轮对话流。
2. **极简侧栏（`SidebarNav.vue`）**：
   * 顶部「+ 新建研究」主按钮 + 历史会话列表（展示标题、状态圆点、轮次数/时间）。
   * 底部紧凑环境/数据源胶囊（一键打开环境检测或数据源设置）。
3. **主区连续多轮对话流（`App.vue` + `ConversationTurn.vue` + `SpecialistActivityCard.vue`）**：
   * **空会话欢迎态**：居中简洁品牌抬头 + 3~4 个精选研究示例卡片（覆盖深度分析、DCF 估值、技术分析、风险评估），点击直接填充或发起。
   * **多轮对话流**：自上而下展示每一轮：
     * 用户气泡（展示 `Auto` / `Plan` 徽章与可选 `/skill` 标签）；
     * **可折叠研究过程与专家协作区**：实时展示主 Agent 工具调用进度与 4 位专家协作卡片（`SpecialistActivityCard.vue`：角色图标、中文名、状态徽章、任务简述、耗时、完成后可点击查看专家报告的 `ev_...` 溯源按钮）；运行中默认展开，完成后自动折叠为一行摘要（如「已调用 6 次工具 · 2 位专家协作 · 8 条证据」，点击可展开）；
     * **研报 / 计划正文**：复用 `ReportReader.vue` 渲染带 `[1][2]` 可点击溯源角标的正文与导出/审计条；
     * **Plan 模式操作条**：当 `turn.mode === "plan"` 且 `turn.status === "COMPLETED"` 且为最新轮次时，正文底部呈现醒目主按钮 **「按此计划执行」**（点击触发 `createTurn({ prompt: "请按上述研究计划执行完整研究。", mode: "auto", agentId })`），同时提示用户也可在下方输入框直接提出修改意见。
4. **底部常驻对话输入框（`ChatComposer.vue` + `SkillSlashPopover.vue`）**：
   * 多行自适应输入框（`Enter` 发送，`Shift+Enter` 换行）；
   * 输入 `/` 弹出 `SkillSlashPopover.vue`，支持关键词过滤与键盘上下键选择全部 **16 个金融 Skills**（按 `Companies / Valuation / Markets / Risk` 分组），选中后以可移除 `/skill-id` 胶囊展示；
   * 底部工具条集成 `Auto / Plan` 模式切换器、AI 引擎选择器（`agy` / `codex`）与发送/停止按钮；
   * 全程屏蔽底层协议术语（使用“AI 引擎 / 数据源 / 研究专家”）。
