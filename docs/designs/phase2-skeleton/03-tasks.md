# Anchor Phase 2 研发任务拆解与进度看板 (`03-tasks.md`)

* **基线设计**：[01-design.md](./01-design.md)
* **测试用例**：[02-test-cases.md](./02-test-cases.md)
* **仓库规范**：[AGENTS.md](../../../AGENTS.md)
* **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`，集成基线分支 `main`）
* **状态流转**：`PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

> **并发隔离规则**：同一 Wave 内在 `Anchor` 仓库并发派发的多个写任务，**必须**为每个任务使用 `git worktree add` 创建独立工作树与功能分支（`feat/p2-<task-id>-<slug>`），同 Wave 内所有任务改动文件范围严格零重叠；单任务合入集成分支后立即清理对应 worktree。

---

## 任务总览表（唯一进度源）

| Task ID | Wave | 目标仓库 | 任务标题与改动文件范围 | 前置依赖 | 指派 dev 角色 | 验收命令 | 当前状态 |
| :--- | :---: | :---: | :--- | :---: | :---: | :--- | :---: |
| **P2-T1.1** | Wave 1 | Anchor | **`@anchor/shared` Phase 2 契约扩展（多轮/模式/专家事件/Skills）**<br>`packages/shared/src/evidence.ts`（增加 `agent_report`）<br>`packages/shared/src/events.ts`（`ResearchMode`、`SpecialistRole`、`turnId`、`specialist.status`）<br>`packages/shared/src/api.ts`（`SessionTurn`、`createTurnRequest/Response`、`SkillSummary`、`turns[]`、`mode`）<br>`packages/shared/src/index.ts`<br>`packages/shared/test/contracts.test.ts`（覆盖 TC-P2-SHARED-01..03） | 无 | `dev-pro` | `pnpm --filter @anchor/shared build && pnpm vitest run packages/shared/test/ && pnpm lint` | `DONE` |
| **P2-T1.2** | Wave 1 | Anchor | **补齐移植剩余 6 套确定性量化计算引擎（保留 Apache-2.0 头）**<br>`apps/bridge/src/mcp/compute/limits.ts`（极小常量提取）<br>`apps/bridge/src/mcp/compute/dates.ts`（极小日期工具提取）<br>`apps/bridge/src/mcp/compute/correlation.ts`<br>`apps/bridge/src/mcp/compute/expression.ts`<br>`apps/bridge/src/mcp/compute/indicators.ts`<br>`apps/bridge/src/mcp/compute/portfolio.ts`<br>`apps/bridge/src/mcp/compute/optimize.ts`<br>`apps/bridge/src/mcp/compute/screen.ts`<br>`apps/bridge/test/compute-extended.test.ts`（覆盖 TC-P2-COMP-01..06） | 无 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/compute.test.ts apps/bridge/test/compute-extended.test.ts && pnpm lint` | `DONE` |
| **P2-T2.1** | Wave 2 | Anchor | **SQLite Schema v2 无损迁移与 `session_turns` 仓库层**<br>`apps/bridge/src/db/schema.ts`（`SCHEMA_USER_VERSION = 2`，v1→v2 事务迁移，`session_turns` 与 `agent_report` 约束）<br>`apps/bridge/src/db/repository.ts`（`createTurn`/`getTurn`/`listTurns`/`updateTurnStatus`/`getLatestTurn`、崩溃对账同步覆盖 `session_turns`）<br>`apps/bridge/test/repository.test.ts`（覆盖 TC-P2-DB-01..02，维持 `repository.ts` 分支覆盖率 >= 85%） | P2-T1.1 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/repository.test.ts && pnpm lint` | `DONE` |
| **P2-T2.2** | Wave 2 | Anchor | **4 专家角色、主/Plan 提示词与 16 个金融研究 Skills 完整移植**<br>`apps/bridge/src/agents/specialists.ts`（`equity`/`macro`/`quant`/`risk`）<br>`apps/bridge/src/agents/prompts.ts`（主 Agent/Plan/专家提示词，对齐 `[ev_<8hex>]` 与 Anchor 工具）<br>`apps/bridge/src/skills/catalog.ts`（完整 16 Skills，无 `tauric_view`）<br>`apps/bridge/src/skills/loader.ts`（合并内置 16 Skills + `.md` 覆写 + `equity-full-analysis` 兼容别名）<br>`apps/bridge/test/agents-skills.test.ts`（覆盖 TC-P2-SKILL-01） | P2-T1.1 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/skills-loader.test.ts apps/bridge/test/agents-skills.test.ts && pnpm lint` | `DONE` |
| **P2-T2.3** | Wave 2 | Anchor | **全部 9 套 `quant_*` MCP 工具注册与参数校验模块**<br>`apps/bridge/src/mcp/compute-tools.ts`（统一封装 9 套 `quant_*` 工具定义与 Pre-Zod `resolveReferences` 后执行器）<br>`apps/bridge/test/compute-tools.test.ts` | P2-T1.2 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/compute-tools.test.ts && pnpm lint` | `DONE` |
| **P2-T3.1** | Wave 3 | Anchor | **MCP Server 集成 9 套量化工具 + `use_skill` + `run_agent`（防递归/Plan 隔离）**<br>`apps/bridge/src/mcp/server.ts`（接入 `compute-tools.ts`，注册 `use_skill` 与 `run_agent`，`allowDelegation` 控制 `tools/list` 隐藏与 `tools/call` 拒绝，触发 `onRunAgent`）<br>`apps/bridge/test/mcp-server.test.ts`（覆盖 TC-P2-COMP-07、TC-P2-MCP-SKILL-01、TC-P2-MCP-AGENT-01..02） | P2-T2.1, P2-T2.2, P2-T2.3 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/mcp-server.test.ts && pnpm lint` | `DONE` |
| **P2-T3.2** | Wave 3 | Anchor | **前端 `useBridgeClient` 多轮对话、16 Skills 与专家协作状态机**<br>`apps/web/src/composables/useBridgeClient.ts`（`turns`、`skills`、`specialistRuns`、`fetchSkills()`、`createTurn()`、按 `turnId` 归组事件与 `specialist.status` 处理）<br>`apps/web/test/use-bridge-client.test.ts`（覆盖 TC-P2-WEB-01） | P2-T1.1 | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm vitest run apps/web/test/use-bridge-client.test.ts && pnpm lint` | `DONE` |
| **P2-T4.1** | Wave 4 | Anchor | **`RunManager` 多轮上下文编排、Plan 模式与并发子专家 ACP 委派池**<br>`apps/bridge/src/orchestrator/run-manager.ts`（`startTurn`、`runSpecialist` 并发上限 2 信号量、共享 `sessionId` EvidenceStore、`agent_report` 落库、`specialist.status` 事件、主任务取消级联 `kill(-pid)` 清理子进程、多轮历史+证据上下文构建）<br>`apps/bridge/test/mock-acp-agent.ts`（支持模拟 `run_agent` / Plan / 多轮场景）<br>`apps/bridge/test/run-manager.test.ts`（覆盖 TC-P2-MCP-AGENT-03..04、TC-P2-TURN-01..02，维持 `run-manager.ts` 分支覆盖率 >= 85%） | P2-T3.1 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/run-manager.test.ts && pnpm lint` | `DONE` |
| **P2-T5.1** | Wave 5 | Anchor | **HTTP/WS Server 新路由与 `index.ts` 专家委派装配**<br>`apps/bridge/src/server/http-ws-server.ts`（`GET /api/skills`、`POST /api/sessions/:id/turns`、`POST /api/sessions` 支持 `mode`、`GET /api/sessions/:id` 返回 `turns[]`）<br>`apps/bridge/src/index.ts`（将 `mcpServer.onRunAgent` 绑定到 `runManager.runSpecialist`）<br>`apps/bridge/test/http-ws-security.test.ts`（覆盖 TC-P2-HTTP-01 与回归安全校验） | P2-T4.1 | `dev-pro` | `pnpm --filter @anchor/bridge build && pnpm vitest run apps/bridge/test/http-ws-security.test.ts && pnpm lint` | `DONE` |
| **P2-T5.2** | Wave 5 | Anchor | **对话式投研 Web UI 重塑（多轮对话流 + 专家卡片 + `/` 16 Skills + Plan 执行）**<br>`apps/web/src/components/ChatComposer.vue`<br>`apps/web/src/components/SkillSlashPopover.vue`<br>`apps/web/src/components/SpecialistActivityCard.vue`<br>`apps/web/src/components/ConversationTurn.vue`<br>`apps/web/src/components/SidebarNav.vue`<br>`apps/web/src/App.vue`<br>`apps/web/test/conversation-ui.test.ts`（覆盖 TC-P2-WEB-02..03） | P2-T3.2 | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web build && pnpm vitest run apps/web/test/ && pnpm lint` | `DONE` |
| **P2-T6.1** | Wave 6 | Anchor | **Phase 2 全链路 Playwright E2E 与全量门禁总验收**<br>`e2e/workbench.spec.ts`（覆盖 TC-P2-E2E-01..02：Plan → 一键执行 → 专家协作卡片 → `[1]` 溯源抽屉 → `/` Skill 多轮追问 + 限流续跑回归） | P2-T5.1, P2-T5.2 | `dev-lite` | `pnpm build && pnpm typecheck && pnpm lint && pnpm test:coverage && pnpm test:e2e` | `DONE` |

