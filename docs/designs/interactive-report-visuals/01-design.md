# P4a 研报交互可视化（财务趋势柱状图 + 可调参 DCF 估值滑块）技术设计

> 关联仓库：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
> 范围：P4a（研报阅读器交互可视化）；独立条件选股视图拆分至后续 P4b。
> 工程约束：零新增第三方依赖、零数据库 Schema 迁移、严格遵守 Anchor `AGENTS.md` 单向包依赖与安全白名单红线。

---

## 1. 背景与目标

当前 Anchor 研报阅读器（`ReportReader.vue`）在投研概览中仅展示静态行情走势（`TickerHeader.vue` + `PriceChart.vue`）与静态量化卡片（`QuantSummaryPanel.vue`）：
1. **财务多期数据缺乏视觉趋势**：`eastmoney:fundamentals`（A/港股，最多 12 期）与 `sec:statements`（美股，每页 3 期）已完整落库并经 `evidence-view.ts` 白名单投影至 `ReportBundle.frozenEvidence`，但目前仅以文字/引用抽屉呈现，缺乏直观的营收、归母净利与同比增速趋势图。
2. **DCF 估值不可交互试算**：`quant_dcf` 仅渲染静态结果与敏感性矩阵，用户无法即时拖动 WACC、永续增长率或预测期现金流增速来观察估值弹性；同时 `executeQuantDcf` 与 `evidence-view.ts` 未回传 DCF 入参，导致现有 `QuantSummaryPanel.vue` 的基准格高亮静默失效。

**本设计目标**：
* 在研报阅读器内提供**零新增依赖、确定性、可溯源**的两项交互可视化能力：
  1. **财务趋势图（`FinancialTrendChart.vue`）**：纯 Vue SVG 分组双柱（营业收入 + 归母净利润，支持负值向下柱）+ 右轴同比增速折线，支持混合报告期智能分组与港股原币种诚实标注。
  2. **可调参 DCF 估值滑块（`QuantSummaryPanel.vue` 增强 + 独立子组件 `DcfInteractiveControls.vue`）**：将 `dcfOf` 纯数学核心提升至 `@anchor/shared` 实现前后端单点真相，提供 WACC / 永续增长率 g / 预测期现金流增速调整三滑块，0ms 本地确定性重算，不改动原始研报与账本。

---

## 2. 总体架构与文件影响面

### 2.1 包依赖与数据流（严格单向 DAG）

```
packages/shared/src/valuation.ts   <-- 纯数学单点真相（无外部依赖，保留 Apache-2.0 头）
       ▲                    ▲
       │                    │
apps/bridge              apps/web
  ├─ mcp/compute/valuation.ts (re-export)
  ├─ mcp/compute-tools.ts (executeQuantDcf 透出 sanitized 入参)
  └─ server/evidence-view.ts (computeFields 放行 DCF 入参 + mid_year 布尔白名单)
                            ├─ utils/adapters/financial-series.ts (提取 eastmoney + sec 多期财务)
                            ├─ utils/adapters/dcf-baseline.ts (提取/兼容反推 DCF 基准入参)
                            ├─ components/FinancialTrendChart.vue (纯 Vue SVG 组合图)
                            ├─ components/DcfInteractiveControls.vue (三滑块 + 重置 + Δ 变化)
                            ├─ components/QuantSummaryPanel.vue (集成交互 DCF + 修复矩阵高亮)
                            └─ components/ReportReader.vue (挂载 FinancialTrendChart)
```

### 2.2 文件变更清单

