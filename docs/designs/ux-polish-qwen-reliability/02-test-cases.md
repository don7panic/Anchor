# 测试用例与验收清单 (`ux-polish-qwen-reliability`)

## 1. 需求组 A（P0 止血）

### TC-A1: `quant_*` 连续失败熔断与参数容错（Unit）
- **文件**：`apps/bridge/tests/quant-circuit-breaker.test.ts`（或扩展 `compute-tools.test.ts` & `mcp-server.test.ts`）
- **场景**：
  1. 同一 run 内连续调用 `quant_risk` 失败 2 次：返回原始错误 + 单行 `example`，未触发 `CIRCUIT_OPEN`。
  2. 第 3 次连续失败：返回 `code: "CIRCUIT_OPEN"`、`consecutiveFailures: 3` 与非重试 `guidance`。
  3. 第 4 次调用同一 `quant_risk`（即便传入合法参数）：直接短路返回 `CIRCUIT_OPEN`，不执行底层计算。
  4. 另一工具（如 `quant_calc`）在同一 run 内仍可正常执行（计数器按 `toolName` 隔离）。
  5. 若第 1 次失败、第 2 次成功，计数器归零；后续再失败 2 次不触发熔断。
  6. 参数容错：`quant_series` 传入 `evidenceIds: ["ev_1", "ev_2"]` 或 `series: [{ label: "AAPL", evidenceId: "ev_1" }]` 可正常归一化并执行；`quant_risk` 传入 `asset: { evidenceId: "ev_1" }` 正常归一化执行。

### TC-A2: `ClarificationCard` 预设选项激活提交（Unit / Component）
- **文件**：`apps/web/tests/ClarificationCard.test.ts`
- **场景**：
  1. 正常预设选项（`custom: false`）：点击 `AAPL` 后 `clarification-submit-btn` 立即启用并可提交。
  2. 模型误标全部选项为 `custom: true`（如 `[{ id: "aapl", label: "AAPL", custom: true }, { id: "msft", label: "MSFT", custom: true }]`）：点击 `AAPL` 后无需打字，`clarification-submit-btn` 立即启用并可提交。
  3. 真正的“其他/自定义”选项（存在其他 `custom: false` 选项且当前选项 `custom: true` 且标签含“其他/自定义”）：点击后未输入文字时禁用按钮并显示输入提示，输入非空文本后立即启用。

### TC-A3: `MetricTooltip` 点击与悬停稳定性（Component）
- **文件**：`apps/web/tests/MetricTooltip.test.ts`
- **场景**：
  1. `mouseenter` 后浮层渲染至 `document.body`（Teleport）且可见。
  2. `mouseenter` 后紧接着 `click` 触发按钮：浮层保持打开（进入 pinned 状态），不被错误关闭。
  3. `pinned` 状态下 `mouseleave` 不关闭；再次 `click` 或按 `Escape` 或点击外部关闭。
  4. 同一时刻最多打开一个 `MetricTooltip`（点击另一个会关闭前一个）。

### TC-A4: 底部悬浮追问栏防穿帮（Visual / Component）
- **场景**：`followup-composer-dock` 包含 `bg-gradient-to-t from-background` 全宽渐隐背景层，滚动容器底部留白充足，长研报滚动到底部时追问栏下方无正文穿帮。

### TC-A5: `CitationDrawer` 中文科目映射（Unit + Component）
- **文件**：`apps/bridge/tests/evidence-view.test.ts`、`apps/web/tests/CitationDrawer.test.ts`
- **场景**：
  1. `evidenceView` 保留 `longport:financial_report_latest` 的 `indicator_name`、`name`、`code`、`unit`、`report_date`，不再被剥离。
  2. `CitationDrawer` 渲染 Longbridge 财报时显示真实中文科目名（如“营业收入”“净利润”），不回退 `"财务指标 1"`。
  3. `CitationDrawer` 渲染 Yahoo `modules.defaultKeyStatistics.enterpriseValue` 时显示 `"企业价值"` 而非原始路径。
  4. `CitationDrawer` 渲染 FRED `macro:series` 时将 `periods[]` 折叠展示为 `"最新观测值"` / `"最新观测日期"` / `"样本区间"`，不暴露 `periods[0].observationAt`。

### TC-A6: 状态点与涨跌色解耦 + 持仓口径（Component）
- **场景**：
  1. `SidebarNav` 中 `COMPLETED` 会话点不使用 `emerald`/`green`，`FAILED` 不使用 `red`/`destructive`。
  2. `App.vue`「我的持仓」区域无状态圆点，且明确显示 `持仓盈亏` 口径标签。

---

## 2. 需求组 B（P1 去工程化、主题统一与专题卡片）

### TC-B7: 主题色调与动效 Token
- **场景**：浅色/深色主题切换无闪烁，所有数字与卡片边框符合 `--ease-mercury` 与 `tabular-nums` 规范；`pnpm --filter @anchor/web build` 零样式错误。

