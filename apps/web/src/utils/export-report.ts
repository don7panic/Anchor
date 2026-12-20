import {
  type CitationSource,
  type EvidenceRecord,
  type ReportBundle,
  citationsOf,
  sourceLine,
} from "@anchor/shared";
import DOMPurify from "dompurify";
import { Marked } from "marked";

export interface ReportExportMeta {
  title?: string;
  ticker?: string | null;
  sessionId?: string;
  agentId?: string;
  generatedAt?: string;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const ALLOWED_HTML_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "del",
  "s",
  "b",
  "i",
  "u",
  "sub",
  "sup",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "span",
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "link",
  "meta",
  "base",
]);

const ALLOWED_ATTRS_BY_TAG: Record<string, ReadonlySet<string>> = {
  a: new Set(["href", "title", "target", "rel"]),
  img: new Set(["src", "alt", "title", "width", "height"]),
  th: new Set(["align", "colspan", "rowspan"]),
  td: new Set(["align", "colspan", "rowspan"]),
  code: new Set(["class"]),
  pre: new Set(["class"]),
};

const markedInstance = new Marked({
  gfm: true,
  breaks: false,
});

let cachedDomPurifyHealthy: boolean | null = null;

function isDomPurifyHealthy(): boolean {
  if (cachedDomPurifyHealthy !== null) {
    return cachedDomPurifyHealthy;
  }
  if (typeof window === "undefined" || !DOMPurify.isSupported) {
    cachedDomPurifyHealthy = false;
    return false;
  }
  try {
    const probe = DOMPurify.sanitize("<p>ok</p>", { ALLOWED_URI_REGEXP: /^https?:\/\//i });
    cachedDomPurifyHealthy = probe === "<p>ok</p>";
  } catch {
    cachedDomPurifyHealthy = false;
  }
  return cachedDomPurifyHealthy;
}

/**
 * Validates that a URL uses strictly `http:` or `https:`.
 * Rejects `javascript:`, `data:`, `vbscript:`, control chars, relative paths, and invalid URLs.
 */
export function sanitizeUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0 || hasControlChar(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Escapes HTML special characters for safe text interpolation.
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseInertFragment(html: string): DocumentFragment | null {
  if (typeof document === "undefined") {
    return null;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function stripMarkupToPlainText(text: string): string {
  const fragment = parseInertFragment(text);
  if (fragment) {
    for (const el of Array.from(
      fragment.querySelectorAll("script, style, iframe, svg, object, embed, math"),
    )) {
      el.remove();
    }
    return (fragment.textContent ?? "").trim();
  }
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]*>/g, "")
    .trim();
}

/**
 * Strips markup tags (including dangerous `<script>`, `<svg>`, `<iframe>`, etc.) into plain text
 * safe for UI metadata interpolation.
 */
export function sanitizeDisplayText(text: string): string {
  return stripMarkupToPlainText(text);
}

function sanitizeAndEscapeMetadata(text: string): string {
  return escapeHtml(stripMarkupToPlainText(text));
}

function sanitizeElementTree(root: ParentNode): void {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType !== 1) {
      if (child.nodeType === 8) {
        child.remove();
      }
      continue;
    }

    const el = child as Element;
    const tag = el.tagName.toLowerCase();

    if (DROP_WITH_CONTENT_TAGS.has(tag)) {
      el.remove();
      continue;
    }

    sanitizeElementTree(el);

    if (!ALLOWED_HTML_TAGS.has(tag)) {
      const parent = el.parentNode;
      if (parent) {
        while (el.firstChild) {
          parent.insertBefore(el.firstChild, el);
        }
        el.remove();
      } else {
        el.remove();
      }
      continue;
    }

    const allowedAttrs = ALLOWED_ATTRS_BY_TAG[tag];
    for (const attr of Array.from(el.attributes)) {
      const attrName = attr.name.toLowerCase();
      if (attrName.startsWith("on") || !allowedAttrs?.has(attrName)) {
        el.removeAttribute(attr.name);
        continue;
      }

      if (attrName === "href" || attrName === "src") {
        const safe = sanitizeUrl(attr.value);
        if (safe === null) {
          el.removeAttribute(attr.name);
        } else {
          el.setAttribute(attr.name, safe);
        }
      }
    }

    if (tag === "a" && el.hasAttribute("href")) {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    }
  }
}

export function sanitizeHtmlFragment(rawHtml: string): string {
  let html = rawHtml;

  const fragment = parseInertFragment(html);
  if (fragment && typeof document !== "undefined") {
    sanitizeElementTree(fragment);
    const container = document.createElement("div");
    container.appendChild(fragment);
    html = container.innerHTML;
  } else {
    html = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/javascript:/gi, "");
  }

  if (isDomPurifyHealthy()) {
    html = DOMPurify.sanitize(html, {
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
      ADD_ATTR: ["target", "rel"],
      FORBID_TAGS: [...DROP_WITH_CONTENT_TAGS],
      FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur"],
    });
  }

  return html;
}

