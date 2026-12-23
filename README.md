# Anchor

**Anchor** 是一个独立开源的本地单用户金融研究 Web 工作台。它作为 **ACP（Agent Client Protocol）Client** 驱动本机已登录的 Coding Agent（如 `agy`、`codex`），复用用户已有订阅套餐算力，并通过本地单实例 **MCP（Model Context Protocol）服务端与只读薄透传代理**提供 Yahoo Finance、Longbridge、公开宏观与 Polymarket 等当前已接入的数据能力、确定性量化计算工具与 SQLite 证据溯源账本（`EvidenceStore`）。SEC EDGAR 已从运行时代码移除，Longbridge 承担财报和披露能力的主替代来源。

## 前置要求

* Node.js `>= 22.13.0` 与 `pnpm >= 9`
* 本机已安装并登录至少一个支持 ACP 的 Coding Agent（如 `agy` 或 `codex`）
  * Codex 通过 `@agentclientprotocol/codex-acp` 适配器接入；Bridge 会优先使用项目依赖中的适配器，并自动探测 `codex`、npm 生成的 `.codex-*` shim，以及 ChatGPT Desktop 随附的 Codex CLI。
  * 如果 Codex 安装在自定义位置，可在启动 Bridge 前设置 `CODEX_PATH=/absolute/path/to/codex`。不要把 API key 或登录 token 写入 `agents.json`。

## Codex 权限说明

**Codex 使用 Full Access**：项目内置适配器每次会话显式设置并确认 `agent-full-access`，允许原生命令、文件读写和网络访问，无需逐条原生审批。临时工作目录不是安全沙箱；请仅在信任本地账户环境和研究输入时使用。

仅 Bridge 自有 `anchor` MCP server 获得单独的自动工具批准；券商交易工具仍由 Bridge 白名单过滤并硬拒绝，凭证环境过滤及其他引擎的 ACP 权限策略保持不变。该保障不覆盖 Codex 原生文件访问或用户自配外部服务。Bridge 不修改 Codex 全局配置，正常登录由 Codex 自行管理；适配器可用不代表订阅已验证。

## 引擎与模型选择

默认仅启用 Codex；Antigravity 仍可在环境预检面板中启用，历史记录可正常读取。引擎停用策略和最近提交的研究选择保存在 SQLite，运行期间不能切换该引擎的启停状态。跨引擎恢复创建新轮次，以保留原失败轮的引擎记录。

Codex 模型和推理强度来自实际 ACP session 配置选项，而非预设菜单。默认目标为 `dim-oauth/gpt-6.2-sol`（6.2 Sol · DimAgent）、`medium`，若不可用需显式重新选择。每轮及子专家在发送 prompt 前分别设置模型、推理强度并确认实际值。会话优先显示实际确认值对应的 ACP 目录名称，无法匹配时保留原 ID；旧轮次未记录时不会伪造。高级设置折叠时也显示当前选择。刷新选项会启动临时 ACP session，不发送研究 prompt，MCP 仅提供空工具清单且拒绝所有工具调用。

无推理诊断（构建后，隔离临时 SQLite、随机端口，不接触运行中的 Bridge）：

```bash
node --input-type=module -e 'import {startAnchorBridge} from "./apps/bridge/dist/index.js"; import {mkdtempSync,rmSync} from "node:fs"; import {tmpdir} from "node:os"; import {join} from "node:path"; const dir=mkdtempSync(join(tmpdir(),"anchor-catalog-")); let b; try { b=await startAnchorBridge({port:0,dbPath:join(dir,"db"),credentialsPath:join(dir,"credentials.json")}); const r=await b.runManager.probeCatalog("dim-oauth/gpt-6.2-sol","medium"); console.log(JSON.stringify(r)); } catch(e){console.error(e.message);process.exitCode=1} finally {await b?.close();rmSync(dir,{recursive:true,force:true});}'
```