| 包 | 文件路径 | 变更类型 | 职责说明 |
|---|---|---|---|
| `@anchor/shared` | `packages/shared/src/valuation.ts` | 新增 | 抽离自 `apps/bridge/src/mcp/compute/valuation.ts` 的纯数学 `dcfOf` / `waccOf` 及类型（保留 Apache-2.0 版权头） |
| `@anchor/shared` | `packages/shared/src/index.ts` | 修改 | 导出 `./valuation.js` |
| `@anchor/bridge` | `apps/bridge/src/mcp/compute/valuation.ts` | 修改 | 从 `@anchor/shared` 重导出，保持内部调用方零破坏 |
| `@anchor/bridge` | `apps/bridge/src/mcp/compute-tools.ts` | 修改 | `executeQuantDcf` 在 `mode === "dcf"` 时将经校验的入参字段写入 `computed` |
| `@anchor/bridge` | `apps/bridge/src/server/evidence-view.ts` | 修改 | `computeFields` 白名单补充 DCF 入参字段；`project()` 增加 `mid_year` 布尔白名单 |
| `@anchor/web` | `apps/web/src/utils/adapters/financial-series.ts` | 新增 | 从 `frozenEvidence` 确定性提取并规范化 `eastmoney:fundamentals` / `sec:statements` 财务多期序列 |
| `@anchor/web` | `apps/web/src/utils/adapters/dcf-baseline.ts` | 新增 | 提取 `quant:dcf` 基准入参（支持 `dcfInputs`、新顶层入参、历史快照自洽反推三级策略）与三滑块重算辅助 |
| `@anchor/web` | `apps/web/src/components/FinancialTrendChart.vue` | 新增 | 纯 Vue SVG 营收/净利双柱 + 右轴同比增速折线图，含口径切换、暗色/打印/390px 移动端适配 |
| `@anchor/web` | `apps/web/src/components/DcfInteractiveControls.vue` | 新增 | WACC / 永续增长率 / 预测期 FCF 增速三滑块试算面板、约束护栏与「重置为研报基准」 |
| `@anchor/web` | `apps/web/src/components/QuantSummaryPanel.vue` | 修改 | 集成 `DcfInteractiveControls`，实时展示重算结果、相对基准 Δ 变化量与同步更新敏感性矩阵 |
| `@anchor/web` | `apps/web/src/components/ReportReader.vue` | 修改 | 在概览 Tab 与非结构化回退视图挂载 `FinancialTrendChart` |

---

## 3. 详细设计

### 3.1 模块一：DCF 纯数学单点真相与 Bridge 入参投影

#### 3.1.1 `@anchor/shared` 抽离（`packages/shared/src/valuation.ts`）
* 完整迁入 `apps/bridge/src/mcp/compute/valuation.ts` 的 `waccOf`、`dcfOf` 及类型 `Wacc`、`WaccInputs`、`Dcf`、`DcfInputs`。
* 内联 `round(value: number, digits = 2)`（原位于 `apps/bridge/src/mcp/compute/series.ts:76-78`），确保 `packages/shared/src/valuation.ts` 零外部导入、符合 `AGENTS.md §1.1`（`packages/shared` 仅允许依赖 `zod`）。
* 保留文件顶部 Apache-2.0 版权头与移植修改说明注释（`AGENTS.md §3.4`）。
* `apps/bridge/src/mcp/compute/valuation.ts` 改为直接 `export { dcfOf, waccOf, type Dcf, type DcfInputs, type Wacc, type WaccInputs } from "@anchor/shared";`。

#### 3.1.2 `executeQuantDcf` 输出入参（`apps/bridge/src/mcp/compute-tools.ts`）
在 `executeQuantDcf`（`mode === "dcf"` 分支）返回的 `computed` 中，合并以下经 `parseDcfInputs` 严格校验的有限值入参：
```ts
computed: {
  ...dcf,
  discount_pct: parsed.discount_pct,
  terminal_growth_pct: parsed.terminal_growth_pct,
  net_debt: parsed.net_debt,
  mid_year: parsed.mid_year === true,
  ...(parsed.shares !== undefined ? { shares: parsed.shares } : {}),
  ...(parsed.market_cap !== undefined ? { market_cap: parsed.market_cap } : {}),
  ...(parsed.base !== undefined ? { base: parsed.base } : {}),
  ...(parsed.stages !== undefined ? { stages: parsed.stages } : {}),
},
```
* 不引入任何自由文本字段；所有数值已在 `parseDcfInputs` 经 `isFiniteNumber` / 正整数校验。

