<script setup lang="ts">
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
import { type VNode, computed, defineComponent, h, onBeforeUnmount, useId } from "vue";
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

function citation(token: string) {
  const source = sourcesById.value.get(token);
  if (source) {
    return h(CitationReference, {
      source,
      testId: `citation-badge-${source.n}`,
      onSelect: () => emit("selectCitation", source),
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

function textWithCitations(text: string) {
  const children = [];
  let offset = 0;
  for (const match of text.matchAll(/\[([^\[\]]+)\]/g)) {
    const tokens = (match[1] ?? "")
      .split(/[,;]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      !tokens.length ||
      !tokens.every((token) => sourcesById.value.has(token) || missing.value.has(token))
    )
      continue;
    children.push(text.slice(offset, match.index), ...Array.from(new Set(tokens), citation));
    offset = match.index + match[0].length;
  }
  children.push(text.slice(offset));
  return children;
}

const Text = defineComponent({
  props: { node: { type: Object as () => { content: string }, required: true } },
  setup: (p) => () => h("span", textWithCitations(p.node.content)),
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
      child.props?.["data-missing-citation"]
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
onBeforeUnmount(() => removeCustomComponents(customId));
</script>

<template>
  <article data-testid="report-body" class="research-markdown min-w-0">
    <MarkdownRender :content="content" :final="final" :custom-id="customId" :is-dark="isDark"
      :custom-markdown-it="configureMarkdown" :parse-options="parseOptions" html-policy="escape"
      :render-code-blocks-as-pre="true" :show-tooltips="false" :fade="false" :typewriter="false"
      :batch-rendering="false" :defer-nodes-until-visible="false" :node-virtual="false" />
  </article>
</template>

<style scoped>
.research-markdown { line-height: 1.8; overflow-wrap: anywhere; font-size: 14px; }
.research-markdown :deep(h1), .research-markdown :deep(h2), .research-markdown :deep(h3) { color: hsl(var(--foreground)); font-family: var(--font-heading); letter-spacing: -.025em; }
.research-markdown :deep(h1) { font-size: clamp(1.45rem, 3vw, 2rem); }
.research-markdown :deep(h2) { border-bottom: 1px solid hsl(var(--border)); padding-bottom: .4rem; }
.research-markdown :deep(a) { color: hsl(var(--primary)); text-decoration: underline; }
.research-markdown :deep(pre), .research-markdown :deep(.table-wrapper), .research-markdown :deep(.table-container), .research-markdown :deep(.table-node-wrapper) { max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; border-radius: .5rem; }
.research-markdown :deep(table) { font-variant-numeric: tabular-nums; min-width: max-content; table-layout: auto; width: 100%; }
.research-markdown :deep(td), .research-markdown :deep(th) { padding: .55rem .75rem; border-color: hsl(var(--border)); }
.research-markdown :deep(tbody tr:nth-child(even)) { background: hsl(var(--muted) / .55); }
.research-markdown :deep(td[align="right"]), .research-markdown :deep(th[align="right"]) { text-align: right; }
.research-markdown :deep(blockquote) { border-color: hsl(var(--primary)); color: hsl(var(--muted-foreground)); }
.research-markdown :deep(.research-missing-citation) { color: hsl(var(--destructive)); font-size: .8em; }
</style>
