# Markdown 方括号裸 URL 渲染美化 — 轻量设计 (`01-design.md`)

- **Feature Slug**: `markdown-bracketed-url`
- **目标仓库**: `Anchor`（`apps/web`）
- **关联文档**: [02-test-cases.md](./02-test-cases.md) · [03-tasks.md](./03-tasks.md)

---

## 1. 背景与排雷结论

### 问题现状
当模型在研报正文中直接输出方括号包裹的裸 URL（无 `ev_` 编号），例如：
```markdown
Anthropic 宣布启动 IPO 定价 [https://www.anthropic.com/news/anthropic-prices-initial-public-offering]。
```
由于 `markstream-vue` 底层 `markdown-it` 开启了 `linkify`，会把上述片段拆成三个同级 AST 节点：
1. `text`: `"Anthropic 宣布启动 IPO 定价 ["`
2. `link`: `{ href: "https://...", children: [{ text: "https://..." }] }`
3. `text`: `"]。"`

最终页面渲染出外层方括号 + 极长裸 URL 链接，打断阅读且显得像“语法未解析”。

### 影响面排查
| 文件 | 现状与处理策略 |
|---|---|
| `apps/web/src/components/ResearchMarkdown.vue` | **核心改动文件**。所有交互研报展示面（`ReportReader.vue`、`ConversationTurn.vue`、`CitationDrawer.vue`）均复用此组件。 |
| `apps/web/src/components/CitationReference.vue` | **不改动**。用于已核验的 `ev_xxxxxxxx` 证据角标，与未入库的裸外链 pill 在视觉上明确区分。 |
| `apps/web/src/utils/export-report.ts` | **不改动**。Markdown 导出需保留完整原始 URL 供归档；离线 HTML 导出暂保持现状以控制改动范围。仅复用其 `sanitizeUrl`。 |

---

## 2. 技术方案（KISS 最小改动）

全部逻辑收敛在 `apps/web/src/components/ResearchMarkdown.vue` 单文件内，不引入任何新依赖。

### 2.1 运行时不可预测哨兵（防伪造）
在组件 `setup` 中为每个实例生成不可预测的运行时哨兵（不暴露固定字面量，防止恶意 Markdown 伪造 `title` 冒充外链 pill）：
```ts
const randomToken =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const bracketedUrlMarker = `__anchor_bracketed_url_${customId}_${randomToken}__`;
```

### 2.2 预处理层：`normalizeMarkdownCitations(raw)`
由于 `markdown-it` 的 `linkify` 在 AST 生成阶段已将 `[`、`url`、`]` 拆散，在 `normalizeMarkdownCitations` 中、Markdown 解析前，将合法的方括号裸 URL 转换为带运行时哨兵 `title` 的标准 CommonMark 链接：

1. **CommonMark 围栏代码块保护**：
   - 开启围栏匹配 `/^\s{0,3}(`{3,}|~{3,})/`（记录围栏字符 `` ` `` / `~` 及长度 `len`；按 CommonMark 规则，反引号围栏的 info string 不能含反引号）。
   - 闭合围栏仅匹配同字符、长度 `>= len` 且行尾仅含空白的行（`/^\s{0,3}<char>{len,}\s*$/`）。
   - 围栏内所有行原样返回。

