# 免费/开源多市场数据源接入测试与验收用例 (`free-market-data-sources`)

- **对应设计文档**：[01-design.md](./01-design.md)
- **覆盖门禁**：`pnpm typecheck`、`pnpm build`、`pnpm lint`、`pnpm test`、`pnpm test:coverage`（核心安全与数据模块分支覆盖率 **>= 85%**）、`pnpm test:e2e`（Playwright + Mock ACP）、**浏览器实地 E2E 验证**。

---

## 1. 单元测试用例矩阵（Vitest，全量离线 Mock HTTP，不发外网）

### 1.1 Symbol Normalizer（`apps/bridge/test/symbol-normalizer.test.ts`）

| 用例 ID | 场景 | 输入 | 期望输出 / 断言 |
|---|---|---|---|
| `SN-01` | A 股多格式归一（沪/深/北） | `600519.SH`、`600519.SS`、`sh600519`、`SH600519`、`000001.SZ`、`830799.BJ` | `market="a_share"`；上交所 Yahoo=`600519.SS`、Tencent=`sh600519`、Eastmoney=`1.600519`、`stock-api`=`SH600519`；深交所 Eastmoney=`0.000001`；北交所 Eastmoney=`0.830799` 且 Tencent 标记不支持 |
| `SN-02` | 港股 4/5 位兼容 | `0700.HK`、`00700.HK`、`700.HK`、`hk00700` | `market="hk_equity"`；Yahoo=`0700.HK`；Tencent=`hk00700`；Eastmoney=`116.00700`；`stock-api`=`HK00700` |
| `SN-03` | 美股含类股符号 | `AAPL`、`aapl.us`、`BRK-B`、`BRK.B` | `market="us_equity"`；Yahoo=`BRK-B`；Sina=`BRK.B`；Eastmoney 搜索词=`BRK_B` |
| `SN-04` | 加密货币与计价币种保留 | `BTC-USD`、`BTC-USDT`、`ETHUSDT`、`ETH/USDT` | `market="crypto"`；OKX=`BTC-USDT`/`ETH-USDT`；Binance=`BTCUSDT`/`ETHUSDT`；Yahoo=`BTC-USD`/`ETH-USD`；保留原请求币种标识 |
| `SN-05` | 指数/期货/外汇与非法输入 | `^VIX`、`^GSPC`、`GC=F`、`""`、`"../etc"` | 指数归为 `index_or_other`（仅走 Yahoo）；空串或路径穿越字符抛 `DataSourceError` |

### 1.2 Per-Host RateLimiter 与 SafeFetch（`apps/bridge/test/rate-limiter-safe-fetch.test.ts`）

| 用例 ID | 场景 | 输入 / 条件 | 期望行为 |
|---|---|---|---|
| `RL-01` | 同 host 并发串行化 | 对 `eastmoney` 并发发起 3 次 `acquire`（间隔 50ms 测试配置） | 完成时间严格递增，相邻间隔 >= 50ms |
| `RL-02` | 不同 host 互不阻塞 | 同时对 `eastmoney`（间隔 200ms）与 `tencent`（间隔 20ms）发起 `acquire` | `tencent` 不等待 `eastmoney` 队列 |
| `RL-03` | 排队期间 `AbortSignal` 取消 | `eastmoney` 排队中调用 `controller.abort()` | 立即 reject `AbortError`，不阻塞后续正常排队者 |
| `SF-01` | 域名白名单与 HTTPS 强校验 | 传入 `http://web.ifzq.gtimg.cn/...` 或 `https://evil.example.com/...` | 直接拒绝并抛出 `DataSourceError`，不发起网络请求 |
| `SF-02` | 禁止重定向 | Mock `fetch` 返回 `redirect: "error"` 触发 TypeError / 302 | 拒绝并归一化为 `DataSourceError` |
| `SF-03` | 响应体字节上限保护 | Mock 流式响应超过 `maxBytes`（如 4 MiB） | 读取中立即 `reader.cancel()` 并抛 `DataSourceError` |
| `SF-04` | 超时与外层 `AbortSignal` 联动 | Mock 永不返回请求 + 50ms 超时 | 50ms 内中止并抛 `DataSourceError` |