#### 3.1.3 `evidence-view.ts` 安全白名单扩展（`apps/bridge/src/server/evidence-view.ts`）
* 在 `computeFields`（第 167–235 行）追加白名单键：
  `"discount_pct"`, `"terminal_growth_pct"`, `"net_debt"`, `"shares"`, `"market_cap"`, `"mid_year"`, `"base"`, `"stages"`, `"years"`, `"growth_pct"`。
* 在 `project()` 函数中为 `mid_year` 增加显式布尔类型校验（紧邻 `alignmentDroppedDates`）：
  ```ts
  if (field === "mid_year") return typeof value === "boolean" ? value : undefined;
  ```
* `stages` 数组元素中的 `years`（有限数）与 `growth_pct`（有限数）自动通过 `project()` 递归投影（上限 30 项，深度 <= 5）。

---

### 3.2 模块二：可调参 DCF 估值滑块（前端确定性重算）

#### 3.2.1 基准参数提取与三级兼容策略（`apps/web/src/utils/adapters/dcf-baseline.ts`）
仅处理**已引用**（`citedIds.has(record.evidenceId)`）且 `record.kind === "compute" && record.source === "quant:dcf"` 的证据记录。绝不为无 `quant:dcf` 证据的研报构造或捏造 DCF 参数。

```ts
export interface DcfStageInput {
  years: number;
  growth_pct: number;
}

export interface DcfBaseline {
  sourceTier: "evidence_dcf" | "explicit_inputs" | "recovered_legacy";
  discountPct: number;
  terminalGrowthPct: number;
  netDebt: number;
  midYear: boolean;
  shares?: number;
  marketCap?: number;
  currency?: string;
  base?: number;
  stages?: DcfStageInput[];
  flows: number[]; // 各年预测现金流（来自 flows[].flow 或 projectedFlows）
  grid?: { discount_pcts: number[]; growth_pcts: number[] };
  baselineResult: {
    enterpriseValue?: number;
    equityValue?: number;
    perShare?: number;
    vsMarketCapPct?: number;
    terminalSharePct?: number;
  };
}
```

三级提取优先级：
1. **Tier 1 (`payload.dcfInputs`)**：历史/证据模式 DCF。读取 `discount_pct`（若为 `null`/缺失则回退至 `dcfInputs.wacc?.wacc_pct`）、`terminal_growth_pct`、`net_debt`、`mid_year`、`shares`、`market_cap`、`currency`、`base`、`stages`、`projectedFlows`（或 `payload.flows[].flow`）。
   * 校验约束：`projectedFlows` 必须逐项校验有限数（剔除或拒绝含 `null`/非有限数的数组，必要时回退 `payload.flows[].flow`）；`stages` 必须逐项校验 `isFiniteNumber(s.years) && Number.isInteger(s.years) && s.years > 0 && isFiniteNumber(s.growth_pct)`，非法则放弃 `stages` 回退至 `flows[]`。
2. **Tier 2（顶层 `payload` 显式入参）**：本次补全后的标准数值模式 DCF。读取 `payload.discount_pct`、`payload.terminal_growth_pct`、`payload.net_debt`、`payload.mid_year`、`payload.shares`、`payload.market_cap`、`payload.base`、`payload.stages`（同上逐项校验整数正 `years` 与有限 `growth_pct`，非法则放弃 `stages` 回退至 `flows[]`）及 `payload.flows[].flow`。
3. **Tier 3（历史冻结快照自洽反推兜底）**：针对旧 SQLite 研报中缺少显式入参但含 `flows`（至少 2 期，每期 `flow` 有限且 `discount_factor > 0`）、`enterprise_value`、`equity_value`、`terminal_value` 的记录：
   * `r = flows[0].discount_factor / flows[1].discount_factor - 1`，要求 `r >= 0.01 && r <= 1.0`；`discountPct = round(r * 100, 2)`。
   * `midYear`：分别比对 `1 / (1 + r)` 与 `1 / (1 + r) ** 0.5` 与 `flows[0].discount_factor` 的绝对差，取误差 `<= 1e-4` 的口径（两者均超出则放弃反推）。
   * `netDebt = enterprise_value - equity_value`。
   * `lastFlow = flows.at(-1).flow`；若 `terminal_value + lastFlow === 0` 则放弃；否则 `g = (terminal_value * r - lastFlow) / (terminal_value + lastFlow)`，`terminalGrowthPct = round(g * 100, 2)`。
   * 若 `per_share` 有限且 `!== 0` 且 `equity_value / per_share > 0`，反推 `shares = equity_value / per_share`。
   * 若 `vs_market_cap_pct` 有限且 `> -100` 且 `equity_value / (1 + vs_market_cap_pct / 100) > 0`，反推 `marketCap`。
   * **强自洽校验**：将反推参数代入 `@anchor/shared` 的 `dcfOf()`，仅当无报错且 `|check.equity_value - payload.equity_value| / max(1, |payload.equity_value|) <= 0.015` 时采纳；否则返回 `null`，界面克制降级为原有静态 DCF 卡片。

