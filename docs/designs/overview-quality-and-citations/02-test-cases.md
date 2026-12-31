# 投研概览质量与引用核验人话化 — 测试用例规格 (`02-test-cases.md`)

- **关联设计**: [01-design.md](./01-design.md)
- **验收门禁**: `pnpm typecheck`、`pnpm build`、`pnpm lint`、`pnpm test`、`pnpm test:e2e`

---

## 1. 后端单元测试

### 1.1 Prompt 契约测试 (`apps/bridge/test/prompts.test.ts`)

| ID | 测试场景 | 预期结果 |
|---|---|---|
| `TC-P01` | `OVERVIEW_CONTRACT` 语言一致性锚定与中文示例 | 包含 `Simplified Chinese` / 语言匹配要求，且包含中文合法 JSON 示例（英文 key/枚举 + 中文自然语言）。 |
| `TC-P02` | `AUTO_OVERVIEW_REQUIREMENT` 精炼语言约束 | 包含自然语言字段与用户语言一致的指令，且 `run-manager.test.ts` 既有 5 处引用断言全部通过。 |
| `TC-P03` | `PLAIN_LANGUAGE_GUIDANCE` 延伸至概览与 VaR 防口胡 | 明确要求 `<anchor-overview>` 自然语言字段采用通俗大白话，并包含 `95% VaR` 精确白话定义（95% 正常交易日单日最大预计亏损不超过 X%，严禁误述为“95% 概率亏钱”）。 |

### 1.2 确定性 Language Gate 测试 (`apps/bridge/test/research-overview.test.ts`)

| ID | 测试场景 | 输入特征 | 预期结果 |
|---|---|---|---|
| `TC-LG01` | **英文会话完全放行** | 英文 `bundle.markdown` + 全英文 4 模块 `overview`（含既有全部测试夹具） | 原样保留全部 4 模块，零拦截。 |
| `TC-LG02` | **中文正文 + 整块英文漂移概览** | 中文 `bundle.markdown`（CJK >= 30）+ 4 个模块全为英文自然语言 | 4 个模块全部被剪裁，`validatedOverview()` 返回 `undefined`（前端回退中文 Markdown）。 |
| `TC-LG03` | **中文正文 + 部分模块英文漂移（模块级优雅剪裁）** | 中文 `bundle.markdown` + `verdict` 为中文、`analyses[0]` 为英文、`analyses[1]` 为中文、`debate` 为英文、`riskExecution` 为中文 | 仅保留中文 `verdict`、中文 `analyses[1]`、中文 `riskExecution`；英文漂移的 `analyses[0]` 与 `debate` 被精准剔除。 |
| `TC-LG04` | **中英混排金融术语防误杀** | 中文 `bundle.markdown` + 含大量金融缩写（`AAPL`、`600519.SS`、`PE 28x`、`ROE 30%`、`DCF`、`95% VaR`、`RSI_14`、`USD`）的中文概览 | 全部模块正常放行，不被误判为英文漂移。 |
| `TC-LG05` | **极短文本不误杀** | 中文 `bundle.markdown` + 极短 `summary: "AAPL PE 28x"`（清洗后有效字母+CJK < 12） | 放行，不误杀。 |
| `TC-LG06` | **整段英文夹杂极少中文词仍被拦截** | 中文 `bundle.markdown` + `"Maintain hold rating given stretched valuation and macro headwinds（风险）."` | `cjk / total < 0.15 && latin / total >= 0.60`，判定为英文漂移并拦截。 |
| `TC-LG07` | **历史快照通过 `reportView()` 自动兜底** | 已落盘的中文 Markdown + 英文漂移 `researchOverview` 经过 `reportView(bundle)` | `reportView()` 输出的 `researchOverview` 为 `undefined`，历史脏数据无需迁移脚本即自动修复。 |
| `TC-LG08` | **剪裁后仅剩空数组壳模块返回 `undefined`** | 中文 `bundle.markdown` + 英文漂移 `verdict` + 合法空数组 `debate: { bullCase: [], bearCase: [] }` + `riskExecution: { scenarios: [] }` | Language Gate 剪裁 `verdict` 后检测到剩余模块无任何实质内容，直接返回 `undefined`（不返回空壳概览）。 |

---

## 2. 前端单元测试

### 2.1 零空壳卡片与目录联动 (`apps/web/test/research-report.test.ts`)

