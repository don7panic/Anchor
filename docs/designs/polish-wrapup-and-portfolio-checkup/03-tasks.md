# P1 体验收尾 + 首页「我的持仓」一键「组合体检」任务拆解（03-tasks.md）

- **Feature Slug**: `polish-wrapup-and-portfolio-checkup`
- **Target Repo**: `Anchor` (`/Users/oolong/workspace/fintech/Anchor`)
- **Base Branch**: `main`
- **Spec Docs**:
  - `docs/designs/polish-wrapup-and-portfolio-checkup/01-design.md`
  - `docs/designs/polish-wrapup-and-portfolio-checkup/02-test-cases.md`

> **并发隔离说明**：Wave 1 内 `T1` / `T2` / `T3` / `T4` 涉及的源码与测试文件**严格互斥、零交集**，可通过 `git worktree add` 并发派单，结束后合入并清理 worktree；Wave 2 `T5` 统一在 `App.vue` 完成主控集成与集成测试回归。

---

## Wave 1（可全并发，零文件冲突）

### T1 — Bridge `quant_calc` 中文指标摘要安全投影（F3 后端）
- **Task ID**: `T1`
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-pro`
- **修改范围（独占）**:
  - `apps/bridge/src/server/evidence-view.ts`
  - `apps/bridge/test/evidence-view.test.ts`
- **核心交付**:
  1. 定义带词边界 `\b` 的 `QUANT_CALC_METRIC_RULES` 与静态只读枚举白名单 `ALLOWED_QUANT_CALC_METRIC_LABELS: ReadonlySet<string>`；禁止将 `metricLabel` 加入 `computeFields`。
  2. 导出 `inferQuantCalcMetricLabel(rawPayload: unknown): string | undefined`（支持白名单校验的幂等重投影，拒绝伪造字符串）。
  3. 在 `evidenceView()` 仅针对 `record.kind === "compute" && record.source === "quant:calc"` 守卫 `payload` 为非 null 普通对象后合并 `metricLabel`。
  4. 补齐 `TC-F3-01`、`TC-F3-02`、`TC-F3-02b` 单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/bridge typecheck
  pnpm --filter @anchor/bridge test -- test/evidence-view.test.ts
  pnpm exec biome check apps/bridge/src/server/evidence-view.ts apps/bridge/test/evidence-view.test.ts
  ```
- **状态**: `PENDING`

---

### T2 — 连续引用胶囊折叠组件与 Markdown/概览接入（F1）
- **Task ID**: `T2`
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-pro`
- **修改范围（独占）**:
  - `apps/web/src/components/CitationGroup.vue`（新增）
  - `apps/web/src/components/ReportReferences.vue`
  - `apps/web/src/components/ResearchMarkdown.vue`
  - `apps/web/test/citation-group.test.ts`（新增）
- **核心交付**:
  1. 新增 `CitationGroup.vue`（`< 4` 逐枚渲染，`>= 4` 默认渲染前 2 枚 + `+N 条来源` 折叠胶囊，原地展开/收起，透传 `testIdPrefix` 与 `select`）。
  2. `ReportReferences.vue` 行内模式接入 `CitationGroup`（`test-id-prefix="overview-reference"`）。
  3. `ResearchMarkdown.vue` 重构 `textWithCitations()` 混合 token 状态机（按原文顺序 `flushCluster()`，跨括号去重，不吞 `missing`/`pending`），同步更新 `splitLinkParts()` 与 `extractCleanCellText()`。
  4. 新增 `citation-group.test.ts` 覆盖 `TC-F1-01` ~ `TC-F1-09`。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/web typecheck
  pnpm --filter @anchor/web test -- test/citation-group.test.ts test/report-reader.test.ts test/research-report.test.ts test/research-foundation.test.ts
  pnpm exec biome check apps/web/src/components/CitationGroup.vue apps/web/src/components/ReportReferences.vue apps/web/src/components/ResearchMarkdown.vue apps/web/test/citation-group.test.ts
  ```