/**
 * Converts Markdown to sanitized HTML safe for inline rendering and offline export.
 */
export function sanitizeMarkdownHtml(markdown: string): string {
  const rendered = markedInstance.parse(markdown, { async: false });
  return sanitizeHtmlFragment(rendered);
}

const OFFLINE_REPORT_CSS = `
  :root {
    color-scheme: light;
    --bg: #ffffff;
    --fg: #111827;
    --muted: #4b5563;
    --border: #e5e7eb;
    --surface: #f9fafb;
    --accent: #1d4ed8;
    --warn-bg: #fef3c7;
    --warn-border: #f59e0b;
    --warn-fg: #92400e;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 2rem 1.25rem;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    line-height: 1.65;
  }
  .report-shell {
    max-width: 860px;
    margin: 0 auto;
  }
  .report-header {
    border-bottom: 2px solid var(--border);
    padding-bottom: 1rem;
    margin-bottom: 1.5rem;
  }
  .report-header h1 {
    margin: 0 0 0.5rem 0;
    font-size: 1.75rem;
    line-height: 1.25;
  }
  .report-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1.5rem;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .audit-warning {
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    color: var(--warn-fg);
    border-radius: 6px;
    padding: 0.75rem 1rem;
    margin-bottom: 1.5rem;
    font-size: 0.875rem;
  }
  .report-body h1, .report-body h2, .report-body h3 {
    margin-top: 1.5rem;
    margin-bottom: 0.75rem;
    line-height: 1.3;
  }
  .report-body p { margin: 0 0 1rem 0; }
  .report-body table {
    width: 100%;
    border-collapse: collapse;
    margin: 1rem 0;
    font-size: 0.9rem;
  }
  .report-body th, .report-body td {
    border: 1px solid var(--border);
    padding: 0.5rem 0.75rem;
    text-align: left;
  }
  .report-body th { background: var(--surface); }
  .report-body pre, .report-body code {
    background: var(--surface);
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.875em;
  }
  .report-body code { padding: 0.15rem 0.35rem; }
  .report-body pre { padding: 0.85rem 1rem; overflow-x: auto; }
  .report-body pre code { padding: 0; background: none; }
  .report-body blockquote {
    margin: 1rem 0;
    padding: 0.5rem 1rem;
    border-left: 3px solid var(--border);
    color: var(--muted);
  }
  .report-body a, .appendix a {
    color: var(--accent);
    text-decoration: underline;
    word-break: break-all;
  }
  .appendix {
    margin-top: 2.5rem;
    padding-top: 1.5rem;
    border-top: 2px solid var(--border);
  }
  .appendix h2 {
    margin: 0 0 1rem 0;
    font-size: 1.25rem;
  }
  .source-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 0.75rem;
  }
  .source-item {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.85rem 1rem;
  }
  .source-head {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: baseline;
    font-weight: 600;
  }
  .source-num { color: var(--accent); }
  .source-meta {
    margin-top: 0.25rem;
    font-size: 0.8125rem;
    color: var(--muted);
  }
  .source-summary {
    margin-top: 0.4rem;
    font-size: 0.875rem;
  }
  .source-url {
    margin-top: 0.35rem;
    font-size: 0.8125rem;
  }
  .unsafe-url {
    color: var(--muted);
    font-style: italic;
  }
  @media print {
    body { padding: 0; }
    .report-shell { max-width: 100%; }
    .source-item { break-inside: avoid; }
    a { text-decoration: none; color: inherit; }
  }
`;

