# P0/P1 视觉与交互质感止血专项 · 技术设计 (`01-design.md`)

## 1. 背景与目标

本专项集中清零三视角深度体验报告中剩余的 **6 项 P0 视觉/交互破损** 与 **5 项核心 P1 质感短板**，提升 `390×844` 移动端研报阅读/追问体验及桌面端金融数据可读性与交互克制感。

### 范围与红线约束（对齐 `Anchor/AGENTS.md`）
- **改动边界**：全部变更严格收敛于纯前端包 `apps/web` 与 `e2e/workbench.spec.ts`，**零新增第三方依赖**，不触碰 `apps/bridge`、`packages/shared`、SQLite schema、MCP 协议或鉴权逻辑。
- **架构不变量**：保持 Vue 3 (`<script setup lang="ts">`) + Tailwind CSS + shadcn-vue + 纯 Composable 架构（不引入 Pinia）；不破坏 `DOMPurify` / HTML 清洗白名单与 `WorkbenchEvent` 状态驱动原则。
- **文案规范**：面向用户的 UI 文案严禁暴露底层协议术语（如 `ACP` / `MCP`），全部使用自然中文金融投研表达。
- **已拍板的三项核心取舍**：
  1. `formatPercent`：`signed = true`（默认，全站涨跌幅）强制两位小数（`0.00%`、`-1.00%`、`+2.75%`）并带千分位；`signed = false`（仓位、置信度、回撤阈值等静态比例）维持自然小数，避免静态比例冗余与大面积测试震荡。
  2. 移动端双 Sticky Header 合并：首页保留 `mobile-header`；会话/研报态 `< md` 隐藏 `mobile-header`，将汉堡菜单按钮与移动端「目录」按钮合并进单一 `56px` `conversation-header`，目录以 Bottom Sheet (`ui/Sheet.vue` `side="bottom"`) 呈现。
  3. 首页「我的持仓」移动端展示：`<640px` 改为 `flex-wrap` 多行完整展示，`>=640px` 维持单行横向滚动 + `fade-mask-right`。

---

## 2. 详细技术方案（按 11 项需求逐一拆解）

### P0-1 · 移动端底部追问框双行布局 + 全端保留 `大白话` 开关
- **涉及文件**：`apps/web/src/components/ChatComposer.vue`
- **现状问题**：
  - `:242-249` `isCompactPill` 未排除窄屏视口 `isNarrowViewport.value`（`<640px`，已在 `:134-138` 通过 `matchMedia("(max-width: 639px)")` 监听），导致 `390×844` 仍渲染单行胶囊，`<textarea>` 被挤压至 ~70px 几乎不可输入。
  - `:695-708` `data-testid="plain-language-toggle"` 使用 `v-if="!isCompactPill"`，导致桌面端与移动端追问框（`compact: true`）均隐藏了 `大白话` 开关。
- **设计方案**：
  1. **窄屏强制双行**：将 `isCompactPill`（`:242-249`）修改为：
     ```ts
     const isCompactPill = computed(
       () =>
         props.compact &&
         !isNarrowViewport.value &&
         !isMultiline.value &&
         !activeSkillSummary.value &&
         props.mode !== "plan" &&
         !displayedError.value,
     );
     ```
     在 `<640px` 下自动走双行 `rounded-[24px]` 布局：首行 `<textarea>` 为 `w-full min-h-[36px] px-4 pt-2.5 pb-1`，次行工具栏承载 `/`、执行模式、`大白话`、引擎模型按钮与发送按钮，确保 `390px` 宽度下输入框宽度 `>= 300px`。
  2. **全端保留 `大白话` 开关**：移除 `data-testid="plain-language-toggle"` 上的 `v-if="!isCompactPill"` 限制：
     - 双行态（首页、移动端追问框、多行追问框）：保留现有样式 `h-7 rounded-full border px-2.5 text-[11px]`。
     - 单行胶囊态（桌面端 `isCompactPill === true`）：使用 `:class="isCompactPill ? 'order-3 h-7 px-2' : 'h-7 px-2.5'"` 直接内联显示在 `<textarea>` 右侧、引擎设置按钮左侧，一键可切换且不额外打开二级弹层。
     - 点击切换 `plainLanguageMode`，提交追问时继续通过 `ChatComposerSubmitPayload.plainLanguage` 透传至 `App.vue` `handleCreateTurn`（已支持 `...(payload.plainLanguage ? { plainLanguage: true } : {})`）。