#### 3.2.2 三滑块参数模型与数学约束
定义试算状态 `DcfAdjustment`：
* `discountPct`（折现率 WACC）：步长 `0.25%`，动态范围必须**严格包络基准值**（绝不在挂载时静默截断基准值）：
  * `minWacc = Math.max(1, Math.min(floorHalf(baseWacc - 5), baseWacc))`
  * `maxWacc = Math.max(30, ceilHalf(baseWacc + 5))`（若 `baseWacc > 30` 则自动扩界至 `ceilHalf(baseWacc + 5)`）
* `terminalGrowthPct`（永续增长率 g）：步长 `0.25%`，动态范围同样**严格包络基准值**：
  * `minG = Math.min(-2, floorHalf(baseG - 3))`
  * `maxG = Math.max(10, ceilHalf(baseG + 3))`
* `growthDeltaPct`（预测期现金流增速调整，单位：百分点 pp）：范围 `[-10, +10]`，步长 `0.5` pp，默认 `0`。
  * 若存在 `base > 0` 且经校验合法的 `stages.length > 0`：调用 `dcfOf()` 时**仅传 `base` 与 `stages`，严禁同时传入 `flows`**（因 `dcfOf` 的 `projected()` 优先消费 `flows` 而忽略 `base+stages`）；当 `growthDeltaPct === 0` 时精确传递原 `stages` 不做钳位，当 `growthDeltaPct !== 0` 时对各阶段施加偏移 `stages.map(s => ({ years: s.years, growth_pct: Math.max(-99, s.growth_pct + growthDeltaPct) }))`。
  * 否则（仅有显式 `flows[]`）：仅传 `flows`，对第 `i+1` 年现金流施加复利增速偏移 `flow * (1 + growthDeltaPct / 100) ** (i + 1)`；当 `growthDeltaPct === 0` 时与原始 `flows[]` 精确恒等。

**硬性数学护栏（防止除零/发散，且不篡改合法基准）**：
* 常量 `MIN_WACC_PCT = 1.0`，`MIN_WACC_G_SPREAD = 0.5`。
* **仅在用户交互拖动滑块时**生效 `WACC - g >= 0.5%` 护栏（初始挂载保留原始合法基准，即使 `0 < baseWacc - baseG < 0.5%` 也不篡改初值）：
  * 用户拖动 WACC 滑块使其 `< terminalGrowthPct + 0.5` 时，联动将 `terminalGrowthPct` 钳位至 `Math.max(minG, discountPct - 0.5)`（若仍无法满足则阻断 WACC 下限并展示内联提示「折现率须至少高于永续增长率 0.5%」）；
  * 用户拖动 `g` 滑块使其 `> discountPct - 0.5` 时，同理联动钳位或阻断并给出内联提示。
* 最终调用 `@anchor/shared` 的 `dcfOf()` 作为二次兜底；若 `dcfOf()` 返回 `{ error }`，展示中文友好提示而不崩溃或输出 `NaN`。

#### 3.2.3 UI 交互与防误导契约（`DcfInteractiveControls.vue` + `QuantSummaryPanel.vue`）
* **标语与边界声明**：交互区顶部常驻醒目标识：
  `本地交互试算 · 拖动参数实时重算，不改动原始研报`
