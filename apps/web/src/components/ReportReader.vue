<script setup lang="ts">
import AnalystsOverview from "@/components/AnalystsOverview.vue";
import BullBearDebate from "@/components/BullBearDebate.vue";
import ExecutiveVerdictCard from "@/components/ExecutiveVerdictCard.vue";
import QuantSummaryPanel from "@/components/QuantSummaryPanel.vue";
import ReportReferences, {
  localizeEvidenceTitle,
  localizeSourceName,
} from "@/components/ReportReferences.vue";
import ResearchMarkdown from "@/components/ResearchMarkdown.vue";
import RiskExecutionPanel from "@/components/RiskExecutionPanel.vue";
import TickerHeader from "@/components/TickerHeader.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { SpecialistActivityState } from "@/composables/useBridgeClient";
import { researchReportView } from "@/utils/adapters/research-report";
import {
  type ReportExportMeta,
  buildOfflineReportHtml,
  buildReportMarkdown,
  downloadTextFile,
  sanitizeDisplayText,
  triggerPrintPdf,
} from "@/utils/export-report";
import { formatDateTime } from "@/utils/format";
import {
  extractQuickSummary,
  hasLegacyPlainLanguageNote,
  stripLegacyPlainLanguageNote,
} from "@/utils/report-helpers";
import {
  type CitationAuditResult,
  type CitationSource,
  type EvidenceRecord,
  type ReportBundle,
  citationsOf,
} from "@anchor/shared";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FileCode2,
  FileText,
  Printer,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-vue-next";
import { computed, nextTick, ref, watch } from "vue";
import { toast } from "vue-sonner";

