# P0/P1 视觉与交互质感止血专项 · 测试用例设计 (`02-test-cases.md`)

本测试矩阵覆盖全部 11 项 P0/P1 需求，分为 **Vitest 单元测试 / 组件测试**（`apps/web/test/`）与 **Playwright E2E 回归测试**（`e2e/workbench.spec.ts`），确保每项修复均可自动化验证且无既有回归。

---

## 一、单元测试与组件测试（Vitest + Vue Test Utils）

### 1. 数值格式化与标题去重纯函数（`apps/web/test/research-foundation.test.ts` / `apps/web/test/ux-polish.test.ts`）
| 用例 ID | 覆盖项 | 输入 / 场景 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-FMT-01` | P1-8 `formatPercent` 涨跌幅 2 位小数 | `formatPercent(0)`, `formatPercent(-1)`, `formatPercent(1.5)`, `formatPercent(-0)` | 分别输出 `"0.00%"`, `"-1.00%"`, `"+1.50%"`, `"0.00%"` |
| `TC-FMT-02` | P1-8 `formatPercent` 千分位 | `formatPercent(1234.5)`, `formatPercent(-1000)` | 分别输出 `"+1,234.50%"`, `"-1,000.00%"` |
| `TC-FMT-03` | P1-8 `formatPercent` 非涨跌幅兼容 | `formatPercent(0, false)`, `formatPercent(10, false)`, `formatPercent(12.5, false)` | 保持自然小数：`"0%"`, `"10%"`, `"12.5%"` |
| `TC-FMT-04` | P1-8 `formatFixed` 千分位固定小数 | `formatFixed(1234.5)`, `formatFixed(0)`, `formatFixed(null)` | 分别输出 `"1,234.50"`, `"0.00"`, `"—"` |
| `TC-TITLE-01` | P1-11 顶栏标题去重 | `formatHeaderSessionTitle("0700.HK 研究分析", "0700.HK")` | 输出 `"研究分析"` |
| `TC-TITLE-02` | P1-11 顶栏分隔符去重 | `formatHeaderSessionTitle("0700.HK · 腾讯控股估值", "0700.HK")` | 输出 `"腾讯控股估值"` |
| `TC-TITLE-03` | P1-11 顶栏仅含代码兜底 | `formatHeaderSessionTitle("0700.HK", "0700.HK")` | 输出 `"研究分析"` |
| `TC-TITLE-04` | P1-11 无重复标题透传 | `formatHeaderSessionTitle("腾讯基本面与估值", "0700.HK")` | 原样输出 `"腾讯基本面与估值"` |

### 2. `ChatComposer.vue` 移动端双行、大白话与弹窗隔离（`apps/web/test/ux-wave3.test.ts` 或新增 `ux-mobile-craft.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-CMP-01` | P0-1 窄屏追问框双行布局 | mock `window.matchMedia("(max-width: 639px)").matches = true`，挂载 `<ChatComposer compact />` | `<form>` 具有 `rounded-[24px]`（非 `rounded-full`）；`<textarea>` 具有 `w-full`；`data-testid="plain-language-toggle"` 存在且可点击 |
| `TC-CMP-02` | P0-1 桌面端追问框保留 `大白话` | mock `matches = false`，挂载 `<ChatComposer compact />` | `data-testid="plain-language-toggle"` 仍存在；点击后提交追问，`submit` 事件载荷含 `plainLanguage: true` |
| `TC-CMP-03` | P0-5 `# 标的` 联想防硬截断 | 聚焦 `research-ticker-input` 并输入长名称联想项 | `ticker-autocomplete-list` 中名称 `<span>` 具有 `min-w-0 flex-1 truncate` 类 |
| `TC-CMP-04` | P0-6 模型下拉弹窗不透明隔离 | 点击模型设置按钮展开下拉面板 | 面板具有 `bg-popover` 且不含 `bg-popover/95`；`ChatComposer` 根容器提升至 `z-30` |

