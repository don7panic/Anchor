# Phase 5 研发拆单（Tasks & Wave Plan）

- **Feature**: `phase5-financial-clarification`
- **设计文档**: [01-design.md](./01-design.md)
- **测试用例**: [02-test-cases.md](./02-test-cases.md)
- **目标仓库**: `Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
- **状态流转**: `PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

---

## Wave 依赖拓扑

```text
Wave 1 (并行，文件严格隔离):  T1 (@anchor/shared)  |  T2 (FRED + 缓存 + Yahoo 市场视图)  |  T3 (UTC calendar + prompts)
                                      │                               │                           │
Wave 2 (并行，文件严格隔离):  T4 (DB v6 + MCP Server + 安全投影 + Specialists/Skills)  [依赖 T1, T2, T3]
                              T6 (Frontend apps/web 澄清闭环 UI & Client)             [依赖 T1]
                                      │                               │
Wave 3 (串行):                T5 (RunManager + index.ts + HTTP/WS 澄清续跑 & 日历注入) [依赖 T1, T3, T4]
                                      │
Wave 4 (串行):                T7 (Mock ACP + Playwright E2E + 全量门禁 + 真实 Codex qwen 验收) [依赖 T4, T5, T6]
```

---

## Wave 1（可并行，零文件冲突）

### Task T1 — Shared 澄清状态与批量作答契约
- **Wave**: Wave 1
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-lite`
- **状态**: `DONE`
- **改动文件范围**:
  - `packages/shared/src/events.ts`
  - `packages/shared/src/api.ts`
  - `packages/shared/src/clarification.ts`
  - `packages/shared/test/clarification.test.ts`
  - `packages/shared/test/contracts.test.ts`
- **任务要点**:
  1. `sessionStatusSchema` 与 `sessionTurnStatusSchema` 新增 `"AWAITING_CLARIFICATION"`。
  2. `clarification.ts` 新增 `clarificationAnswerItemSchema`、`clarificationBatchAnswerSchema`、`clarificationAnswerRequestSchema`（兼容单题 `clarificationAnswerSchema`）。
  3. `api.ts` 在 `sessionDetailResponseSchema` 新增可选 `pendingClarification: clarificationSetSchema.nullable().optional()`，并新增 `submitClarificationResponseSchema`。
  4. 补充对应 Zod 契约单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/shared build && pnpm --filter @anchor/shared typecheck && pnpm vitest run packages/shared/test/clarification.test.ts packages/shared/test/contracts.test.ts && pnpm lint
  ```

### Task T2 — FRED 公共 CSV 宏观源 + 本地磁盘 JSON TTL 缓存 + Yahoo 市场视图扩容
- **Wave**: Wave 1
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-pro`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/bridge/src/mcp/providers/macro-cache.ts`（新建）
  - `apps/bridge/src/mcp/providers/market-macro.ts`
  - `apps/bridge/test/market-macro.test.ts`
