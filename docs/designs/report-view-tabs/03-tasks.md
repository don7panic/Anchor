# 实施拆单与 Wave 状态表（`report-view-tabs`）

- **目标仓库**：`/Users/oolong/workspace/fintech/Anchor`
- **建议功能分支**：`feat/report-view-tabs`（从最新 `main` 检出）
- **Spec 文档**：
  - [01-design.md](./01-design.md)
  - [02-test-cases.md](./02-test-cases.md)

---

## Wave 状态总览

| Wave | Task ID | 目标仓库 | 任务摘要 | 前置依赖 | 指派角色 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|---|
| Wave 1 | `T1` | `Anchor` | 实现双视图 Tab 切换、`ConversationTurn` 实时完成判定、`App.vue` 滚动解绑与 `reportToc` 目录联动，并完成 Vitest 单测迁移与新增 | 无 | `dev-pro` | `pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web test && pnpm lint` | `DONE` |
| Wave 2 | `T2` | `Anchor` | 适配 Playwright E2E 既有 6 处用例并补充实时不抢焦点/目录联动/历史切换默认概览用例，跑通全量提交前门禁 | `T1` | `dev-pro` | `pnpm typecheck && pnpm build && pnpm lint && pnpm test && pnpm test:e2e` | `DONE` |
| Wave 3 | `T3` | `Anchor` | 本地启动 Anchor 进行真实浏览器实地 E2E 验收（直达 `/sessions/:id` 默认概览、切正文与目录联动、明暗主题、窄屏与打印预览） | `T2` | `dev-lite` | 按 `02-test-cases.md` 第 3 节逐项核验并附截图/实证输出 | `DONE` |

---

## 任务明细

### Wave 1 · `T1`：核心组件实现、目录联动与单元测试

- **涉及文件**：
  - `apps/web/src/components/ReportReader.vue`
  - `apps/web/src/components/ConversationTurn.vue`
  - `apps/web/src/App.vue`
  - `apps/web/test/research-report.test.ts`
- **实施要点**：
  1. `ReportReader.vue`：
     - 导出 `ReportViewTab = "overview" | "report"`，新增 `defaultTab?: ReportViewTab`（默认 `"overview"`）、`justCompletedLive?: boolean`（默认 `false`）与 `tabChange` emit；
     - 使用 Vue 3.5+ `useId()` 生成实例唯一 `tabId`/`panelId`，按 WAI-ARIA Tabs Pattern 实现顶部平级 Tab 栏（`report-view-tabs` / `report-tab-overview` / `report-tab-full`）及 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘焦点移动；
     - 新增实时完成就绪轻提示（`overview-ready-dot`、`overview-ready-banner`、`overview-ready-cta`），切入概览即永久消除；
     - `view.structured === true` 时将 `ExecutiveVerdictCard`、`TickerHeader`、`QuantSummaryPanel`、`AnalystsOverview`、`BullBearDebate`、`RiskExecutionPanel` 归入 `report-panel-overview`，`ResearchMarkdown` 归入 `report-panel-full`，`cited-sources-section` 与 `unused-evidence-section` 保留底部公共区，移除旧 `full-report-toggle`；
     - 更新 `openReport()`（切至 `report` Tab + 聚焦 + 平滑滚动至 Tab 栏）与 `exportPdf()`（`printing = true` 临时双渲染 + `print:hidden`）；
     - `watch(() => view.value.structured)` 同步更新 `activeTab` 与 `overviewReadyHint`。
  2. `ConversationTurn.vue`：
     - 记录 `mountedWithoutReport = props.turn.report === null`，监听 `props.turn.report` 从空到非空设置 `completedLive = true`；
     - 向 `ReportReader` 透传 `:default-tab="completedLive ? 'report' : 'overview'"`、`:just-completed-live="completedLive"`，并转发 `reportTabChange`。
  3. `App.vue`：
     - 移除滚动 `watch` 中 `structuredTurnId` 的强制 `scrollIntoView({ block: "start" })` 逻辑；
     - 新增 `activeReportTabs`（默认 `flush: "pre"` 随 `activeSession.id` 清空），监听 `ConversationTurn` 的 `@report-tab-change`，驱动 `reportToc` 随当前激活 Tab 动态切换概览目录 / 正文 H2 目录。
  4. `apps/web/test/research-report.test.ts`：
     - 完成 `UT-MIG-01`、`UT-MIG-02` 迁移，并补齐 `UT-NEW-01` ~ `UT-NEW-07`（含 `Home`/`End` 与 `document.activeElement` 断言）。
- **验收标准**：`pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web test && pnpm lint` 全部通过。

---

### Wave 2 · `T2`：Playwright E2E 适配、新增用例与全量门禁

- **涉及文件**：
  - `e2e/workbench.spec.ts`
- **实施要点**：
  1. 适配 `E2E-MIG-01` ~ `E2E-MIG-06`（AR-04/AR-05 主用例、AR-04 R1 组合用例、多轮对话 L1728/L1747、追问重评 L2378/L2394、澄清续跑 L2747-2751、免费多市场源 L2946）；
  2. 补齐 `E2E-NEW-01`（实时完成停留在正文且 `scrollTop > 0` 未被强行归零 + 就绪提示可见 + 目录显示 H2）、`E2E-NEW-02`（Tab 切换驱动目录大纲同步）、`E2E-NEW-03`（左侧历史切换默认进概览且无就绪提示）。
- **验收标准**：`pnpm typecheck && pnpm build && pnpm lint && pnpm test && pnpm test:e2e` 全部零错误通过。

---

### Wave 3 · `T3`：真实浏览器实地验收

- **涉及范围**：本地运行 Anchor 并对照 `02-test-cases.md` 第 3 节执行端到端人工/浏览器脚本核验。
- **验收标准**：确认直达 `/sessions/:id` 默认概览、一键切正文与目录联动、`AnalystsOverview` 跳转、明暗主题与 `1440px`/`390px` 布局、PDF 打印预览全部符合预期，附实测结果与截图。
