<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import Sheet from "@/components/ui/Sheet.vue";
import { sanitizeDisplayText, sanitizeUrl } from "@/utils/export-report";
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

const safeAsOf = computed(() => (props.citation ? sanitizeDisplayText(props.citation.asOf) : ""));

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

const kindLabel = computed(() => {
  if (!props.citation) {
    return "";
  }
  switch (props.citation.kind) {
    case "compute":
      return "量化计算";
    case "data_gap":
      return "数据缺口";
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
    class="overflow-y-auto sm:max-w-md"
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
            <span>拉取时间 (asOf)</span>
          </dt>
          <dd data-testid="citation-as-of" class="font-mono text-xs text-foreground">
            {{ safeAsOf || "未记录" }}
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
