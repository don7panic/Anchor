# P4a 研报交互可视化测试用例规格（02-test-cases.md）

> 对应设计文档：[01-design.md](./01-design.md)
> 测试框架：Vitest（单测 / 组件测试 `@vue/test-utils` + `happy-dom`）+ Biome / TypeScript 静态门禁。

---

## 1. `@anchor/shared` 与 Bridge DCF 单点真相测试

### 1.1 `packages/shared` 与 `apps/bridge/test/compute.test.ts`（回归 + 一致性）
| 用例编号 | 测试场景 | 输入与操作 | 预期结果 |
|---|---|---|---|
| **DCF-01** | `dcfOf` 从 `@anchor/shared` 导出并保持行为完全一致 | 既有 `apps/bridge/test/compute.test.ts` 全量用例 + 直接从 `@anchor/shared` 导入 `dcfOf`/`waccOf` | 所有断言 100% 通过，`enterprise_value`、`equity_value`、`per_share`、`grid` 数值与迁出前逐位一致 |
| **DCF-02** | 边界护栏校验 | `discount_pct = 0.5`；`discount_pct = 8, terminal_growth_pct = 8`；`base <= 0` 且无 `flows` | 均返回 `{ error: string }`，无 `NaN`/`Infinity` |

### 1.2 `apps/bridge/test/compute-tools.test.ts` & `apps/bridge/test/evidence-view.test.ts`
| 用例编号 | 测试场景 | 输入与操作 | 预期结果 |
|---|---|---|---|
| **DCF-03** | `executeQuantDcf` 透出入参 | 调用 `quant_dcf`（含 `base`, `stages`, `discount_pct`, `terminal_growth_pct`, `net_debt`, `shares`, `market_cap`, `mid_year: true`） | `execution.ok === true`，`execution.computed` 包含全部上述入参字段且值精确匹配 |
| **DCF-04** | `evidenceView` 放行 DCF 入参并拦截脏字段 | 将 `quant:dcf` 证据传入 `evidenceView()`，附带合法入参与恶意自由文本字段（如 `note: "<script>"`、`mid_year: "yes"`） | 合法 `discount_pct`、`terminal_growth_pct`、`net_debt`、`shares`、`market_cap`、`mid_year: true`、`base`、`stages` 均保留；非法 `mid_year` 与未知字段被剔除 |

---

## 2. 前端 DCF 基准提取与交互试算测试

建议单测文件：`apps/web/test/dcf-interactive.test.ts`

