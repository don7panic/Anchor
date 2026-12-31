# P0/P1 视觉与交互质感止血专项 · 研发任务拆解 (`03-tasks.md`)

> 本文档为 Stage 4 编排的唯一进度源。状态流转：`PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`。
> 同 Wave 内各任务修改的文件集合严格互斥（零交集），支持 `git worktree` 安全并发执行。

---

## Wave 1 · 基础工具与独立子组件（可 4 路并发，零文件冲突）

### `T1-1` · 格式化工具与顶栏去重纯函数（P1-8, P1-11）
- **目标仓库**：`Anchor`
- **前置依赖**：无
- **指派角色**：`dev-lite`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/src/utils/format.ts`
  - `apps/web/src/utils/report-helpers.ts`
  - `apps/web/test/research-foundation.test.ts`
  - `apps/web/test/ux-polish.test.ts`
- **实现要点**：
  1. `format.ts`：`formatPercent(value, signed = true)` 在 `signed === true` 时强制 `minimumFractionDigits: 2, maximumFractionDigits: 2`（千分位 + 防 `-0.00%`），`signed === false` 维持自然小数；新增并导出 `formatFixed(value, digits = 2)`（带千分位固定小数）。
  2. `report-helpers.ts`：新增并导出 `formatHeaderSessionTitle(title, ticker)`，剥离与 `ticker` 重复的前导代码与分隔符，空串回退 `"研究分析"`。
  3. 同步更新 `research-foundation.test.ts:29` 并补齐 `TC-FMT-01..04`、`TC-TITLE-01..04`。
- **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/research-foundation.test.ts apps/web/test/ux-polish.test.ts && pnpm typecheck
  ```

### `T1-2` · 追问框移动端双行布局、全端大白话与弹窗隔离（P0-1, P0-5, P0-6）
- **目标仓库**：`Anchor`
- **前置依赖**：无
- **指派角色**：`dev-pro`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/src/components/ChatComposer.vue`
  - `apps/web/src/components/SkillSlashPopover.vue`
  - `apps/web/test/ux-wave3.test.ts`
- **实现要点**：
  1. `ChatComposer.vue`：`isCompactPill` 增加 `&& !isNarrowViewport.value`（`<640px` 强制双行）；移除 `plain-language-toggle` 的 `v-if="!isCompactPill"`，在桌面单行胶囊态内联展示；`# 标的` 联想项名称补齐 `min-w-0 flex-1 truncate`；模型下拉与 `# 标的` 弹窗改为实色 `bg-popover ring-1 ring-border/80 shadow-xl`，根容器打开弹窗时提升至 `z-30`。
  2. `SkillSlashPopover.vue`：`:392` 改为实色 `bg-popover` 消除文字穿透。
  3. 在 `ux-wave3.test.ts` 补充 `TC-CMP-01..04`。
- **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/ux-wave3.test.ts && pnpm typecheck
  ```

### `T1-3` · 命令搜索截断修复与自选悬停无跳动（P0-5, P1-7）
- **目标仓库**：`Anchor`
- **前置依赖**：无
- **指派角色**：`dev-lite`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/src/components/ResearchCommand.vue`
  - `apps/web/src/components/ui/command/CommandItem.vue`
  - `apps/web/src/components/ui/command/CommandList.vue`
  - `apps/web/src/components/WatchlistPanel.vue`
- **实现要点**：
  1. `CommandList.vue` 内部 `div[role="presentation"]` 加 `w-full min-w-0`；`CommandItem.vue` 加 `w-full min-w-0 overflow-hidden`；`ResearchCommand.vue` 标的/历史项补齐 `truncate` 与右侧操作 `shrink-0`。
  2. `WatchlistPanel.vue`：`<li>` 补 `overflow-hidden`，悬停操作区由 `max-w-0 → max-w-[56px]` 改为 `pointer-events-none absolute inset-y-0 right-0 ... bg-gradient-to-l from-accent via-accent/95 to-transparent pl-7 pr-1.5 opacity-0 ... group-hover:pointer-events-auto group-hover:opacity-100`，消除价格/涨跌幅列横向跳动。