- **状态**: `PENDING`

---

### T3 — 投委会结论对齐 + 报告实际模型名 + Trace 抽屉 `quant_calc` 摘要（F2 + F3 前端）
- **Task ID**: `T3`
- **目标仓库**: `Anchor`
- **前置依赖**: 无（前端按 `rawPayload?.metricLabel` 安全读取，与 T1 接口已由设计定稿，不阻塞并发）
- **指派角色**: `dev-lite`
- **修改范围（独占）**:
  - `apps/web/src/components/ExecutiveVerdictCard.vue`
  - `apps/web/src/components/ReportReader.vue`
  - `apps/web/src/components/ConversationTurn.vue`
  - `apps/web/src/components/StageTimeline.vue`
  - `apps/web/test/report-reader.test.ts`
  - `apps/web/test/live-streaming-settings.test.ts`
- **核心交付**:
  1. `ExecutiveVerdictCard.vue`：顶部标签对齐（`items-start`）+ 协调指标字号/行高。
  2. `ReportReader.vue`：新增可选 `modelLabel?: string | null` prop，底部 footer 与打印头统一展示 `displayModelName`（缺省回退 `humanAgentName(agentId)`）。
  3. `ConversationTurn.vue`：透传 `reportModelLabel`（存在 `actualConfig.modelId` 时调用 `modelConfigLabel`）。
  4. `StageTimeline.vue`：`trace` 模式下通过 `evidenceId` 关联 `evidence.recorded.rawPayload.metricLabel`，展示 `计算核心财务与估值指标 · <metricLabel>`；非 Trace 合并分组保持不变。
  5. 补齐 `TC-F2-01` ~ `TC-F2-04`、`TC-F3-03`、`TC-F3-04` 单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/web typecheck
  pnpm --filter @anchor/web test -- test/report-reader.test.ts test/research-report.test.ts test/live-streaming-settings.test.ts
  pnpm exec biome check apps/web/src/components/ExecutiveVerdictCard.vue apps/web/src/components/ReportReader.vue apps/web/src/components/ConversationTurn.vue apps/web/src/components/StageTimeline.vue apps/web/test/report-reader.test.ts apps/web/test/live-streaming-settings.test.ts
  ```
- **状态**: `PENDING`

---

### T4 — 「跟随系统」主题 + `ChatComposer` 受控大白话 + 组合体检纯函数（F6 + F5 组件 + F8 工具）
- **Task ID**: `T4`
- **目标仓库**: `Anchor`
- **前置依赖**: 无
- **指派角色**: `dev-lite`
- **修改范围（独占）**:
  - `apps/web/src/composables/useAppearance.ts`
  - `apps/web/src/components/AppearanceSettings.vue`
  - `apps/web/src/components/ChatComposer.vue`
  - `apps/web/src/utils/portfolio-checkup.ts`（新增）
  - `apps/web/test/ux-wave3.test.ts`
  - `apps/web/test/portfolio-checkup.test.ts`（新增）
- **核心交付**:
  1. `useAppearance.ts`：支持 `"light" | "dark" | "system"`（首次默认 `"light"`）、监听 `prefers-color-scheme: dark`、watch 依赖 `[theme, systemDark, redUp]`、导出 `resetAppearance()` 清理监听与 watch。
  2. `AppearanceSettings.vue`：扩展 3 列网格新增 `data-testid="theme-system"`（「跟随系统」）。
  3. `ChatComposer.vue`：新增可选 `plainLanguage?: boolean` prop 与 `update:plainLanguage` emit（受控/非受控兼容）。
  4. 新增 `apps/web/src/utils/portfolio-checkup.ts` 导出 `buildPortfolioCheckupPrompt(portfolio)`（包含全部持仓明细、`sanitizeDisplayText` 清洗、空持仓返回 `""`）。
  5. 补齐 `TC-F6-01` ~ `TC-F6-03`、`TC-F8-01`、`TC-F8-05`（纯函数部分）单测。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/web typecheck
  pnpm --filter @anchor/web test -- test/ux-wave3.test.ts test/portfolio-checkup.test.ts
  pnpm exec biome check apps/web/src/composables/useAppearance.ts apps/web/src/components/AppearanceSettings.vue apps/web/src/components/ChatComposer.vue apps/web/src/utils/portfolio-checkup.ts apps/web/test/ux-wave3.test.ts apps/web/test/portfolio-checkup.test.ts
  ```
