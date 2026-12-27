# Anchor UX 精修、Qwen 可靠性加固与 SEC EDGAR 免费财报兜底设计方案

- **Feature Slug**: `ux-polish-qwen-reliability`
- **Target Branch**: `feat/ux-polish-qwen-reliability`
- **Scope**: 需求组 A（P0 止血）、需求组 B（P1 去工程化/主题统一/专题卡片/布局微交互）、需求组 C（SEC EDGAR 免费财报兜底）
- **Architecture Compliance**: 严格遵循 `AGENTS.md` 单向包依赖（`@anchor/shared` → `@anchor/bridge` / `@anchor/web`，前端禁引后端）、Pre-Zod 引用解析、无 Pinia、Biome 零告警与核心安全模块 >=85% 分支覆盖率。

---

## 需求组 A：P0 止血设计

### A1. `quant_*` 工具 3 次连续失败熔断与参数容错

#### 根因定位
1. **无熔断机制**：`apps/bridge/src/mcp/server.ts` 中 `RunContext`（L313-332）和 `handleQuantTool`（L2965-3005）没有按工具记录连续失败次数。Qwen4-35B-A3B 在 `/performance-comparison` 中因跨市场交易日历不重合（`comparableDates` L1765-1786）或引用传参格式错误，反复重试 `quant_risk`（失败 21 次）和 `quant_series`（失败 9 次），耗尽工具配额并拖垮研究时长。
2. **常见参数容错与纠错引导不足**：`apps/bridge/src/mcp/compute-tools.ts` 中 `normalizeQuantInputArgs`（L1489-1583）与 `asWholeObjectRef`（L1431-1458）仅处理顶层 `evidenceId` 和纯 `{ ref }`；当模型在 `quant_series.series[]` 中传入 `{ label, evidenceId }`、`evidenceIds: ["ev_..."]`，或在 `quant_risk` 的 `asset`/`benchmark`/`series` 内传入 `{ evidenceId }` 时会直接报错，且错误信息未附带最短可复制的正确调用示例。

#### 改造方案
1. **Per-Run 连续失败熔断（`apps/bridge/src/mcp/server.ts`）**
   - 在 `RunContext` 新增 `consecutiveQuantFailures: Map<string, number>`（创建 run 时初始化为 `new Map()`）。
   - 定义常量 `QUANT_CIRCUIT_BREAKER_THRESHOLD = 3`。
   - 在 `handleQuantTool` 入口：
     - 若 `(run.consecutiveQuantFailures.get(toolName) ?? 0) >= QUANT_CIRCUIT_BREAKER_THRESHOLD`，**不调用 `executeQuantTool`**，直接返回结构化熔断响应：
       ```json
       {
         "error": "Tool \"quant_risk\" circuit breaker is open after 3 consecutive failures in this run.",
         "code": "CIRCUIT_OPEN",
         "toolName": "quant_risk",
         "consecutiveFailures": 3,
         "guidance": "Do NOT retry this tool in this run. Proceed with available evidence and disclose uncomputed metrics as a limitation."
       }
       ```
       并返回 `{ failed: true, errorMessage: ... }`。
     - 若 `executeQuantTool` 成功（`execution.ok === true`），重置 `run.consecutiveQuantFailures.set(toolName, 0)`。
     - 若失败，`const next = prev + 1; run.consecutiveQuantFailures.set(toolName, next);`。
       - 当 `next >= QUANT_CIRCUIT_BREAKER_THRESHOLD` 时，立即返回 `code: "CIRCUIT_OPEN"`，同时携带 `lastError: execution.error` 与 `guidance`，明确告知模型禁止再重试并降级继续撰写报告。
       - 当 `next < 3` 时，返回原错误并附带该工具的单行 `example` 纠错示例。
2. **参数容错与单行纠错示例（`apps/bridge/src/mcp/compute-tools.ts`）**
   - 在不违背 `AGENTS.md` §1.7 价格溯源不变量的前提下，扩展 `asWholeObjectRef`：支持 `{ evidenceId: "ev_<8hex>", label? }` 与 `{ priceHistoryEvidenceId: "ev_<8hex>", label? }` 自动归一化为 canonical whole-object ref（`{ ref, ...(path?), ...(label?) }`）。
   - 在 `normalizeQuantInputArgs` 中为 `quant_series` 支持顶层 `evidenceIds: ["ev_1", "ev_2"]` 自动映射为 `series: [asWholeObjectRef(id), ...]`。
   - 新增 `QUANT_TOOL_EXAMPLES: Record<QuantToolName, string>` 映射表，在 `QuantToolExecutionFailure` 中可选返回 `example?: string`（例如 `quant_risk`: `'{"evidenceId":"ev_a1b2c3d4"}' 或 '{"evidenceId":"ev_a1b2c3d4","benchmarkEvidenceId":"ev_e5f6a7b8"}'`；`quant_series`: `'{"operation":"align","series":[{"ref":"ev_a1b2c3d4","label":"AAPL"},{"ref":"ev_e5f6a7b8","label":"MSFT"}]}'`），在 `INVALID_ARGUMENTS` / `INVALID_REFERENCE` / `PATH_NOT_FOUND` 时透出。

