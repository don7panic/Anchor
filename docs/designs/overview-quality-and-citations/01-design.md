# 投研概览质量与引用核验人话化 — 技术设计文档 (`01-design.md`)

- **Feature Slug**: `overview-quality-and-citations`
- **目标仓库**: `Anchor` (`/Users/oolong/workspace/fintech/Anchor`)
- **架构约束**: 严格遵守 `Anchor/AGENTS.md`（单向包依赖、单温会话、引用审计不变量、前端纯 Composition API 无 Pinia、XSS 清洗、零新增外部依赖）

---

## 1. 背景与目标

基于三视角深度体验报告的 P0 发现，当前研报「投研概览」与「引用核验抽屉」存在四类系统性体验缺陷：

1. **生产层英文漂移与风控指标口胡**：`OVERVIEW_CONTRACT` 为纯英文且缺少语言与风格锚定，导致双语模型在中文大白话提问下将整个 `<anchor-overview>` 输出为英文；`PLAIN_LANGUAGE_GUIDANCE` 未延伸至概览 JSON 且未锁定 `95% VaR` 等风控指标的精确白话口径。
2. **服务端缺少确定性语言门禁**：当模型发生语言漂移时，`validatedOverview()` 仅校验 Schema 与引用，直接放行整屏英文概览给中文用户。
3. **前端概览空壳卡片泛滥且目录脱节**：`AnalystsOverview` 固定 4 格、`RiskExecutionPanel` 固定 3 格、`ExecutiveVerdictCard` / `BullBearDebate` 缺数据时均渲染「未覆盖 / 未提供」空壳占位，右侧 `reportToc` 硬编码全部 4 项导致目录与实际有效内容割裂。
4. **Citation Drawer 工程味过重且后复权价吓退新手**：`quant:risk` 暴露原始字段名（`max_drawdown.peak`、`returns`、`last_close`）、工程摘要（`Computed Risk Metrics ... from ev_xxxx`）、重复的 `数据截止时间`、原生未美化 `▼` 箭头，以及未标注口径的后复权价（如茅台 `last_close: 10,771.73` 对比当前市价 `1,568`）。

本设计通过「**生产层锚定 → 服务端确定性门禁 → 前端零空壳与目录联动 → Citation Drawer 人话化**」四层联动，系统性根治上述问题。

---

## 2. 模块一：生产层 Prompt 语言与大白话口径锚定

### 2.1 `apps/bridge/src/acp/final-report.ts`

1. **`AUTO_OVERVIEW_REQUIREMENT`（L130–131）**：
   - 保持单段精炼（同时注入 `OVERVIEW_CONTRACT` 与 `run-manager.ts:2094` 的 `## Required Final Output`），补充一句语言对齐核心要求：
     > `Match the user's language in every natural-language field (for example, write all summaries, claims, assumptions, and rules in Simplified Chinese when the user asks in Chinese), while keeping JSON keys, enum values, tickers, and provider metric labels exact.`
   - **测试兼容性**：`apps/bridge/test/run-manager.test.ts`（L710、L712、L855、L1933、L2010）均通过 `import { AUTO_OVERVIEW_REQUIREMENT }` 做引用断言，修改常量内容不会破坏断言结构。

