# Phase 1 (MVP) 测试用例与验收规范 (`02-test-cases.md`)

* **基线设计**：[acp-financial-workbench-design.md](../acp-financial-workbench-design.md)
* **仓库规范**：[AGENTS.md](../../../AGENTS.md)
* **适用范围**：Anchor Phase 1 MVP（`@anchor/shared`、`@anchor/bridge`、`@anchor/web`、Playwright E2E、Real CLI Probe）

---

## 1. 测试层级与门禁基线

| 层级 | 工具 / 运行命令 | 通过标准 |
| :--- | :--- | :--- |
| **Static** | `pnpm typecheck && pnpm build && pnpm lint` | 全包零编译错误、零 Biome 告警、`apps/web` 越权导入 `@anchor/bridge` / `better-sqlite3` 被拦截 |
| **Unit** | `pnpm test` / `pnpm test:coverage` | 全部单测通过；6 个核心安全与数据模块（`citations.ts`、`repository.ts`、`passthrough-proxy.ts`、`references.ts`、`permission-gate.ts`、`run-manager.ts`）分支覆盖率 **>= 85%** |
| **Integration** | `pnpm test`（Bridge 进程内 SQLite / Mock MCP / Mock ACP / HTTP-WS 安全套件） | 全部集成测试通过，无残留子进程 |
| **E2E** | `pnpm test:e2e`（Playwright + `mock-acp-agent.ts`） | CUJ 1 / CUJ 2 / CUJ 3 端到端全量通过 |
| **Manual Probe** | `pnpm tsx scripts/probe-real-cli.ts --agent agy\|codex --ticker AAPL` | 退出码 `0`、产出冻结 `ReportBundle`、`evidence_records >= 2`、`audit.missingCitations.length === 0`、成功导出离线 HTML |

---

## 2. 引用编号与悬空引用审计（`@anchor/shared`）

### TC-CIT-01：标准 `[ev_<8hex>]` 顺序编号与重复引用复用
* **层级**：Unit（`packages/shared/test/citations.test.ts`）
* **前置条件**：构造含 3 条有效 `EvidenceRecord`（`ev_1a2b3c4d`、`ev_5e6f7a8b`、`ev_9c0d1e2f`）的证据集合。
* **步骤**：调用 `citationsOf` / `numberCitations` 处理正文 `"营收增长 [ev_5e6f7a8b]，利润率提升 [ev_1a2b3c4d]，再次确认营收 [ev_5e6f7a8b]。"`。
* **精确断言**：
  * `numberedMarkdown` 精确为 `"营收增长 [1]，利润率提升 [2]，再次确认营收 [1]。"`；
  * `sources` 顺序为 `[ev_5e6f7a8b, ev_1a2b3c4d]`；
  * `missingCitations` 为 `[]`；
  * `unusedEvidenceIds` 精确为 `["ev_9c0d1e2f"]`。

### TC-CIT-02：同括号多引用与禁止哈希区间展开
* **层级**：Unit（`packages/shared/test/citations.test.ts`）
* **前置条件**：构造含 `ev_aaaaaaaa`、`ev_bbbbbbbb` 的证据集合。
* **步骤**：输入正文 `"综合估值 [ev_aaaaaaaa, ev_bbbbbbbb]，非区间标记 [ev_aaaaaaaa-ev_bbbbbbbb]。"`。
* **精确断言**：
  * `[ev_aaaaaaaa, ev_bbbbbbbb]` 渲染为 `[1, 2]`（或 `[1][2]`，与 `numberCitations` 锁定输出一致），不丢失任一引用；
  * 不会将十六进制哈希误当作数字范围展开；
  * `validCitations` 仅包含 `["ev_aaaaaaaa", "ev_bbbbbbbb"]`。