- **验收命令**：
  ```bash
  pnpm typecheck && pnpm lint
  ```

### `T1-4` · 走势图底部防裁切、表格数字列右对齐、Trace 来源去重与设置页滚动条（P0-3, P0-4, P1-8, P1-10, P1-11）
- **目标仓库**：`Anchor`
- **前置依赖**：无
- **指派角色**：`dev-pro`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/src/components/PriceChart.vue`
  - `apps/web/src/components/ResearchMarkdown.vue`
  - `apps/web/src/components/StageTimeline.vue`
  - `apps/web/src/components/SettingsPage.vue`
  - `apps/web/src/index.css`
  - `apps/web/test/live-streaming-settings.test.ts`
  - `apps/web/test/ux-craft-components.test.ts`（新建）
- **实现要点**：
  1. `PriceChart.vue`：`rightPriceScale` 增加 `entireTextOnly: true` 与 `scaleMargins: { top: 0.12, bottom: 0.16 }`，`rail` 高度增至 `164px`。
  2. `ResearchMarkdown.vue`：实现渲染后表格纯数字列自动检测（克隆剥离引用角标、重算前清旧属性、同步 watch `sources`/`missingCitations`、排除显式 `align`/`style.textAlign`/`text-center` 列），为纯数字列 `th`/`td` 标记 `data-numeric-col="true"` 并右对齐 + `tabular-nums`。
  3. `StageTimeline.vue`：`:275` 统一按中文 `baseLabel` 去重，并在 `trace` 模式来源胶囊展示计数。
  4. `SettingsPage.vue`：`:261` `<nav>` 补 `no-scrollbar`；`index.css` `.fade-mask-right` 渐隐宽度调至 `36px`。
  5. 在 `live-streaming-settings.test.ts` 补 `TC-TRACE-01`，新建 `ux-craft-components.test.ts` 覆盖 `TC-MD-01..05`、`TC-SET-01`。
- **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/live-streaming-settings.test.ts apps/web/test/ux-craft-components.test.ts && pnpm typecheck
  ```

---

## Wave 2 · 主工作台集成与既有单测同步（可 2 路并发，零文件冲突）

### `T2-1` · 主工作台移动端合并顶栏、目录 Bottom Sheet、持仓条与遮罩/宽度集成（P0-2, P0-4, P1-8, P1-9, P1-10, P1-11）
- **目标仓库**：`Anchor`
- **前置依赖**：`T1-1`, `T1-2`, `T1-3`, `T1-4`
- **指派角色**：`dev-pro`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/src/App.vue`
  - `apps/web/src/components/ResearchContext.vue`
  - `apps/web/test/ux-mobile-craft.test.ts`（新建）
- **实现要点**：
  1. `App.vue`：
     - 导入 `ListTree`；`mobile-header` 仅 `!bridge.activeSession.value` 时渲染；`conversation-header` 收紧 `<sm` 间距（`px-2.5 gap-1 sm:gap-3 sm:px-6`），左置 `mobile-sidebar-btn`，右置 `mobile-toc-btn`；
     - 挂载移动端目录 Bottom Sheet（无 `md:hidden`，监听 `matchMedia("(min-width: 768px)")` 跨断点自动关闭防遮罩残留），点击目录采用 `nextTick(() => requestAnimationFrame(() => jumpToTocItem(item)))`；
     - 顶栏标题调用 `formatHeaderSessionTitle` 去重；首页副标题补 A 股；`home-market-pulse` 改为 `<640px` `flex-wrap` 且价格/涨跌幅改用 `formatFixed`/`formatPercent`；
     - `followup-composer-dock` 增加 `min-h-[96px]` 背景渐隐遮罩，`conversation-stream` 底部留白调至 `pb-48`；
     - Trace `Sheet` 宽度收束至 `sm:max-w-[580px] lg:max-w-[620px]`。
  2. `ResearchContext.vue`：新增 `sheet` prop 及分支（置于 `!inline && !sheet` 之前），渲染 `sheet-position-card` 与 `report-toc-mobile`；持仓数量与盈亏统一走 `formatNumber` / `formatPercent`。
  3. 新建 `ux-mobile-craft.test.ts` 覆盖 `TC-HOME-01`、`TC-HDR-01`、`TC-TOC-01`、`TC-DOCK-01`、`TC-TRACE-02`。
- **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/ux-mobile-craft.test.ts apps/web/test/report-reader.test.ts && pnpm typecheck
  ```

