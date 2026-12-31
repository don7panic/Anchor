# 报告双视图分离设计（`report-view-tabs`）

> 对应需求：范式 3（对标 Claude Artifacts / Perplexity Pages 的双视图分离，不抢焦点）
> 目标仓库：`Anchor`（`apps/web`）

---

## 1. 背景与目标

当前 Anchor 在流式生成研报（`RUNNING`）并过渡到完成态（`COMPLETED`）时存在明显的阅读断层：
1. `ConversationTurn.vue` 用 `v-if="turn.report"` 卸载 `[data-testid="turn-live-stream"]` 并挂载 `<ReportReader />`；
2. `ReportReader.vue` 默认 `reportOpen = ref(!view.value.structured)`，当 `view.structured === true` 时立刻折叠正文，只展示结构化卡片；
3. `App.vue` 的滚动 `watch` 监听 `structuredTurnId` 首次出现，强制执行 `scrollIntoView({ block: "start" })` 将读者拉回顶部。

本设计通过**顶部平级视图切换 Tab（`投研概览` | `完整研报`）**替代底部折叠按钮，并严格区分「当前页实时完成」与「历史回看 / 刷新直达」两种进入路径：
- **零阅读断层（不抢焦点）**：当前页观看流式生成完成时，默认停留在 `完整研报` 视图，禁止强制滚动回顶，同时在顶部 `投研概览` Tab 上展示平滑的就绪轻提示（“投委会结论与多空拆解已生成”），点击即可一键切换。
- **历史回看 / 直达默认概览**：从左侧「研究记录」切换会话、刷新 `/sessions/:id` 或点击后台完成通知切入已有报告时，默认展示 `投研概览` 视图。
- **无结构化概览 / Plan 模式**：不渲染多余 Tab，直接展示正文（及既有行情/量化块）。

---

## 2. 视图状态机与进入策略

### 2.1 进入路径判定（`ConversationTurn.vue`）

每个 `ConversationTurn` 以 `:key="turn.id"` 独立挂载。在 `createSession`、`createTurn`、`resumeSession`、`submitClarification` 四种实时链路中，`useBridgeClient.ts` 均先写入 `report: null` 的 `SessionTurn`，完成后再更新 `turn.report`；而在历史切换与刷新直达（`loadSession`）中，已完成轮次在挂载瞬间即带有 `turn.report !== null`。

因此只需在 `ConversationTurn.vue` 维护一个极简的实例级标志：

```ts
// 挂载时无 report，说明本轮将在当前页面经历实时完成
const mountedWithoutReport = props.turn.report === null;
const completedLive = ref(false);

watch(
  () => props.turn.report,
  (next, prev) => {
    if (mountedWithoutReport && !prev && next) {
      completedLive.value = true;
    }
  },
);
```

| 场景 | 挂载时 `turn.report` | 完成后 `completedLive` | `view.structured === true` 初始 Tab | 就绪轻提示 |
|---|---|---|---|---|
| 当前页新建研究 / 追问 / 续跑 / 澄清后完成 | `null` | `true` | `report`（完整研报） | 显示 |
| 进入后台运行中会话并观看到完成 | `null` | `true` | `report`（完整研报） | 显示 |
| 左侧点击历史会话 / 刷新 `/sessions/:id` | 非空 | `false` | `overview`（投研概览） | 不显示 |
| 后台完成后点击 Toast 切入 | 非空 | `false` | `overview`（投研概览） | 不显示 |
| 无结构化概览 / Plan 模式 | 任意 | 任意 | 不渲染 Tab，直出正文 | 不显示 |

### 2.2 视图状态流转（`ReportReader.vue`）

```mermaid
stateDiagram-v2
    [*] --> FullOnly: "!view.structured (无概览或 Plan)"
    [*] --> OverviewTab: "view.structured && defaultTab='overview' (回看/直达)"
    [*] --> ReportTabWithHint: "view.structured && defaultTab='report' (实时完成)"

    ReportTabWithHint --> OverviewTab: "点击「投研概览」Tab 或就绪提示条 (清除 hint)"
    OverviewTab --> ReportTab: "点击「完整研报」Tab 或 AnalystsOverview「打开完整研报」"
    ReportTab --> OverviewTab: "点击「投研概览」Tab"
    OverviewTab --> FullOnly: "bundle 变更为无 structured"
    ReportTab --> FullOnly: "bundle 变更为无 structured"
```