2. **`OVERVIEW_CONTRACT`（L133–148）**：
   - 新增 **Language & Style Anchoring** 段落：
     - 明确要求 JSON 中所有面向用户的自然语言字段（`verdict.summary`、`verdict.theses[].text`、`verdict.risks[].text`、`verdict.thesisKillers[].text`、`analyses[].summary`、`debate.bullCase[].text`、`debate.bearCase[].text`、`debate.contentionPoints[].text`、`debate.synthesis.text`、`riskExecution.scenarios[].assumptions`、`riskExecution.rules[].text`）**必须与用户提问及 `<anchor-final>` 正文保持同一语言**（中文提问必须使用自然简体中文，严禁输出整段英文）。
     - 明确区分**必须保持原样的机器字段**（JSON key、枚举值 `buy|hold|avoid|neutral` / `fundamentals|technical|news|sentiment` / `bullish|neutral|bearish` / `aggressive|balanced|conservative`、标的 ticker、`metrics[].label` 原始 provider key、`metrics[].unit`、`ev_<8hex>`）与**自然语言字段**。
     - 给出一条简短的**中文合法示例**（展示中文自然语言 + 英文枚举/key 的正确混排形态），防止双语模型受纯英文模板诱导漂移：
       ```json
       {"version":1,"verdict":{"rating":"hold","summary":"估值处于历史中枢附近，建议观望等待业绩兑现。","evidenceIds":["ev_aaaa1111"]},"debate":{"bullCase":[],"bearCase":[]},"riskExecution":{"scenarios":[]}}
       ```

### 2.2 `apps/bridge/src/agents/prompts.ts`

- **`PLAIN_LANGUAGE_GUIDANCE`（L50–55）**增强：
  1. **延伸至概览字段**：明确要求开启大白话模式时，不仅 `<anchor-final>` 正文，`<anchor-overview>` JSON 中所有自然语言字段（结论摘要、核心逻辑、风险、失效条件、各维度总结、多空论据、情景假设、执行守则）也必须使用通俗易懂的日常中文/目标语言表达，避免堆砌未解释的金融缩写。
  2. **核心风控指标精确白话口径（防口胡）**：
     - **`95% 单日 VaR (var_95_1d_pct)`**：必须准确表述为“在 95% 的正常交易日里，单日最大预计亏损不超过 X%（剩下约 5% 的极端下跌日可能跌得更深）”；**严禁**误述为“有 95% 的概率会亏钱”或“最多只会亏 X%”。
     - **`95% 单日预期损失 / Expected Shortfall (shortfall_95_1d_pct)`**：准确表述为“当真的遇到那 5% 最糟糕的极端大跌日时，平均单日可能跌去约 X%”。
     - **`最大回撤 (max_drawdown.depth_pct)`**：准确表述为“统计期内从最高点跌到后续最低点的最大账面跌幅（最坏情况下可能承受的浮亏）”。
     - **`年化波动率 (volatility_pct)`**：准确表述为“价格上下震荡的剧烈程度（数值越高走势越颠簸）”。

---

## 3. 模块二：服务端确定性 Language Gate

### 3.1 架构决策：落点在 `validatedOverview()`

- **落点**：`apps/bridge/src/server/research-overview.ts` 的 `validatedOverview(value, bundle)`（L185）。
- **为何不在 `run-manager.ts` 做二次 LLM 纠偏**：
  1. 遵守 `AGENTS.md §1.4`（单温会话，不引入多 Stage 状态机）；
  2. 避免额外 15–30s 延迟与模型额度损耗；
  3. `validatedOverview()` 同时被 `run-manager.ts:2306`（保存快照前）与 `evidence-view.ts:1698`（`reportView()` 每次出 Bridge 投影）调用，因此能**零延迟、100% 确定性地拦截新报告并自动兜底历史已落盘的英文漂移快照**。

### 3.2 语言检测与漂移判定算法

新增纯函数辅助模块（位于 `apps/bridge/src/server/research-overview.ts` 内部，零外部依赖）：

