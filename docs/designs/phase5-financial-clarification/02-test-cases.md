# Phase 5 测试用例与验收清单

- **Feature**: `phase5-financial-clarification`
- **对应设计**: [01-design.md](./01-design.md)
- **验收门禁**（严格对齐 `AGENTS.md §5`）：
  1. `pnpm typecheck` 与 `pnpm build` 零错误
  2. `pnpm lint` 零告警
  3. `pnpm test` 全量通过（核心模块覆盖率 >= 85%）
  4. `pnpm test:e2e`（Playwright + Mock ACP）全量通过
  5. 真实 Codex（qwen 免费模型）端到端研究闭环验收通过

---

## 1. 单元测试（Unit Tests）

### 1.1 `isDateString` / `isDate` 正则修复回归
- **文件**: `apps/bridge/test/mcp-server.test.ts`、`apps/bridge/test/evidence-view.test.ts`
- **用例**:
  - `TC-DATE-01`: `screen` 工具传入合法 `periodEnd: "2025-12-31"` 与 `priorPeriodEnd: "2024-12-31"` 不再报 `Invalid screen period`，能正常进入筛选逻辑。
  - `TC-DATE-02`: `screen` 传入格式错误（`"2025/12/31"`、`"2025-1-1"`）或非法公历日期（`"2025-02-30"`）时返回 `INVALID_ARGUMENTS` / `Invalid screen period`。
  - `TC-DATE-03`: `evidenceView` 处理包含合法 `start: "2024-01-01"`、`end: "2024-12-31"` 的 `quant:dcf` `dcfInputs` 时，不再因双反斜杠 Bug 丢弃 `dcfInputs`。

### 1.2 UTC 日历上下文 (`calendar.ts` & `prompts.ts`)
- **文件**: `apps/bridge/test/agents-skills.test.ts`
- **用例**:
  - `TC-CAL-01`: `withWeekday("2026-12-24")` 返回 `"2026-12-24 (Thursday)"`；跨年边界 `"2026-01-01"` 返回 `"2026-01-01 (Thursday)"`。
  - `TC-CAL-02`: `calendarContext(new Date("2026-12-24T16:30:00Z"))` 输出包含当日 UTC 日期+星期及连续前 7 天（`2026-12-23` 至 `2026-12-17`）与正确星期。
  - `TC-CAL-03`: `buildMainSystemPrompt` 在传入 `clarificationContext` 时渲染 `## User Clarification Answers` 段；未传入时包含简明 `ask_user` 使用纪律。
  - `TC-CAL-04`: `RunManager` 启动主研究与子专家研究时，传递给 runner 的 prompt 均包含 `## Session Calendar Context` 与与注入 `now()` 一致的 UTC 日期文本。

### 1.3 Shared Clarification Contracts & DB Migration v6
- **文件**: `packages/shared/test/clarification.test.ts`、`packages/shared/test/contracts.test.ts`、`apps/bridge/test/repository.test.ts`
- **用例**:
  - `TC-CLR-SH-01`: `sessionStatusSchema` 与 `sessionTurnStatusSchema` 接受 `"AWAITING_CLARIFICATION"`。
  - `TC-CLR-SH-02`: `clarificationBatchAnswerSchema` 接受 1–3 题作答，拒绝空数组、>3 题、既无 `optionId` 也无 `customText` 的条目、以及未知字段。
  - `TC-CLR-DB-01`: 从 schema v2/v3/v4/v5 数据库打开 `AnchorRepository` 均能自动无损迁移至 v6，既有 session/turn/evidence/config 数据完整保留，`PRAGMA foreign_key_check` 断言零外键违例，并允许写入 `AWAITING_CLARIFICATION` 状态与 `clarification_sets.answers_json`。
  - `TC-CLR-DB-02`: `reconcileInterruptedSessions()` 仅将 `RUNNING` 置为 `INTERRUPTED`，**保留**未过期的 `AWAITING_CLARIFICATION` 会话与 turn；已过期或 `expires_at === null` 的 `AWAITING_CLARIFICATION` 会话自动收敛为 `INTERRUPTED`。
  - `TC-CLR-DB-03`: `getPendingClarification(sessionId)` 返回未过期 `pending` 集合；过期、`expires_at === null`、已取消或已回答后返回 `null`。
  - `TC-CLR-DB-04`: 统一单题与多题作答校验：多题集合（`questions.length > 1`）拒绝单题格式提交；单题与批量均拒绝既无 `optionId` 也无 `customText`、跨 session、过期、漏题、重复 `questionId`、非法 `optionId`、以及既未设 `allowCustom: true` 也未选 `option.custom: true` 时的 `customText`；合法提交后原子更新为 `answered` 并落库 `answers_json`。