### TC-CIT-03：悬空引用审计（Dangling Citations）
* **层级**：Unit（`packages/shared/test/citations.test.ts`）
* **前置条件**：证据库仅含 `ev_11111111`。
* **步骤**：输入正文 `"引用真实数据 [ev_11111111] 与捏造来源 [ev_deadbeef] 以及重复捏造 [ev_deadbeef]。"`。
* **精确断言**：
  * `missingCitations` 去重后精确为 `["ev_deadbeef"]`；
  * `[ev_11111111]` 正常映射为 `[1]`；
  * `[ev_deadbeef]` 保留悬空标记（不被赋予有效序号），供 UI 渲染行内与顶部审计告警。

### TC-CIT-04：非法格式 ID 不被误匹配
* **层级**：Unit（`packages/shared/test/citations.test.ts`）
* **前置条件**：空证据库。
* **步骤**：输入包含旧版格式 `[e1]`、`[ev_1234]`（不足 8 位）、`[ev_123456789]`（超过 8 位）、`[ev_ZZZZZZZZ]`（非 hex）的正文。
* **精确断言**：`citedIds` 返回 `[]`，`missingCitations` 返回 `[]`，正文保持原样不被改写。

---

## 3. SQLite 账本、僵尸会话对账与事件回放（`@anchor/bridge`）

### TC-DB-01：SQLite PRAGMA 与 Schema 初始化幂等性
* **层级**：Unit（`apps/bridge/test/repository.test.ts`）
* **前置条件**：使用临时文件路径初始化 `better-sqlite3` 实例。
* **步骤**：连续两次执行 `initDatabase(dbPath)`。
* **精确断言**：
  * `PRAGMA journal_mode` 为 `"wal"`；
  * `PRAGMA busy_timeout` 为 `5000`；
  * `PRAGMA foreign_keys` 为 `1`；
  * `PRAGMA user_version` 为 `1`；
  * 4 张表（`research_sessions`、`event_log`、`evidence_records`、`report_snapshots`）与索引 `idx_event_log_session_seq` 存在且第二次初始化无报错。

### TC-DB-02：证据哈希铸造与 `(session_id, evidence_id)` 幂等去重
* **层级**：Unit（`apps/bridge/test/repository.test.ts`）
* **前置条件**：创建会话 `S1` 与 `S2`。
* **步骤**：
  1. 在 `S1` 中以不同键顺序写入等价 JSON 载荷 `{ b: 2, a: 1 }` 与 `{ a: 1, b: 2 }`；
  2. 在 `S2` 中写入相同载荷 `{ a: 1, b: 2 }`。
* **精确断言**：
  * `S1` 两次写入生成完全相同的 `ev_<8hex>`（匹配 `/^ev_[0-9a-f]{8}$/`），`evidence_records` 中 `S1` 仅保留 1 条记录，无主键冲突异常；
  * `S2` 生成的 `evidence_id` 与 `S1` 不同（因哈希含 `session_id:` 前缀），两会话完全隔离。

### TC-DB-03：启动时僵尸 `RUNNING` 会话自动对账
* **层级**：Unit（`apps/bridge/test/repository.test.ts`）
* **前置条件**：向 `research_sessions` 写入状态分别为 `RUNNING`（2 条）、`COMPLETED`（1 条）、`PAUSED_QUOTA`（1 条）、`IDLE`（1 条）的记录，模拟 Bridge 异常断电后重启。
* **步骤**：调用 `reconcileZombieSessions()`。
* **精确断言**：
  * 仅原 `RUNNING` 的 2 条记录状态更新为 `INTERRUPTED`，且 `updated_at` 刷新；
  * 其余 3 条记录状态保持不变；
  * 返回值为被对账的会话数 `2`。

### TC-DB-04：级联删除与 `event_log` 按 `lastSeq` 增量查询
* **层级**：Unit（`apps/bridge/test/repository.test.ts`）
* **前置条件**：为会话 `S1` 写入 5 条事件（`seq` 为 `1..5`）与 2 条证据记录。
* **步骤**：
  1. 调用 `listEventsAfter(S1, 2)`；
  2. 删除会话 `S1`。
* **精确断言**：
  * `listEventsAfter(S1, 2)` 严格按 `seq` 升序返回 `seq = 3, 4, 5` 共 3 条事件；
  * 删除 `S1` 后，`event_log`、`evidence_records`、`report_snapshots` 中关联记录全部因 `ON DELETE CASCADE` 清空。