interface Props {
  bundle: ReportBundle;
  prompt?: string | null;
  plan?: boolean;
  plainLanguage?: boolean;
  ticker?: string | null;
  agentId?: string | null;
  processEvidenceCount?: number | null;
  deniedCount?: number;
  specialists?: readonly SpecialistActivityState[];
  portfolio?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  prompt: null,
  plainLanguage: false,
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

const unusedRecords = computed<EvidenceRecord[]>(() =>
  audit.value.unusedEvidenceIds
    .map((id) => evidenceById.value.get(id))
    .filter((item): item is EvidenceRecord => item !== undefined),
);

const showPlainLanguageBadge = computed(
  () =>
    props.plainLanguage === true ||
    hasLegacyPlainLanguageNote(props.prompt ?? "") ||
    hasLegacyPlainLanguageNote(props.bundle.title ?? ""),
);

const safeReportTitle = computed(() => {
  const raw = props.bundle.title ?? "Anchor 金融研究报告";
  return stripLegacyPlainLanguageNote(sanitizeDisplayText(raw)) || "Anchor 金融研究报告";
});

function normalizeCompareText(value: string): string {
  return stripLegacyPlainLanguageNote(sanitizeDisplayText(value))
    .replace(/[.…，。！？、：；\s]+/g, "")
    .toLowerCase();
}

const isDuplicatePromptTitle = computed(() => {
  if (!props.prompt) return false;
  const cleanPrompt = normalizeCompareText(props.prompt);
  const cleanTitle = normalizeCompareText(safeReportTitle.value);
  if (!cleanPrompt || !cleanTitle) return false;
  return (
    cleanPrompt === cleanTitle ||
    (cleanTitle.length >= 6 && cleanPrompt.startsWith(cleanTitle)) ||
    (cleanPrompt.length >= 6 && cleanTitle.startsWith(cleanPrompt))
  );
});

const safeGeneratedAt = computed(() =>
  props.bundle.generatedAt ? formatDateTime(props.bundle.generatedAt) : "",
);

const view = computed(() =>
  researchReportView(
    props.bundle,
    {
      plan: props.plan ?? false,
      ticker: props.ticker,
      portfolio: props.portfolio ?? false,
      specialists: props.specialists ?? [],
    },
    audit.value,
  ),
);
const reportOpen = ref(!view.value.structured);
const reportToggle = ref<HTMLButtonElement | null>(null);
const sourcesOpen = ref(false);
const sourcesSectionRef = ref<HTMLElement | null>(null);

watch(
  () => view.value.structured,
  (structured) => {
    reportOpen.value = !structured;
  },
);
async function openReport() {
  reportOpen.value = true;
  await nextTick();
  reportToggle.value?.focus();
  reportToggle.value?.scrollIntoView?.({ block: "start" });
}
async function jumpToSources() {
  sourcesOpen.value = true;
  await nextTick();
  sourcesSectionRef.value?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

const safeTicker = computed(() => (props.ticker ? sanitizeDisplayText(props.ticker) : ""));
const quickSummary = computed(() =>
  !view.value.structured && !props.plan ? extractQuickSummary(props.bundle.markdown) : null,
);
const copied = ref(false);
async function copyMarkdown(): Promise<void> {
  const md = buildReportMarkdown(props.bundle, buildExportMeta());
  try {
    await navigator.clipboard.writeText(md);
    copied.value = true;
    toast.success("已复制研报 Markdown 到剪贴板");
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    toast.error("复制失败，请使用 MD 导出按钮");
  }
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

async function exportPdf(): Promise<void> {
  if (!reportOpen.value) {
    reportOpen.value = true;
    await nextTick();
  }
  triggerPrintPdf();
}

function safeItemTitle(
  item: Pick<CitationSource | EvidenceRecord, "title" | "evidenceId" | "source">,
): string {
  return localizeEvidenceTitle(item.title, item.source) || item.evidenceId;
}

function humanSourceLabel(source: string): string {
  return localizeSourceName(source);
}

function humanAgentName(agentId: string): string {
  const clean = sanitizeDisplayText(agentId);
  if (clean === "agy") return "Antigravity";
  if (clean === "codex") return "Codex";
  return clean;
}
</script>

<template>
  <div data-testid="report-reader" class="min-h-full bg-background">
    <div
      data-testid="report-toolbar"
      class="border-b border-border/60 py-2 print:hidden"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <Badge v-if="safeTicker && !portfolio && !view.structured" variant="secondary" class="font-mono font-semibold">
            {{ safeTicker }}
          </Badge>

          <Badge
            v-if="plan"
            variant="secondary"
            class="border border-border/60 bg-muted/60 font-medium text-muted-foreground"
          >
            研究计划 · 非研究报告
          </Badge>
          <Badge v-else-if="audit.sources.length === 0" variant="outline" data-testid="citation-audit-badge">历史证据不足 · 非有效研究</Badge>
          <Badge
            v-else-if="audit.missingCitations.length > 0"
            variant="destructive"
            data-testid="citation-audit-badge"
            class="gap-1"
          >
            <AlertTriangle class="h-3 w-3" />
            发现 {{ audit.missingCitations.length }} 处未核验引用
          </Badge>
          <button
            v-else
            type="button"
            data-testid="citation-audit-badge"
            class="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="jumpToSources"
          >
            <CheckCircle2 class="h-3.5 w-3.5 text-primary/80" />
            <span>{{ audit.sources.length }} 条引用已匹配</span>
          </button>

          <span
            v-if="showPlainLanguageBadge"
            data-testid="report-plain-language-badge"
            class="inline-flex items-center rounded-full border border-primary/25 bg-primary/[0.08] px-2 py-0.5 text-[11px] font-medium text-primary"
          >
            大白话
          </span>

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
              data-testid="copy-markdown-btn"
              title="复制研报 Markdown"
              class="h-8 px-2.5 text-xs"
              @click="copyMarkdown"
            >
              <Check v-if="copied" class="h-3.5 w-3.5 text-primary" />
              <Copy v-else class="h-3.5 w-3.5" />
              {{ copied ? "已复制" : "复制" }}
            </Button>
            <Button
              v-if="!plan"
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
              v-if="!plan"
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
              v-if="!plan"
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
            variant="ghost"
            size="sm"
            data-testid="open-process-drawer-btn"
            class="h-8 gap-1.5 text-xs"
            @click="emit('openProcess')"
          >
            <Terminal class="h-3.5 w-3.5" />
            Trace
          </Button>
        </div>
      </div>
    </div>

    <div :class="view.structured ? 'space-y-5 py-5' : 'space-y-6 py-5'">
      <header
        class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5"
        :class="isDuplicatePromptTitle ? 'pb-1' : 'border-b border-border/50 pb-3.5'"
      >
        <h1
          data-testid="report-title"
          :class="
            isDuplicatePromptTitle
              ? 'sr-only'
              : 'editorial-heading text-xl font-medium tracking-tight text-foreground sm:text-2xl'
          "
        >
          {{ safeReportTitle }}
        </h1>
        <p class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
          <span v-if="safeGeneratedAt">{{ safeGeneratedAt }}</span>
          <span v-if="agentId">· {{ humanAgentName(agentId) }}</span>
          <span v-if="!plan && audit.sources.length === 0">· 0 条来源</span>
          <span v-if="processEvidenceCount !== null" class="sr-only">本轮新增 {{ processEvidenceCount }} 条 · 冻结账本 {{ bundle.frozenEvidence.length }} 条</span>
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

      <section
        v-if="quickSummary"
        id="section-summary"
        data-testid="quick-summary-card"
        class="mercury-surface mercury-enter relative overflow-hidden p-5 sm:p-6"
      >
        <div class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
          <Sparkles class="h-3.5 w-3.5" />
          <span>核心速览</span>
        </div>
        <p v-if="quickSummary.headline" class="mt-2 text-sm leading-relaxed text-foreground sm:text-[15px]">
          {{ sanitizeDisplayText(quickSummary.headline) }}
        </p>
        <ul v-if="quickSummary.bullets.length" class="mt-2.5 space-y-2 text-[13.5px] leading-relaxed text-foreground/90">
          <li v-for="(item, idx) in quickSummary.bullets" :key="idx" class="flex items-start gap-2.5">
            <span class="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70" />
            <span>{{ sanitizeDisplayText(item) }}</span>
          </li>
        </ul>
      </section>

      <ExecutiveVerdictCard v-if="view.structured" id="section-verdict" :verdict="view.verdict" :sources="view.sources" @select-citation="handleSourceClick" />
      <TickerHeader v-if="!plan && (view.structured || view.markets.length)" id="section-market" :markets="view.markets" :single-symbol="view.singleSymbol" :requested-ticker="view.requestedTicker" :sources="view.sources" @select-citation="handleSourceClick" />
      <QuantSummaryPanel v-if="!plan" :evidence="bundle.frozenEvidence" :sources="view.sources" @select-citation="handleSourceClick" />
      <AnalystsOverview v-if="view.structured" id="section-analysts" :dimensions="view.dimensions" :specialists="view.specialists" :sources="view.sources" @select-citation="handleSourceClick" @open-report="openReport" />
      <BullBearDebate v-if="view.structured" id="section-debate" :debate="view.debate" :sources="view.sources" @select-citation="handleSourceClick" />
      <RiskExecutionPanel v-if="view.structured" id="section-risk" :risk="view.riskExecution" :risk-calculations="view.riskCalculations" :sources="view.sources" @select-citation="handleSourceClick" />
      <button v-if="view.structured" ref="reportToggle" type="button" data-testid="full-report-toggle" :aria-expanded="reportOpen" class="mercury-surface flex w-full items-center justify-between px-5 py-3.5 text-sm font-semibold transition-colors hover:border-primary/25 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" @click="reportOpen = !reportOpen">
        <span class="flex items-center gap-2"><FileText class="h-4 w-4 text-primary" />完整研报</span>
        <ChevronDown class="h-4 w-4 text-muted-foreground transition-transform duration-200" :class="{ 'rotate-180': reportOpen }" />
      </button>
      <div v-if="reportOpen" class="space-y-6">
        <ResearchMarkdown
          :content="bundle.markdown"
          :sources="audit.sources"
          :missing-citations="audit.missingCitations"
          @select-citation="handleSourceClick"
        />
      </div>
      <section
        v-if="!plan || audit.sources.length > 0"
        id="section-sources"
        ref="sourcesSectionRef"
        data-testid="cited-sources-section"
        class="space-y-3 border-t border-border/60 pt-5"
      >
        <ReportReferences
          v-model:open="sourcesOpen"
          grouped
          :sources="audit.sources"
          @select="handleSourceClick"
        />
      </section>

      <section
        v-if="!plan || unusedRecords.length > 0"
        data-testid="unused-evidence-section"
        class="space-y-3 border-t pt-6"
      >
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold">已收集未引用</h3>
          <Badge variant="outline">{{ unusedRecords.length }}</Badge>
        </div>

        <p v-if="unusedRecords.length === 0" class="text-xs text-muted-foreground">
          {{ bundle.frozenEvidence.length === 0 ? '暂无已收集证据。' : '全部已收集证据均已在正文中引用。' }}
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
                <p class="truncate text-[11px] text-muted-foreground">
                  {{ humanSourceLabel(item.source) }}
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
