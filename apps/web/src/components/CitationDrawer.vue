<script setup lang="ts">
import { localizeEvidenceTitle, localizeSourceName } from "@/components/CitationReference.vue";
import ResearchMarkdown from "@/components/ResearchMarkdown.vue";
import Badge from "@/components/ui/Badge.vue";
import Sheet from "@/components/ui/Sheet.vue";
import { useBridgeClient } from "@/composables/useBridgeClient";
import { sanitizeDisplayText, sanitizeUrl } from "@/utils/export-report";
import { humanizePayloadField, isHiddenPayloadKey } from "@/utils/finance-glossary";
import {
  formatDateTime,
  formatNumber,
  formatPercent,
  formatPrice,
  isDateOnly,
  isFiniteNumber,
} from "@/utils/format";
import { type CitationSource, type EvidenceRecord, citationsOf } from "@anchor/shared";
import {
  ArrowLeft,
  CalendarClock,
  ChevronDown,
  Database,
  ExternalLink,
  ShieldAlert,
} from "lucide-vue-next";
import { computed, ref, watch } from "vue";

export type CitationDisplayItem = CitationSource | (EvidenceRecord & { n?: number });

interface Props {
  open: boolean;
  citation: CitationDisplayItem | null;
  evidence?: readonly EvidenceRecord[] | undefined;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const SPECIALIST_SOURCE_LABELS: Record<string, string> = {
  "specialist:equity": "权益基本面专家",
  "specialist:macro": "宏观策略专家",
  "specialist:quant": "量化技术专家",
  "specialist:risk": "风险评估专家",
};

const WINDOW_LABELS: Record<string, string> = {
  "1 week": "近1周",
  "1 month": "近1月",
  "3 months": "近3月",
  "6 months": "近6月",
  "year to date": "年初至今",
  "1 year": "近1年",
};

const RAW_PAYLOAD_PREVIEW_LIMIT = 4000;

function isMachineGeneratedSummary(summary: string): boolean {
  return (
    /^Fetched\s+\S+\s+(?:data|response)\s*\(\d+\s*bytes\)/i.test(summary) ||
    /^Computed\s+.+?(?:\s+from\s+ev_[0-9a-f]{8}(?:,\s*ev_[0-9a-f]{8})*)?$/i.test(summary)
  );
}

function isWindowReturnItem(
  item: unknown,
): item is { window: string; from?: unknown; return_pct: number } {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.window === "string" &&
    typeof obj.return_pct === "number" &&
    Number.isFinite(obj.return_pct)
  );
}

function hasAdjustedPriceBasis(payload: Record<string, unknown> | null): boolean {
  if (!payload) return false;
  if (payload.priceBasis === "split_dividend_adjusted") return true;
  const checkList = (items: unknown) =>
    Array.isArray(items) &&
    items.some(
      (p) =>
        p &&
        typeof p === "object" &&
        !Array.isArray(p) &&
        (p as Record<string, unknown>).priceBasis === "split_dividend_adjusted",
    );
  return checkList(payload.priceInputs) || checkList(payload.alignedPriceInputs);
}

const bridge = useBridgeClient();
const nestedCitation = ref<CitationDisplayItem | null>(null);

watch(
  () => [props.open, props.citation] as const,
  () => {
    nestedCitation.value = null;
  },
);

const activeCitation = computed(() => nestedCitation.value ?? props.citation);

const availableEvidence = computed<EvidenceRecord[]>(() => {
  const byId = new Map<string, EvidenceRecord>();
  const sources = props.evidence
    ? props.evidence
    : [...bridge.evidence.value, ...(bridge.report.value?.frozenEvidence ?? [])];
  for (const item of sources) {
    if (!byId.has(item.evidenceId)) {
      byId.set(item.evidenceId, item);
    }
  }
  return [...byId.values()];
});

const citationNumber = computed<number | null>(() => {
  if (!activeCitation.value) {
    return null;
  }
  return "n" in activeCitation.value && typeof activeCitation.value.n === "number"
    ? activeCitation.value.n
    : null;
});

const safeTitle = computed(() => {
  if (!activeCitation.value) {
    return "证据详情";
  }
  return (
    localizeEvidenceTitle(activeCitation.value.title, activeCitation.value.source) ||
    activeCitation.value.evidenceId
  );
});