| ID | 测试场景 | 预期结果 |
|---|---|---|
| `TC-UI01` | `AnalystsOverview` 仅 1 维覆盖且无专家任务 | 仅渲染 1 张维度卡片（`grid-cols-1`），不渲染未覆盖维度的空壳 `<article>`；底部 `data-testid="analysts-uncovered-note"` 显示「未覆盖维度：技术面、新闻与事件、市场情绪」；不渲染 `analyst-specialist-coverage`；头部保留 `1 / 4 维已覆盖`。 |
| `TC-UI02` | `AnalystsOverview` 0 维覆盖且无专家任务 | `ReportReader` 不渲染 `analysts-overview` 区块（`view.hasAnalysts === false`）。 |
| `TC-UI03` | `AnalystsOverview` 4 维全覆盖且有专家任务 | 渲染 4 张维度卡片，不渲染未覆盖脚注，渲染 `analyst-specialist-coverage` 显示专家状态。 |
| `TC-UI04` | `RiskExecutionPanel` 仅 1 个情景视角且无风险计算/无规则 | 仅渲染该 1 个情景卡（不渲染其他 2 个空视角卡）；不渲染 `historical-risk` 与 `execution-rules` 空壳。 |
| `TC-UI05` | `RiskExecutionPanel` 3 个视角均为空，但有历史风险计算与执行守则 | 不渲染 3 列情景卡片区与情景提示语，仅展示 `historical-risk` 与 `execution-rules`。 |
| `TC-UI06` | `RiskExecutionPanel` 整块无数据 | `ReportReader` 不渲染 `risk-execution-panel`（`view.hasRisk === false`）。 |
| `TC-UI07` | `ExecutiveVerdictCard` 仅提供 `summary`（无 `rating`/`positionPct`/`confidence`/`theses`/`risks`/`thesisKillers`） | 渲染结论摘要，不渲染「未覆盖」占位项或空子栏；当 `verdict` 缺失时整块隐藏（`view.hasVerdict === false`）。 |
| `TC-UI08` | `BullBearDebate` 仅提供看空论据（无看多/无交锋/无综合判断） | 仅渲染 `bear-case` 单列卡片，不渲染 `bull-case`、`debate-contention`、`debate-synthesis` 空壳；当 `debate` 缺失时整块隐藏（`view.hasDebate === false`）。 |
| `TC-UI09` | `reportToc` 目录联动（通过 `researchReportView` 标志验证） | 仅包含实际渲染的模块目录项（例如仅有 `verdict` 与 `analysts` 时，目录不含 `section-debate` 与 `section-risk`）。 |
| `TC-UI10` | `view.structured` 严密不变量测试（含 `specialists` 非空与纯 `riskMetricRefs`） | 当 `verdict`/`analyses`/`debate` 均空且仅 `specialists` 非空时，`hasAnalysts === false`、`structured === false`；当仅含 `riskMetricRefs` 而无有效情景/规则/风险计算时，`hasRisk === false`、`structured === false`（守住 `AR-08`），确保 `structured === (hasVerdict \|\| hasAnalysts \|\| hasDebate \|\| hasRisk)` 恒成立。 |

### 2.2 Citation Drawer 人话化 (`apps/web/test/CitationDrawer.test.ts`)

| ID | 测试场景 | 预期结果 |
|---|---|---|
| `TC-CD01` | `quant:risk` 工程字段全部中文映射 | `max_drawdown.peak` → `回撤高点日期`、`max_drawdown.trough` → `回撤低点日期`、`max_drawdown.recovered` → `回撤修复日期`、`returns` → `收益率样本数`、`sortino` → `索提诺比率`、`calmar` → `卡玛比率`；`citation-values` 中不出现原始英文字段名。 |
| `TC-CD02` | `Computed Risk Metrics ... from ev_xxxx` 工程摘要过滤 | 不渲染 `citation-summary` 区块，用户界面主区不泄露 `Computed ... from ev_xxxx`。 |
| `TC-CD03` | 消除重复 `数据截止时间` | 当 `rawPayload` 也包含 `asOf` 时，顶部元信息卡片显示一次 `数据截止时间`，`citation-values` 中不再出现重复的 `数据截止时间` 行；同时保留 `[data-testid="citation-as-of"]` 的 `sr-only` 原始 ISO 文本。 |
| `TC-CD04` | 后复权 `last_close` 隔离与明确标注 | 当 `quant:risk` 的 `rawPayload.priceInputs[0].priceBasis === "split_dividend_adjusted"` 且 `last_close: 10771.73` 时，主 `citation-values` 中不出现 `last_close` / `10,771.73`；`citation-technical-details` 折叠区内展示「后复权计算基准价（非当前市价）」与 `10,771.73`。 |
| `TC-CD05` | `ev_xxxx` 编号与原始 JSON 收纳进默认折叠的「技术详情」 | 顶部 badge 行不再暴露 `ev_xxxx`；`<details data-testid="citation-technical-details">` 默认无 `open` 属性；`[data-testid="citation-evidence-id"]` 始终挂载在 DOM 内且文本等于 `ev_xxxxxxxx`；展开后可见 `inputEvidenceIds` 与格式化 JSON。 |
| `TC-CD06` | `windows[]` 区间收益人话折叠 | `quant:risk` 的 `windows: [{ window: "1 month", from: "2026-11-19", return_pct: 4.5 }]` 不泄露 `windows[0].window` / `windows[0].return_pct`，而是展示为「近1月收益率：4.5%」。 |
| `TC-CD07` | `kind: "agent_report"` 技术详情默认收起且 `citation-evidence-id` 留在 DOM | 传入专家报告证据时，`<details data-testid="citation-technical-details">` 同样渲染且默认无 `open` 属性，内部 `[data-testid="citation-evidence-id"]` 留在 DOM 中且等于 `ev_xxxxxxxx`，但不渲染原始 JSON `<pre>` 块；同时验证 `macro:series` 载荷内 `source: "FRED"` 不被误去重。 |

---

## 3. 端到端与真实环境验证

### 3.1 自动化门禁命令
1. `pnpm typecheck`（全包零错误）
2. `pnpm lint`（Biome 零告警）
3. `pnpm test`（Bridge + Web 全部单元测试通过）
4. `pnpm build`（全包构建成功）
5. `pnpm test:e2e`（`e2e/workbench.spec.ts` 全量通过，重点关注 Citation Drawer `ev_xxxx`、`asOf`、四维覆盖角标、`report-toc-inline` 回归）

### 3.2 真实浏览器实地验证（交付前抽查）
- 打开已有中文历史研究报告（如贵州茅台 `600519.SS`）：
  1. 确认英文漂移的历史概览已被服务端 Language Gate 安全降级，不再出现满屏英文概览；
  2. 新发起一轮中文大白话研究，确认「投研概览」全中文、无空壳卡片、右侧目录与实际模块 1:1 匹配；
  3. 点击量化风险引用徽标打开 Citation Drawer，确认主区无原始工程字段名、无 `Computed ... from ev_xxxx`、无重复 `数据截止时间`、无后复权高价误导、箭头已美化，展开「技术详情」可查 `ev_xxxx` 与原始 JSON。
