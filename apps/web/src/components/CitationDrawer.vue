<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import Sheet from "@/components/ui/Sheet.vue";
import { sanitizeDisplayText, sanitizeUrl } from "@/utils/export-report";
import { humanizePayloadField } from "@/utils/finance-glossary";
import { formatDateTime, formatNumber, isDateOnly, isFiniteNumber } from "@/utils/format";
import type { CitationSource, EvidenceRecord } from "@anchor/shared";
import { CalendarClock, Database, ExternalLink, ShieldAlert } from "lucide-vue-next";
import { computed } from "vue";

export type CitationDisplayItem = CitationSource | (EvidenceRecord & { n?: number });

interface Props {
  open: boolean;
  citation: CitationDisplayItem | null;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const citationNumber = computed<number | null>(() => {
  if (!props.citation) {
    return null;
  }
  return "n" in props.citation && typeof props.citation.n === "number" ? props.citation.n : null;
});

const safeTitle = computed(() => {
  if (!props.citation) {
    return "证据详情";
  }
  return sanitizeDisplayText(props.citation.title) || props.citation.evidenceId;
});

const safeSource = computed(() =>
  props.citation ? sanitizeDisplayText(props.citation.source) : "",
);

const safeAsOf = computed(() => (props.citation ? formatDateTime(props.citation.asOf) : ""));

const safeSummary = computed(() =>
  props.citation ? sanitizeDisplayText(props.citation.summary) : "",
);

const safeUrl = computed(() => (props.citation ? sanitizeUrl(props.citation.url) : null));

const hasRejectedUrl = computed(() => {
  if (!props.citation) {
    return false;
  }
  return (
    typeof props.citation.url === "string" &&
    props.citation.url.trim().length > 0 &&
    safeUrl.value === null
  );
});

const details = computed(() => {
  const rows: { key: string; label: string; value: string; exact?: string }[] = [];
  const rawObj =
    props.citation &&
    "rawPayload" in props.citation &&
    props.citation.rawPayload &&
    typeof props.citation.rawPayload === "object"
      ? (props.citation.rawPayload as Record<string, unknown>)
      : null;
  const currency = typeof rawObj?.currency === "string" ? rawObj.currency : undefined;
  function visit(value: unknown, key: string): void {
    if (rows.length >= 100) return;
    if (typeof value === "number" || typeof value === "string") {
      const formatted = humanizePayloadField(key, value, currency);
      if (!formatted.hidden) {
        rows.push({ key, label: formatted.label, value: formatted.value });
      }
    } else if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) visit(item, `${key}[${index}]`);
    } else if (value && typeof value === "object") {
      for (const [field, item] of Object.entries(value))
        visit(item, key ? `${key}.${field}` : field);
    }
  }
  if (props.citation && "rawPayload" in props.citation) {
    const payload = props.citation.rawPayload;
    if (
      props.citation.kind === "compute" &&
      props.citation.source === "quant:indicators" &&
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
            rows.push({
              key: line.column,
              label: line.column,
              value: formatNumber(line.latest.value),
              exact: String(line.latest.value),
            });
            rows.push({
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
  if (!props.citation) {
    return "";
  }
  switch (props.citation.kind) {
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
    description="冻结证据元数据与安全链接核验"
    class="overflow-y-auto break-words sm:max-w-md"
    @update:open="emit('update:open', $event)"
  >
    <div v-if="citation" data-testid="citation-drawer" class="space-y-4">
      <div class="flex flex-wrap items-center gap-2">
        <Badge v-if="citationNumber !== null" data-testid="citation-number-badge">
          [{{ citationNumber }}]
        </Badge>
        <Badge variant="outline" data-testid="citation-evidence-id" class="font-mono">
          {{ citation.evidenceId }}
        </Badge>
        <Badge variant="secondary" data-testid="citation-kind-badge">
          {{ kindLabel }}
        </Badge>
      </div>

      <dl class="space-y-3 rounded-md border bg-muted/30 p-3.5 text-sm">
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
          <dd data-testid="citation-as-of" class="font-mono text-xs text-foreground">
            <span>{{ safeAsOf || "未记录" }}</span>
            <span v-if="citation.asOf && safeAsOf !== citation.asOf" class="ml-1.5 text-[10px] text-muted-foreground">({{ sanitizeDisplayText(citation.asOf) }})</span>
          </dd>
        </div>
      </dl>

      <div class="space-y-1.5">
        <h4 class="text-xs font-medium uppercase tracking-wide text-muted-foreground">证据摘要</h4>
        <p
          data-testid="citation-summary"
          class="rounded-md border bg-background p-3 text-sm leading-relaxed text-foreground"
        >
          {{ safeSummary || "暂无摘要说明。" }}
        </p>
      </div>

      <details class="rounded-md border p-3 text-sm" open>
        <summary class="cursor-pointer font-medium">关键冻结数值</summary>
        <dl v-if="details.length" data-testid="citation-values" class="mt-2 space-y-1">
          <div v-for="row in details" :key="row.key" class="flex flex-wrap justify-between gap-2 border-b py-1 break-all">
            <dt class="text-muted-foreground" :title="row.key">{{ row.label }}</dt><dd class="font-mono font-medium tabular-nums" :title="row.exact">{{ row.value }}</dd>
          </div>
        </dl>
        <p v-else class="text-muted-foreground">此来源无可安全展示的结构化数值。</p>
        <p class="mt-2 text-xs text-muted-foreground">仅展示允许公开的字段与有限样本，非完整原始响应。</p>
      </details>
      <div class="space-y-1.5" data-testid="citation-url-section">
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
    </div>

    <p v-else class="text-sm text-muted-foreground">未选择任何引用证据。</p>
  </Sheet>
</template>
