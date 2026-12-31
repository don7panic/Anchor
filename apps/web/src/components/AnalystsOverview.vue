<script setup lang="ts">
import MetricTooltip from "@/components/MetricTooltip.vue";
import ReportReferences from "@/components/ReportReferences.vue";
import Button from "@/components/ui/Button.vue";
import type { SpecialistActivityState } from "@/composables/useBridgeClient";
import { type AnalysisView, ROLE_LABELS } from "@/utils/adapters/research-report";
import { sanitizeDisplayText } from "@/utils/export-report";
import {
  formatDateTime,
  formatMultiple,
  formatNumber,
  formatPercent,
  formatPrice,
} from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { ChevronDown } from "lucide-vue-next";
import { computed, ref } from "vue";
const props = defineProps<{
  dimensions: readonly AnalysisView[];
  specialists: readonly SpecialistActivityState[];
  sources: readonly CitationSource[];
}>();
const emit = defineEmits<{ selectCitation: [source: CitationSource]; openReport: [] }>();
const expanded = ref<AnalysisView["dimension"][]>([]);
function toggle(dimension: AnalysisView["dimension"]) {
  expanded.value = expanded.value.includes(dimension)
    ? expanded.value.filter((value) => value !== dimension)
    : [...expanded.value, dimension];
}
const coveredDimensions = computed(() =>
  props.dimensions.filter((item) => item.analysis !== undefined),
);
const uncoveredDimensions = computed(() =>
  props.dimensions.filter((item) => item.analysis === undefined),
);
const gridColsClass = computed(() => {
  const count = coveredDimensions.value.length;
  if (count <= 1) return "grid-cols-1";
  if (count === 3) return "sm:grid-cols-2 lg:grid-cols-3";
  return "sm:grid-cols-2";
});
const stances = { bullish: "看多", neutral: "中性", bearish: "看空" };
const statuses = { queued: "排队中", running: "研究中", completed: "已完成", failed: "失败" };
const metricLabels: Record<string, string> = {
  price: "价格",
  changePercent: "涨跌幅",
  marketCap: "市值",
  trailingPE: "市盈率 (TTM)",
  fiftyTwoWeekLow: "52周最低",
  fiftyTwoWeekHigh: "52周最高",
  revenue: "营收",
  netIncome: "净利润",
  operatingCashFlow: "经营现金流",
  capex: "资本开支",
  totalDebt: "总债务",
  cash: "现金",
  total_return_pct: "总收益率",
  annualized_return_pct: "年化收益率",
  volatility_pct: "波动率",
  volatility_20d_pct: "20日波动率",
  depth_pct: "最大回撤",
  var_95_1d_pct: "单日 VaR (95%)",
  shortfall_95_1d_pct: "单日预期损失 (95%)",
  wacc_pct: "加权资本成本",
  cost_of_equity_pct: "权益资本成本",
  after_tax_cost_of_debt_pct: "税后债务成本",
  terminal_share_pct: "终值占比",
  vs_market_cap_pct: "相对市值",
  sharpe: "夏普比率",
  correlation: "相关系数",
};
function metricValue(label: string, value: number, unit: string) {
  if (["price", "fiftyTwoWeekLow", "fiftyTwoWeekHigh"].includes(label))
    return formatPrice(value, unit);
  if (unit === "%") return formatPercent(value, false);
  if (unit === "x") return formatMultiple(value);
  return formatNumber(value) + (unit === "pure" ? "" : ` ${sanitizeDisplayText(unit)}`);
}
</script>
<template>
  <section data-testid="analysts-overview" class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="research-heading text-xl font-semibold">四维分析</h2>
      <span class="text-xs text-muted-foreground">{{ coveredDimensions.length }} / 4 维已覆盖</span>
    </div>
    <div v-if="coveredDimensions.length" class="grid gap-2.5" :class="gridColsClass">
      <article v-for="item in coveredDimensions" :key="item.dimension" :data-testid="'analysis-' + item.dimension" class="min-w-0 rounded-lg border bg-card p-3.5">
        <template v-if="item.analysis">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold">{{ item.label }}</h3>
            <span class="rounded-md border px-2 py-0.5 text-xs font-medium" :class="item.analysis.stance === 'bullish' ? 'text-bull' : item.analysis.stance === 'bearish' ? 'text-bear' : 'text-muted-foreground'">{{ item.analysis.stance ? stances[item.analysis.stance] : '未给出方向' }}</span>
          </div>
          <p class="mt-2 text-xs leading-relaxed text-muted-foreground">{{ item.analysis.specialistRole ? '引用专家 · ' + ROLE_LABELS[item.analysis.specialistRole] : '综合研究' }}</p>
          <p class="mt-2 line-clamp-3 break-words text-sm leading-relaxed">{{ sanitizeDisplayText(item.analysis.summary) }}</p>
          <div class="mt-2 border-t">
            <button type="button" :aria-expanded="expanded.includes(item.dimension)" class="flex w-full items-center justify-between gap-2 rounded py-2 text-left text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" @click="toggle(item.dimension)">查看完整研判与指标<ChevronDown class="h-4 w-4 shrink-0" :class="{ 'rotate-180': expanded.includes(item.dimension) }" /></button>
            <div v-if="expanded.includes(item.dimension)">
            <div class="space-y-3 pb-1 pt-1">
              <p class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ sanitizeDisplayText(item.analysis.summary) }} <ReportReferences :ids="item.analysis.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
              <dl v-if="item.metrics.length" class="divide-y rounded-md border px-3">
                <div v-for="(metric, index) in item.metrics" :key="index" class="space-y-1 py-2" data-testid="analysis-metric">
                  <div class="flex flex-wrap justify-between gap-1"><dt class="text-xs text-muted-foreground"><MetricTooltip :label="metricLabels[metric.label] ?? sanitizeDisplayText(metric.label)" /></dt><dd class="break-all font-medium tabular-nums">{{ metricValue(metric.label, metric.value, metric.unit) }}</dd></div>
                  <p class="text-xs text-muted-foreground">标的 {{ metric.symbol ?? '未确认' }}<span v-if="metric.inputSymbols.length || metric.unknownInputs"> · 输入标的 {{ metric.inputSymbols.join(' / ') || '未确认' }}<span v-if="metric.unknownInputs && metric.inputSymbols.length"> / 部分未确认</span></span></p>
                  <p v-if="metric.financial" class="text-xs leading-relaxed text-muted-foreground">财务统计期间 {{ metric.start ?? '起始未提供' }} — {{ metric.end ?? '截止未确认' }}<br />披露财期 {{ metric.fy ?? '财年未提供' }} / {{ metric.fp ?? '财期未提供' }}<span v-if="metric.filed"> · 申报日 {{ metric.filed }}</span></p>
                  <p v-else-if="metric.start || metric.end" class="text-xs text-muted-foreground">统计期间 {{ metric.start ?? '起始未提供' }} — {{ metric.end ?? '截止未确认' }}</p>
                  <p class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">{{ metric.financial ? '指标期末' : '数据截止' }} {{ formatDateTime(metric.asOf) }} <ReportReferences :ids="[metric.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
                </div>
              </dl>
              <p v-else class="text-xs text-muted-foreground">结构化指标未覆盖</p>
              <Button size="sm" variant="outline" class="w-full" @click="emit('openReport')">打开完整研报</Button>
            </div>
          </div>
          </div>
        </template>
      </article>
    </div>
    <p v-if="uncoveredDimensions.length" data-testid="analysts-uncovered-note" class="text-xs text-muted-foreground/75">未覆盖维度：{{ uncoveredDimensions.map((d) => d.label).join('、') }}</p>
    <div v-if="specialists.length" class="rounded-lg border bg-muted/20 p-3" data-testid="analyst-specialist-coverage">
      <p class="text-xs font-medium text-muted-foreground">本轮专家任务</p>
      <div class="mt-2 flex flex-wrap gap-1.5">
        <span v-for="specialist in specialists" :key="specialist.subRunId" class="rounded border bg-card px-2 py-1 text-xs">{{ ROLE_LABELS[specialist.agent] }} · {{ statuses[specialist.status] }}</span>
      </div>
    </div>
  </section>
</template>