- **任务要点**:
  1. 实现 `macro-cache.ts`：复用 `ANCHOR_MARKET_DATA_DIR/macro` 或 `~/.anchor/market-data/macro`（`NODE_ENV === "test"` 默认禁用除非显式传 `cacheDir`），原子写（`.tmp` + `rename`），按频率控制 TTL（daily 6h / weekly 24h / monthly & quarterly 72h），损坏 JSON 优雅降级。
  2. 扩展 `market-macro.ts`：
     - 导出单一事实源 `FRED_SERIES`（13 个白名单序列）、`MACRO_SERIES_META`、`ALL_MACRO_SERIES_IDS`、`MARKET_PRESET_NAMES`。
     - 实现 FRED 公共 CSV 拉取（固定 `https://fred.stlouisfed.org/graph/fredgraph.csv?id=<ID>`、`redirect: "error"`、15s 超时、表头校验、过滤 `.` 缺失值记入 `missingPeriods`、空序列/错误抛 `DataSourceError`）。
     - 扩展 `MARKET_PRESETS` 新增 `vix_term_structure`、`cross_asset`、`commodities`、`global_indices`，为 `vix_term_structure` 计算 `termStructure`（`contango`/`backwardation`/`flat`/`unknown` + 5 点曲线）。
  3. 补充 `market-macro.test.ts` 覆盖 FRED、缺失值、SSRF/错误、本地缓存命中/过期/损坏/测试隔离及 VIX 期限结构 4 种状态。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/market-macro.test.ts && pnpm lint
  ```

### Task T3 — UTC 日历上下文模块与主/子研究提示词扩展
- **Wave**: Wave 1
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-lite`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/bridge/src/agents/calendar.ts`（新建）
  - `apps/bridge/src/agents/prompts.ts`
  - `apps/bridge/test/agents-skills.test.ts`
- **任务要点**:
  1. 新建 `calendar.ts`（保留 Apache-2.0 版权头并注明移植自 `TradingAgents/src/engine/calendar.ts`），导出 `withWeekday(isoDate)` 与 `calendarContext(now)`。
  2. `prompts.ts` 的 `BuildMainSystemPromptOptions` 新增 `clarificationContext?: string | undefined`，在有澄清答案时注入 `## User Clarification Answers` 并禁止再次调用 `ask_user`；无澄清答案时补充简明 `ask_user` 使用纪律。
  3. 在 `agents-skills.test.ts` 补充 `calendarContext` 与 `clarificationContext` 单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/agents-skills.test.ts && pnpm lint
  ```

---

## Wave 2（可并行，依赖 Wave 1，零文件冲突）

### Task T4 — Bridge DB v6 迁移 + `isDateString`/`isDate` 修复 + MCP/安全投影/专家与 Skill 发现同步
- **Wave**: Wave 2
- **目标仓库**: `Anchor`
- **前置依赖**: `T1`, `T2`, `T3`
- **指派角色**: `dev-pro`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/bridge/src/db/schema.ts`
  - `apps/bridge/src/db/repository.ts`
  - `apps/bridge/src/mcp/server.ts`
  - `apps/bridge/src/server/evidence-view.ts`
  - `apps/bridge/src/agents/specialists.ts`
  - `apps/bridge/src/skills/catalog.ts`
  - `apps/bridge/test/repository.test.ts`
  - `apps/bridge/test/mcp-server.test.ts`
  - `apps/bridge/test/evidence-view.test.ts`
  - `apps/bridge/test/agents-skills.test.ts`
- **任务要点**:
  1. `schema.ts`：升级 `SCHEMA_USER_VERSION = 6`，先补齐 v5 缺失列与 `product_settings`（移除硬编码 `user_version = 5`），再在 `currentVersion < 6` 事务中执行 `migrateV5ToV6`（重建 `research_sessions`、`session_turns` 与 `clarification_sets` 及索引，支持 `AWAITING_CLARIFICATION`、`cancelled` 与 `answers_json TEXT`），恢复 `PRAGMA foreign_keys = ON` 后执行 `PRAGMA foreign_key_check` 断言零违例。
  2. `repository.ts`：实现 `getPendingClarification`（防御 `expires_at === null`）、`reconcileExpiredClarification`、`cancelPendingClarification` 与统一校验口径的 `answerClarification`（多题拒绝单题格式）/ `answerClarificationBatch`。
  3. `mcp/server.ts`：
     - 修复 `isDateString` 双反斜杠 Bug 并校验合法 UTC 公历日期。
     - 从 `market-macro.ts` 导入 `ALL_MACRO_SERIES_IDS` 与 `MARKET_PRESET_NAMES`，同步更新 `BUILTIN_TOOLS` 枚举、描述与校验逻辑。
     - `RegisterRunOptions` / `RunContext` 新增 `allowClarification?: boolean`（默认 `true`），控制 `ask_user` 的可见性与放行。
  4. `evidence-view.ts`：
     - 修复第 3 行 `isDate` 双反斜杠 Bug 并在 `macroSeriesView` 复用校验 `row.date`。
     - 扩展 `macroSeriesView` 与 `publicUrl` 支持 13 个 FRED 序列、`quarterly`/`weekly` 频率、新单位及精确 FRED CSV URL 白名单。
     - 新增 `yahooMarketsView` 精确白名单投影 `yahoo:markets`（`yahoo_screener:<safe>` 严格正则、`rows` 上限 50）与 `termStructure` 并放行 `https://finance.yahoo.com/markets/`。
  5. `specialists.ts` & `skills/catalog.ts`：同步 `macro`/`risk`/`quant` 专家与 `macro-outlook`/`market-brief` Skill 的工具清单与提示词（严禁引入 SEC EDGAR）。
  6. 补充 `repository.test.ts`（含 v2/v3/v4/v5 → v6 迁移与 `PRAGMA foreign_key_check`）、`mcp-server.test.ts`（含 `screen` 日期回归）、`evidence-view.test.ts`、`agents-skills.test.ts` 单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/shared build && pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/repository.test.ts apps/bridge/test/mcp-server.test.ts apps/bridge/test/evidence-view.test.ts apps/bridge/test/agents-skills.test.ts && pnpm lint
  ```

### Task T6 — Frontend (`apps/web`) `ask_user` 澄清交互 UI 与状态闭环
- **Wave**: Wave 2
- **目标仓库**: `Anchor`
- **前置依赖**: `T1`
- **指派角色**: `dev-pro`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/web/src/composables/useBridgeClient.ts`
  - `apps/web/src/components/ClarificationCard.vue`（新建）
  - `apps/web/src/components/ConversationTurn.vue`
  - `apps/web/src/components/DeepResearchProgress.vue`
  - `apps/web/src/components/StageTimeline.vue`
  - `apps/web/src/components/SidebarNav.vue`
  - `apps/web/src/App.vue`
  - `apps/web/test/use-bridge-client.test.ts`
  - `apps/web/test/conversation-ui.test.ts`