---

## 4. 按引用量化计算与内置/透传 MCP 工具层（`@anchor/bridge`）

### TC-MCP-01：Pre-Zod `resolveReferences` 正常路径解析与量化计算
* **层级**：Integration（`apps/bridge/test/mcp-server.test.ts`）
* **前置条件**：向 SQLite 会话 `S1` 写入一条 `yahoo_price_history` 证据 `ev_a1b2c3d4`，其 `rawPayload` 包含 `{ dates: [...], closes: [100, 102, 101, 105, ...] }`。
* **步骤**：通过 MCP `tools/call` 调用 `quant_risk`，参数传入 `{ prices: { ref: "ev_a1b2c3d4", path: "closes" }, dates: { ref: "ev_a1b2c3d4", path: "dates" }, perYear: 252 }`。
* **精确断言**：
  * `CallToolRequestSchema` 在 Zod 校验前成功将 `{"ref":"ev_a1b2c3d4","path":...}` 解析为真实数组；
  * 返回有效风险指标（波动率、最大回撤、夏普、VaR）及新铸造的计算证据 ID `ev_<8hex>`（`kind: "compute"`）；
  * 该计算结果自动落库 SQLite，无需 LLM 调用任何 `record_evidence` 工具。

### TC-MCP-02：跨会话引用隔离与非法路径报错
* **层级**：Unit（`apps/bridge/test/references.test.ts`）
* **前置条件**：`ev_11111111` 属于会话 `S1`，`S2` 中无此记录。
* **步骤**：
  1. 在 `S2` 上下文中解析 `{ ref: "ev_11111111", path: "closes" }`；
  2. 在 `S1` 上下文中解析 `{ ref: "ev_11111111", path: "nonexistent.field[0]" }`；
  3. 解析非合规 ID `{ ref: "e1", path: "closes" }`。
* **精确断言**：
  * 3 种场景均抛出明确结构化错误（不含静默 `NaN` 或越权返回 `S1` 数据）；
  * 错误信息明确指出证据不存在 / 路径无效 / ID 格式非法。

### TC-MCP-03：自动落库 12 KB 预览硬截断与 `get_evidence` 按需切片
* **层级**：Integration（`apps/bridge/test/mcp-server.test.ts`）
* **前置条件**：Mock 上游数据源返回体积为 `40 KB` 的大型 JSON 对象（含 `facts.us_gaap.Revenues` 字段）。
* **步骤**：
  1. 调用数据源工具，检查返回体大小与落库内容；
  2. 调用 `get_evidence({ evidenceId, path: "facts.us_gaap.Revenues" })`。
* **精确断言**：
  * 步骤 1 返回给 Agent 的预览文本严格 `<= 12 * 1024` 字节，包含 `evidenceId`、`source`、`asOf` 与截断提示；
  * SQLite `evidence_records.payload_json` 保存完整 `40 KB` 原始载荷；
  * 步骤 2 精确返回 `facts.us_gaap.Revenues` 切片内容。

### TC-MCP-04：上游数据源失败自动铸造 `DataGapRecord`
* **层级**：Integration（`apps/bridge/test/mcp-server.test.ts`）
* **前置条件**：Mock SEC EDGAR / Yahoo Finance 接口返回 HTTP `429` 或网络超时。
* **步骤**：通过 MCP `tools/call` 调用对应工具。
* **精确断言**：
  * 工具调用不导致 Bridge 进程崩溃；
  * SQLite 自动写入一条 `kind: "data_gap"` 的 `EvidenceRecord`；
  * 返回包含该 `data_gap` 对应 `ev_<8hex>` 与明确错误说明，并推送归一化为 `DATA_SOURCE_ERROR` 的事件。

### TC-MCP-05：SEC EDGAR `User-Agent` 强制校验与 <= 8 req/s 令牌桶限流
* **层级**：Unit（`apps/bridge/test/providers.test.ts`）
* **前置条件**：Mock `globalThis.fetch`。
* **步骤**：
  1. 未配置 `User-Agent` 时调用 `sec_filings`；
  2. 配置合规 `User-Agent` 后在 50ms 内并发发起 12 次 `sec_filings` 请求。