---

### P0-2 · 移动端研报页合并双层粘性顶栏 + 移动端「目录」Bottom Sheet
- **涉及文件**：
  - `apps/web/src/App.vue`
  - `apps/web/src/components/ResearchContext.vue`
- **现状问题**：
  - `App.vue:2127-2156` `<header data-testid="mobile-header">`（`56px`）与 `:2349-2474` `<header data-testid="conversation-header">`（`56px`）在 `<768px` 会话态同时渲染，占屏 `112px`。
  - `ResearchContext.vue` 仅支持 `xl:flex` 内联栏和 `md:flex xl:hidden` 悬浮刻度条，`<768px` 完全无法访问目录大纲与持仓上下文。
- **设计方案**：
  1. **合并单层 `56px` 顶栏（`App.vue`）**：
     - 在 `App.vue` 从 `lucide-vue-next` 补充导入 `ListTree`。
     - 将 `<header data-testid="mobile-header">` 条件改为 `v-if="!bridge.activeSession.value"`（仅在首页显示）。
     - 收紧 `<header data-testid="conversation-header">` 移动端水平间距为 `px-2.5 gap-1 sm:gap-3 sm:px-6`（原 `px-4 gap-2`），在 `390px` 屏幕下为标题文本多留出 ~20px 可读空间。
     - 在 `<header data-testid="conversation-header">` 左侧（`<div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">` 最前面）新增仅移动端可见的导航汉堡按钮：
       ```html
       <Button
         variant="ghost"
         size="icon"
         data-testid="mobile-sidebar-btn"
         class="h-8 w-8 shrink-0 md:hidden"
         aria-label="打开导航菜单"
         @click="mobileSidebarOpen = true"
       >
         <Menu class="h-4 w-4" />
       </Button>
       ```
       确保会话态移动端侧边栏入口与首页一致，且仅占单层 `h-14` (`56px`)。
     - 移动端会话顶栏高度 `56px`（占 `844px` 视口的 `6.6%`，彻底告别双层 `21%` 占屏）。
  2. **移动端「目录」触发器 + Bottom Sheet（无遮罩残留 + 平滑跳转）**：
     - 在 `App.vue` 新增响应式状态 `const mobileTocOpen = ref(false);`，并在切换 `activeSession` 或 `goHome()` 时重置为 `false`。
     - **跨断点自动关闭（防止桌面端 `DialogOverlay` 残留）**：在 `App.vue` `onMounted` / `onUnmounted` 监听 `window.matchMedia("(min-width: 768px)")`，当视口跨越 `md` 断点进入桌面宽度（`event.matches === true`）时自动执行 `mobileTocOpen.value = false`；**不在 `<Sheet>` 上添加 `md:hidden`**（避免仅隐藏 `DialogContent` 而残留全屏 `DialogOverlay` 锁死页面）。
     - 在 `conversation-header` 右侧操作区，当 `reportToc.length > 0 || activePositionHighlight` 时，渲染仅移动端可见的目录触发按钮：
       ```html
       <Button
         v-if="reportToc.length > 0 || activePositionHighlight"
         variant="ghost"
         size="icon"
         data-testid="mobile-toc-btn"
         class="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground md:hidden"
         aria-label="打开研报目录"
         title="研报目录"
         @click="mobileTocOpen = true"
       >
         <ListTree class="h-3.5 w-3.5" />
       </Button>
       ```
     - 在 `App.vue` 挂载移动端 Bottom Sheet（复用 `ui/Sheet.vue` 的 `side="bottom"`），并在目录项点击跳转时使用 `nextTick(() => requestAnimationFrame(() => jumpToTocItem(item)))`，避免 Reka UI `Dialog` 关闭归还焦点至触发按钮时打断平滑滚动：
       ```html
       <Sheet
         v-model:open="mobileTocOpen"
         side="bottom"
         title="目录大纲"
         class="max-h-[75dvh] rounded-t-2xl px-4 pb-6 pt-4"
       >
         <ResearchContext
           sheet
           :toc="reportToc"
           :active-toc-id="activeTocId"
           :position="activePositionHighlight"
           @jump="(item) => { mobileTocOpen = false; void nextTick(() => window.requestAnimationFrame(() => jumpToTocItem(item))); }"
         />
       </Sheet>
       ```
     - 在 `ResearchContext.vue` 新增可选 prop `sheet?: boolean`，并严格控制模板条件分支顺序：
       1. `v-if="inline && ((toc && toc.length > 0) || position)"`（宽屏 `xl:flex` 内联栏，保持 `rail-position-card`）；
       2. `v-else-if="sheet && ((toc && toc.length > 0) || position)"`（**必须置于 `!inline` 之前**！直接渲染持仓卡片 `data-testid="sheet-position-card"` 与目录列表 `data-testid="report-toc-mobile"`，无桌面 `hidden md:flex` 隐藏类）；
       3. `v-else-if="!inline && !sheet && ((toc && toc.length > 0) || position)"`（中屏 `md:flex xl:hidden` 悬浮刻度条）。