---

## 3. 布局与模块归属（`ReportReader.vue`）

### 3.1 区块划分

| 区块 | 包含元素 | `view.structured === true` | `view.structured === false` / Plan |
|---|---|---|---|
| 顶部公共区 | `report-toolbar`（审计徽章、大白话/拦截 badge、复制/HTML/MD/PDF、Trace） | 双视图共享 | 展示 |
| 顶部公共区 | `<header>`（`report-title`、时间、引擎）+ `missing-citations-alert` | 双视图共享 | 展示 |
| 顶部视图切换栏 | **新增 `report-view-tabs`**（`投研概览` \| `完整研报`）+ 就绪轻提示条（`overview-ready-banner`，可点击切入概览） | 展示（`print:hidden`） | **不渲染** |
| **投研概览 Tab** | `ExecutiveVerdictCard` (`#section-verdict`)、`TickerHeader` (`#section-market`)、`QuantSummaryPanel`、`AnalystsOverview` (`#section-analysts`)、`BullBearDebate` (`#section-debate`)、`RiskExecutionPanel` (`#section-risk`) | `activeTab === 'overview' \|\| printing` 时渲染 | 无 Tab；`!plan` 时按原条件展示 `TickerHeader` / `QuantSummaryPanel` |
| **完整研报 Tab** | `ResearchMarkdown` (`[data-testid="report-body"]`) | `activeTab === 'report' \|\| printing` 时渲染 | 直接展示（含 `quickSummary`） |
| 底部公共区 | `cited-sources-section` (`#section-sources`, `ReportReferences`)、`unused-evidence-section` | 双视图共享 | 展示 |

> **关键设计说明**：
> - `TickerHeader` 与 `QuantSummaryPanel` 在 `view.structured === true` 时归入「投研概览」Tab，避免流式正文完成瞬间在正文上方突然插入大块行情图表/DCF 矩阵把阅读中的文本顶飞。
> - `cited-sources-section` 保留在底部公共区，确保顶栏 `citation-audit-badge` 的 `jumpToSources()` 在两个视图下均能平滑滚动定位。
> - 删除原先位于底部的 `[data-testid="full-report-toggle"]` 折叠按钮。

### 3.2 就绪轻提示（实时完成专属）

当 `view.structured && overviewReadyHint`（初始值 `props.justCompletedLive`）为 `true` 时：
1. 在 `投研概览` Tab 按钮右侧展示柔和脉动圆点 / 小徽标（如 `新` 或绿/主色圆点）；
2. 在 Tab 栏下方紧贴展示一行紧凑轻提示条（`[data-testid="overview-ready-banner"]`，`print:hidden`）：
   - 文案：`投委会结论与多空拆解已生成`
   - 右侧操作按钮：`查看概览 →`（点击调用 `selectTab("overview")`，切入概览并永久清除本次 `overviewReadyHint`）
   - 若用户直接点击 `投研概览` Tab 按钮，同样自动清除 `overviewReadyHint`。

---

## 4. 组件契约与文件改动细节

### 4.1 `apps/web/src/components/ReportReader.vue`

- **类型与 Props 扩展**：
  ```ts
  export type ReportViewTab = "overview" | "report";

  interface Props {
    // ...既有 props 保持不变
    defaultTab?: ReportViewTab;      // 默认 "overview"（保障直接挂载单测与历史回看默认概览）
    justCompletedLive?: boolean;     // 默认 false（仅当前页实时完成传 true）
  }
  ```
- **Emits 扩展**：
  ```ts
  const emit = defineEmits<{
    selectCitation: [payload: { source: CitationSource; evidence: EvidenceRecord | null }];
    selectUnusedEvidence: [evidence: EvidenceRecord];
    openProcess: [];
    tabChange: [tab: ReportViewTab];
  }>();
  ```