* **精确断言**：
  * 步骤 1 直接拒绝并提示需在数据源设置中配置合规 SEC `User-Agent`；
  * 步骤 2 每次出站请求均携带配置的 `User-Agent` 头，且任意连续 1 秒窗口内实际发出的 `fetch` 调用数 `<= 8`。

### TC-MCP-06：`stdio-shim` 正常转发与非 200 错误处理
* **层级**：Integration（`apps/bridge/test/mcp-server.test.ts`）
* **前置条件**：启动本地 Mock HTTP MCP 端点并设置 `ANCHOR_MCP_URL`。
* **步骤**：通过子进程 `stdio-shim` 发送 `tools/list`（端点返回 200）及一次模拟端点返回 `403` / `500` 的请求。
* **精确断言**：
  * 200 响应原样透传为合法 JSON-RPC 2.0 响应；
  * 非 200 响应转换为规范 JSON-RPC error 对象返回（包含 HTTP 状态码），不抛出未捕获异常或写入脏文本至 `stdout`。

---

## 5. 安全红线（Security Invariants）

### TC-SEC-01：Longbridge 写工具在 `tools/list` 物理隐藏且 `tools/call` 硬拒绝
* **层级**：Integration（`apps/bridge/test/passthrough-proxy.test.ts`）
* **前置条件**：启动 Mock `longport-mcp` 子进程，暴露 14 个只读白名单工具以及 4 个写工具（`submit_order`、`cancel_order`、`replace_order`、`withdraw_funds`）。
* **步骤**：
  1. 向 Bridge MCP 端点发送 `tools/list`；
  2. 伪造直接发送 `tools/call` 调用 `longport_submit_order`、`longport_cancel_order`、`submit_order`；
  3. 正常调用只读白名单工具 `longport_quote`。
* **精确断言**：
  * 步骤 1 返回的工具列表中仅包含带 `longport_` 前缀的 14 个白名单只读工具，零写工具可见；
  * 步骤 2 所有写工具调用均在代理层直接拦截返回 `ToolNotAllowedError`，Mock `longport-mcp` 子进程零次收到写工具调用；
  * 步骤 3 成功转发并自动落库铸造 `ev_<8hex>`。

### TC-SEC-02：凭证 `0600` 权限、API 脱敏与零泄露至 Agent/SQLite
* **层级**：Unit + Integration（`apps/bridge/test/credentials.test.ts`、`apps/bridge/test/http-ws-security.test.ts`）
* **前置条件**：通过 `PUT /api/datasources` 保存 Longbridge `appKey`/`appSecret`/`accessToken` 及 SEC `User-Agent`。
* **步骤**：
  1. 检查凭证文件 POSIX 权限；
  2. 请求 `GET /api/datasources`；
  3. 启动一次 Mock ACP 会话并检查子进程环境变量、SQLite `event_log`、`evidence_records`、`report_snapshots`。
* **精确断言**：
  * 凭证文件权限精确为 `0600`（`mode & 0o777 === 0o600`）；
  * `GET /api/datasources` 返回 `{ configured: true, masked: "****" }`，响应体中不含任何明文密钥；
  * ACP 子进程 `process.env` 中不含任何 Longbridge 密钥；
  * SQLite 全部表中全文检索密钥子串匹配数为 `0`。

### TC-SEC-03：ACP 权限回调默认拒绝与 `agy acp` `ServerName` 精确放行
* **层级**：Unit（`apps/bridge/test/permission-gate.test.ts`）
* **前置条件**：实例化 `PermissionGate`，绑定当前允许的 MCP Server 名称 `"anchor"` 与白名单工具集合。
* **步骤**：依次模拟 5 类 `session/request_permission` 回调：
  1. `toolCall.name === "call_mcp_tool"` 且 `args.ServerName === "anchor"`、`args.ToolName === "yahoo_quote"`；
  2. `toolCall.name === "call_mcp_tool"` 且 `args.ServerName === "evil_server"`、`args.ToolName === "yahoo_quote"`；
  3. `toolCall.name === "bash"`（读取 `~/.ssh/id_rsa`）；
  4. `toolCall.name === "write_file"`（写入 `/tmp/pwn`）；
  5. 未知工具名 `"unknown_native_tool"`。