---

### P0-3 · 历史收盘价走势图底部 Y 轴刻度标签防腰斩
- **涉及文件**：`apps/web/src/components/PriceChart.vue`
- **现状问题**：
  - `PriceChart.vue` 基于 `lightweight-charts` v5 Canvas（非 SVG）。
  - `:102` `rightPriceScale: { borderColor: "transparent", scaleMargins: { top: 0.1, bottom: 0.08 } }` 未启用 `entireTextOnly: true`，且 `bottom: 0.08` 边距过小（`rail` 高度 `148px` 时不足 `12px`），导致最下方 Y 轴刻度标签（如 `325.00`）紧贴时间轴被 Canvas 裁掉下半截。
- **设计方案**：
  1. 在 `applyTheme()`（`PriceChart.vue:102`）中更新 `rightPriceScale`：
     ```ts
     rightPriceScale: {
       borderColor: "transparent",
       entireTextOnly: true,
       scaleMargins: { top: 0.12, bottom: 0.16 },
     },
     ```
     `entireTextOnly: true` 是 `lightweight-charts` v5 原生配置，保证任何会超出价格轴上下边界的刻度文字都不会被半截绘制；`bottom: 0.16` 留出约 `16–24px` 底部安全区，兼顾曲线可视高度与最低刻度完整展示。
  2. 为 `rail` 模式适当增高图表容器 `148px` → `164px`（`:156` `height` 与 `:254` `h-[164px]`），确保增大 `scaleMargins.bottom` 后曲线仍清晰舒展；`compact` (`196px`) 与默认 (`240px`) 保持不变或按需给容器外层加 `pb-1` 防止时间轴贴边。

---

### P0-4 · 首页「我的持仓」横条移动端防硬裁切
- **涉及文件**：`apps/web/src/App.vue`
- **现状问题**：
  - `App.vue:2258-2282`：`data-testid="home-market-pulse"` 当前为 `no-scrollbar fade-mask-right flex items-center gap-2 overflow-x-auto pb-0.5 pr-6`，在 `<640px` 视口下多个持仓胶囊被强行单行横滚，右侧边缘胶囊文字被硬裁切。