* **一键重置**：右侧提供「重置为研报基准」按钮（`data-testid="dcf-reset-btn"`），仅在参数偏离基准时激活可点，点击立即恢复所有滑块至研报基准值。
* **指标卡实时反馈与 Δ 变化量**：
  * 当任意滑块偏离基准时，4 个核心指标卡（隐含每股价值、隐含股权价值、相对当前市值、终值占比）实时切换为试算结果，并在数值下方以 `tabular-nums` 显示相对研报基准的变化量（例如 `较基准 +12.4%` 或 `+8.5 pp`），同时在卡片角标标明「试算中」。
  * 敏感性矩阵（`dcf.grid`）：若 `growthDeltaPct !== 0`，使用当前调整后的现金流重算敏感性矩阵网格；矩阵高亮格同时区分「研报基准」与「当前试算最接近格」（并修复既有 `isBaseDcfCell` 读取 `baseline.discountPct` / `baseline.terminalGrowthPct`）。
* **打印与无障碍**：打印模式（`print:hidden`）隐藏滑块输入控件，仅保留清晰的当前/基准参数摘要行；所有 `<input type="range">` 配备 `<label>`、`aria-label`、`aria-valuetext` 与 `tabular-nums` 实时数值回显。

---

### 3.3 模块三：财务趋势柱状图（纯 Vue SVG）

#### 3.3.1 数据提取与规范化（`apps/web/src/utils/adapters/financial-series.ts`）

```ts
export type FinancialPeriodKind = "annual" | "q3" | "h1" | "q1" | "quarterly" | "other";

export interface FinancialPeriodPoint {
  periodKey: string;       // 如 "2024-12-31"
  label: string;           // 简洁横轴标签，如 "24FY"、"25Q3"、"25H1"
  fullLabel: string;       // 详情标签，如 "2024年报 (2024-12-31)" / "FY2024 (2024-09-28)"
  reportDate: string;      // YYYY-MM-DD
  periodKind: FinancialPeriodKind;
  cumulative: boolean;     // A/港股一季/中报/三季报为累计口径
  revenue: number | null;
  revenueYoY: number | null;
  netProfit: number | null;
  netProfitYoY: number | null;
}

export interface FinancialTrendSeries {
  source: "eastmoney:fundamentals" | "sec:statements";
  ticker: string;
  name: string | null;
  currency: string | null;       // "CNY" | "USD" | ... ; 港股未核验时为 null
  currencyUnverified: boolean;   // true 时 UI 必须显示「财报原币种未核验」
  evidenceIds: string[];         // 关联的同 session 冻结 data 证据 ID
  annualPoints: FinancialPeriodPoint[];    // 仅年报（升序）
  quarterlyPoints: FinancialPeriodPoint[]; // SEC 独立季报（升序）
  allPoints: FinancialPeriodPoint[];       // 全部可用期（升序，东财用于切换）
  defaultMode: "annual" | "quarterly" | "all";
  availableModes: Array<{ id: "annual" | "quarterly" | "all"; label: string }>;
}
```

**核心提取与防护规则**：
1. **报告有效性门禁与同会话溯源闭环**：
   * 在 `ReportReader.vue` 中，`FinancialTrendChart` **严格受 `view.valid` 门禁约束**（即 `!plan && audit.missingCitations.length === 0 && bundle.audit.missingCitations.length === 0 && view.sources.some(s => s.kind === "data")`；`researchReportView()` 对外暴露 `valid: boolean`）。研究计划（`plan`）、含悬空引用或无有效 `data` 引用的报告一律不展示财务趋势图。
   * 仅从 `bundle.frozenEvidence` 中筛选 `record.sessionId === bundle.sessionId && record.kind === "data"` 的记录。优先匹配已引用记录；若同会话存在未直接引用但匹配 `requestedTicker`（主研究标的）的冻结财报证据亦可展示（与 `marketSnapshots` 策略一致）。
   * **零断链溯源**：卡片右上角区分已引用与未引用证据 ID：对在 `view.sources` 中的 `evidenceId` 使用 `<ReportReferences>` 渲染 `[n]` 角标；对未在 `view.sources` 中的冻结证据 ID，渲染只读「查看财报证据」溯源按钮，点击触发 `selectEvidence` 回调并通过 `ReportReader.vue` 既有的 `emit('selectUnusedEvidence', record)` 直达 Citation Drawer，绝不出现空角标断链。
