# P3 · 个人投研资产库 MVP 测试用例清单（02-test-cases.md）

本文档覆盖单元测试（`packages/shared`、`apps/bridge`、`apps/web`）、安全与迁移测试及 Playwright E2E 回归场景，对应 `01-design.md` 全部功能与红线。

---

## 1. 共享契约单元测试（`packages/shared/test/thesis.test.ts`）

| 用例编号 | 测试场景 | 输入与断言 |
|---|---|---|
| TC-SH-01 | `createThesisRequestSchema` 合法输入与规范化 | `symbol: " aapl "` 规范化为 `"AAPL"`；单行文本去除控制字符与多余空白；多行 `coreClaim` 保留换行并去控制字符；`baselineAt` 同时接受纯日期 `"2026-12-19"` 与 RFC3339 `"2026-12-19T16:00:00Z"`，拒绝非法日期 `"2026-02-30"` |
| TC-SH-02 | 基准价与基准币种成对校验 | 仅传 `baselinePrice: 180` 无 `baselineCurrency` → 校验失败；仅传 `baselineCurrency: "USD"` 无 `baselinePrice` → 校验失败；两者均 `null` → 通过 |
| TC-SH-03 | 有限正数与币种格式校验 | `baselinePrice: 0` / `-10` / `NaN` / `Infinity` → 失败；`baselineCurrency: "USD"` / `"HKD"` / `"CNY"` / `"USDT"` → 通过，`"us"` / `"123"` → 失败 |
| TC-SH-04 | 长度与数组上限及重复假设 ID 拦截 | `coreClaim` > 1000 字、`assumptions` > 10 条、`killCriteria` > 10 条、重复 `assumption.id` → 全部校验失败 |
| TC-SH-05 | `updateThesisRequestSchema` 空对象拦截与合法局部更新 | `{}` 与 `{ rating: undefined }` 均校验失败；仅更新 `assumptions` 或 `status + reviewOutcome + reviewNote` → 通过 |

---

## 2. 数据库迁移与 Repository 测试（`apps/bridge/test/repository.test.ts`）

| 用例编号 | 测试场景 | 预期结果 |
|---|---|---|
| TC-DB-01 | 新库初始化（v0 → v7） | `user_version === 7`，存在 `theses` 表及 `idx_theses_status_updated`、`idx_theses_symbol_status_updated` 索引 |
| TC-DB-02 | 平滑无损迁移（v6 → v7） | 构造真实 v6 库（含已有 `research_sessions`、`session_turns`、`evidence_records`、`report_snapshots`、`clarification_sets`），调用 `initDatabase()` 后原有记录完整保留、不触发旧表重建、`user_version === 7`、`PRAGMA foreign_key_check` 为空 |
| TC-DB-03 | 跨版本迁移（v1/v5 → v7）与未来版本拦截（v99） | v1..v5 均可无损升至 v7；更新既有 `repository.test.ts:1154` 断言至 `SCHEMA_USER_VERSION`；v99 仍抛出 `Unsupported database schema` |
| TC-DB-04 | `theses` 完整 CRUD 与排序/筛选 | `createThesis`、`getThesis`、`listTheses({ status, symbol })` 按 `updated_at DESC` 返回；`deleteThesis` 返回 `true` / 二次删除返回 `false` |
| TC-DB-05 | 归档与重新激活时间戳联动 | `updateThesis(id, { status: "archived", reviewOutcome: "right_logic_profit", reviewNote: "..." })` 自动写入 `archivedAt`；重新置 `status: "active"` 清空 `archivedAt = null` |
| TC-DB-06 | 外键 `ON DELETE SET NULL` 与孤儿/跨会话容错 | 1) 创建指向不存在 `sourceSessionId` 的逻辑卡时 `sourceSessionId` 与 `sourceTurnId` 均自动置 `null` 不报错；2) `sourceSessionId: null` 且传入非空 `sourceTurnId` 时 `sourceTurnId` 强制置 `null`；3) 传入不属于 `sourceSessionId` 的跨会话 `sourceTurnId` 时 `sourceTurnId` 置 `null`；4) 删除已关联的 `research_session` 后，逻辑卡依然存在且 `sourceSessionId === null`、`sourceTurnId === null` |
| TC-DB-07 | 分支覆盖率门禁 | `pnpm test:coverage` 下 `repository.ts` 分支覆盖率保持 **>= 85%** |

---

## 3. Bridge HTTP API 与安全测试（`apps/bridge/test/thesis-api.test.ts`）

| 用例编号 | 测试场景 | 预期结果 |
|---|---|---|
| TC-API-01 | 未鉴权访问拦截 | 无 Cookie 请求 `GET/POST /api/theses`、`PATCH/DELETE /api/theses/:id` 全部返回 `401` + `X-Anchor-Auth: session-required` + `Cache-Control: no-store` |
| TC-API-02 | 跨站 CSRF Origin 拦截 | 携带有效 Cookie 但 `Origin: https://evil.example` 或缺失 `Origin` 发起 `POST`/`PATCH`/`DELETE /api/theses*` 全部返回 `403` |
| TC-API-03 | 完整 CRUD 闭环 | `POST /api/theses` 返回 `201`；`GET /api/theses?status=active&symbol=AAPL` 返回刚创建记录；`PATCH /api/theses/:id` 切换假设状态并归档返回 `200`；`DELETE /api/theses/:id` 返回 `200 { id, deleted: true }` |
| TC-API-04 | 参数错误与 404/405 边界 | 非法 `status` 查询参数返回 `400`；非法 JSON/Zod 失败（如 `baselinePrice` 缺币种、超长文本）返回 `400` 且不含堆栈；不存在 `:id` 执行 `PATCH`/`DELETE` 返回 `404`；`PUT /api/theses` 返回 `405` + `Allow: GET, POST`，`GET /api/theses/:id` 返回 `405` + `Allow: PATCH, DELETE` |
| TC-API-05 | XSS 载荷存储与安全回显 | `coreClaim` 含 `<script>alert(1)</script>` 按纯文本原样落库并通过 JSON 返回（`Content-Type: application/json`），不触发任何 HTML 解释 |

