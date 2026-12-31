# P1 体验收尾 + 首页「我的持仓」一键「组合体检」技术设计

- **Feature Slug**: `polish-wrapup-and-portfolio-checkup`
- **Target Repo**: `Anchor` (`/Users/oolong/workspace/fintech/Anchor`)
- **Spec Path**: `docs/designs/polish-wrapup-and-portfolio-checkup/`
- **Scope**: 7 项 UX 收尾优化 + 1 项首页「我的持仓」一键「组合体检」能力（纯前端 6 项 + Bridge `evidence-view.ts` 安全摘要 1 项，零数据库 schema 变更，零 `@anchor/shared` 破坏性变更）。

---

## 1. 架构总览与改动文件清单

| 编号 | 功能模块 | 涉及文件 | 跨包 / Schema 影响 |
|---|---|---|---|
| **F1** | 连续引用胶囊折叠（`>= 4` 枚） | `apps/web/src/components/CitationGroup.vue`（新增）<br>`apps/web/src/components/ReportReferences.vue`<br>`apps/web/src/components/ResearchMarkdown.vue` | 无 |
| **F2** | `投委会结论` 指标基线对齐 + 底部/打印头显示实际模型名 | `apps/web/src/components/ExecutiveVerdictCard.vue`<br>`apps/web/src/components/ReportReader.vue`<br>`apps/web/src/components/ConversationTurn.vue`<br>`apps/web/src/App.vue`（按 `turn.agentId` 匹配 catalog） | 无 |
| **F3** | `Trace` 抽屉 `quant_calc` 中文指标摘要 | `apps/bridge/src/server/evidence-view.ts`<br>`apps/web/src/components/StageTimeline.vue` | 仅 Bridge `evidenceView()` 输出增加安全字段 `metricLabel`（无 DB / WS 协议变更） |
| **F4** | 访问 `/` 默认进入干净首页 | `apps/web/src/App.vue` | 无 |
| **F5** | 首页 6 张模板卡片优化（2 张零术语新手入口 + 自动大白话） | `apps/web/src/components/ChatComposer.vue`<br>`apps/web/src/App.vue` | 无 |
| **F6** | 设置页「跟随系统」主题 | `apps/web/src/composables/useAppearance.ts`<br>`apps/web/src/components/AppearanceSettings.vue`<br>`apps/web/src/App.vue` | 无（纯 `localStorage`） |
| **F7** | 右侧目录高亮灵敏度优化 | `apps/web/src/App.vue` | 无 |
| **F8** | 首页「我的持仓」一键「组合体检」 | `apps/web/src/utils/portfolio-checkup.ts`（新增纯函数）<br>`apps/web/src/App.vue` | 无（复用内置 `/portfolio-review` 技能） |

---

## 2. 详细设计

### F1. 连续引用胶囊折叠（`>= 4` 枚）

#### 2.1 公共组件：`apps/web/src/components/CitationGroup.vue`
- **Props**:
  - `sources: readonly CitationSource[]`（调用方需已按顺序去重）
  - `testIdPrefix?: string`（默认 `"citation-badge"`；`ReportReferences.vue` 传 `"overview-reference"`，保持既有 `data-testid` 100% 兼容）
  - `collapseThreshold?: number`（默认 `4`）
  - `previewCount?: number`（默认 `2`）
- **Emits**:
  - `select: [source: CitationSource]`