### 1.4 FRED 公共 CSV 宏观源 + 本地 JSON TTL 缓存
- **文件**: `apps/bridge/test/market-macro.test.ts`
- **用例**:
  - `TC-FRED-01`: 13 个精选 FRED 序列（`GDPC1`、`PAYEMS`、`ICSA`、`PCEPILFE`、`CPILFESL`、`T10YIE`、`T5YIE`、`DFF`、`SOFR`、`T10Y2Y`、`BAMLH0A0HYM2`、`BAMLC0A0CM`、`VIXCLS`）全部可解析，返回正确的 `source: "FRED"`、`frequency`、`unit`、`sourceUrl`（`https://fred.stlouisfed.org/graph/fredgraph.csv?id=<ID>`）与 `asOf`。
  - `TC-FRED-02`: CSV 中包含 `"."`、空串 `""`、`NaN`/`Infinity` 缺失值行以及 `\r\n` + UTF-8 BOM 时，合法数值正确解析，缺失行被过滤不进入 `periods`，其日期按年份窗口与 `limit` 输出窗口对齐记入 `coverage.missingPeriods`。
  - `TC-FRED-03`: `startYear` / `endYear` 与 `limit` 裁剪正确，按日期升序返回最新 `limit` 条。
  - `TC-FRED-04`: 非白名单 `seriesId`（如 `../etc/passwd` 或 `UNLISTED`）在 MCP 层与 provider 层均被硬拒绝，不发网络请求；HTTP 请求携带 `redirect: "error"`；响应超 10 MiB 上限、HTML 错误页、全空序列或 HTTP 500 时抛 `DataSourceError` 并落 `data_gap` 证据。
  - `TC-CACHE-01`: 显式指定临时 `cacheDir` 时，首次拉取 FRED 写入原子 JSON 文件；TTL 内第二次调用（甚至不同 `limit`/`startYear`）命中缓存，保留原始 `asOf` 采集时间戳，不触发二次 `fetchImpl` 调用。
  - `TC-CACHE-02`: 超过 TTL 后自动重新拉取并刷新缓存文件；磁盘缓存 JSON 损坏时优雅降级为实时拉取，不崩溃；写失败时清理残留 `.tmp` 文件。
  - `TC-CACHE-03`: `NODE_ENV === "test"` 且未显式传 `cacheDir` 时默认禁用磁盘缓存，保证测试间零污染。

### 1.5 Yahoo Finance 市场视图扩容与 VIX 期限结构
- **文件**: `apps/bridge/test/market-macro.test.ts`
- **用例**:
  - `TC-MKT-01`: `MARKET_PRESETS` 支持 `vix_term_structure`、`cross_asset`、`commodities`、`global_indices` 共 7 组预设，MCP `tools/list` 枚举与校验同步。
  - `TC-MKT-02`: `vix_term_structure` 期限结构判定覆盖全部边界与 4 种状态：
    - `^VIX = 15, ^VIX3M = 18` → `regime: "contango"`, `spread: 3`, `slopePct: 20`。
    - `^VIX = 28, ^VIX3M = 23` → `regime: "backwardation"`, `spread: -5`, `slopePct ≈ -17.8571`。
    - `^VIX = 18.0, ^VIX3M = 18.1`（`|slopePct| < 1%`）→ `regime: "flat"`；临界值 `|slopePct| === 1.0`（如 `^VIX = 20, ^VIX3M = 20.2`）→ `regime: "contango"`（负向 `-1.0` → `"backwardation"`）。
    - `^VIX3M` 缺失或 `^VIX <= 0` → `regime: "unknown"`, `spread: null`, `slopePct: null`，且缺失标的进入 `coverage.missingSymbols` 并落 `coverageGapId`。

