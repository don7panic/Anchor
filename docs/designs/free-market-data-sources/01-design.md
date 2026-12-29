# 免费/开源多市场数据源接入与 Fallback 路由设计 (`free-market-data-sources`)

- **状态**：Stage 2 设计定稿（已按 Design Review 1/1 全部修订）
- **目标仓库**：`Anchor`（`packages/shared`、`apps/bridge`、`apps/web`）
- **参考实现**：`Vibe-Trading`（`tencent_loader.py`、`sina_loader.py`、`eastmoney_client.py`、`eastmoney_loader.py`、`okx.py`、Eastmoney 资金流规范）
- **合规基线**：严格遵守 [`Anchor/AGENTS.md`](../../../AGENTS.md) 全部架构红线、安全不变量与验证门禁。

---

## 1. 背景与目标

Anchor 当前行情与搜索链路重度单一依赖 Yahoo Finance（`yahoo-finance2`），在以下场景存在明显短板：
1. **A 股 / 港股覆盖弱**：Yahoo 对 A 股中文搜索、部分港股/北交所标的及日线稳定性不足；
2. **美股单点故障**：Yahoo 触发 crumb/429 限流或网络抖动时，无日线兜底；
3. **加密货币行情单一**：缺少交易所一手公开 REST 报价与历史 K 线；
4. **A/港股特色资金面缺失**：缺少免费、免鉴权的主力/超大单/大单/中单/小单净流入数据。

### 本期交付范围与网络合规决策

| 能力域 | 选型与实现策略 | 本期状态 |
|---|---|---|
| **A/港股行情、搜索、K 线与兜底** | 直接通过受控 `safe-fetch.ts` + `rate-limiter.ts` 调用 Tencent（`qt.gtimg.cn` / `web.ifzq.gtimg.cn`）与 Eastmoney（`push2` / `push2his` / `searchapi`）公开 HTTP 端点，实现**双列复权（不复权 `close` + 后复权 `hfq` `adjClose`）**与**向后翻页** | 纳入 |
| **美股日线兜底** | 移植新浪美股日线公开接口（`US_MinKService.getDailyK` JSONP），在 Yahoo 失败/限流时兜底美股日线，诚实标注 `priceBasis: "unadjusted"` | 纳入 |
| **加密行情** | 直连 **OKX V5 / Binance V3** 公开 REST（零重依赖，不引入 `ccxt`），如实标注 `USDT` 计价，短超时快速降级 Yahoo | 纳入 |
| **A/港股资金流** | 新增独立 MCP 工具 `eastmoney_fund_flow`（仅限 A/港股，东财 `push2his`/`push2`），走全局共享 `eastmoney` per-host 限频 | 纳入 |
| **Market Fallback 路由** | 行情 K 线 / 报价 / 搜索底层统一接入路由（支持 `source: "auto"` 与显式 `source`），返回显式标明实际命中 `provider`、`sourceUrl` 与 `priceBasis` | 纳入 |
| **SEC EDGAR** | 本期明确跳过，不引入任何 SEC 代码或凭证字段 | **跳过** |

> **关于不直接引入 `stock-api` 网络层的架构决策依据（Design Review BLOCKER #4 核查结论）**：
> 经实地核查 `stock-api@2.7.5` 的发布产物（`dist/types/utils/kline.d.ts` 与 `dist/stocks/shared/provider.js`），其公开 API（`getStocks` / `getKlines` / `searchStocks`）**不支持传入 `AbortSignal`、不支持注入自定义 `fetch`、不支持 `redirect: "error"` 与响应体字节上限、且无共享 per-host 限频队列**。在 Bridge 直接调用会违反 `AGENTS.md` §2.4（8s 取消上游请求）与 §2.5（禁重定向、体积上限）。因此改为**零新增第三方依赖**，全部通过本仓受控 `safe-fetch.ts` + `rate-limiter.ts` 调用同一套 Tencent / Eastmoney / Sina 公开端点，100% 满足安全红线且全量可离线 Mock 单测。

---

## 2. 架构总览与模块边界

严格遵守 Monorepo 单向依赖 DAG：`@anchor/shared`（仅 `zod`）← `@anchor/bridge`（唯一拥有外部 HTTP/磁盘缓存/SQLite 权限）← `@anchor/web`（纯 Vue 3 + Composition API，无 Pinia，禁导入 bridge）。

