# P2 任务拆解与 Wave 执行计划（03-tasks.md）

> **特性**：`cn-hk-fundamentals-and-announcements`（A/港股免费基本面与公告数据补齐 + 可选同花顺扶摇连接器预设）
> **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
> **基线分支**：`main` → 功能分支 `feat/cn-hk-fundamentals-and-announcements`（需经 Decision Gate 用户确认后方可拉分支）
> **并发隔离规则**：同一 Wave 内各任务修改的文件集合严格互斥（零交集），同仓库并发写任务使用 `git worktree add` 隔离，完成后合并并清理。

---

## Wave 1 · 共享契约与底层能力（3 个并发任务，文件严格互斥）

| Task ID | 目标仓库 | 指派角色 | 前置依赖 | 涉及文件 | 验收命令（仓库根 `/Users/oolong/workspace/fintech/Anchor`） | 状态 |
|---|---|---|---|---|---|---|
| `T1.1` | `Anchor` | `dev-backend` | 无 | `packages/shared/src/api.ts` | `pnpm --filter @anchor/shared typecheck && pnpm --filter @anchor/shared build` | `DONE` |
| `T1.2` | `Anchor` | `dev-backend` | 无 | `apps/bridge/src/mcp/providers/safe-fetch.ts`<br>`apps/bridge/src/mcp/providers/symbol-normalizer.ts`<br>`apps/bridge/src/mcp/providers/eastmoney-fundamentals.ts`（新建）<br>`apps/bridge/src/mcp/providers/market-router.ts`<br>`apps/bridge/test/eastmoney-fundamentals.test.ts`（新建） | `pnpm exec vitest run apps/bridge/test/eastmoney-fundamentals.test.ts` | `DONE` |
| `T1.3` | `Anchor` | `dev-backend` | 无 | `apps/bridge/src/config/mcp-presets.ts`<br>`apps/bridge/src/mcp/passthrough-proxy.ts`<br>`apps/bridge/test/passthrough-proxy.test.ts` | `pnpm exec vitest run apps/bridge/test/passthrough-proxy.test.ts` | `DONE` |

### Wave 1 任务要点
- **`T1.1`**：在 `packages/shared/src/api.ts` 新增 `fuyaoRuntimeSchema` 及 `datasourceConfigSchema.fuyao`、`updateDatasourcesRequestSchema.fuyao`（全部 `.optional()` 保持向后兼容，零非 zod 依赖）。
- **`T1.2`**：
  - `safe-fetch.ts` 新增 `datacenter-web.eastmoney.com` 与 `np-anotice-stock.eastmoney.com`（共享 `eastmoney` 限流桶）；
  - `symbol-normalizer.ts` 扩展 `fundamentals` / `announcements` 的受控标题与官方 HTTPS URL（非 A/港股显式抛 `DataSourceError`）；
  - 新建 `eastmoney-fundamentals.ts` 实现 `fetchEastmoneyFundamentals` 与 `fetchEastmoneyAnnouncements`（`URLSearchParams`、`SECURITY_CODE` 防串股、北交所兼容、港股 `reportingCurrency: null` + `reporting_currency_unverified`、公告 `full_text_unavailable`、自由文本安全清洗、`code: 9201` 空结果处理）；
  - 更新 `market-router.ts` 中 `FREE_MARKET_SOURCE_DESCRIPTORS` 东财能力描述；
  - 编写 `eastmoney-fundamentals.test.ts` 覆盖 `EM-F01`–`EM-F08`、`EM-A01`–`EM-A03`。
- **`T1.3`**：
  - `mcp-presets.ts` 新增扶摇常量、`validateFuyaoEndpointUrl`（严格同域 `/mcp/` 路径正则、阻断 `%2e%2e`/trailing dot/控制字符/端口/查询）、`validateFuyaoApiKey`（可见 ASCII 防 Header 注入）与 `isFuyaoToolAllowed`（纵深写操作词根黑名单 + 字符集校验）；
  - `passthrough-proxy.ts` 新增 `connectStreamableHttp`（支持自定义 `headers`、`providerLabel` 替换硬编码 `"Longbridge"`、`maxTools` 截断、`redirect: "error"`），`connectHosted` 委托实现保持 Longbridge 零回归；
  - 扩展 `passthrough-proxy.test.ts` 覆盖 `FY-01`、`FY-02` 及 Longbridge 回归。

---

## Wave 2 · 凭证生命周期、安全投影与 Agent 引导（3 个并发任务，文件严格互斥）

| Task ID | 目标仓库 | 指派角色 | 前置依赖 | 涉及文件 | 验收命令（仓库根 `/Users/oolong/workspace/fintech/Anchor`） | 状态 |
|---|---|---|---|---|---|---|
| `T2.1` | `Anchor` | `dev-backend` | `T1.1`, `T1.3` | `apps/bridge/src/config/credentials.ts`<br>`apps/bridge/src/mcp/fuyao-lifecycle.ts`（新建）<br>`apps/bridge/test/credentials.test.ts`<br>`apps/bridge/test/fuyao-connector.test.ts`（新建） | `pnpm exec vitest run apps/bridge/test/credentials.test.ts apps/bridge/test/fuyao-connector.test.ts` | `DONE` |
| `T2.2` | `Anchor` | `dev-backend` | `T1.2` | `apps/bridge/src/server/evidence-view.ts`<br>`apps/bridge/test/evidence-view.test.ts` | `pnpm exec vitest run apps/bridge/test/evidence-view.test.ts` | `DONE` |
| `T2.3` | `Anchor` | `dev-backend` | `T1.2` | `apps/bridge/src/agents/prompts.ts`<br>`apps/bridge/src/agents/specialists.ts`<br>`apps/bridge/src/skills/catalog.ts`<br>`apps/bridge/test/agents-skills.test.ts` | `pnpm exec vitest run apps/bridge/test/agents-skills.test.ts` | `DONE` |