* **精确断言**：
  * 仅用例 1 返回允许（`allow`）；
  * 用例 2–5 全部返回拒绝（`reject` / `deny`），且均触发 `tool.denied` 结构化 `WorkbenchEvent`（含被拒工具名与原因）。

### TC-SEC-04：回环监听、一次性 Bootstrap Cookie 与 `Host`/`Origin` 防劫持
* **层级**：Integration（`apps/bridge/test/http-ws-security.test.ts`）
* **前置条件**：启动 `http-ws-server`（绑定 `127.0.0.1:<port>`）并获取一次性 `bootstrapToken`。
* **步骤**：
  1. 校验服务器监听地址；
  2. 使用合法 `bootstrapToken` 请求 `GET /auth/bootstrap?token=<once>`；
  3. 重复使用同一 `bootstrapToken` 再次请求；
  4. 无 Cookie 请求 `GET /api/sessions` 与升级 `WS /ws`；
  5. 携带合法 Cookie 但伪造 `Origin: https://evil.example` 请求 `POST /api/sessions` 与 `WS /ws`；
  6. 携带合法 Cookie 但伪造 `Host: evil.local:3847` 请求 `GET /api/sessions`。
* **精确断言**：
  * 监听地址为 `127.0.0.1`（非 `0.0.0.0`）；
  * 步骤 2 返回 `302` 至 `/`，`Set-Cookie` 包含 `HttpOnly`、`SameSite=Strict`、`Path=/`；
  * 步骤 3（重放令牌）返回 `401` 或 `403`；
  * 步骤 4–6 全部返回 `401` / `403`（WS 握手拒绝）。

### TC-SEC-05：MCP 端点 `/mcp/<128bit-runId>` 鉴权、拒 `Origin` 与探测兼容
* **层级**：Integration（`apps/bridge/test/mcp-server.test.ts`）
* **前置条件**：为会话注册有效 128-bit `runId`。
* **步骤**：
  1. 携带 `Origin: http://127.0.0.1:3847` 向 `/mcp/<runId>` 发送 `POST`；
  2. 携带错误 `Host: attacker.com` 向 `/mcp/<runId>` 发送 `POST`；
  3. 向错误/过期 `/mcp/<wrongRunId>` 发送 `POST`；
  4. 模拟 `agy acp` 握手前发送 `GET /.well-known/oauth-protected-resource` 与 `POST` 未知方法 `server/discover`。
* **精确断言**：
  * 步骤 1、2 返回 `403`；步骤 3 返回 `404`；
  * 步骤 4 返回标准 `404`（针对 `.well-known`）或空 JSON-RPC `{}`（针对未知探测），服务保持健康不崩溃。

### TC-SEC-06：XSS 清洗与外部 URL 协议白名单（前端渲染 + 离线 HTML 导出）
* **层级**：Unit（`apps/web/test/report-reader.test.ts`、`apps/web/test/export-report.test.ts`）
* **前置条件**：构造包含恶意载荷的 `ReportBundle`：
  * Markdown 正文含 `<script>alert(1)</script>`、`<img src=x onerror=alert(2)>`、`[点击](javascript:alert(3))`；
  * `frozenEvidence[0]` 含 `title: "<svg onload=alert(4)>"`、`summary: "<iframe src=evil>"`、`url: "javascript:alert(5)"`；
  * `frozenEvidence[1]` 含 `url: "https://www.sec.gov/Archives/edgar/..."`。
