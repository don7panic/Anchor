# Phase 5 设计文档：金融投研数据源增强与 `ask_user` 澄清闭环

- **Feature**: `phase5-financial-clarification`
- **基线仓库**: `Anchor`（只读基线 `main`）
- **遵循规范**: [AGENTS.md](../../../AGENTS.md)
- **硬性约束**:
  - 严禁接入 SEC EDGAR（已替换为 Longbridge）。
  - 所有新增数据源必须完全免费且免 API Key（FRED 公共 CSV、Yahoo Finance 免费市场视图）。
  - 严禁引入新外部 npm 依赖；严格满足 TypeScript `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`、禁止 `any`、Biome 零告警。
  - 所有出 Bridge 的证据（REST / WS / 冻结报告）必须经过 `evidence-view.ts` 安全白名单投影与公共链接校验；外部 HTTP 请求防 SSRF（固定 HTTPS 域名 + `redirect: "error"` + 超时）。

---

## 1. Stage 1 现状排查（Reconnaissance Findings）

### 1.1 正则双反斜杠 Bug（发现 2 处）
1. **`apps/bridge/src/mcp/server.ts:51-52`**（需求指定）：
   ```ts
   const isDateString = (value: unknown): value is string =>
     typeof value === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value);
   ```
   正则是字面量而非 `new RegExp(...)`，双反斜杠导致匹配字面量 `\d` 而非数字，使 `screen` 工具传入 `periodEnd` / `priorPeriodEnd` 时恒报 `Invalid screen period`。
2. **`apps/bridge/src/server/evidence-view.ts:3`**（排雷额外发现同类 Bug）：
   ```ts
   const isDate = (value: unknown): value is string =>
     typeof value === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value);
   ```
   导致 `dcfInputsView` 中 `start`/`end`/`item.end` 日期校验恒失败，需一并修复。

### 1.2 UTC 日历上下文注入（`calendarContext`）
- `apps/bridge/src/agents/prompts.ts` 已在 `BuildMainSystemPromptOptions`（L76）与 `BuildSpecialistPromptOptions`（L84）预留 `calendarContext?: string | undefined`，并在构建系统提示词时渲染 `## Session Calendar Context`。
- 但 `apps/bridge/src/agents/calendar.ts` 尚未创建，且 `apps/bridge/src/orchestrator/run-manager.ts` 调用 `buildMainSystemPrompt`（L1769）与 `buildSpecialistPrompt`（L1159）时未传入 `calendarContext`。

### 1.3 `ask_user` 澄清交互闭环现状（全链路排查）
| 层级 | 文件 | 现状 | 缺口 |
|---|---|---|---|
| Shared Contracts | `packages/shared/src/clarification.ts`、`events.ts`、`api.ts` | 已有 `askUserRequestSchema`、`clarificationSetSchema`、`clarificationAnswerSchema`、`question.asked` / `question.answered` 事件 | 1) `sessionStatusSchema` 与 `sessionTurnStatusSchema` 缺少 `AWAITING_CLARIFICATION`；2) `clarificationAnswerSchema` 仅支持单题作答，缺少多题批量作答契约（`1..3` 题一次提交）；3) `sessionDetailResponseSchema` 缺少 `pendingClarification?: ClarificationSet \| null`（刷新恢复） |
| SQLite Schema & Repo | `apps/bridge/src/db/schema.ts`、`repository.ts` | 已有 `clarification_sets` 表、`createClarificationSet`、`getClarificationSet`、`answerClarification`（单题） | 1) `research_sessions.status` 与 `session_turns.status` CHECK 约束不含 `AWAITING_CLARIFICATION`（需 v5 → v6 迁移）；2) `clarification_sets` 无 `answers_json` 列持久化用户答案；3) 缺 `answerClarificationBatch` 与 `getPendingClarification` |
| MCP Server | `apps/bridge/src/mcp/server.ts` | 已注册 `ask_user` 工具（仅主研究非终态可用），校验并落库 `clarification_sets`，调用 `onClarificationAsked` | 缺 `RegisterRunOptions.allowClarification?: boolean`（澄清后续跑需禁再次调用 `ask_user` 防止死循环） |
| Bridge Wiring | `apps/bridge/src/index.ts` | **未将 `onClarificationAsked` 绑定到 `runManager`** | 需绑定 `onClarificationAsked: (set) => refs.runManager?.handleClarificationAsked(set)` |
| Orchestrator | `apps/bridge/src/orchestrator/run-manager.ts` | 完全未处理 `ask_user` 暂停与答案续跑；若 Agent 调用 `ask_user` 后退出，会触发 `requireReport` 失败并写入 `FAILED` + `run.failed` | 需实现 `handleClarificationAsked(set)` 优雅挂起（状态 `AWAITING_CLARIFICATION`，跳过报告门禁与失败事件）及 `resumeAfterClarification(...)` 注入答案并续跑同一 turn |
| HTTP/WS Server | `apps/bridge/src/server/http-ws-server.ts` | 已有 `GET /api/sessions/:id/clarifications/:turnId` 与 `POST /api/sessions/:id/clarifications/:turnId/answer` | 1) `POST .../answer` 仅记录单题并广播 `question.answered`，**不会自动续跑**；2) 需兼容单题（保留既有单测行为）与多题批量提交；3) 仅当对应 turn 处于 `AWAITING_CLARIFICATION` 时自动触发续跑；4) `GET /api/sessions/:id` 需返回 `pendingClarification` |
| **Frontend (`apps/web`)** | `apps/web/src/**` | **完全缺失**（grep 全仓 0 处引用 `clarification` / `question.asked` / `question.answered` / `ask_user`） | 需补齐 `useBridgeClient.ts`（事件处理、状态管理、`submitClarification` API）、新建 `ClarificationCard.vue`、更新 `ConversationTurn.vue` / `DeepResearchProgress.vue` / `StageTimeline.vue` / `SidebarNav.vue` / `App.vue` |

