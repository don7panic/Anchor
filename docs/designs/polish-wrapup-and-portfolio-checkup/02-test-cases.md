# P1 体验收尾 + 首页「我的持仓」一键「组合体检」测试矩阵

- **Feature Slug**: `polish-wrapup-and-portfolio-checkup`
- **Spec Reference**: `docs/designs/polish-wrapup-and-portfolio-checkup/01-design.md`

---

## 1. 单元测试用例清单

### 1.1 F1 — 连续引用胶囊折叠（`>= 4` 枚）
目标测试文件：`apps/web/test/report-reader.test.ts`（或新增 `apps/web/test/citation-group.test.ts`）

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F1-01` | 正文 Markdown 连续 3 枚引用（`[ev_1][ev_2][ev_3]` 或 `[ev_1, ev_2, ev_3]`） | 不折叠；渲染 3 枚 `citation-badge-1/2/3`，无 `citation-cluster-toggle` |
| `TC-F1-02` | 正文 Markdown 连续 6 枚引用（相邻括号 `[ev_1][ev_2]...[ev_6]`） | 默认渲染前 2 枚 `citation-badge-1/2` + 1 枚 `citation-cluster-toggle`（文案 `+4 条来源`，`aria-expanded="false"`） |
| `TC-F1-03` | 正文 Markdown 单括号多 ID（`[ev_1, ev_2, ev_3, ev_4, ev_5]`） | 同上折叠为前 2 枚 + `+3 条来源`；点击胶囊后原地展开 5 枚角标且按钮变为「收起」（`aria-expanded="true"`）；点击第 5 枚触发 `selectCitation` 正确载荷 |
| `TC-F1-04` | 结构化概览 `ReportReferences`（如 `ExecutiveVerdictCard`）传入 5 条 `evidenceIds` | 默认渲染前 2 枚 `overview-reference-*` + `+3 条来源`；点击展开后可点击任意一条触发 `select` |
| `TC-F1-05` | Markdown 链接内含 4 枚连续引用 + 表格数值列单元格含 4 枚连续引用 | 折叠胶囊被 `splitLinkParts` 拆出 `<a>` 外（无 `<button>` 嵌套在 `<a>`）；表格数值列仍正确标 `data-numeric-col="true"` |
| `TC-F1-06` | 4 枚已解析引用后紧跟 1 枚未核验 `missing` 引用 | 已解析 4 枚正常折叠，未核验引用仍独立渲染 `[未核验引用: ev_...]` 告警不被吞没 |
| `TC-F1-07` | 单括号混合 `[ev_1, ev_2, ev_missing, ev_3, ev_4]` | 按原文顺序输出 `[1][2]` → `[未核验引用: ev_missing]` → `[3][4]`（不乱序、不吞告警、各自 `< 4` 不误折叠） |
| `TC-F1-08` | 跨括号重复 `[ev_1][ev_2][ev_1][ev_2]`（去重后仅 2 枚） | 按 `evidenceId` 去重后数量 `< 4`，不折叠，仅渲染 `[1][2]` |
| `TC-F1-09` | 流式 `final=false` 下 4 枚未就绪 `pending` token `[ev_aaaa0001]...[ev_aaaa0004]` | `pending` 节点不参与折叠，均独立渲染 `streaming-pending-citation-*` |

### 1.2 F2 — `投委会结论` 对齐 + 底部/打印头实际模型名
目标测试文件：`apps/web/test/report-reader.test.ts`、`apps/web/test/research-report.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F2-01` | `ExecutiveVerdictCard` 渲染评级 + 建议仓位 + 主观置信度 | 三个 `data-testid`（`verdict-rating`/`verdict-position`/`verdict-confidence`）正常展示，顶层容器采用顶部对齐（`items-start`） |
| `TC-F2-02` | `ReportReader` 传入 `agentId="codex"` 且 `modelLabel="Qwen4-35B-A3B · medium"` | 底部 `report-toolbar` 与打印 `header` 均显示 `Qwen4-35B-A3B · medium`，不显示 `Codex` |
| `TC-F2-03` | `ReportReader` 仅传 `agentId="codex"`（不传 `modelLabel`） | 底部与打印头回退显示 `Codex`（向后兼容既有测试） |
| `TC-F2-04` | `ConversationTurn` 含 `turn.actualConfig = { modelId: "qwen4-35b-a3b", effortId: "medium" }` 且 `catalog` 包含该模型（带 `ZDR` 内部标签） | 透传清洗后的实际模型名给 `ReportReader`，底部元信息不含 `ZDR` 或 `Codex` |

### 1.3 F3 — `Trace` 抽屉 `quant_calc` 中文指标摘要
目标测试文件：`apps/bridge/test/evidence-view.test.ts`、`apps/web/test/live-streaming-settings.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F3-01` | `evidenceView()` 处理 `quant:calc` 记录，表达式分别为 `price / eps`、`net_income / equity`、`(rev_2025 - rev_2024) / rev_2024`、`operating_cash_flow - capex` | `rawPayload.metricLabel` 分别输出 `"市盈率 (PE)"`、`"净资产收益率 (ROE)"`、`"营收增速"`、`"自由现金流 (FCF)"`；且 `rawPayload` 中不包含原始 `expression` 字段 |
| `TC-F3-02` | `evidenceView()` 处理无法识别的通用表达式（如 `a + b * 2`） | `rawPayload.metricLabel` 为 `undefined`，不透出 `a + b * 2` |
| `TC-F3-02b` | 安全回归：`quant:calc` 记录含伪造 `rawPayload.metricLabel = "<script>alert(1)</script>"`；以及非 `quant:calc`（如 `quant:risk`）含 `expression: "price / eps"` | 伪造 `metricLabel` 被拒绝丢弃；非 `quant:calc` 记录永不输出 `metricLabel`；对已投影记录再次调用 `evidenceView()` 保持白名单值幂等 |
| `TC-F3-03` | `StageTimeline` 在 `trace=true` 模式下渲染带 `metricLabel` 的 `quant_calc` 事件 | 行文本包含 `计算核心财务与估值指标 · 市盈率 (PE)`，同时保留 `quant_calc`、`ev_*` 与耗时 |
| `TC-F3-04` | `StageTimeline` 在 `embedded=true`（非 Trace）模式下渲染 7 次 `quant_calc` | 仍正常合并为 1 组 `计算核心财务与估值指标` + `×7`（回归不破坏） |

### 1.4 F4 — 访问 `/` 默认进入干净首页
目标测试文件：`apps/web/test/conversation-ui.test.ts`（或新增路由用例）

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F4-01` | `sessionStorage` 存有 `anchor.activeSessionId = "sess_1"`，挂载带 Router 的 `App` 并位于 `/`（`route.name === "home"`） | 不调用 `loadSession("sess_1")`，主区域渲染 `research-home` |
| `TC-F4-02` | 挂载带 Router 的 `App` 并位于 `/sessions/sess_1`（`route.name === "session"`） | 正常调用 `loadSession("sess_1")` 并渲染会话页 |

