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
const ANY_INDEX_RE = /^\^/;

function isYieldSymbol(symbol?: string | null): boolean {
  return Boolean(symbol && YIELD_INDEX_RE.test(symbol.trim()));
}
function isPointIndex(symbol?: string | null): boolean {
  return Boolean(symbol && ANY_INDEX_RE.test(symbol.trim()) && !isYieldSymbol(symbol));
}
function isIndexSymbol(symbol?: string | null): boolean {
  return Boolean(symbol && ANY_INDEX_RE.test(symbol.trim()));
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

const derivedHistorySummary = computed(() => {
  const pts = history.value?.series;
  if (!pts || pts.length === 0) return null;
  const latest = pts.at(-1);
  if (!latest || !Number.isFinite(latest.close)) return null;
  const prev = pts.length >= 2 ? pts.at(-2) : undefined;
  const first = pts[0];
  const dayChangePct =
    prev && Number.isFinite(prev.close) && prev.close > 0
      ? ((latest.close - prev.close) / prev.close) * 100
      : null;
  const periodChangePct =
    first && pts.length >= 2 && Number.isFinite(first.close) && first.close > 0
      ? ((latest.close - first.close) / first.close) * 100
      : null;
  let low = latest.close;
  let high = latest.close;
  for (const p of pts) {
    if (Number.isFinite(p.close)) {
      if (p.close < low) low = p.close;
      if (p.close > high) high = p.close;
    }
  }
  return {
    price: latest.close,
    changePercent: dayChangePct ?? periodChangePct,
    periodChangePct,
    low,
    high,
    asOf: history.value?.marketDate ?? history.value?.asOf ?? latest.date,
  };
});

const displayPrice = computed(
  () => quote.value?.quote.price ?? derivedHistorySummary.value?.price ?? null,
);
const displayPriceFormatted = computed(() =>
  formatMarketValue(displayPrice.value, selected.value?.symbol, selected.value?.currency),
);
const displayPriceParts = computed<{ whole: string; fraction: string }>(() => {
  const raw = displayPriceFormatted.value;
  const dotIdx = raw.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === raw.length - 1) {
    return { whole: raw, fraction: "" };
  }
  return {
    whole: raw.slice(0, dotIdx),
    fraction: raw.slice(dotIdx),
  };
});
const displayChangePercent = computed(
  () => quote.value?.quote.changePercent ?? derivedHistorySummary.value?.changePercent ?? null,
);
const hasPriceCoverage = computed(() => Boolean(quote.value || derivedHistorySummary.value));

const range52w = computed(() => {
  const low = quote.value?.quote.fiftyTwoWeekLow ?? derivedHistorySummary.value?.low;
  const high = quote.value?.quote.fiftyTwoWeekHigh ?? derivedHistorySummary.value?.high;
  const price = displayPrice.value;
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
  return {
    low,
    high,
    pct,
    is52w:
      typeof quote.value?.quote.fiftyTwoWeekLow === "number" &&
      typeof quote.value?.quote.fiftyTwoWeekHigh === "number",
  };
});