### Wave 2 任务要点
- **`T2.1`**：
  - `credentials.ts` 扩展 `fuyao` 凭证读写、URL/API Key 严格校验、`credentialValues()` 脱敏与 `getMaskedDatasourceConfig()`；
  - 新建 `fuyao-lifecycle.ts` 实现 `FuyaoLifecycle`（代际刷新、防复活、`listTools()`、`rememberCredentials()`、401/403 映射 `unauthorized`）；
  - 补齐 `credentials.test.ts` 与 `fuyao-connector.test.ts`（覆盖 `FY-03`、`FY-04` 生命周期与安全用例）。
- **`T2.2`**：
  - `evidence-view.ts` 在 `publicUrl()` 放行东财财务页与公告页精确 HTTPS 路径；
  - 实现 `eastmoneyFundamentalsView` 与 `eastmoneyAnnouncementsView`（严格白名单、XSS/控制字符/BiDi 清洗、跨字段 `market`+`securityCode` URL 一致性、港股币种/空预告强制校验、合法 `publishedAt` 与数组截断）；
  - 补齐 `evidence-view.test.ts` 覆盖 `EV-01`、`EV-02`、`EV-03`（含 `ths_fuyao:*` 强制 `rawPayload: null`）。
- **`T2.3`**：
  - `prompts.ts`、`specialists.ts`（`equity` 加 `cn_hk_fundamentals` + `cn_hk_announcements`，`risk` 加 `cn_hk_announcements`）、`catalog.ts` 补充 A/港股优先调用指引与 Plan 禁用词；
  - 更新 `agents-skills.test.ts` 覆盖 `SK-01`。

---

## Wave 3 · Bridge 入口集成与前端 UI（2 个并发任务，文件严格互斥）

| Task ID | 目标仓库 | 指派角色 | 前置依赖 | 涉及文件 | 验收命令（仓库根 `/Users/oolong/workspace/fintech/Anchor`） | 状态 |
|---|---|---|---|---|---|---|
| `T3.1` | `Anchor` | `dev-backend` | `T1.2`, `T2.1`, `T2.2`, `T2.3` | `apps/bridge/src/mcp/server.ts`<br>`apps/bridge/src/server/http-ws-server.ts`<br>`apps/bridge/src/index.ts`<br>`apps/bridge/test/mcp-server.test.ts` | `pnpm exec vitest run apps/bridge/test/mcp-server.test.ts` | `DONE` |
| `T3.2` | `Anchor` | `dev-frontend` | `T1.1` | `apps/web/src/components/SettingsPage.vue`<br>`apps/web/src/components/CitationReference.vue`<br>`apps/web/src/components/StageTimeline.vue`<br>`apps/web/test/live-streaming-settings.test.ts` | `pnpm exec vitest run apps/web/test/live-streaming-settings.test.ts` | `DONE` |

### Wave 3 任务要点
- **`T3.1`**：
  - `mcp/server.ts` 注册 `cn_hk_fundamentals` 与 `cn_hk_announcements`（含 `DEDUP_CACHEABLE_TOOLS`、`BuiltinDataProviders` 注入、`data_gap` 落库），并在 `ListToolsRequestSchema` 与 `handlePassthroughOrUnknown` 接入 `fuyao`（主研究 Agent 可用、specialist 隔离）；
  - `http-ws-server.ts` 接入 `fuyao` 状态与更新，更新数据源时无条件对 `longport` 与 `fuyao` 执行交叉 `rememberCredentials(updated)`；
  - `index.ts` 实例化 `FuyaoLifecycle`、启动时 `void fuyao.refresh()` 并在 `close()` 清理；
  - 扩展 `mcp-server.test.ts` 覆盖 `MCP-01`–`MCP-04`、`FY-04`（MCP 集成与 specialist 隔离）及 `FY-05`。
- **`T3.2`**：
  - `SettingsPage.vue` 在连接器网格新增 `[data-testid="datasource-fuyao-section"]`「同花顺扶摇」卡片与独立保存的折叠表单（零底层协议黑话，前端同域预校验，保存后清空明文，不干扰 Longbridge）；
  - `CitationReference.vue` 与 `StageTimeline.vue` 补充中文来源名与动作人话化映射；
  - 扩展 `live-streaming-settings.test.ts` 覆盖 `UI-01`、`UI-02`。

---

## Wave 4 · 全量门禁验证（合并前必过）

在所有 Task 状态均为 `DONE` 后执行全仓门禁：
```bash
pnpm typecheck && pnpm lint && pnpm build && pnpm test
```
并校验核心安全与数据模块覆盖率（`pnpm test:coverage` >= 85%）。