```mermaid
flowchart TD
  subgraph Web["apps/web (Vue 3, 只读 UI)"]
    WSearch["Watchlist / 搜索弹窗"]
    WSettings["SettingsPage.vue"]
    WCite["CitationDrawer / StageTimeline / PriceChart"]
  end

  subgraph Shared["packages/shared (仅 zod)"]
    SMarket["market.ts (provider / USDT 扩展)"]
    SEvidence["evidence.ts (USDT / unadjusted 扩展)"]
    SApi["api.ts (DatasourceConfig 扩展)"]
  end

  subgraph Bridge["apps/bridge"]
    HTTP["server/http-ws-server.ts<br/>GET /api/market/search|quote<br/>GET /api/datasources"]
    MView["server/market-view.ts"]
    MCP["mcp/server.ts<br/>yahoo_quote / yahoo_price_history /<br/>yahoo_find_instrument / eastmoney_fund_flow"]
    Router["mcp/providers/market-router.ts"]
    Norm["mcp/providers/symbol-normalizer.ts"]
    RL["mcp/providers/rate-limiter.ts + safe-fetch.ts"]
    Parquet["mcp/providers/parquet-price-store.ts<br/>(按 provider 隔离缓存)"]

    PYahoo["yahoo.ts (主源)"]
    PCnHk["cn-hk-providers.ts<br/>(Tencent / Eastmoney 行情、搜索、双列K线)"]
    PSina["sina-us.ts (美股日线兜底)"]
    PCrypto["crypto-rest.ts (OKX / Binance)"]
    PEMFlow["eastmoney-fund-flow.ts (A/港股资金流)"]

    EV["server/evidence-view.ts"]
    MS["server/market-snapshot.ts"]
    RO["server/research-overview.ts"]
    PI["mcp/price-inputs.ts"]
  end

  WSearch --> HTTP --> MView --> Router
  WSettings --> HTTP
  MCP --> Router
  MCP --> PEMFlow
  Router --> Norm
  Router --> Parquet
  Router --> PYahoo
  Router --> PCnHk
  Router --> PSina
  Router --> PCrypto
  PCnHk --> RL
  PSina --> RL
  PCrypto --> RL
  PEMFlow --> RL
  MCP --> EV --> WCite
  MCP --> MS --> RO --> WCite
  MCP --> PI
```

### 文件变更清单（零新增第三方包）

- **新增文件（均位于 `apps/bridge/src/mcp/providers/`）**：
  1. `symbol-normalizer.ts` — 统一市场分类、跨源符号规范化与受控公开 URL 生成
  2. `rate-limiter.ts` — 全局共享 per-host 串行节流队列（支持 `AbortSignal` 取消排队）
  3. `safe-fetch.ts` — 受控 `fetch` 包装（HTTPS 域名白名单、超时、`AbortSignal`、`redirect: "error"`、4 MiB 响应上限、GB18030/UTF-8 解码）
  4. `cn-hk-providers.ts` — Tencent & Eastmoney 受控报价、东财搜索、双列复权 K 线（不复权 + 后复权 `hfq`）、向后翻页与盘中收盘状态判定
  5. `sina-us.ts` — 新浪美股日线 JSONP Provider（含美东 16:00 收盘状态判定与 `unadjusted` 诚实标注）
  6. `crypto-rest.ts` — OKX V5 / Binance V3 公开 REST Provider（如实标注 `USDT` 与 `incomplete` 未收盘柱）
  7. `eastmoney-fund-flow.ts` — 东财 A/港股主力五档资金流 Provider
  8. `market-router.ts` — Market Fallback 路由器（quote / priceHistory / search）与受控源常量集合

