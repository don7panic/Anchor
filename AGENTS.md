# AGENTS.md — Anchor 研发规范与架构不变量

本文档是 **Anchor** 仓库的唯一工程规范来源。任何人类工程师或 Coding Agent 在编写、重构、评审代码前，必须严格遵守以下架构红线、编码标准、安全不变量与验证门禁。

正式设计基线见：[docs/designs/acp-financial-workbench-design.md](./docs/designs/acp-financial-workbench-design.md)。

---

## 1. 架构红线（Architecture Invariants）

1. **严格单向包依赖（Monorepo DAG）**
   * `packages/shared`（`@anchor/shared`）：仅允许依赖 `zod`，**严禁**引入任何 HTTP/SQLite/Vue/Node I/O 或框架依赖。
   * `apps/bridge`（`@anchor/bridge`）：唯一拥有 SQLite 连接、ACP 子进程生命周期、外部 MCP 子进程与本地凭证读取权限的包。
   * `apps/web`（`@anchor/web`）：纯前端包，仅允许依赖 `@anchor/shared` 与前端渲染/UI 库；**严禁**导入 `@anchor/bridge`、`better-sqlite3` 或任何后端路径（由 `biome.json` 的 `noRestrictedImports` 强制拦截）。
2. **单一 MCP 端点与薄透传代理原则**
   * ACP Agent（`agy`、`codex` 等）在 `session/new` 中**只能**连接到 `apps/bridge` 暴露的 1 个本地 MCP 端点（`/mcp/<128-bit-run-id>` 或其 `stdio-shim`），**严禁**让 ACP Agent 直连外部券商 MCP（如 `longport-mcp`）。
   * 外部可选 MCP 统一走**薄透传代理（Thin Passthrough Proxy）**：不做跨源业务 Schema 统一清洗，只负责 `tools/list` 白名单物理过滤、凭证隔离、`tools/call` 自动哈希落库 SQLite 铸造 `ev_<8hex>`、响应截断（<= 12 KB）与失败自动写入 `DataGapRecord`。
   * **禁止**新增让 LLM 手动搬运原始数据的 `record_evidence` / `record_data_gap` 工具。
3. **MCP SDK 底层注册模式（Pre-Zod 引用解析）**
   * 所有需要支持 `{"ref":"ev_<8hex>","path":"..."}` 按引用传参的量化计算工具，必须使用 `@modelcontextprotocol/sdk` **底层 `Server` API**（`ListToolsRequestSchema` / `CallToolRequestSchema`），在 `CallToolRequestSchema` 入口先执行 `resolveReferences` 再进行 Zod 校验，禁止使用会在 handler 之前执行 Zod 校验的高阶 `McpServer.registerTool()`。
4. **单温会话 + SQLite 账本检查点**
   * Phase 1 每次研究使用 1 个温 ACP 会话，不引入多 Stage 状态机；SQLite `evidence_records` 即为天然细粒度检查点。
   * 数据库驱动锁定为 `better-sqlite3`，必须开启 `PRAGMA journal_mode = WAL`、`PRAGMA busy_timeout = 5000`、`PRAGMA foreign_keys = ON`。
5. **前端双平面渲染与状态管理**
   * `apps/web` 技术栈锁定为 **Vue 3 (`<script setup lang="ts">`) + Vite + Tailwind CSS + shadcn-vue**，状态管理使用纯 Vue Composition API 单例 Composable（`ref`/`reactive`），**禁止引入 Pinia**。
   * UI 进度时间线、工具状态与 Citation Drawer 必须由 `WorkbenchEvent` 结构化状态面驱动，**严禁**通过正则解析原始 ACP 聊天文本推断进度。

---

## 2. 安全红线（Security Invariants — 不可妥协）

1. **实盘写操作物理隔离**：`longport-mcp` 等券商 MCP 的所有下单/撤单/资金写工具必须在 `tools/list` 阶段物理剔除且在 `tools/call` 阶段硬性拒绝；Phase 1 仅允许只读白名单工具。
2. **凭证隔离**：Longbridge 凭证与 SEC `User-Agent` 仅存储于 `~/.finbench/credentials.json`（文件权限 `0600`），仅注入 `apps/bridge` 托管的对应外部 MCP 子进程环境。**严禁**将任何密钥传给 ACP Agent 进程、写入 `event_log`/`evidence_records`/`report_snapshots`、或在 `GET /api/datasources` 返回明文。
3. **ACP 权限网关默认拒绝**：
   * `initialize` 必须声明零 `fs` / `terminal` 能力。
   * 所有 `session/request_permission` 回调走默认拒绝策略：仅放行发往本地 Anchor MCP 端点的只读工具调用，拒绝所有原生 `bash`/shell/文件写入请求并记录 `tool.denied` 事件。
   * **实测协议提示（`agy acp 1.5.32`）**：`agy acp` 发起 MCP 权限询问时，`toolCall.name === "call_mcp_tool"`，且 `toolCall.args` 包含 `ServerName` 与 `ToolName`，放行逻辑应精确校验 `ServerName`。