### 1.6 安全投影与 Agent/Skill 发现同步
- **文件**: `apps/bridge/test/evidence-view.test.ts`、`apps/bridge/test/agents-skills.test.ts`
- **用例**:
  - `TC-PROJ-01`: `evidenceView` 正确投影 FRED `macro:series` 证据（含 `quarterly`/`weekly` 频率、新单位及 `https://fred.stlouisfed.org/graph/fredgraph.csv?id=...` 公开链接），并拒绝非白名单 URL、恶意查询参数或来源/单位篡改。
  - `TC-PROJ-02`: `evidenceView` 正确投影 `yahoo:markets`（含 `termStructure` 4 态枚举与 5 点曲线、合法 `sampleScope.kind`、`https://finance.yahoo.com/markets/` 链接），剔除任何注入的未知自由文本字段（如 XSS payload）。
  - `TC-DISC-01`: `macro` / `risk` / `quant` 专家 `recommendedTools` 与 `systemPrompt`、`macro-outlook` / `market-brief` Skill 均包含对应 `macro_series` / `markets` 工具与新预设/序列说明，且零 SEC EDGAR 引用。

---

## 2. 后端集成测试（Bridge Integration Tests）

### 2.1 `ask_user` 编排与 HTTP/WS 闭环
- **文件**: `apps/bridge/test/ask-user.test.ts`、`apps/bridge/test/run-manager.test.ts`、`apps/bridge/test/http-ws-security.test.ts`
- **用例**:
  - `TC-ASK-INT-01`: 主 Agent 调用 `ask_user` → MCP `tools/call` 正常收到 `{ status: "CLARIFICATION_REQUIRED" }` 无 `RUN_EXPIRED` 误判 → `RunManager` 完成 `activeRuns` 清理并将 DB 置为 `AWAITING_CLARIFICATION` 后再广播 `question.asked` 与 `session.state(AWAITING_CLARIFICATION)`（**无** `run.failed`，**不触发** `requireReport`）；客户端在收到 `question.asked` 回调内**立刻**调用 `POST .../answer` 无竞态死锁。
  - `TC-ASK-INT-02`: 调用 `GET /api/sessions/:id` 返回 `session.status === "AWAITING_CLARIFICATION"` 且 `pendingClarification` 非空。
  - `TC-ASK-INT-03`: 调用 `POST /api/sessions/:id/clarifications/:turnId/answer`（单题与多题批量两种格式）→ 落库答案、广播 `question.answered`、自动调用 `resumeAfterClarification` 续跑同一 turn（完整保留 `approvedPlanTurnId` 与 `requestedConfig`）；续跑 prompt 注入 `## User Clarification Answers`；续跑的 MCP `tools/list` **不再包含** `ask_user`；重复提交答案返回 `400` 且不重复触发续跑；续跑完成后产出最终报告、`turn.status === "COMPLETED"`、`session.status === "COMPLETED"`。
  - `TC-ASK-INT-04`: 既有独立 fixture（session 为 `IDLE`、无 `AWAITING_CLARIFICATION` turn）提交答案时，仍仅记录答案与 1 条 `question.answered` 事件，不自动拉起 run（既有安全测试 100% 兼容）。
  - `TC-ASK-INT-05`: `AWAITING_CLARIFICATION` 状态机边界：
    - 并发调用 `POST /api/sessions/:id/turns` 或 `POST /api/sessions/:id/resume` 返回 `409 Conflict`；
    - 调用 `POST /api/sessions/:id/cancel` 成功取消，pending set 置为 `cancelled`，turn 与 session 置为 `INTERRUPTED` 并广播 `session.state(INTERRUPTED)`；
    - 澄清集超过 30 分钟过期后，访问 `GET /api/sessions/:id` 或写接口自动收敛为 `INTERRUPTED` 不永久锁死；
    - 引擎被禁用时 `POST .../answer` 预校验失败且**不消费** pending set；若消费后启动续跑抛错，turn 与 session 回滚为 `FAILED` 而非滞留 `AWAITING_CLARIFICATION`。