- **渲染规则**:
  1. 当 `sources.length < collapseThreshold`（即 1~3 枚）：直接逐枚渲染 `<CitationReference :test-id="`${testIdPrefix}-${source.n}`" />`，DOM 结构与现有完全一致。
  2. 当 `sources.length >= collapseThreshold`（即 `>= 4` 枚）：
     - 默认状态（`expanded = false`）：
       - 渲染前 `previewCount`（2）枚 `<CitationReference />`。
       - 紧跟 1 枚折叠胶囊按钮：
         - `data-testid="citation-cluster-toggle"`
         - `aria-expanded="false"`
         - `aria-label="展开其余 N 条引用来源"`
         - 展示文案：`+{{ hiddenCount }} 条来源`（`hiddenCount = sources.length - previewCount`）
         - 视觉风格与 `CitationReference` 保持同一行内基线对齐（`ml-0.5 mr-px inline-flex -translate-y-0.5 items-center rounded border border-primary/25 bg-primary/[0.08] px-1.5 py-0 text-[10px] font-medium leading-[1.3] text-primary tabular-nums transition-colors hover:border-primary/45 hover:bg-primary/15`）。
     - 展开状态（`expanded = true`）：
       - 原地展示全部 `sources` 对应的 `<CitationReference />`，每枚点击照常触发 `emit('select', source)` 打开 `CitationDrawer`。
       - 末尾附带紧凑收起按钮（`data-testid="citation-cluster-toggle"`，`aria-expanded="true"`，文案 `收起`）。
  3. 整个组件外层包裹在 `<span data-citation-group class="inline-flex flex-wrap items-center align-baseline">`。

#### 2.2 概览组件接入：`apps/web/src/components/ReportReferences.vue`
- 行内模式（L135–143，非 `grouped`）：将原有 `v-for="source in references"` 替换为：
  ```html
  <CitationGroup
    v-else-if="references.length"
    :sources="references"
    test-id-prefix="overview-reference"
    @select="emit('select', $event)"
  />
  ```
- 自动覆盖全部 6 个概览消费组件：`ExecutiveVerdictCard`、`AnalystsOverview`、`BullBearDebate`、`RiskExecutionPanel`、`TickerHeader`、`QuantSummaryPanel`。

#### 2.3 正文 Markdown 接入：`apps/web/src/components/ResearchMarkdown.vue`
- **混合 token 状态机**：重构 `textWithCitations(text: string)`（L104–140），严格按原文顺序逐 token 处理，绝不乱序或吞告警：
  1. 维护当前连续已解析引用簇 `cluster: CitationSource[] = []` 及 `seenInCluster = new Set<string>()`，定义辅助函数 `flushCluster()`：
     - 若 `cluster.length === 0` 则直接返回；
     - 若 `cluster.length >= 4`：输出 `h(CitationGroup, { sources: [...cluster], testIdPrefix: "citation-badge", onSelect: (s) => emit("selectCitation", s) })`；
     - 若 `cluster.length < 4`：逐枚输出 `h(CitationReference, ...)`；
     - 清空 `cluster` 与 `seenInCluster`。
  2. 扫描正则 `/\[([^\[\]]+)\]|<\s*(ev_[0-9a-f]{8})\s*>/gi` 的每个合法匹配项：
     - 检查上一段匹配末尾到当前匹配起点之间的文本 `before`：
       - 若 `cluster.length > 0` 且 `before` 包含**非空白字符**（`!/^[ \t]*$/.test(before)`）：先调用 `flushCluster()`，再推入处理完中文标点前空白的 `before`；
       - 若 `cluster.length > 0` 且 `before` 仅含空白：暂不推入该空白（等待继续合并簇；若当前匹配首 token 不是已解析 `CitationSource`，在 `flushCluster()` 后正常输出）。
     - 遍历当前匹配内的每个 `token`（保持原顺序）：
       - 若 `sourcesById.value.get(token)` 命中（已解析 `CitationSource`）：若 `!seenInCluster.has(source.evidenceId)` 则追加至 `cluster`（跨括号重复去重，去重后实际长度 `< 4` 不会误折叠）；
       - 若为 `missing` 或流式 `final === false` 的 `pending` token：**先立即调用 `flushCluster()`**，再独立输出对应的 `missing` / `pending` VNode（确保单括号混合 `[ev_1, ev_2, ev_missing, ev_3, ev_4]` 时保持原文顺序，且未核验/流式节点绝不被吞没或混入折叠胶囊）。
  3. 扫描结束处理 `tail` 文本前调用一次 `flushCluster()`，再推入清理完前导中文标点空白的 `tail`。
  4. 中文标点前多余空格清理逻辑（`CJK_PUNCT_LEADING_SPACE_RE` 及 `before.replace(/[ \t]+$/, "")`）保持原行为不变。
