<script setup lang="ts">
import MetricTooltip from "@/components/MetricTooltip.vue";
import ReportReferences from "@/components/ReportReferences.vue";
import type { RiskCalculationView, RiskExecution } from "@/utils/adapters/research-report";
import { formatDateTime, formatPercent, formatPrice } from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { computed } from "vue";

const props = defineProps<{
  risk?: RiskExecution | undefined;
  riskCalculations: readonly RiskCalculationView[];
  sources: readonly CitationSource[];
}>();
const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();
const profiles = [
  { id: "aggressive", label: "激进视角" },
  { id: "balanced", label: "均衡视角" },
  { id: "conservative", label: "保守视角" },
] as const;
const scenarios = computed(() =>
  profiles.map((profile) => {
    const matches = props.risk?.scenarios.filter((item) => item.profile === profile.id) ?? [];
    return { ...profile, scenario: matches.length === 1 ? matches[0] : undefined };
  }),
);
function percent(value: number | null | undefined) {
  return value == null ? "未提供" : formatPercent(value, false);
}
</script>

<template>
  <section data-testid="risk-execution-panel" class="space-y-3.5">
    <h2 class="research-heading text-xl font-semibold">风控与执行</h2>
    <div v-if="!risk" class="mercury-surface p-5 text-sm text-muted-foreground sm:p-6">本轮未提供结构化风控与执行建议。</div>
    <template v-else>
      <p class="text-xs leading-relaxed text-muted-foreground">以下为研究报告中的情景假设与建议。</p>
      <div class="grid gap-3.5 sm:grid-cols-3">
        <article v-for="item in scenarios" :key="item.id" :data-testid="'risk-' + item.id" class="mercury-surface min-w-0 p-5">
          <h3 class="border-b border-border/60 pb-2.5 text-sm font-semibold">{{ item.label }}</h3>
          <dl class="mt-3.5 space-y-3 text-sm">
            <div><dt class="text-[11px] text-muted-foreground">建议仓位</dt><dd class="mt-0.5 break-words font-semibold tabular-nums" data-testid="risk-position">{{ percent(item.scenario?.positionPct) }}</dd></div>
            <div><dt class="text-[11px] text-muted-foreground">建议止损价</dt><dd class="mt-0.5 break-words font-semibold tabular-nums" data-testid="risk-stop-price">{{ item.scenario?.stopPrice != null && item.scenario.stopPriceCurrency ? formatPrice(item.scenario.stopPrice, item.scenario.stopPriceCurrency) : '未提供' }}</dd></div>
            <div><dt class="text-[11px] text-muted-foreground">情景回撤</dt><dd class="mt-0.5 break-words font-semibold tabular-nums" data-testid="risk-drawdown">{{ percent(item.scenario?.drawdownPct) }}</dd></div>
          </dl>
          <div class="mt-3.5 space-y-1.5 border-t border-border/60 pt-3">
            <h4 class="text-[11px] font-medium text-muted-foreground">情景假设</h4>
            <p v-if="item.scenario" class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ item.scenario.assumptions }} <ReportReferences :ids="item.scenario.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
            <p v-else class="text-sm text-muted-foreground">本视角未提供明确建议</p>
          </div>
        </article>
      </div>
      <section data-testid="historical-risk" class="mercury-surface space-y-3.5 p-5 sm:p-6">
        <h3 class="text-sm font-semibold">风险计算指标</h3>
        <p v-if="!riskCalculations.length" class="text-sm text-muted-foreground">未提供可展示的风险计算数值。</p>
        <div v-for="record in riskCalculations" :key="record.evidenceId" class="space-y-2 border-t border-border/60 pt-3">
          <div class="flex flex-wrap items-center gap-2 text-sm font-medium"><span class="min-w-0 break-words">{{ record.priceHistory ? record.priceHistory.symbol + ' 风险计算' : '计算记录 · ' + record.title }}</span><ReportReferences :ids="[record.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></div>
          <p v-if="record.priceHistory" class="text-xs font-medium text-muted-foreground">已引用冻结历史行情的计算 · 输入标的 {{ record.priceHistory.symbol }} · {{ record.priceHistory.currency }} · {{ record.priceBasis === 'split_dividend_adjusted' ? '分红/拆股复权' : '价格基准未确认' }}<template v-if="record.provisional"> · 末日数据暂定</template> · 交易日覆盖未知 <ReportReferences :ids="[record.priceHistory.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
          <p v-else class="text-xs font-medium text-muted-foreground" data-testid="risk-unconfirmed-input">输入来源未确认的计算</p>
          <p v-if="record.metrics[0]" class="break-words text-xs text-muted-foreground">
            {{ record.priceHistory ? '历史区间' : '计算区间' }} {{ record.metrics[0].start ?? '未提供' }} — {{ record.metrics[0].end ?? '未提供' }} · 计算时间 {{ formatDateTime(record.metrics[0].asOf) }}<template v-if="!record.priceHistory && record.metrics[0].inputSymbols.length"> · 参数引用标的 {{ record.metrics[0].inputSymbols.join(' / ') }}</template><template v-if="!record.priceHistory && record.metrics[0].unknownInputs"> · {{ record.metrics[0].inputSymbols.length ? '部分输入标的未确认' : '输入标的未确认' }}</template>
          </p>
          <dl class="grid gap-3 sm:grid-cols-2">
            <div v-for="metric in record.metrics" :key="metric.label" class="min-w-0 rounded-xl bg-muted/45 p-3"><dt class="text-[11px] text-muted-foreground"><MetricTooltip :label="metric.label" /></dt><dd class="mt-1 break-words text-sm font-semibold tabular-nums">{{ formatPercent(metric.value, false) }}</dd></div>
          </dl>
        </div>
        <p v-if="risk.riskMetricRefs?.length" class="text-xs text-muted-foreground">风险证据 <ReportReferences :ids="risk.riskMetricRefs" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </section>
      <section data-testid="execution-rules" class="mercury-surface space-y-2.5 p-5 sm:p-6">
        <h3 class="text-sm font-semibold">最终执行守则</h3>
        <ol v-if="risk.rules?.length" class="space-y-2">
          <li v-for="(claim, index) in risk.rules" :key="index" class="flex min-w-0 items-start gap-2.5 text-sm leading-relaxed"><span class="shrink-0 font-mono text-xs font-medium text-primary">{{ index + 1 }}.</span><span class="min-w-0 whitespace-pre-wrap break-words">{{ claim.text }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></span></li>
        </ol>
        <p v-else class="text-sm text-muted-foreground">未提供</p>
      </section>
    </template>
  </section>
</template>
