# Anchor Phase 3：稳定性、速度、本地 Parquet 缓存与流式体验根治 (`03-tasks.md`)

* **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`，基线分支 `main` @ `768cec0`）
* **触发问题**：真实会话 `b972058e-3335-45b6-be2f-8cbb17b6086d` 暴露的 5 大根因：
  1. 子专家工具预算硬上限 15（软上限 11）且把只读 `list_evidence`/`get_evidence` 计入预算，导致 3/4 子专家（`quant`/`equity`/`macro`）全部被杀；同时 `yahoo_profile`/`yahoo_estimates` 对个股不存在的 ETF 字段误报 `data_gap`。
  2. 4 专家串行冷启动 + 重复抓取 16 次 `yahoo_price_history` + 8~10 分钟超时丢弃已流式生成的 5,703 块报告正文。
  3. 股价历史无本地 Parquet 持久化缓存与会话内去重，每次反复走网络拉取 Yahoo。
  4. `ConversationTurn.vue` / `DeepResearchProgress.vue` 在 `RUNNING` 期间用静态灰骨架屏遮挡了全部已流式到达的 `stream.rawTrace` 正文。
  5. `App.vue` 每次打开设置页清空 `state.catalog = null` 且重复调用 `POST /api/model-catalog`，服务端无缓存每次重新冷启动 `agy acp` 子进程导致反复转圈。

## 任务看板（Wave 1 · 3 路零冲突并发）

| Task ID | Wave | 目标仓库 | 任务标题与改动文件范围 | 指派角色 | 验收命令 | 当前状态 |
| :--- | :---: | :---: | :--- | :---: | :--- | :---: |
| **P3-T1.1** | Wave 1 | Anchor | **编排提速与稳定性 + 模型目录持久化缓存**<br>`packages/shared/src/api.ts`<br>`apps/bridge/src/orchestrator/run-manager.ts`<br>`apps/bridge/src/agents/prompts.ts`<br>`apps/bridge/src/agents/specialists.ts`<br>`apps/bridge/src/server/http-ws-server.ts`<br>`apps/bridge/test/run-manager.test.ts` | `dev-pro` | `pnpm --filter @anchor/shared build && pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/run-manager.test.ts apps/bridge/test/http-ws-security.test.ts && pnpm lint` | `DONE` |
| **P3-T1.2** | Wave 1 | Anchor | **本地 Parquet 行情缓存 + 会话内去重 + 消除 Yahoo 误报 `data_gap`**<br>`apps/bridge/package.json`<br>`pnpm-lock.yaml`<br>`apps/bridge/src/mcp/providers/parquet-price-store.ts`<br>`apps/bridge/src/mcp/providers/yahoo.ts`<br>`apps/bridge/src/mcp/providers/yahoo-summary.ts`<br>`apps/bridge/src/mcp/server.ts`<br>`apps/bridge/test/parquet-price-store.test.ts`<br>`apps/bridge/test/providers.test.ts` | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/parquet-price-store.test.ts apps/bridge/test/providers.test.ts apps/bridge/test/mcp-server.test.ts && pnpm lint` | `DONE` |
| **P3-T1.3** | Wave 1 | Anchor | **前端实时流式正文渲染 + 紧凑进度条 + 设置页 `agy` 零转圈**<br>`apps/web/src/composables/useBridgeClient.ts`<br>`apps/web/src/App.vue`<br>`apps/web/src/components/ConversationTurn.vue`<br>`apps/web/src/components/DeepResearchProgress.vue`<br>`apps/web/test/live-streaming-settings.test.ts` | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web build && pnpm vitest run apps/web/test/ && pnpm lint` | `DONE` |

## 当前 Anchor 投研基线（2026-12-22）

本任务板三项 Phase 3 Wave 1 任务均已完成并合入当前 `main`。SEC EDGAR 已从运行时代码、MCP 工具目录和配置入口移除，历史设计与验收记录保留作为研发证据。

Longbridge 是财报、披露和财务报表能力的主替代来源。Longbridge 生命周期、OAuth、stdio、凭证隔离、只读白名单和脱敏能力已完成，真实账户取数与完整财报链路仍待验收。Yahoo 已接入行情、复权价格、公司画像、分析师预期、新闻、公司行动、可比估值、持仓和市场截面。BLS、Treasury 公开宏观入口和 Polymarket 预测市场按真实结果保留 `data_gap`，不把 mock 或空结果写成真实数据。

TradingAgents 对齐已完成的编排基础包括四类 specialist、工具白名单、证据交接、共享预算、取消传播、迟到结果隔离、受限终局恢复、批准计划关联和有界历史召回。澄清功能的共享契约、SQLite 存储、REST GET/POST 和 `question.asked` / `question.answered` 事件契约已完成。未完成的 P0/P1 包括 `ask_user` 运行时闭环、结构化 `plan.updated`、RP-05A/B/C、RP-06 真实 ACP 验收、Longbridge 真实账户验收，以及 Tauric 专有 `tauric_view` 缺口。