### 1.4 免费金融数据源与投影/发现现状
- `apps/bridge/src/mcp/providers/market-macro.ts`：
  - `MARKET_PRESETS` 仅有 `major_indices`、`sector_etfs`、`fx_commodity` 3 组。
  - `fetchMacroSeries` 仅支持 BLS（`CUSR0000SA0`、`LNS14000000`）与 Treasury（`DGS1`..`DGS30`），无 FRED 源，无本地磁盘缓存。
- `apps/bridge/src/mcp/server.ts`：
  - `BUILTIN_TOOLS` 中 `macro_series` 的 `enum` 漏了 `DGS7`/`DGS20`，且硬编码 `MARKET_PRESET_NAMES` 与 `MACRO_SERIES_IDS`，未从 `market-macro.ts` 单一事实源导入。
- `apps/bridge/src/server/evidence-view.ts`：
  - `macroSeriesView` 仅允许 `source: "BLS" | "Treasury"`、`frequency: "monthly" | "daily"`、`unit: "index" | "percent"`，且 `macroSourceUrls` / `publicUrl` 未放行 `fred.stlouisfed.org`。
  - `yahoo:markets` 走通用 `project()`，不含 `termStructure` 白名单投影。
- `apps/bridge/src/agents/specialists.ts` 与 `apps/bridge/src/skills/catalog.ts`：
  - `macro` / `risk` / `quant` 专家的 `recommendedTools` 与 `systemPrompt` 未列出 `macro_series` 与 `markets`。
  - `macro-outlook` 与 `market-brief` Skill 未列出 `macro_series` 与 `markets`。

---

## 2. 详细架构与接口设计

### 2.1 修复 `isDateString` / `isDate` 正则与日期有效性校验
1. **`apps/bridge/src/mcp/server.ts`**：
   ```ts
   const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
   const isDateString = (value: unknown): value is string => {
     if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
     const parsed = new Date(`${value}T00:00:00.000Z`);
     return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
   };
   ```
   既修复正则双反斜杠，又拦截非法公历日期（如 `"2026-02-30"`）。
2. **`apps/bridge/src/server/evidence-view.ts`**：
   ```ts
   const isDate = (value: unknown): value is string => {
     if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
     const parsed = new Date(`${value}T00:00:00.000Z`);
     return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
   };
   ```

---

### 2.2 UTC 日历上下文注入（`calendarContext`）
1. **新增 `apps/bridge/src/agents/calendar.ts`**（遵循 `AGENTS.md §3.4`，保留 Apache-2.0 版权头并注明移植自 `TradingAgents/src/engine/calendar.ts`）：
   ```ts
   // Copyright 2026 Tauric Research
   // SPDX-License-Identifier: Apache-2.0
   //
   // Ported from TauricResearch/TradingAgents (src/engine/calendar.ts).
   // Modifications for Anchor: inlined UTC `withWeekday` formatter without external contract dependency.

   const DAYS_BEFORE = 7;
   const UTC_WEEKDAYS = [
     "Sunday",
     "Monday",
     "Tuesday",
     "Wednesday",
     "Thursday",
     "Friday",
     "Saturday",
   ] as const;

   export function withWeekday(isoDate: string): string {
     const date = new Date(`${isoDate}T00:00:00Z`);
     const weekday = UTC_WEEKDAYS[date.getUTCDay()] ?? "Unknown";
     return `${isoDate} (${weekday})`;
   }

   export function calendarContext(now: Date = new Date()): string {
     const isoToday = now.toISOString().slice(0, 10);
     const today = new Date(`${isoToday}T00:00:00Z`);
     const before = Array.from({ length: DAYS_BEFORE }, (_, i) => {
       const prev = new Date(today.getTime() - (i + 1) * 86_400_000);
       return withWeekday(prev.toISOString().slice(0, 10));
     }).join(", ");
     return `Calendar (UTC): today is ${withWeekday(isoToday)}. The ${DAYS_BEFORE} days before: ${before}.`;
   }
   ```
2. **注入点 (`apps/bridge/src/orchestrator/run-manager.ts`)**：
   - 在 `launchTurn(...)` 中使用 `calendarContext(new Date(this.currentTimeMs()))` 传给 `buildMainSystemPrompt({ ..., calendarContext: currentCalendarContext })`。
   - 在 `runSpecialist(...)` 中使用 `calendarContext(new Date(this.currentTimeMs()))` 传给 `buildSpecialistPrompt({ ..., calendarContext: currentCalendarContext })`。
   - 依赖 `this.currentTimeMs()`（封装 `options.now`），确保单测时间完全可控。

---

### 2.3 `ask_user` 澄清交互端到端闭环

#### 2.3.1 Shared Contracts (`packages/shared`)
1. **`packages/shared/src/events.ts`**：
   - `sessionStatusSchema` 增加 `"AWAITING_CLARIFICATION"`：
     `z.enum(["IDLE", "RUNNING", "AWAITING_CLARIFICATION", "PAUSED_QUOTA", "INTERRUPTED", "COMPLETED", "FAILED"])`