2. **CommonMark 线性 `O(n)` 行内代码扫描器**：
   - 新增辅助函数 `transformOutsideInlineCode(line: string, transform: (plain: string) => string): string`，替代原先的正则 `split`：
     - 从左到右扫描，遇到连续 `k` 个反引号时，先将前置普通文本交给 `transform`；
     - 向后查找**恰好**长度为 `k` 的闭合反引号串（不匹配 `k-1` 或 `k+1`）；
     - 若找到，整段行内代码原样保留（正确保护 `` ``foo ` [https://example.com/a]`` `` 等嵌套单反引号写法）；
     - 若未找到，将该 `k` 记录至 `unclosedLengths: Set<number>`（保证最坏情况仍为线性 `O(n)`），原样输出这 `k` 个反引号并继续扫描。

3. **精准匹配与安全校验**：
   - 匹配正则（同时排除表格分隔符 `|`）：
     ```ts
     const BRACKETED_URL_RE =
       /(?<!!)\[\s*(https?:\/\/[^\s\[\]<>|]+)\s*\](?!\s*[\(:]|\[(?!(?:\s*https?:\/\/)))/gi;
     ```
   - 负向后瞻 `(?<!!)`：跳过图片语法 `![https://...]`。
   - 负向前瞻 `(?!\s*[\(:]|\[(?!(?:\s*https?:\/\/)))`：
     - 跳过标准链接 `[https://a.com](https://b.com)` 与引用定义 `[https://a.com]: https://...`；
     - 跳过参考链接 `[https://a.com][ref]` 与折叠参考链接 `[https://a.com][]`；
     - **保留**相邻括号裸 URL `[https://a.com][https://b.com]`（两个均被转换）。
   - URL 字符类排除 `|`，避免在 Markdown 表格单元格内跨列误吞管道符。
   - 英文句末标点紧贴 `[https://example.com/a].` 时，`]` 明确闭合 URL，句号保留在正文外。
   - **不**匹配无括号裸 URL（`https://example.com`）、`[ev_xxxxxxxx]`、非 `http(s)` 协议（如 `[javascript:alert(1)]`、`[data:...]`）。
   - 替换回调中调用 `sanitizeUrl(rawUrl)`（来自 `@/utils/export-report`）：
     - 若返回 `null`（畸形 URL、含控制字符等），直接返回原文 `match`，不做转换。
     - 提取展示域名：
       ```ts
       function formatBracketedUrlLabel(safeUrl: string): string {
         const host = new URL(safeUrl).hostname.replace(/^www\./i, "").replace(/[\[\]]/g, "");
         return host || "外部来源";
       }
       ```
     - 输出 CommonMark 尖括号目标写法（天然兼容含 `(` `)` 的维基百科等 URL）：
       ```ts
       `[${label}](<${safeUrl}> "${bracketedUrlMarker}")`
       ```

4. **中英文标点间距处理**：
   - 先执行 `[https://...]` 转换，再统一清理中文标点前多余空格：
     - 若转换后的外部来源 pill 紧跟中文标点（`[。，；：！？、]`），同时去掉其前后的 `[ \t]+`（与 `[ev_xxxx]` 规则保持一致），避免出现 `定价 [pill] 。` 的松散间距。
     - 句中非标点前保留自然空格（如 `定价 [pill] 并宣布`）。

### 2.3 渲染层：`SafeLink` / `renderLink`
在 `renderLink(node: ResearchLink)` 中，**保持 `if (node.markup === "html")` 校验在前**，紧随其后拦截 `node.title === bracketedUrlMarker`：
- 再次通过 `sanitizeUrl(node.href)` 做渲染边界二次校验；若为 `null` 则退化为纯文本 `<span>`。
- **强制**通过 `formatBracketedUrlLabel(safeHref)` 从 `safeHref` 重算展示域名，**完全忽略 `node.children`**，彻底杜绝链接文本与真实目标域名不一致的欺骗风险。
- 渲染紧凑外链 pill `<a>`：
  - `href`: `safeHref`
  - `target`: `"_blank"`
  - `rel`: `"noopener noreferrer"`
  - `title`: `safeHref`（原生 hover tooltip 展示完整 URL，零额外组件开销）
  - `aria-label`: `` `打开外部来源 ${label}` ``
  - `class`: `"research-source-pill"`
  - `data-testid`: `"bracketed-source-link"`
  - `data-bracketed-source-link`: `""`
  - 子节点：`<span class="research-source-pill-label">{label}</span>`（纯域名文本，Vue 自动转义，无 `v-html`）

### 2.4 样式与主题适配（`<style scoped>`）
采用语义化 CSS 变量（`hsl(var(--...))`），自动适配浅色与深色主题，且与已核验的 `CitationReference`（`primary` 蓝色方角标 `[1]`）在视觉上清晰区分（避免将未入库外链误认为冻结证据）：

```css
.research-markdown :deep(a.research-source-pill) {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  vertical-align: -0.15em;
  max-width: 14rem;
  margin-left: 0.15rem;
  margin-right: 0.1rem;
  padding: 0.05rem 0.4rem;
  border-radius: 9999px;
  border: 1px solid hsl(var(--border) / 0.85);
  background: hsl(var(--muted) / 0.55);
  color: hsl(var(--muted-foreground));
  font-size: 0.78em;
  line-height: 1.35;
  text-decoration: none;
  transition: border-color 150ms ease, background-color 150ms ease, color 150ms ease;
}
.research-markdown :deep(a.research-source-pill:hover) {
  border-color: hsl(var(--primary) / 0.45);
  background: hsl(var(--primary) / 0.1);
  color: hsl(var(--primary));
}
.research-markdown :deep(a.research-source-pill:focus-visible) {
  outline: 2px solid hsl(var(--ring));
  outline-offset: 1px;
}
.research-markdown :deep(.research-source-pill-label) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.research-markdown :deep(a.research-source-pill::after) {
  content: "↗";
  font-size: 0.85em;
  opacity: 0.7;
  flex-shrink: 0;
}
```
> 注：外链箭头 `↗` 放在 `::after` 伪元素中，不污染 DOM `textContent` 与复制粘贴文本；`vertical-align: -0.15em` 避免在中文段落中相对文字基线上浮。

### 2.5 表格数值列检测兼容
在 `extractCleanCellText(cell)` 的移除选择器中追加 `[data-bracketed-source-link]`，确保表格单元格出现 `$380B [https://www.anthropic.com/...]` 时仍被正确识别为数值列并右对齐。

---

## 3. 安全与边界核对清单

| 风险 / 边界 | 保障措施 |
|---|---|
| XSS / 危险协议（`javascript:` / `data:` / `vbscript:`） | 正则仅放行 `https?://`；预处理与渲染边界双重 `sanitizeUrl` 校验；`validateLink` 解析期拦截；纯文本 VNode 渲染。 |
| 哨兵伪造 / 域名欺骗 | 运行时 `crypto.randomUUID()` 随机哨兵无法预测；`renderLink` 在 `markup === "html"` 检查后才拦截，且强制从 `safeHref` 重算域名、忽略 `node.children`。 |
| 含括号 URL（如 Wikipedia） | 预处理输出 `<safeUrl>` 尖括号目标语法，符合 CommonMark 规范。 |
| 围栏代码块（```` ``` ```` / `~~~`）与多反引号行内代码 | CommonMark 围栏状态机 + 线性 `O(n)` 反引号长度配对扫描器，完全不误伤。 |
| 已有 `[ev_xxxxxxxx]` 与多引用折叠 | 正则不匹配 `ev_`，现有 `textWithCitations` / `CitationGroup` 零影响。 |
| 标准链接 / 参考链接 / 图片 | 负向后瞻 `(?<!!)` 与负向前瞻 `(?!\s*[\(:]|\[(?!(?:\s*https?:\/\/)))` 严格避让 `![...]`、`[...](...)`、`[...]:`、`[url][ref]`、`[url][]`。 |
| 表格单元格 `|` 与英文句末 `.` | 字符类排除 `|` 不破坏表格列结构；`]` 界定 URL 终点不吞入紧随的 `.`。 |
| 流式输出（`final: false`） | 闭合 `]` 未到达前不触发替换，到达后自动渲染为 pill，无半截破损 Markdown。 |
| 导出报告（`export-report.ts`） | 本次保持不变，原始 Markdown 完整 URL 不丢失。 |
