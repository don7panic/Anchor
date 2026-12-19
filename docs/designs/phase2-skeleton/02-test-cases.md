# Anchor Phase 2 验收测试用例 (`02-test-cases.md`)

* **基线设计**：[01-design.md](./01-design.md)
* **质量门禁**：`pnpm typecheck`、`pnpm build`、`pnpm lint`、`pnpm test:coverage`（核心 6 模块分支覆盖率 >= 85%）、`pnpm test:e2e`。

---

## 1. 共享契约与引用审计（`@anchor/shared`）

| 用例编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **TC-P2-SHARED-01** | `evidenceKindSchema` 校验 `"agent_report"` | 解析通过；非法 kind（如 `"unknown"`）被拒绝 |
| **TC-P2-SHARED-02** | `workbenchEventSchema` 解析带 `turnId` 的事件及 `specialist.status` 事件 | `queued`/`running`/`completed`/`failed` 状态及可选 `evidenceId`/`durationMs` 均通过 Zod 校验；不带 `turnId` 的 Phase 1 旧事件仍向后兼容 |
| **TC-P2-SHARED-03** | `createSessionRequestSchema`、`createTurnRequestSchema`、`sessionDetailResponseSchema`、`listSkillsResponseSchema` 边界校验 | `mode` 默认/校验 `"auto" \| "plan"`；空 `prompt` 报错；`turns[]` 与 16 Skills 列表 schema 校验通过 |

---

## 2. 完整 9 套确定性量化计算引擎（`@anchor/bridge`）

| 用例编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **TC-P2-COMP-01** | `correlation.ts`：`correlate(series, "returns")` 与 `"levels"` | 按共同日期对齐，返回对称相关矩阵（对角线为 `1`）；恒定序列返回 `null`；点数 `< 3` 返回明确 `{ error }` |
| **TC-P2-COMP-02** | `expression.ts`：`evaluate` 算术/切片/函数与安全性 | 支持 `+ - * / ^`、列表 `[a/b, c/d]`、负索引 `closes[-1]`、切片 `closes[-5:]`、内置函数 `mean/sum/pct_change/round`；恶意表达式（如原型访问或未知标识符）返回错误而非执行任意代码 |
| **TC-P2-COMP-03** | `indicators.ts`：`indicatorsOf` 计算全部 9 种指标（`sma`/`ema`/`rsi`/`macd`/`bollinger`/`atr`/`adx`/`stochastic`/`roc`） | 数值符合 TA-Lib 约定（warm-up 期为 `null`），返回 `facts`（latest/range/slope）与 `crossings` 日期 |
| **TC-P2-COMP-04** | `portfolio.ts`：`portfolioRiskOf` 多标的加权组合风险 | 权重自动归一化并提示，输出组合 `risk`、`correlation`、各持仓 `variance_share_pct` 之和约等于 100%、`effective_holdings` 及可选 `benchmark` 相对指标 |
| **TC-P2-COMP-05** | `optimize.ts`：`optimizeOf` 异步优化（`min_variance`、`max_sharpe`、`risk_parity`、`frontier`） | Ledoit-Wolf 协方差收缩有效；非负权重之和等于 `1` 且不超过 `maxWeight` 上限；`risk_parity` 各资产风险贡献近似均等 |
| **TC-P2-COMP-06** | `screen.ts`：`screenOf` 行业财务指标排序与同比变化 | 仅同单位比较、按 CIK 跨年匹配、财年跨度异常标记 `off_calendar`、基数非正或周期长度差异过大不计算同比 |
| **TC-P2-COMP-07** | Pre-Zod `resolveReferences` + 全部 9 个 `quant_*` MCP 工具端到端调用 | 在 `AnchorMcpHttpServer` 中传入 `{"ref":"ev_<8hex>","path":"closes"}` 能正确解析并完成计算，结果自动落库 SQLite（`kind: "compute"`）并铸造新 `ev_<8hex>`，预览严格 `<= 12 KB` |

---

## 3. 4 专家角色、16 Skills 与 `use_skill` / `run_agent`