2. **`packages/shared/src/api.ts`**：
   - `sessionTurnStatusSchema` 增加 `"AWAITING_CLARIFICATION"`：
     `z.enum(["RUNNING", "AWAITING_CLARIFICATION", "COMPLETED", "PAUSED_QUOTA", "INTERRUPTED", "FAILED"])`
   - `sessionDetailResponseSchema` 新增可选字段（兼容旧数据）：
     `pendingClarification: clarificationSetSchema.nullable().optional()`
3. **`packages/shared/src/clarification.ts`**：
   - 保留现有 `clarificationOptionSchema`、`clarificationQuestionSchema`、`askUserRequestSchema`、`clarificationSetSchema`、`clarificationAnswerSchema` 不变（100% 向后兼容）。
   - 新增多题批量作答与提交响应 Schema：
     ```ts
     export const clarificationAnswerItemSchema = z
       .object({
         questionId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
         optionId: z
           .string()
           .regex(/^[a-z][a-z0-9_-]{0,31}$/)
           .optional(),
         customText: z.string().trim().min(1).max(1000).optional(),
       })
       .strict()
       .refine(
         (item) => item.optionId !== undefined || item.customText !== undefined,
         "Each clarification answer must include optionId or customText",
       );

     export const clarificationBatchAnswerSchema = z
       .object({
         answerToTurnId: z.string().min(1),
         answers: z.array(clarificationAnswerItemSchema).min(1).max(3),
       })
       .strict();

     export const clarificationAnswerRequestSchema = z.union([
       clarificationAnswerSchema,
       clarificationBatchAnswerSchema,
     ]);

     export type ClarificationAnswerItem = z.infer<typeof clarificationAnswerItemSchema>;
     export type ClarificationBatchAnswer = z.infer<typeof clarificationBatchAnswerSchema>;
     export type ClarificationAnswerRequest = z.infer<typeof clarificationAnswerRequestSchema>;
     ```
   - 新增 `submitClarificationResponseSchema`（位于 `packages/shared/src/api.ts`）：
     ```ts
     export const submitClarificationResponseSchema = z.object({
       set: clarificationSetSchema,
       answer: clarificationAnswerSchema.optional(),
       answers: z.array(clarificationAnswerSchema).optional(),
       resumed: z.boolean().optional(),
       session: researchSessionSchema.optional(),
       turn: sessionTurnSchema.optional(),
     });
     export type SubmitClarificationResponse = z.infer<typeof submitClarificationResponseSchema>;
     ```

#### 2.3.2 SQLite Schema 迁移 v5 → v6 & Repository (`apps/bridge/src/db/`)
1. **`apps/bridge/src/db/schema.ts`**：
   - `SCHEMA_USER_VERSION = 6`。
   - 新库 DDL：
     - `research_sessions.status` CHECK 增加 `'AWAITING_CLARIFICATION'`。
     - `session_turns.status` CHECK 增加 `'AWAITING_CLARIFICATION'`。
     - `clarification_sets.status` CHECK 扩展为 `('created','pending','answered','cancelled')`，并新增列 `answers_json TEXT`。
   - **既有库迁移顺序（严格修复 v2/v3/v4 → v5 → v6 路径）**：
     1. 先确保 v5 缺失列（`session_turns.requested_config`、`actual_config`、`approved_plan_turn_id`）及 `product_settings` 表已补齐（**移除**原末尾硬编码的 `PRAGMA user_version = 5`）。
     2. 当 `currentVersion < 6` 时执行 `migrateV5ToV6(db)`：
        - `PRAGMA foreign_keys = OFF` + 事务中重建 `research_sessions`、`session_turns`（含 `idx_session_turns_session_idx`）与 `clarification_sets`（含 `idx_clarification_sets_session_status`、扩展 `status` CHECK、保留 `answers_json TEXT`），完整迁移全部历史行。
        - 设置 `PRAGMA user_version = 6`。
        - `finally` 中恢复 `PRAGMA foreign_keys = ON`，并立即执行 `PRAGMA foreign_key_check`，若返回非空违例则抛错中止初始化。
2. **`apps/bridge/src/db/repository.ts`**：
   - `reconcileInterruptedSessions()`：保持仅将 `RUNNING` 置为 `INTERRUPTED`，**不触碰 `AWAITING_CLARIFICATION`**，使未过期待澄清状态在 Bridge 重启后自然保留；但若某 `AWAITING_CLARIFICATION` 会话已无未过期 pending clarification set，可一并收敛为 `INTERRUPTED`。
   - `getPendingClarification(sessionId: string, nowMs = Date.now()): ClarificationSet | null`：
     - 查询该 session 最新 `status = 'pending'` 记录；防御 `row.expires_at === null` 或 `Number.isNaN(Date.parse(row.expires_at))` 或 `Date.parse(row.expires_at) <= nowMs`（均视为无效/已过期返回 `null`）。
   - `reconcileExpiredClarification(sessionId: string, nowMs = Date.now()): boolean`：
     - 若 session 当前状态为 `AWAITING_CLARIFICATION` 且 `getPendingClarification(sessionId, nowMs) === null`，在事务中将该 session 与其 `AWAITING_CLARIFICATION` turn 收敛为 `INTERRUPTED`（并可返回 `true` 供调用方广播 `session.state(INTERRUPTED)`），避免 30 分钟过期后永久锁死。
   - `cancelPendingClarification(sessionId: string): number`：将 session 下 `status = 'pending'` 的 `clarification_sets` 置为 `'cancelled'`。
   - **统一单题与多题作答校验口径**：
     - 抽取共享校验函数 `validateAnswerAgainstQuestion(question, answer)`：
       1. 每题**必须**提供 `optionId` 或非空 `customText` 之一；
       2. 若提供 `optionId`，必须在 `question.options` 中存在；
       3. 若提供 `customText`，允许条件统一为 `question.allowCustom === true || selectedOption?.custom === true`。
     - `answerClarification(sessionId, answer)`：
       - 若 `set.questions.length > 1`，拒绝单题格式提交（抛 `"All clarification questions must be answered together"`）。
       - 保留单题签名与行为（完全兼容既有 `apps/bridge/test/http-ws-security.test.ts` 与 `repository.test.ts` 单题 fixture），同时写入 `answers_json = JSON.stringify([parsedAnswer])`。
     - `answerClarificationBatch(sessionId: string, batch: ClarificationBatchAnswer): { set: ClarificationSet; answers: ClarificationAnswer[] }`：
       - 在单个 SQLite 事务中校验：`clarification_sets` 存在、归属 `sessionId`、`status === 'pending'`、未过期（防御 `expires_at === null`）；`batch.answers` 无重复 `questionId` 且恰好覆盖 `set.questions` 全部问题；每题通过 `validateAnswerAgainstQuestion`；原子更新 `status = 'answered'`, `answered_at = now`, `answers_json = JSON.stringify(normalizedAnswers)`。