const safeSource = computed(() => {
  if (!activeCitation.value) {
    return "";
  }
  const clean = sanitizeDisplayText(activeCitation.value.source).trim();
  if (!clean) {
    return "";
  }
  return SPECIALIST_SOURCE_LABELS[clean] ?? localizeSourceName(clean);
});

const safeAsOf = computed(() =>
  activeCitation.value ? formatDateTime(activeCitation.value.asOf) : "",
);

const safeSummary = computed(() =>
  activeCitation.value ? sanitizeDisplayText(activeCitation.value.summary) : "",
);

const safeUrl = computed(() =>
  activeCitation.value ? sanitizeUrl(activeCitation.value.url) : null,
);

const hasRejectedUrl = computed(() => {
  if (!activeCitation.value) {
    return false;
  }
  return (
    typeof activeCitation.value.url === "string" &&
    activeCitation.value.url.trim().length > 0 &&
    safeUrl.value === null
  );
});

const isAgentReport = computed(() => activeCitation.value?.kind === "agent_report");

const specialistReportMarkdown = computed<string | null>(() => {
  if (!activeCitation.value || activeCitation.value.kind !== "agent_report") {
    return null;
  }
  if (
    "rawPayload" in activeCitation.value &&
    activeCitation.value.rawPayload &&
    typeof activeCitation.value.rawPayload === "object" &&
    !Array.isArray(activeCitation.value.rawPayload)
  ) {
    const payload = activeCitation.value.rawPayload as Record<string, unknown>;
    if (typeof payload.report === "string" && payload.report.trim().length > 0) {
      return payload.report;
    }
    if (typeof payload.markdown === "string" && payload.markdown.trim().length > 0) {
      return payload.markdown;
    }
  }
  return null;
});

const renderedAgentMarkdown = computed<string | null>(() => {
  if (!isAgentReport.value || !activeCitation.value) {
    return null;
  }
  if (specialistReportMarkdown.value !== null) {
    return specialistReportMarkdown.value;
  }
  return activeCitation.value.summary.trim().length > 0 ? activeCitation.value.summary : null;
});

const specialistAudit = computed(() => {
  if (!renderedAgentMarkdown.value) {
    return null;
  }
  return citationsOf(renderedAgentMarkdown.value, availableEvidence.value);
});

function handleSelectNestedCitation(source: CitationSource): void {
  const match = availableEvidence.value.find((item) => item.evidenceId === source.evidenceId);
  nestedCitation.value = match ? { ...match, n: source.n } : source;
}

interface MacroPeriodRow {
  date: string;
  period: string;
  value: string;
  exact?: string;
}

function isMacroPeriodItem(item: unknown): item is Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.observationAt === "string" ||
    (typeof obj.date === "string" && ("value" in obj || typeof obj.period === "string"))
  );
}

function macroDateOf(item: Record<string, unknown>): string {
  if (typeof item.date === "string" && item.date.trim().length > 0) {
    return item.date.trim();
  }
  if (typeof item.observationAt === "string" && item.observationAt.trim().length > 0) {
    return item.observationAt.trim().slice(0, 10);
  }
  if (typeof item.period === "string" && item.period.trim().length > 0) {
    return item.period.trim();
  }
  return "";
}

const rawPayloadObj = computed<Record<string, unknown> | null>(() => {
  if (!activeCitation.value || activeCitation.value.kind === "agent_report") {
    return null;
  }
  if (
    "rawPayload" in activeCitation.value &&
    activeCitation.value.rawPayload &&
    typeof activeCitation.value.rawPayload === "object" &&
    !Array.isArray(activeCitation.value.rawPayload)
  ) {
    return activeCitation.value.rawPayload as Record<string, unknown>;
  }
  return null;
});

const isAdjustedComputePrice = computed(
  () => activeCitation.value?.kind === "compute" && hasAdjustedPriceBasis(rawPayloadObj.value),
);