---

## 4. 前端工具与组件单元测试（`apps/web/test/`）

### 4.1 研报提取、涨跌幅与复核 Prompt（`apps/web/test/thesis-utils.test.ts`）

| 用例编号 | 测试场景 | 预期结果 |
|---|---|---|
| TC-FE-U1 | 结构化研报无损提取、纯日期兼容与超限截断封顶 | 1) 含 `researchOverview.verdict` + `marketSnapshots(quote/history 纯日期 asOf)` 的 `ReportBundle` 正确提取全部字段；2) `verdict.summary`（1500 字）、`claim.text`（500 字）、`thesisKillers`（15 条）提取后自动清洗截断至 <=1000/<=300 字且数组 <=10 条，结果直接通过 `createThesisRequestSchema.safeParse` |
| TC-FE-U2 | 纯 Markdown 旧研报与无行情回退 | 无 `researchOverview` 与 `marketSnapshots` 时，优雅回退 `session.ticker` + `extractQuickSummary(markdown)`，基准价/币种/时点均为 `null` |
| TC-FE-U3 | 同币种涨跌幅计算与跨币种严格隔离 | `USD` vs `USD`（100 → 115）返回 `{ available: true, returnPct: 15 }`；`USDT` vs `USD` 或 `HKD` vs `USD` 返回 `{ available: false, returnPct: null, reason: "currency_mismatch" }`；无基准价或无现价返回 `available: false` |
| TC-FE-U4 | 一键复核 Prompt 组装 | 生成的 Prompt 完整包含标的、原评级、基准价/现价（同币种）、核心逻辑、带中文状态标签的逐条假设与失效红线，无底层协议术语 |

### 4.2 UI 组件与集成测试（`apps/web/test/thesis-ui.test.ts` & 回归既有单测）

| 用例编号 | 测试场景 | 预期结果 |
|---|---|---|
| TC-FE-C1 | 研报操作栏入口显隐规则 | 非 Plan 已完成研报在 `conversation-header`（`header-save-thesis-btn`）与 `ReportReader` 底部工具栏均展示「沉淀逻辑卡」；Plan 模式下两者均隐藏 |
| TC-FE-C2 | `SaveThesisDialog` 预填、编辑与同步加自选 | 点击「沉淀逻辑卡」打开弹窗并自动预填字段；支持增删假设/红线；勾选「同步加入自选观察」保存后同时触发 `POST /api/theses` 与 `watchlist.add(symbol)` |
| TC-FE-C3 | `WatchlistPanel` 逻辑徽标 DOM 隔离与既有回归 | 同币种活跃逻辑卡在独立兄弟 `<button>` 中展示评级短签与 `[title="研判至今涨跌幅"]`（无嵌套 `<button>`，不与悬浮操作层冲突），点击触发 `openThesis(thesis.id)`；跨币种仅展示评级短签不展示错误涨跌幅；既有 `TC-WL-01` / `TC-WL-02`（`[title="当日涨跌幅"]`）全部通过 |
| TC-FE-C4 | `ThesisLibraryView` 完整交互闭环 | 活跃/已归档筛选切换；点击假设状态胶囊即时调用 `PATCH /api/theses/:id` 并在失败时回滚；点击「按最新数据一键复核」触发新研究会话；提交「归档并复盘」表单后移入已归档并展示归因与教训 |
| TC-FE-C5 | 孤儿逻辑卡与静默拉取兼容 | `sourceSessionId` 对应会话已删除时详情页显示「原研报已移除」而不报错；既有 `conversation-ui.test.ts` / `watchlist-ui.test.ts` / `ux-mobile-craft.test.ts` / `ux-wave3.test.ts` / `report-reader.test.ts` 在未 stub `/api/theses` 时零回归、不污染 `apiError` |
| TC-FE-C6 | 路由与无 Router 兼容 | 通过 `/theses` 与 `/theses/:id` 均可直达逻辑库并选中对应逻辑卡；无 `vue-router` 挂载时通过本地状态平滑切换 |

---

## 5. Playwright 端到端测试（`e2e/workbench.spec.ts` 新增用例）

| 用例编号 | 端到端路径 | 验收断言 |
|---|---|---|
| TC-E2E-01 | 研报沉淀 → 自选展示 → 逻辑库跟踪 → 归档复盘 → 刷新持久化 | 1) Mock ACP 完成一次 `AAPL` 研究；2) 点击 `header-save-thesis-btn` 打开弹窗，核验预填内容并勾选加入自选后保存；3) 左侧自选股显示逻辑徽标；4) 点击侧边栏「投研逻辑库」进入 `/theses`，切换某条假设为「已兑现」；5) 刷新页面确认 SQLite 持久化生效；6) 提交「归档并复盘」（选「逻辑对赚钱」+ 填写教训），确认卡片移至「已归档」列表 |
| TC-E2E-02 | 一键 AI 复核闭环 | 在活跃逻辑卡详情点击「按最新数据一键复核」，自动创建新研究会话并携带原逻辑 Prompt 触发 Mock ACP 研究完成 |

---

## 6. 提交前全量门禁命令

- `pnpm typecheck`
- `pnpm build`
- `pnpm lint`
- `pnpm test`
- `pnpm test:coverage`（核验 `repository.ts` 等核心模块分支覆盖率 >= 85%）
- `pnpm test:e2e`
