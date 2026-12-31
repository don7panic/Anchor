<script setup lang="ts">
import ReportReferences from "@/components/ReportReferences.vue";
import type { Verdict } from "@/utils/adapters/research-report";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatPercent } from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { computed } from "vue";
const props = defineProps<{ verdict?: Verdict | undefined; sources: readonly CitationSource[] }>();
const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();
const ratings = { buy: "买入", hold: "持有", avoid: "回避", neutral: "中性" };
const sections = computed(() => [
  { label: "核心逻辑", claims: props.verdict?.theses?.slice(0, 3), numbered: true },
  { label: "主要风险", claims: props.verdict?.risks, numbered: false },
  { label: "失效条件", claims: props.verdict?.thesisKillers, numbered: false },
]);
const visibleSections = computed(() =>
  sections.value.filter((section) => (section.claims?.length ?? 0) > 0),
);
const hasTopMetrics = computed(
  () =>
    props.verdict?.rating != null ||
    props.verdict?.positionPct != null ||
    props.verdict?.confidence != null,
);
const hasSecondaryMetrics = computed(
  () => props.verdict?.positionPct != null || props.verdict?.confidence != null,
);
const hasOnlyOneUnnumbered = computed(
  () => visibleSections.value.length === 1 && !visibleSections.value[0]?.numbered,
);
const summaryText = computed(() =>
  props.verdict ? sanitizeDisplayText(props.verdict.summary) : "",
);
</script>
<template>
  <section v-if="verdict" data-testid="executive-verdict" class="mercury-surface overflow-hidden">
    <div class="bg-accent/45 px-5 py-4 sm:px-6 sm:py-5" :class="visibleSections.length ? 'border-b border-border/60' : ''">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-primary">投委会结论</h2>
        <span class="rounded-full bg-card/80 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">AI 综合研判</span>
      </div>
      <div v-if="hasTopMetrics" class="mt-3.5 flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div v-if="verdict.rating != null" class="min-w-0">
          <p class="text-[11px] leading-4 text-muted-foreground">投资评级</p>
          <p data-testid="verdict-rating" class="research-heading mt-1 text-2xl font-normal leading-none tracking-tight sm:text-[30px]" :class="verdict.rating === 'buy' ? 'text-bull' : verdict.rating === 'avoid' ? 'text-bear' : 'text-foreground'">{{ ratings[verdict.rating] }}</p>
        </div>
        <dl v-if="hasSecondaryMetrics" class="flex flex-wrap items-start gap-x-6 gap-y-2">
          <div v-if="verdict.positionPct != null"><dt class="text-[11px] leading-4 text-muted-foreground">建议仓位</dt><dd data-testid="verdict-position" class="mt-1 text-xl font-medium leading-none tracking-tight tabular-nums sm:text-2xl">{{ formatPercent(verdict.positionPct, false) }}</dd></div>
          <div v-if="verdict.confidence != null"><dt class="text-[11px] leading-4 text-muted-foreground">主观置信度（模型评估）</dt><dd data-testid="verdict-confidence" class="mt-1 text-xl font-medium leading-none tracking-tight tabular-nums sm:text-2xl">{{ formatPercent(verdict.confidence, false) }}</dd></div>
        </dl>
      </div>
      <p v-if="summaryText || verdict.evidenceIds.length" class="mt-3.5 break-words text-sm leading-relaxed text-foreground/95 sm:text-[15px]" data-testid="verdict-summary">{{ summaryText }} <ReportReferences :ids="verdict.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
    </div>
    <div v-if="visibleSections.length" class="grid gap-5 p-5 sm:p-6" :class="hasOnlyOneUnnumbered ? 'grid-cols-1' : 'sm:grid-cols-2'">
      <section v-for="section in visibleSections" :key="section.label" :class="section.numbered ? 'sm:col-span-2' : ''">
        <h3 class="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{{ section.label }}</h3>
        <ol class="space-y-2.5">
          <li v-for="(claim, index) in section.claims" :key="index" class="flex min-w-0 items-start gap-2.5 text-sm leading-relaxed">
            <span aria-hidden="true" class="mt-0.5 shrink-0 font-mono text-xs font-medium text-primary">{{ section.numbered ? String(index + 1) + '.' : '•' }}</span>
            <span class="min-w-0 break-words">{{ sanitizeDisplayText(claim.text) }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></span>
          </li>
        </ol>
      </section>
    </div>
  </section>
</template>