4. **回环鉴权与防劫持**：
   * `apps/bridge` 严禁绑定 `0.0.0.0`，只能监听 `127.0.0.1`。
   * REST 与 WebSocket 必须校验一次性 Bootstrap 签发的 `HttpOnly; SameSite=Strict` Cookie + 严格 `Host` / `Origin` 头。
   * MCP 端点 `/mcp/<128-bit-run-id>` 必须校验 `Host: 127.0.0.1:<port>` 并拒绝任何携带 `Origin` 头的请求。
5. **XSS 与链接清洗**：Markdown 正文、`frozenEvidence[]` 全部元数据（`title`、`summary`、`source`、`url`）在前端渲染与离线 HTML 导出时，必须经过 `DOMPurify` / HTML 转义清洗，外部链接仅允许 `http:` / `https:` 协议。
6. **子进程清理**：所有 ACP 与外部 MCP 子进程必须以 detached 进程组启动，取消/超时/退出时按进程组执行 `process.kill(-pid, "SIGTERM")` → 5s 宽限 → `SIGKILL`，禁止残留孤儿进程。

---

## 3. 代码风格与外部移植规范

1. **TypeScript 严格模式**：所有包继承 `tsconfig.base.json`（`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`）。禁止使用 `any`（除非在边界处紧跟 Zod `safeParse` 校验）和 `@ts-ignore`。
2. **格式化与 Lint**：统一使用 Biome（`pnpm lint` / `pnpm format`），2 空格缩进，行宽 100。
3. **证据 ID 规范**：全仓库统一使用 `ev_<8hex>`（`/^ev_[0-9a-f]{8}$/`），由 `ev_ + sha256(session_id + ":" + canonicalJson(payload)).slice(0, 8)` 生成，按 `(session_id, evidence_id)` 幂等去重。
4. **上游代码移植声明**：从 `TauricResearch/TradingAgents`（commit `1d94c9c3a81567987d56b14b093f98fa995b71cd`，Apache-2.0）移植的纯数学与引用模块，必须保留原文件顶部 Apache-2.0 版权头，并补充修改说明注释。
5. **面向用户的文案规范**：UI 与报错提示禁止暴露底层协议术语（用“AI 引擎 / 数据源”替代“ACP Agent / MCP Server”），所有错误必须归一化为 `ENGINE_QUOTA_OR_AUTH`、`DATA_SOURCE_ERROR` 或 `LOCAL_RUNTIME_ERROR` 并给出可执行修复指引。

---

## 4. ACP 实测基线（Verified Local Probe Facts）

2026-12-19 实测 `agy acp 1.5.32`（`pnpm probe:cli`）已确认以下行为，实现 `apps/bridge/src/acp/` 时直接对齐：
* 启动命令：`agy acp --stdio --sandbox`（在 `0700` 空临时目录启动）。
* 能力协商：`initialize` 返回 `agentCapabilities.mcpCapabilities.http === true`，原生支持 `session/new` 传入 `{ type: "http", name: "anchor", url: "http://127.0.0.1:<port>/mcp/<runId>", headers: [] }`。
* 握手细节：`agy acp` 在 `initialize` 前会向 MCP 端点发送 `server/discover` 与 `GET /.well-known/oauth-protected-resource...`，MCP HTTP 路由需对未知探测返回标准 `404` 或空 `{}` 而不报错中断。
* 扩展元数据：`session/new` 返回可用模型列表、`configOptions`（`model` / `thought_level` / `mode`），`session/prompt` 返回 `usage` 统计。

---

## 5. 提交前验证门禁（Definition of Done）

任何功能分支合入 `main` 前，必须满足以下全部条件：
1. `pnpm typecheck` 与 `pnpm build` 全包零错误；
2. `pnpm lint`（Biome 格式化 + 架构边界规则）零告警；
3. `pnpm test` 全部单元测试通过，且核心安全与数据模块（`citations`、`repository`、`passthrough-proxy`、`references`、`permission-gate`、`run-manager`）分支覆盖率 **>= 85%**（`pnpm test:coverage`）；
4. 涉及端到端流程或 UI 改动时，`pnpm test:e2e`（Playwright + Mock ACP）全量通过；
5. 涉及 ACP 协议或 CLI 适配改动时，运行 `pnpm probe:cli` 确认本机真实 `agy acp` 烟雾测试通过；
6. 若改动涉及外部接口、数据库表结构或安全策略，必须同步更新 `docs/designs/acp-financial-workbench-design.md` 与本 `AGENTS.md`。