---

### A2. `ClarificationCard` 点选预设选项后提交按钮仍禁用 Bug

#### 根因定位
- `apps/web/src/components/ClarificationCard.vue`（L65-75）：
  ```ts
  if (opt?.custom === true) {
    return trimmedCustom.length > 0;
  }
  ```
- 当小模型（如 Qwen）调用 `ask_user` 时，常错误地将具体预设选项（如 `AAPL`）甚至全部选项都标为 `custom: true`（模型将其误解为“允许用户自定义补充”），导致用户点击 `AAPL` 后 `opt.custom === true` 分支强制要求 `trimmedCustom.length > 0`，提交按钮持续禁用。

#### 改造方案
1. **前端防御性判定（`apps/web/src/components/ClarificationCard.vue`）**
   - 新增辅助函数 `requiresCustomText(question: ClarificationQuestion, opt: ClarificationOption | undefined): boolean`：
     - 仅当 `opt?.custom === true` **且** `question.options.some((o) => !o.custom)` **且** 该选项文案属于开放占位类（如 `/其他|自定义|手动|other|custom/i.test(opt.label)`）时，才强制要求填写 `customTexts[question.id]`；
     - 否则点选任意具体预设选项（如 `AAPL`）即判定 `isQuestionAnswered(question) === true`，立即激活「提交并继续研究」按钮（同时仍保留自定义输入框供用户可选补充）。
   - 当确实选中“其他/自定义”且未输入文本时，在输入框下方显示温和提示 `"请输入您的具体说明后即可提交"` 并自动聚焦输入框。
2. **工具契约提示加固（`apps/bridge/src/mcp/server.ts`）**
   - 在 `ASK_USER_TOOL_DEFINITION` 的 `options[].custom` 描述中明确：`Only set custom: true on a single catch-all "Other / Custom" option; concrete choices like "AAPL" MUST have custom: false.`

---

### A3. `MetricTooltip`（`市值 ?`）点击与悬停失效

#### 根因定位
1. **Hover + Click 竞态**：`apps/web/src/components/MetricTooltip.vue`（L35-51, L80-95）在父 `<span>` 监听 `@mouseenter="handleEnter"`，在按钮上监听 `@click.stop="handleToggle"`。鼠标移到 `市值 ?` 上准备点击时，`mouseenter` 先将 `open` 设为 `true`，紧接着 `click` 触发 `open = !open` 将其立刻关闭！
2. **祖先容器裁切**：浮层使用 `absolute bottom-full left-0 z-[70]`，在 `TickerHeader.vue` 或卡片存在 `overflow-hidden` / `overflow-x-hidden` 或靠近视口顶部时会被截断。

#### 改造方案
- 重构 `apps/web/src/components/MetricTooltip.vue`：
  - 将单一 `open` 拆分为 `hovered` 与全局互斥 `pinnedTooltipId`（`open = hovered || pinned`）：
    - `mouseenter` 仅设 `hovered = true`；`mouseleave` 延迟 140ms 设 `hovered = false`（若 `pinned` 为真则不关闭）。
    - `@click.stop` 仅切换 `pinned` 状态：若尚未 pinned，则设为 `pinned = true`（即便此时已因 hover 展开，点击也会将其**钉住**而非瞬间关闭）；再次点击或点击外部 / 按 `Esc` 关闭。
  - 使用 `<Teleport to="body">` + `position: fixed` 渲染浮层，打开时根据 `triggerRef.getBoundingClientRect()` 计算坐标（默认置于触发器上方 8px，若顶部空间不足自动翻转至下方，左右自动钳位在 `[12px, window.innerWidth - width - 12px]` 内），并在窗口 `scroll`/`resize` 时更新或关闭，彻底杜绝裁切。

---

### A4. 底部悬浮追问栏下方穿帮缝隙