- **设计方案**：
  - 将 `data-testid="home-market-pulse"` 的 class 改为：
    ```html
    class="no-scrollbar flex flex-wrap items-center gap-2 pb-0.5 sm:fade-mask-right sm:flex-nowrap sm:overflow-x-auto sm:pr-8"
    ```
  - 移动端（`<640px`）自动多行换行，所有持仓/自选胶囊完整展示、零裁切、零横向溢出；`>=640px` 桌面/平板保持单行横滚与右侧渐隐遮罩。
  - 同时将 `index.css:175-178` `.fade-mask-right` 渐隐宽度由 `28px` 微调至 `36px`，让桌面端右侧渐隐更柔和（如需保留自定义工具类在 Tailwind responsive variant 下生效，确保 `.fade-mask-right` 定义在 `@layer utilities` 内——当前已在 `@layer utilities` 内，支持 `sm:fade-mask-right`）。

---

### P0-5 · `⌘K` / 自选 `+` / `# 标的` 弹窗名称防无省略号硬截断
- **涉及文件**：
  - `apps/web/src/components/ResearchCommand.vue`
  - `apps/web/src/components/ui/command/CommandItem.vue`
  - `apps/web/src/components/ui/command/CommandList.vue`
  - `apps/web/src/components/ChatComposer.vue`
- **现状问题**：
  - `CommandList.vue:17` 内部 `<div role="presentation">` 与 `CommandItem.vue:65` 缺少 `w-full min-w-0`，当子项包含长英文公司名或长标题时撑宽外层 div，被 `CommandList` 的 `overflow-x-hidden` 直接硬裁切而不出现 `...`。
  - `ResearchCommand.vue:139-156`：右侧状态文案（`已添加`/`添加`/`研究`）缺 `shrink-0`，标的 symbol `<p>` 缺 `truncate`，历史研究副标题 `<p>` 缺 `truncate`。
  - `ChatComposer.vue:737-741`（`# 标的` 联想）：`<span v-if="item.name" class="truncate ...">` 在 flex 容器中缺少 `min-w-0 flex-1`，`<button>` 缺少 `min-w-0`。
- **设计方案**：
  1. `CommandList.vue:17`：`<div role="presentation" class="w-full min-w-0">`。
  2. `CommandItem.vue:65`：默认类补充 `w-full min-w-0 overflow-hidden`。
  3. `ResearchCommand.vue:139-156`：
     - 标的项：`symbol` `<p>` 加 `truncate`，`name · exchange` 保持 `min-w-0 flex-1` 内 `truncate`，右侧 `已添加`/`添加`/`研究` `<span>` 补 `shrink-0`。
     - 手动输入项与历史研究项：内部文字容器保持 `min-w-0 flex-1`，标题与副标题均补 `truncate`。
  4. `ChatComposer.vue:730-742`（`# 标的` 联想）：
     - `<button>` 补充 `min-w-0 overflow-hidden`；
     - `<span v-if="item.name" class="min-w-0 flex-1 truncate text-muted-foreground">{{ item.name }}</span>`。

---

### P0-6 · 首页模型下拉弹窗不透明度与层叠隔离
- **涉及文件**：
  - `apps/web/src/components/ChatComposer.vue`
  - `apps/web/src/components/SkillSlashPopover.vue`
- **现状问题**：
  - `ChatComposer.vue:779` 模型/引擎设置下拉面板、`:726` `# 标的` 联想面板及 `SkillSlashPopover.vue:392` `/` 模板弹层均使用 `bg-popover/95 backdrop-blur-md`，下方模板卡片文字会半透明穿透。
  - `ChatComposer.vue:579` `<div class="relative w-full">` 无 `z-index`，而 `:595` `<form>` 有 `backdrop-blur-xl` 创建独立层叠上下文，可能被后方 DOM（如 hover 态 `translateY(-2px)` 的 `quick-examples` 卡片）干扰。
- **设计方案**：
  1. `ChatComposer.vue:579`：根容器改为动态层叠提升：
     ```html
     <div class="relative w-full" :class="settingsOpen || slashOpen || tickerFocused ? 'z-30' : 'z-10'">
     ```
  2. `ChatComposer.vue:779`（模型下拉面板）、`:726`（`# 标的` 联想面板）与 `SkillSlashPopover.vue:392`（`/` 模板弹层）：
     - 统一将 `bg-popover/95 ... backdrop-blur-md` 改为完全不透明实色背景 `bg-popover ring-1 ring-border/80 shadow-xl`（移除 `/95` 与 `backdrop-blur-md`），彻底阻断下方文字穿透，暗色与浅色主题下均具备清晰边界。