- **修改文件**：
  - `packages/shared/src/market.ts`：放宽 `currency` 为 `/^[A-Z]{3,5}$/`（或显式支持 `"USDT"`），可选增加 `provider`。
  - `packages/shared/src/evidence.ts`（第 52、167 行）：`currency` 同步允许 `"USDT"`（`/^(?:[A-Z]{3}|USDT)$/`）；`historySnapshot.priceBasis` 扩展为 `z.enum(["provider_close", "unadjusted"]).optional()`。
  - `packages/shared/src/api.ts`：`datasourceConfigSchema` 增加可选 `freeMarketSources` 只读状态列表。
  - `apps/bridge/src/mcp/providers/parquet-price-store.ts`：按 `provider` 隔离目录、同目录 `.tmp` 原子写入、兼容旧 Yahoo 路径、扩展 `ParquetPriceMetadata`。
  - `apps/bridge/src/mcp/providers/yahoo.ts`：扩展 `YahooQuoteResult` / `YahooPriceHistoryResult` 支持可选 `provider`、`upstreamSymbol`、`volumeUnit`、`priceBasis?: "provider_close" | "unadjusted"`。
  - `apps/bridge/src/mcp/server.ts`：`yahoo_quote`、`yahoo_price_history`、`yahoo_find_instrument` 接入 `market-router.ts` 并支持可选 `source` 参数；注册新工具 `eastmoney_fund_flow`。
  - `apps/bridge/src/mcp/price-inputs.ts`：支持多源受控行情证据，拒绝 `unadjusted` 进入复权收益计算，保持跨币种（`USD` vs `USDT`）严格隔离。
  - `apps/bridge/src/server/market-view.ts`、`http-ws-server.ts`：REST `/api/market/search` & `/api/market/quote` 走 `market-router.ts`；校验规范符号身份一致；通用化错误提示并扩展 `/api/datasources` 返回。
  - `apps/bridge/src/server/market-snapshot.ts`（第 25、199 行）、`research-overview.ts`（第 116 行）、`evidence-view.ts`（第 229、265–268 行及 `dataFields`/`publicUrl`）：全部统一复用受控源集合，新增 `USDT`、`unadjusted`、`eastmoney:fund_flow` 与 `eastmoney:find_instrument` 白名单投影。
  - `apps/bridge/src/agents/prompts.ts`、`specialists.ts`、`skills/catalog.ts`：补充多市场免费兜底说明与 `eastmoney_fund_flow` 工具指引。
  - `apps/web/src/components/SettingsPage.vue`、`CitationReference.vue`、`StageTimeline.vue`、`apps/web/src/utils/adapters/research-report.ts`、`apps/web/src/utils/format.ts`：数据源展示、本地化标签、多源历史图表适配与 `USDT` 价格格式化。

---

## 3. Symbol Normalizer 统一代码映射规则与身份一致契约

新建 `apps/bridge/src/mcp/providers/symbol-normalizer.ts`，负责将用户输入或 Anchor 规范符号解析为结构化 `NormalizedSymbol`。

### 3.1 市场分类与规范化（`classifyMarket`）

| 市场 (`MarketKind`) | 输入示例 | Anchor 规范符号 (`canonical`) | 交易所时区 | 常规收盘时间（本地） | 计价币种 | 年化交易日 (`1d`) |
|---|---|---|---|---|---|---|
| `a_share` | `600519.SH`、`600519.SS`、`sh600519`、`SH600519`、`000001.SZ`、`830799.BJ` | `600519.SS`（沪）、`000001.SZ`（深）、`830799.BJ`（北） | `Asia/Shanghai` | `15:00` | `CNY` | `252` |
| `hk_equity` | `0700.HK`、`00700.HK`、`700.HK`、`hk00700` | `0700.HK`（4 位补零，>4 位保持原样） | `Asia/Hong_Kong` | `16:00` | `HKD` | `252` |
| `us_equity` | `AAPL`、`AAPL.US`、`BRK-B`、`BRK.B` | `AAPL`、`BRK-B`（去 `.US`，类股 `.` 转 `-`） | `America/New_York` | `16:00` | `USD` | `252` |
| `crypto` | `BTC-USD`、`BTC-USDT`、`BTCUSDT`、`BTC/USDT`、`ETH-USD` | 保留原计价基准：`BTC-USD` 或 `BTC-USDT` | `UTC` | `23:59:59 UTC`（按交易所 confirm/closeTime） | `USD` 或 `USDT` | `365` |
| `index_or_other` | `^GSPC`、`^VIX`、`^HSI`、`GC=F`、`EURUSD=X` | 原样大写 | 由 Yahoo 返回 | 由 Yahoo 判定 | 由 Yahoo 返回 | `252` |

### 3.2 跨 Provider 符号映射表

| `MarketKind` | Yahoo | Tencent (`qt` / `ifzq`) | Eastmoney `secid` | Sina 美股 | OKX `instId` | Binance `symbol` |
|---|---|---|---|---|---|---|
| `a_share` (SH) | `600519.SS` | `sh600519` | `1.600519` | 不支持 | 不支持 | 不支持 |
| `a_share` (SZ) | `000001.SZ` | `sz000001` | `0.000001` | 不支持 | 不支持 | 不支持 |
| `a_share` (BJ) | `830799.BJ` | 不支持 | `0.830799` | 不支持 | 不支持 | 不支持 |
| `hk_equity` | `0700.HK`（4 位） | `hk00700`（5 位） | `116.00700`（5 位） | 不支持 | 不支持 | 不支持 |
| `us_equity` | `BRK-B` | 不支持 | 经 suggest 精确匹配 `105/106/107.BRK_B` | `BRK.B`（`-` 转 `.`） | 不支持 | 不支持 |
| `crypto` | `BTC-USD` | 不支持 | 不支持 | 不支持 | `BTC-USDT` | `BTCUSDT` |