### 1.5 F5 — 首页 6 张模板卡片（含 2 张零术语新手入口）
目标测试文件：`apps/web/test/conversation-ui.test.ts`、`apps/web/test/report-reader.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F5-01` | 渲染首页模板区域 `quick-examples` | 共 6 张卡片（`quick-example-0..5`），其中 `[2]`、`[3]` 为零术语新手卡片（类别「新手入门」） |
| `TC-F5-02` | 点击 `quick-example-2`（带 `plainLanguage: true`） | 首页输入框自动填入对应提示词与 `NVDA`，`skillId` 设为 `risk-assessment`，且「大白话」开关变为激活态（`aria-pressed="true"`） |
| `TC-F5-03` | 点击 `quick-example-0`（未设 `plainLanguage`） | 「大白话」开关重置为未激活态（`aria-pressed="false"`） |
| `TC-F5-04` | `ChatComposer` 受控模式 `v-model:plainLanguage` 与 `goHome()` / `handleCreateSession()` 成功后复位 | 点击大白话按钮触发 `update:plainLanguage`；点击返回首页或创建会话成功后 `researchPlainLanguage` 重置为 `false` |

### 1.6 F6 — 设置页「跟随系统」主题
目标测试文件：`apps/web/test/ux-wave3.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F6-01` | 首次访问（`localStorage` 无 `anchor.theme`） | `theme` 默认为 `"light"`，`document.documentElement` 不含 `dark` 类 |
| `TC-F6-02` | 在 `AppearanceSettings` 点击 `theme-system`（「跟随系统」），模拟 `matchMedia("(prefers-color-scheme: dark)")` 初始 `matches: true` | `localStorage("anchor.theme") === "system"`，`theme-system` `aria-pressed="true"`，`html.dark` 生效 |
| `TC-F6-03` | 处于 `"system"` 模式时，触发 `matchMedia` `change` 事件切为 `{ matches: false }` | `html.dark` 实时移除，`isDark` 变为 `false` |