---

### P1-7 · 左侧 `自选观察` 行悬停操作图标绝对定位渐隐覆盖（零横向跳动）
- **涉及文件**：`apps/web/src/components/WatchlistPanel.vue`
- **现状问题**：
  - `:102-120` 悬停操作区采用 `max-w-0 → group-hover:max-w-[56px]` 在 flex 流中动态展开，每次 hover 都会把价格与涨跌幅列向左推挤 `56px`。
- **设计方案**：
  - `<li>`（`:68`）已有 `group relative flex items-center rounded-xl transition-colors hover:bg-accent/45`，补充 `overflow-hidden`。
  - 将操作按钮容器（`:102`）改为绝对定位渐隐覆盖，起色贴合侧边栏行悬停底色（`from-accent via-accent/95 to-transparent` 或使用不透明渐隐遮罩层配合 `bg-background/95`）：
    ```html
    <div
      class="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-xl bg-gradient-to-l from-accent via-accent/95 to-transparent pl-7 pr-1.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
    >
    ```
  - 这样价格与涨跌幅列在任何 hover / focus 状态下位置像素级零偏移，渐隐过渡自然贴合侧边栏悬停行底色，同时保留「新建研究」(`Sparkles`) 与「移除自选」(`X`) 的完整键盘聚焦与点击可达性。

---

### P1-8 · 全站涨跌幅统一 2 位小数 + 统一千分位 + Markdown 表格纯数字列右对齐
- **涉及文件**：
  - `apps/web/src/utils/format.ts`
  - `apps/web/src/App.vue`
  - `apps/web/src/components/ResearchContext.vue`
  - `apps/web/src/components/ResearchMarkdown.vue`