---

## Wave 并发与依赖拓扑图

```text
Wave 1:  P2-T1.1 (@anchor/shared)             ||  P2-T1.2 (6 套 compute 引擎移植)
            │                                        │
Wave 2:  P2-T2.1 (SQLite v2) || P2-T2.2 (4专家+16Skills) || P2-T2.3 (9 套 quant_* 工具模块)
            │                       │                   │
Wave 3:  P2-T3.1 (MCP Server 集成)  │                   │  || P2-T3.2 (useBridgeClient 升级)
            │                       │                   │          │
Wave 4:  P2-T4.1 (RunManager 多轮/Plan/子专家并发池)                │
            │                                                      │
Wave 5:  P2-T5.1 (HTTP/WS 路由 + index.ts 装配)  ||  P2-T5.2 (对话式 Web UI 重塑)
            │                                                      │
Wave 6:     └──────────────────────────► P2-T6.1 (Playwright E2E + 全量门禁验收)
```

---

## 阶段收口与覆盖率门禁检查点

1. **Wave 1 结束后**：`@anchor/shared` 新契约编译通过；全部 9 套纯数学计算模块单测绿灯。
2. **Wave 4 结束后**：后端核心（SQLite v2 迁移、4 专家 + 16 Skills、9 套 `quant_*`、`use_skill`/`run_agent`、子专家并发池与级联终止）全部落地，验证 `repository.ts` 与 `run-manager.ts` 分支覆盖率维持 **>= 85%**。
3. **Wave 6 结束后（Phase 2 交付门禁）**：全仓库执行 `pnpm build && pnpm typecheck && pnpm lint && pnpm test:coverage && pnpm test:e2e` 全量绿灯。

---

## 需在 Decision Gate 与用户确认的对齐点

1. **专家报告落库类型**：新增 `kind: "agent_report"`（同时执行 SQLite Schema v1 → v2 无损表迁移），使前端 Citation Drawer 与证据列表可清晰区分「原始数据源 (`data`) / 量化计算 (`compute`) / 专家专项报告 (`agent_report`) / 数据缺口 (`data_gap`)」。
2. **Plan 模式物理防误调**：Plan 模式下不仅通过 Prompt 引导主 Agent 输出研究计划，还在 MCP Server 层通过 `allowDelegation: false` 物理隐藏并拦截 `run_agent`，避免模型在规划阶段意外消耗多专家配额；点击「按此计划执行」后自动发起 Auto 模式新轮次并开放专家委派。
3. **子专家算力与并发策略**：子专家默认复用主会话选定的本地引擎（`agy`/`codex`）订阅算力，单主任务并发上限 **2**（超额排队并实时展示“排队中”状态），单子专家上限 15 次工具调用 / 3 分钟超时，主任务取消时级联终止全部子进程组。
4. **旧 Skill 兼容**：保留 `equity-full-analysis` → `full-analysis` 兼容别名，避免 Phase 1 测试与旧会话引用断裂。