- **任务要点**:
  1. `useBridgeClient.ts`：处理 `question.asked` / `question.answered` 事件、`AWAITING_CLARIFICATION` 状态、`detail.pendingClarification` 刷新恢复，并新增 `submitClarification(sessionId, turnId, payload)` 方法。
  2. 新建 `ClarificationCard.vue`：支持 1–3 题单选与可选自定义文本输入、XSS 清洗（`sanitizeDisplayText`）、提交态与已回答只读摘要态、带清晰 `data-testid`。
  3. 更新 `ConversationTurn.vue`、`DeepResearchProgress.vue`、`StageTimeline.vue`、`SidebarNav.vue`、`App.vue`：渲染澄清卡片、展示 `"等待澄清"` 状态且不触发失败/中断 UI、澄清期间禁用底部追问框并提示先回答澄清问题。
  4. 补充前端单测（`use-bridge-client.test.ts`、`conversation-ui.test.ts`）。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/shared build && pnpm --filter @anchor/web typecheck && pnpm vitest run apps/web/test/use-bridge-client.test.ts apps/web/test/conversation-ui.test.ts && pnpm lint
  ```

---

## Wave 3（串行，依赖 Wave 1 & Wave 2）

### Task T5 — Bridge 澄清编排续跑与 UTC 日历注入 (`run-manager.ts`, `index.ts`, `http-ws-server.ts`)
- **Wave**: Wave 3
- **目标仓库**: `Anchor`
- **前置依赖**: `T1`, `T3`, `T4`
- **指派角色**: `dev-pro`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/bridge/src/orchestrator/run-manager.ts`
  - `apps/bridge/src/index.ts`
  - `apps/bridge/src/server/http-ws-server.ts`
  - `apps/bridge/test/ask-user.test.ts`
  - `apps/bridge/test/run-manager.test.ts`
  - `apps/bridge/test/http-ws-security.test.ts`