### TC-B8: 去工程化与 Prompt 零泄漏（Unit + Component）
- **文件**：`apps/bridge/tests/prompts.test.ts`、`apps/web/tests/ResearchMarkdown.test.ts`、`apps/web/tests/ReportReader.test.ts`、`apps/web/tests/TickerHeader.test.ts`
- **场景**：
  1. 开启「大白话」提交研究：发送给后端的 `prompt` 不含大白话拼接尾注，仅携带 `plainLanguage: true`；后端 `buildMainSystemPrompt({ plainLanguage: true })` 注入系统指令；前端用户气泡展示轻量 `大白话` 标签；历史旧记录展示时自动剥离旧版尾注。
  2. `PLAN_MODE_GUIDANCE` 与 `CLARIFICATION_DISCIPLINE` 包含“跟随用户语言”与“禁止暴露底层 MCP 工具名/JSON 路径”约束。
  3. `modelConfigLabel` 清洗 `ZDR`、`DimAgent` 等内部标签，主按钮不截断；切换引擎 Tab 不误改当前已选 `selectedAgentId`。
  4. `extractQuickSummary` 不输出裸露 `**`；`ResearchMarkdown` 清除 `上涨 0.71% 。` 多余空格并正确归一化 `<ev_a1b2c3d4>`；历史 `COMPLETED` 报告隐藏 `"实时流已连接"`；顶栏引用计数不重复；Plan 卡片隐藏 HTML/MD/PDF 导出按钮。
  5. `TickerHeader` 传入 `^GSPC`（仅有 history 或有 quote）时，展示指数点位/区间涨跌/52周区间，不显示 `"报价未覆盖"`、`"市值"` 或 `"市盈率"`。

### TC-B9: Qwen 专题卡片契约打通（Unit）
- **文件**：`apps/bridge/tests/final-report.test.ts`、`apps/bridge/tests/research-overview.test.ts`
- **场景**：
  1. `<anchor-overview>` 内含 `` ```json ... ``` `` 围栏时 `extractResearchOverview` 成功解析。
  2. `validatedOverview` 收到合法 `verdict` + 含 1 条非法 metric 的 `analyses` + 缺少 `bearCase` 的 `debate`：
     - 保留合法的 `verdict`；
     - 保留 `analyses` 并仅裁剪非法 metric；
     - 补全 `debate.bearCase = []` 并保留合法 `bullCase`；
     - **绝不**因单条非法字段清空整个 `researchOverview`。
  3. 仅含未审计或 `data_gap` 引用的非法模块仍被严格剔除（守住 `AGENTS.md` §1.6 安全红线）。

### TC-B10: 布局与微交互修复（Component / E2E）
- **场景**：
  1. `>=1280px` 宽屏下 `ResearchContext` 渲染为流内独立右列，不遮挡 `ReportReader` 顶栏 `PDF`/`Trace` 按钮。
  2. 侧栏折叠态渲染 Icon Rail（Anchor Logo + `+` + `⌘K` + 设置齿轮）；按标的分组隐藏卡片内重复 Ticker；`WatchlistPanel` 悬停/选中态现价可见。
  3. `PriceChart` 在 `1M`/`3M` 周期下 X 轴格式化为 `MM/DD`，无重复 `26/12` 刻度。
  4. `ChatComposer` 开启「先出计划」不产生重复芯片；`SettingsPage` 徽标带 `whitespace-nowrap`；`AppearanceSettings` 无重复 Switch 控件。

---

## 3. 需求组 C（SEC EDGAR 免费财报兜底）

### TC-C11: `sec-edgar.ts` 与 `sec_statements`（Mock Fetch Unit）
- **文件**：`apps/bridge/tests/sec-edgar.test.ts`
- **场景**：
  1. **正常路径**：Mock `company_tickers.json`（`AAPL` → `0000320193`）与 `CIK0000320193.json`（多期 10-K/10-Q US-GAAP 事实），验证 `fetchSecStatements` 返回最多 3 期有序财报、精确 `accession`/`form`/`filed`/`periodEnd`/`currency`，且正确计算 `freeCashFlow = CFO - abs(capex)`，缺失科目返回 `null`（不填 0）。
  2. **安全与限频**：验证请求头携带合规 `User-Agent`，`redirect: "error"`，连续请求遵守最小间隔限流。
  3. **网络不通优雅降级**：Mock `fetch` 抛出 `SSL_ERROR_SYSCALL` / `ECONNRESET` / `AbortError` 或返回 HTTP 403/429，验证抛出 `DataSourceError`（`source: "sec:edgar"`）；通过 MCP `CallToolRequestSchema` 调用 `sec_statements` 时自动写入 `data_gap` 证据，不抛出未捕获异常。
  4. **白名单投影**：`evidenceView` 对 `sec:statements` 仅投影白名单字段并校验合法 HTTPS `data.sec.gov` URL，剥离未知字段。

---

## 4. 全局提交前门禁
1. `pnpm typecheck`
2. `pnpm lint`
3. `pnpm test`
4. `pnpm --filter @anchor/bridge test:coverage`（核心安全与数据模块分支覆盖率 >= 85%）
5. `pnpm build`
6. `pnpm test:e2e`（涉及前端交互改动时全量通过）
