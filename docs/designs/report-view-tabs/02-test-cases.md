# 测试用例与验收清单（`report-view-tabs`）

> 对应设计：[01-design.md](./01-design.md)

---

## 1. 单元测试（Vitest — `apps/web/test/`）

### 1.1 既有单测迁移（`apps/web/test/research-report.test.ts`）

| 编号 | 原用例 / 位置 | 调整内容 |
|---|---|---|
| UT-MIG-01 | L146 / L180（无 structured 或变更为 version-only） | 原 `expect(find('[data-testid="full-report-toggle"]').exists()).toBe(false)` 改为断言 `report-view-tabs` 不存在，且 `report-body` 直接可见。 |
| UT-MIG-02 | L273 / L521（有 structured 时展开完整研报） | 原点击 `full-report-toggle` 改为点击 `report-tab-full`，断言 `report-tab-full` 的 `aria-selected="true"` 且 `report-body` 可见并包含正文。 |

### 1.2 新增单元测试（`apps/web/test/research-report.test.ts`）

| 编号 | 场景 | 前置条件 | 操作 | 预期结果 |
|---|---|---|---|---|
| UT-NEW-01 | 回看/默认模式进入结构化报告 | 直接挂载 `ReportReader`（`view.structured === true`，不传 `defaultTab`） | 无 | 渲染 `report-view-tabs`；`report-tab-overview` 为 `aria-selected="true"`；`report-panel-overview` 可见，`report-body` 不存在；不渲染 `overview-ready-banner` / `overview-ready-dot`。 |
| UT-NEW-02 | 实时完成模式（不抢焦点 + 就绪提示） | 挂载 `ReportReader`（`defaultTab: "report"`, `justCompletedLive: true`, `view.structured === true`） | 1. 初始检查<br>2. 点击 `overview-ready-cta`（或 `report-tab-overview`）<br>3. 再切回 `report-tab-full` | 1. `report-tab-full` 为 `aria-selected="true"`，`report-body` 可见，`executive-verdict` 不存在；`overview-ready-banner` 与 `overview-ready-dot` 可见。<br>2. 切入 `report-panel-overview`（`executive-verdict` 可见），`overview-ready-banner` 与 `overview-ready-dot` 消失。<br>3. 切回正文后就绪提示不再重新出现。 |
| UT-NEW-03 | `AnalystsOverview` 点击「打开完整研报」 | 挂载 `ReportReader` 处于 `overview` Tab | 展开某维度卡片并点击「打开完整研报」 | 自动切至 `report` Tab（`report-tab-full` `aria-selected="true"`），`report-body` 可见，并触发 `tabChange("report")`。 |
| UT-NEW-04 | 键盘无障碍切换（`ArrowRight` / `ArrowLeft` / `Home` / `End` + 焦点移动） | 挂载 `ReportReader`（`attachTo: document.body`）处于 `overview` Tab | 依次触发 `keydown(ArrowRight)`、`keydown(ArrowLeft)`、`keydown(End)`、`keydown(Home)` | `ArrowRight` / `End` 切至 `report` Tab、`document.activeElement` 落于 `report-tab-full` 且触发 `tabChange("report")`；`ArrowLeft` / `Home` 切回 `overview` Tab、`document.activeElement` 落于 `report-tab-overview` 且触发 `tabChange("overview")`。 |
| UT-NEW-05 | PDF 导出在概览态同时包含正文与概览 | 挂载 `ReportReader` 处于 `overview` Tab，spy `window.print` | 点击 `export-pdf-btn` | `window.print` 调用瞬间 `report-panel-overview` 与 `report-body` 均已挂载；打印结束后恢复为 `overview` Tab（`report-body` 卸载）。 |
| UT-NEW-06 | `ConversationTurn` 区分实时完成与历史加载 | 1. 挂载 `ConversationTurn` 时 `turn.report = null`，随后 `setProps` 更新为有 `researchOverview` 的 `COMPLETED` turn；<br>2. 直接挂载已有 `turn.report` 的 `COMPLETED` turn | 观察初始 Tab 与 `reportTabChange` 事件 | 1. 初始停留在 `report-tab-full` 且展示 `overview-ready-banner`，向上 emit `{ turnId, tab: "report" }`。<br>2. 初始停留在 `report-tab-overview` 且无 `overview-ready-banner`，向上 emit `{ turnId, tab: "overview" }`。 |
| UT-NEW-07 | 无结构化概览 / Plan 模式不渲染 Tab | `researchOverview: undefined` 或 `plan: true` | 挂载 `ReportReader`（即使传 `justCompletedLive: true`） | 不渲染 `report-view-tabs` 与 `overview-ready-banner`，直接渲染 `report-body`；无 `structured` 且 `!plan` 且有 `marketSnapshots` 时仍保留 `ticker-header`。 |

---

## 2. Playwright E2E 测试（`e2e/workbench.spec.ts`）

### 2.1 既有 E2E 用例适配清单