### 1.3 `ParquetPriceStore` 按 Provider 隔离（`apps/bridge/test/parquet-price-store.test.ts` 扩展）

| 用例 ID | 场景 | 断言 |
|---|---|---|
| `PQ-01` | 同标的跨 provider 目录隔离 | `yahoo` 与 `tencent` 同时写入 `600519.SS`，分别落盘 `<dir>/yahoo/600519.SS.parquet` 与 `<dir>/tencent/600519.SS.parquet`，互不覆盖 |
| `PQ-02` | 元数据 `provider` / `priceBasis` / `volumeUnit` 往返 | 写入后读回，验证 `metadata.provider === "tencent"`、`priceBasis === "provider_close"`、`volumeUnit === "shares"` |
| `PQ-03` | 旧版 Yahoo 缓存向后兼容 | 仅存在旧路径 `<dir>/AAPL.parquet` 时，`provider: "yahoo"` 可读回；`provider: "sina"` 不会误读 Yahoo 旧缓存 |
| `PQ-04` | 非法 `provider` 名称拒绝 | `provider: "../evil"` 抛出错误，防路径穿越 |

### 1.4 各 Provider 单元测试（`apps/bridge/test/free-market-providers.test.ts`）

| 用例 ID | Provider | 场景 | 断言 |
|---|---|---|---|
| `TP-01` | Tencent (`stock-api-provider.ts`) | A 股 `600519.SS` 双列日线（不复权 `kline/kline` + 后复权 `fqkline/get hfq`） | 顶层 `closes` 为不复权价；`adjusted.closes` 为后复权价且 `opens/highs/lows` 按 `adjClose/close` 同因子缩放；`volumes` 已由手×100 换算为股（`volumeUnit: "shares"`）；`currency === "CNY"` |
| `TP-02` | Tencent | 港股 `0700.HK` 成交量单位 | 港股 `volumes` 不乘 100（原样为股）；`currency === "HKD"`；请求代码补零为 `hk00700` |
| `TP-03` | Tencent | 长周期向后翻页（`5y` > 500 根） | 模拟 2 页（首尾衔接），验证 `cursorEnd` 正确递减、合并去重并升序排列；模拟接口 `code !== 0` 时整次抛错不截断 |
| `TP-04` | Tencent | 后复权拉取失败或单日 `hfq <= 0` | 顶层不复权价仍可用，缺失日 `adjusted.closes[i] === null` 且计入 `missingAdjustedDates`，绝不以不复权价冒充复权价 |
| `TP-05` | Tencent | A 股/港股盘中 vs 盘后时间点（`now` 注入 14:30 CST vs 15:10 CST / 15:30 HKT vs 16:10 HKT） | 盘中当日柱标为 `incomplete`、排除出 `adjusted` 并记入 `adjusted.coverage.excludedDates`，写入 Parquet 时 `cutoffClosed === false`；盘后当日柱标为 `provisional` 且纳入 `adjusted`、`cutoffClosed === true` |
| `EM-01` | Eastmoney (`cn-hk-providers.ts`) | A/港股日线 & 周线双列拉取（`fqt=0` + `fqt=2`） | 正确解析 `push2his` 逗号行，A 股成交量换算为股，`provider === "eastmoney"` |
| `EM-02` | Eastmoney 搜索 | 中文检索 `"茅台"` / `"腾讯"` | 返回规范化 `600519.SS` / `0700.HK`，过滤非法字段与超长文本；命中 `yahoo_find_instrument` 时产出 `source: "eastmoney:find_instrument"` |
| `EM-03` | Eastmoney | A 股/港股盘中未收盘 K 线排除 | 同 `TP-05`，验证盘中当日柱标 `incomplete`、排除出 `adjusted` 且 `cutoffClosed === false` |
| `SN-US-01` | Sina US (`sina-us.ts`) | 美股日线 JSONP 解析、时间切片与盘中排除 | 剥离 `var x=([...]);`，按 `range` 切片，`priceBasis === "unadjusted"`，`adjusted === undefined`，`currency === "USD"`；美东 `16:05 ET` 前当日柱排除/标 `incomplete`，盘后 `asOf` 按美东收盘换算 UTC |
| `SN-US-02` | Sina US | 非日线（`1wk`）或非美股（`0700.HK`）或畸形 JSONP | 抛出 `DataSourceError` |
| `CR-01` | OKX (`crypto-rest.ts`) | `BTC-USD` 实时报价与历史日线（含 `confirm="0"` 未完结柱） | 查询 `BTC-USDT`，`ticker === "BTC-USD"`、`upstreamSymbol === "BTC-USDT"`、`currency === "USDT"`（绝非 `"USD"`），`perYear === 365`，未完结柱标记 `incomplete` 并排除出 `adjusted` |
| `CR-02` | OKX | 深历史（>300 根）自动切换 `history-candles` 翻页 | 正确按 `after` 向后翻页并升序去重 |
| `CR-03` | Binance (`crypto-rest.ts`) | `BTC-USD` 实时报价（`ticker/24hr`）与历史日线/周线（`klines`） | 查询 `BTCUSDT`，`ticker === "BTC-USD"`、`upstreamSymbol === "BTCUSDT"`、`currency === "USDT"`，未收盘柱标记 `incomplete` |
| `FF-01` | Eastmoney Fund Flow (`eastmoney-fund-flow.ts`) | A 股 `600519.SH`（`daily`, `days=30`）与 `min` | 正确解析五档净流入与 `summary`（`totalMainNetInflow`、`latestMainNetInflow`），走 `eastmoney` 限频 |
| `FF-02` | Eastmoney Fund Flow | 空数组 vs 风控错误码 | 空 `klines` 触发 `DataGapRecord`；风控/非 0 拒绝码抛 `DataSourceError` |
| `FF-03` | Eastmoney Fund Flow | 港股 `0700.HK`（`secid=116.00700`）与不支持市场（`AAPL` / `BTC-USD`） | 港股正常返回 `currency: "HKD"` 与 `quote.eastmoney.com/hk/00700.html`；美股/加密直接抛 `DataSourceError` 拒绝 |