#### Step 1：预处理清洗 `stripNonNaturalTokens(text: string): string`
依次移除以下非自然语言噪声，避免 URL、代码、证据编号与金融缩写扭曲字符占比：
1. Markdown 围栏代码块 ```` ```[\s\S]*?``` ```` 与行内代码 `` `[^`]*` ``；
2. 证据引用 `[ev_[0-9a-f]{8}(?:,\s*ev_[0-9a-f]{8})*]` 与独立 `ev_[0-9a-f]{8}`；
3. URL（`https?://\S+`）；
4. 标的 ticker 形态（如 `600519.SS`、`0700.HK`、`BTC-USDT`、`^VIX`、`^GSPC`，正则 `/(?:\b\d{4,6}\.(?:SS|SZ|HK)\b|\b[A-Z]{2,5}-(?:USD|USDT)\b|\^[A-Z0-9]+\b)/g`）；
5. **显式金融/货币缩写白名单**（精确词边界大小写不敏感或全大写匹配，避免泛化 `/\b[A-Z]{2,6}\b/g` 误剥离 `HOLD`、`BUY`、`RISK`、`STRONG` 等普通全大写英文词）：
   `PE`、`PB`、`PS`、`PEG`、`ROE`、`ROA`、`ROIC`、`DCF`、`WACC`、`EBITDA`、`EBIT`、`EPS`、`FCF`、`FCFF`、`TTM`、`YOY`、`QOQ`、`MOM`、`RSI`、`MACD`、`EMA`、`SMA`、`MA`、`VAR`、`ES`、`USD`、`CNY`、`RMB`、`HKD`、`EUR`、`JPY`、`GBP`、`USDT`、`USDC`、`BTC`、`ETH`、`SEC`、`FRED`、`BLS`、`GDP`、`CPI`、`PCE`、`PPI`、`VIX`、`ETF`、`IPO`、`AI`、`YTD`、`FY`、`GAAP`。

#### Step 2：字符计数 `countScriptChars(cleaned: string)`
- `cjk`: 匹配 `/[\u4e00-\u9fff\u3400-\u4dbf]/g` 的数量（常用及扩展 A 汉字）；
- `latin`: 匹配 `/[A-Za-z]/g` 的数量；
- `total = cjk + latin`。

#### Step 3：判断会话正文是否为中文主导 `isChineseDominantMarkdown(markdown: string): boolean`
- 对 `bundle.markdown` 执行 Step 1 + Step 2；
- 判定条件：`cjk >= 15 && total > 0 && cjk / total >= 0.30`。
- **设计保证**：
  - 纯英文或无中文研报（包含 `research-overview.test.ts` 全部现有夹具如 `"Report [ev_aaaa1111] ..."`）`cjk === 0`，直接返回 `false`，**100% 放行英文会话**；
  - 正常中文金融研报（即便含大量 ticker、指标表、英文公司名）通常 `cjk >= 50` 且 `cjk / total >= 0.50`，稳定触发中文门禁。

#### Step 4：模块级英文漂移判定 `isEnglishDriftedText(texts: readonly string[]): boolean`
将单个模块内的所有自然语言字符串用空格拼接后执行 Step 1 + Step 2：
- 若 `total < 12`（极短文本，如 `"AAPL PE 28x"` 清洗后几乎为空），返回 `false`（**宁可放行短标签也不误杀**）；
- 判定为英文漂移的条件：
  `latin >= 12 && cjk / total < 0.15 && latin / total >= 0.60`
- **边界校准验证**：
  - 英文漂移：`summary: "Strong revenue growth with elevated valuation multiples; wait for pullback."` → `cjk = 0, latin = 62, total = 62` → `0 < 0.15 && 1.0 >= 0.60` → **拦截**；
  - 轻微夹杂英文词的正常中文：`"AAPL 当前 PE 约 28x，ROE 保持高位，短期回调风险可控。"` → 清洗后 `AAPL/PE/ROE` 被剥离，`cjk = 21, latin = 1` → `cjk/total = 0.95` → **放行**；
  - 含英文公司名与术语的正常中文：`"Apple Services 增速放缓，但 Free Cash Flow 依然强劲。"` → `cjk = 11, latin = 26, total = 37` → `cjk/total = 0.297 >= 0.15` → **放行**；
  - 夹杂 1 个中文标点/词的整段英文：`"Maintain hold rating given stretched valuation and macro headwinds（风险）."` → `cjk = 2, latin = 58, total = 60` → `cjk/total = 0.033 < 0.15 && 0.967 >= 0.60` → **拦截**。

