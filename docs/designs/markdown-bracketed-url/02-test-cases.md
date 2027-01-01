# Markdown 方括号裸 URL 渲染美化 — 测试用例 (`02-test-cases.md`)

- **Feature Slug**: `markdown-bracketed-url`
- **关联文档**: [01-design.md](./01-design.md) · [03-tasks.md](./03-tasks.md)
- **测试文件**: `apps/web/test/research-markdown-bracketed-url.test.ts`（`// @vitest-environment happy-dom`）

---

## 测试用例清单

| 用例编号 | 场景分类 | 输入样例 | 预期结果 |
|---|---|---|---|
| `TC-BU-01` | 单个括号裸 HTTPS URL | `Anthropic 宣布 IPO [https://www.anthropic.com/news/anthropic-prices-initial-public-offering]。` | 渲染出 1 个 `[data-testid="bracketed-source-link"]` 的 `<a>`；`href` 为完整 URL，`target="_blank"`，`rel="noopener noreferrer"`，`title` 为完整 URL；显示文本为 `anthropic.com`（去除 `www.`）；正文不再包含字面 `[` 或 `]`。 |
| `TC-BU-02` | HTTP 协议、子域名、query、hash、括号与内部空格 | `[ http://finance.yahoo.com/quote/AAPL?p=AAPL&t=1#summary ]` 与 `[https://en.wikipedia.org/wiki/Anthropic_(company)]` | 均渲染为 `[data-testid="bracketed-source-link"]`；显示文本分别为 `finance.yahoo.com`、`en.wikipedia.org`；`href` 完整保留 query、hash 与 `Anthropic_(company)`。 |
| `TC-BU-03` | 多个相邻与句中混合括号裸 URL | `参考 [https://www.anthropic.com/news/a][https://openai.com/blog/b] 以及 [https://sec.gov/edgar]。` | 渲染出 3 个独立的 `[data-testid="bracketed-source-link"]`，文本依次为 `anthropic.com`、`openai.com`、`sec.gov`，互不吞并、无嵌套 `<a>`。 |
| `TC-BU-04` | 中文标点间距处理 | `估值提升 [https://www.anthropic.com/news/ipo] 。下一句 [https://sec.gov/filing] ，以及句中 [https://openai.com/blog] 并继续。` | 紧跟 `。`、`，` 的 pill 前后无多余空格（`wrapper.text()` 不含 ` 。`、` ，`）；句中 `并继续` 前后保持自然阅读衔接。 |
| `TC-BU-05` | 安全校验：危险协议与畸形 URL 拒绝 | `[javascript:alert(1)]`、`[data:text/html,<script>alert(1)</script>]`、`[vbscript:msgbox(1)]`、`[https://]`、`[http://:invalid]` | 均**不**渲染为 `[data-testid="bracketed-source-link"]`，页面不存在危险 `a[href]` 或 `<script>`；`[https://]` / `[http://:invalid]` 保持原文本不崩溃。 |
| `TC-BU-06` | 围栏代码块与基础行内代码不误伤 | 含 ```` ``` ```` 围栏代码块、`~~~` 围栏代码块、单反引号 `` `[https://www.anthropic.com/a]` `` 与双反引号 ``` ``[https://www.anthropic.com/b]`` ``` | 均不触发转换，不产生 `[data-testid="bracketed-source-link"]`；`pre` / `code` 内原样保留 `[https://www.anthropic.com/...]` 文本。 |
| `TC-BU-07` | 已有语法零回归 | 同段落混排：`[ev_a1b2c3d4]`（已核验引用）、`[官方文档](https://example.com/doc)`、`[https://example.com/same](https://example.com/target)`、`![图表](https://example.com/chart.png)`、`[https://www.anthropic.com/news/ipo]` | `[ev_a1b2c3d4]` 正常渲染为 `[data-testid="citation-badge-1"]`；两个标准链接正常渲染为普通 `<a>`（无 `research-source-pill` class）；图片正常渲染为 `<img src="https://example.com/chart.png">`；仅最后一个裸括号 URL 渲染为 `bracketed-source-link`。 |
| `TC-BU-08` | 表格数值列兼容与流式未闭合兜底 | 1) Markdown 表格单元格 `$380B [https://www.anthropic.com/news/ipo]`；2) `final: false` 时先传 `进展 [https://www.anthropic.com/news`，再更新为闭合 `]` | 1) 表格该列仍带 `data-numeric-col="true"` 且 pill 正常渲染；2) 未闭合时不误转为 pill，闭合后立即渲染为 `anthropic.com` pill。 |
| `TC-BU-09` | 伪造哨兵标题防欺骗 | `[anthropic.com](https://evil.com "__anchor_bracketed_url__")` | 不会渲染为 `[data-testid="bracketed-source-link"]`（无 `research-source-pill` class），仅作为普通链接渲染，无法冒充外链 pill。 |
| `TC-BU-10` | 参考链接与折叠参考链接不误伤 | `[https://example.com/a][ref]`（配 `[ref]: https://target.example.com`）与 `[https://example.com/a][]`（配 `[https://example.com/a]: https://collapsed.example.com`） | 均保持原有参考链接跳转（`href` 分别指向 `https://target.example.com/` 与 `https://collapsed.example.com/`），且**不**转为 `[data-testid="bracketed-source-link"]`。 |
| `TC-BU-11` | 双反引号行内代码内嵌单反引号不误伤 | `` ``foo ` [https://example.com/a]`` `` | 不触发转换，不产生 `[data-testid="bracketed-source-link"]`；`<code>` 内原样保留 ``foo ` [https://example.com/a]``。 |
| `TC-BU-12` | 英文句末标点紧贴不吞入 URL | `See the announcement [https://example.com/a].` | 渲染出 1 个 `[data-testid="bracketed-source-link"]`，`href` 为 `https://example.com/a`（不含末尾 `.`），正文中句末 `.` 完整保留。 |
| `TC-BU-13` | 表格单元格含 `|` 不破坏列结构 | Markdown 表格行 `\| 项目 \| [https://example.com/a \| 备注 \|` 与正常行 `\| 估值 \| [https://example.com/b] \|` | 含 `|` 的非闭合/跨列片段不触发误匹配，表格列数（`td` 数量）保持完整不被破坏；正常单元格中的 `[https://example.com/b]` 仍正常渲染为 pill。 |