const adjustedLastClose = computed<{ value: string; exact: string } | null>(() => {
  if (!isAdjustedComputePrice.value || !rawPayloadObj.value) {
    return null;
  }
  const raw = rawPayloadObj.value.last_close;
  if (typeof raw !== "number" || !isFiniteNumber(raw)) {
    return null;
  }
  const currency =
    typeof rawPayloadObj.value.currency === "string" ? rawPayloadObj.value.currency : undefined;
  return {
    value: currency ? formatPrice(raw, currency) : formatNumber(raw),
    exact: String(raw),
  };
});

const inputEvidenceIds = computed<string[]>(() => {
  const ids = rawPayloadObj.value?.inputEvidenceIds;
  if (!Array.isArray(ids)) {
    return [];
  }
  return ids
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => sanitizeDisplayText(item.trim()));
});

const rawPayloadPreview = computed<string | null>(() => {
  if (isAgentReport.value || !rawPayloadObj.value) {
    return null;
  }
  if (Object.keys(rawPayloadObj.value).length === 0) {
    return null;
  }
  try {
    const text = JSON.stringify(rawPayloadObj.value, null, 2);
    if (!text) return null;
    return text.length > RAW_PAYLOAD_PREVIEW_LIMIT
      ? `${text.slice(0, RAW_PAYLOAD_PREVIEW_LIMIT)}\n…（已截断，仅展示前 ${RAW_PAYLOAD_PREVIEW_LIMIT} 字符）`
      : text;
  } catch {
    return null;
  }
});

const macroPeriods = computed<MacroPeriodRow[]>(() => {
  const rawObj = rawPayloadObj.value;
  const rawPeriods = rawObj?.periods;
  if (
    !Array.isArray(rawPeriods) ||
    rawPeriods.length === 0 ||
    !rawPeriods.every(isMacroPeriodItem)
  ) {
    return [];
  }
  const unit = typeof rawObj?.unit === "string" ? rawObj.unit.trim() : "";
  const sorted = [...rawPeriods].sort((a, b) => macroDateOf(b).localeCompare(macroDateOf(a)));
  return sorted.map((item) => {
    const date = macroDateOf(item);
    const period = typeof item.period === "string" ? item.period.trim() : date;
    const rawVal = item.value;
    const displayVal =
      typeof rawVal === "number" && Number.isFinite(rawVal)
        ? `${formatNumber(rawVal)}${unit === "%" ? "%" : ""}`
        : "—";
    return {
      date: sanitizeDisplayText(date || period || "—"),
      period: sanitizeDisplayText(period || date || "—"),
      value: displayVal,
      ...(typeof rawVal === "number" && Number.isFinite(rawVal) ? { exact: String(rawVal) } : {}),
    };
  });
});