#### Step 5：在 `validatedOverview()` 中的剪裁策略
当 `isChineseDominantMarkdown(bundle.markdown)` 为 `true` 时，对通过 Zod 与引用审计的 4 个模块分别执行 Language Gate：
1. **`verdict`**：聚合 `[verdict.summary, ...theses.map(t=>t.text), ...risks.map(r=>r.text), ...thesisKillers.map(k=>k.text)]`。若 `isEnglishDriftedText` 为 `true`，丢弃 `result.verdict`（`keptModules--`）。
2. **`analyses`**：逐维度检查（聚合 `[item.summary]`），英文漂移的维度条目被剔除；若所有维度均被剔除，则不保留 `result.analyses`（`keptModules--`）。
3. **`debate`**：聚合 `[...bullCase, ...bearCase, ...contentionPoints, synthesis]` 的 `text`。若 `isEnglishDriftedText` 为 `true`，丢弃 `result.debate`（`keptModules--`）。
4. **`riskExecution`**：聚合 `[...scenarios.map(s=>s.assumptions), ...rules.map(r=>r.text)]`。若非空且 `isEnglishDriftedText` 为 `true`，剔除漂移的 `scenarios` 与 `rules`；若剔除后该模块不再有任何有效内容（无情景、无规则且无有效 `riskMetricRefs`），则丢弃 `result.riskExecution`（`keptModules--`）。
5. **整块与空壳兜底**：
   - 沿用 `validatedOverview()` 既有逻辑 `if (requestedModules > 0 && keptModules === 0) return undefined;`；
   - **额外实质内容校验**：若 Language Gate 触发了任意剪裁（`prunedByLanguageGate === true`），则进一步检查 `result` 剩余模块是否包含任何实质内容：
     - `result.verdict !== undefined`
     - 或 `(result.analyses?.length ?? 0) > 0`
     - 或 `result.debate` 至少包含一条 `bullCase` / `bearCase` / `contentionPoints` 或 `synthesis`
     - 或 `result.riskExecution` 至少包含一条 `scenarios` / `rules` 或有效 `riskMetricRefs`
   - 若剪裁后仅剩合法空数组壳模块（如 `debate: { bullCase: [], bearCase: [] }`、`riskExecution: { scenarios: [] }`）而无任何实质内容，直接返回 `undefined`，确保前端无缝回退中文 Markdown 正文。

---

## 4. 模块三：前端渲染层（数据驱动零空壳卡片 + 目录联动）

### 4.1 `apps/web/src/components/AnalystsOverview.vue`
1. **过滤有效维度**：
   - `coveredDimensions = computed(() => props.dimensions.filter((item) => item.analysis !== undefined))`
   - `uncoveredDimensions = computed(() => props.dimensions.filter((item) => item.analysis === undefined))`
   - 保留头部标题「四维分析」与角标 `{{ coveredDimensions.length }} / 4 维已覆盖`（兼容 `e2e/workbench.spec.ts:776`）。
2. **动态网格列数**：
   - `coveredDimensions.length === 1` → `grid-cols-1`
   - `coveredDimensions.length === 2` → `sm:grid-cols-2`
   - `coveredDimensions.length === 3` → `sm:grid-cols-2 lg:grid-cols-3`
   - `coveredDimensions.length >= 4` → `sm:grid-cols-2`
3. **未覆盖维度脚注**：
   - 仅当 `uncoveredDimensions.length > 0` 时，在网格底部渲染一行极淡脚注（`data-testid="analysts-uncovered-note"`）：
     `未覆盖维度：{{ uncoveredDimensions.map((d) => d.label).join("、") }}`
   - 不再渲染未覆盖维度的空壳 `<article>` 卡片。
4. **专家委派条**：
   - 将 `<div data-testid="analyst-specialist-coverage">` 改为 `v-if="specialists.length > 0"`，彻底隐藏「未记录专家委派任务」空条。
5. **顺带修复 `metricLabels` 缺漏**：
   - 在 `metricLabels`（L33–57）补充 `depth_pct: "最大回撤"`，避免技术面展开指标时直接显示原始 key `depth_pct`。