### 3.3 跨源符号身份一致性契约（Design Review BLOCKER #3）

为与 `marketQuoteResponseSchema`（`quote.symbol === symbol`）、`getMarketQuote`、`marketEvidenceSnapshot` 严格对齐：
1. **统一 `ticker` 回填规范符号**：
   - 无论底层实际命中哪个 Provider，Provider 返回的 `ticker` 字段**必须回填请求对应的规范符号**（或 REST 路由传入的原始合法 `symbol`），同时在 `upstreamSymbol` 可选字段记录上游实际查询代码（例如请求 `BTC-USD` 命中 OKX 时：`ticker: "BTC-USD"`、`upstreamSymbol: "BTC-USDT"`、`currency: "USDT"`；请求 `600519.SH` 命中 Tencent 时：REST `/api/market/quote?symbol=600519.SH` 校验上游返回 `sh600519` 与请求 `600519.SH` 指向同一标的 `canonical === "600519.SS"` 后，在 REST 响应中返回 `symbol: "600519.SH"` 满足 `marketQuoteResponseSchema` 严格一致校验）。
2. **受控 `expectedTitle` 与 `expectedUrl` 规则**：
   - `symbol-normalizer.ts` 提供统一确定性函数 `expectedMarketTitle(provider, kind, ticker)` 与 `expectedMarketUrl(provider, normalizedSymbol, kind)`，供 Provider 生成与 `market-snapshot.ts` 反向校验共用，确保标题、标的、来源 URL 三者 100% 一致、不可伪造。
3. **加密币种隔离不变量**：
   - OKX / Binance 永远如实返回 `currency: "USDT"`，绝不伪装成 `"USD"`；`price-inputs.ts` 自动阻止 `USD` 与 `USDT` 资产混算组合/相关性。

---

## 4. 全局共享 Per-Host RateLimiter 与受控 HTTP 封装

### 4.1 `rate-limiter.ts`（Per-Host 串行节流器）

```ts
export type HostThrottleKey = "eastmoney" | "sina" | "tencent" | "okx" | "binance";

export const DEFAULT_HOST_INTERVAL_MS: Record<HostThrottleKey, number> = {
  eastmoney: 1_000, // 东财按源 IP 强限流，默认 >= 1.0s（支持 ANCHOR_EASTMONEY_MIN_INTERVAL_MS）
  sina: 500,        // 新浪默认 >= 0.5s（支持 ANCHOR_SINA_MIN_INTERVAL_MS）
  tencent: 200,     // 腾讯轻量节流，防突发翻页
  okx: 150,         // OKX V5 公开接口节流余量
  binance: 150,     // Binance V3 公开接口权重保护
};
```

- `acquire(hostKey, signal)` 串行排队，在等待定时器期间监听 `signal` 的 `abort` 事件，取消时立即 `reject(AbortError)` 并推进队列，避免阻塞后续请求。
- 提供 `resetRateLimiters()` 供测试清理状态，支持构造参数自定义间隔（单测中可用 `0ms`/`20ms`）。

### 4.2 `safe-fetch.ts`（受控外部 HTTP 包装）

所有新增免费 Provider 统一走 `safeFetchText` / `safeFetchJson`：
1. **强制 HTTPS + 域名白名单**：仅允许以下官方主机名，其他任何协议/主机直接拒绝并抛 `DataSourceError`：
   - `qt.gtimg.cn`、`web.ifzq.gtimg.cn`
   - `push2.eastmoney.com`、`push2his.eastmoney.com`、`searchapi.eastmoney.com`
   - `stock.finance.sina.com.cn`
   - `www.okx.com`、`api.binance.com`
2. **禁止重定向**：固定 `redirect: "error"`。
3. **超时与取消联动**：组合外部 `AbortSignal` 与单次超时 `AbortSignal.timeout(timeoutMs)`。
4. **响应体硬上限**：流式读取 `response.body.getReader()`，累计字节超过 `maxBytes`（默认 `4 * 1024 * 1024` = 4 MiB）立即 `reader.cancel()` 并抛 `DataSourceError`。
5. **编码支持**：支持 `encoding: "utf-8" | "gb18030"`（腾讯实时行情 `qt.gtimg.cn` 为 GBK/GB18030 编码，使用 Node 原生 `TextDecoder("gb18030")`，零额外依赖）。