function renderEvidenceItemHtml(
  label: string,
  item: Pick<
    CitationSource | EvidenceRecord,
    "evidenceId" | "kind" | "source" | "title" | "asOf" | "summary" | "url"
  >,
): string {
  const safeLabel = escapeHtml(label);
  const safeTitle = sanitizeAndEscapeMetadata(item.title) || escapeHtml(item.evidenceId);
  const safeSource = sanitizeAndEscapeMetadata(item.source);
  const safeAsOf = sanitizeAndEscapeMetadata(item.asOf);
  const safeKind = escapeHtml(item.kind);
  const safeEvidenceId = escapeHtml(item.evidenceId);
  const safeSummary = sanitizeAndEscapeMetadata(item.summary);
  const safeUrl = sanitizeUrl(item.url);

  let urlHtml = "";
  if (safeUrl !== null) {
    const escapedUrl = escapeHtml(safeUrl);
    urlHtml = `<div class="source-url">URL: <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer">${escapedUrl}</a></div>`;
  } else if (typeof item.url === "string" && item.url.trim().length > 0) {
    urlHtml = `<div class="source-url"><span class="unsafe-url">URL omitted (unsafe protocol)</span></div>`;
  }

  return [
    `<li class="source-item">`,
    `<div class="source-head"><span class="source-num">${safeLabel}</span><span>${safeTitle}</span></div>`,
    `<div class="source-meta">ID: <code>${safeEvidenceId}</code> · Type: ${safeKind} · Source: ${safeSource} · Fetched as of: ${safeAsOf}</div>`,
    safeSummary ? `<div class="source-summary">${safeSummary}</div>` : "",
    urlHtml,
    "</li>",
  ]
    .filter(Boolean)
    .join("");
}

/**
 * Builds a completely self-contained, offline HTML report with embedded CSS,
 * sanitized Markdown body, and escaped/validated frozen evidence appendix.
 */
