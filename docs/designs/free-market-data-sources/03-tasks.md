# 研发拆单与 Wave 调度表 (`free-market-data-sources`)

- **对应设计文档**：[01-design.md](./01-design.md)
- **对应测试方案**：[02-test-cases.md](./02-test-cases.md)
- **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
- **建议特性分支**：`feat/free-market-data-sources`（从远端最新 `main` 检出，严禁直改 `main`）
- **并发隔离规则**：同 Wave 并发任务若在同一仓库写文件，主控须使用 `git worktree add` 隔离，合并回特性分支后清理 worktree；下表已确保同 Wave 内所有并发任务修改的文件集合**完全互不重叠**。

---

## Wave 进度总表（唯一进度源）

> 状态流转：`PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

### Wave 1 · 共享契约与底层基础设施（3 任务可并发）

| Task ID | 目标仓库 | 前置依赖 | 指派角色 | 任务摘要与改动文件范围 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|
| `T1` | `Anchor` | 无 | `dev-pro` | **Shared Schema 扩展**：扩展 `packages/shared/src/market.ts`（`USDT`/可选 `provider`）、`packages/shared/src/evidence.ts`（`currency` 支持 `USDT`、`historySnapshot.priceBasis` 支持 `unadjusted`）、`packages/shared/src/api.ts`（`datasourceConfigSchema` 可选 `freeMarketSources`）；更新 `packages/shared/test/contracts.test.ts` | `pnpm --filter @anchor/shared typecheck && pnpm --filter @anchor/shared build && pnpm --filter @anchor/shared test` | `DONE` |
| `T2` | `Anchor` | 无 | `dev-pro` | **符号规范化 + 限频 + 受控 HTTP**：新建 `apps/bridge/src/mcp/providers/symbol-normalizer.ts`、`rate-limiter.ts`、`safe-fetch.ts`（HTTPS 白名单、`redirect: "error"`、4 MiB 上限、GB18030 解码、AbortSignal 取消排队）；新建 `apps/bridge/test/symbol-normalizer.test.ts` 与 `rate-limiter-safe-fetch.test.ts`（覆盖 SN-01~05, RL-01~03, SF-01~04） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- symbol-normalizer rate-limiter-safe-fetch` | `DONE` |
| `T3` | `Anchor` | 无 | `dev-lite` | **Parquet 多源隔离改造**：修改 `apps/bridge/src/mcp/providers/parquet-price-store.ts`（按 `<cacheDir>/<provider>/<safeTicker>.parquet` 隔离、同目录 `.tmp` 原子写入、兼容旧 Yahoo 路径只读回退、扩展 `ParquetPriceMetadata`）；扩展 `apps/bridge/test/parquet-price-store.test.ts`（覆盖 PQ-01~04） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- parquet-price-store` | `DONE` |

### Wave 2 · 独立免费数据源 Provider 层（4 任务可并发）

| Task ID | 目标仓库 | 前置依赖 | 指派角色 | 任务摘要与改动文件范围 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|
| `T4` | `Anchor` | `T2` | `dev-pro` | **A/港股 Tencent & Eastmoney Provider**：新建 `apps/bridge/src/mcp/providers/cn-hk-providers.ts`（Tencent/Eastmoney 报价、东财搜索、双列复权不复权+`hfq` K 线、Tencent 向后翻页、A 股成交量手→股归一、A/港股盘中未收盘排除）；新建 `apps/bridge/test/cn-hk-providers.test.ts`（覆盖 TP-01~05, EM-01~03） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- cn-hk-providers` | `DONE` |
| `T5` | `Anchor` | `T2` | `dev-lite` | **Sina 美股日线兜底 Provider**：新建 `apps/bridge/src/mcp/providers/sina-us.ts`（JSONP 解析、时间切片、美东 `16:05 ET` 收盘判定、诚实标注 `priceBasis: "unadjusted"` 且不构造 `adjusted`）；新建 `apps/bridge/test/sina-us.test.ts`（覆盖 SN-US-01~02） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- sina-us` | `DONE` |
| `T6` | `Anchor` | `T2` | `dev-lite` | **OKX / Binance 加密公开 REST Provider**：新建 `apps/bridge/src/mcp/providers/crypto-rest.ts`（零重依赖、3.5s 单源超时、OKX V5 `ticker`/`candles`/`history-candles` 与 Binance V3 `ticker/24hr`/`klines`、如实标注 `USDT` 与 `incomplete` 柱排除）；新建 `apps/bridge/test/crypto-rest.test.ts`（覆盖 CR-01~03） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- crypto-rest` | `DONE` |
| `T7` | `Anchor` | `T2` | `dev-lite` | **Eastmoney A/港股资金流 Provider**：新建 `apps/bridge/src/mcp/providers/eastmoney-fund-flow.ts`（限定 `a_share`/`hk_equity`，日线/分钟五档净流入、`days<=120`、走 `eastmoney` 限频、区分空数据与风控错误）；新建 `apps/bridge/test/eastmoney-fund-flow.test.ts`（覆盖 FF-01~03） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- eastmoney-fund-flow` | `DONE` |

### Wave 3 · 路由整合、MCP 工具与服务端安全白名单投影（2 任务串行）

| Task ID | 目标仓库 | 前置依赖 | 指派角色 | 任务摘要与改动文件范围 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|
| `T8` | `Anchor` | `T1, T3, T4, T5, T6, T7` | `dev-pro` | **Market Fallback 路由 + MCP 工具 + Quant 基准**：修改 `apps/bridge/src/mcp/providers/yahoo.ts`（类型扩展）、新建 `apps/bridge/src/mcp/providers/market-router.ts`（按市场降级链与受控源集合）；修改 `apps/bridge/src/mcp/server.ts`（`yahoo_quote`/`yahoo_price_history`/`yahoo_find_instrument` 接入 router 并支持可选 `source`，注册 `eastmoney_fund_flow`）、`apps/bridge/src/mcp/price-inputs.ts`、`apps/bridge/src/agents/prompts.ts`、`specialists.ts`、`skills/catalog.ts`；新建 `apps/bridge/test/market-router.test.ts` 并扩展 `mcp-server.test.ts`（覆盖 MR-01~06, EV-01~03, EV-05） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- market-router mcp-server compute-tools` | `DONE` |
| `T9` | `Anchor` | `T8` | `dev-pro` | **REST 行情 + 证据白名单投影与快照联动**：修改 `apps/bridge/src/server/market-view.ts`、`http-ws-server.ts`、`market-snapshot.ts`（含 `frozenMarketSnapshots` 传递引用）、`research-overview.ts`（`matchesMetric`）、`evidence-view.ts`（`USDT`/`unadjusted`、`eastmoney:fund_flow`、`eastmoney:find_instrument` 与 `publicUrl` 白名单）；扩展 `apps/bridge/test/evidence-view.test.ts`、`market-api.test.ts`、`research-overview.test.ts`（覆盖 EV-04, EV-06, EV-07） | `pnpm --filter @anchor/bridge typecheck && pnpm --filter @anchor/bridge test -- evidence-view market-api research-overview http-ws-security` | `DONE` |