---

## 5. Market Fallback 路由器设计（`market-router.ts`）

### 5.1 受控源常量（全桥统一复用）

```ts
export type MarketDataSource = "auto" | "yahoo" | "tencent" | "sina" | "eastmoney" | "okx" | "binance";
export type ConcreteMarketProvider = Exclude<MarketDataSource, "auto">;

export const CONTROLLED_QUOTE_SOURCES = new Set([
  "yahoo:quote", "tencent:quote", "eastmoney:quote", "okx:quote", "binance:quote",
]);
export const CONTROLLED_PRICE_HISTORY_SOURCES = new Set([
  "yahoo:price_history", "tencent:price_history", "eastmoney:price_history",
  "sina:price_history", "okx:price_history", "binance:price_history",
]);
```

### 5.2 按市场降级链（`source = "auto"`）

| 操作 | `a_share` | `hk_equity` | `us_equity` | `crypto` | `index_or_other` |
|---|---|---|---|---|---|
| **历史日线 (`1d`)** | `tencent`（北交所跳过）→ `eastmoney` → `yahoo` | `tencent` → `eastmoney` → `yahoo` | `yahoo` → `sina` | `okx` → `binance` → `yahoo` | `yahoo` |
| **历史非日线 (`5d/1wk/1mo/3mo`)** | `eastmoney` → `yahoo` | `eastmoney` → `yahoo` | `yahoo` | `binance`（`1wk/1mo`）→ `yahoo` | `yahoo` |
| **实时报价 (`quote`)** | `tencent`（北交所跳过）→ `eastmoney` → `yahoo` | `tencent` → `eastmoney` → `yahoo` | `yahoo` → `eastmoney` | `okx` → `binance` → `yahoo` | `yahoo` |
| **标的搜索 (`search`)** | 中文先命中零延迟本地 `CN_SYMBOL_ALIASES`，6 位数字或本地无命中时走 `eastmoney` → `yahoo`；纯英文优先 `yahoo` → `eastmoney` | 同左 | `yahoo` → `eastmoney` | `yahoo` | `yahoo` |

- **显式 `source !== "auto"`**：严格只走指定源，不支持该市场/周期时直接抛 `DataSourceError`，不静默切换。
- **加密快速降级**：OKX 与 Binance 单源超时 `3_500ms`，不可达时立即降级至下一源（最终回退 `yahoo`），确保在 REST 8s 总预算内返回。
- **Longbridge 优先级**：遵循 `AGENTS.md` §1.2 薄透传代理原则，Longbridge 仍通过 `passthrough-proxy.ts` 独立暴露 `longport_*`；Prompt 中引导若已激活 `longport_*` 优先用券商行情/财报，内置行情工具作为免密钥通用默认源。

---

## 6. 各 Provider 详细协议、复权与盘中状态判定

### 6.1 Tencent & Eastmoney A/港股 Provider（`cn-hk-providers.ts`）

#### 实时报价
- **Tencent**：`GET https://qt.gtimg.cn/q=<tencentCode>`（GB18030 解码，按 `~` 分隔字段：名称 `[1]`、代码 `[2]`、现价 `[3]`、昨收 `[4]`、涨跌幅 `[32]`、行情时间 `[30]`（A 股 `YYYYMMDDHHmmss` / 港股 `YYYY/MM/DD HH:mm:ss`））。校验 `[2]` 与请求代码一致后置 `marketSymbolKnown: true`。
- **Eastmoney**：`GET https://push2.eastmoney.com/api/qt/stock/get?secid=<secid>&fields=f43,f57,f58,f60,f169,f170,f116,f162,f124`（注意 `f43` 现价、`f170` 涨跌幅等需结合精度因子 `f59` 换算），走 `eastmoney` 1.0s 限频。

#### 双列历史 K 线与向后翻页
- **双列口径（对齐 Yahoo）**：
  - 顶层 `opens/highs/lows/closes`：拉取**不复权**真实价（Tencent `https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=<code>,day,<start>,<end>,500`；Eastmoney `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=<secid>&klt=<klt>&fqt=0&beg=<beg>&end=<end>&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57`），标注 `priceBasis: "provider_close"`。
  - `adjusted` 对象：拉取**后复权**序列（Tencent `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=<code>,day,<start>,<end>,500,hfq`；Eastmoney `fqt=2`），取 `adjClose = hfq.close`，按 `factor = adjClose / raw.close` 同比缩放 `open/high/low`，标注 `adjusted.priceBasis = "split_dividend_adjusted"`。
  - 若后复权请求失败或单日 `hfq <= 0`，对应日期 `adjusted.closes[i]` 置 `null` 并记入 `missingAdjustedDates`，绝不以不复权价冒充复权价。