### 3. `ResearchCommand.vue` 截断与省略号（`apps/web/test/watchlist-ui.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-CMD-01` | P0-5 `⌘K` 与自选 `+` 弹窗截断类 | 分别以 `mode="research"` 与 `mode="watchlist"` 打开 `ResearchCommand`，传入超长公司名 `Berkshire Hathaway Inc. Class A Common Stock` | `CommandItem` 含 `w-full min-w-0 overflow-hidden`，名称 `<p>` 含 `truncate`，右侧操作标签含 `shrink-0` |

### 4. `WatchlistPanel.vue` 悬停不跳动与涨跌幅格式（`apps/web/test/watchlist-ui.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-WL-01` | P1-7 绝对定位渐隐覆盖 | 渲染含报价的自选行 | 操作按钮容器含 `absolute inset-y-0 right-0`，**不再包含** `max-w-0` / `group-hover:max-w-[56px]`；新建研究与移除按钮仍可点击触发 `newResearch` / `remove` |
| `TC-WL-02` | P1-8 自选涨跌幅 2 位小数 | 传入 `changePercent: 0` 与 `changePercent: -1` | 分别渲染 `"0.00%"` 与 `"-1.00%"`（同步更新既有 `:256` 断言） |

### 5. `PriceChart.vue` Canvas 底部刻度防腰斩（`apps/web/test/research-report.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-CHART-01` | P0-3 `rightPriceScale` 配置校验 | 挂载 `<PriceChart>` 并 spy `createChart` 返回的 `applyOptions` | `applyOptions` 传入 `rightPriceScale.entireTextOnly === true` 且 `rightPriceScale.scaleMargins.bottom >= 0.14` |

### 6. `ResearchMarkdown.vue` 表格纯数字列右对齐（`apps/web/test/ux-craft-components.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-MD-01` | P1-8 纯数字列自动右对齐 | 渲染无 `---:` 对齐标记的 GFM 表格：列 1 指标名（文本）、列 2 数值（`325.00` / `$1,234.50` / `—`）、列 3 涨跌幅（`+12.34%` / `-1.00%`）、列 4 备注（含非数字文本） | 列 2、列 3 的 `th` 与 `td` 均标记 `data-numeric-col="true"`；列 1、列 4 不标记 |
| `TC-MD-02` | P1-8 全占位符列不误判 | 渲染某列全部为 `"—"` 的表格 | 该列不标记 `data-numeric-col="true"` |
| `TC-MD-03` | P1-8 含引用角标的数字单元格 | 渲染 `sources` 含 `ev_11111111` 的表格，数值列包含 `325.00 [ev_11111111]` 与 `+4.50%` | 克隆节点剥离引用角标后仍准确识别为数字列，该列 `th`/`td` 标记 `data-numeric-col="true"` |
| `TC-MD-04` | P1-8 显式居中 `:---:` 数字列不被覆盖 | 渲染带 `:---:` 居中对齐语法的纯数字列（`align="center"` / `style="text-align:center"` / `text-center`） | 保留显式居中对齐，**不标记** `data-numeric-col="true"` |
| `TC-MD-05` | P1-8 流式 / `content` 变更清除旧属性 | 先渲染纯数字列，随后 `setProps({ content })` 将该列更新为文本列 | 旧 `data-numeric-col` 属性被清除，不再错误右对齐 |

### 7. `StageTimeline.vue` Trace 来源去重与计数（`apps/web/test/live-streaming-settings.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-TRACE-01` | P1-10 Trace 来源胶囊按中文去重并附计数 | 以 `trace: true` 挂载 `StageTimeline`，传入 3 条不同原始 key 但同中文显示名的证据（如 `longport:quote`、`longport:depth`、`longport:trades` 均映射为 `Longbridge 数据源`）及 1 条 `yahoo:quote` | `live-evidence-sources` 中仅渲染 1 个 `"Longbridge 数据源"` 胶囊并带计数 `3`，以及 1 个 `"Yahoo 行情"` 胶囊并带计数 `1` |

