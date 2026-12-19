# Anchor

**Anchor** 是一个独立开源的本地单用户金融研究 Web 工作台。它作为 **ACP（Agent Client Protocol）Client** 驱动本机已登录的 Coding Agent（如 `agy`、`codex`），复用用户已有订阅套餐算力，并通过本地单实例 **MCP（Model Context Protocol）服务端与只读薄透传代理**提供内置免费数据源（Yahoo Finance、SEC EDGAR）、确定性量化计算工具与 SQLite 证据溯源账本（`EvidenceStore`）。

## 前置要求

* Node.js `>= 22.13.0` 与 `pnpm >= 9`
* 本机已安装并登录至少一个支持 ACP 的 Coding Agent（如 `agy` 或 `codex`）

## 目录结构

* `packages/shared`（`@anchor/shared`）：跨层 Zod 契约、事件协议与 `[ev_<8hex>]` → `[1][2]` 引用编号引擎（零框架、零 I/O 依赖）
* `apps/bridge`（`@anchor/bridge`）：本地 Node.js 中继守护进程，托管 SQLite（`better-sqlite3`）、内置/薄透传 MCP 服务端、ACP 客户端与 HTTP/WebSocket 服务
* `apps/web`（`@anchor/web`）：Vue 3 + Vite + Tailwind CSS + shadcn-vue 金融研究 Web 工作台
* `docs/designs/acp-financial-workbench-design.md`：经 EGM 全 5 阶段评审修订后的正式架构与实施设计文档
* `scripts/probe-real-cli.mjs`：本机 `agy acp` 单 MCP 端点连通性实测探针（运行 `pnpm probe:cli`）

## 研发规范

所有参与开发的工程师与 Coding Agent 在改动代码前必须阅读 [AGENTS.md](./AGENTS.md)。

## License

Apache-2.0
