<script setup lang="ts">
import { useAppearance } from "@/composables/useAppearance";
import { formatPercent, formatPrice, pricePrecision } from "@/utils/format";
import {
  PRICE_PERIODS,
  type PricePeriod,
  type PricePoint,
  selectPriceWindow,
} from "@/utils/price-history";
import {
  ColorType,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
  type MouseEventParams,
  createChart,
} from "lightweight-charts";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    points: readonly PricePoint[];
    asOf?: string | null;
    currency?: string | null;
    initialPeriod?: PricePeriod;
    period?: PricePeriod;
    compact?: boolean;
  }>(),
  { initialPeriod: "3M" },
);
const emit = defineEmits<{ "update:period": [period: PricePeriod] }>();
const localPeriod = ref<PricePeriod>(props.initialPeriod);
const selectedPeriod = computed(() => props.period ?? localPeriod.value);
function changePeriod(period: PricePeriod) {
  localPeriod.value = period;
  emit("update:period", period);
}
const container = ref<HTMLDivElement | null>(null);
const { isDark, redUp } = useAppearance();
const visible = computed(() => selectPriceWindow(props.points, selectedPeriod.value, props.asOf));
const hovered = ref<PricePoint | null>(null);
const display = computed(() => hovered.value ?? visible.value.points.at(-1));
const periodReturnPct = computed<number | null>(() => {
  const first = visible.value.points[0]?.close;
  const last = visible.value.points.at(-1)?.close;
  if (!first || !last || first <= 0 || visible.value.points.length < 2) return null;
  return ((last - first) / first) * 100;
});
const periodCoverage = computed(() => {
  const counts = Object.fromEntries(
    PRICE_PERIODS.map((p) => [p, selectPriceWindow(props.points, p, props.asOf).points.length]),
  ) as Record<PricePeriod, number>;
  return {
    "1M": counts["1M"] > 0,
    "3M": counts["3M"] > 0,
    "1Y": counts["1Y"] > counts["3M"],
  };
});
let chart: IChartApi | undefined;
let series: ISeriesApi<"Line"> | undefined;

function applyTheme() {
  const dark = isDark.value;
  const border = dark ? "#232a35" : "#e5e7eb";
  chart?.applyOptions({
    layout: {
      background: { type: ColorType.Solid, color: dark ? "#161b22" : "#ffffff" },
      textColor: dark ? "#9ca3af" : "#526071",
    },
    grid: { vertLines: { color: "transparent" }, horzLines: { color: border } },
    rightPriceScale: { borderColor: border },
    timeScale: { borderColor: border },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: dark ? "#4b5563" : "#94a3b8" },
      horzLine: { color: dark ? "#4b5563" : "#94a3b8" },
    },
  });
  series?.applyOptions({ color: dark ? "#31cfc1" : "#11746d" });
}
function updateData() {
  hovered.value = null;
  const precision = visible.value.points.reduce(
    (max, point) => Math.max(max, pricePrecision(point.close)),
    2,
  );
  series?.applyOptions({
    priceFormat: {
      type: "custom",
      formatter: (price: number) => formatPrice(price, props.currency),
      minMove: 10 ** -precision,
    },
  });
  series?.setData(visible.value.points.map((point) => ({ time: point.date, value: point.close })));
  chart?.timeScale().fitContent();
}
function onCrosshair(event: MouseEventParams) {
  const time = event.time;
  const date =
    typeof time === "string"
      ? time
      : typeof time === "object"
        ? [
            String(time.year).padStart(4, "0"),
            String(time.month).padStart(2, "0"),
            String(time.day).padStart(2, "0"),
          ].join("-")
        : null;
  hovered.value = visible.value.points.find((point) => point.date === date) ?? null;
}
onMounted(() => {
  if (!container.value) return;
  chart = createChart(container.value, {
    autoSize: true,
    height: props.compact ? 110 : 220,
    localization: { priceFormatter: (price: number) => formatPrice(price, props.currency) },
  });
  series = chart.addSeries(LineSeries, { lineWidth: 2, priceLineVisible: false });
  chart.subscribeCrosshairMove(onCrosshair);
  applyTheme();
  updateData();
});
watch(visible, updateData);
watch([isDark, redUp], applyTheme);
watch(
  () => props.currency,
  () =>
    chart?.applyOptions({
      localization: { priceFormatter: (price: number) => formatPrice(price, props.currency) },
    }),
);
onBeforeUnmount(() => {
  chart?.unsubscribeCrosshairMove(onCrosshair);
  chart?.remove();
  chart = undefined;
  series = undefined;
});
</script>

<template>
  <section data-testid="price-chart" class="min-w-0 bg-card" :class="compact ? '' : 'rounded-lg border p-4'">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p class="text-xs text-muted-foreground">{{ display?.date ?? '历史收盘价' }}</p>
        <div class="flex items-baseline gap-2">
          <p class="font-semibold tabular-nums" :class="compact ? 'text-sm' : 'text-xl'" data-testid="price-chart-value">{{ formatPrice(display?.close, currency) }}</p>
          <span
            v-if="periodReturnPct !== null && !hovered"
            data-testid="price-chart-period-return"
            class="text-xs font-medium tabular-nums"
            :class="periodReturnPct > 0 ? 'text-bull' : periodReturnPct < 0 ? 'text-bear' : 'text-muted-foreground'"
          >
            {{ selectedPeriod }} {{ formatPercent(periodReturnPct) }}
          </span>
        </div>
      </div>
      <div role="group" aria-label="行情周期" class="flex gap-1 rounded-md bg-muted p-1">
        <button
          v-for="item in PRICE_PERIODS"
          :key="item"
          type="button"
          :aria-pressed="selectedPeriod === item"
          :data-testid="'price-period-' + item"
          :title="item === '1Y' && !periodCoverage['1Y'] ? '当前冻结证据仅包含近 3 个月历史数据' : undefined"
          class="rounded py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :class="[
            compact ? 'px-2' : 'px-3',
            selectedPeriod === item ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground',
            item === '1Y' && !periodCoverage['1Y'] ? 'opacity-50' : '',
          ]"
          @click="changePeriod(item)"
        >
          {{ item }}
        </button>
      </div>
    </div>
    <div class="relative" :class="compact ? 'mt-1' : 'mt-3'">
      <div ref="container" class="w-full" :class="compact ? 'h-[110px]' : 'h-[220px]'" aria-label="历史收盘价走势图" />
      <p v-if="visible.points.length === 0" class="absolute inset-0 grid place-items-center bg-card text-sm text-muted-foreground">暂无可用行情数据</p>
    </div>
    <p v-if="visible.points.length > 0" class="mt-2 text-xs text-muted-foreground" data-testid="price-chart-coverage">{{ visible.points[0]?.date }} — {{ visible.points.at(-1)?.date }} · {{ visible.points.length }} 个观测日<span v-if="visible.partial"> · {{ selectedPeriod }} 历史覆盖不确定（仅展示已有数据）</span></p>
  </section>
</template>
