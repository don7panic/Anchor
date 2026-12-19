<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import {
  type ReportExportMeta,
  buildOfflineReportHtml,
  buildReportMarkdown,
  downloadTextFile,
  sanitizeDisplayText,
  sanitizeMarkdownHtml,
  triggerPrintPdf,
} from "@/utils/export-report";
import {
  type CitationAuditResult,
  type CitationSource,
  type EvidenceRecord,
  type ReportBundle,
  citationsOf,
} from "@anchor/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  FileText,
  ListChecks,
  Printer,
  ShieldAlert,
} from "lucide-vue-next";
import { computed } from "vue";

interface Props {
  bundle: ReportBundle;
  ticker?: string | null;
  agentId?: string | null;
  processEvidenceCount?: number | null;
  deniedCount?: number;
}

const props = withDefaults(defineProps<Props>(), {
  ticker: null,
  agentId: null,
  processEvidenceCount: null,
  deniedCount: 0,
});

const emit = defineEmits<{
  selectCitation: [payload: { source: CitationSource; evidence: EvidenceRecord | null }];
  selectUnusedEvidence: [evidence: EvidenceRecord];
  openProcess: [];
}>();

const audit = computed<CitationAuditResult>(() =>
  citationsOf(props.bundle.markdown, props.bundle.frozenEvidence),
);

const evidenceById = computed(() => {
  const map = new Map<string, EvidenceRecord>();
  for (const item of props.bundle.frozenEvidence) {
    if (!map.has(item.evidenceId)) {
      map.set(item.evidenceId, item);
    }
  }
  return map;
});

const sourceByNumber = computed(() => {
  const map = new Map<number, CitationSource>();
  for (const src of audit.value.sources) {
    map.set(src.n, src);
  }
  return map;
});

const unusedRecords = computed<EvidenceRecord[]>(() =>
  audit.value.unusedEvidenceIds
    .map((id) => evidenceById.value.get(id))
    .filter((item): item is EvidenceRecord => item !== undefined),
);

const safeReportTitle = computed(() => {
  const raw = props.bundle.title ?? "Anchor 金融研究报告";
  return sanitizeDisplayText(raw) || "Anchor 金融研究报告";
});

const safeGeneratedAt = computed(() =>
  props.bundle.generatedAt ? sanitizeDisplayText(props.bundle.generatedAt) : "",
);

const safeTicker = computed(() => (props.ticker ? sanitizeDisplayText(props.ticker) : ""));

const totalEvidenceBadgeCount = computed(
  () => props.processEvidenceCount ?? props.bundle.frozenEvidence.length,
);

const BRACKET_GROUP_REGEX = /\[([^\]]+)\]/g;