- **边界防护（必做）**：
  1. `splitLinkParts()`（L162–193）：增加 `child.type === CitationGroup` 判定为 `independent: true`，防止折叠胶囊按钮嵌套进 `<a>` 标签。
  2. `extractCleanCellText()`（L344–352）：在移除选择器列表中补充 `[data-citation-group]`，确保表格单元格内出现折叠胶囊时不影响数值列右对齐检测（`annotateNumericTableColumns`）。

---

### F2. `投委会结论` 指标基线对齐 + 底部/打印头显示实际模型名

#### 2.1 `ExecutiveVerdictCard.vue` 指标对齐
- **现状**（`apps/web/src/components/ExecutiveVerdictCard.vue` L42–51）：
  - 外层 `items-end`，左侧「投资评级」为 `text-3xl sm:text-[34px]`，右侧「建议仓位」「主观置信度（模型评估）」为 `text-base`，导致标签行高低错落、数值基线不齐。
- **调整方案**：
  - 将三项 KPI 统一放入顶部对齐的水平指标带：`class="mt-3.5 flex flex-wrap items-start justify-between gap-x-8 gap-y-3"`（或 3 列自适应布局：评级居左、次级指标 `<dl class="flex flex-wrap items-start gap-x-6 gap-y-2">` 居右）。
  - 统一三项指标的**标签行高度与样式**：均使用 `text-[11px] leading-4 text-muted-foreground`；
  - 统一数值行上边距 `mt-1` 与紧凑行高：
    - 「投资评级」：`research-heading text-2xl font-normal leading-none tracking-tight sm:text-[30px]`
    - 「建议仓位」「主观置信度（模型评估）」：`text-xl font-medium leading-none tracking-tight tabular-nums sm:text-2xl`
  - 视觉效果：三项指标的顶部标签严格齐平，数值体量层次清晰（主评级略大，次级数字醒目易扫读），窄屏换行时间距一致。
  - 所有 `data-testid`（`verdict-rating`、`verdict-position`、`verdict-confidence`）与文案格式完全保留。

#### 2.2 底部元信息与打印头统一显示实际模型名
- **`apps/web/src/components/ReportReader.vue`**：
  - 新增可选 prop：`modelLabel?: string | null`（默认 `null`）。
  - 新增计算属性：
    ```ts
    const displayModelName = computed(() => {
      const explicit = props.modelLabel ? sanitizeDisplayText(props.modelLabel).trim() : "";
      if (explicit) return explicit;
      return props.agentId ? humanAgentName(props.agentId) : "";
    });
    ```
  - 替换以下两处 `humanAgentName(agentId)` 为 `displayModelName`：
    - 打印头（L359）：`<span v-if="displayModelName">{{ safeGeneratedAt ? "· " : "" }}{{ displayModelName }}</span>`
    - 底部 footer（L741）：`<span v-if="displayModelName">{{ safeGeneratedAt ? "· " : "" }}{{ displayModelName }}</span>`
    - L742 的分隔点判断同步改为 `safeGeneratedAt || displayModelName`。
- **`apps/web/src/components/ConversationTurn.vue`**（L307–324）与 **`apps/web/src/App.vue`**（L2650）：
  - `App.vue` 传给 `<ConversationTurn>` 的 `:catalog` 按 `turn.agentId` 匹配对应引擎目录：`turn.agentId === "agy" ? agentModels.agy.catalog : turn.agentId === "codex" ? agentModels.codex.catalog : catalog`（历史跨引擎多轮切换时准确解析各自模型名称；未命中时 `modelConfigLabel` 自然回退清洗后的 `modelId`）。
  - `ConversationTurn.vue` 新增计算属性：
    ```ts
    const reportModelLabel = computed<string | null>(() => {
      const modelId = props.turn.actualConfig?.modelId;
      if (!modelId) return null;
      return modelConfigLabel(props.catalog, modelId, props.turn.actualConfig?.effortId);
    });
    ```
  - 透传给 `<ReportReader :model-label="reportModelLabel" ... />`。