## 对话研究与证据

首页可直接输入自然语言问题，无需先指定股票代码或研究模板。历史研究标题与冻结报告保持原样；新研究自动生成的会话标题最多 32 个字符，后续轮次采用独立续问标题。

报告引用匹配仅表示引用能关联冻结证据，不代表事实认证或投资结论正确。没有有效引用的历史报告标记为“历史证据不足 · 非有效研究”；续问区分本轮工具调用、新增证据及复用引用证据。历史工具事件缺少调用 ID 时无法精确统计调用次数。新报告提示要求使用带括号、单位的简单纯文本公式，不引入数学渲染器，也不改写冻结历史报告。

## 目录结构

* `packages/shared`（`@anchor/shared`）：跨层 Zod 契约、事件协议与 `[ev_<8hex>]` → `[1][2]` 引用编号引擎（零框架、零 I/O 依赖）
* `apps/bridge`（`@anchor/bridge`）：本地 Node.js 中继守护进程，托管 SQLite（`better-sqlite3`）、内置/薄透传 MCP 服务端、ACP 客户端与 HTTP/WebSocket 服务
* `apps/web`（`@anchor/web`）：Vue 3 + Vite + Tailwind CSS + shadcn-vue 金融研究 Web 工作台
* `docs/designs/acp-financial-workbench-design.md`：经 EGM 全 5 阶段评审修订后的正式架构与实施设计文档
* `scripts/probe-real-cli.mjs`：本机 `agy acp` 单 MCP 端点连通性实测探针（运行 `pnpm probe:cli`）

## 本地开发

```bash
pnpm dev
```

该命令构建共享包和前端，再启动源码版 Bridge（默认监听 `127.0.0.1:3847`），由 Bridge 托管前端并自动打开普通首页。直接访问 http://127.0.0.1:3847/ 即可使用（自定义端口时访问对应地址），浏览器自动建立会话，Bridge 重启后自动恢复。修改前端后需重新构建（`pnpm --filter @anchor/web build`）。已有构建产物时也可直接运行 `pnpm dev:bridge`。

pnpm dev:web 用于独立前端开发，默认代理到 3847；可用 ANCHOR_BRIDGE_PORT=3848 pnpm dev:web 指定 Bridge 端口，然后打开 http://127.0.0.1:5173/。请使用 127.0.0.1 地址。服务采用本机回环信任，同源页面可自动建立会话，外部页面仍受 Host/Origin 和 Cookie 安全门禁保护。

生产式运行则先构建，再由 Bridge 托管 `apps/web/dist`：

```bash
pnpm build
pnpm start
```

## 研发规范

所有参与开发的工程师与 Coding Agent 在改动代码前必须阅读 [AGENTS.md](./AGENTS.md)。

## License

Apache-2.0
## 当前进度基线

当前 `main` 已完成 Phase 3 的稳定性、缓存、流式报告和设置体验改动。Yahoo 行情与公司研究、Longbridge 财报和披露入口、公开宏观、Polymarket 预测市场、四类 specialist、证据账本、共享预算、受限终局恢复、计划关联与有界历史召回已接入。

SEC EDGAR 已从运行时代码和运行时工具目录移除。Longbridge 是财报、披露和财务报表链路的主替代来源。BLS、Treasury 的公开宏观入口按真实取数结果写入数据缺口，Polymarket 没有可读开放市场时保留 `data_gap`。Longbridge 真实账户、真实 ACP 研究闭环和 Tauric 专有 `tauric_view` 仍未验收或实现。

当前优先级缺口包括 `ask_user` 运行时闭环、结构化 `plan.updated`、用户记忆与投资判断、SPY 五交易日结算、跨会话 recall 与 Lessons、16 Skills 真实 ACP 验收，以及 Longbridge 真实账户验收。澄清功能的共享契约、SQLite 存储、REST 入口和事件契约已完成，运行时接入与前端交互仍在进行。
