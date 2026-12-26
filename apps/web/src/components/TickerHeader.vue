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
import { LineChart } from "lucide-vue-next";
import { computed, ref } from "vue";
const props = defineProps<{
  markets: readonly MarketGroup[];
  singleSymbol: boolean;
  requestedTicker: string;
  sources: readonly CitationSource[];
  rail?: boolean;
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

const YIELD_INDEX_RE = /^\^(?:TNX|IRX|TYX|FVX)$/i;
const POINT_INDEX_RE = /^\^(?:VIX|VIX3M|VIX6M|VIX9D|GSPC|IXIC|DJI|RUT|HSI|N225|FTSE|GDAXI)/i;

function isYieldSymbol(symbol?: string | null): boolean {
  return Boolean(symbol && YIELD_INDEX_RE.test(symbol.trim()));
}
function isPointIndex(symbol?: string | null): boolean {
  return Boolean(symbol && POINT_INDEX_RE.test(symbol.trim()));
}
function displayCurrencyBadge(symbol?: string | null, currency?: string | null): string | null {
  if (isYieldSymbol(symbol)) return "收益率 %";
  if (isPointIndex(symbol)) return "指数点位";
  return currency || null;
}
function formatMarketValue(
  value: number | null | undefined,
  symbol?: string | null,
  currency?: string | null,
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (isYieldSymbol(symbol)) return `${value.toFixed(2)}%`;
  if (isPointIndex(symbol)) return value.toFixed(2);
  return formatPrice(value, currency);
}

const range52w = computed(() => {
  const low = quote.value?.quote.fiftyTwoWeekLow;
  const high = quote.value?.quote.fiftyTwoWeekHigh;
  const price = quote.value?.quote.price;
  if (
    typeof low !== "number" ||
    typeof high !== "number" ||
    typeof price !== "number" ||
    !Number.isFinite(low) ||
    !Number.isFinite(high) ||
    !Number.isFinite(price) ||
    high <= low
  ) {
    return null;
  }
  const pct = Math.min(100, Math.max(0, ((price - low) / (high - low)) * 100));
  return { low, high, pct };
});

const metrics = computed(() => {
  const values = quote.value?.quote;
  const sym = selected.value?.symbol;
  const currency = selected.value?.currency;
  return [
    { label: "市值", value: formatCompact(values?.marketCap, currency) },
    { label: "市盈率 (TTM)", value: formatMultiple(values?.trailingPE) },
    {
      label: "52周最低 / 最高",
      value: `${formatMarketValue(values?.fiftyTwoWeekLow, sym, currency)} / ${formatMarketValue(values?.fiftyTwoWeekHigh, sym, currency)}`,
    },
  ];
});
</script>
<template>
  <section
    data-testid="ticker-header"
    class="min-w-0 bg-card"
    :class="rail ? 'rounded-xl border border-border/70 p-4' : 'rounded-2xl border border-border/70 p-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)] sm:p-5'"
  >
    <div v-if="!singleSymbol" class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <p class="text-[11px] font-medium text-muted-foreground">{{ markets.length ? '研究涉及标的' : '行情数据' }}</p>
      <div v-if="markets.length > 1" role="group" aria-label="选择行情标的" class="flex flex-wrap gap-1">
        <button v-for="market in markets" :key="keyOf(market)" type="button" :aria-pressed="selected === market" class="rounded border px-2 py-0.5 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" :class="selected === market ? 'bg-primary text-primary-foreground' : 'bg-card'" @click="selectedKey = keyOf(market)">{{ market.symbol }}<template v-if="displayCurrencyBadge(market.symbol, market.currency)"> · {{ displayCurrencyBadge(market.symbol, market.currency) }}</template></button>
      </div>
    </div>
    <div v-if="selected" class="grid min-w-0 gap-4" :class="!rail ? 'lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.25fr)]' : ''">
      <div class="flex min-w-0 flex-col justify-between gap-2.5">
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h2 data-testid="ticker-symbol" class="font-mono text-lg font-bold tracking-tight">{{ selected.symbol }}</h2>
            <span v-if="quote?.name" class="min-w-0 truncate text-xs font-medium text-muted-foreground">{{ sanitizeDisplayText(quote.name) }}</span>
            <span v-if="displayCurrencyBadge(selected.symbol, selected.currency)" class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{{ displayCurrencyBadge(selected.symbol, selected.currency) }}</span>
          </div>
          <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span data-testid="ticker-price" class="font-normal tracking-tight tabular-nums" :class="rail ? 'text-[28px] leading-none' : 'text-3xl leading-none'">{{ formatMarketValue(quote?.quote.price, selected.symbol, selected.currency) }}</span>
            <span class="text-sm font-semibold tabular-nums" :class="(quote?.quote.changePercent ?? 0) > 0 ? 'text-bull' : (quote?.quote.changePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'">{{ formatPercent(quote?.quote.changePercent) }}</span>
            <span v-if="!quote" class="text-xs text-muted-foreground">报价未覆盖</span>
          </div>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-border/50 pt-2.5 sm:grid-cols-3">
            <div v-for="metric in metrics" :key="metric.label" class="min-w-0">
              <dt class="text-[11px] text-muted-foreground"><MetricTooltip :label="metric.label" /></dt>
              <dd class="mt-0.5 truncate text-xs font-semibold tabular-nums" :title="metric.value">{{ metric.value }}</dd>
            </div>
          </dl>
          <div v-if="range52w" class="space-y-1 pt-0.5" aria-label="52周价格区间位置">
            <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                class="h-full rounded-full bg-primary/35"
                :style="{ width: `${range52w.pct}%` }"
              />
              <span
                class="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary shadow-sm"
                :style="{ left: `${range52w.pct}%` }"
              />
            </div>
            <div class="flex items-center justify-between font-mono text-[10px] text-muted-foreground tabular-nums">
              <span>52W 低 {{ formatMarketValue(range52w.low, selected.symbol, selected.currency) }}</span>
              <span>当前分位 {{ Math.round(range52w.pct) }}%</span>
              <span>高 {{ formatMarketValue(range52w.high, selected.symbol, selected.currency) }}</span>
            </div>
          </div>
        </div>
        <p v-if="quote" class="flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground tabular-nums">收盘 · {{ formatDateTime(quote.asOf, "YYYY-MM-DD") }} <ReportReferences :ids="[quote.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </div>
      <div v-if="history" :key="keyOf(selected)" data-testid="frozen-market-history" class="min-w-0 border-t border-border/60 pt-3.5" :class="rail ? '' : 'lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0'">
        <PriceChart :points="history.series" :as-of="history.marketDate ?? history.asOf" :currency="history.currency" :symbol="selected.symbol" :period="period" @update:period="period = $event" compact :rail="rail" />
        <p class="mt-1.5 flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground tabular-nums">走势截至 {{ formatDateTime(history.asOf, "YYYY-MM-DD") }} <ReportReferences :ids="[history.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </div>
      <div
        v-else
        class="flex min-h-[140px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/70 bg-muted/15 px-4 py-5 text-center"
      >
        <LineChart class="h-5 w-5 text-muted-foreground/50" />
        <p class="text-xs font-medium text-muted-foreground">历史走势未覆盖</p>
        <p class="text-[11px] text-muted-foreground/75">本轮研究未归档该标的的日线收盘序列</p>
      </div>
    </div>
    <p v-else class="text-sm text-muted-foreground"><span v-if="requestedTicker">{{ requestedTicker }} · </span>暂无可核验的冻结行情</p>
  </section>
</template>