- **兼容性**：
  - 当 `turn.actualConfig?.modelId` 存在（如 Codex 实际运行 `Qwen4-35B-A3B`）时，报告底部和打印头统一显示清洗后的实际模型名（如 `Qwen4-35B-A3B · medium` 或 `Qwen4-35B-A3B`），不再显示泛称 `Codex`；
  - 当历史轮次无 `actualConfig.modelId` 或单测直接挂载 `ReportReader` 未传 `modelLabel` 时，自动回退 `humanAgentName(agentId)`（`"Codex"` / `"Antigravity"`），既有 `report-reader.test.ts` 全部通过。

---

### F3. `Trace` 抽屉 `quant_calc` 中文指标摘要

#### 3.1 Bridge 侧安全提取：`apps/bridge/src/server/evidence-view.ts`
- **设计原则**：
  - **严格静态白名单隔离**：**禁止**将 `metricLabel` 加入 `computeFields` 做通用透传！绝不向前端透出原始 `expression` 字符串、内部变量名或任意未校验字符串。
  - **历史会话兼容**：SQLite 已完整落库 `record.rawPayload.expression`，因此在 `evidenceView(record)` 视图投影层动态推导 `metricLabel`，新旧会话同时生效，无需改动数据库 schema 或 `tool.called` 事件结构。