const details = computed(() => {
  const rows: { key: string; label: string; value: string; exact?: string }[] = [];
  const seenLabelValues = new Set<string>();
  function pushRow(row: { key: string; label: string; value: string; exact?: string }): void {
    const dedupKey = `${row.label}\u0000${row.value}`;
    if (seenLabelValues.has(dedupKey)) return;
    seenLabelValues.add(dedupKey);
    rows.push(row);
  }
  if (!activeCitation.value || activeCitation.value.kind === "agent_report") {
    return rows;
  }
  const rawObj = rawPayloadObj.value;
  const currency = typeof rawObj?.currency === "string" ? rawObj.currency : undefined;
  const unit = typeof rawObj?.unit === "string" ? rawObj.unit.trim() : "";
  const activeRawSource = sanitizeDisplayText(activeCitation.value.source).trim();
  const activeSafeSource = safeSource.value;
  function visit(value: unknown, key: string): void {
    if (rows.length >= 100) return;
    if (key && isHiddenPayloadKey(key)) return;
    if (key === "asOf" || key === "sourceUrl") return;
    if (isAdjustedComputePrice.value && key === "last_close") return;
    if (key === "source" && typeof value === "string") {
      const trimmed = value.trim();
      const localized = localizeSourceName(trimmed);
      if (
        trimmed === activeRawSource ||
        trimmed === activeSafeSource ||
        localized === activeSafeSource
      ) {
        return;
      }
    }
    if (typeof value === "number" || typeof value === "string") {
      const formatted = humanizePayloadField(key, value, currency);
      if (!formatted.hidden) {
        pushRow({ key, label: formatted.label, value: formatted.value });
      }
    } else if (Array.isArray(value)) {
      if (
        (key === "windows" || key.endsWith(".windows")) &&
        value.length > 0 &&
        value.every(isWindowReturnItem)
      ) {
        for (const [index, item] of value.entries()) {
          const rawWindow = item.window.trim().toLowerCase();
          const winLabel = WINDOW_LABELS[rawWindow] ?? sanitizeDisplayText(item.window.trim());
          const fromStr =
            typeof item.from === "string" && item.from.trim().length > 0
              ? `自 ${sanitizeDisplayText(item.from.trim())}`
              : undefined;
          pushRow({
            key: `${key}[${index}]`,
            label: `${winLabel}收益率`,
            value: formatPercent(item.return_pct, false),
            ...(fromStr ? { exact: fromStr } : {}),
          });
        }
        return;
      }
      // Handle FRED / macro:series periods[] arrays with a clean summary instead of dozens of raw keys
      if (
        (key === "periods" || key.endsWith(".periods")) &&
        value.length > 0 &&
        value.every(isMacroPeriodItem)
      ) {
        const sortedAsc = [...value].sort((a, b) => macroDateOf(a).localeCompare(macroDateOf(b)));
        const earliest = sortedAsc[0];
        const latest =
          [...sortedAsc]
            .reverse()
            .find((item) => typeof item.value === "number" && Number.isFinite(item.value)) ??
          sortedAsc.at(-1);
        const earliestDate = earliest ? macroDateOf(earliest) : "";
        const latestDate = latest ? macroDateOf(latest) : "";
        const latestVal =
          latest && typeof latest.value === "number" && Number.isFinite(latest.value)
            ? `${formatNumber(latest.value)}${unit === "%" ? "%" : ""}`
            : "—";
        pushRow({
          key: `${key}.latestValue`,
          label: "最新观测值",
          value: latestVal,
          ...(latest && typeof latest.value === "number" ? { exact: String(latest.value) } : {}),
        });
        if (latestDate) {
          pushRow({
            key: `${key}.latestDate`,
            label: "最新观测日期",
            value: sanitizeDisplayText(latestDate),
          });
        }
        pushRow({
          key: `${key}.range`,
          label: "样本区间",
          value:
            earliestDate && latestDate
              ? `共 ${value.length} 期，${sanitizeDisplayText(earliestDate)} ~ ${sanitizeDisplayText(latestDate)}`
              : `共 ${value.length} 期`,
        });
        return;
      }
      // Handle string arrays like missingPeriods cleanly
      if (
        (key === "missingPeriods" || key.endsWith(".missingPeriods")) &&
        value.every((item) => typeof item === "string")
      ) {
        if (value.length > 0) {
          pushRow({
            key,
            label: "缺失期数",
            value: `共 ${value.length} 期`,
          });
        }
        return;
      }
      // Collapse date string arrays (e.g. dates, adjusted.dates, possibleGapDates) into a concise summary
      if (value.length > 0 && value.every((item) => typeof item === "string" && isDateOnly(item))) {
        const dates = value as string[];
        const formattedKey = humanizePayloadField(key || "dates", "", currency);
        if (!formattedKey.hidden) {
          const leaf = key.split(".").at(-1) ?? key;
          const isGapList =
            leaf === "possibleGapDates" ||
            leaf === "missingAdjustedDates" ||
            leaf === "missingObservationDates" ||
            leaf === "excludedDates";
          const summaryValue = isGapList
            ? `共 ${dates.length} 日（${dates.slice(0, 3).join("、")}${dates.length > 3 ? "…" : ""}）`
            : dates.length === 1
              ? (dates[0] ?? "")
              : `共 ${dates.length} 个交易日（${dates[0]} ~ ${dates[dates.length - 1]}）`;
          pushRow({
            key: key || "dates",
            label: formattedKey.label,
            value: summaryValue,
          });
        }
        return;
      }
      // Handle structured financial indicator arrays (e.g., Longbridge financial_report indicators)
      if (
        value.length > 0 &&
        value.every(
          (item) =>
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            ("indicator_value" in item || "indicator_name" in item),
        )
      ) {
        for (const [index, rawItem] of value.entries()) {
          const item = rawItem as Record<string, unknown>;
          const rawName =
            (typeof item.indicator_name === "string" && item.indicator_name.trim()) ||
            (typeof item.name === "string" && item.name.trim()) ||
            (typeof item.code === "string" && item.code.trim()) ||
            `财务指标 ${index + 1}`;
          const rawVal = item.indicator_value ?? item.value;
          const itemUnit = typeof item.unit === "string" ? item.unit.trim() : "";
          const numVal =
            typeof rawVal === "number"
              ? rawVal
              : typeof rawVal === "string" && /^-?\d+(?:\.\d+)?$/.test(rawVal.trim())
                ? Number(rawVal.trim())
                : null;
          let displayVal =
            numVal !== null
              ? Math.abs(numVal) >= 1e8
                ? `${(numVal / 1e8).toFixed(2)} 亿`
                : formatNumber(numVal)
              : typeof rawVal === "string"
                ? rawVal.trim()
                : "—";
          if (itemUnit && displayVal !== "—" && !displayVal.includes(itemUnit)) {
            displayVal += ` ${sanitizeDisplayText(itemUnit)}`;
          }
          const rawYoy = item.yoy;
          const numYoy =
            typeof rawYoy === "number"
              ? rawYoy
              : typeof rawYoy === "string" && /^-?\d+(?:\.\d+)?$/.test(rawYoy.trim())
                ? Number(rawYoy.trim())
                : null;
          if (numYoy !== null && Number.isFinite(numYoy)) {
            const pct = Math.abs(numYoy) <= 5 ? numYoy * 100 : numYoy;
            displayVal += `（同比 ${pct > 0 ? "+" : ""}${pct.toFixed(2)}%）`;
          }
          pushRow({
            key: `${key}[${index}]`,
            label: sanitizeDisplayText(rawName),
            value: displayVal,
            ...(rawVal !== undefined ? { exact: String(rawVal) } : {}),
          });
        }
        return;
      }
      if (
        value.length > 0 &&
        value.every((item) => typeof item === "number" && Number.isFinite(item))
      ) {
        const nums = value as number[];
        const minVal = Math.min(...nums);
        const maxVal = Math.max(...nums);
        const formattedKey = humanizePayloadField(key || "series", "", currency);
        if (!formattedKey.hidden) {
          pushRow({
            key: key || "series",
            label:
              formattedKey.label === "value" || !formattedKey.label
                ? "数值序列"
                : formattedKey.label,
            value: `共 ${nums.length} 项（${formatNumber(minVal)} ~ ${formatNumber(maxVal)}）`,
          });
        }
        return;
      }
      for (const [index, item] of value.entries()) visit(item, `${key}[${index}]`);
    } else if (value && typeof value === "object") {
      for (const [field, item] of Object.entries(value))
        visit(item, key ? `${key}.${field}` : field);
    }
  }
  if ("rawPayload" in activeCitation.value) {
    const payload = activeCitation.value.rawPayload;
    if (
      activeCitation.value.kind === "compute" &&
      activeCitation.value.source === "quant:indicators" &&
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload)
    ) {
      const { results, ...rest } = payload as Record<string, unknown>;
      // The server exposes only the RSI latest observation in this results array.
      if (Array.isArray(results)) {
        for (const result of results) {
          if (result?.name !== "rsi" || !Array.isArray(result.lines)) continue;
          for (const line of result.lines) {
            if (
              typeof line?.column !== "string" ||
              !/^rsi_[1-9]\d*$/.test(line.column) ||
              !isFiniteNumber(line.latest?.value) ||
              typeof line.latest?.date !== "string" ||
              !isDateOnly(line.latest.date)
            )
              continue;
            pushRow({
              key: line.column,
              label: line.column,
              value: formatNumber(line.latest.value),
              exact: String(line.latest.value),
            });
            pushRow({
              key: `${line.column} 观测日期`,
              label: `${line.column} 观测日期`,
              value: line.latest.date,
            });
          }
        }
      }
      visit(rest, "");
    } else visit(payload, "");
  }
  return rows;
});