#### 2.3.3 MCP Server (`apps/bridge/src/mcp/server.ts`)
- `RegisterRunOptions` 增加 `allowClarification?: boolean | undefined`（默认 `true`）。
- `RunContext` 记录 `allowClarification: boolean`。
- `tools/list` 与 `tools/call` 中仅当 `!run.specialistRole && !run.catalogOnly && !run.terminalReadOnly && !run.terminalNoTools && run.allowClarification` 时暴露并放行 `ask_user`。

#### 2.3.4 Bridge Wiring & RunManager 状态流转 (`index.ts`, `run-manager.ts`, `prompts.ts`)
1. **`apps/bridge/src/index.ts`**：
   - 在 `mcpOptions` 中绑定：
     ```ts
     onClarificationAsked: (set) => {
       refs.runManager?.handleClarificationAsked(set);
     },
     ```
2. **`apps/bridge/src/orchestrator/run-manager.ts`**：
   - `RunResult["status"]` 增加 `"AWAITING_CLARIFICATION"`。
   - `AbortReason` 增加 `{ kind: "clarification"; message: string; set: ClarificationSet }`。
   - **消除 `ask_user` 挂起与 `POST .../answer` 竞态死锁及 MCP 生命周期误判**：
     - `handleClarificationAsked(set: ClarificationSet): void` **仅做最小同步抢占**：
       1. 校验 `active = this.activeRuns.get(set.sessionId)` 存在且 `active.turnId === set.turnId`。
       2. 通过 `this.claimTerminal(active)` 原子抢占终态，防止 `timeout` / `terminalRecovery` / `max_tool_calls` 竞态。
       3. 设置 `active.abortReason = { kind: "clarification", message: "等待用户澄清研究需求", set }`，立即 `clearTimeout(active.timer)` 与 `clearTimeout(active.terminalTimer)`。
       4. **严禁**在 `handleClarificationAsked` 中同步或通过 `queueMicrotask` 注销正在返回响应的 MCP run，也**不在此处**发射 `question.asked` 或 `session.state`。
       5. 安排短宽限定时器（`setTimeout(..., 100)`，可 `.unref()` 并在 `finally` 清理）终止子专家与 runner，确保 MCP `ask_user` 的 HTTP 200 `{ status: "CLARIFICATION_REQUIRED" }` 完整写回并让 `mcp/server.ts` 正常结束本次 `tools/call`（避免被误判为 `RUN_EXPIRED`）。
     - **原子清理后再广播**：在 `executeRun` 的 `finally` 完成 `activeRuns` / `activeRunsByRunId` 清理与 `mcpServer.unregisterRun(active.runId)` 之后（或先在 `finalizeAbortedRun` 写入 DB 状态并清理 `activeRuns` 后），**再**依次落库并广播 `question.asked` 与 `session.state(AWAITING_CLARIFICATION)`！彻底消除“前端收到 `question.asked` 立刻提交答案时 `activeRuns` 仍存在或 DB 仍为 `RUNNING` 导致死锁”的竞态窗口。
   - `finalizeAbortedRun(active, reason)` 新增 `reason.kind === "clarification"` 分支：
     - **不调用 `requireReport`**、**不保存失败草稿**、**不发射 `run.failed`**。
     - 更新 turn 状态为 `"AWAITING_CLARIFICATION"`（`completedAt: null`），更新 session 状态为 `"AWAITING_CLARIFICATION"`。
     - 在清理 `activeRuns` 之后发出 `question.asked` 与 `session.state(AWAITING_CLARIFICATION)`。
     - 返回 `{ sessionId, runId, turnId, mode, agentId, status: "AWAITING_CLARIFICATION" }`。
   - **完整状态机边界（取消 / 过期 / 并发拦截 / 续跑保护）**：
     - **`cancelRun(sessionId)`**：除取消内存中的 `activeRuns` 外，若 `activeRuns` 无运行中任务但 DB 中 `session.status === "AWAITING_CLARIFICATION"`，则调用 `repository.cancelPendingClarification(sessionId)`、将 `AWAITING_CLARIFICATION` turn 与 session 置为 `"INTERRUPTED"`（与既有取消语义一致）、广播 `session.state(INTERRUPTED)` 并返回 `true`。
     - **并发拦截**：`startTurn` 与 `resumeRun` 先调用 `reconcileExpiredClarification(sessionId)`；若收敛后 session 仍为 `AWAITING_CLARIFICATION`，抛带明确前缀的冲突错误（如 `CLARIFICATION_PENDING: Session is awaiting clarification`），由 `http-ws-server.ts` 映射为 **HTTP `409 Conflict`**。
     - **`assertCanResumeAfterClarification(sessionId, turnId)`**：在 `POST .../answer` 消费 `clarification_sets` **之前**预校验 session/turn 状态、无并发运行、且目标引擎可用（`assertEngineEnabled` + profile/executable 存在），避免消费澄清后无法启动。
     - **`resumeAfterClarification(sessionId, turnId, set, answers)`**：
       - 构造结构化、有界（<= 4 KB）的 `clarificationContext`：
         ```text
         - Question (<id>): <prompt>
           User Answer: <selected option label> [Custom: <customText>]
         ```
       - 复用原 `turn.id`、`turn.prompt`、`turn.mode`、`turn.agentId`、`turn.skillId`、`turn.requestedConfig`、`turn.approvedPlanTurnId`（若非空则通过 `resolveApprovedPlan(..., false)` 保留已批准计划上下文）调用 `launchTurn(...)`，并传入 `turnId: turn.id`、`clarificationContext`、`allowClarification: false`。
       - 若消费澄清后 `launchTurn` 仍抛出意外异常，在 `catch` 中将 turn 与 session 转为可恢复的 `FAILED`（并广播 `session.state(FAILED)` + `run.failed`），严禁滞留 `AWAITING_CLARIFICATION`。
