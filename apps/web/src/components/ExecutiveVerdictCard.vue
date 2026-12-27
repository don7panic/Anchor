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
</script>
<template>
  <section data-testid="executive-verdict" class="mercury-surface overflow-hidden">
    <div class="border-b border-border/60 bg-accent/45 px-5 py-4 sm:px-6 sm:py-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-primary">投委会结论</h2>
        <span class="rounded-full bg-card/80 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">AI 综合研判</span>
      </div>
      <div class="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div class="min-w-0">
          <p class="text-[11px] text-muted-foreground">投资评级</p>
          <p data-testid="verdict-rating" class="research-heading mt-0.5 text-3xl font-normal leading-tight tracking-tight sm:text-[34px]" :class="verdict?.rating === 'buy' ? 'text-bull' : verdict?.rating === 'avoid' ? 'text-bear' : 'text-foreground'">{{ verdict?.rating ? ratings[verdict.rating] : '未覆盖' }}</p>
        </div>
        <dl class="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <div><dt class="text-[11px] text-muted-foreground">建议仓位</dt><dd data-testid="verdict-position" class="mt-0.5 text-base font-medium tabular-nums">{{ verdict?.positionPct == null ? '未覆盖' : formatPercent(verdict.positionPct, false) }}</dd></div>
          <div><dt class="text-[11px] text-muted-foreground">主观置信度（模型评估）</dt><dd data-testid="verdict-confidence" class="mt-0.5 text-base font-medium tabular-nums">{{ verdict?.confidence == null ? '未覆盖' : formatPercent(verdict.confidence, false) }}</dd></div>
        </dl>
      </div>
      <p class="mt-3.5 break-words text-sm leading-relaxed text-foreground/95 sm:text-[15px]" data-testid="verdict-summary">{{ verdict ? sanitizeDisplayText(verdict.summary) : '本轮未提供结构化投资结论，请查看完整研报。' }} <ReportReferences v-if="verdict" :ids="verdict.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
    </div>
    <div class="grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
      <section v-for="section in sections" :key="section.label" :class="section.numbered ? 'sm:col-span-2' : ''">
        <h3 class="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{{ section.label }}</h3>
        <p v-if="!section.claims?.length" class="text-sm text-muted-foreground">未覆盖</p>
        <ol v-else class="space-y-2.5">
          <li v-for="(claim, index) in section.claims" :key="index" class="flex min-w-0 items-start gap-2.5 text-sm leading-relaxed">
            <span aria-hidden="true" class="mt-0.5 shrink-0 font-mono text-xs font-medium text-primary">{{ section.numbered ? String(index + 1) + '.' : '•' }}</span>
            <span class="min-w-0 break-words">{{ sanitizeDisplayText(claim.text) }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></span>
          </li>
        </ol>
      </section>
    </div>
  </section>
</template>
