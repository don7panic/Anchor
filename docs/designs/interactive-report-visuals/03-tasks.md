# P4a 研报交互可视化实施拆单（03-tasks.md）

> 关联设计：[01-design.md](./01-design.md) | 验收用例：[02-test-cases.md](./02-test-cases.md)
> 目标仓库：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
> 目标分支：`feat/interactive-report-visuals`（从远端最新 `main` 检出，Decision Gate 确认后创建）
> 并发约束：同 Wave 内各任务改动文件**严格零交集**，可安全使用 `git worktree add` 并发执行。

---

## Wave 1（后端/共享单点真相 与 财务趋势图表组件 — 并发）

### T1 · `@anchor/shared` DCF 单点真相抽离 + Bridge 入参投影白名单
* **目标仓库**：`Anchor`
* **前置依赖**：无
* **指派角色**：`dev-pro`
* **初始状态**：`PENDING`
* **修改文件**：
  * 新增：`packages/shared/src/valuation.ts`（迁入 `dcfOf` / `waccOf` 纯数学核心与类型，内联 `round`，保留原 Apache-2.0 版权头）
  * 修改：`packages/shared/src/index.ts`（导出 `./valuation.js`）
  * 修改：`apps/bridge/src/mcp/compute/valuation.ts`（改为从 `@anchor/shared` 重导出）
  * 修改：`apps/bridge/src/mcp/compute-tools.ts`（`executeQuantDcf` `mode === "dcf"` 透出经校验的入参字段）
  * 修改：`apps/bridge/src/server/evidence-view.ts`（`computeFields` 追加 DCF 入参白名单 + `project()` 增加 `mid_year` 布尔校验）
  * 测试：`apps/bridge/test/compute.test.ts`、`apps/bridge/test/compute-tools.test.ts`、`apps/bridge/test/evidence-view.test.ts`（覆盖 `DCF-01` ~ `DCF-04`）
* **验收命令**：
  ```bash
  pnpm --filter @anchor/shared build && pnpm exec vitest run apps/bridge/test/compute.test.ts apps/bridge/test/compute-tools.test.ts apps/bridge/test/evidence-view.test.ts
  ```

### T2 · 财务趋势数据适配器与纯 Vue SVG 组合图组件
* **目标仓库**：`Anchor`
* **前置依赖**：无
* **指派角色**：`dev-lite`
* **初始状态**：`PENDING`
* **修改文件**：
  * 新增：`apps/web/src/utils/adapters/financial-series.ts`（`eastmoney:fundamentals` + `sec:statements` 含 `statement: "all"` / `currency: null` 隔离 / 港股 `reportType` 优先分类 / 确定性 YoY）
  * 新增：`apps/web/src/components/FinancialTrendChart.vue`（纯 Vue SVG 分组双柱含负值向下柱 + 右轴同比折线 + 零跨度防除零 + 顶部详情条 + 引用角标/未引用证据溯源入口 + 暗色/打印/390px 适配）
  * 测试：`apps/web/test/financial-trend-chart.test.ts`（覆盖 `FIN-01` ~ `FIN-08`、`FIN-10` ~ `FIN-12` 组件与适配器用例）
* **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/financial-trend-chart.test.ts
  ```

---

## Wave 2（交互 DCF 滑块面板 与 `ReportReader` 集成 — 并发）

### T3 · 可调参 DCF 基准适配器、三滑块组件与 `QuantSummaryPanel` 增强
* **目标仓库**：`Anchor`
* **前置依赖**：`T1`
* **指派角色**：`dev-pro`
* **初始状态**：`PENDING`
* **修改文件**：
  * 新增：`apps/web/src/utils/adapters/dcf-baseline.ts`（三级基准提取：Tier 1 `dcfInputs` 含 `wacc_pct` 回退与有限数/合法 `stages` 校验 → Tier 2 顶层入参 → Tier 3 历史快照自洽反推兜底；动态包络范围计算与 `base+stages` / `flows` 严格互斥重算）
  * 新增：`apps/web/src/components/DcfInteractiveControls.vue`（WACC / 永续增长率 g / 预测期现金流增速三滑块、交互期 `WACC - g >= 0.5%` 护栏、标语「本地交互试算 · 拖动参数实时重算，不改动原始研报」、「重置为研报基准」按钮）
  * 修改：`apps/web/src/components/QuantSummaryPanel.vue`（集成 `DcfInteractiveControls`，实时展示重算指标与相对基准 Δ 变化量、联动重算并修复敏感性矩阵基准格高亮，无法自洽时克制降级静态卡片）
  * 测试：`apps/web/test/dcf-interactive.test.ts`（覆盖 `DCF-UI-01` ~ `DCF-UI-10`）
* **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/dcf-interactive.test.ts
  ```

### T4 · `ReportReader.vue` 挂载财务趋势图与报告门禁/溯源集成
* **目标仓库**：`Anchor`
* **前置依赖**：`T2`
* **指派角色**：`dev-lite`
* **初始状态**：`PENDING`
* **修改文件**：
  * 修改：`apps/web/src/utils/adapters/research-report.ts`（对外暴露 `valid: boolean` 门禁标志）
  * 修改：`apps/web/src/components/ReportReader.vue`（在概览 Tab 与非结构化回退视图中受 `view.valid` 门禁挂载 `FinancialTrendChart`，并将已引用/未引用财报证据点击分别桥接至 `handleSourceClick` 与 `emit('selectUnusedEvidence', record)`）
  * 测试：`apps/web/test/report-reader.test.ts`（补充 `FIN-09` 与 `FIN-12` 门禁及未引用证据溯源用例）
* **验收命令**：
  ```bash
  pnpm exec vitest run apps/web/test/report-reader.test.ts apps/web/test/research-report.test.ts
  ```

---

## Wave 3（全仓门禁与端到端回归）

### T5 · 全仓构建、静态检查、单元与 E2E 回归验证
* **目标仓库**：`Anchor`
* **前置依赖**：`T3`、`T4`
* **指派角色**：`dev-pro`
* **初始状态**：`PENDING`
* **修改文件**：仅限回归发现的微小边界修补（预期零改动或极小修补）
* **验收命令**：
  ```bash
  pnpm typecheck && pnpm build && pnpm lint && pnpm test && pnpm test:e2e
  ```

---

## 状态追踪表（唯一进度源）

| Wave | Task ID | 目标仓库 | 前置依赖 | 指派角色 | 状态 |
|---|---|---|---|---|---|
| Wave 1 | `T1` | `Anchor` | 无 | `dev-pro` | `DONE` |
| Wave 1 | `T2` | `Anchor` | 无 | `dev-lite` | `DONE` |
| Wave 2 | `T3` | `Anchor` | `T1` | `dev-pro` | `DONE` |
| Wave 2 | `T4` | `Anchor` | `T2` | `dev-lite` | `DONE` |
| Wave 3 | `T5` | `Anchor` | `T3`, `T4` | `dev-pro` | `DONE` |