| 用例编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **TC-P2-SKILL-01** | 内置 16 Skills 与 4 专家完整性校验 | `listSkills()` 返回全部 16 个 Skills（覆盖 `Companies`/`Valuation`/`Markets`/`Risk` 4 组），所有 prompt 均不含 `tauric_view` 或 `[e7]` 旧引用格式，全部使用 `[ev_<8hex>]`；`loadSkill("equity-full-analysis")` 兼容映射到 `full-analysis` |
| **TC-P2-MCP-SKILL-01** | MCP `use_skill({ name })` 调用 | 返回对应 Skill 的 `body` 与 `recommendedTools` 且不污染 `evidence_records`；未知 `name` 返回 `isError: true` 与可用列表 |
| **TC-P2-MCP-AGENT-01** | 主 Auto 会话调用 `run_agent({ agent: "quant", brief, evidence: [evId] })` | 触发子专家临时 ACP 会话，共享同一 `sessionId` 的 `EvidenceStore`；子专家产出工具证据与最终报告（`kind: "agent_report"`）均落库并分配 `ev_<8hex>`；主 Agent 收到新 `ev_<8hex>` 与截断报告 |
| **TC-P2-MCP-AGENT-02** | 防递归与 Plan 模式物理隔离 | 子专家的 `/mcp/<subRunId>` 与 Plan 模式的 `/mcp/<planRunId>` 在 `tools/list` 中均**不包含** `run_agent`，若强行 `tools/call("run_agent")` 返回 `isError: true` 拒绝执行 |
| **TC-P2-MCP-AGENT-03** | 并发度上限 2 信号量控制 | 主 Agent 同时发起 4 个 `run_agent` 调用时，同时处于运行态的子专家进程严格 `<= 2`，其余先广播 `specialist.status("queued")` 后依次执行，全部完成后按各自 `ev_<8hex>` 返回 |
| **TC-P2-MCP-AGENT-04** | 主任务取消级联清理子专家进程 | 当子专家运行中调用 `cancelRun(sessionId)`，主进程与全部活跃子专家进程均收到 `terminate()`（detached 进程组 `kill(-pid)`），排队子任务立即终止，无孤儿进程残留 |

---

## 4. SQLite Schema v2 迁移与多轮 / Plan 模式编排

| 用例编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **TC-P2-DB-01** | 全新数据库初始化与 v1→v2 存量库无损迁移 | 新库直接 `user_version = 2`；向 v1 库插入会话与证据后用 v2 `initDatabase` 打开，原记录完整保留，且可写入 `kind = 'agent_report'` 与 `session_turns` 记录 |
| **TC-P2-DB-02** | `session_turns` CRUD 与崩溃对账 | `createTurn` 递增 `turnIndex`（1, 2, 3...），`updateTurnStatus` 关联 `reportSnapshotId`；重启调用 `reconcileInterruptedSessions()` 同时将 `RUNNING` 会话与 `RUNNING` 轮次置为 `INTERRUPTED` |
| **TC-P2-TURN-01** | Plan 模式 → 确认执行（Auto 模式）多轮流转 | Turn 1（`mode: "plan"`）不开放 `run_agent`，输出研究计划并落盘快照；Turn 2（`mode: "auto"`，`POST /api/sessions/:id/turns`）自动注入 Turn 1 计划摘要与已有证据清单，开放 `run_agent` 完成深度研报 |
| **TC-P2-TURN-02** | 同一会话连续多轮追问与并发互斥 | 会话运行中再次 `POST /api/sessions/:id/turns` 返回 `409 Conflict`；完成后追问 Turn 3 自动复用历史证据与前两轮摘要 |
| **TC-P2-HTTP-01** | `GET /api/skills` 与 `POST /api/sessions/:id/turns` 安全鉴权 | 无 Cookie / 非法 `Host` / 跨站 `Origin` 均返回 `401`/`403`；合法请求返回 16 Skills 与 `201 { session, turn }` |

---

## 5. 对话式投研 Web UI 与全链路 E2E

| 用例编号 | 场景 | 预期结果 |
| :--- | :--- | :--- |
| **TC-P2-WEB-01** | `useBridgeClient` 多轮状态机与 `specialist.status` 事件归组 | 正确拉取 `/api/skills`、调用 `createTurn`；WS 推送的 `specialist.status` 与 `tool.called` 按 `turnId` 归组展示，刷新页面通过 `GET /api/sessions/:id` 完整恢复多轮对话 |
| **TC-P2-WEB-02** | `ChatComposer` 与 `/` 16 Skills 选择器 | 输入 `/` 弹出 16 个 Skills 分组菜单，支持关键词筛选与选中挂载 `/skill-id` 胶囊；可切换 `Auto / Plan` 与 `agy / codex` 引擎 |
| **TC-P2-WEB-03** | `ConversationTurn`、`SpecialistActivityCard` 与 Plan 模式主按钮 | 运行中展示实时专家协作卡片与可点击 `ev_...` 溯源；完成后自动折叠步骤区；Plan 模式完成后正文底部渲染「按此计划执行」按钮，点击发起 Auto 轮次 |
| **TC-P2-E2E-01** | Playwright 全链路：Plan → 一键按计划执行 → 专家协作卡片 → 引用抽屉 → 追问 Turn 3 | Mock ACP 驱动真实 Bridge + 前端：Turn 1 输出计划 → 点击「按此计划执行」→ Turn 2 触发 `run_agent` 展示专家卡片并输出带 `[1]` 引用研报 → 点击 `[1]` 打开 `CitationDrawer` → 底部输入 `/` 选 Skill 发送 Turn 3 追问成功 |
| **TC-P2-E2E-02** | 回归保障：限流暂停与跨引擎续跑 + XSS 清洗 | Phase 1 限流切换引擎续跑流程在对话式 UI 下依然可用，恶意脚本 payload 在对话正文与引用抽屉中被 `DOMPurify` 清洗无执行 |