2. **`eastmoney:fundamentals` 解析与混合报告期防误读**：
   * 过滤出 `revenue !== null || netProfit !== null` 的有效行，按 `reportDate` 去重并升序排列。
   * 报告期分类（**优先完整匹配 `reportType` 关键词，兼容港股 3 月/6 月财年；仅在 `reportType` 缺失或无关键词匹配时才按 `reportDate` 月日回退**）：
     1. 若 `reportType` 含 `"年报"` → `annual`；
     2. 否则若 `reportType` 含 `"三季"` → `q3`（`cumulative: true`）；
     3. 否则若 `reportType` 含 `"中报"` 或 `"半年"` → `h1`（`cumulative: true`）；
     4. 否则若 `reportType` 含 `"一季"` → `q1`（`cumulative: true`）；
     5. 否则按 `reportDate` 回退：`-12-31` → `annual`，`-09-30` → `q3`，`-06-30` → `h1`，`-03-31` → `q1`，其余 → `other`。
   * 展示模式决策（方案 A）：
     * 若 `annualPoints.length >= 2`：`defaultMode = "annual"`；若 `allPoints.length > annualPoints.length`，提供切换开关 `年度` / `全部报告期`。
     * 否则若 `allPoints.length >= 2`：`defaultMode = "all"`（单模式，若含混合期别则显示口径提示条「含累计/跨期报告，柱高请结合期别阅读」）。
     * 若有效总期数 `< 2`：跳过该标的，不渲染空图表。
   * 港股币种诚实口径：当 `market === "hk_equity"` 或 `reportingCurrency === null` 时，强制 `currency = null, currencyUnverified = true`，UI 显示「财报原币种未核验」，**严禁**将 `valuationCurrency`（HKD）冒充为财报币种。
3. **`sec:statements` 解析与确定性 YoY**：
   * 兼容 `statement === "income_statement" || statement === "all"`，按每期存在至少一个有限 `metrics.revenue` 或 `metrics.netIncome` 过滤有效行。
   * 按 `(ticker, currency ?? "__UNKNOWN__")` 严格分组隔离：已知币种（如 `USD`）独立成组，**`period.currency === null` 的期间独立成组且标记 `currency: null, currencyUnverified: true`**，绝不与已知币种混并。
   * 再拆分为 `period === "annual"` 与 `period === "quarterly"` 两个序列，跨多条分页证据按 `periodEnd` 合并去重（保留较晚 `filed`；同 `filed` 时优先保留非空指标更全者：`revenue` 与 `netIncome` 均有限 > 仅单项有限）并升序排列。
   * 确定性 YoY 计算：
     * 年度：仅当相邻两期 `curr.fiscalYear === prev.fiscalYear + 1`（或 `periodEnd` 间隔 330–400 天）且 `prevVal > 0` 时计算 `round(((currVal - prevVal) / prevVal) * 100, 2)`，否则为 `null`。
     * 季度：按同 `fiscalPeriod` 跨 1 财年（或 `periodEnd` 间隔 350–380 天）匹配同期，且 `prevVal > 0` 时计算，否则为 `null`。
   * 默认模式：若 `annualPoints.length >= 2` 默认 `"annual"`（若 `quarterlyPoints.length >= 2` 同时提供 `"quarterly"` 切换）；否则若 `quarterlyPoints.length >= 2` 默认 `"quarterly"`；否则不渲染。
4. **多标的控制**：最多展示 2 个标的卡片（优先匹配 `requestedTicker`），避免多标的对比研报拉长概览页。

