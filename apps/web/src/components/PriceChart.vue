<script setup lang="ts">
import { useAppearance } from "@/composables/useAppearance";
import { formatPercent, formatPrice, pricePrecision } from "@/utils/format";
import {
  PRICE_PERIODS,
  type PricePeriod,
  type PricePoint,
  formatChartTickMark,
  selectPriceWindow,
} from "@/utils/price-history";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  createChart,
} from "lightweight-charts";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    points: readonly PricePoint[];
    asOf?: string | null;
    currency?: string | null;
    symbol?: string | null;
    initialPeriod?: PricePeriod;
    period?: PricePeriod;
    compact?: boolean;
    rail?: boolean;
  }>(),
  { initialPeriod: "3M" },
);

const isYield = computed(() =>
  Boolean(props.symbol && /^\^(?:TNX|IRX|TYX|FVX)$/i.test(props.symbol)),
);
const isIndex = computed(() =>
  Boolean(
    props.symbol && /^\^(?:VIX|VIX3M|VIX6M|VIX9D|GSPC|IXIC|DJI|RUT|HSI|N225)/i.test(props.symbol),
  ),
);
function formatDisplayPrice(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (isYield.value) return `${value.toFixed(2)}%`;
  if (isIndex.value) return value.toFixed(2);
  return formatPrice(value, props.currency);
}
function formatAxisTick(price: number, precision: number): string {
  if (isYield.value) return `${price.toFixed(2)}%`;
  return price.toFixed(precision > 2 ? 2 : precision);
}
const emit = defineEmits<{ "update:period": [period: PricePeriod] }>();
const localPeriod = ref<PricePeriod>(props.initialPeriod);
const selectedPeriod = computed(() => props.period ?? localPeriod.value);
function changePeriod(period: PricePeriod) {
  localPeriod.value = period;
  emit("update:period", period);
}
const container = ref<HTMLDivElement | null>(null);
const { isDark } = useAppearance();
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
let series: ISeriesApi<"Area"> | undefined;

function mercurySeriesColors() {
  return isDark.value
    ? { line: "#36BFAD", top: "rgba(54, 191, 173, 0.22)", bottom: "rgba(54, 191, 173, 0.0)" }
    : { line: "#17635D", top: "rgba(23, 99, 93, 0.18)", bottom: "rgba(23, 99, 93, 0.0)" };
}