### `T2-2` · 自选/研报既有单测断言同步与图表/截断回归补齐（P0-3, P0-5, P1-7, P1-8）
- **目标仓库**：`Anchor`
- **前置依赖**：`T1-1`, `T1-3`, `T1-4`
- **指派角色**：`dev-lite`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `apps/web/test/watchlist-ui.test.ts`
  - `apps/web/test/research-report.test.ts`
- **实现要点**：
  1. `watchlist-ui.test.ts`：同步 `:256` `"0%"` → `"0.00%"`，补充 `TC-CMD-01`、`TC-WL-01`、`TC-WL-02`。
  2. `research-report.test.ts`：同步 `:258` `ticker-header` `"0%"` → `"0.00%"`（保持 `:254-255` 置信度/仓位 `"0%"` 不变），补充 `TC-CHART-01` 校验 `PriceChart` 的 `entireTextOnly` 与 `scaleMargins.bottom`。
- **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/watchlist-ui.test.ts apps/web/test/research-report.test.ts && pnpm typecheck
  ```

---

## Wave 3 · Playwright E2E 回归更新与全量门禁验收

### `T3-1` · Playwright 移动端 E2E 同步更新与全仓门禁验证（P0-1, P0-2, P1-8, P1-11）
- **目标仓库**：`Anchor`
- **前置依赖**：`T2-1`, `T2-2`
- **指派角色**：`dev-pro`
- **初始状态**：`PENDING`
- **涉及文件**：
  - `e2e/workbench.spec.ts`
- **实现要点**：
  1. 更新 `e2e/workbench.spec.ts:579-586`（`TC-E2E-MOB-01`）：在研报页 `751×854` 与 `390×844` 视口下，断言 `mobile-header` 不存在、`conversation-header` 与 `mobile-sidebar-btn` 可见且单层顶栏高度 `<= 60px`；校验 `390×844` 追问框输入框宽度 `>= 260px` 且 `plain-language-toggle` 可见；点击 `mobile-toc-btn` 呼出 Bottom Sheet 并点击章节关闭；校验零水平溢出。
  2. 执行全仓提交前验证门禁（`typecheck`、`lint`、`test`、`build`、`test:e2e`）。
- **验收命令**：
  ```bash
  pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm test:e2e
  ```

---

## 进度看板汇总

| Wave | Task ID | 目标仓库 | 指派角色 | 前置依赖 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Wave 1 | `T1-1` | `Anchor` | `dev-lite` | 无 | `DONE` |
| Wave 1 | `T1-2` | `Anchor` | `dev-pro` | 无 | `DONE` |
| Wave 1 | `T1-3` | `Anchor` | `dev-lite` | 无 | `DONE` |
| Wave 1 | `T1-4` | `Anchor` | `dev-pro` | 无 | `DONE` |
| Wave 2 | `T2-1` | `Anchor` | `dev-pro` | `T1-1..T1-4` | `DONE` |
| Wave 2 | `T2-2` | `Anchor` | `dev-lite` | `T1-1, T1-3, T1-4` | `DONE` |
| Wave 3 | `T3-1` | `Anchor` | `dev-pro` | `T2-1, T2-2` | `DONE` |