### 1.7 F7 — 右侧目录高亮灵敏度
目标测试文件：`apps/web/test/report-reader.test.ts` 或 `apps/web/test/ux-craft-components.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F7-01` | 滚动容器接近底部（`scrollTop + clientHeight >= scrollHeight - 24`）即使最后一个章节 `top` 仍大于阈值 | `activeTocId` 自动切换为目录最后一项（`section-sources`） |
| `TC-F7-02` | 正常滚动过程中某章节进入视口上 28% 区域 | `activeTocId` 及时切换为该章节 |

### 1.8 F8 — 首页「我的持仓」一键「组合体检」
目标测试文件：`apps/web/test/ux-mobile-craft.test.ts`

| 用例 ID | 场景 | 预期结果 |
|---|---|---|
| `TC-F8-01` | `buildPortfolioCheckupPrompt()` 传入 8 条持仓 + 总市值 + 现金 | 输出包含全部 8 条持仓（不截断前 6 条）、股数/成本价/现价/权重/盈亏、总市值与现金；缺失可选字段不输出 `null`/`undefined`/`NaN` |
| `TC-F8-02` | 首页无持仓（`portfolio.positions = []` 或 `portfolio = null`） | 不渲染 `home-portfolio-checkup-btn` |
| `TC-F8-03` | 首页有持仓且本地引擎就绪，点击 `home-portfolio-checkup-btn` | 立即调用 `POST /api/sessions`，载荷 `skillId: "portfolio-review"`、`mode: "auto"`、不含单标 `ticker`、`prompt` 包含全部持仓明细 |
| `TC-F8-04` | 首页有持仓但引擎未就绪（`availableAgentCount === 0` 或 `catalogBusy`） | `home-portfolio-checkup-btn` 处于 `disabled` 状态且带有明确 `title` 提示 |
| `TC-F8-05` | 边界与安全：`buildPortfolioCheckupPrompt()` 传入空持仓返回 `""`；持仓名含恶意文本（如 `<script>` / 控制字符）经 `sanitizeDisplayText` 清洗 | 空持仓不触发请求；清洗后文本不含危险 HTML 标签或控制字符；`POST /api/sessions` 载荷明确不含 `ticker` 字段 |

---

## 2. 回归与验收命令

```bash
# 1. 类型检查与代码规范
pnpm --filter @anchor/bridge typecheck
pnpm --filter @anchor/web typecheck
pnpm exec biome check apps/bridge/src/server/evidence-view.ts apps/bridge/test/evidence-view.test.ts apps/web/src apps/web/test

# 2. Bridge 单元测试
pnpm --filter @anchor/bridge test -- test/evidence-view.test.ts

# 3. Web 全量单元测试（含新增与既有回归）
pnpm --filter @anchor/web test

# 4. E2E 关键路径回归（若有 Playwright 环境）
pnpm exec playwright test e2e/workbench.spec.ts
```
