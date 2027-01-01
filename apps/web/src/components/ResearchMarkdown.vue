<script setup lang="ts">
import CitationGroup from "@/components/CitationGroup.vue";
import CitationReference from "@/components/CitationReference.vue";
import { useAppearance } from "@/composables/useAppearance";
import { sanitizeDisplayText, sanitizeHtmlFragment, sanitizeUrl } from "@/utils/export-report";
import type { CitationSource } from "@anchor/shared";
import MarkdownRender, {
  type LinkNodeProps,
  type ParsedNode,
  type CodeBlockNodeProps,
  type ImageNodeProps,
  type NodeRendererProps,
  setCustomComponents,
  removeCustomComponents,
} from "markstream-vue";
import {
  type VNode,
  computed,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import "markstream-vue/index.css";

const props = withDefaults(
  defineProps<{
    content: string;
    sources?: readonly CitationSource[];
    missingCitations?: readonly string[];
    final?: boolean;
  }>(),
  { sources: () => [], missingCitations: () => [], final: true },
);
const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();
const { isDark } = useAppearance();
const customId = `research-${useId()}`;
const sourcesById = computed(
  () => new Map(props.sources.map((source) => [source.evidenceId, source])),
);
const missing = computed(() => new Set(props.missingCitations));

const EVIDENCE_ID_PATTERN = /^ev_[0-9a-f]{8}$/;
const CJK_PUNCT_LEADING_SPACE_RE = /^[ \t]+(?=[。，；：！？、])/;
const BRACKETED_URL_RE =
  /(?<!!)\[\s*(https?:\/\/[^\s\[\]<>|]+)\s*\](?!\s*[\(:]|\[(?!(?:\s*https?:\/\/)))/gi;
const randomToken =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const bracketedUrlMarker = `__anchor_bracketed_url_${customId}_${randomToken}__`;
const escapedBracketedUrlMarker = bracketedUrlMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PILL_CJK_PUNCT_RE = new RegExp(
  `[ \\t]*(\\[[^\\[\\]]+\\]\\(<[^<>]+> "${escapedBracketedUrlMarker}"\\))[ \\t]*([。，；：！？、])`,
  "g",
);

function formatBracketedUrlLabel(safeUrl: string): string {
  const host = new URL(safeUrl).hostname.replace(/^www\./i, "").replace(/[\[\]]/g, "");
  return host || "外部来源";
}

function transformOutsideInlineCode(line: string, transform: (plain: string) => string): string {
  let result = "";
  let plainStart = 0;
  let i = 0;
  const unclosedLengths = new Set<number>();

  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let tickEnd = i;
    while (tickEnd < line.length && line[tickEnd] === "`") {
      tickEnd += 1;
    }
    const tickLen = tickEnd - i;

    if (unclosedLengths.has(tickLen)) {
      i = tickEnd;
      continue;
    }

    let scan = tickEnd;
    let closeEnd = -1;
    while (scan < line.length) {
      if (line[scan] !== "`") {
        scan += 1;
        continue;
      }
      let runEnd = scan;
      while (runEnd < line.length && line[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - scan === tickLen) {
        closeEnd = runEnd;
        break;
      }
      scan = runEnd;
    }

    if (closeEnd === -1) {
      unclosedLengths.add(tickLen);
      i = tickEnd;
      continue;
    }

    result += transform(line.slice(plainStart, i));
    result += line.slice(i, closeEnd);
    i = closeEnd;
    plainStart = closeEnd;
  }

  if (plainStart < line.length) {
    result += transform(line.slice(plainStart));
  }
  return result;
}

function normalizeMarkdownCitations(raw: string): string {
  const lines = raw.split(/\r?\n/);
  let fence: { char: "`" | "~"; len: number } | null = null;
  return lines
    .map((line) => {
      if (fence) {
        const closeRe = new RegExp(`^\\s{0,3}${fence.char}{${fence.len},}\\s*$`);
        if (closeRe.test(line)) {
          fence = null;
        }
        return line;
      }
      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (openMatch?.[1]) {
        const marker = openMatch[1];
        const info = openMatch[2] ?? "";
        if (marker[0] === "~" || !info.includes("`")) {
          fence = { char: marker[0] as "`" | "~", len: marker.length };
          return line;
        }
      }
      // Preserve inline code spans while normalizing angle-bracketed <ev_...> tags,
      // bracketed bare URLs, and stray CJK punctuation spaces.
      return transformOutsideInlineCode(line, (segment) =>
        segment
          .replace(/<\s*(ev_[0-9a-f]{8})\s*>/gi, "[$1]")
          .replace(BRACKETED_URL_RE, (match, rawUrl: string) => {
            const safeUrl = sanitizeUrl(rawUrl);
            if (!safeUrl) return match;
            const label = formatBracketedUrlLabel(safeUrl);
            return `[${label}](<${safeUrl}> "${bracketedUrlMarker}")`;
          })
          .replace(PILL_CJK_PUNCT_RE, "$1$2")
          .replace(/(\[(?:\s*ev_[0-9a-f]{8}\s*[,;]?)+\])[ \t]+([。，；：！？、])/gi, "$1$2")
          .replace(/[ \t]+(\[(?:\s*ev_[0-9a-f]{8}\s*[,;]?)+\])([。，；：！？、])/gi, "$1$2")
          .replace(/[ \t]+([。，；：！？、])/g, "$1"),
      );
    })
    .join("\n");
}

const normalizedContent = computed(() => normalizeMarkdownCitations(props.content));

function citation(token: string) {
  const source = sourcesById.value.get(token);
  if (source) {
    return h(CitationReference, {
      source,
      testId: `citation-badge-${source.n}`,
      onSelect: () => emit("selectCitation", source),
    });
  }
  if (!props.final) {
    return h("span", {
      class:
        "mx-0.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-primary/45 align-middle",
      "data-testid": `streaming-pending-citation-${token}`,
      "data-pending-citation": token,
      title: "正在核验参考来源",
      "aria-hidden": "true",
    });
  }
  return h(
    "span",
    {
      role: "alert",
      class: "research-missing-citation",
      "data-testid": `inline-missing-citation-${token}`,
      "data-missing-citation": token,
    },
    `[未核验引用: ${token}]`,
  );
}

function textWithCitations(text: string): RenderedNode[] {
  const children: RenderedNode[] = [];
  const cluster: CitationSource[] = [];
  const seenInCluster = new Set<string>();
  let offset = 0;

  function flushCluster(): void {
    if (cluster.length === 0) return;
    if (cluster.length >= 4) {
      children.push(
        h(CitationGroup, {
          sources: [...cluster],
          testIdPrefix: "citation-badge",
          onSelect: (source: CitationSource) => emit("selectCitation", source),
        }),
      );
    } else {
      for (const source of cluster) {
        children.push(
          h(CitationReference, {
            source,
            testId: `citation-badge-${source.n}`,
            onSelect: () => emit("selectCitation", source),
          }),
        );
      }
    }
    cluster.length = 0;
    seenInCluster.clear();
  }

  for (const match of text.matchAll(/\[([^\[\]]+)\]|<\s*(ev_[0-9a-f]{8})\s*>/gi)) {
    const rawTokens = match[1] ?? match[2] ?? "";
    const tokens = rawTokens
      .split(/[,;]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      !tokens.length ||
      !tokens.every(
        (token) =>
          sourcesById.value.has(token) ||
          missing.value.has(token) ||
          (!props.final && EVIDENCE_ID_PATTERN.test(token)),
      )
    )
      continue;
    let before = text.slice(offset, match.index);
    const afterStart = match.index + match[0].length;
    const afterPeek = text.slice(afterStart);
    if (offset > 0) {
      before = before.replace(CJK_PUNCT_LEADING_SPACE_RE, "");
    }
    if (/^[ \t]*[。，；：！？、]/.test(afterPeek)) {
      before = before.replace(/[ \t]+$/, "");
    }

    let pendingSpace = "";
    if (cluster.length > 0) {
      if (/^[ \t]*$/.test(before)) {
        pendingSpace = before;
      } else {
        flushCluster();
        if (before) children.push(before);
      }
    } else if (before) {
      children.push(before);
    }

    const seenNonResolvedInMatch = new Set<string>();
    for (const token of tokens) {
      const source = sourcesById.value.get(token);
      if (source) {
        pendingSpace = "";
        if (!seenInCluster.has(source.evidenceId)) {
          seenInCluster.add(source.evidenceId);
          cluster.push(source);
        }
      } else {
        flushCluster();
        if (pendingSpace) {
          children.push(pendingSpace);
          pendingSpace = "";
        }
        if (!seenNonResolvedInMatch.has(token)) {
          seenNonResolvedInMatch.add(token);
          children.push(citation(token));
        }
      }
    }
    offset = afterStart;
  }

  flushCluster();
  let tail = text.slice(offset);
  if (offset > 0) {
    tail = tail.replace(CJK_PUNCT_LEADING_SPACE_RE, "");
  }
  if (tail) children.push(tail);
  return children;
}

const Text = defineComponent({
  props: {
    node: {
      type: Object as () => { type?: string; content?: string; code?: string },
      required: true,
    },
  },
  setup: (p) => () => {
    if (p.node.type === "code_block") {
      return h("pre", [h("code", p.node.code ?? "")]);
    }
    return h("span", textWithCitations(p.node.content ?? ""));
  },
});
const Reference = defineComponent({
  props: { node: { type: Object as () => { raw: string }, required: true } },
  setup: (p) => () => h("span", textWithCitations(p.node.raw)),
});
type RenderedNode = VNode | string;
type ResearchLink = Omit<LinkNodeProps["node"], "children"> & { children: ParsedNode[] };
interface LinkPart {
  independent: boolean;
  children: RenderedNode[];
}

// Split at citation controls, even inside formatted spans, and at nested links.
function splitLinkParts(children: RenderedNode[]): LinkPart[] {
  const parts: LinkPart[] = [];
  for (const child of children) {
    let childParts: LinkPart[];
    if (typeof child === "string") {
      if (!child) continue;
      childParts = [{ independent: false, children: [child] }];
    } else if (
      child.type === "a" ||
      child.type === "button" ||
      child.type === CitationReference ||
      child.type === CitationGroup ||
      child.props?.["data-missing-citation"] ||
      child.props?.["data-pending-citation"]
    ) {
      childParts = [{ independent: true, children: [child] }];
    } else if (
      typeof child.type === "string" &&
      Array.isArray(child.children) &&
      child.children.length
    ) {
      const tag = child.type;
      childParts = splitLinkParts(child.children as RenderedNode[]).map((part) => ({
        independent: part.independent,
        children: [h(tag, child.props, part.children)],
      }));
    } else {
      childParts = [{ independent: false, children: [child] }];
    }
    for (const part of childParts) {
      const previous = parts.at(-1);
      if (previous?.independent === part.independent) previous.children.push(...part.children);
      else parts.push(part);
    }
  }
  return parts;
}

function linkWithCitations(children: RenderedNode[], url: string | null, title?: string | null) {
  const href = sanitizeUrl(url);
  if (!href) return h("span", children);
  return h(
    "span",
    splitLinkParts(children).flatMap((part) =>
      part.independent
        ? part.children
        : [h("a", { href, target: "_blank", rel: "noopener noreferrer", title }, part.children)],
    ),
  );
}

function renderImage(node: ImageNodeProps["node"]) {
  const src = sanitizeUrl(node.src);
  return src
    ? h("img", { src, alt: node.alt, loading: "lazy", referrerpolicy: "no-referrer" })
    : h("span", node.alt);
}

const inlineTags = new Map([
  ["strong", "strong"],
  ["emphasis", "em"],
  ["strikethrough", "s"],
  ["highlight", "mark"],
  ["insert", "ins"],
  ["subscript", "sub"],
  ["superscript", "sup"],
]);

function renderLinkChild(node: ParsedNode): RenderedNode[] {
  switch (node.type) {
    case "text":
      return textWithCitations((node as { content: string }).content);
    case "reference":
      return textWithCitations(node.raw);
    case "inline_code":
      return [h("code", node.code ?? "")];
    case "image":
      return [renderImage(node as ImageNodeProps["node"])];
    case "link":
      return [renderLink(node as ResearchLink)];
    case "html_inline":
    case "html_block":
      return safeHtml((node as { content: string }).content);
    case "hardbreak":
      return [h("br")];
  }
  const tag = inlineTags.get(node.type);
  if (tag && "children" in node && Array.isArray(node.children)) {
    return [h(tag, node.children.flatMap(renderLinkChild))];
  }
  return [node.raw];
}

function renderLink(node: ResearchLink): VNode {
  if (node.markup === "html") return h("span", safeHtml(node.raw));
  if (node.title === bracketedUrlMarker) {
    const safeHref = sanitizeUrl(node.href);
    if (!safeHref) return h("span", node.children.flatMap(renderLinkChild));
    const label = formatBracketedUrlLabel(safeHref);
    return h(
      "a",
      {
        href: safeHref,
        target: "_blank",
        rel: "noopener noreferrer",
        title: safeHref,
        "aria-label": `打开外部来源 ${label}`,
        class: "research-source-pill",
        "data-testid": "bracketed-source-link",
        "data-bracketed-source-link": "",
      },
      [h("span", { class: "research-source-pill-label" }, label)],
    );
  }
  return linkWithCitations(
    node.children.flatMap(renderLinkChild),
    node.href,
    node.title ? sanitizeDisplayText(node.title) : null,
  );
}

const SafeLink = defineComponent({
  props: { node: { type: Object as () => ResearchLink, required: true } },
  setup: (p) => () => renderLink(p.node),
});
const SafeImage = defineComponent({
  props: { node: { type: Object as () => ImageNodeProps["node"], required: true } },
  setup: (p) => () => renderImage(p.node),
});
// Apply the same absolute HTTP(S) policy at parse time and at the rendering boundary.
const validateLink = (url: string) => sanitizeUrl(url) !== null;
const configureMarkdown: NonNullable<NodeRendererProps["customMarkdownIt"]> = (md) =>
  md.set({ validateLink });
const parseOptions: NodeRendererProps["parseOptions"] = { validateLink };

// Reuse the export sanitizer's allowlist and construct Vue nodes from inert HTML.
function renderHtmlNode(node: Node, literal = false): (VNode | string)[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    return literal ? [text] : textWithCitations(text);
  }
  if (!(node instanceof Element)) return [];
  const tag = node.tagName.toLowerCase();
  if (tag === "a") {
    const children = Array.from(node.childNodes).flatMap((child) => renderHtmlNode(child, literal));
    return [
      linkWithCitations(
        children,
        literal ? null : node.getAttribute("href"),
        node.getAttribute("title"),
      ),
    ];
  }
  const attrs = Object.fromEntries(
    Array.from(node.attributes)
      .filter((attr) => attr.name !== "class")
      .map((attr) => [attr.name, attr.value]),
  );
  if (tag === "img") {
    if (!attrs.src) return [attrs.alt ?? ""];
    attrs.loading = "lazy";
    attrs.referrerpolicy = "no-referrer";
  }
  const children = Array.from(node.childNodes).flatMap((child) =>
    renderHtmlNode(child, literal || tag === "pre" || tag === "code"),
  );
  return [h(tag, attrs, children)];
}
function safeHtml(content: string) {
  const template = document.createElement("template");
  template.innerHTML = sanitizeHtmlFragment(content);
  return Array.from(template.content.childNodes).flatMap((node) => renderHtmlNode(node));
}
const SafeHtmlBlock = defineComponent({
  props: { node: { type: Object as () => { content: string }, required: true } },
  setup: (p) => () => h("div", safeHtml(p.node.content)),
});
const SafeHtmlInline = defineComponent({
  props: { node: { type: Object as () => { content: string }, required: true } },
  setup: (p) => () => h("span", safeHtml(p.node.content)),
});
const SafeCodeBlock = defineComponent({
  props: { node: { type: Object as () => CodeBlockNodeProps["node"], required: true } },
  setup: (p) => () => h("pre", [h("code", p.node.code)]),
});
setCustomComponents(customId, {
  text: Text,
  reference: Reference,
  link: SafeLink,
  image: SafeImage,
  html_block: SafeHtmlBlock,
  html_inline: SafeHtmlInline,
  code_block: SafeCodeBlock,
});
const articleRef = ref<HTMLElement | null>(null);

const PLACEHOLDER_CELL_RE = /^(?:—|–|-|--|---|n\/?a|暂无)$/i;
const CURRENCY_PREFIX =
  "(?:(?:US|HK|CN|JP|NT|S|A|C)?[$¥￥]|€|£|(?:USD|HKD|CNY|RMB|USDT|EUR|GBP|JPY)\\s*)";
const NUMERIC_SUFFIX =
  "(?:\\s*(?:%|％|bps?|×|x|倍|(?:万亿|亿|万|千)(?:美元|港元|元|股)?|(?:美元|港元|元|股)|[TBMK](?:\\s*(?:USD|HKD|CNY|RMB|USDT))?|USD|HKD|CNY|RMB|USDT|EUR|GBP|JPY))";
const NUMERIC_BODY = `[+\\-\u2212]?\\s*${CURRENCY_PREFIX}?\\s*[+\\-\u2212]?\\s*(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?${NUMERIC_SUFFIX}?`;
const NUMERIC_CELL_RE = new RegExp(`^(?:\\(\\s*${NUMERIC_BODY}\\s*\\)|${NUMERIC_BODY})$`, "i");
const RESIDUAL_CITATION_RE = /\[(?:\d+|ev_[0-9a-f]{8}(?:\s*[,;]\s*ev_[0-9a-f]{8})*)\]/gi;

function isNumericTableCell(rawText: string): "numeric" | "placeholder" | "text" {
  const cleaned = rawText.replace(RESIDUAL_CITATION_RE, "").trim();
  if (!cleaned || PLACEHOLDER_CELL_RE.test(cleaned)) {
    return "placeholder";
  }
  return NUMERIC_CELL_RE.test(cleaned) ? "numeric" : "text";
}

function extractCleanCellText(cell: HTMLElement): string {
  const clone = cell.cloneNode(true) as HTMLElement;
  for (const el of clone.querySelectorAll(
    'button, sup, [data-citation-group], [data-testid^="citation-badge-"], [data-missing-citation], [data-pending-citation], [data-bracketed-source-link]',
  )) {
    el.remove();
  }
  return (clone.textContent ?? "").replace(RESIDUAL_CITATION_RE, "").trim();
}

function hasExplicitLeftOrCenterAlign(cell: HTMLElement): boolean {
  const alignAttr = cell.getAttribute("align")?.trim().toLowerCase();
  if (alignAttr === "left" || alignAttr === "center") return true;
  const styleAlign = cell.style.textAlign.trim().toLowerCase();
  if (styleAlign === "left" || styleAlign === "center") return true;
  return cell.classList.contains("text-center");
}

function annotateNumericTableColumns(): void {
  const root = articleRef.value;
  if (!root) return;

  for (const table of root.querySelectorAll("table")) {
    for (const el of table.querySelectorAll("th[data-numeric-col], td[data-numeric-col]")) {
      el.removeAttribute("data-numeric-col");
    }

    const headRows = Array.from(table.querySelectorAll("thead tr"));
    const lastHeadRow = headRows.at(-1);
    const rawHeaderCells = lastHeadRow
      ? Array.from(lastHeadRow.children).filter(
          (el): el is HTMLTableCellElement => el.tagName === "TH" || el.tagName === "TD",
        )
      : [];
    const headerCells = rawHeaderCells.some((cell) => cell.colSpan > 1) ? [] : rawHeaderCells;

    const bodyRows = Array.from(table.querySelectorAll("tbody tr"))
      .map((row) =>
        Array.from(row.children).filter(
          (el): el is HTMLTableCellElement => el.tagName === "TD" || el.tagName === "TH",
        ),
      )
      .filter((cells) => cells.length > 0 && !cells.some((cell) => cell.colSpan > 1));

    const colCount = Math.max(headerCells.length, ...bodyRows.map((cells) => cells.length), 0);
    for (let colIdx = 0; colIdx < colCount; colIdx++) {
      const headerCell = headerCells[colIdx];
      const colCells = bodyRows
        .map((cells) => cells[colIdx])
        .filter((cell): cell is HTMLTableCellElement => cell !== undefined);
      if (colCells.length === 0) continue;

      if (
        (headerCell && hasExplicitLeftOrCenterAlign(headerCell)) ||
        colCells.some((cell) => hasExplicitLeftOrCenterAlign(cell))
      ) {
        continue;
      }

      let numericCount = 0;
      let hasText = false;
      for (const cell of colCells) {
        const kind = isNumericTableCell(extractCleanCellText(cell));
        if (kind === "text") {
          hasText = true;
          break;
        }
        if (kind === "numeric") {
          numericCount += 1;
        }
      }

      if (!hasText && numericCount >= 1) {
        headerCell?.setAttribute("data-numeric-col", "true");
        for (const cell of colCells) {
          cell.setAttribute("data-numeric-col", "true");
        }
      }
    }
  }
}

onMounted(() => {
  void nextTick(annotateNumericTableColumns);
});

watch(
  [normalizedContent, () => props.final, () => props.sources, () => props.missingCitations],
  () => {
    void nextTick(annotateNumericTableColumns);
  },
  { flush: "post" },
);

onBeforeUnmount(() => removeCustomComponents(customId));
</script>

<template>
  <article ref="articleRef" data-testid="report-body" class="research-markdown min-w-0">
    <MarkdownRender :content="normalizedContent" :final="final" :custom-id="customId" :is-dark="isDark"
      :custom-markdown-it="configureMarkdown" :parse-options="parseOptions" html-policy="escape"
      :render-code-blocks-as-pre="true" :show-tooltips="false" :fade="false" :typewriter="false"
      :batch-rendering="false" :defer-nodes-until-visible="false" :node-virtual="false" />
  </article>
</template>

<style scoped>
.research-markdown {
  line-height: 1.78;
  overflow-wrap: anywhere;
  font-size: 14.5px;
  color: hsl(var(--foreground) / 0.92);
}
.research-markdown :deep(p),
.research-markdown :deep(ul),
.research-markdown :deep(ol),
.research-markdown :deep(blockquote) {
  max-width: 74ch;
}
.research-markdown :deep(p) {
  margin-top: 0.65rem;
  margin-bottom: 0.65rem;
}
.research-markdown :deep(ul),
.research-markdown :deep(ol) {
  margin-top: 0.5rem;
  margin-bottom: 0.75rem;
  padding-left: 1.25rem;
}
.research-markdown :deep(li + li) {
  margin-top: 0.25rem;
}
.research-markdown :deep(h1),
.research-markdown :deep(h2),
.research-markdown :deep(h3) {
  color: hsl(var(--foreground));
  font-family: var(--font-heading);
  letter-spacing: -0.025em;
  font-weight: 600;
}
.research-markdown :deep(h1) {
  font-size: clamp(1.35rem, 2.5vw, 1.75rem);
  margin-top: 1.5rem;
  margin-bottom: 0.75rem;
}
.research-markdown :deep(h2) {
  font-size: 1.15rem;
  margin-top: 1.85rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid hsl(var(--border) / 0.75);
  padding-bottom: 0.4rem;
}
.research-markdown :deep(h3) {
  font-size: 1rem;
  margin-top: 1.35rem;
  margin-bottom: 0.5rem;
}
.research-markdown :deep(a) {
  color: hsl(var(--primary));
  text-decoration: underline;
  text-underline-offset: 2px;
}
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
.research-markdown :deep(pre),
.research-markdown :deep(.table-wrapper),
.research-markdown :deep(.table-container),
.research-markdown :deep(.table-node-wrapper) {
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  border-radius: 0.5rem;
  border: 1px solid hsl(var(--border) / 0.65);
  margin: 0.9rem 0;
}
.research-markdown :deep([aria-label*="Resize"]),
.research-markdown :deep([class*="resize-handle"]),
.research-markdown :deep([class*="col-resizer"]) {
  display: none !important;
}
.research-markdown :deep(table),
.research-markdown :deep(.table-node) {
  font-variant-numeric: tabular-nums;
  width: 100%;
  margin: 0 !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  border-collapse: collapse;
  font-size: 12.5px;
  line-height: 1.5;
  table-layout: auto;
}
.research-markdown :deep(thead tr) {
  background: hsl(var(--muted) / 0.55);
}
.research-markdown :deep(th) {
  padding: 0.5rem 0.65rem !important;
  font-weight: 600;
  font-size: 11px;
  text-align: left;
  color: hsl(var(--muted-foreground));
  border-bottom: 1px solid hsl(var(--border));
  border-left: 0 !important;
  border-right: 0 !important;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.research-markdown :deep(td) {
  padding: 0.5rem 0.65rem !important;
  border-bottom: 1px solid hsl(var(--border) / 0.45);
  border-left: 0 !important;
  border-right: 0 !important;
  vertical-align: top;
  white-space: normal;
  word-break: break-word;
  min-width: 72px;
  max-width: 280px;
  font-variant-numeric: tabular-nums;
}
.research-markdown :deep(tbody tr:nth-child(even)) {
  background: hsl(var(--muted) / 0.3);
}
.research-markdown :deep(tbody tr:hover) {
  background: hsl(var(--muted) / 0.45);
}
.research-markdown :deep(td[align="right"]),
.research-markdown :deep(th[align="right"]) {
  text-align: right;
}
.research-markdown :deep(th[data-numeric-col="true"]),
.research-markdown :deep(td[data-numeric-col="true"]) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.research-markdown :deep(blockquote) {
  border-left: 2.5px solid hsl(var(--primary) / 0.45);
  padding-left: 0.95rem;
  margin: 0.9rem 0;
  color: hsl(var(--muted-foreground));
}
.research-markdown :deep(.research-missing-citation) {
  color: hsl(var(--destructive));
  font-size: 0.8em;
}
</style>