- **Tencent 向后翻页**：单次上限 500 根且返回末尾 500 根；当 `range` 超过单页时固定 `startDate`、递减 `cursorEnd` 至本页最早日期前一天，上限 12 页（`seenEnds` 防死循环），`code !== 0` 直接抛错不截断。
- **成交量归一化**：A 股原始单位为「手」（100 股），在 Provider 层统一 `× 100` 转为「股」并标注 `volumeUnit: "shares"`；港股原始即为「股」，保持不变。

#### 盘中未收盘 K 线排除与 `BarStatus` 判定（Design Review BLOCKER #5）
严格遵守 `AGENTS.md` §1.7：
- 使用 `Intl.DateTimeFormat` 将 `now` 转换到目标交易所时区（A 股 `Asia/Shanghai`，港股 `Asia/Hong_Kong`），提取当前交易所日期 `todayExchangeDate` 与本地时间 `HH:mm`：
  - **A 股**：常规收盘 `15:00`（保守留 5 分钟缓冲，即 `>= 15:05` 视为已收盘 `cutoffClosed = true`）；
  - **港股**：常规收盘 `16:00`（保守留 5 分钟缓冲，即 `>= 16:05` 视为已收盘 `cutoffClosed = true`）。
- 判定规则：
  - `date > todayExchangeDate` → `unknown`（排除出 `adjusted`）；
  - `date === todayExchangeDate && !cutoffClosed` → **`incomplete`**（**排除出 `adjusted` 并记入 `adjusted.coverage.excludedDates`**，且写入 `ParquetPriceStore` 时设 `cutoffClosed: false`）；
  - `date === todayExchangeDate && cutoffClosed` → `provisional`（最新已收盘柱）；
  - `date < todayExchangeDate` 且早于最新有效已收盘柱 → `final`。

#### 东财标的搜索（`searchEastmoneySymbols`）
- 端点：`https://searchapi.eastmoney.com/api/suggest/get?input=<q>&type=14&count=12`（走 `eastmoney` 1.0s 限频）。
- 仅保留受控市场（沪深京 A 股、港股、美股），经 `symbol-normalizer` 转为 Anchor 规范代码并过 `marketSearchResultSchema` Zod 校验。
- MCP 工具 `yahoo_find_instrument` 命中东财搜索时，Evidence `source` 记为 `"eastmoney:find_instrument"`，`sourceUrl` 固定为 `"https://quote.eastmoney.com/center/"`（严格无 query 白名单 URL）。

### 6.2 Sina 美股日线兜底（`sina-us.ts`）

- 端点：`https://stock.finance.sina.com.cn/usstock/api/jsonp_v2.php/var%20x=/US_MinKService.getDailyK?symbol=<SINA_SYMBOL>`（`Referer: https://stock.finance.sina.com.cn/`，走 `sina` >= 500ms 限频）。
- 仅支持 `us_equity` + `interval === "1d"`；剥离 JSONP 外层 `[...]`，校验 `{ d, o, h, l, c, v }` 并按 `range` 切片。
- **美东收盘状态判定**：按 `America/New_York` 时区判断当日是否已过 `16:05 ET`；若当日美股尚未收盘，排除当日盘中柱（标为 `incomplete` 且 `cutoffClosed: false`）；已收盘时 `asOf` 按 `America/New_York` 收盘时点换算 UTC ISO 时间戳。
- **诚实标注**：`provider: "sina"`、`priceBasis: "unadjusted"`、`adjusted: undefined`、`currency: "USD"`、`sourceUrl: https://stock.finance.sina.com.cn/usstock/quotes/${encodeURIComponent(sinaSymbol)}.html`。

### 6.3 OKX / Binance 加密公开 REST（`crypto-rest.ts`）

- 单源超时 `3_500ms`，走 `safeFetchJson` + per-host `rateLimiter`。
- **OKX V5**：
  - 报价：`GET https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT`
  - 历史：`candles`（<=300 根）与 `history-candles`（>300 根，按 `after` 向后翻页，上限 12 页）；仅 `confirm === "1"` 视为已完结柱，未完结标 `incomplete` 并排除出 `adjusted`。
  - `sourceUrl`：`https://www.okx.com/trade-spot/${instId.toLowerCase()}`。