### 4.2 `apps/web/src/components/RiskExecutionPanel.vue`
1. **过滤有效情景**：
   - `activeScenarios = computed(() => scenarios.value.filter((item) => item.scenario !== undefined))`
   - 动态列数：`activeScenarios.length === 1` → `grid-cols-1`；`2` → `sm:grid-cols-2`；`3` → `sm:grid-cols-3`。
   - 当 `activeScenarios.length === 0` 时，**直接隐藏**情景提示语与情景卡片网格区（零空壳）。
2. **按需渲染子区块**：
   - `historical-risk`（`data-testid="historical-risk"`）：`v-if="riskCalculations.length > 0 || (risk?.riskMetricRefs?.length ?? 0) > 0"`，无数据时不再渲染「未提供可展示的风险计算数值。」空壳。
   - `execution-rules`（`data-testid="execution-rules"`）：`v-if="(risk?.rules?.length ?? 0) > 0"`，无规则时不再渲染「未提供」空壳。
3. **组件入口防御**：
   - 仅在 `risk` 存在且（`activeScenarios.length > 0 || riskCalculations.length > 0 || (risk.rules?.length ?? 0) > 0`）时渲染 `<section data-testid="risk-execution-panel">`（与 `ReportReader.vue` 的 `v-if="view.hasRisk"` 严格一致，不包含纯 `riskMetricRefs` 空壳，守住 `AR-08`）。

### 4.3 `apps/web/src/components/ExecutiveVerdictCard.vue`
1. 仅当 `verdict` 存在时由 `ReportReader.vue` 渲染。
2. 顶部指标区（`建议仓位` / `主观置信度`）：仅渲染非 `null/undefined` 的项；两者均为空时不渲染右侧空 `<dl>`（注意：保留 `verdict-rating` 仅在 `verdict.rating != null` 时展示，或当 `rating == null` 时隐藏评级槽位，避免出现「投资评级：未覆盖」大字空壳）。
3. 底部三栏（`核心逻辑` / `主要风险` / `失效条件`）：
   - `visibleSections = computed(() => sections.value.filter((s) => (s.claims?.length ?? 0) > 0))`
   - 仅当 `visibleSections.length > 0` 时渲染底部网格容器；无内容的子项直接不渲染，消除「未覆盖」空壳。
   - 网格列数：若仅剩 1 个非 numbered 子项，使用单列撑满；其余保持 `sm:grid-cols-2`。

### 4.4 `apps/web/src/components/BullBearDebate.vue`
1. 仅当 `debate` 存在时由 `ReportReader.vue` 渲染。
2. 多空双列：
   - `activeCases = computed(() => cases.value.filter((side) => (side.claims?.length ?? 0) > 0))`
   - 仅当 `activeCases.length > 0` 时渲染卡片区（1 列或 `sm:grid-cols-2`），消除单边空壳「未提供有证据支持的论据」。
3. 底部交锋焦点与综合判断：
   - 仅当 `(debate.contentionPoints?.length ?? 0) > 0 || Boolean(debate.synthesis)` 时渲染容器；
   - `debate-contention` 加 `v-if="debate.contentionPoints?.length"`，`debate-synthesis` 加 `v-if="debate.synthesis"`，消除「未提供」空壳。

### 4.5 `ReportReader.vue` 与 `App.vue` 目录联动契约

为了确保页面模块、右侧 `reportToc` 与 `view.structured` 永远满足严格 1:1 不变量，在 `apps/web/src/utils/adapters/research-report.ts` 的 `researchReportView()` 返回值中新增显式布尔可见性标志：