#### 根因定位
- `apps/web/src/App.vue`（L2258-2263）：`followup-composer-dock` 容器使用 `class="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-5 pt-2 sm:px-8 print:hidden"`，底部 `pb-5` 区域完全透明，正文滚过追问栏下方时会从缝隙穿帮露出。

#### 改造方案
- 在 `apps/web/src/App.vue` 的 `followup-composer-dock` 上增加全宽自底向上渐隐承托层：
  - `bg-gradient-to-t from-background via-background/95 to-transparent pt-7 pb-4`（底部实色 `bg-background` 完全遮住下方穿帮，上方平滑过渡不生硬）。
  - 检查上方滚动容器的底部留白，确保最末段内容（含追问推荐芯片）可完整滚出悬浮栏上方（`pb-44`）。

---

### A5. `CitationDrawer` 中文科目映射（Longbridge / Yahoo / FRED）

#### 根因定位
1. **Longbridge 显示 `"财务指标 1..8"`**：`apps/bridge/src/server/evidence-view.ts`（L118）白名单仅保留 `["indicators", "indicator_value", "yoy", "currency"]`，物理剔除了 `indicator_name`、`name`、`code`、`unit`、`report_date`、`fiscal_year`、`period`，导致 `CitationDrawer.vue`（L191）总是回退到 `财务指标 ${index + 1}`。
2. **Yahoo 显示 `modules.defaultKeyStatistics.*`、FRED 显示 `periods[0].observationAt`**：`apps/web/src/utils/finance-glossary.ts` 的 `PAYLOAD_FIELD_LABELS` 未剥离 `modules.<moduleName>.` 路径前缀，也未覆盖常见 Yahoo 估值/财务指标和 FRED 序列字段；`CitationDrawer.vue` 对 `periods[]` 对象数组走通用递归展开，输出原始路径键。

#### 改造方案
1. **Bridge 安全白名单补全（`apps/bridge/src/server/evidence-view.ts`）**
   - L118 扩展 `"longport:financial_report_latest"` 与 `"longport:financial_report"` 白名单，补充安全元数据字段：`indicator_name`、`name`、`code`、`unit`、`report_date`、`fiscal_year`、`period`、`period_type`、`statement_type`（仍经字符串清洗，不透传任意未知对象）。
2. **前端科目映射与结构化展示（`apps/web/src/utils/finance-glossary.ts` + `apps/web/src/components/CitationDrawer.vue`）**
   - `humanizePayloadField` 先剥离 `modules.<module>.` 前缀（如 `modules.defaultKeyStatistics.enterpriseValue` → `enterpriseValue`）再查 `PAYLOAD_FIELD_LABELS`。
   - 扩充 `PAYLOAD_FIELD_LABELS` 覆盖：
     - Yahoo 常见字段：`enterpriseValue`（企业价值）、`enterpriseToEbitda`（EV/EBITDA）、`enterpriseToRevenue`（EV/营收）、`priceToBook`（市净率）、`bookValue`（每股净资产）、`beta`（贝塔系数）、`profitMargins`（净利率）、`operatingMargins`（营业利润率）、`grossMargins`（毛利率）、`returnOnEquity`（净资产收益率 ROE）、`returnOnAssets`（总资产收益率 ROA）、`debtToEquity`（资产负债率 / 债务权益比）、`revenueGrowth`（营收增速）、`earningsGrowth`（盈利增速）、`totalRevenue`（营业收入）、`freeCashflow`（自由现金流）、`operatingCashflow`（经营现金流）、`totalCash`（现金及等价物）、`totalDebt`（总债务）、`heldPercentInstitutions`（机构持股比例）、`heldPercentInsiders`（内部人持股比例）、`targetMeanPrice`（分析师目标均价）、`recommendationKey`（综合评级）等。
     - FRED / 宏观字段：`seriesId`（序列代码）、`frequency`（发布频率）、`unit`（计量单位）、`observationAt`（观测日期）、`releaseAt`（发布时间）、`period`（统计期）。
     - SEC 财报字段（配合 C11）：`cik`、`form`、`filed`、`periodEnd`、`revenue`、`netIncome`、`operatingCashFlow`、`capex`、`freeCashFlow`、`totalAssets`、`totalLiabilities`、`stockholdersEquity`、`totalDebt`、`cashAndEquivalents`。
   - 在 `CitationDrawer.vue` 中为 `macro:series` 的 `periods[]` 数组增加专用摘要分支：展示最新一期（`最新观测值` + `最新观测日期`）以及样本区间（`共 N 期，YYYY-MM-DD ~ YYYY-MM-DD`），不再铺出 `periods[0].observationAt` 原始键。

---