| 编号 | 原用例位置 | 变更原因 | 适配方式 |
|---|---|---|---|
| E2E-MIG-01 | AR-04 / AR-05 主用例（L745-900） | 实时完成后默认停留在 `完整研报` 而非自动跳到 `投研概览` | 1. 完成后先断言 `report-body` 可见、`report-tab-full` 选中、`overview-ready-banner` 可见；<br>2. 点击 `overview-ready-cta`（或 `report-tab-overview`）切入概览，断言 `verdict-rating` / `ticker-header` / `analysts-overview` / `bull-bear-debate` / `risk-execution-panel` 可见且 `report-body` count 为 0；<br>3. 点击 `AnalystsOverview`「打开完整研报」切回 `report-body`；<br>4. `page.reload()` 后断言默认回到 `投研概览`（`verdict-rating` 可见、`report-body` count 为 0、无 `overview-ready-banner`）。 |
| E2E-MIG-02 | AR-04 R1 跨市场组合（L978-1015） | `portfolio_overview` 含 `researchOverview`，实时完成后默认停留在 `完整研报` | 完成后先点击 `report-tab-overview` 切入概览，再执行原有 `ticker-header` 与图表交互断言。 |
| E2E-MIG-03 | 多轮对话 L1728 / L1747 | Turn 3 实时完成默认已在正文；`page.reload()` 后默认在概览 | L1728 移除 `full-report-toggle` 点击（直接断言 `report-body` 可见）；L1747 改为点击 `conversation-turn-3` 的 `report-tab-full`。 |
| E2E-MIG-04 | 追问与重新评估 L2378 / L2394 | Turn 2 / Turn 3 均为当前页实时完成，默认已在正文 | 移除 `full-report-toggle` 点击，直接断言 `report-body` 可见；保留 HTML 导出校验。 |
| E2E-MIG-05 | 澄清续跑 L2747-2751 | 澄清后实时完成默认停留在正文 | 先断言 `report-body` 与引用角标直接可见，再点击 `report-tab-overview` 验证 `verdict-rating` 为“持有”。 |
| E2E-MIG-06 | 免费多市场数据源 L2946 | 当前页实时完成默认停留在正文 | 移除 `full-report-toggle` 点击，直接断言 `report-body` 与 3 条引用溯源。 |

### 2.2 新增 E2E 关键验证点（可合并进 AR-04 主用例或独立用例）

| 编号 | 场景 | 断言点 |
|---|---|---|
| E2E-NEW-01 | 实时完成不抢焦点（零滚动回顶） | 流式输出时向下滚动至非顶部（`scrollTop > 0`），完成后停留在 `report-tab-full`，断言滚动容器 `scrollTop > 0`（未被强制归零）；`overview-ready-banner` 可见；右侧目录 `report-toc-inline` 显示正文 H2 标题（不含 `inline-toc-item-section-verdict`）。 |
| E2E-NEW-02 | Tab 切换驱动目录大纲同步 | 点击 `report-tab-overview` 后，`report-toc-inline` 实时切换为「投委会结论 / 行情与走势 / 四维分析 / 多空论证 / 风控与执行 / 参考来源与证据」；点击 `report-tab-full` 后切回正文 H2 标题。 |
| E2E-NEW-03 | 侧边栏切换历史会话默认展示概览 | 从另一会话或首页点击左侧历史研究记录进入已完成的结构化报告，默认选中 `report-tab-overview`、`verdict-rating` 可见、无 `overview-ready-banner`。 |

---

## 3. 真实浏览器实地验收清单

在本地启动 Anchor（`pnpm dev` 或构建产物服务），使用真实浏览器核验以下体验细节：
1. **直达 `/sessions/:id` 默认概览**：打开已有结构化历史研报 URL 并刷新页面，确认默认选中「投研概览」Tab，无就绪轻提示条，右侧目录大纲展示概览 5 节 + 参考来源。
2. **一键切正文与目录联动**：点击「完整研报」Tab，确认正文立即展开、右侧目录大纲实时切换为正文 H2 标题且点击可平滑滚动定位；切回「投研概览」后目录同步恢复。
3. **AnalystsOverview 跳转**：在「投研概览」展开任一维度卡片，点击「打开完整研报」，确认无缝切至「完整研报」Tab 并滚动至 Tab 栏顶部。
4. **明暗主题对齐**：分别在浅色（Light）与深色（Dark）主题下检查 Tab 栏、激活态高亮、就绪轻提示条与脉动圆点的对比度、边框与间距，无换行错位或横向溢出（桌面 `1440px` 与窄屏 `390px`）。
5. **打印/PDF 预览**：在「投研概览」Tab 点击 PDF 按钮，确认打印预览中 Tab 栏与轻提示条隐藏，且概览卡片与完整研报正文均完整呈现。

---

## 4. 提交前验证门禁（DoD）

```bash
pnpm typecheck
pnpm build
pnpm lint
pnpm test
pnpm test:e2e
```

全部命令零报错、全量通过即达交付标准。