- **静态枚举白名单与提取函数**：
  - 定义只读规则表 `QUANT_CALC_METRIC_RULES: ReadonlyArray<readonly [RegExp, string]>` 及由其生成的静态允许值集合 `ALLOWED_QUANT_CALC_METRIC_LABELS: ReadonlySet<string>`。
  - 导出纯函数 `inferQuantCalcMetricLabel(rawPayload: unknown): string | undefined`：
    1. 若 `rawPayload` 不是普通对象，返回 `undefined`。
    2. **幂等重投影支持**：若 `typeof rawPayload.metricLabel === "string"` 且 `ALLOWED_QUANT_CALC_METRIC_LABELS.has(rawPayload.metricLabel)`，直接返回该白名单值（**若为伪造/任意字符串，因不在 Set 内将被直接拒绝并丢弃**）。
    3. 读取 `rawPayload.expression`（非字符串或空串返回 `undefined`），转为小写后按**高特异性优先**且带词边界 `\b` 的有序白名单正则匹配：
       - 估值倍数：
         - `/\b(?:forward_?pe|fwd_?pe)\b/` → `"远期市盈率 (Forward PE)"`
         - `/\bpe(?:_?ratio)?\b|\bprice\s*\/\s*(?:diluted_?)?eps\b/` → `"市盈率 (PE)"`
         - `/\bpb(?:_?ratio)?\b|\bprice\s*\/\s*(?:bvps|book_?value)\b/` → `"市净率 (PB)"`
         - `/\bps(?:_?ratio)?\b|\b(?:market_?cap|price)\s*\/\s*(?:rev|revenue|sales)\b/` → `"市销率 (PS)"`
         - `/\bev_?ebitda\b|\bev\s*\/\s*ebitda\b/` → `"企业价值倍数 (EV/EBITDA)"`
         - `/\bpeg\b/` → `"市盈增长比 (PEG)"`
       - 盈利能力与回报：
         - `/\broe\b|\bnet_?income\s*\/\s*(?:avg_?)?(?:shareholders_?)?equity\b/` → `"净资产收益率 (ROE)"`
         - `/\broa\b|\bnet_?income\s*\/\s*(?:avg_?)?(?:total_?)?assets\b/` → `"总资产收益率 (ROA)"`
         - `/\broic\b/` → `"投入资本回报率 (ROIC)"`
         - `/\bgross_?(?:profit|margin)\b|\b(?:rev|revenue)\b.*\b(?:cogs|cost_?of_?rev)\b/` → `"毛利率"`
         - `/\boperating_?(?:income|profit|margin)\b|\bebit\s*\/\s*(?:rev|revenue)\b/` → `"营业利润率"`
         - `/\bnet_?(?:profit_?)?margin\b|\bnet_?income\s*\/\s*(?:rev|revenue)\b/` → `"净利率"`
         - `/\bebitda_?margin\b|\bebitda\s*\/\s*(?:rev|revenue)\b/` → `"EBITDA 利润率"`
       - 成长性：
         - `/\b(?:rev|revenue|sales)\b.*\b(?:growth|yoy|qoq|cagr)\b|\(\s*rev\w*\s*-\s*rev\w*\s*\)\s*\/\s*rev\w*/` → `"营收增速"`
         - `/\b(?:net_?income|profit|earnings|eps)\b.*\b(?:growth|yoy|qoq|cagr)\b|\(\s*(?:ni|net_?income|eps)\w*\s*-\s*(?:ni|net_?income|eps)\w*\s*\)\s*\/\s*(?:ni|net_?income|eps)\w*/` → `"利润增速"`
       - 现金流与资产负债：
         - `/\bfcf_?yield\b|\bfcf\s*\/\s*market_?cap\b/` → `"自由现金流收益率"`
         - `/\bfcf_?margin\b|\bfcf\s*\/\s*(?:rev|revenue)\b/` → `"自由现金流利润率"`
         - `/\bfcf\b|\boperating_?cash_?flow\s*-\s*(?:abs\s*\()?\s*capex\b|\bocf\s*-\s*capex\b/` → `"自由现金流 (FCF)"`
         - `/\bnet_?debt\b|\b(?:total_?)?debt\s*-\s*cash\b/` → `"净债务"`
         - `/\bdebt_?to_?equity\b|\b(?:total_?)?debt\s*\/\s*equity\b/` → `"资产负债率 / 债务权益比"`
         - `/\binterest_?coverage\b|\bebit\s*\/\s*interest\b/` → `"利息保障倍数"`
         - `/\bcurrent_?ratio\b|\bcurrent_?assets\s*\/\s*current_?liabilities\b/` → `"流动比率"`
       - 组合、估值空间与价格区间：
         - `/\b(?:upside|downside)\b|\b(?:target|intrinsic|fair)\w*\s*-\s*(?:price|spot|close)\b/` → `"估值涨跌空间"`
         - `/\bweight\b|\bmarket_?value\s*\/\s*total\w*\b/` → `"持仓权重测算"`
         - `/\bspread\b|\b10y\b.*\b(?:2y|3m)\b/` → `"利差测算"`
         - `/\bdrawdown\b|\b(?:close|price)\s*-\s*high\w*\b/` → `"区间回撤 / 距离高点"`
         - `/\bdividend_?yield\b|\bdiv\w*\s*\/\s*price\b/` → `"股息率"`
         - `/\bcagr\b|\bpow\s*\(|(?:\^|\*\*)\s*\(\s*1\s*\//` → `"复合年化增速 (CAGR)"`
    4. 未命中任何白名单规则时返回 `undefined`（不猜测、不透出原表达式）。
- **注入投影结果**：在 `evidenceView()`（L1637 附近）仅当 `record.kind === "compute" && record.source === "quant:calc"` 时调用 `const calcMetricLabel = inferQuantCalcMetricLabel(record.rawPayload);`，并在守卫 `payload !== null && typeof payload === "object" && !Array.isArray(payload)` 后合并 `...(calcMetricLabel ? { metricLabel: calcMetricLabel } : {})`。非 `quant:calc` 记录永远不会输出 `metricLabel`。

#### 3.2 前端展示：`apps/web/src/components/StageTimeline.vue`
- 在 `<script setup>` 中建立 `evidenceMetricLabelById` 计算属性：
  - 遍历 `progress.value.evidence`（即当前 `events` 中的 `evidence.recorded`），读取 `rawPayload?.metricLabel`（限定 `typeof === "string"` 且非空），建立 `Map<string, string>`。
