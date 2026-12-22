<script setup lang="ts">
import MetricTooltip from "@/components/MetricTooltip.vue";
import PriceChart from "@/components/PriceChart.vue";
import ReportReferences from "@/components/ReportReferences.vue";
import { type MarketGroup, selectMarketHistory } from "@/utils/adapters/research-report";
import { sanitizeDisplayText } from "@/utils/export-report";
import {
  formatCompact,
  formatDateTime,
  formatMultiple,
  formatPercent,
  formatPrice,
} from "@/utils/format";
import type { PricePeriod } from "@/utils/price-history";
import type { CitationSource } from "@anchor/shared";
import { computed, ref } from "vue";
const props = defineProps<{
  markets: readonly MarketGroup[];
  singleSymbol: boolean;
  requestedTicker: string;
  sources: readonly CitationSource[];
}>();
const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();
const selectedKey = ref("");
const keyOf = (market: MarketGroup) => `${market.symbol}:${market.currency}`;
const selected = computed(
  () => props.markets.find((market) => keyOf(market) === selectedKey.value) ?? props.markets[0],
);
const quote = computed(() => selected.value?.quote);
const period = ref<PricePeriod>("3M");
const history = computed(() => selectMarketHistory(selected.value?.histories ?? [], period.value));
const metrics = computed(() => {
  const values = quote.value?.quote;
  const currency = selected.value?.currency;
  return [
    { label: "市值", value: formatCompact(values?.marketCap, currency) },
    { label: "市盈率 (TTM)", value: formatMultiple(values?.trailingPE) },
    {
      label: "52周最低 / 最高",
      value: `${formatPrice(values?.fiftyTwoWeekLow, currency)} / ${formatPrice(values?.fiftyTwoWeekHigh, currency)}`,
    },
  ];
});
</script>
<template>
  <section data-testid="ticker-header" class="min-w-0 rounded-xl border bg-card px-3 py-3 sm:px-4">
    <div v-if="!singleSymbol" class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <p class="text-xs font-medium text-muted-foreground">{{ markets.length ? '研究涉及标的 · 冻结行情' : '行情数据' }}</p>
      <div v-if="markets.length > 1" role="group" aria-label="选择行情标的" class="flex flex-wrap gap-1">
        <button v-for="market in markets" :key="keyOf(market)" type="button" :aria-pressed="selected === market" class="rounded border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" :class="selected === market ? 'bg-primary text-primary-foreground' : 'bg-card'" @click="selectedKey = keyOf(market)">{{ market.symbol }} · {{ market.currency }}</button>
      </div>
    </div>
    <div v-if="selected" class="grid min-w-0 gap-4" :class="history ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]' : ''">
      <div class="min-w-0 space-y-2">
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2 data-testid="ticker-symbol" class="text-xl font-bold tracking-tight">{{ selected.symbol }}</h2>
          <span v-if="quote?.name" class="min-w-0 break-words text-sm font-medium">{{ sanitizeDisplayText(quote.name) }}</span>
          <span class="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground">{{ selected.currency }}</span>
        </div>
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span data-testid="ticker-price" class="text-2xl font-semibold tracking-tight">{{ formatPrice(quote?.quote.price, selected.currency) }}</span>
          <span class="text-sm font-medium" :class="(quote?.quote.changePercent ?? 0) > 0 ? 'text-bull' : (quote?.quote.changePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'">{{ formatPercent(quote?.quote.changePercent) }}</span>
          <span v-if="!quote" class="text-xs text-muted-foreground">报价未覆盖</span>
        </div>
        <dl class="flex flex-wrap gap-x-4 gap-y-1.5">
          <div v-for="metric in metrics" :key="metric.label"><dt class="text-[11px] text-muted-foreground"><MetricTooltip :label="metric.label" /></dt><dd class="mt-0.5 text-xs font-semibold tabular-nums">{{ metric.value }}</dd></div>
        </dl>
        <p v-if="quote" class="flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground">报价截止 {{ formatDateTime(quote.asOf) }} <ReportReferences :ids="[quote.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </div>
      <div v-if="history" :key="keyOf(selected)" data-testid="frozen-market-history" class="min-w-0 border-t border-border/60 pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
        <PriceChart :points="history.series" :as-of="history.marketDate ?? history.asOf" :currency="history.currency" :period="period" @update:period="period = $event" compact />
        <p class="mt-1 flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground">历史行情截止 {{ formatDateTime(history.asOf) }}<template v-if="history.priceBasis === 'provider_close'"> · Yahoo 原始返回收盘价</template> <ReportReferences :ids="[history.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </div>
      <p v-else class="text-xs text-muted-foreground">历史走势未覆盖</p>
    </div>
    <p v-else class="text-sm text-muted-foreground"><span v-if="requestedTicker">{{ requestedTicker }} · </span>暂无可核验的冻结行情</p>
  </section>
</template>