3. **`apps/bridge/src/agents/prompts.ts`**：
   - `BuildMainSystemPromptOptions` 新增 `clarificationContext?: string | undefined`。
   - 当 `clarificationContext` 非空时，注入：
     ```markdown
     ## User Clarification Answers
     The user answered your clarification questions for this turn. Incorporate these explicit constraints directly into your research and do NOT call `ask_user` again in this turn:
     <clarificationContext>
     ```
   - 当 `clarificationContext` 为空时，在系统提示词中增加简明 `ask_user` 使用纪律：仅当研究标的/口径/时间范围存在严重歧义且无法合理默认时调用一次 `ask_user`（1–3 题，每题 2–4 个选项）；若用户请求已清晰明确，直接执行研究不要发问。

#### 2.3.5 HTTP/WS Server (`apps/bridge/src/server/http-ws-server.ts`)
1. **`GET /api/sessions/:id`**：
   - 先执行 `reconcileExpiredClarification(sessionId)`（若已过期则收敛为 `INTERRUPTED` 并广播 `session.state`），再读取最新 `session`/`turns` 并在响应体中附带 `pendingClarification: this.repository.getPendingClarification(sessionId)`（无待澄清时为 `null`）。
2. **`POST /api/sessions/:id/turns` 与 `POST /api/sessions/:id/resume`**：
   - 捕获 `CLARIFICATION_PENDING` 错误并返回 **HTTP `409 Conflict`**。
3. **`POST /api/sessions/:id/clarifications/:turnId/answer`**：
   - 先执行 `reconcileExpiredClarification(sessionId)`。
   - 使用 `clarificationAnswerRequestSchema.parse(bodyResult.value)` 同时支持单题与批量作答。
   - 校验 `answerToTurnId === turnId`（否则 400，不消费 set）。
   - 查询 `const turn = this.repository.getTurn(turnId)`，判断 `shouldResume = turn !== null && turn.sessionId === sessionId && turn.status === "AWAITING_CLARIFICATION"`。
   - **消费前预校验**：若 `shouldResume` 为真，在消费 `clarification_sets` **之前**调用 `this.runManager.assertCanResumeAfterClarification(sessionId, turnId)`（若引擎不可用或已有活跃 run 返回 `409`/`400` 且不消费 set）。
   - 单题请求走 `repository.answerClarification(sessionId, parsed)`，广播 1 条 `question.answered`；批量请求走 `repository.answerClarificationBatch(sessionId, parsed)`，按顺序为每题广播 `question.answered`。
   - **安全自动续跑**：若 `shouldResume` 为真，调用 `this.runManager.resumeAfterClarification(sessionId, turnId, result.set, answersList)`，返回 `{ ...result, resumed: true, session: updatedSession, turn: handle.turn }`；若续跑阶段意外抛错，`resumeAfterClarification` 已将状态回滚为可恢复的 `FAILED`，不滞留 `AWAITING_CLARIFICATION`。
   - 若 turn 不存在或非 `AWAITING_CLARIFICATION`（例如既有 `http-ws-security.test.ts` 中的独立 DB fixture），仅返回原 `{ set, answer }` 且不自动启动 run，保持 100% 向后兼容。