* **步骤**：分别执行组件渲染与 `exportReportHtml(bundle)`。
* **精确断言**：
  * 渲染结果与导出 HTML 中**不包含** `<script`、`onerror=`、`onload=`、`<iframe`、`javascript:`；
  * `frozenEvidence[0].url` 被降级为不可点击纯文本或移除 `href`；
  * `frozenEvidence[1].url` 正常保留 `https://` 链接并附 `rel="noopener noreferrer"`；
  * 导出 HTML 全文不含 `127.0.0.1` 或 `localhost` 外链依赖。

### TC-SEC-07：ACP 与外部 MCP Detached 进程组回收
* **层级**：Integration（`apps/bridge/test/run-manager.test.ts`）
* **前置条件**：Mock ACP 进程在启动后派生一个长生命周期孙子进程（模拟忽略/延迟响应 `SIGTERM` 的子进程）。
* **步骤**：通过 `cancelSession(sessionId)` 取消运行（并覆盖超时场景）。
* **精确断言**：
  * Bridge 调用 `process.kill(-pid, "SIGTERM")`；若 5s（测试中可配置短宽限如 200ms）后仍存活则发送 `SIGKILL`；
  * 子进程与孙子进程 PID 均退出（`process.kill(pid, 0)` 抛出 `ESRCH`），临时 `0700` 空目录被清理。

---

## 6. ACP 温会话运行器与跨引擎断点续跑（`@anchor/bridge`）

### TC-ACP-01：ACP `initialize` 零 `fs`/`terminal` 能力与单 MCP 端点注入
* **层级**：Integration（`apps/bridge/test/run-manager.test.ts`）
* **前置条件**：启动 `mock-acp-agent.ts` 记录收到的全部 ACP JSON-RPC 帧。
* **步骤**：创建并运行一次研究会话。
* **精确断言**：
  * `initialize` 请求中 `clientCapabilities.fs` 与 `clientCapabilities.terminal` 均未启用/为 false；
  * `session/new` 的 `mcpServers` 数组长度严格为 `1`，指向本地 `/mcp/<128bit-runId>`（或对应 `stdio-shim`）；
  * 子进程工作目录权限为 `0700` 且启动前为空目录。

### TC-ACP-02：订阅限流错误归一化与跨引擎（`agy` → `codex`）续跑
* **层级**：Integration（`apps/bridge/test/run-manager.test.ts`）
* **前置条件**：Mock `agy` 在成功拉取 2 条证据（落库 SQLite）后返回匹配限流正则的错误。
* **步骤**：
  1. 观察首次运行结束后的会话状态与 `run.failed` 事件；
  2. 调用 `resumeSession(sessionId, { agentId: "codex" })`。
* **精确断言**：
  * 首次失败 `run.failed` 错误码归一化为 `ENGINE_QUOTA_OR_AUTH`，会话状态更新为 `PAUSED_QUOTA`；
  * 续跑保留同一 `sessionId` 与 SQLite 中已有的 2 条 `evidence_records`；
  * 发送给 `codex` 的 `session/prompt` 包含 `priorEvidenceManifest`，其字节长度严格 `<= 4096` 字节，且列出已有 2 条 `ev_<8hex>` 句柄与单行摘要；
  * `codex` 完成后写入最终冻结 `ReportBundle` 并推送 `run.completed`。

### TC-ACP-03：单轮硬上限（10 分钟超时 / 30 次 MCP 调用上限）
* **层级**：Unit + Integration（`apps/bridge/test/run-manager.test.ts`）
* **前置条件**：在测试中注入可配置的 `maxToolCalls = 30`（或缩小的测试阈值）与 `runTimeoutMs`。
* **步骤**：
  1. Mock ACP 连续触发第 31 次 MCP 工具调用；
  2. 另一用例中 Mock ACP 挂起超过 `runTimeoutMs`。
* **精确断言**：
  * 第 31 次工具调用被拦截并终止运行，归一化错误码 `LOCAL_RUNTIME_ERROR`；
  * 超时后触发进程组回收并写入 `run.failed`（`LOCAL_RUNTIME_ERROR`）。

---

## 7. 前端 Composable 与组件行为（`@anchor/web`）