### 1.5 Market Fallback 路由器测试（`apps/bridge/test/market-router.test.ts`）

| 用例 ID | 场景 | 断言 |
|---|---|---|
| `MR-01` | A 股日线 `auto` 正常链路 | 首选 `tencent` 命中并返回 `provider: "tencent"` |
| `MR-02` | A 股日线 `tencent` 失败降级 `eastmoney`，再失败降级 `yahoo` | 依次降级，最终成功返回命中源的 `provider` 与 `sourceUrl` |
| `MR-03` | 美股日线 `yahoo` 429 限流自动降级 `sina` | 返回 `provider: "sina"`、`priceBasis: "unadjusted"` |
| `MR-04` | 加密 `okx` 超时（3.5s）→ `binance` 失败 → 降级 `yahoo` | 快速降级成功，返回 `provider: "yahoo"`、`currency: "USD"` |
| `MR-05` | 显式 `source: "tencent"` 查询美股 `AAPL` | 直接抛出 `DataSourceError`，不静默回退 Yahoo |
| `MR-06` | 全链路失败聚合 | 抛出唯一 `DataSourceError`，错误信息包含尝试过的各源摘要与可执行指引 |

### 1.6 Quant 基准、Snapshot 与 Evidence 白名单投影安全测试（`apps/bridge/test/evidence-view.test.ts` & `price-inputs` / `mcp-server.test.ts` 扩展）