- **任务要点**:
  1. `run-manager.ts`：
     - 在 `launchTurn` 与 `runSpecialist` 中自动注入 `calendarContext(new Date(this.currentTimeMs()))`。
     - 实现 `handleClarificationAsked(set)`：仅同步抢占终态、清理主定时器、以短宽限（`setTimeout(..., 100)`）终止子专家与 runner，**不在回调中提前注销 MCP run 或广播事件**；待 `executeRun` 清理 `activeRuns` 并将 DB 置为 `AWAITING_CLARIFICATION` 后再广播 `question.asked` 与 `session.state(AWAITING_CLARIFICATION)`（消除立即提交死锁与 `RUN_EXPIRED` 误判）。
     - 扩展 `cancelRun` 支持取消 `AWAITING_CLARIFICATION` 会话（置 `INTERRUPTED` 并作废 pending set）；`startTurn` / `resumeRun` 先收敛过期澄清并拦截活跃 `AWAITING_CLARIFICATION`（抛 `CLARIFICATION_PENDING`）。
     - 实现 `assertCanResumeAfterClarification`（消费前预校验引擎可用性）与 `resumeAfterClarification`（保留 `approvedPlanTurnId` 与 `requestedConfig`、注入 `clarificationContext`、`allowClarification: false`、异常时回滚为 `FAILED`）。
  2. `index.ts`：将 `mcpOptions.onClarificationAsked` 绑定到 `refs.runManager?.handleClarificationAsked(set)`。
  3. `http-ws-server.ts`：
     - `GET /api/sessions/:id` 先收敛过期澄清再返回 `pendingClarification`。
     - `POST /api/sessions/:id/turns` 与 `resume` 将 `CLARIFICATION_PENDING` 映射为 `409 Conflict`。
     - `POST /api/sessions/:id/clarifications/:turnId/answer` 兼容单题与批量作答，消费前预校验续跑条件，仅当目标 turn 为 `AWAITING_CLARIFICATION` 时自动续跑（保持既有 `http-ws-security.test.ts` 独立 fixture 100% 兼容）。
  4. 补充 `ask-user.test.ts`、`run-manager.test.ts`、`http-ws-security.test.ts` 集成测试（覆盖立即提交无死锁、重复提交 400、取消/过期/409 并发拦截与续跑保留计划/配置）。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/shared build && pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/ask-user.test.ts apps/bridge/test/run-manager.test.ts apps/bridge/test/http-ws-security.test.ts && pnpm lint
  ```

---

## Wave 4（串行，依赖全部研发任务）

### Task T7 — Playwright E2E 澄清闭环 + 全量门禁与覆盖率 + 规范同步 + 真实 Codex (qwen) 验收
- **Wave**: Wave 4
- **目标仓库**: `Anchor`
- **前置依赖**: `T4`, `T5`, `T6`
- **指派角色**: `dev-pro`
- **状态**: `DONE`
- **改动文件范围**:
  - `apps/bridge/test/mock-acp-agent.ts`
  - `e2e/workbench.spec.ts`
  - `docs/designs/acp-financial-workbench-design.md`
  - `AGENTS.md`
- **任务要点**:
  1. 在 `mock-acp-agent.ts` 增加 `clarify-then-complete` 场景：首轮调用 `ask_user`（2 题含自定义文本），续跑时读取 `## User Clarification Answers` 后拉取证据并产出完整 `<anchor-final>` + `<anchor-overview>` 报告。
  2. 在 `e2e/workbench.spec.ts` 新增 Playwright E2E 用例：覆盖 `ask_user` 卡片渲染、页面 `reload()` 恢复、用户选择选项 + 自定义输入提交、自动续跑产出带引用最终报告。
  3. 按 `AGENTS.md §5.6` 同步更新 `docs/designs/acp-financial-workbench-design.md` 与 `AGENTS.md`（记录 DB v6 `AWAITING_CLARIFICATION` 状态机、FRED 公共 CSV 源及 Yahoo 新市场视图安全投影策略）。
  4. 执行全量自动化门禁与覆盖率校验：`pnpm typecheck && pnpm lint && pnpm build && pnpm test:coverage && pnpm test:e2e`。
  5. 执行真实 Codex（qwen 免费模型）端到端验收：
     - 场景 A：FRED（`T10Y2Y` / `BAMLH0A0HYM2`）+ Yahoo `vix_term_structure` 真实研究报告与磁盘缓存命中验证。
     - 场景 B：真实 `ask_user` 触发 → `AWAITING_CLARIFICATION` → 提交答案 → 自动续跑产出最终报告。
- **验收命令**:
  ```bash
  pnpm typecheck && pnpm lint && pnpm build && pnpm test:coverage && pnpm test:e2e
  ```