### 8. `SettingsPage.vue` 移动端 Tab 隐藏滚动条 & `App.vue` 首页/顶栏/Trace/移动端目录（`apps/web/test/report-reader.test.ts` & `ux-mobile-craft.test.ts`）
| 用例 ID | 覆盖项 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-SET-01` | P1-11 设置页 Tab 隐藏滚动条 | 挂载 `SettingsPage` | `nav[aria-label="设置分组"]` 包含 `no-scrollbar` 类 |
| `TC-HOME-01` | P0-4 + P1-11 首页副标题与持仓条 | 挂载 `App.vue` 首页态 | 副标题包含 `"输入 A 股、港美股公司名或市场主题"`；`home-market-pulse` 包含 `flex-wrap sm:flex-nowrap`；持仓价格/盈亏使用千分位与 2 位小数 |
| `TC-HDR-01` | P0-2 + P1-11 会话顶栏合并与去重 | 进入 `ticker: "0700.HK", title: "0700.HK 研究分析"` 会话 | `mobile-header` 不再渲染；`conversation-header` 内含 `mobile-sidebar-btn` 与 `mobile-toc-btn`；标题 Badge 为 `0700.HK`、文本为 `研究分析`（不重复出现两次 `0700.HK`） |
| `TC-TOC-01` | P0-2 + P1-8 移动端目录 Bottom Sheet & 持仓卡片格式 | 传入持仓 `quantity: 1200, pnlPct: -1` 并点击 `mobile-toc-btn` | 打开目录 Bottom Sheet，渲染 `data-testid="sheet-position-card"`（含千分位 `"1,200 股"` 与 2 位小数 `"-1.00%"`）与 `report-toc-mobile` 章节列表；点击某章节后关闭 Sheet；模拟视口跨越 `min-width: 768px` 时自动关闭 Sheet（无遮罩残留） |
| `TC-DOCK-01` | P1-9 底部渐隐遮罩 | 会话态渲染 `followup-composer-dock` | 存在 `data-testid="followup-composer-fade"`，具备 `min-h-[96px]` 与 `pointer-events-none` |
| `TC-TRACE-02` | P1-10 Trace 抽屉宽度收束 | 打开 `processDrawerOpen` | 抽屉容器含 `sm:max-w-[580px] lg:max-w-[620px]`，不含 `lg:max-w-[980px]` |

---

## 二、Playwright E2E 回归测试（`e2e/workbench.spec.ts`）

| 用例 ID | 视口 | 验证内容 | 预期结果 |
| :--- | :--- | :--- | :--- |
| `TC-E2E-MOB-01` | `751×854` & `390×844` | 同步更新既有 `:579-586` 研报页移动端测试：检验单层合并顶栏、无水平溢出、双行追问框与目录 Bottom Sheet | 1. 研报页 `mobile-header` 不存在，`conversation-header` 与 `mobile-sidebar-btn` 可见且顶栏高度 `<= 60px`；<br>2. `390×844` 下 `followup-composer-dock` 内 `research-prompt-input` 宽度 `>= 260px` 且 `plain-language-toggle` 可见；<br>3. 点击 `mobile-toc-btn` 呼出目录 Bottom Sheet，点击章节项后 Sheet 关闭；<br>4. `document.documentElement.scrollWidth <= viewportWidth`。 |
| `TC-E2E-REG-01` | `1440×900` | 全量运行现有 `e2e/workbench.spec.ts`（含 `conversation-header` 标题断言、`watchlist` 涨跌幅、Trace 抽屉、风险面板百分比） | 全部用例 100% 通过，零新增控制台错误。 |

---

## 三、验收门禁命令（对齐 `Anchor/AGENTS.md`）

1. `pnpm typecheck`（全包零错误）
2. `pnpm lint`（Biome 格式化与架构边界零告警）
3. `pnpm test`（全量 Vitest 单测通过）
4. `pnpm build`（全包生产构建零错误）
5. `pnpm test:e2e`（Playwright E2E 全量通过）