const kindLabel = computed(() => {
  if (!activeCitation.value) {
    return "";
  }
  switch (activeCitation.value.kind) {
    case "compute":
      return "量化计算";
    case "data_gap":
      return "数据缺口";
    case "agent_report":
      return "专家报告";
    default:
      return "原始数据";
  }
});
</script>

<template>
  <Sheet
    :open="open"
    side="right"
    :title="safeTitle"
    :description="isAgentReport ? '专项研究分析报告与引用溯源' : '数据来源与原始核验'"
    :class="isAgentReport ? 'overflow-y-auto break-words sm:max-w-xl' : 'overflow-y-auto break-words sm:max-w-md'"
    @update:open="emit('update:open', $event)"
  >
    <div v-if="activeCitation" data-testid="citation-drawer" class="space-y-4">
      <button
        v-if="nestedCitation !== null"
        type="button"
        data-testid="citation-back-to-report"
        class="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        @click="nestedCitation = null"
      >
        <ArrowLeft class="h-3.5 w-3.5" />
        <span>返回专项报告</span>
      </button>

      <div class="flex flex-wrap items-center gap-2">
        <Badge v-if="citationNumber !== null" data-testid="citation-number-badge">
          [{{ citationNumber }}]
        </Badge>
        <Badge variant="secondary" data-testid="citation-kind-badge">
          {{ kindLabel }}
        </Badge>
      </div>

      <dl class="space-y-3 rounded-lg border bg-muted/25 p-3.5 text-sm">
        <div class="space-y-0.5">
          <dt class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Database class="h-3.5 w-3.5" />
            <span>数据来源</span>
          </dt>
          <dd data-testid="citation-source" class="font-medium text-foreground">
            {{ safeSource || "未知来源" }}
          </dd>
        </div>

        <div class="space-y-0.5">
          <dt class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarClock class="h-3.5 w-3.5" />
            <span>数据截止时间</span>
          </dt>
          <dd
            data-testid="citation-as-of"
            class="font-mono text-xs text-foreground tabular-nums"
            :title="activeCitation.asOf ? sanitizeDisplayText(activeCitation.asOf) : undefined"
          >
            <span>{{ safeAsOf || "未记录" }}</span>
            <span v-if="activeCitation.asOf && safeAsOf !== activeCitation.asOf" class="sr-only"> ({{ sanitizeDisplayText(activeCitation.asOf) }})</span>
          </dd>
        </div>
      </dl>

      <div v-if="isAgentReport" class="space-y-1.5">
        <h4 class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {{ specialistReportMarkdown !== null ? "专项研究正文" : "证据摘要" }}
        </h4>
        <div
          v-if="renderedAgentMarkdown && specialistAudit"
          data-testid="citation-specialist-report"
          class="rounded-md border bg-background p-4"
        >
          <ResearchMarkdown
            :content="renderedAgentMarkdown"
            :sources="specialistAudit.sources"
            :missing-citations="specialistAudit.missingCitations"
            @select-citation="handleSelectNestedCitation"
          />
        </div>
        <p
          v-else
          data-testid="citation-summary"
          class="rounded-md border bg-background p-3 text-sm leading-relaxed text-foreground"
        >
          暂无摘要说明。
        </p>
      </div>

      <template v-else>
        <div v-if="safeSummary && !isMachineGeneratedSummary(safeSummary)" class="space-y-1.5">
          <h4 class="text-xs font-medium uppercase tracking-wide text-muted-foreground">数据摘要</h4>
          <p
            data-testid="citation-summary"
            class="rounded-md border bg-background p-3 text-sm leading-relaxed text-foreground"
          >
            {{ safeSummary }}
          </p>
        </div>

        <details class="group rounded-md border p-3 text-sm" open>
          <summary class="flex cursor-pointer list-none items-center justify-between gap-2 select-none font-medium [&::-webkit-details-marker]:hidden">
            <span>关键数据指标</span>
            <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />
          </summary>
          <dl v-if="details.length" data-testid="citation-values" class="mt-2 space-y-1">
            <div v-for="row in details" :key="row.key" class="flex flex-wrap justify-between gap-2 border-b border-border/50 py-1.5 text-xs break-all last:border-b-0">
              <dt class="text-muted-foreground" :title="row.key">{{ row.label }}</dt><dd class="font-mono font-medium tabular-nums" :title="row.exact">{{ row.value }}</dd>
            </div>
          </dl>
          <p v-else class="mt-2 text-xs text-muted-foreground">此来源暂无可展示的结构化指标。</p>
        </details>

        <details
          v-if="macroPeriods.length > 0"
          data-testid="citation-macro-periods"
          class="group rounded-md border p-3 text-sm"
        >
          <summary class="flex cursor-pointer list-none items-center justify-between gap-2 select-none text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span>查看全部 {{ macroPeriods.length }} 期观测明细</span>
            <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />
          </summary>
          <dl class="mt-2 max-h-60 space-y-1 overflow-y-auto pr-1">
            <div
              v-for="(item, idx) in macroPeriods"
              :key="`${item.date}-${idx}`"
              class="flex items-center justify-between gap-2 border-b border-border/40 py-1 text-xs last:border-b-0"
            >
              <dt class="font-mono text-muted-foreground tabular-nums">{{ item.date }}</dt>
              <dd class="font-mono font-medium tabular-nums" :title="item.exact">{{ item.value }}</dd>
            </div>
          </dl>
        </details>
      </template>

      <div v-if="!isAgentReport" class="space-y-1.5" data-testid="citation-url-section">
        <h4 class="text-xs font-medium uppercase tracking-wide text-muted-foreground">原文链接</h4>
        <a
          v-if="safeUrl !== null"
          :href="safeUrl"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="citation-safe-link"
          class="inline-flex items-start gap-1.5 break-all rounded-md border bg-muted/30 px-3 py-2 text-xs text-primary underline hover:bg-muted/60"
        >
          <ExternalLink class="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{{ safeUrl }}</span>
        </a>

        <div
          v-else-if="hasRejectedUrl"
          data-testid="citation-unsafe-url"
          class="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
        >
          <ShieldAlert class="h-4 w-4 shrink-0" />
          <span>原文链接因安全策略已拦截（仅允许 http / https 协议）</span>
        </div>

        <p v-else data-testid="citation-no-url" class="text-xs text-muted-foreground">
          该证据无外部链接。
        </p>
      </div>

      <details
        data-testid="citation-technical-details"
        class="group rounded-md border border-border/60 bg-muted/15 p-3 text-xs"
      >
        <summary class="flex cursor-pointer list-none items-center justify-between gap-2 select-none font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <span>技术详情（证据编号与原始核验）</span>
          <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />
        </summary>
        <dl class="mt-2.5 space-y-2 border-t border-border/50 pt-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <dt class="text-muted-foreground">证据编号</dt>
            <dd data-testid="citation-evidence-id" class="font-mono text-foreground">{{ activeCitation.evidenceId }}</dd>
          </div>
          <div
            v-if="!isAgentReport && adjustedLastClose"
            class="flex flex-wrap items-center justify-between gap-2"
          >
            <dt class="text-muted-foreground">后复权计算基准价（非当前市价）</dt>
            <dd class="font-mono font-medium tabular-nums text-foreground" :title="adjustedLastClose.exact">
              {{ adjustedLastClose.value }}
            </dd>
          </div>
          <div
            v-if="!isAgentReport && inputEvidenceIds.length > 0"
            class="flex flex-wrap items-center justify-between gap-2"
          >
            <dt class="text-muted-foreground">输入证据编号</dt>
            <dd class="font-mono text-foreground">{{ inputEvidenceIds.join(", ") }}</dd>
          </div>
        </dl>
        <div v-if="!isAgentReport && rawPayloadPreview !== null" class="mt-2.5 space-y-1">
          <p class="text-muted-foreground">原始载荷预览</p>
          <pre
            data-testid="citation-raw-payload"
            class="max-h-48 overflow-auto rounded border bg-background/80 p-2 font-mono text-[11px] leading-relaxed text-foreground/90 whitespace-pre-wrap break-all"
          >{{ rawPayloadPreview }}</pre>
        </div>
      </details>
    </div>

    <p v-else class="text-sm text-muted-foreground">未选择任何引用证据。</p>
  </Sheet>
</template>