#### 3.3.2 纯 Vue SVG 视觉与交互设计（`apps/web/src/components/FinancialTrendChart.vue`）
* **响应式画布**：`<svg viewBox="0 0 640 260" class="w-full h-auto select-none" role="img" :aria-label="...">`，移动端 `390px` 宽度下等比缩放，**零水平滚动溢出**。
* **双轴坐标系（含零跨度防除零保护）**：
  * **左轴（金额，营收 & 归母净利）**：
    * 计算所有可见期 `revenue` 与 `netProfit` 的 `[minVal, maxVal]`；基线强制包含 `0`（`domainMin = Math.min(0, minVal * 1.1)`，`domainMax = Math.max(0, maxVal * 1.12)`）；若 `domainMax - domainMin <= 0`（例如全部数值为 `0`），强制保底正跨度 `domainMin = 0, domainMax = 1`，杜绝除零产生 `NaN` 坐标。
    * 当存在负净利润时，在 `y = zeroY` 绘制清晰的零轴基线，正柱向上、负柱向下延伸，绝不截断或取绝对值误导。
    * 4 条水平浅网格线 + 左轴紧凑刻度（`formatCompact`）。
  * **右轴（同比增速 %，仅当可见期存在至少 1 个有限 YoY 时渲染）**：
    * 独立计算 `[rawMin, rawMax]`；若 `span = rawMax - rawMin === 0`（仅 1 个有效 YoY 点或所有点值完全相等），施加对称留白 `pad = Math.max(5, Math.abs(rawMax) * 0.1 || 10)`，使 `yoyMin = rawMin - pad, yoyMax = rawMax + pad`；否则施加 `pad = span * 0.15`。确保分母恒大于 0，绝不产生 `NaN`。
    * 营收同比折线（实线 + 圆点）与归母净利同比折线（虚线 + 圆点），缺失点自动断开分段（不连假线段）。
* **图例与色彩（浅/深色自适应）**：
  * 营业收入柱：`fill="hsl(var(--primary))"`（透明度 `0.85`）
  * 归母净利润柱：正值使用柔和青绿/次主色（CSS 变量或 Tailwind `fill-emerald-600/80 dark:fill-emerald-400/80`），负值使用警示红（`fill-rose-500/80 dark:fill-rose-400/80`）
  * 同比增速折线：营收同比（琥珀色 `stroke-amber-500`）、净利同比（靛蓝/紫色 `stroke-sky-500`）
* **交互详情（零裁剪、移动端友好）**：
  * 每个报告期列配备完整高度透明交互区（`<rect tabindex="0" role="button">`），支持鼠标 `mouseenter`/`click` 与键盘 `focus` 切换当前高亮期（默认高亮最新一期）。
  * 卡片顶部的固定详情条（非绝对定位悬浮框，避免在 `390px` 视口被裁剪）实时展示选中期的：**期别**、**营业收入（+ 同比）**、**归母净利润（+ 同比）**、**币种或未核验提示**。
* **引用溯源**：卡片右上角集成 `<ReportReferences :ids="series.evidenceIds" :sources="sources" @select="..." />`，点击直达 Citation Drawer 查看原始财报证据。

---

## 4. 风险、安全与边界检查

1. **XSS 与链接安全**：所有来自财报的 `ticker`、`name`、`reportType` 经 Vue 文本插值（`{{ }}`）渲染，绝不使用 `v-html`；后端 `evidence-view.ts` 已完成字符与 URL 白名单清洗。
2. **离线 HTML / 打印导出**：
   * `ReportReader.vue` 打印模式（`isPrinting`）自动展开投研概览，纯 Vue SVG 矢量图天然清晰打印；交互滑块通过 `print:hidden` 隐藏，保留静态参数摘要。
   * `export-report.ts` 的离线 HTML 导出不受影响（继续遵守 `DROP_WITH_CONTENT_TAGS` 安全红线）。
3. **数据诚实性**：
   * 无 `quant:dcf` 引用证据 → 不展示 DCF 滑块。
   * 历史 DCF 快照无法自洽反推 → 克制降级为静态 DCF 卡片，不展示有误差的滑块。
   * 有效财务期数 `< 2` → 不展示财务趋势图。
   * 港股 `reportingCurrency === null` → 强制标注「财报原币种未核验」。
4. **TypeScript 严格模式**：所有新增文件遵循 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`，零 `any`、零 `@ts-ignore`，通过 `pnpm typecheck` 与 `pnpm lint`（Biome）。