#### 2.3.6 Frontend (`apps/web`)
1. **`apps/web/src/composables/useBridgeClient.ts`**：
   - `TurnStreamState` 新增：
     ```ts
     export interface TurnClarificationState {
       set: ClarificationSet;
       answers: ClarificationAnswer[];
       status: "pending" | "answered";
     }
     ```
     并在 `TurnStreamState` 中增加 `clarification: TurnClarificationState | null`。
   - `applyEventToTurnStream` 处理：
     - `question.asked`：设置 `state.clarification = { set: event.payload, answers: [], status: "pending" }`。
     - `question.answered`：将 `event.payload` 追加到 `state.clarification.answers`（按 `questionId` 去重），并将 `status` 更新为 `"answered"`。
   - `BridgeClient` 新增：
     - `pendingClarification: Ref<ClarificationSet | null>`（由 `question.asked`、`question.answered`、`loadSession`/`getSession` 的 `detail.pendingClarification` 维护）。
     - `submitClarification(sessionId: string, turnId: string, payload: ClarificationAnswerRequest): Promise<SubmitClarificationResponse>`：发送 `POST /api/sessions/${encodeURIComponent(sessionId)}/clarifications/${encodeURIComponent(turnId)}/answer`，成功后若响应包含 `session`/`turn` 则立即同步本地状态并确保 WS 处于连接态。
   - `isTerminalRefreshEvent` 与 `updateTurnFromEvent` 支持 `"AWAITING_CLARIFICATION"`（`completedAt` 保持 `null`）。
2. **新建 `apps/web/src/components/ClarificationCard.vue`**：
   - Props：`clarification: TurnClarificationState`，`submitting?: boolean`，`error?: string | null`。
   - Emits：`submit: [payload: ClarificationAnswerRequest]`。
   - 渲染规则：
     - 所有来自 Agent 的 `prompt` 与 `option.label` 均经 `sanitizeDisplayText(...)` 清洗（防 XSS）。
     - `status === "pending"`：展示 1–3 个问题卡片，每题 2–4 个可点击单选按钮（`data-testid="clarification-option-<qId>-<optId>"`）；当 `question.allowCustom === true` 或选中 `option.custom === true` 时显示文本框（`data-testid="clarification-custom-input-<qId>"`）。
     - 所有题目均已作答时启用提交按钮（`data-testid="clarification-submit-btn"`）；1 题时提交单题 `ClarificationAnswer` 或批量 `ClarificationBatchAnswer`（统一提交批量格式 `{ answerToTurnId, answers }` 或 1 题时单题格式；为简洁统一，1 题提交单题格式 `{ answerToTurnId, questionId, optionId?, customText? }`，多题提交 `{ answerToTurnId, answers: [...] }`）。
     - `status === "answered"`：折叠为只读“已补充澄清”摘要卡，显示用户所选选项与自定义文本。
3. **视图集成**：
   - `ConversationTurn.vue`：渲染 `<ClarificationCard>`（优先取 `stream?.clarification`，若刷新恢复时 `turn.status === 'AWAITING_CLARIFICATION'` 且 `bridge.pendingClarification.value?.turnId === turn.id` 亦可兜底渲染）；透传 `@submit-clarification`。
   - `DeepResearchProgress.vue`：`turn.status === "AWAITING_CLARIFICATION"` 显示 `"等待您补充澄清"`（蓝色/主色询问图标，非错误态）。
   - `StageTimeline.vue`、`SidebarNav.vue`、`App.vue`：全面补齐 `AWAITING_CLARIFICATION` 状态文案（`"等待澄清"`）与样式，**不展示**失败/中断/恢复按钮；在 `App.vue` 绑定 `@submit-clarification`，并在 `sessionStatus === "AWAITING_CLARIFICATION"` 时禁用底部追问输入框并提示 `"请先回答上方的澄清问题"`。

---

### 2.4 免费金融数据源增强 + 本地缓存 + 安全投影 + Agent/Skill 发现

#### 2.4.1 FRED 公共 CSV 宏观源 (`apps/bridge/src/mcp/providers/market-macro.ts`)
- **固定 HTTPS 端点**（免 API Key，实测 HTTP 200）：
  `https://fred.stlouisfed.org/graph/fredgraph.csv?id=<SERIES_ID>`
- **严格白名单（13 个精选序列）**，与既有 BLS（2 个）+ Treasury（7 个）构成单一事实源 `MACRO_SERIES_CATALOG`：

| Series ID | Source | Frequency | Unit | Default Limit | Title |
|---|---|---|---|---|---|
| `GDPC1` | `FRED` | `quarterly` | `billions_chained_2017_usd` | 20 | Real Gross Domestic Product |
| `PAYEMS` | `FRED` | `monthly` | `thousands` | 36 | All Employees, Total Nonfarm |
| `ICSA` | `FRED` | `weekly` | `count` | 52 | Initial Claims |
| `PCEPILFE` | `FRED` | `monthly` | `index` | 36 | Core PCE Price Index (Ex Food & Energy) |
| `CPILFESL` | `FRED` | `monthly` | `index` | 36 | Core CPI-U (All Items Less Food & Energy) |
| `T10YIE` | `FRED` | `daily` | `percent` | 60 | 10-Year Breakeven Inflation Rate |
| `T5YIE` | `FRED` | `daily` | `percent` | 60 | 5-Year Breakeven Inflation Rate |
| `DFF` | `FRED` | `daily` | `percent` | 60 | Federal Funds Effective Rate |
| `SOFR` | `FRED` | `daily` | `percent` | 60 | Secured Overnight Financing Rate |
| `T10Y2Y` | `FRED` | `daily` | `percent` | 60 | 10-Year Minus 2-Year Treasury Spread |
| `BAMLH0A0HYM2` | `FRED` | `daily` | `percent` | 60 | ICE BofA US High Yield OAS |
| `BAMLC0A0CM` | `FRED` | `daily` | `percent` | 60 | ICE BofA US Corporate IG OAS |
| `VIXCLS` | `FRED` | `daily` | `index` | 60 | CBOE Volatility Index (VIX) |