- **核心状态与方法**：
  - 使用 Vue 3.5+ `useId()` 生成实例唯一前缀（如 `const tabIdPrefix = useId()`），派生 `overviewTabId`、`reportTabId`、`overviewPanelId`、`reportPanelId`，避免多轮对话场景出现重复 DOM `id`。
  - `activeTab = ref<ReportViewTab>(view.value.structured ? props.defaultTab : "report")`
  - `overviewReadyHint = ref<boolean>(view.value.structured && props.justCompletedLive && activeTab.value === "report")`
  - `printing = ref(false)`
  - `tabsBarRef = ref<HTMLElement | null>(null)`、`reportTabBtnRef = ref<HTMLButtonElement | null>(null)`、`overviewTabBtnRef = ref<HTMLButtonElement | null>(null)`
  - `selectTab(tab: ReportViewTab)`：设置 `activeTab.value = tab`；若 `tab === "overview"`，置 `overviewReadyHint.value = false`。
  - `watch(() => view.value.structured, (structured) => { ... })`：
    - 若 `!structured`：`activeTab.value = "report"`，`overviewReadyHint.value = false`。
    - 若 `structured` 由 `false` 变为 `true`：`activeTab.value = props.defaultTab`，并同步 `overviewReadyHint.value = props.justCompletedLive && activeTab.value === "report"`。
  - `watch(activeTab, (tab) => emit("tabChange", tab), { immediate: true })`：保持与父级目录状态同步。
  - `openReport()`（响应 `AnalystsOverview` `@open-report`）：
    ```ts
    async function openReport(): Promise<void> {
      selectTab("report");
      await nextTick();
      reportTabBtnRef.value?.focus();
      tabsBarRef.value?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
    ```
  - `exportPdf()`（打印兼容）：
    ```ts
    async function exportPdf(): Promise<void> {
      if (view.value.structured) {
        printing.value = true;
        await nextTick();
        try {
          triggerPrintPdf();
        } finally {
          printing.value = false;
        }
        return;
      }
      triggerPrintPdf();
    }
    ```
    - 打印时 `overview` 与 `report` 两个面板同时挂载，Tab 栏与 `overview-ready-banner` 均加 `print:hidden`，打印完成后立即恢复原视图状态。

### 4.2 `apps/web/src/components/ConversationTurn.vue`

- 新增 `mountedWithoutReport` 与 `completedLive` 判定逻辑（见 2.1）。
- 新增 emit：`reportTabChange: [payload: { turnId: string; tab: ReportViewTab }]`。
- 向 `<ReportReader>` 透传：
  ```html
  <ReportReader
    :default-tab="completedLive ? 'report' : 'overview'"
    :just-completed-live="completedLive"
    @tab-change="emit('reportTabChange', { turnId: turn.id, tab: $event })"
    ...
  />
  ```

### 4.3 `apps/web/src/App.vue`

1. **移除实时完成强制滚回顶部**：
   - 删除 `watch`（L1119-1154）中 `structuredTurnId` 的追踪与 `reports[reports.length - 1]?.scrollIntoView?.({ block: "start" })` 逻辑；
   - 保留 `sessionId !== previous?.[0]` 时非运行态 `scrollTo({ top: 0, behavior: "auto" })`（切换历史会话时仍回到顶部）以及 `status === "RUNNING"` 且 `nearBottom` 时的流式跟随滚动。