### A6. 涨跌红绿与系统状态点解耦 + 持仓口径

#### 根因定位
1. `apps/web/src/components/SidebarNav.vue`（L113-163）中 `statusDotClass` 对 `COMPLETED` 用 `bg-emerald-500`、`FAILED` 用 `bg-destructive`；`envDotClass` 对 `ok` 用 `bg-emerald-500`。这与红涨绿跌/绿涨红跌的金融行情色语义冲突。
2. `apps/web/src/App.vue`（L1855-1875）的「我的持仓」胶囊左侧带 `bg-primary` 小圆点，且百分比未标注口径（用户易混淆为当日涨跌幅 vs 持仓累计盈亏）。

#### 改造方案
1. **状态点语义解耦（`apps/web/src/components/SidebarNav.vue`）**
   - `statusDotClass`：
     - `COMPLETED`：`bg-muted-foreground/45`（安静中性态，不抢金融涨跌色）
     - `RUNNING`：`animate-pulse bg-primary`（品牌强调色）
     - `AWAITING_CLARIFICATION`：`bg-amber-500`（待用户介入）
     - `PAUSED_QUOTA` / `INTERRUPTED`：`bg-amber-500/80`
     - `FAILED`：`bg-amber-700 dark:bg-amber-400`（琥珀告警色，不与行情红/绿混淆）
   - `envDotClass`：
     - `ok`：`bg-primary`
     - `warn`：`bg-amber-500`
     - `error`：`bg-amber-700 dark:bg-amber-400`
   - 同步排查 `ReportReader.vue` L255 / `ClarificationCard.vue` L237 的 `text-emerald-600` 完成态对勾图标，统一收敛为 `text-primary` 或 `text-muted-foreground`，确保全站红/绿（`--color-bull` / `--color-bear`）**严格仅用于涨跌与盈亏**。
2. **持仓胶囊口径明确（`apps/web/src/App.vue`）**
   - 移除 `home-market-pulse` 胶囊内的 `<span v-if="item.isHeld" class="h-1.5 w-1.5 rounded-full bg-primary" />` 圆点。
   - 在「我的持仓」条目标题旁明确标注口径标签 `持仓盈亏`，胶囊内持仓项显示 `盈亏 +12.34%`（带 `title="持仓累计盈亏率"`），而非持仓的“自选脉搏/热门标的”保持当日涨跌幅口径。

---

## 需求组 B：P1 去工程化、主题统一与 Mercury 质感

### B7. UI 主题色调统一（对标 Mercury）

#### 改造方案（`apps/web/src/index.css` + 核心组件样式 token 收拢）
1. **浅色模式（Alabaster / Warm Stone）**：
   - `--background: 40 20% 97.6%`（温润米白画布 `#FAF9F7`）
   - `--card: 0 0% 100%`（纯白卡片，靠 1px 发丝线与极轻阴影区分层级）
   - `--secondary / --muted: 38 14% 94%`（Warm Stone 表面 `#F2F0EC`）
   - `--border: 36 10% 88.5%`（发丝线边框）
   - 单一主强调色 `--primary: 178 64% 24%`（深青绿，不混杂多余蓝/紫强调色）
2. **深色模式（Deep Slate / Obsidian）**：
   - `--background: 220 22% 7%`（Obsidian `#0E1117`）
   - `--card: 220 18% 10%`（Deep Slate `#151921`）
   - `--popover: 220 18% 12.5%`
   - `--border: 218 14% 18%`
   - `--primary: 174 56% 48%`
3. **统一动效与数字排版**：
   - 在 `:root` 定义 `--ease-mercury: cubic-bezier(0.16, 1, 0.3, 1)`、`--duration-fast: 150ms`、`--duration-normal: 200ms`，新增 `.transition-mercury` 工具类，统一按钮、侧栏折叠、浮层与卡片过渡曲线（150-220ms）。
   - 全局数字与表格金额/百分比统一 `tabular-nums`。

---

### B8. 彻底清理工程术语与 Prompt 泄漏