- **SSRF 与健壮性防护**：
  - 仅允许 `FRED_SERIES` 白名单中的 `seriesId`；固定域名 `fred.stlouisfed.org`、路径 `/graph/fredgraph.csv`、`redirect: "error"`、15 秒取消超时（组合 `options.signal`，并在 `finally` 中 `clearTimeout` 与解绑 abort 监听器，防止内存泄漏）。
  - **响应体大小上限（10 MiB）**：先检查 `Content-Length` 并在流式读取时硬限制 <= `10 * 1024 * 1024` 字节，超限立即中止并抛 `DataSourceError`。
  - 去除可选 UTF-8 BOM（`\uFEFF`）并兼容 `\r\n` / `\n` 换行；校验 CSV 表头（第 1 列 `observation_date` 或 `DATE`，第 2 列与 `seriesId` 大小写无关匹配），拒绝 HTML 报错页。
  - 逐行解析：校验 `YYYY-MM-DD` 为合法 UTC 日期；值为 `"."` 或空串 `""` 或 `NaN`/`Infinity` 非有限数时**不进入 `periods`**，而是记录其日期到 `missingPeriods`（受年份窗口与 `limit` 输出窗口对齐裁剪）；若过滤后 `periods` 为空则抛 `DataSourceError`，由 `mcp/server.ts` 自动写入 `data_gap`。
  - `MacroSeriesResult` 类型扩展：
    - `source: "BLS" | "Treasury" | "FRED"`
    - `frequency: "daily" | "weekly" | "monthly" | "quarterly"`
    - `unit`: `"index" | "percent" | "billions_chained_2017_usd" | "thousands" | "count"`

#### 2.4.2 轻量本地磁盘 JSON TTL 缓存 (`apps/bridge/src/mcp/providers/macro-cache.ts`)
- **目录解析**（复用 `parquet-price-store.ts` 约定，单测默认隔离）：
  1. `options.cacheDir === null` → 禁用缓存。
  2. `typeof options.cacheDir === "string"` → `path.resolve(options.cacheDir)`。
  3. `process.env.ANCHOR_MARKET_DATA_DIR?.trim()` → `path.join(path.resolve(envDir), "macro")`。
  4. `process.env.NODE_ENV === "test"` → `null`（单元测试默认不读写宿主机 `~/.anchor`）。
  5. 否则 → `path.join(os.homedir(), ".anchor", "market-data", "macro")`。
- **TTL 策略**（可通过 `options.cacheTtlMs` 覆盖）：
  - `daily`: 6 小时（`6 * 3600 * 1000`）
  - `weekly`: 24 小时（`24 * 3600 * 1000`）
  - `monthly` / `quarterly`: 72 小时（`72 * 3600 * 1000`）
- **缓存结构与原子写入**：
  - 文件名严格校验 `/^[A-Z0-9_]{1,32}$/` → `${seriesId}.json`。
  - 存储切片前的完整有效观测（`fullPeriods` + `missingPeriods` + 元数据 + `fetchedAtMs` + `asOf`），缓存命中时保留原始 `asOf` 采集时间戳，使同一序列不同 `startYear`/`endYear`/`limit` 查询复用同一份磁盘缓存。
  - 写入流程：`mkdir(dir, { recursive: true })` → 写 `${filePath}.${randomUUID()}.tmp` → `rename(tmp, filePath)`；若写或 `rename` 失败在 `catch` 中静默 `rm(tmp, { force: true })` 清理残留 `.tmp`；若读到损坏 JSON 或版本不匹配则忽略缓存回退实时拉取。

#### 2.4.3 Yahoo Finance 免费市场视图扩容 (`apps/bridge/src/mcp/providers/market-macro.ts`)
- `MARKET_PRESETS` 扩展至 7 组：
  ```ts
  export const MARKET_PRESETS = {
    major_indices: ["^GSPC", "^DJI", "^IXIC", "^RUT"],
    sector_etfs: ["XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC"],
    fx_commodity: ["EURUSD=X", "JPY=X", "GC=F", "CL=F"],
    vix_term_structure: ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VIX1Y"],
    cross_asset: ["SPY", "QQQ", "IWM", "TLT", "IEF", "HYG", "LQD", "GLD", "USO", "UUP", "^VIX"],
    commodities: ["GC=F", "SI=F", "CL=F", "BZ=F", "NG=F", "HG=F"],
    global_indices: ["^GSPC", "^IXIC", "^FTSE", "^GDAXI", "^N225", "^HSI", "000001.SS"],
  } as const;
  ```
- **`vix_term_structure` 期限结构判定**：
  - 当 `options.preset === "vix_term_structure"` 时，在 `MarketViewResult` 附带 `termStructure?: VixTermStructureSummary`：
    ```ts
    export type VixTermRegime = "contango" | "backwardation" | "flat" | "unknown";

    export interface VixTermStructurePoint {
      symbol: "^VIX9D" | "^VIX" | "^VIX3M" | "^VIX6M" | "^VIX1Y";
      tenorDays: number; // 9, 30, 90, 180, 365
      value: number | null;
    }

    export interface VixTermStructureSummary {
      regime: VixTermRegime;
      frontSymbol: "^VIX";
      backSymbol: "^VIX3M";
      frontValue: number | null;
      backValue: number | null;
      spread: number | null;   // backValue - frontValue
      slopePct: number | null; // ((backValue - frontValue) / frontValue) * 100
      points: VixTermStructurePoint[];
    }
    ```
  - 判定规则：
    - 若 `^VIX` 或 `^VIX3M` 缺失或 `<= 0` → `regime = "unknown"`，`spread = null`，`slopePct = null`。
    - 否则 `spread = round(back - front, 4)`，`slopePct = round((spread / front) * 100, 4)`：
      - `Math.abs(slopePct) < 1.0` → `"flat"`
      - `spread > 0` → `"contango"`
      - `spread < 0` → `"backwardation"`