function applyTheme() {
  const dark = isDark.value;
  const border = dark ? "#262b33" : "#ece9e4";
  const colors = mercurySeriesColors();
  chart?.applyOptions({
    layout: {
      background: { type: ColorType.Solid, color: dark ? "#15181f" : "#ffffff" },
      textColor: dark ? "#949eb0" : "#616875",
      attributionLogo: false,
    },
    grid: { vertLines: { color: "transparent" }, horzLines: { color: border } },
    rightPriceScale: {
      borderColor: "transparent",
      entireTextOnly: true,
      scaleMargins: { top: 0.12, bottom: 0.16 },
    },
    timeScale: {
      borderColor: border,
      rightOffset: 2,
      fixRightEdge: true,
      tickMarkFormatter: (time: unknown, tickMarkType?: number) =>
        formatChartTickMark(time, tickMarkType, selectedPeriod.value),
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: dark ? "#3b4352" : "#d1ccc3", style: 3 },
      horzLine: { color: dark ? "#3b4352" : "#d1ccc3", style: 3 },
    },
  });
  series?.applyOptions({
    lineColor: colors.line,
    topColor: colors.top,
    bottomColor: colors.bottom,
    lineWidth: 2,
  });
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
      formatter: (price: number) => formatAxisTick(price, precision),
      minMove: 10 ** -precision,
    },
  });
  series?.setData(visible.value.points.map((point) => ({ time: point.date, value: point.close })));
  applyTheme();
  const count = visible.value.points.length;
  if (count > 1) {
    const padLeft = Math.max(2, Math.round(count * 0.04));
    chart?.timeScale().setVisibleLogicalRange({ from: -padLeft, to: count + 1 });
  } else {
    chart?.timeScale().fitContent();
  }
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
    height: props.rail ? 164 : props.compact ? 196 : 240,
    layout: { attributionLogo: false },
    localization: { priceFormatter: (price: number) => formatDisplayPrice(price) },
  });
  series = chart.addSeries(AreaSeries, {
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: false,
  });
  chart.subscribeCrosshairMove(onCrosshair);
  applyTheme();
  updateData();
});
watch(visible, updateData);
watch(isDark, applyTheme);
watch(
  () => props.currency,
  () =>
    chart?.applyOptions({
      localization: { priceFormatter: (price: number) => formatDisplayPrice(price) },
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
  <section data-testid="price-chart" class="min-w-0 bg-card" :class="compact ? '' : 'mercury-surface p-5'">
    <div class="flex items-center justify-between gap-2" :class="rail ? 'h-7' : ''">
      <div class="min-w-0">
        <template v-if="rail">
          <div class="flex items-baseline gap-1.5 whitespace-nowrap">
            <template v-if="hovered">
              <span class="font-mono text-[11px] text-muted-foreground tabular-nums">{{ hovered.date }}</span>
              <span class="font-mono text-xs font-semibold text-foreground tabular-nums" data-testid="price-chart-value">{{ formatDisplayPrice(hovered.close) }}</span>
            </template>
            <template v-else>
              <span class="text-[11px] text-muted-foreground">{{ selectedPeriod }} 区间</span>
              <span
                v-if="periodReturnPct !== null"
                data-testid="price-chart-period-return"
                class="text-xs font-semibold tabular-nums"
                :class="periodReturnPct > 0 ? 'text-bull' : periodReturnPct < 0 ? 'text-bear' : 'text-muted-foreground'"
              >
                {{ formatPercent(periodReturnPct) }}
              </span>
              <span class="sr-only" data-testid="price-chart-value">{{ formatDisplayPrice(display?.close) }}</span>
            </template>
          </div>
        </template>
        <template v-else>
          <p class="text-[11px] text-muted-foreground">{{ display?.date ?? '历史收盘价' }}</p>
          <div class="flex items-baseline gap-2">
            <p class="font-semibold tabular-nums" :class="compact ? 'text-sm' : 'text-xl'" data-testid="price-chart-value">{{ formatDisplayPrice(display?.close) }}</p>
            <span
              v-if="periodReturnPct !== null && !hovered"
              data-testid="price-chart-period-return"
              class="text-xs font-medium tabular-nums"
              :class="periodReturnPct > 0 ? 'text-bull' : periodReturnPct < 0 ? 'text-bear' : 'text-muted-foreground'"
            >
              {{ selectedPeriod }} {{ formatPercent(periodReturnPct) }}
            </span>
          </div>
        </template>
      </div>
      <div role="group" aria-label="行情周期" class="flex shrink-0 gap-0.5 rounded-full bg-muted/80 p-0.5">
        <button
          v-for="item in PRICE_PERIODS"
          :key="item"
          type="button"
          :aria-pressed="selectedPeriod === item"
          :data-testid="'price-period-' + item"
          :title="item === '1Y' && !periodCoverage['1Y'] ? '当前冻结证据仅包含近 3 个月历史数据' : undefined"
          class="rounded-full py-0.5 text-[11px] font-medium transition-all transition-mercury-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :class="[
            rail || compact ? 'px-2.5' : 'px-3',
            selectedPeriod === item ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            item === '1Y' && !periodCoverage['1Y'] ? 'opacity-50' : '',
          ]"
          @click="changePeriod(item)"
        >
          {{ item }}
        </button>
      </div>
    </div>
    <div class="relative" :class="rail ? 'mt-2' : compact ? 'mt-2' : 'mt-3'">
      <div ref="container" class="w-full" :class="rail ? 'h-[164px]' : compact ? 'h-[196px]' : 'h-[240px]'" aria-label="历史收盘价走势图" />
      <p v-if="visible.points.length === 0" class="absolute inset-0 grid place-items-center bg-card text-sm text-muted-foreground">暂无可用行情数据</p>
    </div>
    <p v-if="visible.points.length > 0" class="mt-2 text-[11px] text-muted-foreground tabular-nums" data-testid="price-chart-coverage">{{ visible.points[0]?.date }} — {{ visible.points.at(-1)?.date }} · {{ visible.points.length }} 个观测日<span v-if="visible.partial"> · 仅展示当前区间已有数据<span class="sr-only"> {{ selectedPeriod }} 历史覆盖不确定</span></span></p>
  </section>
</template>