- 在 `groupedToolItems`（L175–191，`props.trace === true` 分支）：
  - 若 `item.toolName === "quant_calc"` 且 `item.evidenceId` 命中 `evidenceMetricLabelById`，将展示文案组合为：
    - `label = `${toolDisplayLabel(item.toolName)} · ${metricLabel}``（例如：`计算核心财务与估值指标 · 市盈率 (PE)`）；
    - 无命中时保持原样 `"计算核心财务与估值指标"`。
- 嵌入式非 Trace 折叠视图（`props.trace === false`）保持原有同类合并分组逻辑（`×7`），零影响既有 `live-streaming-settings.test.ts`。

---

### F4. 访问 `/` 默认进入干净首页

- **位置**：`apps/web/src/App.vue` L1369–1375（`initializeWorkbench()`）。
- **改动**：
  ```ts
  const routeSessionId =
    route?.name === "session" && typeof route.params.id === "string" ? route.params.id : null;
  const targetId =
    routeSessionId ?? (route ? null : readPersistedSessionId());
  ```
- **行为矩阵**：
  - 浏览器访问 `/`（`route.name === "home"`）：`targetId = null`，始终进入干净首页（`research-home`），不再自动恢复上次会话。
  - 浏览器在 `/sessions/:id` 刷新（`route.name === "session"`）：`routeSessionId = id`，正常恢复当前会话、事件流与报告。
  - 浏览器在 `/settings/:tab` 刷新（`route.name === "settings"`）：`targetId = null`，停留在设置页。
  - 无路由环境（`route === null`）：保持原有降级逻辑兼容纯组件测试。

---

### F5. 首页 6 张模板卡片优化（2 张零术语新手入口）

#### 5.1 `ChatComposer.vue` 支持受控 `plainLanguage`
- 新增可选 prop `plainLanguage?: boolean`（默认 `undefined`）与 emit `"update:plainLanguage": [value: boolean]`。
- 将 `plainLanguageMode` 调整为受控/非受控兼容写法：
  - 若 `props.plainLanguage !== undefined`，以 `props.plainLanguage` 为准，点击切换时 `emit("update:plainLanguage", !props.plainLanguage)`；
  - 若未传入（既有调用方与单测），继续使用内部 `ref(false)`，零破坏。

#### 5.2 `App.vue` 替换 2 张新手模板卡片
- `QuickExample` 接口新增 `plainLanguage?: boolean`。
- 保持总数为 **6 张**（不拉长首屏），保留 `[0]`（AAPL 深度）、`[1]`（NVDA 速览，兼容 `report-reader.test.ts:665`）、`[4]`（腾讯控股 0700.HK）、`[5]`（阿里巴巴 9988.HK），替换 `[2]` 和 `[3]` 为 2 张零术语新手卡片：
  - `[2]`：
    - `category`: `"新手入门"`
    - `title`: `"投入 3 万元买英伟达，最坏可能亏多少？"`
    - `subtitle`: `"大白话解读 · 历史最大回撤 · 风险底线"`
    - `ticker`: `"NVDA"`
    - `skillId`: `"risk-assessment"`
    - `plainLanguage`: `true`
    - `prompt`: `"如果我现在投入 3 万元人民币买入英伟达 (NVDA)，请结合历史波动与最大回撤帮我算算最坏情况下大概会亏多少钱，有哪些必须警惕的风险？请用通俗大白话讲清楚。"`
  - `[3]`：
    - `category`: `"新手入门"`
    - `title`: `"贵州茅台现在贵不贵？普通人值不值得买？"`
    - `subtitle`: `"大白话解读 · 估值高低 · 买卖参考"`
    - `ticker`: `"600519.SS"`
    - `skillId`: `"company-snapshot"`
    - `plainLanguage`: `true`
    - `prompt`: `"请用通俗大白话帮我分析贵州茅台 (600519.SS)：现在这个价格算贵还是便宜？公司赚钱能力稳不稳？普通投资者现在值不值得考虑？"`