### Wave 4 · 前端 UI 适配、Mock E2E 与工程文档同步

| Task ID | 目标仓库 | 前置依赖 | 指派角色 | 任务摘要与改动文件范围 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|
| `T10` | `Anchor` | `T1, T9` | `dev-pro` | **前端适配 + Playwright Mock E2E + 文档同步**：修改 `apps/web/src/components/DataSourceSettings.vue`、`CitationReference.vue`、`StageTimeline.vue`、`apps/web/src/utils/adapters/research-report.ts`、`apps/web/src/utils/format.ts`（支持 `USDT` 格式化）；扩展 `e2e/workbench.spec.ts`；同步更新 `Anchor/AGENTS.md` 与 `docs/designs/acp-financial-workbench-design.md` | `pnpm typecheck && pnpm build && pnpm lint && pnpm test:e2e` | `DONE` |

### Wave 5 · 全量验证门禁与浏览器实地 E2E 验收

| Task ID | 目标仓库 | 前置依赖 | 指派角色 | 任务摘要与改动文件范围 | 验收命令 | 状态 |
|---|---|---|---|---|---|---|
| `T11` | `Anchor` | `T10` | `dev-pro` | **全量门禁回归 + 浏览器实地 E2E 验收**：运行全仓 `typecheck` / `build` / `lint` / `test` / `test:coverage`（核验核心安全与数据模块分支覆盖率 >= 85%）/ `test:e2e`；启动本地 Bridge (`3847`) 与 Web (`5173`)，按 `02-test-cases.md` 第 3 节执行 7 步浏览器实地 E2E 验证（设置页、A/港/美/加密 Watchlist 搜索与报价、Citation Drawer 溯源、Parquet 多源隔离目录）并提交实测留痕报告 | `pnpm typecheck && pnpm build && pnpm lint && pnpm test && pnpm test:coverage && pnpm test:e2e` + 浏览器实地验收留痕 | `DONE` |

---

## Decision Gate 检查项（Stage 3 强制门禁）
- [x] 用户确认上述特性分支名（`feat/free-market-data-sources`）、零新增第三方依赖方案（全量受控 `safe-fetch.ts`）与 Wave 1..5 拆单计划后，方可拉分支进入 Stage 4 编码。
