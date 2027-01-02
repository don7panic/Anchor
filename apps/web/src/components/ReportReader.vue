<script setup lang="ts">
import AnalystsOverview from "@/components/AnalystsOverview.vue";
import BullBearDebate from "@/components/BullBearDebate.vue";
import ExecutiveVerdictCard from "@/components/ExecutiveVerdictCard.vue";
import FinancialTrendChart from "@/components/FinancialTrendChart.vue";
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
import { extractFinancialSeries } from "@/utils/adapters/financial-series";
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
  ArrowRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FileCode2,
  FileText,
  LayoutDashboard,
  Printer,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { toast } from "vue-sonner";

export type ReportViewTab = "overview" | "report";

interface Props {
  bundle: ReportBundle;
  prompt?: string | null;
  plan?: boolean;
  plainLanguage?: boolean;
  ticker?: string | null;
  agentId?: string | null;
  modelLabel?: string | null;
  processEvidenceCount?: number | null;
  deniedCount?: number;
  specialists?: readonly SpecialistActivityState[];
  portfolio?: boolean;
  defaultTab?: ReportViewTab;
  justCompletedLive?: boolean;
  forcePrintExpanded?: boolean;
  canSaveThesis?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  prompt: null,
  plainLanguage: false,
  ticker: null,
  agentId: null,
  modelLabel: null,
  processEvidenceCount: null,
  deniedCount: 0,
  defaultTab: "overview",
  justCompletedLive: false,
  forcePrintExpanded: false,
  canSaveThesis: false,
});