- `App.vue` 新增 `const researchPlainLanguage = ref(false);`，绑定至首页 `<ChatComposer v-model:plain-language="researchPlainLanguage" ... />`；
- `applyQuickExample(example)` 中同步设置 `researchPlainLanguage.value = example.plainLanguage === true;`；`goHome()` 与 `handleCreateSession()` 成功后重置 `researchPlainLanguage.value = false`。

---

### F6. 设置页「跟随系统」主题

#### 6.1 `apps/web/src/composables/useAppearance.ts`
- 类型扩展：`export type ThemeMode = "light" | "dark" | "system";`
- `theme = ref<ThemeMode>("light")`（首次访问无 `localStorage` 时仍默认 `"light"`，满足方案 A）。
- 读取 `localStorage.getItem("anchor.theme")`：若为 `"dark"` 或 `"system"` 则采用，否则回退 `"light"`。
- 系统暗色监听：
  - 新增 `systemDark = ref(false)`；
  - 初始化时检查 `typeof window.matchMedia === "function"`，读取 `const mq = window.matchMedia("(prefers-color-scheme: dark)")`，设 `systemDark.value = mq.matches`，并注册 `mq.addEventListener?.("change", onMediaChange)`（兼容旧式 `addListener`），当系统配色切换时实时更新 `systemDark.value`。
- `isDark = computed(() => theme.value === "dark" || (theme.value === "system" && systemDark.value))`。
- `stopAppearanceWatch = watch([theme, systemDark, redUp], ...)`（不依赖冗余派生 computed `isDark`，避免同一次 `theme` 切换触发两次 sync 写入）：
  - DOM `root.classList.toggle("dark", isDark.value)`（保留 `data-theme-changing` 防闪烁逻辑）；
  - `localStorage.setItem("anchor.theme", theme.value)`（持久化 `"light" | "dark" | "system"`）。
- **单测隔离与清理**：导出 `resetAppearance()`：
  - 调用 `mediaQuery?.removeEventListener?.("change", onMediaChange)`（兼容 `removeListener`）清理系统主题监听；
  - 调用 `stopAppearanceWatch?.()` 停止旧 watch handle；
  - 重置 `initialized = false`、`theme.value = "light"`、`systemDark.value = false`、`redUp.value = true`。
- `App.vue` L2844：`<Toaster :theme="isDark ? 'dark' : 'light'" position="top-right" />`（从 `useAppearance()` 解构 `isDark`）。

#### 6.2 `apps/web/src/components/AppearanceSettings.vue`
- 主题网格由 `sm:grid-cols-2` 调整为 `sm:grid-cols-3`，保留既有 `data-testid="theme-light"`（温润浅色）与 `data-testid="theme-dark"`（深色终端），新增第 3 张卡片：
  - `data-testid="theme-system"`
  - `aria-label="跟随系统"`
  - `:aria-pressed="theme === 'system'"`
  - 图标：`Monitor`（来自 `lucide-vue-next`）
  - 预览图：左半浅色 + 右半深色斜切/拼色迷你终端预览
  - 标题：`跟随系统`，选中态显示 `当前使用` 徽标。

---

### F7. 右侧目录高亮灵敏度优化

- **位置**：`apps/web/src/App.vue` L1032–1089。
- **改动**：
  1. `resolveTocElement(container: HTMLElement, item: TocItem)`：
     - 优先使用最新一轮容器：`const latestId = latestCompletedTurn.value?.id; const scope = (latestId ? container.querySelector<HTMLElement>(`[data-turn-id="${latestId}"]`) : null) ?? container;`
     - 若有 `item.selector`，先在 `scope` 查找，找不到再回退 `container`；
     - 若为 Markdown 标题，在 `scope.querySelectorAll("article h1, article h2, article h3")` 查找：先做完整规范化文本匹配（`el.textContent?.trim() === item.label.trim()`），再回退前缀匹配（`includes(item.label.slice(0, 10).trim())`），最后才回退 `container`。
  2. `updateActiveTocFromScroll()`：
     - **触底兜底**：若 `container.scrollHeight > container.clientHeight && container.scrollTop + container.clientHeight >= container.scrollHeight - 24`，直接设 `activeTocId.value = items[items.length - 1]?.id ?? null` 并返回。
     - **动态视口阈值**：将硬编码 `+ 140` 改为 `const offset = Math.max(140, Math.min(260, Math.round(container.clientHeight * 0.28))); const threshold = container.getBoundingClientRect().top + offset;`。

