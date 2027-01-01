# Markdown 方括号裸 URL 渲染美化 — 研发拆单 (`03-tasks.md`)

- **Feature Slug**: `markdown-bracketed-url`
- **关联文档**: [01-design.md](./01-design.md) · [02-test-cases.md](./02-test-cases.md)
- **目标仓库**: `Anchor` (`/Users/oolong/workspace/fintech/Anchor`)
- **状态机**: `PENDING` → `CODING` → `REVIEW_R1` → `REVIEW_R2` → `DONE`

---

## 任务总览（Wave 1）

| Wave | Task ID | 目标仓库 | 任务名称 | 前置依赖 | 指派角色 | 文件范围 | 状态 |
|---|---|---|---|---|---|---|---|
| Wave 1 | `T1` | Anchor | `ResearchMarkdown.vue` 方括号裸 URL 兜底美化与单元测试 | 无 | `dev-lite` | `apps/web/src/components/ResearchMarkdown.vue`, `apps/web/test/research-markdown-bracketed-url.test.ts` | `DONE` |

---

## 任务详细规格与验收命令

### Wave 1

#### `T1`：`ResearchMarkdown.vue` 方括号裸 URL 兜底美化与单元测试
- **目标仓库**：`Anchor`
- **前置依赖**：无
- **指派角色**：`dev-lite`
- **实现要点**：
  1. 修改 `apps/web/src/components/ResearchMarkdown.vue`：
     - 在 `<script setup>` 生成实例级随机不可预测哨兵 `bracketedUrlMarker`（基于 `crypto.randomUUID()`，含无 `crypto` 环境降级）；
     - 在 `normalizeMarkdownCitations` 中按 CommonMark 规则实现围栏代码块保护（开启 `/^\s{0,3}(`{3,}|~{3,})/`，闭合匹配同字符至少同长度且行尾仅空白）与线性 `O(n)` 反引号长度配对行内代码扫描器 `transformOutsideInlineCode`；
     - 新增 `BRACKETED_URL_RE`（`/(?<!!)\[\s*(https?:\/\/[^\s\[\]<>|]+)\s*\](?!\s*[\(:]|\[(?!(?:\s*https?:\/\/)))/gi`）与 `formatBracketedUrlLabel`，仅将经 `sanitizeUrl` 校验的合法 `http(s)` 方括号裸 URL 重写为 `[domain](<safeUrl> "${bracketedUrlMarker}")`，并处理其紧跟中文标点时的前后空格；
     - 在 `renderLink` 中保持 `if (node.markup === "html")` 在前，紧随其后拦截 `node.title === bracketedUrlMarker`，二次经 `sanitizeUrl` 校验并**强制**从 `safeHref` 重算展示域名（忽略 `node.children`），渲染紧凑外链 pill `<a class="research-source-pill" data-testid="bracketed-source-link" data-bracketed-source-link="" target="_blank" rel="noopener noreferrer" :href="safeHref" :title="safeHref" :aria-label="...">`；
     - 在 `extractCleanCellText` 移除选择器中补充 `[data-bracketed-source-link]`；
     - 在 `<style scoped>` 中补充使用语义化 CSS 变量的 `.research-source-pill` 浅/深色主题样式（`vertical-align: -0.15em`）及 `::after` 外链箭头。
  2. 新增 `apps/web/test/research-markdown-bracketed-url.test.ts`，完整覆盖 `02-test-cases.md` 中的 `TC-BU-01` 至 `TC-BU-13`。
  3. 严禁修改 `CitationReference.vue` 与 `export-report.ts`，不引入新依赖。
- **验收命令**（在 `/Users/oolong/workspace/fintech/Anchor` 执行）：
  ```bash
  pnpm vitest run apps/web/test/research-markdown-bracketed-url.test.ts apps/web/test/research-foundation.test.ts apps/web/test/citation-group.test.ts apps/web/test/ux-wave3.test.ts apps/web/test/ux-craft-components.test.ts && pnpm --filter @anchor/web typecheck && pnpm lint
  ```
- **初始状态**：`PENDING`