---

## 3. 前端单元测试（Web Unit Tests）

- **文件**: `apps/web/test/use-bridge-client.test.ts`、`apps/web/test/conversation-ui.test.ts`
- **用例**:
  - `TC-WEB-01`: `useBridgeClient` 接收 `question.asked` 事件后更新 `turnStreams[turnId].clarification` 与 `pendingClarification`；接收 `question.answered` 后标记为 `answered` 并清空 `pendingClarification`。
  - `TC-WEB-02`: `loadSession` 从 `detail.pendingClarification` 恢复待澄清状态。
  - `TC-WEB-03`: `submitClarification` 发送 `POST /api/sessions/:id/clarifications/:turnId/answer` 并同步返回的 `session`/`turn`。
  - `TC-WEB-04`: `ClarificationCard.vue` 渲染多题选项、自定义输入校验、XSS 文本清洗、提交回调及已回答只读态。

---

## 4. Playwright E2E 测试（Mock ACP）

- **文件**: `apps/bridge/test/mock-acp-agent.ts`、`e2e/workbench.spec.ts`
- **Mock 场景**: 新增 `MOCK_ACP_SCENARIO=clarify-then-complete`（首次调用 `ask_user` 提出 2 个结构化问题，其中第 2 题支持自定义文本；当 prompt 包含 `## User Clarification Answers` 时，读取用户答案、调用 `yahoo_quote` 或 `macro_series` 并输出带 `[ev_...]` 引用与 `<anchor-final>`/`<anchor-overview>` 的完整报告）。
- **E2E 用例 (`TC-E2E-ASK-01`)**:
  1. 启动 Anchor Bridge + Playwright 浏览器，发起研究请求。
  2. 断言收到 `question.asked` 后页面渲染 `[data-testid="clarification-card"]`，展示 2 个问题与选项，顶部/进度条显示 `"等待澄清"`，无错误提示或中断按钮。
  3. **刷新页面（`page.reload()`）**，断言待澄清卡片依然完整恢复可见。
  4. 点击第 1 题选项、在第 2 题输入自定义文本并点击 `[data-testid="clarification-submit-btn"]`。
  5. 断言卡片切换为已提交态、研究自动续跑进入 `RUNNING`、最终完成并渲染包含澄清约束与有效引用的完整研报。

---

## 5. 真实 Codex（qwen 免费模型）端到端验收

- **执行前置**: 所有单测与 Playwright E2E 全绿后，使用真实本地 `codex-acp`（qwen 免费模型）启动隔离实例进行实测：
  1. **场景 A（FRED + Yahoo 新市场视图真实研究）**：发起宏观与波动率研究请求（例如 `"请结合 FRED 最新美债 10Y-2Y 利差(T10Y2Y)、高收益信用利差(BAMLH0A0HYM2) 与当前 VIX 期限结构(vix_term_structure) 给出简明市场风险评估"`）：
     - 验证真实调用 `macro_series`（FRED CSV 返回 HTTP 200 并写入本地缓存目录）与 `markets({ preset: "vix_term_structure" })`（含 `termStructure.regime`）。
     - 验证最终报告通过 `<anchor-final>` + `<anchor-overview>` + 零缺失引用门禁，证据抽屉中 FRED 链接与 `termStructure` 正常展示。
  2. **场景 B（真实 `ask_user` 澄清闭环）**：发起明确引导先澄清的宽泛请求（例如 `"帮我做一份股票研究报告，但在开始拉取数据前请先用 ask_user 询问我关注的标的与投资周期"`）：
     - 验证真实 Agent 调用 `ask_user` → 会话进入 `AWAITING_CLARIFICATION`（无报错）→ 通过前端/API 提交答案 → 自动续跑产出带真实引用的完整报告。