---

### F8. 首页「我的持仓」一键「组合体检」

#### 8.1 纯函数工具：`apps/web/src/utils/portfolio-checkup.ts`
- `buildPortfolioCheckupPrompt(portfolio: PortfolioSnapshot): string`
  - 遍历**全部** `portfolio.positions`（不截断前 6 条），每条格式化为清晰易读的单行摘要，例如：
    `- AAPL（Apple Inc.）：100 股，现价 228.50 USD，成本价 180.00 USD，市值 22,850.00 USD，权重 45.2%，累计盈亏 +26.94%`
    （对缺失的可选字段 `name`/`lastPrice`/`costPrice`/`marketValue`/`weightPct`/`pnlPct` 优雅省略，不输出 `null`/`NaN`/`undefined`）。
  - 若存在 `portfolio.totalMarketValue` 或 `portfolio.cashBalance`，附加总市值与现金余额汇总行。
  - 末尾附带明确分析诉求：要求结合 `/portfolio-review` 框架，从**仓位集中度与相关性风险、单标的波动与风险贡献占比、历史最大回撤与尾部风险、以及具体调仓与风控建议**四个维度完成全面组合体检。
  - 空持仓（`positions.length === 0`）返回空字符串 `""`。

#### 8.2 首页入口与交互：`apps/web/src/App.vue`
- **位置**：`home-market-pulse` 标题栏（L2133–2159），仅当 `bridge.portfolio.value?.positions.length` 为真时渲染（空持仓自动隐藏）。
- **按钮设计**：
  - `data-testid="home-portfolio-checkup-btn"`
  - 紧凑主操作胶囊按钮（如 `Stethoscope` / `Activity` 图标 + 文案 `一键组合体检`），位于标题栏右侧（在「管理数据源 →」左侧，保持单行对齐、移动端可 `flex-wrap`）。
  - `:disabled="!selectionReady || submittingSession || availableAgentCount === 0"`
  - `:title="checkupDisabledReason || '携带当前全部持仓发起一键组合体检'"`（未就绪时提供明确原因提示，如 `"正在准备本地 AI 引擎..."` / `"请先在设置中配置可用 AI 引擎"`）。
- **点击处理 `handlePortfolioCheckup()`**：
  1. 守卫：若 `!bridge.portfolio.value?.positions.length` 或 `!selectionReady.value` 或 `submittingSession.value`，直接返回。
  2. 调用 `buildPortfolioCheckupPrompt(bridge.portfolio.value)` 构造提示词。
  3. 直接调用 `handleCreateSession({ prompt, mode: "auto", agentId: selectedAgentId.value, skillId: "portfolio-review" })`（不传 `ticker`，复用既有会话创建、路由跳转 `/sessions/:id` 与 WS 订阅完整链路）。

---

## 3. 安全与合规核查

1. **零敏感信息与协议黑话泄露**：
   - `quant_calc` 摘要仅通过服务端白名单映射输出纯中文金融术语，原始 `expression` 与变量名不暴露到前端 DOM / WS 事件。
   - 组合体检 Prompt 经 `sanitizeDisplayText` 处理持仓名称，仅传递用户本地已同步的持仓数值，不携带任何券商凭证。
2. **零 XSS 风险**：
   - `CitationGroup.vue` 与 `ReportReader.vue` 全部文本插值走 Vue 文本绑定或 `sanitizeDisplayText`。
3. **向后兼容**：
   - 所有新增 props（`ReportReader.modelLabel`、`ChatComposer.plainLanguage`、`QuickExample.plainLanguage`）均为可选，既有单测与 E2E 零回归。