| 用例编号 | 测试场景 | 输入与操作 | 预期结果 |
|---|---|---|---|
| **DCF-UI-01** | Tier 1 (`dcfInputs`) 基准提取 | 构造含 `rawPayload.dcfInputs` 的已引用 `quant:dcf` 证据 | `extractDcfBaseline` 返回 `sourceTier: "evidence_dcf"`，准确提取 `discountPct`、`terminalGrowthPct`、`netDebt`、`shares`、`currency`、`flows` |
| **DCF-UI-02** | Tier 2（新顶层入参）基准提取 | 构造含顶层 `discount_pct`、`terminal_growth_pct`、`net_debt`、`base`、`stages`、`flows` 的 `quant:dcf` 证据 | 返回 `sourceTier: "explicit_inputs"`，准确提取所有字段 |
| **DCF-UI-03** | Tier 3（历史冻结快照）自洽反推成功 | 构造仅含旧字段（`flows`含`discount_factor`、`enterprise_value`、`equity_value`、`terminal_value`、`per_share`、`vs_market_cap_pct`，无入参字段）的 `quant:dcf` 证据（分别测 `mid_year: false` 与 `true`） | 返回 `sourceTier: "recovered_legacy"`，反推 `discountPct`、`terminalGrowthPct`、`netDebt`、`midYear` 误差在容差内，代入 `dcfOf` 重算自洽通过 |
| **DCF-UI-04** | Tier 3 历史快照自洽校验失败时克制降级 | 构造残缺/矛盾的旧 `quant:dcf` 证据（如仅 1 期 flow 或 `terminal_value` 与 `flows` 不自洽） | `extractDcfBaseline` 返回 `null`；`QuantSummaryPanel.vue` 仅渲染静态 DCF 卡片，**不渲染**滑块组件 |
| **DCF-UI-05** | 无 `quant:dcf` 证据或未引用时不渲染滑块 | 传入仅含行情/财务证据、或含未引用 `quant:dcf` 的 `ReportBundle` | `QuantSummaryPanel.vue` 不渲染 DCF 卡片与滑块，绝不捏造参数 |
| **DCF-UI-06** | 三滑块 0ms 确定性重算与数学一致性 | 在 `QuantSummaryPanel.vue` 中拖动 WACC（如 9% → 10%）、g（2.5% → 3.0%）、增速偏移（0% → +2%） | 显示「本地交互试算 · 拖动参数实时重算，不改动原始研报」标语；重算后的 `equity_value` / `per_share` / `vs_market_cap_pct` 与直接调用 `@anchor/shared` `dcfOf()` 逐位一致；显示相对基准 Δ 变化量 |
| **DCF-UI-07** | `WACC - g >= 0.5%` 护栏约束 | 将 WACC 拖低至接近或低于 `g + 0.5%`，或将 `g` 拖高至 `>= WACC - 0.5%` | 约束自动生效（联动钳位或阻断），永不产生负分母、`NaN` 或崩溃 |
| **DCF-UI-08** | 「重置为研报基准」按钮行为 | 修改任意滑块后点击 `data-testid="dcf-reset-btn"` | 三个滑块与所有指标卡数值、敏感性矩阵立即恢复至原始研报基准值，Δ 标记消失 |
| **DCF-UI-09** | 敏感性矩阵基准格高亮修复 | 渲染含 `grid` 与新顶层 `discount_pct`/`terminal_growth_pct` 的 DCF 卡片 | 基准格带有高亮样式（`ring-primary/40` 等），不再静默失效 |
| **DCF-UI-10** | 极端基准值包络与 `base+stages` / `wacc_pct` 边界 | ① `baseWacc = 35%` 或 `baseG = 12%`；② `0 < baseWacc - baseG < 0.5%` 初始挂载；③ `base+stages` 路径拖动增速滑块；④ `dcfInputs.discount_pct === null` 回退 `dcfInputs.wacc.wacc_pct`；⑤ 非法 `stages`（小数/非正 `years`）回退 `flows[]` | 滑块动态范围自动扩界包络基准值不截断；初始挂载保留原始基准不篡改，仅拖动时触发 `0.5%` 护栏；`base+stages` 重算不混传 `flows` 且与 `dcfOf({ base, stages, ... })` 一致；`wacc_pct` 回退与非法 `stages` 降级均正确 |

---

## 3. 财务趋势图适配器与纯 Vue SVG 组件测试

建议单测文件：`apps/web/test/financial-trend-chart.test.ts`