- **设计方案**：
  1. **`format.ts`（方案 A）**：
     - 调整 `formatPercent(value, signed = true)`：
       ```ts
       export function formatPercent(value: number | null | undefined, signed = true): string {
         if (!isFiniteNumber(value)) return MISSING;
         const formatted = signed
           ? new Intl.NumberFormat("zh-CN", {
               minimumFractionDigits: 2,
               maximumFractionDigits: 2,
             }).format(value)
           : formatNumber(value);
         return `${signed && value > 0 ? "+" : ""}${formatted}%`;
       }
       ```
       效果：`formatPercent(0)` → `"0.00%"`、`formatPercent(-1)` → `"-1.00%"`、`formatPercent(1234.5)` → `"+1,234.50%"`；静态比例 `formatPercent(10, false)` → `"10%"`、`formatPercent(0, false)` → `"0%"`。
     - 注意负零处理：当 `Object.is(value, -0)` 或 `Math.abs(value) < 0.005`（四舍五入为 `0.00`）时，避免出现 `"-0.00%"`（可先做 `const normalized = Math.abs(value) < 1e-9 ? 0 : value;` 或在 `signed` 格式化后将 `"-0.00"` 归零为 `"0.00"`）。
  2. **清理手写 `.toFixed(2)`，统一千分位**：
     - `App.vue:2273-2279`（`home-market-pulse`）：
       - 价格改为 `formatPrice(item.price, item.currency)` 或（若保持紧凑无币种前缀）`new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(item.price)`（封装为 `formatFixed(value, digits = 2)` 导出自 `format.ts`，自带千分位）；
       - 涨跌幅/盈亏率改为 `formatPercent(item.changePercent)`。
     - `ResearchContext.vue:119, 213`（`rail-position-card`）：
       - `position.pnlPct` 改为 `formatPercent(position.pnlPct)`；
       - `position.quantity` 改为 `formatNumber(position.quantity, 4)`（带千分位，整数无多余小数）。
  3. **Markdown 表格纯数字列自动右对齐 + `tabular-nums`（`ResearchMarkdown.vue`）**：
     - 给 `<article ref="articleRef" data-testid="report-body" ...>` 绑定模板 ref。
     - **纯文本提取（剥离引用角标）**：读取每个 `td` 文本前，浅克隆节点并移除引用角标元素（`button`、`sup`、`[data-testid^="citation-badge-"]`、`[data-missing-citation]`、`[data-pending-citation]`），再剔除文本中残留的 `[n]` / `[ev_<8hex>]` 标记与首尾空白，避免带引用角标的数字单元格（如 `325.00 [1]`）被误判为非数字列。
     - 新增纯函数 `isNumericTableCell(rawText: string): "numeric" | "placeholder" | "text"`：
       - 若为常见缺失占位符（`—`、`–`、`-`、`N/A`、`NA`、`暂无`、`--`）返回 `"placeholder"`（不破坏数字列判定，但全列都是占位符不判为数字列）；
       - 匹配数值模式（支持正负号 `+/-`/`−`、前后货币符号 `$`/`€`/`£`/`¥`/`US$`/`HK$`/`USD`/`HKD`/`CNY`/`RMB`/`USDT`、千分位逗号、小数点、百分比 `%`、基点 `bp`/`bps`、倍数 `×`/`x`/`倍`、中文/英文量级 `万亿`/`亿`/`万`/`T`/`B`/`M`/`K`、括号负数如 `(12.3%)`）返回 `"numeric"`；其余返回 `"text"`。
     - **重算前清理旧属性 + 防覆盖显式对齐**：
       - 在 `onMounted` + `watch([normalizedContent, () => props.final, () => props.sources, () => props.missingCitations], ..., { flush: "post" })`（配合 `nextTick`）遍历 `articleRef.value.querySelectorAll("table")`：
       - **先清理**该表全部 `th[data-numeric-col], td[data-numeric-col]` 的旧 `data-numeric-col` 属性（防止流式更新或 `content` 变更残留）；
       - 对每一列 `colIdx`，检查表头 `th` 与单元格 `td` 是否已存在显式非默认对齐：同时检查 `align` 属性（`left`/`center`）、`style.textAlign`（`left`/`center`）与 class（`text-center` / `text-left`）——若显式设置了居中或左对齐（如 GFM `:---:`），跳过该列不覆盖；
       - 检查所有 `tbody tr` 的对应单元格（忽略 `colspan > 1` 行）：若至少有 1 个 `"numeric"` 且所有非空单元格均为 `"numeric"` 或 `"placeholder"`，则给该列对应的 `th` 与全部 `td` 设置 `data-numeric-col="true"`。
     - 在 `<style scoped>` 中增加（使用 `!important` 或足够优先级覆盖默认 `th { text-align: left }`）：
       ```css
       .research-markdown :deep(th[data-numeric-col="true"]),
       .research-markdown :deep(td[data-numeric-col="true"]) {
         text-align: right;
         font-variant-numeric: tabular-nums;
       }
       ```

---

### P1-9 · 底部悬浮追问框下方 96px 背景渐隐遮罩
- **涉及文件**：`apps/web/src/App.vue`
- **现状问题**：
  - `App.vue:2628-2631` `followup-composer-dock` 当前仅 `pt-7`（28px）渐隐，正文滚动至底部时会被追问框阴影硬腰斩。
- **设计方案**：
  - 在 `followup-composer-dock`（`App.vue:2628-2631`）内部顶部（或外层容器）增加 `96px`（`h-24`）平滑渐隐层，同时保持 `pointer-events-none` 不阻塞正文滚动与点击：
    ```html
    <div
      data-testid="followup-composer-dock"
      class="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-4 pt-14 sm:px-8 print:hidden"
    >
      <div
        aria-hidden="true"
        data-testid="followup-composer-fade"
        class="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[calc(100%+2.5rem)] min-h-[96px] bg-gradient-to-t from-background from-55% via-background/85 via-80% to-transparent"
      />
      <div class="pointer-events-auto mx-auto max-w-3xl">
        ...
      </div>
    </div>
    ```
  - 同时将 `conversation-stream`（`App.vue:2482`）底部内边距从 `pb-44` 微调为 `pb-48`（`192px`），确保移动端双行追问框 + 渐隐遮罩不遮挡最后一段研报与延伸追问卡片。