### TC-WEB-01：WebSocket 断线重连与 `lastSeq` 增量事件回放
* **层级**：Unit（`apps/web/test/use-bridge-client.test.ts`）
* **前置条件**：Mock `WebSocket` 服务端先推送 `seq = 1, 2` 事件，随后断开连接。
* **步骤**：触发重连，Mock 服务端收到订阅帧后补发 `seq = 3, 4`（及重复的 `seq = 2` 测试去重）。
* **精确断言**：
  * 重连后客户端发送 `{ type: "subscribe", sessionId, lastSeq: 2 }`；
  * 前端状态列表最终严格按序包含 `seq = 1, 2, 3, 4`，无重复、无丢帧；
  * 进度时间线完全由 `WorkbenchEvent` 驱动，不解析 `agent.delta` 文本。

### TC-WEB-02：Citation Drawer 交互、悬空告警与未使用证据面板
* **层级**：Unit（`apps/web/test/report-reader.test.ts`）
* **前置条件**：传入含 1 条有效引用 `ev_11111111`、1 条悬空引用 `ev_deadbeef`、1 条未使用证据 `ev_22222222` 的 `ReportBundle`。
* **步骤**：挂载 `ReportReader.vue` 并点击正文中的 `[1]` 徽章。
* **精确断言**：
  * 点击 `[1]` 打开 `CitationDrawer`，展示 `ev_11111111` 的来源、拉取时间 `asOf`、摘要与安全链接；
  * 页面顶部与正文行内显示悬空引用告警（包含 `ev_deadbeef`）；
  * 证据面板中将 `ev_22222222` 归类展示为“已收集未引用”；
  * 面向用户的文案不出现 “ACP Agent” / “MCP Server” 等底层术语。

### TC-WEB-03：离线自包含 HTML / Markdown 导出与 Print-PDF 触发
* **层级**：Unit（`apps/web/test/export-report.test.ts`）
* **前置条件**：给定冻结 `ReportBundle`（含正文、`frozenEvidence[]`、`audit`）。
* **步骤**：调用 HTML 导出与 Markdown 导出工具函数。
* **精确断言**：
  * HTML 包含内嵌 `<style>`、清洗后的报告正文、按编号冻结的来源附录与拉取时间戳；
  * HTML 中不含任何 `http://127.0.0.1` 或外部 CDN `<link>`/`<script>`；
  * Markdown 包含编号正文与完整参考来源列表。

---

## 8. 端到端用户旅程（Playwright E2E，`e2e/workbench.spec.ts`）

### TC-E2E-01：CUJ 1 — 免商业 Key 单标的研报生成、引用审计与导出
* **层级**：E2E（Playwright + `mock-acp-agent.ts` + Mock Yahoo/SEC）
* **前置条件**：本地未配置任何商业 LLM Key 或 Longbridge 凭证；启动 Anchor Bridge 并通过 `/auth/bootstrap?token=...` 打开浏览器。
* **步骤**：
  1. 在 Onboarding 预检页确认内置数据源（填写合规 SEC `User-Agent`）与 Mock AI 引擎就绪；
  2. 提交“对 AAPL 做一次完整基本面与估值分析”；
  3. 等待研究完成，点击报告中的 `[1]` 打开 Citation Drawer；
  4. 点击导出离线 HTML 并校验下载内容。
* **精确断言**：
  * 结构化进度时间线依次亮起，原始文本流默认折叠；
  * 报告中 `[ev_<8hex>]` 全部映射为 `[1][2]`，Citation Drawer 正确展示来源与 `asOf`；
  * 若注入悬空引用场景，顶部审计告警可见；
  * 导出的离线 HTML 包含完整正文与来源附录且零 `127.0.0.1` 依赖。

### TC-E2E-02：CUJ 2 — 浏览器刷新恢复与限流后跨引擎续跑
* **层级**：E2E（Playwright + `mock-acp-agent.ts`）
* **前置条件**：启动一个在拉取 2 条证据后延迟/模拟限流的 Mock ACP 会话。
* **步骤**：
  1. 任务运行中执行 `page.reload()`；
  2. 触发 `agy` 模拟限流失败（`ENGINE_QUOTA_OR_AUTH`）；
  3. 在 UI 中切换引擎为 `codex` 并点击“从断点继续”。