```ts
const hasVerdict = Boolean(verifiedVerdict);
const hasAnalysts = dimensions.some((item) => item.analysis !== undefined);
// hasDebate / hasRisk 严格沿用既有实质内容判定：
// - hasAnalysts 不包含仅 specialists 非空但 0 维覆盖的情况
// - hasRisk 仅基于有效唯一视角 scenarios、rules.length 或 riskCalculations.length（不包含纯 riskMetricRefs.length，守住 AR-08）
const structured = hasVerdict || hasAnalysts || hasDebate || hasRisk;

return {
  structured,
  hasVerdict,
  hasAnalysts,
  hasDebate,
  hasRisk,
  // riskExecution 同步以 hasRisk 为准，避免纯 riskMetricRefs 产生空壳
  riskExecution: hasRisk ? verifiedRisk : undefined,
  ...
};
```

- **`ReportReader.vue`（L478–483）**：
  - `<ExecutiveVerdictCard v-if="view.hasVerdict" id="section-verdict" ... />`
  - `<TickerHeader v-if="!plan && view.markets.length" id="section-market" ... />`
  - `<AnalystsOverview v-if="view.hasAnalysts" id="section-analysts" ... />`
  - `<BullBearDebate v-if="view.hasDebate" id="section-debate" ... />`
  - `<RiskExecutionPanel v-if="view.hasRisk" id="section-risk" ... />`
- **`App.vue` `reportToc`（L956–978）**：
  ```ts
  if (view.structured && activeLatestReportTab.value === "overview") {
    if (view.hasVerdict) items.push({ id: "section-verdict", label: "投委会结论", level: 2, selector: "#section-verdict" });
    if (view.markets.length) items.push({ id: "section-market", label: "行情与走势", level: 2, selector: "#section-market" });
    if (view.hasAnalysts) items.push({ id: "section-analysts", label: "四维分析", level: 2, selector: "#section-analysts" });
    if (view.hasDebate) items.push({ id: "section-debate", label: "多空论证", level: 2, selector: "#section-debate" });
    if (view.hasRisk) items.push({ id: "section-risk", label: "风控与执行", level: 2, selector: "#section-risk" });
  }
  ```

---

## 5. 模块四：Citation Drawer 人话化与技术详情折叠

### 5.1 `apps/web/src/utils/finance-glossary.ts`

1. **补齐 `PAYLOAD_FIELD_LABELS` 缺失与错配映射**（覆盖 `evidence-view.ts` `computeFields` 与 `risk.ts` 全部输出键）：
   - 回撤与极值日：
     - `"max_drawdown.peak"`: `"回撤高点日期"`
     - `"max_drawdown.trough"`: `"回撤低点日期"`
     - `"max_drawdown.recovered"`: `"回撤修复日期"`
     - `"best_day.date"`: `"最大单日涨幅日期"`
     - `"best_day.return_pct"`: `"最大单日涨幅"`
     - `"worst_day.date"`: `"最大单日跌幅日期"`
     - `"worst_day.return_pct"`: `"最大单日跌幅"`
   - 风险与收益统计：
     - `"returns"`: `"收益率样本数"`
     - `"count"`: `"样本数量"`
     - `"label"`: `"计算对象"`
     - `"last_close"`: `"计算末日收盘价"`（当复权口径时由 `CitationDrawer` 特殊归入技术详情并标注「后复权计算基准价（非当前市价）」）
     - `"sortino"`: `"索提诺比率"`
     - `"calmar"`: `"卡玛比率"`
     - `"correlation"`: `"相关系数"`
     - `"beta_se"`: `"贝塔标准误"`
     - `"r_squared"`: `"拟合优度 (R²)"`
     - `"alpha_pct"`: `"年化超额收益 (Alpha)"`
     - `"tracking_error_pct"`: `"年化跟踪误差"`
     - `"information_ratio"`: `"信息比率"`
   - DCF / WACC 估值字段：
     - `"equity_weight"`: `"股权权重"`
     - `"debt_weight"`: `"债权权重"`
     - `"per_share"`: `"隐含每股价值"`
     - `"terminal_value"`: `"永续终值"`
     - `"present_value_of_flows"`: `"预测期现金流现值"`
     - `"present_value_of_terminal"`: `"终值现值"`
     - `"discount_factor"`: `"折现因子"`
     - `"present_value"`: `"现值"`
   - 区间收益窗口（`windows` 数组友好折叠）：在 `CitationDrawer.vue` 中对 `windows`（`{ window, from, return_pct }[]`）单独折叠或映射中文窗口名（`1 week` → `近1周`、`1 month` → `近1月`、`3 months` → `近3月`、`6 months` → `近6月`、`year to date` → `年初至今`、`1 year` → `近1年`），避免出现 `windows[0].return_pct`。