- **状态**: `PENDING`

---

## Wave 2（待 Wave 1 全部 DONE 后执行）

### T5 — `App.vue` 集成（干净首页 + 新手模板 + Toaster `isDark` + 目录高亮 + 一键组合体检 + 按引擎匹配 Catalog）
- **Task ID**: `T5`
- **目标仓库**: `Anchor`
- **前置依赖**: `T1`, `T2`, `T3`, `T4`
- **指派角色**: `dev-pro`
- **修改范围（独占）**:
  - `apps/web/src/App.vue`
  - `apps/web/test/conversation-ui.test.ts`
  - `apps/web/test/ux-mobile-craft.test.ts`
- **核心交付**:
  1. **F4 干净首页**：`initializeWorkbench()` 在有 Router 且非 `session` 路由时不调用 `readPersistedSessionId()`。
  2. **F5 首页模板**：保留 6 张卡片，替换 `[2][3]` 为 2 张零术语新手入口（`plainLanguage: true`），绑定 `v-model:plain-language="researchPlainLanguage"` 并在 `goHome()` / `handleCreateSession()` 成功后重置。
  3. **F6 Toaster 主题**：`<Toaster :theme="isDark ? 'dark' : 'light'" />`。
  4. **F7 目录高亮**：`resolveTocElement()` 优先限定最新一轮 `[data-turn-id]`、`updateActiveTocFromScroll()` 增加 24px 触底兜底与视口上 28% 动态阈值（140–260px）。
  5. **F8 一键组合体检**：在 `home-market-pulse` 有持仓时渲染 `data-testid="home-portfolio-checkup-btn"`，点击调用 `buildPortfolioCheckupPrompt()` + `handleCreateSession({ prompt, mode: "auto", agentId: selectedAgentId.value, skillId: "portfolio-review" })`（不含 `ticker`），引擎未就绪/提交中禁用并提示。
  6. **F2 Catalog 匹配**：`<ConversationTurn :catalog="turn.agentId === 'agy' ? agentModels.agy.catalog : turn.agentId === 'codex' ? agentModels.codex.catalog : catalog" />`。
  7. 补齐 `TC-F4-01/02`、`TC-F5-01~04`、`TC-F7-01/02`、`TC-F8-02~05` 集成单测，并执行全量单测回归。
- **验收命令**:
  ```bash
  pnpm --filter @anchor/bridge typecheck
  pnpm --filter @anchor/web typecheck
  pnpm --filter @anchor/bridge test -- test/evidence-view.test.ts
  pnpm --filter @anchor/web test
  pnpm exec biome check apps/bridge/src/server/evidence-view.ts apps/bridge/test/evidence-view.test.ts apps/web/src apps/web/test
  ```
- **状态**: `PENDING`

---

## 进度总览表

| Wave | Task ID | 目标仓库 | 前置依赖 | 指派角色 | 状态 |
|---|---|---|---|---|---|
| Wave 1 | `T1` | Anchor | 无 | `dev-pro` | `DONE` |
| Wave 1 | `T2` | Anchor | 无 | `dev-pro` | `DONE` |
| Wave 1 | `T3` | Anchor | 无 | `dev-lite` | `DONE` |
| Wave 1 | `T4` | Anchor | 无 | `dev-lite` | `DONE` |
| Wave 2 | `T5` | Anchor | `T1`, `T2`, `T3`, `T4` | `dev-pro` | `DONE` |