| 用例 ID | 场景 | 断言 |
|---|---|---|
| `EV-01` | `tencent:price_history` / `okx:price_history` 传入 `quant_risk` | 合法 `adjusted` 复权序列正常计算，且 `priceInputs` 准确标注证据 ID 与币种（`CNY`/`USDT`） |
| `EV-02` | `sina:price_history`（`unadjusted`）传入 `quant_risk` | 被 `price-inputs.ts` 拒绝（禁止用未复权价算复权收益），但 `marketEvidenceSnapshot` 可安全投影 `series` 供图表展示 |
| `EV-03` | `okx:price_history`（`USDT`）与 `yahoo:price_history`（`USD`）混入 `quant_portfolio` | 触发币种冲突拦截，防止 USDT 冒充 USD |
| `EV-04` | `evidence-view.ts` 投影 `eastmoney:fund_flow`、`eastmoney:find_instrument` 与多源行情 | 仅放行白名单字段（含 `USDT` 单位与 `unadjusted` 基准）与官方 HTTPS `publicUrl`；注入 `<script>`、`javascript:` URL、非法域名或超长自由文本全部被剔除或拒绝 |
| `EV-05` | MCP 工具 `eastmoney_fund_flow` 落库与失败 `DataGapRecord` | 成功自动铸造 `ev_<8hex>` 且预览 <= 12 KB；上游报错自动写入 `DataGapRecord` |
| `EV-06` | `USDT` 快照、`frozenMarketSnapshots` 传递引用与 `research-overview.ts` `matchesMetric` | OKX/Binance `USDT` 报价与历史快照通过 `marketSnapshotSchema` 校验；`quant:risk` 传递引用 `tencent:price_history` 时 `frozenMarketSnapshots()` 正确附带冻结历史快照；`matchesMetric()` 正确核验 `tencent:quote` / `okx:quote` 指标 |
| `EV-07` | REST `getMarketQuote("BTC-USD")` 与 `getMarketQuote("600519.SH")` 跨源符号一致校验 | 分别路由到 OKX（`BTC-USDT`）与 Tencent（`sh600519`）后，返回 `symbol` 与请求完全一致且通过 `marketQuoteResponseSchema` 严格校验 |

---

## 2. Mock ACP Playwright E2E 测试（`e2e/workbench.spec.ts` 扩展）

在保留全部既有 E2E 用例零回归的前提下，新增以下受控 Mock 用例（运行命令：`pnpm test:e2e`）：
1. **数据源设置页展示**：打开「数据源与凭证设置」抽屉，断言 `[data-testid="datasource-free-sources-section"]` 可见，且准确列出 Tencent、Eastmoney、Sina、OKX/Binance 免费免密钥数据源。
2. **新数据源 Citation 溯源展示**：Mock ACP 模拟调用 `yahoo_price_history`（命中 `tencent:price_history`）与 `eastmoney_fund_flow`（命中 `eastmoney:fund_flow`）并输出含 `[ev_...]` 引用的报告，断言：
   - `StageTimeline` 显示中文工具名（「获取东方财富主力资金流」）；
   - 点击引用角标打开 `CitationDrawer`，显示本地化来源名（「腾讯历史行情」、「东方财富主力资金流」）、合法官方 HTTPS 外链与白名单结构化字段。

---

## 3. 浏览器实地 E2E 验证方案（Live Browser Verification）

本项为需求明确要求的**实地浏览器验收**，在所有单元测试与 Mock E2E 通过后，启动真实本地 Bridge + Web 前端，使用浏览器实地操作验证真实外网数据源接入效果。

### 3.1 启动与前置条件
1. 终端启动 Bridge 与 Web 开发服务器（监听 `127.0.0.1`）：
   - Bridge：`pnpm --filter @anchor/bridge dev`（默认 `http://127.0.0.1:3847`）
   - Web：`pnpm --filter @anchor/web dev`（默认 `http://127.0.0.1:5173`）