1. **「大白话」模式零泄漏（Shared + Bridge + Web）**
   - `packages/shared/src/api.ts`：在 `createSessionRequestSchema`、`createTurnRequestSchema`、`sessionTurnSchema` 新增可选字段 `plainLanguage: z.boolean().optional()`（向后兼容旧记录）。
   - `apps/bridge/src/orchestrator/run-manager.ts` & `apps/bridge/src/agents/prompts.ts`：`buildMainSystemPrompt` 接收 `plainLanguage?: boolean`，为 `true` 时在 System Prompt 注入独立 `## Plain Language Output Style` 指令，**不再污染 `userPrompt` 和会话/研报标题**。
   - `apps/web/src/components/ChatComposer.vue`：移除 L444-445 的字符串拼接，通过 `submit` payload 传递 `plainLanguage: plainLanguageMode.value`。
   - `apps/web/src/components/ConversationTurn.vue` & `ReportReader.vue`：若本轮 `plainLanguage === true`（或历史记录含旧版大白话尾注），在用户气泡右上/下方渲染轻量 `大白话` 胶囊标签，并在渲染旧记录正文/标题时通过纯展示清洗正则剥离历史残留尾注，绝不暴露 Prompt 原文。

2. **Plan 与 Clarification 语言一致 & 去工程化（`apps/bridge/src/agents/prompts.ts`）**
   - `PLAN_MODE_GUIDANCE` 增加硬性约束：
     - **Language Matching**：始终使用与用户提问相同的语言输出（中文提问必须全程使用自然中文回答）。
     - **User-Facing Vocabulary Only**：严禁在研究计划中暴露底层内部工具名（如 `yahoo_quote`、`longport_financial_report`、`quant_risk`、`use_skill`、`run_agents`）或 JSON 引用路径（如 `{"ref":"ev_..."}`），改用面向投资者的自然业务表述（如“实时行情与历史收盘序列”“财报核心指标”“风险与回撤测算”“多维度交叉分析”）。
   - `CLARIFICATION_DISCIPLINE` 同步要求澄清问题与选项必须严格跟随用户提问语言，禁止出现底层工具或协议术语。

3. **ModelSelector 与 `model-label.ts` 清理内部标签 & 防误切引擎**
   - `apps/web/src/utils/model-label.ts`：新增 `cleanModelDisplayName(rawName: string): string`，剥离 `ZDR`、`DimAgent`、`routing group`、`via ...` 等内部路由/分组后缀，保证主按钮显示简洁（如 `Qwen3.5-35B-A3B`、`GPT-5.4`）且不发生截断。
   - `apps/web/src/components/ModelSelector.vue`：下拉列表内同样隐藏内部路由分组标签（如将 `ZDR` / `DimAgent` 剔除，不在主按钮或列表噪音展示）。
   - `apps/web/src/components/ChatComposer.vue` & `App.vue`：引擎切换 Tab（Codex / Antigravity 等）在弹窗内改为**预览态 `previewAgentId`**——点击切换 Tab 仅加载并预览该引擎的模型列表，不立即修改当前实际选中的 `selectedAgentId`；只有当用户点击具体模型项时才原子提交 `(agentId, modelId)`，并在已选引擎 Tab 上标注小圆点/“当前”标识。

