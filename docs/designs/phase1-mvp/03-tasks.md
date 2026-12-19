# Phase 1 (MVP) 研发任务拆解与进度看板 (`03-tasks.md`)

* **基线设计**：[acp-financial-workbench-design.md](../acp-financial-workbench-design.md)
* **测试用例**：[02-test-cases.md](./02-test-cases.md)
* **仓库规范**：[AGENTS.md](../../../AGENTS.md)
* **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`，集成基线分支 `main`）
* **状态流转**：`PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

> **并发隔离规则**：同一 Wave 内在 `Anchor` 仓库并发派发的多个写任务，**必须**为每个任务使用 `git worktree add` 创建独立工作树与功能分支（`feat/<task-id>-<slug>`），所有任务改动文件范围在同 Wave 内严格零重叠；单任务合入集成分支后立即清理对应 worktree。

---

## 任务总览表（唯一进度源）

| Task ID | Wave | 目标仓库 | 任务标题与改动文件范围 | 前置依赖 | 指派 dev 角色 | 验收命令 | 当前状态 |
| :--- | :---: | :---: | :--- | :---: | :---: | :--- | :---: |
| **T1.1** | Wave 1 | Anchor | **`@anchor/shared` 核心契约与引用审计引擎**<br>`packages/shared/src/events.ts`<br>`packages/shared/src/evidence.ts`<br>`packages/shared/src/api.ts`<br>`packages/shared/src/citations.ts`（移植自 `TradingAgents` @ `1d94c9c3`）<br>`packages/shared/src/index.ts`<br>`packages/shared/test/citations.test.ts` | 无 | `dev-pro` | `pnpm --filter @anchor/shared build && pnpm vitest run packages/shared/test/citations.test.ts --coverage && pnpm lint` | `DONE` |
| **T1.2** | Wave 1 | Anchor | **`@anchor/bridge` 依赖锁定与纯数学量化引擎移植**<br>`apps/bridge/package.json`（声明 `@agentclientprotocol/sdk`、`@modelcontextprotocol/sdk`、`better-sqlite3`、`@types/better-sqlite3`、`yahoo-finance2`、`ws`、`@types/ws`、`yaml`）<br>`pnpm-lock.yaml`<br>`apps/bridge/src/mcp/compute/series.ts`（移植）<br>`apps/bridge/src/mcp/compute/valuation.ts`（移植）<br>`apps/bridge/src/mcp/compute/risk.ts`（移植）<br>`apps/bridge/test/compute.test.ts` | 无 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/compute.test.ts && pnpm lint` | `DONE` |
| **T2.1** | Wave 2 | Anchor | **SQLite 单一所有者、Schema 与僵尸会话对账**<br>`apps/bridge/src/db/schema.ts`<br>`apps/bridge/src/db/repository.ts`<br>`apps/bridge/test/repository.test.ts`（覆盖 TC-DB-01..04，`repository.ts` 分支覆盖率 >= 85%） | T1.1, T1.2 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/repository.test.ts && pnpm lint` | `DONE` |
| **T2.2** | Wave 2 | Anchor | **凭证 `0600` 存储脱敏与 `longport-mcp` 白名单预设**<br>`apps/bridge/src/config/credentials.ts`<br>`apps/bridge/src/config/mcp-presets.ts`（14 项只读白名单）<br>`apps/bridge/test/credentials.test.ts`（覆盖 TC-SEC-02 凭证部分） | T1.1, T1.2 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/credentials.test.ts && pnpm lint` | `DONE` |
| **T2.3** | Wave 2 | Anchor | **内置纯 Node 金融数据源（Yahoo Finance + SEC EDGAR）**<br>`apps/bridge/src/mcp/providers/yahoo.ts`<br>`apps/bridge/src/mcp/providers/sec-edgar.ts`（强制 `User-Agent` + <= 8 req/s 令牌桶）<br>`apps/bridge/test/providers.test.ts`（覆盖 TC-MCP-05） | T1.1, T1.2 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/providers.test.ts && pnpm lint` | `DONE` |
| **T2.4** | Wave 2 | Anchor | **研究 Skill SOP 模板与 Frontmatter Loader**<br>`apps/bridge/src/skills/equity-full-analysis.md`<br>`apps/bridge/src/skills/company-snapshot.md`<br>`apps/bridge/src/skills/loader.ts`<br>`apps/bridge/test/skills-loader.test.ts` | T1.2 | `dev-lite` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/skills-loader.test.ts && pnpm lint` | `DONE` |
| **T2.5** | Wave 2 | Anchor | **`@anchor/web` Vue 3 + Vite + Tailwind + shadcn-vue 工程底座**<br>`apps/web/package.json`（零 Pinia，仅依赖 `@anchor/shared`、Vue 3、Vite、Tailwind、shadcn-vue、`marked`、`dompurify`、`lucide-vue-next` 等）<br>`pnpm-lock.yaml`<br>`apps/web/tsconfig.json`、`apps/web/vite.config.ts`、`apps/web/tailwind.config.ts`、`apps/web/components.json`、`apps/web/index.html`、`apps/web/src/index.css`<br>`apps/web/src/components/ui/*`（`Sheet`, `Collapsible`, `Tabs`, `Card`, `Badge`, `Alert`, `Button`） | T1.1 | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web build && pnpm lint` | `DONE` |
| **T3.1** | Wave 3 | Anchor | **按引用解析（`references.ts`）与薄透传 MCP 代理（`passthrough-proxy.ts`）**<br>`apps/bridge/src/mcp/references.ts`（移植并适配 `/^ev_[0-9a-f]{8}$/`）<br>`apps/bridge/src/mcp/passthrough-proxy.ts`（`tools/list` 物理过滤、`tools/call` 拒写工具、自动落库、<= 12 KB 截断、失败写 `DataGapRecord`）<br>`apps/bridge/test/references.test.ts`<br>`apps/bridge/test/passthrough-proxy.test.ts`（覆盖 TC-MCP-02、TC-SEC-01，两模块分支覆盖率 >= 85%） | T2.1, T2.2 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/references.test.ts apps/bridge/test/passthrough-proxy.test.ts && pnpm lint` | `DONE` |
| **T3.2** | Wave 3 | Anchor | **ACP Agent Profiles 与默认拒绝权限网关**<br>`apps/bridge/src/acp/agent-profiles.ts`（静态 `agy`/`codex` + 可选 `~/.anchor/agents.json` 覆写）<br>`apps/bridge/src/acp/permission-gate.ts`（默认拒绝，精确校验 `agy acp` `call_mcp_tool` 的 `ServerName`，拒绝 `bash`/写操作并产 `tool.denied`）<br>`apps/bridge/test/permission-gate.test.ts`（覆盖 TC-SEC-03，分支覆盖率 >= 85%） | T1.1, T1.2 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/permission-gate.test.ts && pnpm lint` | `DONE` |
| **T3.3** | Wave 3 | Anchor | **前端 Bridge 状态 Composable 与自包含安全导出工具**<br>`apps/web/src/composables/useBridgeClient.ts`（Vue 3 单例 Composable，同源 Cookie REST + WS `lastSeq` 补发）<br>`apps/web/src/utils/export-report.ts`（离线单文件 HTML + `DOMPurify`/协议清洗 + Markdown + Print PDF）<br>`apps/web/test/use-bridge-client.test.ts`<br>`apps/web/test/export-report.test.ts`（覆盖 TC-WEB-01、TC-WEB-03、TC-SEC-06 导出部分） | T2.5 | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm vitest run apps/web/test/use-bridge-client.test.ts apps/web/test/export-report.test.ts && pnpm lint` | `DONE` |
| **T4.1** | Wave 4 | Anchor | **Run-Scoped Streamable HTTP MCP Server 与 `stdio-shim`**<br>`apps/bridge/src/mcp/server.ts`（底层 `Server` API、Pre-Zod `resolveReferences`、`/mcp/:runId` `Host` 校验与拒 `Origin`、未知探测返回 404/`{}`、`get_evidence`/`list_evidence`、注册内置源+量化+透传工具）<br>`apps/bridge/src/mcp/stdio-shim.ts`（`ANCHOR_MCP_URL` 转发与非 200 错误处理）<br>`apps/bridge/test/mcp-server.test.ts`（覆盖 TC-MCP-01、03、04、06 与 TC-SEC-05） | T2.3, T3.1 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/mcp-server.test.ts && pnpm lint` | `DONE` |
| **T4.2** | Wave 4 | Anchor | **Web 工作台核心视图组件与引用审计单测**<br>`apps/web/src/components/OnboardingWizard.vue`<br>`apps/web/src/components/DataSourceSettings.vue`<br>`apps/web/src/components/StageTimeline.vue`<br>`apps/web/src/components/RawTraceDrawer.vue`<br>`apps/web/src/components/ReportReader.vue`<br>`apps/web/src/components/CitationDrawer.vue`<br>`apps/web/src/App.vue`、`apps/web/src/main.ts`<br>`apps/web/test/report-reader.test.ts`（覆盖 TC-WEB-02、TC-SEC-06 渲染部分） | T3.3 | `dev-lite` | `pnpm --filter @anchor/web build && pnpm vitest run apps/web/test/report-reader.test.ts && pnpm lint` | `DONE` |
| **T5.1** | Wave 5 | Anchor | **ACP 温会话运行器与 Run Manager（限流跨引擎续跑）**<br>`apps/bridge/src/acp/session-runner.ts`（`@agentclientprotocol/sdk` `>=2.0.0` + `ndJsonStream`、`0700` 空临时目录、零 `fs`/`terminal` 能力）<br>`apps/bridge/src/orchestrator/run-manager.ts`（10 分钟 / 30 次硬上限、detached 进程组 `kill(-pid)`、错误归一化、`<= 4 KB` `priorEvidenceManifest` 跨引擎续跑）<br>`apps/bridge/test/mock-acp-agent.ts`<br>`apps/bridge/test/run-manager.test.ts`（覆盖 TC-ACP-01..03、TC-SEC-07，`run-manager.ts` 分支覆盖率 >= 85%） | T2.4, T3.2, T4.1 | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/run-manager.test.ts && pnpm lint` | `DONE` |
| **T6.1** | Wave 6 | Anchor | **回环 HTTP/WS 守护进程、CLI 入口与安全集成测试**<br>`apps/bridge/src/server/http-ws-server.ts`（`127.0.0.1` 监听、一次性 Bootstrap Token 换 `HttpOnly; SameSite=Strict` Cookie、`Host`/`Origin` 校验、全部 REST/WS 路由、托管 `apps/web/dist`）<br>`apps/bridge/src/cli.ts`、`apps/bridge/src/index.ts`<br>`apps/bridge/test/http-ws-security.test.ts`（覆盖 TC-SEC-02、TC-SEC-04） | T4.2, T5.1 | `dev-pro` | `pnpm build && pnpm test:coverage && pnpm lint` | `DONE` |
| **T7.1** | Wave 7 | Anchor | **Playwright E2E 全链路测试（CUJ 1 / CUJ 2 / CUJ 3）**<br>`package.json`（添加 `@playwright/test` 与 `test:e2e` 脚本）<br>`pnpm-lock.yaml`<br>`playwright.config.ts`<br>`e2e/workbench.spec.ts`（覆盖 TC-E2E-01..03） | T6.1 | `dev-lite` | `pnpm build && pnpm test:e2e && pnpm lint` | `DONE` |
| **T7.2** | Wave 7 | Anchor | **Real CLI 端到端单标的冒烟探针**<br>`scripts/probe-real-cli.ts`（支持 `--agent agy\|codex --ticker AAPL`，驱动完整 Bridge 验证 TC-PROBE-01 / TC-PROBE-02，保留现有 `scripts/probe-real-cli.mjs` 快速握手探针） | T6.1 | `dev-lite` | `pnpm typecheck && pnpm lint`（真实 CLI 验证需本机已登录环境执行 `pnpm tsx scripts/probe-real-cli.ts --agent agy --ticker AAPL`） | `DONE` |
| **T8.1** | Wave 8 | Anchor | **产品级 3 态前端体验重构（启动页 / 研究中 / 研报阅读态）**<br>`apps/web/src/App.vue`、`apps/web/src/components/{OnboardingWizard.vue,ReportReader.vue,StageTimeline.vue,RawTraceDrawer.vue,DataSourceSettings.vue,CitationDrawer.vue}`<br>`apps/web/test/report-reader.test.ts`、`e2e/workbench.spec.ts` | T7.1 | `dev-lite` | `pnpm build && pnpm typecheck && pnpm test && pnpm test:e2e && pnpm lint` | `DONE` |

---

## Wave 并发与依赖拓扑图

```text
Wave 1:  T1.1 (shared)       ||  T1.2 (bridge deps + compute/*)
            │                       │
Wave 2:  T2.5 (web scaffold) ||  T2.1 (db) || T2.2 (creds) || T2.3 (providers) || T2.4 (skills)
            │                       │             │               │                  │
Wave 3:  T3.3 (web client)   ||  T3.1 (refs + proxy)          || T3.2 (acp profiles + gate)
            │                       │                             │
Wave 4:  T4.2 (web views)    ||  T4.1 (mcp server + shim)         │
            │                       │                             │
Wave 5:     │                    T5.1 (session-runner + run-manager)
            │                       │
Wave 6:     └───────────────►    T6.1 (http-ws-server + cli + security tests)
                                    │
Wave 7:                          T7.1 (Playwright E2E)        || T7.2 (probe-real-cli.ts)
```

---

## 阶段收口与覆盖率门禁检查点

1. **Wave 1 结束后**：`pnpm --filter @anchor/shared build` 与 `citations.ts` 单测绿灯。
2. **Wave 4 结束后**：`apps/bridge` MCP 数据/代理/计算层与 `apps/web` 全量前端页面分别独立通过编译与单测。
3. **Wave 6 结束后（核心质量门禁）**：执行 `pnpm build && pnpm typecheck && pnpm lint && pnpm test:coverage`，验证 `vitest.config.ts` 锁定的 6 个核心模块分支覆盖率全部 **>= 85%**。
4. **Wave 7 结束后（Phase 1 交付门禁）**：`pnpm test:e2e` 全量通过；在具备本地登录态的机器上运行 `pnpm tsx scripts/probe-real-cli.ts --agent agy --ticker AAPL`（及 `codex`）完成最终手工冒烟签收。

---

## 需在 Decision Gate 确认的工程对齐备注

1. **包命名已对齐仓库现状**：设计文档初稿曾出现 `@anchor/shared` / `@anchor/bridge`，但已初始化的 `Anchor` 仓库（`package.json`、`AGENTS.md`、`biome.json`）已统一为 **`@anchor/shared`、`@anchor/bridge`、`@anchor/web`**；本任务单全部按 `@anchor/*` 执行（运行时凭证路径仍沿用 `~/.anchor/credentials.json` 与 `ANCHOR_MCP_URL`）。
2. **`zod` 版本沿用仓库现状**：`packages/shared/package.json` 当前已安装 `zod@^3.24.2`（与 `@modelcontextprotocol/sdk` 当前生态兼容），建议 Phase 1 直接沿用，不强升 v4。
3. **探针脚本共存策略**：保留已验证通过的协议握手探针 `scripts/probe-real-cli.mjs`（`pnpm probe:cli`），在 `T7.2` 新增完整端到端业务探针 `scripts/probe-real-cli.ts`（`pnpm tsx scripts/probe-real-cli.ts --agent agy|codex --ticker AAPL`）。