function enhanceCitationsInHtml(
  sanitizedHtml: string,
  sourcesMap: ReadonlyMap<number, CitationSource>,
  missingIds: readonly string[],
): string {
  if (typeof document === "undefined") {
    return sanitizedHtml;
  }

  const missingSet = new Set(missingIds);
  const template = document.createElement("template");
  template.innerHTML = sanitizedHtml;

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current !== null) {
    if (current.nodeType === Node.TEXT_NODE) {
      const parentTag = current.parentElement?.tagName.toLowerCase();
      if (parentTag !== "code" && parentTag !== "pre") {
        textNodes.push(current as Text);
      }
    }
    current = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const rawText = textNode.nodeValue ?? "";
    if (!rawText.includes("[")) {
      continue;
    }

    BRACKET_GROUP_REGEX.lastIndex = 0;
    let lastIndex = 0;
    let replaced = false;
    const fragment = document.createDocumentFragment();

    for (const match of rawText.matchAll(BRACKET_GROUP_REGEX)) {
      const whole = match[0];
      const inner = match[1];
      const matchIndex = match.index ?? 0;
      if (inner === undefined) {
        continue;
      }

      const tokens = inner
        .split(/[,;]/)
        .map((part) => part.trim())
        .filter((part) => part.length > 0);

      const allValidCitationTokens =
        tokens.length > 0 &&
        tokens.every((token) => {
          if (/^\d+$/.test(token)) {
            return sourcesMap.has(Number(token));
          }
          return missingSet.has(token);
        });

      if (!allValidCitationTokens) {
        continue;
      }

      if (matchIndex > lastIndex) {
        fragment.appendChild(document.createTextNode(rawText.slice(lastIndex, matchIndex)));
      }

      for (const token of tokens) {
        if (/^\d+$/.test(token)) {
          const n = Number(token);
          const src = sourcesMap.get(n);
          if (src) {
            const sup = document.createElement("sup");
            sup.className = "mx-0.5 inline-flex align-baseline";

            const btn = document.createElement("button");
            btn.type = "button";
            btn.setAttribute("data-citation-n", String(n));
            btn.setAttribute("data-evidence-id", src.evidenceId);
            btn.setAttribute("data-testid", `citation-badge-${n}`);
            btn.className =
              "inline-flex cursor-pointer items-center rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary transition-colors hover:bg-primary/20 focus:outline-none focus:ring-2 focus:ring-ring";
            btn.textContent = `[${n}]`;

            sup.appendChild(btn);
            fragment.appendChild(sup);
          }
        } else if (missingSet.has(token)) {
          const span = document.createElement("span");
          span.setAttribute("role", "alert");
          span.setAttribute("data-missing-citation", token);
          span.setAttribute("data-testid", `inline-missing-citation-${token}`);
          span.className =
            "mx-0.5 inline-flex items-center rounded border border-destructive/50 bg-destructive/10 px-1.5 py-0.5 font-mono text-xs font-medium text-destructive";
          span.textContent = `[未核验引用: ${token}]`;
          fragment.appendChild(span);
        }
      }

      lastIndex = matchIndex + whole.length;
      replaced = true;
    }

    if (!replaced) {
      continue;
    }

    if (lastIndex < rawText.length) {
      fragment.appendChild(document.createTextNode(rawText.slice(lastIndex)));
    }
    textNode.parentNode?.replaceChild(fragment, textNode);
  }

  const container = document.createElement("div");
  container.appendChild(template.content);
  return container.innerHTML;
}

const renderedBodyHtml = computed(() => {
  const cleanHtml = sanitizeMarkdownHtml(audit.value.numberedMarkdown);
  return enhanceCitationsInHtml(cleanHtml, sourceByNumber.value, audit.value.missingCitations);
});

function handleBodyClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  const trigger = target?.closest<HTMLElement>("[data-citation-n]");
  if (!trigger) {
    return;
  }
  const n = Number(trigger.getAttribute("data-citation-n"));
  if (!Number.isInteger(n)) {
    return;
  }
  const source = sourceByNumber.value.get(n);
  if (!source) {
    return;
  }
  emit("selectCitation", {
    source,
    evidence: evidenceById.value.get(source.evidenceId) ?? null,
  });
}

function handleSourceClick(source: CitationSource): void {
  emit("selectCitation", {
    source,
    evidence: evidenceById.value.get(source.evidenceId) ?? null,
  });
}

function buildExportMeta(): ReportExportMeta {
  return {
    title: safeReportTitle.value,
    ...(props.ticker !== null ? { ticker: props.ticker } : {}),
    ...(props.bundle.sessionId !== undefined ? { sessionId: props.bundle.sessionId } : {}),
    ...(props.agentId !== null ? { agentId: props.agentId } : {}),
    ...(props.bundle.generatedAt !== undefined ? { generatedAt: props.bundle.generatedAt } : {}),
  };
}

function exportHtml(): void {
  const html = buildOfflineReportHtml(props.bundle, buildExportMeta());
  const baseName = safeTicker.value ? `anchor-${safeTicker.value.toLowerCase()}` : "anchor-report";
  downloadTextFile(`${baseName}.html`, html, "text/html;charset=utf-8");
}