4. **ReportReader / ResearchMarkdown / TickerHeader / App.vue 细节清理**
   - **核心速览 `**` 解析**（`apps/web/src/utils/report-helpers.ts` & `ReportReader.vue`）：`extractQuickSummary` 彻底剥离残留的 `**`、`__`、`*`、`` ` `` 及 `<ev_...>` 标签，并支持将成对 `**重点**` 转为安全的分段结构 `{ text, bold }[]` 渲染为 `<strong>`，绝不裸露原始星号。
   - **去角标残留空格 & `<ev_...>` 泄漏**（`apps/web/src/components/ResearchMarkdown.vue`）：
     - 在 `textWithCitations`（L65-88）及 Markdown 预处理阶段：
       - 将模型误写成尖括号的 `<ev_[0-9a-f]{8}>` 归一化为 `[ev_<8hex>]`（参与正常引用核验与角标渲染，不再以原始文本泄漏）。
       - 清除引用角标前的冗余空格，以及角标紧跟中文标点（`。，；：！？、`）之间的多余空格（修复 `上涨 0.71% 。` → `上涨 0.71%。`）。
   - **历史完成报告隐藏 `"实时流已连接"`**（`apps/web/src/App.vue` L1065-1075）：仅当 `bridge.sessionStatus.value === "RUNNING"` 或存在连接异常时展示连接状态文本；历史 `COMPLETED` 会话不显示 `"实时流已连接"`。
   - **去重顶栏标题与引用计数**（`apps/web/src/components/ReportReader.vue`）：
     - 顶栏工具条已展示可点击的 `N 条引用已匹配`（点击可平滑跳转至引用来源区），移除 `<header>` 中重复的 `· N 条已核验来源 ↗`；
     - 放宽 `isDuplicatePromptTitle` 匹配（忽略标点、空白、大白话旧尾注与 ticker 前缀差异），避免用户气泡与 H1 标题逐字重复。
   - **Plan 卡片隐藏报告导出栏**（`apps/web/src/components/ReportReader.vue` L270-316）：当 `plan === true` 时隐藏 `HTML`、`MD`、`PDF` 导出按钮，仅保留 `复制` 按钮（以及 `Trace` 按钮）。
   - **指数标的（`^` 开头，如 `^GSPC`）专属头部指标**（`apps/web/src/components/TickerHeader.vue`）：
     - 识别 `isIndexSymbol = /^\^/.test(sym)`（覆盖所有 `^` 开头指数与收益率指数）。
     - 当 `quote` 缺失但 `history.series.length > 0` 时，从冻结历史序列派生最新收盘点位、区间涨跌幅及区间高低点，隐藏 `"报价未覆盖"`。
     - 指数标的的 `metrics` 不再展示 `"市值 —"` 和 `"市盈率 (TTM) —"`，改为展示指数专属指标：`最新点位`（或 `最新收益率`）、`区间涨跌`、`52周最低 / 最高`（无 quote 52W 时回退为历史序列区间低/高点）。

---

### B9. 打通 Qwen 与专题卡片契约（`ExecutiveVerdictCard` / `BullBearDebate` / `QuantSummaryPanel` / `RiskExecutionPanel`）

#### 根因定位
1. **解析过脆（`apps/bridge/src/acp/final-report.ts` L30-95）**：Qwen 常在 `<anchor-overview>` 内包裹 Markdown 代码块（`` ```json ... ``` ``），或在 `</anchor-final>` 与 `<anchor-overview>` 之间输出过渡换行/文字，或将 `<anchor-overview>` 放在 `</anchor-final>` 之前，导致 `parseReport` 直接丢弃整个 `overview`。
2. **校验“一票否决”（`apps/bridge/src/server/research-overview.ts` L130-200）**：`validatedOverview` 只要 `analyses[].metrics` 中有任意一条指标的 `asOf` 格式或 `label` 不精确匹配，或 `debate` 缺省了空数组 `bearCase: []`，就会返回 `undefined`，将完全合法的 `verdict`、`debate`、`riskExecution` 全部清空！

#### 改造方案（100% 向后兼容 + 坚守 `AGENTS.md` §1.6 审计红线）
1. **宽松提取 JSON（`apps/bridge/src/acp/final-report.ts`）**
   - 在 `parseReport` 提取 `<anchor-overview>...</anchor-overview>` 内部文本时，自动剥离首尾可选的 `` ```json `` / `` ``` `` 代码围栏后再 `JSON.parse`。
   - 允许 `</anchor-final>` 与 `<anchor-overview>` 之间存在空白字符或极短过渡行（仍严格校验同 `messageId`、唯一完整的 `<anchor-final>` 与唯一 `<anchor-overview>` 块，防伪造注入）。
2. **模块级与条目级优雅裁剪（`apps/bridge/src/server/research-overview.ts`）**
   - 在 `validatedOverview(value, bundle)` 中先对 raw object 做安全预规范化（不改写任何事实数值或 evidenceId）：
     - 自动补齐 `version: 1`（若缺省）；
     - 规范化 `verdict.rating` 常见中英文大小写别名（如 `"BUY"`/`"买入"` → `"buy"`，`"HOLD"`/`"持有"` → `"hold"`，`"AVOID"`/`"回避"`/`"卖出"` → `"avoid"`，`"NEUTRAL"`/`"中性"` → `"neutral"`）；
     - 若 `debate` 存在但缺 `bullCase` 或 `bearCase`，自动补默认 `[]`；若 `riskExecution` 存在但缺 `scenarios`，自动补默认 `[]`。
   - **独立校验四大模块（不再一票否决）**：
     - 对 `verdict`、`analyses`、`debate`、`riskExecution` 逐模块做 Zod 校验与引用审计：
       - 过滤掉 `evidenceIds` 不满足“全部属于本 session 已审计冻结引用且至少含一条非 `data_gap`”的**单个条目**（如单条 `thesis`、`bullCase`、`rule`、`scenario`），保留合法条目；
       - 在 `analyses[]` 中，对 `metrics[]` 逐条执行 `matchesMetric`（同时放宽 `asOf` 匹配：允许 `YYYY-MM-DD` 日期前缀匹配同一证据的 ISO `asOf`），仅剔除未通过校验的单个 metric，保留合法的 analysis 卡片与其他模块！
     - 只要至少 1 个模块合法，即返回包含合法模块的 `ResearchOverview`；全部为空时返回 `undefined` 回退纯 Markdown。
3. **精简明确的 Prompt 契约（`apps/bridge/src/acp/final-report.ts` `OVERVIEW_CONTRACT`）**
   - 在 `OVERVIEW_CONTRACT` 中提供一段 10 行以内、含真实结构字段的紧凑 JSON 模板示例（含 `verdict`、`debate`、`riskExecution`），并强调“直接输出纯 JSON，不要加 ```json 代码块”。