#### 2.4.4 安全白名单投影与 Agent/Skill 发现同步
1. **`apps/bridge/src/server/evidence-view.ts`**：
   - `macroSeriesView`：
     - 复用修复后的 `isDate` 校验每条观测的 `row.date`（拒绝非法公历日如 `2026-02-30`）。
     - 从 `market-macro.ts` 导入 `MACRO_SERIES_META` 单一事实源，按 `seriesId` 精确核验 `source`、`frequency`、`unit` 与 `sourceUrl` 一致性（禁止跨源伪造或未知 URL）。
     - `macroSourceUrl` 与 `publicUrl` 放行精确的 FRED CSV 链接：`https://fred.stlouisfed.org/graph/fredgraph.csv?id=<WHITELISTED_FRED_ID>`（无端口、无鉴权、无 hash、仅单查询参数 `id`）。
   - `yahooMarketsView`（新增专用白名单投影，替代通用 `project()` 对 `yahoo:markets` 的弱投影）：
     - 严格投影 `view`、`sampleScope`（`kind` 仅允许 `"user_symbols"`、7 组白名单 preset、或匹配 `/^yahoo_screener:[a-z0-9_-]{1,40}$/i` 的 screener 标识；`requested` 最多 50 个合法符号；`returned` / `limit` 非负整数）、`observedAt`、`rows`（硬上限 50 行，每行仅 `symbol`、`price`、`currency`、`changePercent`、`marketCap`、`observedAt`）、`coverage`（`missingSymbols` 最多 50 个合法符号、`complete: false`）、`sourceUrl`（限 `https://finance.yahoo.com/markets/`）、`asOf`。
     - 若存在 `termStructure`：严格投影 `regime`（4 值枚举）、`frontSymbol: "^VIX"`、`backSymbol: "^VIX3M"`、有限数值 `frontValue`/`backValue`/`spread`/`slopePct`（或 `null`）、以及最多 5 个合法 VIX `points`。
   - `publicUrl` 同步放行 `https://finance.yahoo.com/markets/` 与上述白名单 FRED URL。
2. **`apps/bridge/src/mcp/server.ts`**：
   - 从 `market-macro.ts` 导入 `MARKET_PRESET_NAMES`、`ALL_MACRO_SERIES_IDS`，更新 `BUILTIN_TOOLS` 中 `markets` 与 `macro_series` 的 schema `enum` 与 `description`。
3. **`apps/bridge/src/agents/specialists.ts`**：
   - `macro`：`recommendedTools` 增加 `"macro_series"`、`"markets"`；`systemPrompt` 列出 FRED 宏观/利率/通胀/信用序列与 `markets` 新预设。
   - `risk`：`recommendedTools` 增加 `"markets"`、`"macro_series"`；`systemPrompt` 说明可用 `markets({ preset: "vix_term_structure" })` 及 FRED `BAMLH0A0HYM2`/`BAMLC0A0CM`/`VIXCLS` 评估系统性波动与信用利差风险。
   - `quant`：`recommendedTools` 增加 `"markets"`；`systemPrompt` 说明可用 `markets` 预设快速获取跨资产/VIX 期限结构截面。
4. **`apps/bridge/src/skills/catalog.ts`**：
   - `macro-outlook`：`recommendedTools` 增加 `"macro_series"`、`"markets"`，更新 SOP 引导优先使用 FRED `macro_series`（增长/就业/核心通胀/盈亏平衡通胀/政策利率/收益率曲线/信用利差）与 `markets`（`cross_asset`、`vix_term_structure`、`commodities`、`global_indices`）。
   - `market-brief`：`recommendedTools` 增加 `"markets"`、`"macro_series"`，更新 SOP 引导使用 `markets` 预设组合快速覆盖美股/板块/全球指数/大宗/VIX 期限结构。

---

## 3. 边界条件与风险控制

1. **澄清竞态控制**：`handleClarificationAsked` 通过 `claimTerminal(active)` 与 `timeout` / `terminalRecovery` / `cancelRun` 互斥；若用户恰好在澄清前取消运行，忽略延迟到达的澄清。
2. **防止澄清死循环**：澄清恢复续跑时强制 `allowClarification: false`，MCP `tools/list` 不再暴露 `ask_user`，`tools/call` 硬拒绝。
3. **页面刷新/断线恢复**：`GET /api/sessions/:id` 返回 `pendingClarification`；WS 重连按 `lastSeq` 回放 `question.asked`/`question.answered` 事件；Bridge 重启不将 `AWAITING_CLARIFICATION` 误标为 `INTERRUPTED`。
4. **既有单测兼容性**：`POST /api/sessions/:id/clarifications/:turnId/answer` 仅在目标 turn 存在且状态为 `AWAITING_CLARIFICATION` 时自动续跑，不破坏 `http-ws-security.test.ts` 中针对独立 fixture 的断言。
5. **FRED 限流与缺失值**：单次请求 15s 超时，不跟踪重定向；`.` 缺失值记入 `missingPeriods`；空序列或 HTTP 非 200 抛 `DataSourceError` 落 `data_gap`；本地磁盘 TTL 缓存显著降低重复请求频率。
6. **严禁 SEC EDGAR**：所有新增代码、测试、Skill 与 Specialist 均不引入任何 SEC EDGAR 请求或指引。