| 用例编号 | 测试场景 | 输入与操作 | 预期结果 |
|---|---|---|---|
| **FIN-01** | `eastmoney:fundamentals` A 股混合报告期提取与默认年报模式 | 构造含 3 期年报（2022–2024）+ 2 期季报（2025Q1、2025Q3）的 A 股 `eastmoney:fundamentals` 证据（`reportingCurrency: "CNY"`） | `extractFinancialSeries` 按时间升序排列；`defaultMode === "annual"`（仅 3 期年报，防止断崖假象）；`availableModes` 含「年度」与「全部报告期」；`currency === "CNY"`、`currencyUnverified === false` |
| **FIN-02** | `eastmoney:fundamentals` 港股币种诚实标注 | 构造 `market: "hk_equity"`、`reportingCurrency: null`、`valuationCurrency: "HKD"` 的东财财报证据 | `currency === null`、`currencyUnverified === true`；组件渲染「财报原币种未核验」提示，**绝不**将财报金额标注为 `HKD` |
| **FIN-03** | `eastmoney:fundamentals` 不足 2 期年报但 >= 2 期报告期 | 构造仅含 1 期年报 + 2 期季报的东财证据 | 自动进入 `"all"` 模式，横轴显式标注期别（如 `24FY`、`25Q1`、`25Q3`）并提示累计/跨期口径 |
| **FIN-04** | `sec:statements` 美股多页合并与确定性 YoY | 构造两条同 `sessionId` 的 `sec:statements`（`income_statement`, `annual`, `USD`）分页证据，合并覆盖 FY2021–FY2024（含某年 `netIncome <= 0`） | 合并去重后按时间升序共 4 期；连续财年且前期 `> 0` 时精确计算 `revenueYoY` / `netProfitYoY`；前期 `<= 0` 时 YoY 为 `null`（不输出误导性负基数百分比） |
| **FIN-05** | `sec:statements` 异币种隔离 | 同标的混入 `USD` 与 `EUR` 两条 `sec:statements` | 严格按 `(ticker, currency)` 隔离，绝不跨币种合并进同一柱状图 |
| **FIN-06** | 有效数据不足 2 期不渲染空图 | 传入仅 1 期财报、或无财报证据、或跨 `sessionId` 证据的 `ReportBundle` | `extractFinancialSeries` 返回空数组；`FinancialTrendChart.vue` 不渲染图表容器 |
| **FIN-07** | 负净利润向下柱渲染 | 构造含负 `netProfit`（如 `-12.5e8`）与正 `revenue` 的多期序列 | SVG 中存在零轴基线；负净利柱的 `y` 坐标位于零轴下方且 `height > 0`，无负 `height` SVG 属性告警 |
| **FIN-08** | 交互切换期别与模式切换 | 渲染 `FinancialTrendChart.vue`，点击/聚焦不同报告期柱列；点击「年度 / 全部报告期」切换按钮 | 顶部详情条实时更新为对应期的精确营收、归母净利与同比增速；模式切换后柱数量与口径提示同步更新 |
| **FIN-09** | `ReportReader.vue` 集成与引用点击联动 | 在 `ReportReader.vue` 渲染含东财财报与 `quant:dcf` 的 `ReportBundle`，点击财务趋势卡片上的引用角标 | 投研概览中同时展示 `FinancialTrendChart` 与交互式 `QuantSummaryPanel`；点击引用触发 `selectCitation` 事件打开对应证据 |
| **FIN-10** | 移动端 `390px` 与暗色/打印无溢出回归 | 检查 SVG `viewBox`、`w-full h-auto`、详情条布局与 `print:hidden` 控件类 | 无固定宽超 `390px` 导致横向溢出；无内联 `v-html` 或未转义文本 |
| **FIN-11** | `sec:statements` `statement: "all"`、`currency: null` 及港股非 12 月财年 | ① `sec:statements` 使用 `statement: "all"` 且含 `currency: null` 与 `USD` 混合；② 同 `filed` 日期合并取指标更全者；③ 港股 3 月/6 月财年（`reportDate: "2024-03-31"`, `reportType: "2024年报"`） | `statement: "all"` 正确提取营收/净利；`currency: null` 独立隔离并标 `currencyUnverified: true`；港股 `2024年报` 归类为 `annual`（不被 `03-31` 误判为 `q1`） |
| **FIN-12** | 零跨度 SVG 防除零、报告门禁与未引用证据溯源 | ① 仅 1 个有效 YoY 点或所有 YoY 相等 + 全 0 金额边界；② `plan: true` 或含 `missingCitations` 的报告；③ 同 `requestedTicker` 未引用冻结财报点击溯源按钮 | SVG 所有坐标均为有限数（零 `NaN`）；`plan` / 悬空引用报告不渲染财务趋势图；未引用冻结财报提供直达按钮并触发 `selectUnusedEvidence` 打开抽屉 |

---

## 4. 提交前整体验证门禁

按 Anchor `AGENTS.md §5` 执行：
1. `pnpm typecheck`（全 Monorepo 零错误）
2. `pnpm build`（`@anchor/shared` → `@anchor/bridge` → `@anchor/web` 全包编译通过）
3. `pnpm lint`（Biome 格式化与 `noRestrictedImports` 架构红线零告警）
4. `pnpm test`（全部单元测试通过，含上述新增 `dcf-interactive.test.ts`、`financial-trend-chart.test.ts` 与既有 `compute.test.ts`、`compute-tools.test.ts`、`evidence-view.test.ts`）
5. `pnpm test:e2e`（Playwright + Mock ACP 端到端回归通过）