const metrics = computed<Array<{ label: string; value: string; wide?: boolean }>>(() => {
  const values = quote.value?.quote;
  const sym = selected.value?.symbol;
  const currency = selected.value?.currency;
  const treatAsIndex =
    isIndexSymbol(sym) ||
    (!values?.marketCap && !values?.trailingPE && Boolean(sym && isPointIndex(sym)));

  if (treatAsIndex) {
    const items: Array<{ label: string; value: string; wide?: boolean }> = [
      {
        label: isYieldSymbol(sym) ? "最新收益率" : "最新点位",
        value: formatMarketValue(displayPrice.value, sym, currency),
      },
      {
        label: quote.value ? "日涨跌" : "最新日涨跌",
        value: formatPercent(displayChangePercent.value),
      },
    ];
    if (derivedHistorySummary.value?.periodChangePct !== null && derivedHistorySummary.value) {
      items.push({
        label: `${period.value} 区间涨跌`,
        value: formatPercent(derivedHistorySummary.value.periodChangePct),
      });
    } else if (!range52w.value) {
      items.push({
        label: "52周区间",
        value: `${formatMarketValue(values?.fiftyTwoWeekLow, sym, currency)} / ${formatMarketValue(values?.fiftyTwoWeekHigh, sym, currency)}`,
        wide: true,
      });
    }
    return items;
  }

  const items: Array<{ label: string; value: string; wide?: boolean }> = [
    { label: "市值", value: formatCompact(values?.marketCap, currency) },
    { label: "市盈率 (TTM)", value: formatMultiple(values?.trailingPE) },
  ];
  if (!range52w.value) {
    items.push({
      label: "52周最低 / 最高",
      value: `${formatMarketValue(values?.fiftyTwoWeekLow, sym, currency)} / ${formatMarketValue(values?.fiftyTwoWeekHigh, sym, currency)}`,
      wide: true,
    });
  }
  return items;
});
</script>
<template>
  <section
    data-testid="ticker-header"
    class="mercury-surface min-w-0"
    :class="rail ? 'p-4' : 'p-5 sm:p-6'"
  >
    <div v-if="!singleSymbol" class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p class="text-[11px] font-medium text-muted-foreground">{{ markets.length ? '研究涉及标的' : '行情数据' }}</p>
      <div v-if="markets.length > 1" role="group" aria-label="选择行情标的" class="flex flex-wrap gap-1">
        <button v-for="market in markets" :key="keyOf(market)" type="button" :aria-pressed="selected === market" class="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" :class="selected === market ? 'border-primary/30 bg-accent text-accent-foreground' : 'border-border/70 bg-card text-muted-foreground hover:text-foreground'" @click="selectedKey = keyOf(market)">{{ market.symbol }}<template v-if="displayCurrencyBadge(market.symbol, market.currency)"> · {{ displayCurrencyBadge(market.symbol, market.currency) }}</template></button>
      </div>
    </div>
    <div v-if="selected" class="grid min-w-0 gap-5" :class="!rail ? 'lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.25fr)]' : ''">
      <div class="flex min-w-0 flex-col justify-between gap-3">
        <div class="space-y-3">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h2 data-testid="ticker-symbol" class="font-mono text-lg font-semibold tracking-tight">{{ selected.symbol }}</h2>
            <span v-if="quote?.name" class="min-w-0 truncate text-xs font-medium text-muted-foreground">{{ sanitizeDisplayText(quote.name) }}</span>
            <span v-if="displayCurrencyBadge(selected.symbol, selected.currency)" class="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">{{ displayCurrencyBadge(selected.symbol, selected.currency) }}</span>
          </div>
          <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span data-testid="ticker-price" class="font-normal tracking-tight text-foreground tabular-nums" :class="rail ? 'text-[28px] leading-none' : 'text-3xl leading-none sm:text-[34px]'"><span>{{ displayPriceParts.whole }}</span><span v-if="displayPriceParts.fraction" class="text-xl text-muted-foreground/80">{{ displayPriceParts.fraction }}</span></span>
            <span :title="quote ? '当日涨跌幅' : '最近收盘日涨跌幅'" class="text-sm font-semibold tabular-nums" :class="(displayChangePercent ?? 0) > 0 ? 'text-bull' : (displayChangePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'">{{ formatPercent(displayChangePercent) }}</span>
            <span v-if="!hasPriceCoverage" class="text-xs text-muted-foreground">报价未覆盖</span>
          </div>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-border/50 pt-2.5" :class="metrics.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'">
            <div v-for="metric in metrics" :key="metric.label" class="min-w-0" :class="metric.wide ? 'col-span-2 sm:col-span-1' : ''">
              <dt class="text-[11px] text-muted-foreground"><MetricTooltip :label="metric.label" /></dt>
              <dd
                class="mt-0.5 text-xs font-semibold tabular-nums"
                :class="metric.wide ? 'whitespace-nowrap' : 'truncate'"
                :title="metric.value"
              >
                {{ metric.value }}
              </dd>
            </div>
          </dl>
          <div v-if="range52w" class="space-y-1 pt-0.5" :aria-label="range52w.is52w ? '52周价格区间位置' : '历史区间位置'">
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
            <div class="flex flex-wrap items-center justify-between gap-x-2 font-mono text-[10px] text-muted-foreground tabular-nums">
              <span class="whitespace-nowrap">{{ range52w.is52w ? '52W 低' : '区间低' }} {{ formatMarketValue(range52w.low, selected.symbol, selected.currency) }}</span>
              <span class="whitespace-nowrap">当前分位 {{ Math.round(range52w.pct) }}%</span>
              <span class="whitespace-nowrap">高 {{ formatMarketValue(range52w.high, selected.symbol, selected.currency) }}</span>
            </div>
          </div>
        </div>
        <p v-if="quote" class="flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground tabular-nums">收盘 · {{ formatDateTime(quote.asOf, "YYYY-MM-DD") }} <ReportReferences :ids="[quote.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </div>
      <div v-if="history" :key="keyOf(selected)" data-testid="frozen-market-history" class="min-w-0 border-t border-border/60 pt-3.5" :class="rail ? '' : 'lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0'">
        <PriceChart :points="history.series" :as-of="history.marketDate ?? history.asOf" :currency="history.currency" :symbol="selected.symbol" :period="period" @update:period="period = $event" compact :rail="rail" />
        <p class="mt-1.5 flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground tabular-nums">走势截至 {{ history.marketDate ?? formatDateTime(history.asOf, "YYYY-MM-DD") }} <ReportReferences :ids="[history.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" /></p>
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