2. **数值格式化补充**：
   - `FRACTION_PERCENT_KEYS` 补充 `"equity_weight"`、`"debt_weight"`（若为 0–1 小数则格式化为百分比）；
   - `COMPACT_MONETARY_KEYS` 补充 `"terminal_value"`、`"present_value_of_flows"`、`"present_value_of_terminal"`、`"present_value"`；
   - `PRICE_KEYS` 补充 `"per_share"`。
3. **补充 `HIDDEN_PAYLOAD_KEYS`**：
   - 新增 `"evidenceId"`（已在技术详情展示，避免在 `rawPayload` 中重复暴露原始 ID）。

### 5.2 `apps/web/src/components/CitationDrawer.vue`

1. **消除工程摘要泄露（L480）**：
   - 新增 `isMachineGeneratedSummary(summary: string): boolean`：
     - 匹配 `/^Fetched\s+\S+\s+(?:data|response)\s*\(\d+\s*bytes\)/i`
     - 匹配 `/^Computed\s+.+?(?:\s+from\s+ev_[0-9a-f]{8}(?:,\s*ev_[0-9a-f]{8})*)?$/i`
   - 命中时隐藏「数据摘要」块，不再把 `Computed Risk Metrics ... from ev_xxxx` 暴露给用户。

2. **消除重复的 `数据截止时间` / `来源地址`（并按值去重 `source`）**：
   - 顶部元信息卡片（L436–461）已经展示了 `数据来源` 和 `数据截止时间`（且底部展示 `原文链接`）。
   - 在 `details` 的 `visit()` 中：
     - 当 `key === "asOf"` 或 `key === "sourceUrl"` 时无条件跳过，彻底消除「关键数据指标」区出现重复的 `数据截止时间` 或 URL；
     - 当 `key === "source"` 时，仅当其字符串值（或其本地化名称）与 `activeCitation.source` 或 `safeSource` 相等时跳过——**保留 `macro:series` 等场景下载荷内具具体机构名（如 `FRED`、`BLS`、`Treasury`）的信息**。
   - **测试兼容**：保留顶部 `[data-testid="citation-as-of"]` 内的 `<span class="sr-only"> ({{ sanitizeDisplayText(activeCitation.asOf) }})</span>` 以兼容 `report-reader.test.ts:154` 与 `e2e/workbench.spec.ts:474, 1703`。

3. **后复权 `last_close` 识别与隔离**：
   - 检测 `isAdjustedComputePrice`：`activeCitation.kind === "compute"` 且以下任一条件成立：
     - `rawObj.priceBasis === "split_dividend_adjusted"`；
     - `Array.isArray(rawObj.priceInputs) && rawObj.priceInputs.some((p) => p?.priceBasis === "split_dividend_adjusted")`；
     - `Array.isArray(rawObj.alignedPriceInputs) && rawObj.alignedPriceInputs.some((p) => p?.priceBasis === "split_dividend_adjusted")`。
   - 当 `isAdjustedComputePrice === true` 且遇到 `key === "last_close"` 时：
     - **不放入**主「关键数据指标」区；
     - 放入「技术详情」折叠区，标签明确标注为 **`后复权计算基准价（非当前市价）`**，并附带原始数值。
   - 常规行情（`yahoo:quote` / `tencent:quote` 等）的 `price` 始终留在主区，不受影响。