function exportMarkdown(): void {
  const md = buildReportMarkdown(props.bundle, buildExportMeta());
  const baseName = safeTicker.value ? `anchor-${safeTicker.value.toLowerCase()}` : "anchor-report";
  downloadTextFile(`${baseName}.md`, md, "text/markdown;charset=utf-8");
}

function exportPdf(): void {
  triggerPrintPdf();
}

function safeItemTitle(
  item: Pick<CitationSource | EvidenceRecord, "title" | "evidenceId">,
): string {
  return sanitizeDisplayText(item.title) || item.evidenceId;
}
</script>

<template>
  <div data-testid="report-reader" class="min-h-full bg-background">
    <div
      data-testid="report-toolbar"
      class="sticky top-0 z-20 border-b bg-background/95 backdrop-blur print:hidden"
    >
      <div class="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 sm:px-6">
        <div class="flex flex-wrap items-center gap-2">
          <Badge v-if="safeTicker" variant="secondary" class="font-mono font-semibold">
            {{ safeTicker }}
          </Badge>

          <Badge
            v-if="audit.missingCitations.length > 0"
            variant="destructive"
            data-testid="citation-audit-badge"
            class="gap-1"
          >
            <AlertTriangle class="h-3 w-3" />
            发现 {{ audit.missingCitations.length }} 处未核验引用
          </Badge>
          <Badge
            v-else
            variant="outline"
            data-testid="citation-audit-badge"
            class="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          >
            <CheckCircle2 class="h-3 w-3" />
            全部 {{ audit.sources.length }} 处引用已核验
          </Badge>

          <button
            v-if="deniedCount > 0"
            type="button"
            data-testid="report-denied-badge"
            class="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/15"
            @click="emit('openProcess')"
          >
            <ShieldAlert class="h-3.5 w-3.5" />
            已拦截 {{ deniedCount }} 次危险操作
          </button>

          <slot name="toolbar-status" />
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <div data-testid="report-export-actions" class="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              data-testid="export-html-btn"
              title="导出离线自包含 HTML"
              class="h-8 px-2.5 text-xs"
              @click="exportHtml"
            >
              <FileCode2 class="h-3.5 w-3.5" />
              HTML
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="export-markdown-btn"
              title="导出 Markdown"
              class="h-8 px-2.5 text-xs"
              @click="exportMarkdown"
            >
              <Download class="h-3.5 w-3.5" />
              MD
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="export-pdf-btn"
              title="打印或导出 PDF"
              class="h-8 px-2.5 text-xs"
              @click="exportPdf"
            >
              <Printer class="h-3.5 w-3.5" />
              PDF
            </Button>
          </div>

          <Button
            v-if="processEvidenceCount !== null"
            variant="outline"
            size="sm"
            data-testid="open-process-drawer-btn"
            class="h-8 gap-1.5 text-xs"
            @click="emit('openProcess')"
          >
            <ListChecks class="h-3.5 w-3.5" />
            研究过程与证据 ({{ totalEvidenceBadgeCount }})
          </Button>
        </div>
      </div>
    </div>

    <div class="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-6">
      <header class="space-y-2 border-b pb-5">
        <div class="flex flex-wrap items-center gap-2">
          <h1 data-testid="report-title" class="text-2xl font-semibold tracking-tight sm:text-3xl">
            {{ safeReportTitle }}
          </h1>
        </div>
        <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span v-if="safeGeneratedAt">生成时间：{{ safeGeneratedAt }}</span>
          <span v-if="agentId">分析引擎：{{ sanitizeDisplayText(agentId) }}</span>
          <span>已引用 {{ audit.sources.length }} 条核验证据</span>
          <span v-if="unusedRecords.length > 0">已收集未引用 {{ unusedRecords.length }} 条</span>
        </p>
      </header>

      <Alert
        v-if="audit.missingCitations.length > 0"
        variant="destructive"
        data-testid="missing-citations-alert"
        title="引用审计告警：发现未核验的悬空引用"
      >
        <template #icon>
          <AlertTriangle class="h-4 w-4" />
        </template>
        <template #description>
          <p class="text-xs">
            以下引用编号未在本次研究的可信证据账本中找到对应记录，请谨慎核查：
            <span class="mt-1 flex flex-wrap gap-1.5">
              <code
                v-for="missingId in audit.missingCitations"
                :key="missingId"
                class="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-xs"
              >
                {{ missingId }}
              </code>
            </span>
          </p>
        </template>
      </Alert>

      <article
        data-testid="report-body"
        class="prose prose-sm max-w-none space-y-4 text-[15px] leading-7 text-foreground/95 [&_a]:text-primary [&_a]:underline [&_blockquote]:rounded-r-lg [&_blockquote]:border-l-4 [&_blockquote]:border-primary/30 [&_blockquote]:bg-muted/20 [&_blockquote]:px-4 [&_blockquote]:py-1.5 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_h1]:mt-6 [&_h1]:text-xl [&_h1]:font-bold [&_h2]:mt-8 [&_h2]:border-b [&_h2]:pb-1.5 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:text-base [&_h3]:font-semibold [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2.5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-muted/40 [&_pre]:p-3.5 [&_table]:my-4 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:border [&_th]:border-border [&_th]:bg-muted/40 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_tr:nth-child(even)]:bg-muted/15 [&_ul]:list-disc [&_ul]:pl-5"
        v-html="renderedBodyHtml"
        @click="handleBodyClick"
      />

      <section
        data-testid="cited-sources-section"
        class="space-y-3 border-t pt-6"
      >
        <h3 class="flex items-center gap-1.5 text-sm font-semibold">
          <FileText class="h-4 w-4 text-primary" />
          <span>已引用证据来源 ({{ audit.sources.length }})</span>
        </h3>

        <p v-if="audit.sources.length === 0" class="text-xs text-muted-foreground">
          报告正文中暂无可点击引用来源。
        </p>

        <ol v-else class="grid gap-2.5 sm:grid-cols-2">
          <li
            v-for="src in audit.sources"
            :key="src.evidenceId"
            :data-testid="`cited-source-item-${src.n}`"
          >
            <button
              type="button"
              class="flex w-full items-start gap-2.5 rounded-xl border bg-muted/20 p-3 text-left text-xs transition-colors hover:bg-muted/45"
              @click="handleSourceClick(src)"
            >
              <Badge class="shrink-0">[{{ src.n }}]</Badge>
              <div class="min-w-0 space-y-0.5">
                <p class="truncate font-medium text-foreground">{{ safeItemTitle(src) }}</p>
                <p class="truncate text-muted-foreground">
                  {{ sanitizeDisplayText(src.source) }} · {{ sanitizeDisplayText(src.asOf) }}
                </p>
              </div>
            </button>
          </li>
        </ol>
      </section>

      <section
        data-testid="unused-evidence-section"
        class="space-y-3 border-t pt-6"
      >
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold">已收集未引用</h3>
          <Badge variant="outline">{{ unusedRecords.length }}</Badge>
        </div>

        <p v-if="unusedRecords.length === 0" class="text-xs text-muted-foreground">
          全部已收集证据均已在正文中引用。
        </p>

        <ul v-else class="grid gap-2.5 sm:grid-cols-2">
          <li
            v-for="item in unusedRecords"
            :key="item.evidenceId"
            :data-testid="`unused-evidence-item-${item.evidenceId}`"
          >
            <button
              type="button"
              class="flex w-full items-start justify-between gap-2 rounded-xl border border-dashed bg-muted/10 p-3 text-left text-xs transition-colors hover:bg-muted/35"
              @click="emit('selectUnusedEvidence', item)"
            >
              <div class="min-w-0 space-y-0.5">
                <p class="truncate font-medium text-foreground">{{ safeItemTitle(item) }}</p>
                <p class="truncate font-mono text-[11px] text-muted-foreground">
                  {{ item.evidenceId }} · {{ sanitizeDisplayText(item.source) }}
                </p>
              </div>
              <Badge variant="secondary" class="shrink-0 text-[10px]">已收集未引用</Badge>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
