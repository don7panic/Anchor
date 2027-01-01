# P2 测试用例规格：A/港股免费基本面与公告 + 同花顺扶摇连接器

> **状态**：Stage 2 · 定稿（已补齐 Design Review 1/1 全部 5 项 MISSING_TEST）
> **对应设计文档**：`docs/designs/cn-hk-fundamentals-and-announcements/01-design.md`
> **验证门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`（核心安全与数据模块分支覆盖率 >= 85%）。

---

## 1. 东财免费基本面与公告 Provider 单测（`apps/bridge/test/eastmoney-fundamentals.test.ts`）

| 用例编号 | 场景 | 预期结果 |
|---|---|---|
| `EM-F01` | A 股（`600519.SS` / `000001.SZ`）拉取财务指标 + 业绩预告 | 使用 `URLSearchParams` + `SECURITY_CODE` 查询 `RPT_F10_FINANCE_MAINFINADATA` 与 `RPT_PUBLIC_OP_NEWPREDICT`；返回 `reportingCurrency: "CNY"`、`valuationCurrency: "CNY"`、多期标准化指标与有界 `forecasts[]`，`sourceUrl` 为 `https://data.eastmoney.com/bbsj/yjbb/<code>.html`。 |
| `EM-F02` | 北交所股票（`835185.BJ`，上游 `SECUCODE` 为 `835185.NQ`） | 按 `SECURITY_CODE="835185"` 正常解析并保留有效财务期，不因 `.NQ` 后缀误判失败。 |
| `EM-F03` | 防串股校验 | 上游返回行中混入其他 `SECURITY_CODE`（如 `600518`）时被严格丢弃，`droppedMalformedRows` 递增。 |
| `EM-F04` | 港股（`0700.HK`）币种诚实分离 | 即使上游返回 `CURRENCY: "HKD"`，输出必须满足 `reportingCurrency === null`、`valuationCurrency === "HKD"`、`forecasts: []`，且 `coverage.gaps` 包含 `"reporting_currency_unverified"` 与 `"forecast_not_supported_for_hk"`。 |
| `EM-F05` | A 股业绩预告失败/空结果不影响主财报 | 预告请求抛出 500 或返回 `code: 9201` 时，主财务指标仍正常返回，`forecasts` 为 `[]`，`coverage.gaps` 记录 `"forecast_unavailable"` 或 `"forecast_empty"`。 |
| `EM-F06` | 主表 `code: 9201` 空结果 & A 股非 CNY 币种 | 主财务表返回 `code: 9201` 时返回 `periods: []`、`coverage.empty: true`、`gaps` 含 `"empty_result"`（非硬错误）；A 股返回 `CURRENCY: "USD"` 或缺失时 `reportingCurrency: null` 并记录 `"reporting_currency_unverified"`。 |
| `EM-F07` | 非 A/港股标的拒绝（`AAPL`、`BTC-USD`）与 `expectedMarketUrl` 边界 | 抛出 `DataSourceError`，不发起网络请求；`expectedMarketUrl("eastmoney", "AAPL", "fundamentals" \| "announcements")` 显式抛出 `DataSourceError`。 |
| `EM-F08` | 风控/HTML/重定向/非白名单域名 + 共享限流与 `AbortSignal` 取消 | HTML/HTTP 302/非法 JSON 抛 `DataSourceError`；`safe-fetch` 阻断非白名单域名；连续调用共享 `eastmoney` 限流器；已取消 `AbortSignal` 立即中断不发起后续预告请求。 |
| `EM-A01` | A 股公告（沪/深/北交所）与港股公告 | A 股请求 `ann_type=SHA,CYB,SZA,BJA`，港股请求 `ann_type=H`；返回有界 `items[]`（清洗控制字符/BiDi/`<`/`>`，标题 <= 200 字、合法 `artCode` 与受控详情 `url`），`coverage.gaps` 恒含 `"full_text_unavailable"`。 |
| `EM-A02` | 港股传入非 `"all"` 的 `category` | 仍请求 `f_node=0` 并在 `coverage.gaps` 记录 `"category_filter_ignored_for_hk"`。 |
| `EM-A03` | 公告空结果、非法 `publishedAt` 与全部畸形行 | 空列表返回 `items: []`、`coverage.empty: true`、`gaps` 含 `"empty_result"`；非法 `publishedAt` 置 `null`；全部畸形行返回 `gaps` 含 `"all_rows_malformed"`。 |