export function buildOfflineReportHtml(bundle: ReportBundle, meta: ReportExportMeta = {}): string {
  const audit = citationsOf(bundle.markdown, bundle.frozenEvidence);
  const titleText = meta.title ?? bundle.title ?? "Anchor Research Report";
  const safeTitle = sanitizeAndEscapeMetadata(titleText) || "Anchor Research Report";
  const generatedAt = meta.generatedAt ?? bundle.generatedAt ?? new Date().toISOString();
  const sessionId = meta.sessionId ?? bundle.sessionId;

  const metaParts: string[] = [`<span>Generated: ${sanitizeAndEscapeMetadata(generatedAt)}</span>`];
  if (meta.ticker) {
    metaParts.push(`<span>Ticker: ${sanitizeAndEscapeMetadata(meta.ticker)}</span>`);
  }
  if (meta.agentId) {
    metaParts.push(`<span>Engine: ${sanitizeAndEscapeMetadata(meta.agentId)}</span>`);
  }
  if (sessionId) {
    metaParts.push(`<span>Session: ${sanitizeAndEscapeMetadata(sessionId)}</span>`);
  }

  const missingWarningHtml =
    audit.missingCitations.length > 0
      ? `<aside class="audit-warning" role="alert"><strong>Citation Audit Warning:</strong> Unverified citation references detected: ${audit.missingCitations.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}</aside>`
      : "";

  const bodyHtml = sanitizeMarkdownHtml(audit.numberedMarkdown);

  const citedListHtml =
    audit.sources.length > 0
      ? `<ol class="source-list">${audit.sources.map((src) => renderEvidenceItemHtml(`[${src.n}]`, src)).join("")}</ol>`
      : `<p class="source-meta">No cited evidence references in report body.</p>`;

  const evidenceById = new Map(bundle.frozenEvidence.map((item) => [item.evidenceId, item]));
  const uncitedRecords = audit.unusedEvidenceIds
    .map((id) => evidenceById.get(id))
    .filter((item): item is EvidenceRecord => item !== undefined);

  const uncitedSectionHtml =
    uncitedRecords.length > 0
      ? `<section class="appendix"><h2>Additional Collected Evidence</h2><ul class="source-list">${uncitedRecords.map((item) => renderEvidenceItemHtml(`[${item.evidenceId}]`, item)).join("")}</ul></section>`
      : "";

  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `<title>${safeTitle}</title>`,
    `<style>${OFFLINE_REPORT_CSS}</style>`,
    "</head>",
    "<body>",
    '<main class="report-shell">',
    '<header class="report-header">',
    `<h1>${safeTitle}</h1>`,
    `<div class="report-meta">${metaParts.join("")}</div>`,
    "</header>",
    missingWarningHtml,
    `<article class="report-body">${bodyHtml}</article>`,
    '<section class="appendix">',
    "<h2>Frozen Evidence Sources</h2>",
    citedListHtml,
    "</section>",
    uncitedSectionHtml,
    "</main>",
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Builds a numbered Markdown report with full reference sources appendix.
 */
export function buildReportMarkdown(bundle: ReportBundle, meta: ReportExportMeta = {}): string {
  const audit = citationsOf(bundle.markdown, bundle.frozenEvidence);
  const title = stripMarkupToPlainText(meta.title ?? bundle.title ?? "Anchor Research Report");
  const generatedAt = meta.generatedAt ?? bundle.generatedAt ?? new Date().toISOString();

  const lines: string[] = [`# ${title}`, "", `Generated: ${generatedAt}`];
  if (meta.ticker) {
    lines.push(`Ticker: ${stripMarkupToPlainText(meta.ticker)}`);
  }
  lines.push("", audit.numberedMarkdown.trim(), "", "## References", "");

  if (audit.sources.length === 0) {
    lines.push("_No cited sources._");
  } else {
    for (const src of audit.sources) {
      const safeUrl = sanitizeUrl(src.url);
      const urlSuffix = safeUrl ? ` — ${safeUrl}` : "";
      const sanitizedSrc = {
        ...src,
        title: stripMarkupToPlainText(src.title) || src.evidenceId,
        source: stripMarkupToPlainText(src.source),
        asOf: stripMarkupToPlainText(src.asOf),
      };
      lines.push(`- ${sourceLine(sanitizedSrc)}${urlSuffix}`);
      if (src.summary.trim().length > 0) {
        lines.push(`  - ${stripMarkupToPlainText(src.summary)}`);
      }
    }
  }

  const evidenceById = new Map(bundle.frozenEvidence.map((item) => [item.evidenceId, item]));
  const uncited = audit.unusedEvidenceIds
    .map((id) => evidenceById.get(id))
    .filter((item): item is EvidenceRecord => item !== undefined);

  if (uncited.length > 0) {
    lines.push("", "## Additional Collected Evidence", "");
    for (const item of uncited) {
      const safeUrl = sanitizeUrl(item.url);
      const urlSuffix = safeUrl ? ` — ${safeUrl}` : "";
      lines.push(
        `- [${item.evidenceId}] ${stripMarkupToPlainText(item.title)} (${stripMarkupToPlainText(item.source)}, as of ${stripMarkupToPlainText(item.asOf)})${urlSuffix}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Triggers a client-side file download for text content (HTML / Markdown).
 */
export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/plain;charset=utf-8",
): void {
  if (
    typeof document === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }

  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  link.style.display = "none";
  document.body?.appendChild(link);
  link.click();
  link.remove();
  if (typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Triggers the browser's native print dialog for Print-to-PDF export.
 */
export function triggerPrintPdf(): void {
  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.print();
  }
}