- **Binance V3**：
  - 报价：`GET https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT`
  - 历史：`GET https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d|1w|1M&startTime=...&limit=1000`（上限 6 页）；`closeTime > nowMs` 标 `incomplete` 并排除出 `adjusted`。
  - `sourceUrl`：`https://www.binance.com/en/trade/${base}_USDT`。
- **币种与复权**：`currency: "USDT"`、`instrumentType: "CRYPTOCURRENCY"`、`perYear: 365`（`1d`）、`exchangeTimezone: "UTC"`；现货无分红拆股，`priceBasis: "provider_close"` 且安全生成 `adjusted`（因子恒为 1）。

### 6.4 Eastmoney A/港股资金流独立 MCP 工具（`eastmoney-fund-flow.ts`）

- 工具名：`eastmoney_fund_flow`，Evidence `source: "eastmoney:fund_flow"`。
- **市场范围限制**：明确限定仅支持 **`a_share` 与 `hk_equity`**（其他市场如美股/加密/指数直接返回清晰的 `DataSourceError`，避免东财美股资金流不准确与额外 suggest 请求）。
- **入参**：`{ ticker: string (1–32), period: "daily" | "min" (默认 "daily"), days: int 1–120 (默认 30) }`。
- **端点**：`push2his.eastmoney.com/api/qt/stock/fflow/daykline/get`（`daily`）与 `push2.eastmoney.com/api/qt/stock/fflow/kline/get`（`min`），走 `eastmoney` >= 1.0s 限频。
- **异常区分**：`data.klines` 为空数组记 `DataGapRecord`；非 0 错误码或 HTML 风控响应抛 `DataSourceError`。
- **Source URL**：A 股 `https://data.eastmoney.com/zjlx/<code>.html`；港股 `https://quote.eastmoney.com/hk/<5位代码>.html`。

---

## 7. `ParquetPriceStore` 按 Provider 隔离方案

1. **目录按 `provider` 隔离**：
   - `ParquetPriceStoreOptions` 新增 `provider?: string`（默认 `"yahoo"`，校验 `/^[a-z0-9_-]{1,32}$/`）。
   - 路径：`<cacheDir>/<provider>/<safeTicker>.parquet`。
   - **原子写入同目录**：`await mkdir(path.dirname(filePath), { recursive: true })`，临时文件创建于 `path.dirname(filePath)`（确保与目标文件同目录同文件系统，满足 `rename` 原子性）。
   - **旧缓存向后兼容**：仅当 `provider === "yahoo"` 且新路径不存在时，只读回退检查 `<cacheDir>/<safeTicker>.parquet`；其他 provider 绝不回退读旧路径。
2. **元数据扩展**：`ParquetPriceMetadata` 新增可选 `provider`、`priceBasis`、`volumeUnit`；读取时若 `metadata.provider` 存在且与当前 `store.provider` 不一致，视为未命中。

---

## 8. Evidence / Citation / Quant 与安全白名单投影（含全部 BLOCKER 补齐）

1. **`packages/shared/src/evidence.ts`**：
   - 第 52 行：`const currency = z.string().regex(/^(?:[A-Z]{3}|USDT)$/);`
   - 第 167 行：`historySnapshot.priceBasis: z.enum(["provider_close", "unadjusted"]).optional()`
2. **`apps/bridge/src/server/evidence-view.ts`**：
   - 第 229 行：`units` 正则加入 `USDT`：`^(?:USD|USDT|HKD|CNY|EUR|JPY|GBP|SGD|CAD|AUD|shares|USD\/shares|pure)$`。
   - 第 265–268 行：`priceBasis` 放行列表加入 `"unadjusted"`。
   - `dataFields` 新增：`tencent:quote`、`eastmoney:quote`、`okx:quote`、`binance:quote`、`tencent:price_history`、`eastmoney:price_history`、`sina:price_history`、`okx:price_history`、`binance:price_history`。
   - 新增专用白名单投影函数：
     - `eastmoneyFundFlowView(rawPayload)`（针对 `eastmoney:fund_flow`，校验 `ticker`/`secid`/`period`/`currency`/`rows`<=120 全有限数/`summary`/受控 `sourceUrl`，剔除任意自由文本）；
     - `eastmoneyFindInstrumentView(rawPayload)`（针对 `eastmoney:find_instrument`，复用 `yahoo_find_instrument` 的严格白名单风格：最多 12 条，仅保留规范 `symbol`/`name`/`exchange`/`market` 与固定 `sourceUrl: "https://quote.eastmoney.com/center/"`）。
   - `publicUrl(url)` 扩展严格 HTTPS 域名与路径白名单（禁账号/端口/fragment/非预期 query）：
     - `gu.qq.com`（`/^\/(?:sh|sz|hk)[a-z0-9]{4,8}$/i`）
     - `quote.eastmoney.com`（`/^\/(?:center\/|(?:[a-z]{2}\d{6}|hk\/\d{5}|us\/[A-Za-z0-9._-]+)\.html)$/`）
     - `data.eastmoney.com`（`/^\/zjlx\/\d{6}\.html$/`）
     - `stock.finance.sina.com.cn`（`/^\/usstock\/quotes\/[A-Za-z0-9._-]+\.html$/`）
     - `www.okx.com`（`/^\/trade-spot\/[a-z0-9-]+$/`）
     - `www.binance.com`（`/^\/en\/trade\/[A-Z0-9_]+$/`）