---

## 2. MCP 工具注册与 `evidence-view.ts` 白名单投影单测（`apps/bridge/test/mcp-server.test.ts` & `apps/bridge/test/evidence-view.test.ts`）

| 用例编号 | 场景 | 预期结果 |
|---|---|---|
| `MCP-01` | `tools/list` 暴露 `cn_hk_fundamentals` 与 `cn_hk_announcements` | 两个工具均注册，Schema 约束 `ticker` / `periods` / `limit` / `page` / `category`，并列入 `DEDUP_CACHEABLE_TOOLS`。 |
| `MCP-02` | 非法参数校验 | 超出范围的 `periods`（0 或 13）、`limit`（21）、`page`（0 或 6）、非法 `category` 返回 `isError: true` 与 `INVALID_ARGUMENTS`。 |
| `MCP-03` | 正常调用落库与去重 | 成功返回 `ev_<8hex>` 落库 SQLite（`kind: "data"`），同轮同参数复用缓存不重复请求上游。 |
| `MCP-04` | 空结果或上游失败自动落 `data_gap` | 返回 `kind: "data_gap"` 证据记录并广播 `evidence.recorded`，不伪造数据。 |
| `EV-01` | `evidenceView` 投影 `eastmoney:fundamentals`（安全加固） | 剔除未知字段（`__proto__`/`rawHtml`/`secret`）；清洗或拒绝含 `<script>`、`\u0000`、BiDi（`\u202e`）的自由文本；跨字段校验 `sourceUrl` 必须与 `market`+`securityCode` 匹配（如把 `600519` 改成 `000001` 的 URL 被拒绝）；港股强制 `reportingCurrency === null`、`forecasts === []`、`gaps` 含 `"reporting_currency_unverified"`；超长 `periods`/`forecasts` 截断至 `12`/`6`。 |
| `EV-02` | `evidenceView` 投影 `eastmoney:announcements`（安全加固） | 校验 `sourceUrl` 精确匹配 `https://data.eastmoney.com/notices/stock/${securityCode}.html`；每条 `item.url` 精确匹配 `https://data.eastmoney.com/notices/detail/${securityCode}/${item.artCode}.html`（`javascript:`、第三方域名或跨股 URL 均被丢弃）；标题清洗 XSS/控制字符/BiDi 并截断至 200；非法 `publishedAt` 置 `null`；超长 `items` 截断至 20；`coverage.gaps` 强制包含 `"full_text_unavailable"`。 |
| `EV-03` | `evidenceView` 投影 `ths_fuyao:*` | 外部透传记录 `source: "ths_fuyao:get_financial_report"` 经 `evidenceView()` 后 `rawPayload` 严格为 `null`，不裸透传上游任意载荷。 |

---

## 3. 同花顺扶摇连接器安全与生命周期单测（`apps/bridge/test/fuyao-connector.test.ts`、`apps/bridge/test/passthrough-proxy.test.ts`、`apps/bridge/test/credentials.test.ts`）