---

### P1-10 · `Trace` 抽屉宽度收束至 `560–640px` + 来源胶囊按中文显示名去重并附计数
- **涉及文件**：
  - `apps/web/src/App.vue`
  - `apps/web/src/components/StageTimeline.vue`
- **现状问题**：
  - `App.vue:2707` `Sheet` class 为 `overflow-y-auto sm:max-w-3xl lg:max-w-[980px]`，桌面端宽达 `980px` 过于笨重。
  - `StageTimeline.vue:275` `const key = `${props.trace ? event.source : baseLabel}:${isGap ? "gap" : "ok"}`;` 在 `trace` 模式下按原始英文 `event.source` 分组，导致同一中文名（如多个 `longport:*` 均映射为 `Longbridge 数据源`）出现多枚重复胶囊。
- **设计方案**：
  1. `App.vue:2707`：`Sheet` class 收束为 `overflow-y-auto sm:max-w-[580px] lg:max-w-[620px]`（严格落在 `560–640px` 区间）。
  2. `StageTimeline.vue:275`：统一按中文显示名去重：
     ```ts
     const key = `${baseLabel}:${isGap ? "gap" : "ok"}`;
     ```
  3. `StageTimeline.vue:600-605`：在 `trace` 模式下，每个来源胶囊均附带计数徽标（`chip.count >= 1` 显示 `chip.count` 或 `×{{ chip.count }}`，例如 `trace` 模式显示 `{{ chip.count }}`，非 `trace` 模式维持 `v-if="chip.count > 1"` 显示 `×{{ chip.count }}`），一眼可知每类来源采集了多少条证据。

---

### P1-11 · 常驻顶栏去重 + 首页副标题补 A 股 + 移动端设置页 Tab 隐藏滚动条
- **涉及文件**：
  - `apps/web/src/App.vue`
  - `apps/web/src/components/SettingsPage.vue`
- **设计方案**：
  1. **常驻顶栏去重（`App.vue:2354-2359`）**：
     - 新增辅助函数 `formatHeaderSessionTitle(title: string, ticker?: string | null): string`（或抽到 `apps/web/src/utils/report-helpers.ts` 以便单测）：
       - 先执行 `stripLegacyPlainLanguageNote(sanitizeDisplayText(title)).trim()`；
       - 若 `ticker` 非空，取 `cleanTicker = sanitizeDisplayText(ticker).trim()`；
       - 当 `cleanedTitle` 以 `cleanTicker` 开头（大小写不敏感）且紧跟结尾或分隔符（空白、`·`、`:`、`：`、`-`、`—`、`/`）时，剥离该前导 `cleanTicker` 与分隔符；
       - 若剥离后为空字符串，回退 `"研究分析"`。
     - 模板中 `<Badge>{{ cleanTicker }}</Badge>` 与 `<span>{{ headerDisplayTitle }}</span>` 保持空白分隔：视觉呈现 `[0700.HK] 研究分析`（彻底消除 `0700.HK · 0700.HK 研究分析`），同时 DOM 拼接文本仍包含 `"NVDA 研究分析"` / `"AAPL 研究分析"`，天然兼容既有 E2E 断言。
  2. **首页副标题补上 A 股（`App.vue:2228`）**：
     - 改为：`输入 A 股、港美股公司名或市场主题，自动采集行情与财报、测算估值与风险，每条结论皆可溯源。`
  3. **移动端设置页顶部 Tab 隐藏原生滚动条（`SettingsPage.vue:261`）**：
     - `<nav aria-label="设置分组" class="no-scrollbar flex gap-1 overflow-x-auto sm:flex-col">`（复用 `index.css:156-162` 已有 `.no-scrollbar` 工具类）。

---