---

### B10. 布局与微交互修复

1. **宽屏（`>=1280px`）推挤式独立右列 TOC（`apps/web/src/App.vue` + `ResearchContext.vue`）**
   - `< 1280px`（`md` ~ `lg`）：保留原有悬浮刻度条 + Hover/Pin 浮层。
   - `>= 1280px`（`xl:`）：在 `App.vue` 会话主工作区 `<main>` 内部采用左右 flex 布局，将 `ResearchContext` 渲染为流内独立右列（`hidden xl:flex xl:w-60 xl:shrink-0 xl:flex-col border-l border-border/50 bg-background/60`），`sticky top-0 h-full overflow-y-auto`，与正文区物理隔离，**绝不遮挡正文和顶栏 `PDF/Trace` 按钮**。
2. **侧栏折叠态 Icon Rail + 历史列表渐隐 + 自选股现价 + 分组去重**
   - `apps/web/src/App.vue` & `SidebarNav.vue`：桌面端侧栏折叠时不再完全消失，而是收窄为 `w-12`（48px）Icon Rail，保留顶部 Anchor Logo（点击展开）、新建研究 `+`、搜索 `⌘K`、底部设置齿轮图标，配合 `--ease-mercury` 平滑宽度过渡。
   - `apps/web/src/components/SidebarNav.vue`：历史列表滚动容器底部增加 `pointer-events-none sticky bottom-0 h-7 bg-gradient-to-t from-background via-background/80 to-transparent` 渐隐遮罩；当 `historyGrouping === "symbol"` 时隐藏单条会话卡片内重复的 Ticker `Badge`。
   - `apps/web/src/components/WatchlistPanel.vue`：移除价格列上的 `group-hover:opacity-0 group-focus-within:opacity-0`，确保自选股选中态与悬停态均保留现价与涨跌幅；将操作按钮（新建研究/移除）放在独立紧凑浮层或右侧不遮挡价格的轻量位置（仅在 hover 时滑入并在选中/默认态完整展示价格）。
3. **`PriceChart.vue` 与 `TickerHeader.vue` 修复**
   - `PriceChart.vue`（L118-127）：`tickMarkFormatter(time, tickMarkType)` 根据 `selectedPeriod.value` 和 `tickMarkType` 区分格式——`1M`/`3M` 周期（或日刻度 `tickMarkType >= 2`）格式化为 `MM/DD`（如 `12/08`、`12/22`），月边界（`tickMarkType === 1`）或 `1Y` 周期格式化为 `YY/MM`（如 `26/12`），彻底消除重复的 `26/12` 刻度。
   - 统一日期口径：图表右上角悬停/最新日期与下方 `走势截至` 统一使用 `YYYY-MM-DD`。
   - `TickerHeader.vue`：指标网格中 `52周最低 / 最高` 单元格取消强制 `truncate` 截断或赋予 `col-span-2 sm:col-span-1` + `whitespace-nowrap`，确保双价区间完整可读。
4. **`ChatComposer.vue` 浮层定位与重复芯片**
   - `# 标的` 联想浮层与 `/` 模板浮层（`SkillSlashPopover.vue`）：根据 `popoverPlacement` 使用 `bottom-full mb-2`（底部追问栏）或 `top-full mt-2`（首页居中栏）并限制 `max-h-[min(320px,42vh)] overflow-y-auto z-30`，确保不遮挡提交按钮且不被视口腰斩。
   - 移除开启「先出计划」模式后在输入框上方重复渲染的冗余 `先出计划` 芯片（顶部/工具栏切换按钮已自带激活高亮态）。
5. **`SettingsPage.vue` & `AppearanceSettings.vue`**
   - `SettingsPage.vue`：所有状态 `Badge` 添加 `whitespace-nowrap shrink-0`，防止中文短标签出现单字换行。
   - `AppearanceSettings.vue`（L88-91）：移除标题行右侧重复的 `Switch` 控件，保留简洁的二选一卡片（`A 股 / 港股习惯` vs `美股国际习惯`）与底部实时预览条（同时在卡片按钮上保留清晰的 `aria-pressed` 与兼容测试属性，确保 E2E 测试稳定通过）。