2. **右侧 / 悬浮目录 `reportToc` 随激活 Tab 动态联动**：
   - 新增 `const activeReportTabs = reactive<Record<string, ReportViewTab>>({});`，使用默认 `flush: "pre"` 的 `watch(() => bridge.activeSession.value?.id, ...)` 在会话切换前清空旧映射（确保新会话子组件 `immediate` `tabChange` 写入不会被晚到的 `flush: "post"` 覆盖）。
   - `<ConversationTurn @report-tab-change="({ turnId, tab }) => { activeReportTabs[turnId] = tab; }" />`。
   - `activeLatestReportTab` computed：
     - 取 `latestCompletedTurn.value`；若存在 `activeReportTabs[turn.id]` 则用之，否则按 `activeReportView.value?.structured ? "overview" : "report"` 回退。
   - `reportToc` computed：
     - 当 `view.structured && activeLatestReportTab.value === "overview"`：返回概览目录（`#section-verdict`、可选 `#section-market`、`#section-analysts`、`#section-debate`、`#section-risk`、`#section-sources`）。
     - 当 `view.structured && activeLatestReportTab.value === "report"`：返回正文 `extractMarkdownHeadings(turn.report.markdown)` 的 H2 标题 + `#section-sources`（不插入不存在的 `#section-summary` / `#section-market`）。
     - 当 `!view.structured`：保持原逻辑（`#section-summary`、可选 `#section-market`、正文 H2 标题、`#section-sources`）。
   - `reportToc` 变化时已有 `watch(reportToc, ...)` 会在 `nextTick` 自动重新计算 `activeTocId`。

---

## 5. 无障碍（A11y）与 `data-testid` 规范

### 5.1 ARIA 与键盘导航

Tab 栏严格遵循 WAI-ARIA Tabs Pattern：
- 容器：`role="tablist" aria-label="研报视图切换"`
- 实例唯一 ID：使用 Vue 3.5+ `useId()` 生成 `overviewTabId` / `reportTabId` / `overviewPanelId` / `reportPanelId`，确保多轮对话中每轮报告 `aria-controls` / `aria-labelledby` 精确一一对应且无重复 DOM `id`。
- Tab 按钮：`role="tab"`、`:id="overviewTabId / reportTabId"`、`:aria-selected="activeTab === '...'"`、`:tabindex="activeTab === '...' ? 0 : -1"`、`:aria-controls="overviewPanelId / reportPanelId"`
- 支持 `ArrowLeft` / `ArrowRight` / `Home` / `End` 在「投研概览」与「完整研报」之间切换并移动焦点（roving tabindex）。
- 内容面板：`role="tabpanel"`、`:id="overviewPanelId / reportPanelId"`、`:aria-labelledby="overviewTabId / reportTabId"`。

### 5.2 `data-testid` 清单

| `data-testid` | 所属元素 | 说明 |
|---|---|---|
| `report-view-tabs` | 顶部 Tab 栏容器 (`role="tablist"`) | 仅 `view.structured === true` 时渲染 |
| `report-tab-overview` | 「投研概览」Tab 按钮 (`role="tab"`) | 带就绪圆点指示器 |
| `report-tab-full` | 「完整研报」Tab 按钮 (`role="tab"`) | 替代旧的 `full-report-toggle` |
| `overview-ready-dot` | 「投研概览」Tab 上的就绪脉动点 | 仅 `overviewReadyHint === true` 时渲染 |
| `overview-ready-banner` | 顶部就绪轻提示条 | 仅 `overviewReadyHint === true` 时渲染，文案含“投委会结论与多空拆解已生成” |
| `overview-ready-cta` | 就绪轻提示条内「查看概览」按钮 | 点击切至 `overview` 并关闭提示 |
| `report-panel-overview` | 「投研概览」Tab 面板容器 | 包含 Verdict / Ticker / Quant / Analysts / Debate / Risk |
| `report-panel-full` | 「完整研报」Tab 面板容器 | 包含 `<ResearchMarkdown />` (`[data-testid="report-body"]`) |

> 移除旧的 `full-report-toggle`。

---

## 6. 影响范围与风险控制

- **修改文件（仅限 `apps/web`）**：
  1. `apps/web/src/components/ReportReader.vue`
  2. `apps/web/src/components/ConversationTurn.vue`
  3. `apps/web/src/App.vue`
- **测试文件更新**：
  1. `apps/web/test/research-report.test.ts`（单测迁移与新增）
  2. `e2e/workbench.spec.ts`（E2E 适配与新增用例）
- **不变量核查**：
  - 不新增任何第三方依赖，不使用 Pinia；
  - 不改动 `packages/shared` 或 `apps/bridge`；
  - 所有文案使用中文用户术语，不暴露底层协议词；
  - HTML/MD/PDF 导出及 DOMPurify 安全清洗链路零退化。
