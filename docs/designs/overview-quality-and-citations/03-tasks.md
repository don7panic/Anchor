# 投研概览质量与引用核验人话化 — 研发拆单 (`03-tasks.md`)

- **Feature Slug**: `overview-quality-and-citations`
- **关联文档**: [01-design.md](./01-design.md) · [02-test-cases.md](./02-test-cases.md)
- **目标仓库**: `Anchor` (`/Users/oolong/workspace/fintech/Anchor`)
- **状态机**: `PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

---

## 任务总览（Wave 1..3）

| Wave | Task ID | 目标仓库 | 任务名称 | 前置依赖 | 指派角色 | 文件范围（互不重叠） | 状态 |
|---|---|---|---|---|---|---|---|
| Wave 1 | `T1` | Anchor | 后端 Prompt 语言/白话口径锚定 + 确定性 Language Gate | 无 | `dev-pro` | `apps/bridge/src/acp/final-report.ts`, `apps/bridge/src/agents/prompts.ts`, `apps/bridge/src/server/research-overview.ts`, `apps/bridge/test/prompts.test.ts`, `apps/bridge/test/research-overview.test.ts` | `CODING` |
| Wave 1 | `T2` | Anchor | 前端概览零空壳卡片改造 + `reportToc` 1:1 目录联动 | 无 | `dev-pro` | `apps/web/src/utils/adapters/research-report.ts`, `apps/web/src/components/AnalystsOverview.vue`, `apps/web/src/components/RiskExecutionPanel.vue`, `apps/web/src/components/ExecutiveVerdictCard.vue`, `apps/web/src/components/BullBearDebate.vue`, `apps/web/src/components/ReportReader.vue`, `apps/web/src/App.vue`, `apps/web/test/research-report.test.ts` | `CODING` |
| Wave 1 | `T3` | Anchor | Citation Drawer 人话化、后复权隔离与技术详情折叠区 | 无 | `dev-lite` | `apps/web/src/utils/finance-glossary.ts`, `apps/web/src/components/CitationDrawer.vue`, `apps/web/test/CitationDrawer.test.ts` | `CODING` |
| Wave 2 | `T4` | Anchor | 全仓门禁验证 + Playwright E2E 回归修复（如有） | `T1`, `T2`, `T3` | `dev-lite` | `e2e/workbench.spec.ts`（仅在有断言漂移时微调） | `PENDING` |
| Wave 3 | `T5` | Anchor | 真实浏览器与模型端到端验收（历史脏快照降级 + 新中文大白话研究 + Drawer 核验） | `T4` | `dev-pro` | 无源码修改（仅运行态实测与验收记录） | `PENDING` |

---

## 各任务详细规格与验收命令

### Wave 1（可并发执行，同仓并发需使用 `git worktree add` 隔离并在结束后合并清理）

#### `T1`：后端 Prompt 语言/白话口径锚定 + 确定性 Language Gate
- **指派角色**：`dev-pro`
- **实现要点**：
  1. 更新 `apps/bridge/src/acp/final-report.ts`：`AUTO_OVERVIEW_REQUIREMENT` 补充精炼语言一致性约束；`OVERVIEW_CONTRACT` 增加显式语言锚定说明与合法中文 JSON 示例。
  2. 更新 `apps/bridge/src/agents/prompts.ts`：`PLAIN_LANGUAGE_GUIDANCE` 延伸至 `<anchor-overview>` 全自然语言字段，锁定 `95% VaR` / `Expected Shortfall` / `最大回撤` / `年化波动率` 精确白话口径。
  3. 更新 `apps/bridge/src/server/research-overview.ts`：在 `validatedOverview()` 中实现确定性 Language Gate（显式金融/货币缩写白名单 + ticker/代码/URL/`ev_xxxx` 剥离、`isChineseDominantMarkdown`、`isEnglishDriftedText` 模块级剪裁、剪裁后仅剩空数组壳则返回 `undefined`）。
  4. 补全 `apps/bridge/test/prompts.test.ts`（`TC-P01`–`TC-P03`）与 `apps/bridge/test/research-overview.test.ts`（`TC-LG01`–`TC-LG08`）。
- **验收命令**：
  ```bash
  pnpm --filter @anchor/bridge test test/prompts.test.ts test/research-overview.test.ts test/run-manager.test.ts && pnpm --filter @anchor/bridge typecheck
  ```

#### `T2`：前端概览零空壳卡片改造 + `reportToc` 1:1 目录联动
- **指派角色**：`dev-pro`
- **实现要点**：
  1. 更新 `apps/web/src/utils/adapters/research-report.ts`：`researchReportView()` 返回 `hasVerdict`、`hasAnalysts`、`hasDebate`、`hasRisk`，确保 `structured === (hasVerdict || hasAnalysts || hasDebate || hasRisk)` 且 `hasAnalysts` 不含空维度仅专家、`hasRisk` 不含纯 `riskMetricRefs`（守住 `AR-08`）。
  2. 更新 `AnalystsOverview.vue`（仅渲染有内容维度 + 动态 1–4 列 + 底部极淡未覆盖脚注 + 隐藏空专家条 + 补 `depth_pct: "最大回撤"`）。
  3. 更新 `RiskExecutionPanel.vue`（仅渲染有建议情景 + 动态 1–3 列 + 全空隐藏情景区 + 按需渲染 `historical-risk` 与 `execution-rules`）。
  4. 更新 `ExecutiveVerdictCard.vue` 与 `BullBearDebate.vue`（隐藏内部空子项与「未提供/未覆盖」占位）。
  5. 更新 `ReportReader.vue` 与 `App.vue`（`reportToc`）：严格使用 `view.hasVerdict` / `view.markets.length` / `view.hasAnalysts` / `view.hasDebate` / `view.hasRisk` 实现页面与目录 1:1 联动。
  6. 同步更新并新增 `apps/web/test/research-report.test.ts`（`TC-UI01`–`TC-UI10`）。
- **验收命令**：
  ```bash
  pnpm --filter @anchor/web test test/research-report.test.ts test/report-reader.test.ts && pnpm --filter @anchor/web typecheck
  ```

#### `T3`：Citation Drawer 人话化、后复权隔离与技术详情折叠区
- **指派角色**：`dev-lite`
- **实现要点**：
  1. 更新 `apps/web/src/utils/finance-glossary.ts`：补齐 `max_drawdown.peak/trough/recovered`、`returns`、`last_close`、`sortino`、`calmar`、`best_day.*`、`worst_day.*` 及 DCF/WACC 映射与格式化集合，新增 `evidenceId` 至 `HIDDEN_PAYLOAD_KEYS`。
  2. 更新 `apps/web/src/components/CitationDrawer.vue`：
     - 过滤 `Computed ... from ev_xxxx` 工程摘要；
     - 无条件去重 `asOf` / `sourceUrl`，按值去重 `source`（保留 `macro:series` 的 `FRED`/`BLS`）；
     - 识别 `priceInputs` / `alignedPriceInputs` / `priceBasis` 中的 `split_dividend_adjusted`，将后复权 `last_close` 移入技术详情并标注「后复权计算基准价（非当前市价）」；
     - 友好折叠 `windows[]` 区间收益；
     - 所有 `<details>` 统一使用 `list-none` + Lucide `ChevronDown` 旋转箭头；
     - 底部对**全部引用类型（含 `agent_report`）**统一渲染默认收起的 `<details data-testid="citation-technical-details">`，始终在 DOM 内保留 `[data-testid="citation-evidence-id"]`，非 `agent_report` 展示 `inputEvidenceIds` 与有界原始 JSON。
  3. 补全 `apps/web/test/CitationDrawer.test.ts`（`TC-CD01`–`TC-CD07`）。
- **验收命令**：
  ```bash
  pnpm --filter @anchor/web test test/CitationDrawer.test.ts test/report-reader.test.ts && pnpm --filter @anchor/web typecheck
  ```

---

### Wave 2（串行回归门禁）

#### `T4`：全仓门禁验证 + Playwright E2E 回归
- **指派角色**：`dev-lite`
- **前置依赖**：`T1`, `T2`, `T3` 均进入 `DONE`
- **实现要点**：
  1. 合并 Wave 1 改动后运行全仓类型检查、Lint、构建、单元测试与 Playwright E2E；
  2. 若 `e2e/workbench.spec.ts` 有因零空壳改造引发的旧断言漂移，按 `01-design.md` 最小化同步。
- **验收命令**：
  ```bash
  pnpm typecheck && pnpm lint && pnpm build && pnpm test && pnpm test:e2e
  ```

---

### Wave 3（真实环境验收）

#### `T5`：真实浏览器与模型端到端验收
- **指派角色**：`dev-pro`
- **前置依赖**：`T4` 进入 `DONE`
- **验收要点**：
  1. 本地启动 Anchor Bridge + Web，回放历史中文英文漂移报告（如茅台），确认 Language Gate 自动降级生效；
  2. 发起新中文大白话研究，确认「投研概览」全中文、零空壳卡片、`95% VaR` 白话准确、右侧目录 1:1 匹配；
  3. 打开量化风险 Citation Drawer，确认主区人话化、无重复截止时间、无后复权高价误导、箭头美化、展开「技术详情」可见 `ev_xxxx` 与原始 JSON。