| 用例编号 | 场景 | 预期结果 |
|---|---|---|
| `FY-01` | Endpoint URL 防 SSRF / 路径遍历 / 重定向校验 | 放行 `https://fuyao.aicubes.cn/mcp/a-share` 与 `https://fuyao.aicubes.cn/mcp/v2/a-share`；拒绝 `http://...`、`https://127.0.0.1/mcp/a`、`https://evil.com/mcp/a`、大小写变形+trailing dot `https://FUYAO.AICUBES.CN./mcp/a`、端口 `:8443`、内嵌凭证 `https://u:p@fuyao.aicubes.cn/mcp/a`、空后缀 `https://fuyao.aicubes.cn/mcp/`、编码遍历 `%2e%2e`、`..`、含 `\0`/换行/空白、带 `?query` 或 `#hash`；运行时上游返回 HTTP 302 被 `redirect: "error"` 阻断。 |
| `FY-02` | 纵深只读工具过滤（`tools/list` + `tools/call` 双阶段） | 放行 `get_financial_report`、`search_announcements`、`a_share_valuation`；在 `tools/list` 与直接 `tools/call` 双阶段硬拒绝 `place_order`、`submit-trade`、`BUY_STOCK`、`orders_create`、`buyStock`、`entrust_order`、`xiadan`、`chedan`、`withdraw_funds`、`close_position`、`set_config`、`delete_record`、含非法字符的工具名；工具数超过 `MAX_FUYAO_TOOLS`（40）时按上限截断。 |
| `FY-03` | `X-api-key` 合法性校验、凭证存储、交叉脱敏 | 拒绝含 `\r`/`\n`/空白/非 ASCII 的 `apiKey`（防 Header 注入）；`CredentialsStore` 以 `0600` 原子写入 `fuyao.apiKey`；`GET /api/datasources` 仅返回 `configured: true, masked: "****"`；`credentialValues()` 包含该 key；更新任一数据源时双方代理均调用 `rememberCredentials` 交叉脱敏；底层请求携带 `X-api-key` 且异常/落库载荷脱敏。 |
| `FY-04` | `FuyaoLifecycle` 启动自动恢复、代际防复活、权限隔离与零回归 | Bridge 启动后自动 `fuyao.refresh()` 恢复已启用连接；连续 `refresh()` 或停用时旧连接被取消且不覆盖新状态；401/403 收敛为 `unauthorized` 并给中文指引；主研究 Agent 的 `tools/list` 动态暴露 `ths_fuyao_*` 并可调用落库 `ev_<8hex>`，而 `equity`/`risk` specialist 不暴露且拒绝调用 `ths_fuyao_*`；Longbridge `connectHosted` 全部既有测试 100% 零回归。 |
| `FY-05` | `PUT /api/datasources` 独立更新隔离 | 仅更新 `fuyao` 配置时 `longport` 既有凭证与运行态完好无损；反之亦然。 |

---

## 4. Prompt / Skill 与前端展示单测

| 用例编号 | 文件 | 场景与预期结果 |
|---|---|---|
| `SK-01` | `apps/bridge/test/agents-skills.test.ts` | `prompts.ts`、`catalog.ts`、`specialists.ts`（`equity` 含 `cn_hk_fundamentals` + `cn_hk_announcements`，`risk` 含 `cn_hk_announcements`）包含正确引导且 Plan 禁用词同步覆盖。 |
| `UI-01` | `apps/web/test/live-streaming-settings.test.ts` | `StageTimeline` 与 `CitationReference` 将 `cn_hk_fundamentals`、`cn_hk_announcements`、`eastmoney:fundamentals`、`eastmoney:announcements`、`ths_fuyao_*` 正确映射为中文人话，不泄露原始英文 toolName/source。 |
| `UI-02` | `apps/web/test/live-streaming-settings.test.ts` | `SettingsPage` 渲染 `[data-testid="datasource-fuyao-section"]` 同花顺扶摇卡片与独立配置表单；卡片及表单作用域内文案不含 `MCP` / `X-api-key` / `Streamable HTTP` 协议黑话；校验非官方域名报错；提交合法地址与 API Key 后仅发送 `{ fuyao: ... }` 触发 `updateDatasources`（不破坏 Longbridge 状态）并清空明文输入框。 |