4. **美化折叠箭头（消除原生 `▼`）**：
   - 所有 `<details>` 统一使用 `group` + `<summary class="flex cursor-pointer list-none items-center justify-between gap-2 select-none [&::-webkit-details-marker]:hidden">` + `<ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />`。

5. **新增默认折叠的「技术详情」区块（全引用类型统一渲染，收纳 `ev_xxxx` 与原始 JSON）**：
   - 从顶部 Badge 行移除裸露的 `ev_xxxx` 显示；
   - 在抽屉底部对**全部引用类型（包含 `agent_report`）统一渲染** `<details data-testid="citation-technical-details" class="group rounded-md border border-border/60 bg-muted/15 p-3 text-xs">`（**默认收起**，不加 `open` 属性；使用原生 `<details>` 而非 `v-if`，确保内部节点始终挂载在 DOM 中）：
     - `<summary>`：标题 `技术详情（证据编号与原始核验）` + 旋转 `ChevronDown` 图标；
     - 内容包含：
       1. `证据编号`：`<dd data-testid="citation-evidence-id" class="font-mono">{{ activeCitation.evidenceId }}</dd>`（**100% 兼容 `report-reader.test.ts:151, 207` 与 `e2e/workbench.spec.ts:472, 1699` 对普通证据与 `agent_report` 的 `toHaveText` 断言**）；
       2. 非 `agent_report` 且存在后复权 `last_close`：`后复权计算基准价（非当前市价）`；
       3. 非 `agent_report` 且 `rawPayload.inputEvidenceIds` 非空：`输入证据编号`（如 `ev_aaaa1111, ev_bbbb2222`）；
       4. 非 `agent_report` 且 `rawPayload` 非空：有界只读原始 JSON 预览（`JSON.stringify(rawPayload, null, 2)`，上限 4000 字符截断，`max-h-48 overflow-auto font-mono text-[11px]`）；`agent_report` 隐藏原始 JSON 预览以免重复输出长篇 Markdown。

---

## 6. 影响文件清单与不变量检查

| 模块 | 修改文件 | 备注 |
|---|---|---|
| Prompt 生产层 | `apps/bridge/src/acp/final-report.ts`、`apps/bridge/src/agents/prompts.ts` | 仅更新常量文本，不改导出签名 |
| 服务端门禁 | `apps/bridge/src/server/research-overview.ts` | 纯函数增强 `validatedOverview()`，零新依赖 |
| 前端适配层 | `apps/web/src/utils/adapters/research-report.ts` | 新增 `hasVerdict`/`hasAnalysts`/`hasDebate`/`hasRisk` |
| 前端概览与目录 | `AnalystsOverview.vue`、`RiskExecutionPanel.vue`、`ExecutiveVerdictCard.vue`、`BullBearDebate.vue`、`ReportReader.vue`、`App.vue` | 零空壳渲染 + `reportToc` 1:1 联动 |
| Citation Drawer | `apps/web/src/components/CitationDrawer.vue`、`apps/web/src/utils/finance-glossary.ts` | 字段映射、摘要过滤、去重、复权隔离、美化折叠与技术详情 |
| 测试同步与新增 | `apps/bridge/test/research-overview.test.ts`、`apps/bridge/test/prompts.test.ts`、`apps/web/test/research-report.test.ts`、`apps/web/test/CitationDrawer.test.ts` | 覆盖全部新增逻辑并更新旧空壳断言 |

### 架构不变量自检
- `packages/shared` 未改动，单向依赖无破坏；
- 无新增第三方依赖；
- `validatedOverview()` 依然严格遵守 `AGENTS.md §1.6` 引用审计、同 session 冻结与数值核验不变量；
- `CitationDrawer` 全部展示文本与 URL 依然经过 `sanitizeDisplayText` / `sanitizeUrl`，无 XSS 风险；
- E2E 与核心单元测试的 DOM 契约（`citation-evidence-id`、`citation-as-of`、`2 / 4 维已覆盖`、`inline-toc-item-section-*`）完全兼容。