2. 浏览器访问 `http://127.0.0.1:5173`（确认同源 `POST /auth/session` 自动建连返回 204，控制台无未捕获错误与 401/500 告警）。

### 3.2 实地操作与验收检查点

| 步骤 | 页面操作 | 期望可观测结果（断言） |
|---|---|---|
| **Step 1：数据源设置页核验** | 点击侧边栏/顶栏进入「数据源与凭证设置」 | 1. Yahoo Finance 卡片显示「已启用」；<br>2. 新增「免费多市场行情源」区域正常展示 Tencent、Eastmoney、Sina、OKX/Binance 状态与说明；<br>3. 无任何密钥明文泄露或底层协议术语（如 "MCP"/"ACP"）。 |
| **Step 2：A 股中文搜索与报价（Eastmoney + Tencent）** | 在 Watchlist 点击「+ 添加自选标的」，输入 `"茅台"` 或 `"600519"` | 1. 下拉列表返回 `600519.SS`（贵州茅台）；<br>2. 添加到 Watchlist 后成功拉取真实报价（价格 > 0、币种显示 `¥` / `CNY`、涨跌幅与有效时间戳正常渲染，无 `"暂无报价"`）。 |
| **Step 3：港股搜索与报价（Tencent / Eastmoney）** | 在 Watchlist 搜索输入 `"腾讯"` 或 `"0700.HK"` 并添加 | 1. 下拉列表返回 `0700.HK`；<br>2. Watchlist 成功渲染真实港股价格（币种 `HK$` / `HKD`）与涨跌幅。 |
| **Step 4：美股搜索与报价（Yahoo 主源 / Sina 兜底）** | 在 Watchlist 搜索输入 `"AAPL"` 并添加 | 1. Watchlist 成功渲染 `AAPL` 实时价格（币种 `$` / `USD`）；<br>2. Sina 美股日线兜底路径通过 `market-router.test.ts` / `free-market-providers.test.ts` 离线单测及（若本地 AI 引擎可用）研究对话中显式传入 `source: "sina"` 验证（不修改只读 REST `/api/market/quote` 单参数约束）。 |
| **Step 5：加密标的报价与 USDT 币种诚实展示（OKX / Binance / Yahoo）** | 在 Watchlist 搜索或添加 `BTC-USD`（或 `BTC-USDT`） | 1. 成功返回真实 BTC 报价（若直连 OKX/Binance 可达，币种明确显示 `USDT` 而非误标为法币美元；若本机无代理超时，则在 <= 8s 内快速降级 Yahoo 并正常显示 `USD` 报价，页面不卡死）。 |
| **Step 6：资金流与多源历史 K 线研究闭环（若本地 AI 引擎可用）** | 针对 `600519.SS`（贵州茅台）发起一次简短研究（如「查询贵州茅台近 1 个月走势与主力资金流向」） | 1. 进度时间线正常展示工具调用中文标签；<br>2. 报告生成后点击正文引用角标，打开 `CitationDrawer`，可看到来自腾讯/东财的真实历史行情与东财主力资金流结构化数据及受控官方链接；<br>3. `PriceChart` 正常渲染不复权/复权走势，无控制台错误。 |
| **Step 7：Parquet 多源隔离落盘验证** | 检查 `~/.anchor/market-data/prices/` 目录 | 确认存在按 provider 隔离的子目录（如 `tencent/`、`yahoo/`），不同 provider 的 `.parquet` 文件互不混写。 |

### 3.3 验收留痕要求
- 记录每一步的浏览器实测结果（截图或关键 DOM/网络响应摘要）；
- 若本机网络环境对 OKX/Binance 直连不可达，需明确记录其超时快速降级至 Yahoo 的实际耗时（确认 <= 8s 且无前端报错），不得将降级掩盖为直连成功。