## 3. 涉及文件总览与现有测试影响面

### 源码改动清单（全部在 `apps/web/src/`）
| 文件 | 涉及需求 | 改动性质 |
| :--- | :--- | :--- |
| `apps/web/src/App.vue` | P0-2, P0-4, P1-8, P1-9, P1-10, P1-11 | 移动端单层顶栏+目录 Sheet、持仓条响应式换行、96px 渐隐遮罩、Trace 宽度收束、顶栏标题去重、副标题补 A 股、千分位格式化 |
| `apps/web/src/components/ChatComposer.vue` | P0-1, P0-5, P0-6 | 窄屏双行布局、全端保留 `大白话` 开关、`# 标的` 截断修复、下拉弹窗实色隔离与层叠提升 |
| `apps/web/src/components/SkillSlashPopover.vue` | P0-6 | `/` 技能模板弹窗改为实色 `bg-popover` 防止文字穿透 |
| `apps/web/src/components/ResearchContext.vue` | P0-2, P1-8 | 新增 `sheet` 模式供移动端 Bottom Sheet 复用；持仓数字走 `formatPercent` / `formatNumber` |
| `apps/web/src/components/PriceChart.vue` | P0-3 | `rightPriceScale` 增加 `entireTextOnly: true` 与 `scaleMargins: { top: 0.12, bottom: 0.16 }`，`rail` 高度微调至 `164px` |
| `apps/web/src/components/ResearchCommand.vue` | P0-5 | 标的/历史项统一 `truncate` 与右侧操作 `shrink-0` |
| `apps/web/src/components/ui/command/CommandItem.vue` | P0-5 | 补齐 `w-full min-w-0 overflow-hidden` |
| `apps/web/src/components/ui/command/CommandList.vue` | P0-5 | 内部 `div[role="presentation"]` 补齐 `w-full min-w-0` |
| `apps/web/src/components/WatchlistPanel.vue` | P1-7 | 悬停操作区改为绝对定位渐隐覆盖，消除价格列跳动 |
| `apps/web/src/utils/format.ts` | P1-8 | `formatPercent` (`signed=true`) 强制 2 位小数+千分位+防 `-0.00%`；新增 `formatFixed` |
| `apps/web/src/utils/report-helpers.ts` | P1-11 | 新增 `formatHeaderSessionTitle` 纯函数 |
| `apps/web/src/components/ResearchMarkdown.vue` | P1-8 | 纯数字列自动标记 `data-numeric-col="true"` 右对齐 + `tabular-nums` |
| `apps/web/src/components/StageTimeline.vue` | P1-10 | Trace 模式来源胶囊按中文 `baseLabel` 去重并展示计数 |
| `apps/web/src/components/SettingsPage.vue` | P1-11 | 移动端 Tab `<nav>` 加 `no-scrollbar` |
| `apps/web/src/index.css` | P0-4 | `.fade-mask-right` 渐隐宽度由 `28px` 调至 `36px` |

### 需同步更新的现有测试断言
1. `apps/web/test/research-foundation.test.ts:29`：`formatPercent(0)` 由 `"0%"` 更新为 `"0.00%"`（并补充 `formatPercent(-1)` → `"-1.00%"`、`formatPercent(-0)` → `"0.00%"`、`formatPercent(10, false)` → `"10%"`）。
2. `apps/web/test/watchlist-ui.test.ts:256`：`expect(row.text()).toContain("0%")` 更新为 `"0.00%"`。
3. `apps/web/test/research-report.test.ts:258`：`ticker-header` 涨跌幅断言由 `"0%"` 更新为 `"0.00%"`（`:254-255` 置信度/仓位维持 `"0%"` 不变）。
4. `e2e/workbench.spec.ts:579-580`：在研报页切换至 `751×854` 后，断言由 `mobile-header` 改为校验合并后的 `conversation-header` 与 `mobile-sidebar-btn` 可见，且 `mobile-header` 不再重复渲染（同时补充 `390×844` 移动端目录 Bottom Sheet 与追问框双行验证）。