---

## 需求组 C：SEC EDGAR 免费财报兜底设计

### C11. `sec-edgar.ts` 提供方与 `sec_statements` MCP 工具

#### 架构定位与安全红线
遵循 `AGENTS.md` §1.8 与 §2 安全不变量：
- **凭证与 UA 隔离**：优先读取 `~/.anchor/credentials.json` 的可选 `sec.userAgent` 或环境变量 `ANCHOR_SEC_USER_AGENT`，缺省使用合规识别头 `AnchorFinanceResearch/1.0 (local-research-workbench)`，绝不将凭证写入日志或前端。
- **限频与网络护栏**：
  - 模块级令牌桶/最小间隔限流器（>= 125ms 间隔，严格 <= 8 req/s，低于 SEC 10 req/s 红线）。
  - 每次 `fetch` 强制 `redirect: "error"`、15 秒 `AbortSignal.timeout(15_000)`、响应体大小上限 24 MiB。
  - **网络不通优雅降级**：本地无代理直连 `data.sec.gov` 触发 `SSL_ERROR_SYSCALL` / `ECONNRESET` / `TimeoutError` / HTTP 403/429/5xx 时，统一抛出 `DataSourceError({ source: "sec:edgar", message, guidance })`，由 `server.ts` 自动记录为 `data_gap` 证据并继续研究主流程，绝不崩溃或死循环。

#### 模块设计
1. **新建 `apps/bridge/src/mcp/providers/sec-edgar.ts`**
   - 支持依赖注入 `SecEdgarOptions`（`fetchImpl?: typeof fetch`, `userAgent?: string`, `minIntervalMs?: number`, `timeoutMs?: number`），便于 100% 离线 mock fetch 单测。
   - **Ticker → CIK 解析**：请求 `https://www.sec.gov/files/company_tickers.json`（内存 TTL 缓存 24h，测试模式可覆盖），将 ticker 规范化并左补零为 10 位 `cik`（如 `AAPL` → `0000320193`）。
   - **Company Facts 拉取与解析**：请求 `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`：
     - 支持 `statement`: `"income_statement" | "balance_sheet" | "cash_flow" | "all"`（默认 `"all"`）；
     - 支持 `period`: `"annual" | "quarterly"`（默认 `"annual"`），`limit`: `1..3`（默认 `3`）。
     - 按 US-GAAP 标准 tag 优先级列表提取核心科目（仅取匹配 `10-K`/`10-Q` 及对应 period 长度的独立事实，不跨口径混算，缺值返回 `null`）：
       - 利润表：`revenue`、`grossProfit`、`operatingIncome`、`netIncome`、`epsDiluted`
       - 资产负债表：`totalAssets`、`totalLiabilities`、`stockholdersEquity`、`cashAndEquivalents`、`shortTermDebt`、`longTermDebt`
       - 现金流量表：`operatingCashFlow`、`capex`（`PaymentsToAcquirePropertyPlantAndEquipment`）、`freeCashFlow`（仅当 `operatingCashFlow` 与 `capex` 同申报且同币种均非 null 时派生 `CFO - abs(capex)`，否则 `null`）
     - 每期附带 `periodEnd`、`fiscalYear`、`fiscalPeriod`、`form`、`filed`、`accession`、`currency`、`unit`、`sourceUrl`（`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`）。
     - 若全部目标期为空，返回结构化结果并由 `server.ts` 记录 `data_gap`。
2. **MCP 注册与自动兜底引导**
   - `apps/bridge/src/mcp/server.ts`：
     - 在内置数据工具列表注册 `sec_statements`（参数：`ticker`, `statement?`, `period?`, `limit?`），调用 `fetchSecStatements` 并以 `source: "sec:statements"` 落库证据（预览截断 <= 12 KB）；捕获 `DataSourceError` 自动调用 `recordDataGap`。
     - 将 `sec_statements` 加入 `equity` 专家的 `recommendedTools`（`apps/bridge/src/agents/specialists.ts`）。
   - `apps/bridge/src/agents/prompts.ts`：在 Auto 模式说明中注明：当未配置 Longbridge 财报工具时，美股财报优先调用 `sec_statements` 作为免费兜底数据源；若返回 `data_gap` 则诚实披露财报受限并结合行情/画像继续完成分析。
   - `apps/bridge/src/server/evidence-view.ts`：为 `sec:statements` 添加严格安全白名单投影（仅保留 `ticker`、`cik`、`entityName`、`statement`、`period`、`periods`（受限字段及有限数值）、`sourceUrl`、`asOf`、`coverage`）。