3. **`apps/bridge/src/server/market-snapshot.ts`**：
   - 第 25 行：`marketEvidenceSnapshot` 放行 `CONTROLLED_QUOTE_SOURCES` 与 `CONTROLLED_PRICE_HISTORY_SOURCES`，使用 `expectedMarketTitle` / `expectedMarketUrl` 严格校验 `title`、`url`、`marketSymbolKnown === true`、`marketTimeKnown === true`。
   - 第 199 行：`frozenMarketSnapshots()` 传递引用收集逻辑同步从 `record.source === "yahoo:price_history"` 扩展为 `CONTROLLED_PRICE_HISTORY_SOURCES.has(record.source)`。
4. **`apps/bridge/src/server/research-overview.ts`**：
   - 第 116 行：`matchesMetric()` 从 `record.source === "yahoo:quote"` 扩展为 `CONTROLLED_QUOTE_SOURCES.has(record.source)`。
5. **`apps/bridge/src/mcp/price-inputs.ts`**：
   - 识别全部 `CONTROLLED_PRICE_HISTORY_SOURCES`；
   - `sina:price_history`（`priceBasis: "unadjusted"`，无 `adjusted`）用于收益/风险计算时明确拒绝，守住 `AGENTS.md` §1.7 红线。

---

## 9. 前端适配清单（`apps/web`）

1. **`SettingsPage.vue`**：在 Yahoo Finance 下方新增「免费多市场行情源（内置免密钥）」只读状态区（`data-testid="datasource-free-sources-section"`），列出 Tencent、Eastmoney、Sina、OKX/Binance 状态与覆盖市场。
2. **`CitationReference.vue` & `StageTimeline.vue`**：补充全部新增 `source` 与 `eastmoney_fund_flow` 的中文展示名与标题本地化。
3. **`utils/adapters/research-report.ts`**：第 147、184 行替换为 `isPriceHistorySource(source)`（覆盖全部受控历史行情源）。
4. **`utils/format.ts`**：确保 `formatPrice(price, "USDT")` 友好格式化（如 `USDT 95,000.00`，避免 `Intl.NumberFormat` 对非 ISO-4217 4 位代码 `USDT` 抛 `RangeError`！）。

---

## 10. 安全与工程红线核对表

| 红线项（`AGENTS.md`） | 合规保障 |
|---|---|
| 单向 DAG（§1.1） | 所有网络/缓存仅在 `apps/bridge`；`packages/shared` 仅 `zod`；`apps/web` 纯前端 |
| 零擅引依赖（§3.2） | 零新增运行时依赖（放弃不受控的 `stock-api` 网络层，全量走 `safe-fetch.ts`） |
| 回环鉴权 & 8s 取消（§2.4） | 所有上游请求与限频排队均透传 `AbortSignal`，加密单源 3.5s 快速降级 |
| 防 SSRF / 重定向 / 大响应（§2.5） | 域名白名单 + `redirect: "error"` + 4 MiB 上限 |
| 证据白名单投影（§2.5） | `evidence-view.ts` 覆盖全部新增 `quote`/`price_history`/`fund_flow`/`find_instrument` 与 `publicUrl` |
| 复权、盘中柱与币种严谨性（§1.7） | 双列不复权+后复权；A/港/美/加密盘中未收盘柱排除出 `adjusted`；Sina `unadjusted` 禁入复权收益；`USDT` 绝不伪装 `USD` |
| 文档同步（§5.6） | 合入前同步更新 `Anchor/AGENTS.md` 与 `docs/designs/acp-financial-workbench-design.md` |