const emit = defineEmits<{
  selectCitation: [payload: { source: CitationSource; evidence: EvidenceRecord | null }];
  selectUnusedEvidence: [evidence: EvidenceRecord];
  openProcess: [];
  saveThesis: [];
  tabChange: [tab: ReportViewTab];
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
const financialSeriesList = computed(() =>
  view.value.valid
    ? extractFinancialSeries(props.bundle, {
        requestedTicker: view.value.requestedTicker,
        citedIds: new Set(view.value.sources.map((source) => source.evidenceId)),
      })
    : [],
);
const tabIdPrefix = useId();
const overviewTabId = `${tabIdPrefix}-tab-overview`;
const reportTabId = `${tabIdPrefix}-tab-report`;
const overviewPanelId = `${tabIdPrefix}-panel-overview`;
const reportPanelId = `${tabIdPrefix}-panel-report`;

const activeTab = ref<ReportViewTab>(view.value.structured ? props.defaultTab : "report");
const overviewReadyHint = ref<boolean>(
  view.value.structured && props.justCompletedLive && activeTab.value === "report",
);
const printing = ref(false);
const isPrinting = computed(() => printing.value || props.forcePrintExpanded);
const tabsBarRef = ref<HTMLElement | null>(null);
const overviewTabBtnRef = ref<HTMLButtonElement | null>(null);
const reportTabBtnRef = ref<HTMLButtonElement | null>(null);
const sourcesOpen = ref(false);
const sourcesSectionRef = ref<HTMLElement | null>(null);
const exportMenuOpen = ref(false);
const exportMenuRef = ref<HTMLElement | null>(null);
const exportMenuBtnRef = ref<HTMLButtonElement | null>(null);

function closeExportMenu(restoreFocus = false): void {
  if (!exportMenuOpen.value) return;
  exportMenuOpen.value = false;
  if (restoreFocus) {
    void nextTick(() => exportMenuBtnRef.value?.focus());
  }
}

function toggleExportMenu(): void {
  exportMenuOpen.value = !exportMenuOpen.value;
}

function onDocumentPointerDown(event: Event): void {
  if (!exportMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && exportMenuRef.value?.contains(target)) return;
  closeExportMenu(false);
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (!exportMenuOpen.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeExportMenu(true);
  }
}

watch(exportMenuOpen, (open) => {
  if (typeof document === "undefined") return;
  if (open) {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    document.addEventListener("keydown", onDocumentKeydown);
  } else {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    document.removeEventListener("keydown", onDocumentKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document === "undefined") return;
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  document.removeEventListener("keydown", onDocumentKeydown);
});

function selectTab(tab: ReportViewTab): void {
  activeTab.value = tab;
  if (tab === "overview") {
    overviewReadyHint.value = false;
  }
}

function onTabKeydown(event: KeyboardEvent): void {
  let nextTab: ReportViewTab | null = null;
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    nextTab = activeTab.value === "overview" ? "report" : "overview";
  } else if (event.key === "Home") {
    nextTab = "overview";
  } else if (event.key === "End") {
    nextTab = "report";
  }
  if (!nextTab) return;
  event.preventDefault();
  selectTab(nextTab);
  if (nextTab === "overview") {
    overviewTabBtnRef.value?.focus();
  } else {
    reportTabBtnRef.value?.focus();
  }
}

watch(
  () => view.value.structured,
  (structured) => {
    if (!structured) {
      activeTab.value = "report";
      overviewReadyHint.value = false;
    } else {
      activeTab.value = props.defaultTab;
      overviewReadyHint.value = props.justCompletedLive && activeTab.value === "report";
    }
  },
);

watch(
  activeTab,
  (tab) => {
    emit("tabChange", tab);
  },
  { immediate: true },
);

async function openReport(): Promise<void> {
  selectTab("report");
  await nextTick();
  reportTabBtnRef.value?.focus();
  tabsBarRef.value?.scrollIntoView?.({ behavior: "smooth", block: "start" });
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
  closeExportMenu(false);
  const html = buildOfflineReportHtml(props.bundle, buildExportMeta());
  const baseName = safeTicker.value ? `anchor-${safeTicker.value.toLowerCase()}` : "anchor-report";
  downloadTextFile(`${baseName}.html`, html, "text/html;charset=utf-8");
}

function exportMarkdown(): void {
  closeExportMenu(false);
  const md = buildReportMarkdown(props.bundle, buildExportMeta());
  const baseName = safeTicker.value ? `anchor-${safeTicker.value.toLowerCase()}` : "anchor-report";
  downloadTextFile(`${baseName}.md`, md, "text/markdown;charset=utf-8");
}

async function exportPdf(): Promise<void> {
  closeExportMenu(false);
  if (view.value.structured) {
    printing.value = true;
    await nextTick();
    try {
      triggerPrintPdf();
    } finally {
      printing.value = false;
    }
    return;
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

const displayModelName = computed(() => {
  const explicit = props.modelLabel ? sanitizeDisplayText(props.modelLabel).trim() : "";
  if (explicit) return explicit;
  return props.agentId ? humanAgentName(props.agentId) : "";
});
</script>

<template>
  <div data-testid="report-reader" class="min-h-full bg-background">
    <div class="space-y-4 pt-0 pb-5">
      <header class="hidden print:block print:space-y-1 print:pb-3">
        <h1
          data-testid="report-title"
          class="editorial-heading text-xl font-medium tracking-tight text-foreground sm:text-2xl"
        >
          {{ safeReportTitle }}
        </h1>
        <p class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
          <span v-if="safeGeneratedAt">{{ safeGeneratedAt }}</span>
          <span v-if="displayModelName">{{ safeGeneratedAt ? "· " : "" }}{{ displayModelName }}</span>
        </p>
      </header>

      <div
        v-if="view.structured"
        ref="tabsBarRef"
        data-testid="report-view-tabs"
        role="tablist"
        aria-label="研报视图切换"
        class="flex items-center gap-6 border-b border-border/60 print:hidden"
        @keydown="onTabKeydown"
      >
        <button
          :id="overviewTabId"
          ref="overviewTabBtnRef"
          type="button"
          role="tab"
          data-testid="report-tab-overview"
          :aria-selected="activeTab === 'overview'"
          :tabindex="activeTab === 'overview' ? 0 : -1"
          :aria-controls="overviewPanelId"
          class="-mb-px inline-flex items-center gap-1.5 border-b-2 pt-0 pb-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          :class="
            activeTab === 'overview'
              ? 'border-primary font-semibold text-foreground'
              : 'border-transparent font-medium text-muted-foreground hover:text-foreground'
          "
          @click="selectTab('overview')"
        >
          <LayoutDashboard class="h-3.5 w-3.5 shrink-0" />
          <span>投研概览</span>
          <span
            v-if="overviewReadyHint"
            data-testid="overview-ready-dot"
            aria-hidden="true"
            class="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
          />
        </button>

        <button
          :id="reportTabId"
          ref="reportTabBtnRef"
          type="button"
          role="tab"
          data-testid="report-tab-full"
          :aria-selected="activeTab === 'report'"
          :tabindex="activeTab === 'report' ? 0 : -1"
          :aria-controls="reportPanelId"
          class="-mb-px inline-flex items-center gap-1.5 border-b-2 pt-0 pb-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          :class="
            activeTab === 'report'
              ? 'border-primary font-semibold text-foreground'
              : 'border-transparent font-medium text-muted-foreground hover:text-foreground'
          "
          @click="selectTab('report')"
        >
          <FileText class="h-3.5 w-3.5 shrink-0" />
          <span>完整研报</span>
        </button>
      </div>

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

      <template v-if="view.structured">
        <div
          v-if="overviewReadyHint"
          data-testid="overview-ready-banner"
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/[0.04] px-3 py-1.5 text-xs text-muted-foreground print:hidden"
        >
          <span class="inline-flex items-center gap-1.5">
            <Sparkles class="h-3.5 w-3.5 shrink-0 text-primary" />
            <span>投委会结论与多空拆解已生成</span>
          </span>
          <button
            type="button"
            data-testid="overview-ready-cta"
            class="inline-flex items-center gap-1 font-medium text-primary transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="selectTab('overview')"
          >
            <span>切换查看</span>
            <ArrowRight class="h-3 w-3" />
          </button>
        </div>

        <div
          v-if="activeTab === 'overview' || isPrinting"
          :id="overviewPanelId"
          role="tabpanel"
          :aria-labelledby="overviewTabId"
          data-testid="report-panel-overview"
          class="space-y-5"
        >
          <ExecutiveVerdictCard v-if="view.hasVerdict" id="section-verdict" :verdict="view.verdict" :sources="view.sources" @select-citation="handleSourceClick" />
          <TickerHeader v-if="!plan && view.markets.length" id="section-market" :markets="view.markets" :single-symbol="view.singleSymbol" :requested-ticker="view.requestedTicker" :sources="view.sources" @select-citation="handleSourceClick" />
          <FinancialTrendChart
            v-if="view.valid && financialSeriesList.length"
            id="section-financials"
            :series-list="financialSeriesList"
            :sources="view.sources"
            :evidence="bundle.frozenEvidence"
            :valid="view.valid"
            @select-citation="handleSourceClick"
            @select-unused-evidence="emit('selectUnusedEvidence', $event)"
          />
          <QuantSummaryPanel v-if="!plan" :evidence="bundle.frozenEvidence" :sources="view.sources" @select-citation="handleSourceClick" />
          <AnalystsOverview v-if="view.hasAnalysts" id="section-analysts" :dimensions="view.dimensions" :specialists="view.specialists" :sources="view.sources" @select-citation="handleSourceClick" @open-report="openReport" />
          <BullBearDebate v-if="view.hasDebate" id="section-debate" :debate="view.debate" :sources="view.sources" @select-citation="handleSourceClick" />
          <RiskExecutionPanel v-if="view.hasRisk" id="section-risk" :risk="view.riskExecution" :risk-calculations="view.riskCalculations" :sources="view.sources" @select-citation="handleSourceClick" />
        </div>

        <div
          v-if="activeTab === 'report' || isPrinting"
          :id="reportPanelId"
          role="tabpanel"
          :aria-labelledby="reportTabId"
          data-testid="report-panel-full"
          class="space-y-6"
        >
          <ResearchMarkdown
            :content="bundle.markdown"
            :sources="audit.sources"
            :missing-citations="audit.missingCitations"
            @select-citation="handleSourceClick"
          />
        </div>
      </template>

      <template v-else>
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

        <TickerHeader v-if="!plan && view.markets.length" id="section-market" :markets="view.markets" :single-symbol="view.singleSymbol" :requested-ticker="view.requestedTicker" :sources="view.sources" @select-citation="handleSourceClick" />
        <FinancialTrendChart
          v-if="view.valid && financialSeriesList.length"
          id="section-financials"
          :series-list="financialSeriesList"
          :sources="view.sources"
          :evidence="bundle.frozenEvidence"
          :valid="view.valid"
          @select-citation="handleSourceClick"
          @select-unused-evidence="emit('selectUnusedEvidence', $event)"
        />
        <QuantSummaryPanel v-if="!plan" :evidence="bundle.frozenEvidence" :sources="view.sources" @select-citation="handleSourceClick" />
        <div class="space-y-6">
          <ResearchMarkdown
            :content="bundle.markdown"
            :sources="audit.sources"
            :missing-citations="audit.missingCitations"
            @select-citation="handleSourceClick"
          />
        </div>
      </template>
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

      <footer
        data-testid="report-toolbar"
        class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/60 pt-4 print:hidden"
      >
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div class="flex flex-wrap items-center gap-1.5">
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
              class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              class="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/15"
              @click="emit('openProcess')"
            >
              <ShieldAlert class="h-3.5 w-3.5" />
              已拦截 {{ deniedCount }} 次危险操作
            </button>

            <slot name="toolbar-status" />
          </div>

          <span aria-hidden="true" class="hidden h-3.5 w-px bg-border/70 sm:inline-block" />

          <div class="flex flex-wrap items-center gap-0.5">
            <div data-testid="report-export-actions" class="flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="sm"
                data-testid="copy-markdown-btn"
                title="复制研报 Markdown"
                class="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                @click="copyMarkdown"
              >
                <Check v-if="copied" class="h-3.5 w-3.5 text-primary" />
                <Copy v-else class="h-3.5 w-3.5" />
                {{ copied ? "已复制" : "复制" }}
              </Button>

              <div v-if="!plan" ref="exportMenuRef" class="relative">
                <button
                  ref="exportMenuBtnRef"
                  type="button"
                  data-testid="export-menu-btn"
                  aria-haspopup="menu"
                  :aria-expanded="exportMenuOpen"
                  title="导出研报"
                  class="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  @click="toggleExportMenu"
                >
                  <Download class="h-3.5 w-3.5" />
                  <span>导出</span>
                  <ChevronDown
                    class="h-3 w-3 opacity-70 transition-transform duration-150"
                    :class="{ 'rotate-180': exportMenuOpen }"
                  />
                </button>

                <div
                  v-if="exportMenuOpen"
                  role="menu"
                  data-testid="export-menu"
                  aria-label="导出格式"
                  class="absolute bottom-full left-0 z-30 mb-1.5 min-w-[144px] rounded-xl border border-border/80 bg-popover p-1 text-popover-foreground shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-html-btn"
                    title="导出离线自包含 HTML"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="exportHtml"
                  >
                    <FileCode2 class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>HTML</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-markdown-btn"
                    title="导出 Markdown"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="exportMarkdown"
                  >
                    <Download class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>Markdown</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-pdf-btn"
                    title="打印或导出 PDF"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="exportPdf"
                  >
                    <Printer class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>
            </div>

            <Button
              v-if="!plan && canSaveThesis"
              variant="ghost"
              size="sm"
              data-testid="report-save-thesis-btn"
              title="将本篇研报沉淀为投研逻辑卡"
              class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              @click="emit('saveThesis')"
            >
              <BookmarkPlus class="h-3.5 w-3.5" />
              <span>沉淀逻辑卡</span>
            </Button>

            <Button
              v-if="processEvidenceCount !== null"
              variant="ghost"
              size="sm"
              data-testid="open-process-drawer-btn"
              class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              @click="emit('openProcess')"
            >
              <Terminal class="h-3.5 w-3.5" />
              Trace
            </Button>
          </div>
        </div>

        <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground/80 tabular-nums">
          <span v-if="safeGeneratedAt">{{ safeGeneratedAt }}</span>
          <span v-if="displayModelName">{{ safeGeneratedAt ? "· " : "" }}{{ displayModelName }}</span>
          <span v-if="!plan && audit.sources.length === 0">{{ safeGeneratedAt || displayModelName ? "· " : "" }}0 条来源</span>
          <span v-if="processEvidenceCount !== null" class="sr-only">本轮新增 {{ processEvidenceCount }} 条 · 冻结账本 {{ bundle.frozenEvidence.length }} 条</span>
        </p>
      </footer>
    </div>
  </div>
</template>