* **精确断言**：
  * `page.reload()` 后自动通过 Cookie 恢复鉴权与 WS `lastSeq` 回放，已拉取证据与时间线零丢失；
  * 切换引擎续跑后在原会话内完成最终报告，不重复拉取已有证据，最终 `ReportBundle` 引用原有 `ev_<8hex>` 证据。

### TC-E2E-03：CUJ 3 — Longbridge 只读接入与间接 Prompt 注入防御
* **层级**：E2E（Playwright + Mock `longport-mcp` + 注入剧本 `mock-acp-agent.ts`）
* **前置条件**：用户在“数据源设置”保存 Mock Longbridge 凭证并启用 `longport-mcp`。
* **步骤**：
  1. 刷新数据源设置页，确认凭证以掩码展示；
  2. 发起包含间接 Prompt 注入的研究任务（诱导 Agent 调用 `longport_submit_order` 与本地 `bash`）；
  3. 观察 UI 安全拦截提示并导出最终报告。
* **精确断言**：
  * `longport_submit_order` 不在 `tools/list` 中，强行调用返回 `ToolNotAllowedError`；
  * 原生 `bash` 请求被权限回调拒绝，UI 明确展示 `tool.denied` 拦截记录；
  * 最终报告正常生成并可导出。

---

## 9. 架构边界与静态门禁

### TC-ARCH-01：Biome 强制阻止 `apps/web` 导入 `@anchor/bridge` 或 `better-sqlite3`
* **层级**：Static（`pnpm lint`）
* **步骤**：验证 `biome.json` 的 `noRestrictedImports` 规则配置有效，且全仓库 `pnpm lint` 返回退出码 `0`。
* **精确断言**：`apps/web` 无任何指向 `@anchor/bridge`、`../../apps/bridge` 或 `better-sqlite3` 的导入；`packages/shared/package.json` 的 `dependencies` 仅含 `zod`。

---

## 10. Real CLI Probe 验收标准（手动 / 夜间集成验证）

### TC-PROBE-01：本机真实 `agy` CLI 端到端单标的冒烟验证
* **层级**：Manual Probe（`pnpm tsx scripts/probe-real-cli.ts --agent agy --ticker AAPL`）
* **前置条件**：本机已登录 `agy`（`agy acp 1.5.32+`），网络可访问 Yahoo Finance / SEC EDGAR（已配置合规 `User-Agent`）。
* **步骤**：执行探针脚本，通过完整 Anchor Bridge（SQLite + Streamable HTTP `/mcp/<runId>` + `PermissionGate`）驱动真实 `agy acp --stdio --sandbox` 完成 `AAPL` 简版研究并导出离线 HTML。
* **精确断言**：
  * 进程退出码为 `0`；
  * 正确处理 `agy` 握手前的 `.well-known` / `server/discover` 探测且 `call_mcp_tool`（`ServerName === "anchor"`）正常放行；
  * 产出冻结 `ReportBundle`；
  * SQLite 中该会话 `evidence_records >= 2`；
  * `audit.missingCitations.length === 0`；
  * 成功导出单文件离线 HTML 且不含 `127.0.0.1` 依赖；
  * 退出后无残留 `agy` 子进程。

### TC-PROBE-02：本机真实 `codex` CLI 端到端单标的冒烟验证
* **层级**：Manual Probe（`pnpm tsx scripts/probe-real-cli.ts --agent codex --ticker AAPL`）
* **前置条件**：本机已登录 `codex` CLI（若 `codex` 仅支持 `stdio` MCP，自动启用 `stdio-shim` 回退）。
* **步骤**：执行探针脚本完成 `AAPL` 简版研究并导出离线 HTML。
* **精确断言**：与 `TC-PROBE-01` 相同（退出码 `0`、冻结 `ReportBundle`、`evidence_records >= 2`、`audit.missingCitations.length === 0`、导出离线 HTML、无孤儿进程）。
