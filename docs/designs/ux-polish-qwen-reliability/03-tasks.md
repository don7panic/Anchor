# 实施拆单 (`ux-polish-qwen-reliability`)

- **工作区**：`/Users/oolong/workspace/fintech/Anchor`
- **目标分支**：`feat/ux-polish-qwen-reliability`
- **状态机**：`PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

---

## Wave 1：Bridge 熔断、契约加固、去工程化 Prompt 与 SEC EDGAR 后端

> 本 Wave 仅改动 `packages/shared` 与 `apps/bridge`，相互独立模块可按单任务或并行 worktree 实施；所有后端改动完成后进入 Wave 2/3。

| Task ID | 目标仓库 | 需求项 | 指派角色 | 前置依赖 | 修改/新增文件列表 | 验收命令 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **T1-1** | Anchor (`apps/bridge`) | **A1**: `quant_*` 3 次连续失败熔断与参数容错 | `dev-backend` | — | `apps/bridge/src/mcp/server.ts`<br>`apps/bridge/src/mcp/compute-tools.ts`<br>`apps/bridge/tests/quant-circuit-breaker.test.ts` | `pnpm --filter @anchor/bridge test tests/quant-circuit-breaker.test.ts tests/compute-tools.test.ts && pnpm typecheck` | `REVIEW_R1` |
| **T1-2** | Anchor (`packages/shared`, `apps/bridge`) | **B9 + B8(后端) + A5(后端)**: 打通 `<anchor-overview>` 容错与模块级裁剪、`plainLanguage` 字段与去工程化 Prompt、Longbridge 财报白名单补全 | `dev-backend` | — | `packages/shared/src/api.ts`<br>`apps/bridge/src/acp/final-report.ts`<br>`apps/bridge/src/server/research-overview.ts`<br>`apps/bridge/src/server/evidence-view.ts`<br>`apps/bridge/src/agents/prompts.ts`<br>`apps/bridge/src/orchestrator/run-manager.ts`<br>`apps/bridge/tests/final-report.test.ts`<br>`apps/bridge/tests/research-overview.test.ts` | `pnpm --filter @anchor/shared build && pnpm --filter @anchor/bridge test tests/final-report.test.ts tests/research-overview.test.ts tests/evidence-view.test.ts && pnpm typecheck` | `REVIEW_R1` |
| **T1-3** | Anchor (`apps/bridge`) | **C11**: SEC EDGAR 免费财报兜底提供方 (`sec-edgar.ts` + `sec_statements`) | `dev-backend` | T1-2 (共享 `evidence-view.ts` & `prompts.ts`) | `apps/bridge/src/mcp/providers/sec-edgar.ts` (新增)<br>`apps/bridge/src/config/credentials.ts` (可选 `sec.userAgent`)<br>`apps/bridge/src/mcp/server.ts`<br>`apps/bridge/src/server/evidence-view.ts`<br>`apps/bridge/src/agents/specialists.ts`<br>`apps/bridge/src/agents/prompts.ts`<br>`apps/bridge/tests/sec-edgar.test.ts` (新增) | `pnpm --filter @anchor/bridge test tests/sec-edgar.test.ts && pnpm --filter @anchor/bridge test:coverage && pnpm lint` | `REVIEW_R1` |

---

## Wave 2：Web P0 交互与语义修复

> 聚焦需求组 A（A2–A6），直接消除线上交互阻塞与语义误导。

| Task ID | 目标仓库 | 需求项 | 指派角色 | 前置依赖 | 修改/新增文件列表 | 验收命令 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **T2-1** | Anchor (`apps/web`) | **A2 + A3 + A4**: `ClarificationCard` 提交按钮修复、`MetricTooltip` Teleport + Hover/Pin 修复、底部追问栏防穿帮渐隐层 | `dev-frontend` | — | `apps/web/src/components/ClarificationCard.vue`<br>`apps/web/src/components/MetricTooltip.vue`<br>`apps/web/src/App.vue`<br>`apps/web/test/ClarificationCard.test.ts`<br>`apps/web/test/MetricTooltip.test.ts` | `pnpm test apps/web/test/ClarificationCard.test.ts apps/web/test/MetricTooltip.test.ts && pnpm --filter @anchor/web typecheck` | `REVIEW_R1` |
| **T2-2** | Anchor (`apps/web`) | **A5(前端) + A6**: `CitationDrawer` 中文科目映射（Longbridge/Yahoo/FRED/SEC）、状态点红绿解耦与「我的持仓」盈亏口径标注 | `dev-frontend` | T1-2 | `apps/web/src/utils/finance-glossary.ts`<br>`apps/web/src/components/CitationDrawer.vue`<br>`apps/web/src/components/SidebarNav.vue`<br>`apps/web/src/App.vue`<br>`apps/web/src/components/ReportReader.vue`<br>`apps/web/test/CitationDrawer.test.ts` | `pnpm test apps/web/test/CitationDrawer.test.ts && pnpm --filter @anchor/web typecheck && pnpm lint` | `REVIEW_R1` |

---

## Wave 3：Web P1 去工程化、主题统一与布局动效精修

> 聚焦需求组 B（B7、B8 前端、B10），收尾视觉质感与微交互，最后执行全仓回归。

| Task ID | 目标仓库 | 需求项 | 指派角色 | 前置依赖 | 修改/新增文件列表 | 验收命令 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **T3-1** | Anchor (`apps/web`) | **B7 + B8(前端)**: Mercury 浅/深色主题与阻尼动效、`大白话` 零泄漏标签、`ModelSelector` 清理内部标签与引擎预览防误切、`ReportReader`/`ResearchMarkdown`/`TickerHeader` 细节修复 | `dev-frontend` | T1-2, T2-2 | `apps/web/src/index.css`<br>`apps/web/src/utils/model-label.ts`<br>`apps/web/src/utils/report-helpers.ts`<br>`apps/web/src/components/ChatComposer.vue`<br>`apps/web/src/components/ModelSelector.vue`<br>`apps/web/src/components/ConversationTurn.vue`<br>`apps/web/src/components/ReportReader.vue`<br>`apps/web/src/components/ResearchMarkdown.vue`<br>`apps/web/src/components/TickerHeader.vue`<br>`apps/web/src/App.vue`<br>`apps/web/test/ux-wave3.test.ts` | `pnpm test apps/web/test && pnpm --filter @anchor/web typecheck` | `REVIEW_R1` |
| **T3-2** | Anchor (`apps/web`) | **B10**: 宽屏推挤式右列 TOC、侧栏折叠 Icon Rail、历史渐隐、自选股现价与分组去重、`PriceChart` X 轴刻度修复、浮层防遮挡、`SettingsPage` & `AppearanceSettings` & `RawTraceDrawer` 修复 | `dev-frontend` | T3-1 | `apps/web/src/components/ResearchContext.vue`<br>`apps/web/src/components/SidebarNav.vue`<br>`apps/web/src/components/WatchlistPanel.vue`<br>`apps/web/src/components/PriceChart.vue`<br>`apps/web/src/components/ChatComposer.vue`<br>`apps/web/src/components/SkillSlashPopover.vue`<br>`apps/web/src/components/SettingsPage.vue`<br>`apps/web/src/components/AppearanceSettings.vue`<br>`apps/web/src/components/RawTraceDrawer.vue`<br>`apps/web/src/App.vue` | `pnpm typecheck && pnpm lint && pnpm test && pnpm build` | `REVIEW_R1` |
