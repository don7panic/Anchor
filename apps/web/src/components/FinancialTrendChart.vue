<script setup lang="ts">
import ReportReferences from "@/components/ReportReferences.vue";
import {
  type FinancialPeriodPoint,
  type FinancialTrendSeries,
  type FinancialViewMode,
  getSeriesPointsForMode,
} from "@/utils/adapters/financial-series";
import { formatCompact, formatNumber, formatPercent, isFiniteNumber } from "@/utils/format";
import type { CitationSource, EvidenceRecord } from "@anchor/shared";
import { BarChart3 } from "lucide-vue-next";
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    seriesList: readonly FinancialTrendSeries[];
    sources: readonly CitationSource[];
    evidence: readonly EvidenceRecord[];
    valid?: boolean;
  }>(),
  { valid: true },
);

const emit = defineEmits<{
  selectCitation: [source: CitationSource];
  selectUnusedEvidence: [record: EvidenceRecord];
}>();

const VIEW_W = 640;
const VIEW_H = 260;
const PAD_TOP = 24;
const PAD_BOTTOM = 42;
const PAD_LEFT = 62;
const PAD_RIGHT_WITH_YOY = 54;
const PAD_RIGHT_NO_YOY = 20;
const PLOT_H = VIEW_H - PAD_TOP - PAD_BOTTOM;

const modeByKey = ref<Record<string, FinancialViewMode>>({});
const selectedIndexByKey = ref<Record<string, number>>({});

const sourceById = computed(() => {
  const map = new Map<string, CitationSource>();
  for (const src of props.sources) {
    if (!map.has(src.evidenceId)) map.set(src.evidenceId, src);
  }
  return map;
});

const evidenceById = computed(() => {
  const map = new Map<string, EvidenceRecord>();
  for (const rec of props.evidence) {
    if (!map.has(rec.evidenceId)) map.set(rec.evidenceId, rec);
  }
  return map;
});

function safeNum(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function seriesKeyOf(series: FinancialTrendSeries): string {
  return `${series.source}:${series.ticker}:${series.currency ?? "UNKNOWN"}`;
}

function activeModeOf(series: FinancialTrendSeries): FinancialViewMode {
  const key = seriesKeyOf(series);
  const chosen = modeByKey.value[key];
  if (chosen && series.availableModes.some((m) => m.id === chosen)) {
    return chosen;
  }
  return series.defaultMode;
}

function switchMode(series: FinancialTrendSeries, mode: FinancialViewMode): void {
  const key = seriesKeyOf(series);
  modeByKey.value = { ...modeByKey.value, [key]: mode };
  const points = getSeriesPointsForMode(series, mode);
  selectedIndexByKey.value = {
    ...selectedIndexByKey.value,
    [key]: Math.max(0, points.length - 1),
  };
}

function selectPeriod(key: string, index: number): void {
  selectedIndexByKey.value = { ...selectedIndexByKey.value, [key]: index };
}

interface BarRect {
  x: number;
  y: number;
  width: number;
  height: number;
  negative: boolean;
  value: number;
}

interface LineDot {
  x: number;
  y: number;
  value: number;
  index: number;
}

interface AxisTick {
  y: number;
  label: string;
}

interface RenderedSlot {
  index: number;
  point: FinancialPeriodPoint;
  slotX: number;
  slotW: number;
  centerX: number;
  showLabel: boolean;
  revenueBar: BarRect | null;
  netProfitBar: BarRect | null;
}

interface RenderedCard {
  key: string;
  series: FinancialTrendSeries;
  mode: FinancialViewMode;
  points: FinancialPeriodPoint[];
  selectedIndex: number;
  selectedPoint: FinancialPeriodPoint;
  hasMixedPeriods: boolean;
  hasYoY: boolean;
  hasNegative: boolean;
  padRight: number;
  plotW: number;
  zeroY: number;
  leftTicks: AxisTick[];
  rightTicks: AxisTick[];
  slots: RenderedSlot[];
  revYoYPaths: string[];
  revYoYDots: LineDot[];
  niYoYPaths: string[];
  niYoYDots: LineDot[];
  citedIds: string[];
  unusedRecords: EvidenceRecord[];
}

function computeBarRect(
  value: number | null,
  x: number,
  width: number,
  zeroY: number,
  yForAmount: (v: number) => number,
): BarRect | null {
  if (value === null || !Number.isFinite(value)) return null;
  const valY = safeNum(yForAmount(value), zeroY);
  if (value >= 0) {
    const top = Math.min(zeroY, valY);
    const height = value > 0 ? Math.max(1, zeroY - top) : 0;
    return {
      x: safeNum(x),
      y: safeNum(top),
      width: Math.max(0, safeNum(width)),
      height: Math.max(0, safeNum(height)),
      negative: false,
      value,
    };
  }
  const bottom = Math.max(zeroY, valY);
  const height = Math.max(1, bottom - zeroY);
  return {
    x: safeNum(x),
    y: safeNum(zeroY),
    width: Math.max(0, safeNum(width)),
    height: Math.max(0, safeNum(height)),
    negative: true,
    value,
  };
}

function buildLineSeries(
  values: readonly (number | null)[],
  centerXOf: (idx: number) => number,
  yForYoY: (v: number) => number,
): { paths: string[]; dots: LineDot[] } {
  const paths: string[] = [];
  const dots: LineDot[] = [];
  let current: string[] = [];

  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === null || val === undefined || !Number.isFinite(val)) {
      if (current.length >= 2) paths.push(current.join(" "));
      current = [];
      continue;
    }
    const x = safeNum(centerXOf(i));
    const y = safeNum(yForYoY(val));
    dots.push({ x, y, value: val, index: i });
    current.push(`${current.length === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  if (current.length >= 2) paths.push(current.join(" "));

  return { paths, dots };
}

function formatAxisPct(value: number, span: number): string {
  const digits = span < 10 ? 1 : 0;
  const formatted = formatNumber(value, digits);
  return `${value > 0 ? "+" : ""}${formatted}%`;
}

function buildCard(series: FinancialTrendSeries): RenderedCard | null {
  const mode = activeModeOf(series);
  const points = getSeriesPointsForMode(series, mode);
  if (points.length < 2) return null;

  const key = seriesKeyOf(series);
  const storedIndex = selectedIndexByKey.value[key];
  const selectedIndex =
    storedIndex !== undefined && storedIndex >= 0 && storedIndex < points.length
      ? storedIndex
      : points.length - 1;
  const selectedPoint = points[selectedIndex] ?? points[points.length - 1];
  if (!selectedPoint) return null;

  const kindSet = new Set(points.map((p) => p.periodKind));
  const hasMixedPeriods =
    mode === "all" &&
    (kindSet.size > 1 || (points.some((p) => p.cumulative) && kindSet.has("annual")));

  const amountValues: number[] = [];
  const yoyValues: number[] = [];
  let hasNegative = false;

  for (const pt of points) {
    if (isFiniteNumber(pt.revenue)) {
      amountValues.push(pt.revenue);
      if (pt.revenue < 0) hasNegative = true;
    }
    if (isFiniteNumber(pt.netProfit)) {
      amountValues.push(pt.netProfit);
      if (pt.netProfit < 0) hasNegative = true;
    }
    if (isFiniteNumber(pt.revenueYoY)) yoyValues.push(pt.revenueYoY);
    if (isFiniteNumber(pt.netProfitYoY)) yoyValues.push(pt.netProfitYoY);
  }

  const hasYoY = yoyValues.length > 0;
  const padRight = hasYoY ? PAD_RIGHT_WITH_YOY : PAD_RIGHT_NO_YOY;
  const plotW = VIEW_W - PAD_LEFT - padRight;

  const rawMin = amountValues.length > 0 ? Math.min(...amountValues) : 0;
  const rawMax = amountValues.length > 0 ? Math.max(...amountValues) : 0;
  let domainMin = Math.min(0, rawMin < 0 ? rawMin * 1.12 : 0);
  let domainMax = Math.max(0, rawMax > 0 ? rawMax * 1.14 : 0);
  if (!Number.isFinite(domainMin) || !Number.isFinite(domainMax) || domainMax - domainMin <= 0) {
    domainMin = 0;
    domainMax = 1;
  }
  const amountSpan = domainMax - domainMin;
  const yForAmount = (val: number): number =>
    safeNum(PAD_TOP + ((domainMax - val) / amountSpan) * PLOT_H, PAD_TOP + PLOT_H);
  const zeroY = yForAmount(0);

  const leftTicks: AxisTick[] = [];
  for (let i = 0; i <= 3; i += 1) {
    const val = domainMin + (amountSpan * i) / 3;
    leftTicks.push({
      y: yForAmount(val),
      label: formatCompact(Math.abs(val) < 1e-9 ? 0 : val),
    });
  }

  let yoyMin = -10;
  let yoyMax = 10;
  let yoySpan = 20;
  if (hasYoY) {
    const yRawMin = Math.min(...yoyValues);
    const yRawMax = Math.max(...yoyValues);
    const yRawSpan = yRawMax - yRawMin;
    const pad = yRawSpan === 0 ? Math.max(5, Math.abs(yRawMax) * 0.1 || 10) : yRawSpan * 0.15;
    yoyMin = yRawMin - pad;
    yoyMax = yRawMax + pad;
    yoySpan = Math.max(1e-6, yoyMax - yoyMin);
  }
  const yForYoY = (val: number): number =>
    safeNum(PAD_TOP + ((yoyMax - val) / yoySpan) * PLOT_H, PAD_TOP + PLOT_H / 2);

  const rightTicks: AxisTick[] = [];
  if (hasYoY) {
    for (let i = 0; i <= 3; i += 1) {
      const val = yoyMin + (yoySpan * i) / 3;
      rightTicks.push({
        y: yForYoY(val),
        label: formatAxisPct(val, yoySpan),
      });
    }
  }

  const slotW = plotW / Math.max(1, points.length);
  const groupW = Math.min(54, slotW * 0.68);
  const gap = Math.min(4, Math.max(2, groupW * 0.1));
  const barW = Math.max(3, (groupW - gap) / 2);
  const centerXOf = (idx: number): number => safeNum(PAD_LEFT + slotW * idx + slotW / 2);

  const slots: RenderedSlot[] = points.map((point, index) => {
    const slotX = safeNum(PAD_LEFT + slotW * index);
    const centerX = centerXOf(index);
    const revX = centerX - gap / 2 - barW;
    const niX = centerX + gap / 2;
    const showLabel =
      points.length <= 8 || index === 0 || index === points.length - 1 || index % 2 === 0;
    return {
      index,
      point,
      slotX,
      slotW: safeNum(slotW),
      centerX,
      showLabel,
      revenueBar: computeBarRect(point.revenue, revX, barW, zeroY, yForAmount),
      netProfitBar: computeBarRect(point.netProfit, niX, barW, zeroY, yForAmount),
    };
  });

  const revYoY = hasYoY
    ? buildLineSeries(
        points.map((p) => p.revenueYoY),
        centerXOf,
        yForYoY,
      )
    : { paths: [], dots: [] };
  const niYoY = hasYoY
    ? buildLineSeries(
        points.map((p) => p.netProfitYoY),
        centerXOf,
        yForYoY,
      )
    : { paths: [], dots: [] };

  const citedIds: string[] = [];
  const unusedRecords: EvidenceRecord[] = [];
  for (const id of series.evidenceIds) {
    if (sourceById.value.has(id)) {
      citedIds.push(id);
    } else {
      const rec = evidenceById.value.get(id);
      if (rec) unusedRecords.push(rec);
    }
  }

  return {
    key,
    series,
    mode,
    points,
    selectedIndex,
    selectedPoint,
    hasMixedPeriods,
    hasYoY,
    hasNegative,
    padRight,
    plotW,
    zeroY,
    leftTicks,
    rightTicks,
    slots,
    revYoYPaths: revYoY.paths,
    revYoYDots: revYoY.dots,
    niYoYPaths: niYoY.paths,
    niYoYDots: niYoY.dots,
    citedIds,
    unusedRecords,
  };
}

const cards = computed<RenderedCard[]>(() => {
  if (!props.valid) return [];
  const out: RenderedCard[] = [];
  for (const series of props.seriesList) {
    const card = buildCard(series);
    if (card) out.push(card);
  }
  return out;
});

function formatAmount(value: number | null, series: FinancialTrendSeries): string {
  if (!isFiniteNumber(value)) return "—";
  const compact = formatCompact(value);
  return series.currency && !series.currencyUnverified ? `${compact} ${series.currency}` : compact;
}

function slotAriaLabel(point: FinancialPeriodPoint, series: FinancialTrendSeries): string {
  const rev = formatAmount(point.revenue, series);
  const ni = formatAmount(point.netProfit, series);
  const revYoY = isFiniteNumber(point.revenueYoY)
    ? `，同比 ${formatPercent(point.revenueYoY)}`
    : "";
  const niYoY = isFiniteNumber(point.netProfitYoY)
    ? `，同比 ${formatPercent(point.netProfitYoY)}`
    : "";
  return `${point.fullLabel}：营业收入 ${rev}${revYoY}；归母净利润 ${ni}${niYoY}`;
}
</script>

<template>
  <section
    v-if="valid && cards.length > 0"
    data-testid="financial-trend-chart"
    class="space-y-4 min-w-0"
  >
    <article
      v-for="card in cards"
      :key="card.key"
      data-testid="financial-trend-card"
      :data-ticker="card.series.ticker"
      class="mercury-surface min-w-0 space-y-3 p-4 sm:p-5"
    >
      <!-- Header -->
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0 space-y-0.5">
          <div class="flex flex-wrap items-center gap-2">
            <BarChart3 class="h-4 w-4 shrink-0 text-primary" />
            <h3 class="text-sm font-semibold text-foreground">
              财务趋势 · {{ card.series.ticker }}
              <span v-if="card.series.name" class="font-normal text-muted-foreground">
                {{ card.series.name }}
              </span>
            </h3>
            <span
              v-if="card.series.currencyUnverified"
              data-testid="financial-currency-unverified"
              class="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
            >
              财报原币种未核验
            </span>
            <span
              v-else-if="card.series.currency"
              data-testid="financial-currency-badge"
              class="inline-flex items-center rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            >
              {{ card.series.currency }}
            </span>
          </div>
          <p class="text-[11px] text-muted-foreground">
            营业收入与归母净利润（左轴）{{ card.hasYoY ? " · 同比增速（右轴）" : "" }}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div
            v-if="card.series.availableModes.length > 1"
            role="group"
            aria-label="报告期口径"
            class="flex shrink-0 gap-0.5 rounded-full bg-muted/80 p-0.5 print:hidden"
          >
            <button
              v-for="item in card.series.availableModes"
              :key="item.id"
              type="button"
              :aria-pressed="card.mode === item.id"
              :data-testid="`financial-mode-${item.id}`"
              class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :class="
                card.mode === item.id
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="switchMode(card.series, item.id)"
            >
              {{ item.label }}
            </button>
          </div>

          <ReportReferences
            v-if="card.citedIds.length > 0"
            :ids="card.citedIds"
            :sources="sources"
            @select="emit('selectCitation', $event)"
          />

          <button
            v-for="(rec, idx) in card.unusedRecords"
            :key="rec.evidenceId"
            type="button"
            :data-testid="
              card.unusedRecords.length === 1
                ? `financial-unused-evidence-${card.series.ticker}`
                : `financial-unused-evidence-${card.series.ticker}-${idx}`
            "
            class="inline-flex items-center rounded-md border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:hidden"
            @click="emit('selectUnusedEvidence', rec)"
          >
            {{ card.unusedRecords.length === 1 ? "查看财报证据" : `财报证据 ${idx + 1}` }}
          </button>
        </div>
      </div>

      <!-- Mixed-period notice -->
      <p
        v-if="card.hasMixedPeriods"
        data-testid="financial-mixed-period-notice"
        class="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300"
      >
        含累计/跨期报告，柱高请结合期别阅读
      </p>

      <!-- Top fixed interactive detail bar (mobile 390px safe, zero clipping) -->
      <div
        data-testid="financial-detail-bar"
        class="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs sm:grid-cols-3"
      >
        <div class="col-span-2 min-w-0 sm:col-span-1">
          <p class="text-[11px] text-muted-foreground">当前期别</p>
          <p class="truncate font-semibold text-foreground tabular-nums">
            {{ card.selectedPoint.fullLabel }}
            <span
              v-if="card.selectedPoint.cumulative"
              class="ml-1 font-normal text-amber-700 dark:text-amber-300"
            >
              累计
            </span>
          </p>
        </div>
        <div class="min-w-0">
          <p class="text-[11px] text-muted-foreground">营业收入</p>
          <p class="font-semibold text-foreground tabular-nums">
            {{ formatAmount(card.selectedPoint.revenue, card.series) }}
          </p>
          <p
            v-if="isFiniteNumber(card.selectedPoint.revenueYoY)"
            class="text-[11px] tabular-nums"
            :class="
              card.selectedPoint.revenueYoY >= 0
                ? 'text-amber-700 dark:text-amber-300'
                : 'text-rose-600 dark:text-rose-400'
            "
          >
            同比 {{ formatPercent(card.selectedPoint.revenueYoY) }}
          </p>
        </div>
        <div class="min-w-0">
          <p class="text-[11px] text-muted-foreground">归母净利润</p>
          <p
            class="font-semibold tabular-nums"
            :class="
              isFiniteNumber(card.selectedPoint.netProfit) && card.selectedPoint.netProfit < 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-foreground'
            "
          >
            {{ formatAmount(card.selectedPoint.netProfit, card.series) }}
          </p>
          <p
            v-if="isFiniteNumber(card.selectedPoint.netProfitYoY)"
            class="text-[11px] tabular-nums"
            :class="
              card.selectedPoint.netProfitYoY >= 0
                ? 'text-sky-700 dark:text-sky-300'
                : 'text-rose-600 dark:text-rose-400'
            "
          >
            同比 {{ formatPercent(card.selectedPoint.netProfitYoY) }}
          </p>
        </div>
      </div>

      <!-- Pure Vue SVG Chart -->
      <div class="w-full min-w-0">
        <svg
          :viewBox="`0 0 ${VIEW_W} ${VIEW_H}`"
          class="h-auto w-full select-none"
          role="img"
          :aria-label="`${card.series.ticker} 财务趋势柱状与同比增速图`"
        >
          <!-- Horizontal grid lines -->
          <line
            v-for="(tick, idx) in card.leftTicks"
            :key="`grid-${idx}`"
            :x1="PAD_LEFT"
            :y1="tick.y"
            :x2="VIEW_W - card.padRight"
            :y2="tick.y"
            stroke="hsl(var(--border))"
            stroke-width="1"
            stroke-dasharray="3 3"
          />

          <!-- Selected period highlight band -->
          <rect
            v-if="card.slots[card.selectedIndex]"
            :x="card.slots[card.selectedIndex]!.slotX"
            :y="PAD_TOP"
            :width="card.slots[card.selectedIndex]!.slotW"
            :height="PLOT_H"
            fill="hsl(var(--muted))"
            fill-opacity="0.55"
            rx="4"
          />

          <!-- Zero baseline -->
          <line
            data-testid="financial-zero-baseline"
            :x1="PAD_LEFT"
            :y1="card.zeroY"
            :x2="VIEW_W - card.padRight"
            :y2="card.zeroY"
            :stroke="card.hasNegative ? 'hsl(var(--muted-foreground))' : 'hsl(var(--border))'"
            :stroke-opacity="card.hasNegative ? 0.6 : 1"
            :stroke-width="card.hasNegative ? 1.25 : 1"
          />

          <!-- Bars -->
          <g v-for="slot in card.slots" :key="`bars-${slot.point.periodKey}`">
            <rect
              v-if="slot.revenueBar"
              data-bar-role="revenue"
              :data-negative="slot.revenueBar.negative ? 'true' : 'false'"
              :x="slot.revenueBar.x"
              :y="slot.revenueBar.y"
              :width="slot.revenueBar.width"
              :height="slot.revenueBar.height"
              fill="hsl(var(--primary))"
              :fill-opacity="slot.index === card.selectedIndex ? 0.95 : 0.78"
              rx="2"
            />
            <rect
              v-if="slot.netProfitBar"
              data-bar-role="net-profit"
              :data-negative="slot.netProfitBar.negative ? 'true' : 'false'"
              :data-zero-y="card.zeroY.toFixed(2)"
              :x="slot.netProfitBar.x"
              :y="slot.netProfitBar.y"
              :width="slot.netProfitBar.width"
              :height="slot.netProfitBar.height"
              :fill-opacity="slot.index === card.selectedIndex ? 0.95 : 0.8"
              :class="
                slot.netProfitBar.negative
                  ? 'fill-rose-500 dark:fill-rose-400'
                  : 'fill-emerald-600 dark:fill-emerald-400'
              "
              rx="2"
            />
          </g>

          <!-- YoY lines & dots -->
          <g v-if="card.hasYoY" data-testid="financial-yoy-series">
            <path
              v-for="(d, idx) in card.revYoYPaths"
              :key="`rev-yoy-path-${idx}`"
              data-line-role="revenue-yoy"
              :d="d"
              fill="none"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="stroke-amber-500 dark:stroke-amber-400"
            />
            <circle
              v-for="dot in card.revYoYDots"
              :key="`rev-yoy-dot-${dot.index}`"
              :cx="dot.x"
              :cy="dot.y"
              :r="dot.index === card.selectedIndex ? 4 : 2.6"
              class="fill-amber-500 stroke-card dark:fill-amber-400"
              stroke-width="1.2"
            />

            <path
              v-for="(d, idx) in card.niYoYPaths"
              :key="`ni-yoy-path-${idx}`"
              data-line-role="net-profit-yoy"
              :d="d"
              fill="none"
              stroke-width="1.8"
              stroke-dasharray="4 3"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="stroke-sky-500 dark:stroke-sky-400"
            />
            <circle
              v-for="dot in card.niYoYDots"
              :key="`ni-yoy-dot-${dot.index}`"
              :cx="dot.x"
              :cy="dot.y"
              :r="dot.index === card.selectedIndex ? 4 : 2.6"
              class="fill-sky-500 stroke-card dark:fill-sky-400"
              stroke-width="1.2"
            />
          </g>

          <!-- Left axis ticks -->
          <g data-testid="financial-amount-axis">
            <text
              v-for="(tick, idx) in card.leftTicks"
              :key="`ltick-${idx}`"
              :x="PAD_LEFT - 6"
              :y="tick.y + 3"
              text-anchor="end"
              font-size="10"
              fill="hsl(var(--muted-foreground))"
              class="tabular-nums"
            >
              {{ tick.label }}
            </text>
          </g>

          <!-- Right axis ticks (YoY %) -->
          <g v-if="card.hasYoY" data-testid="financial-yoy-axis">
            <text
              v-for="(tick, idx) in card.rightTicks"
              :key="`rtick-${idx}`"
              :x="VIEW_W - card.padRight + 6"
              :y="tick.y + 3"
              text-anchor="start"
              font-size="10"
              fill="hsl(var(--muted-foreground))"
              class="tabular-nums"
            >
              {{ tick.label }}
            </text>
          </g>

          <!-- X-axis labels -->
          <g>
            <text
              v-for="slot in card.slots"
              v-show="slot.showLabel || slot.index === card.selectedIndex"
              :key="`xlabel-${slot.point.periodKey}`"
              :x="slot.centerX"
              :y="VIEW_H - 16"
              text-anchor="middle"
              font-size="10"
              :font-weight="slot.index === card.selectedIndex ? '600' : '400'"
              :fill="
                slot.index === card.selectedIndex
                  ? 'hsl(var(--foreground))'
                  : 'hsl(var(--muted-foreground))'
              "
              class="tabular-nums"
            >
              {{ slot.point.label }}
            </text>
          </g>

          <!-- Interactive full-height hit areas -->
          <rect
            v-for="slot in card.slots"
            :key="`hit-${slot.point.periodKey}`"
            :data-testid="`financial-period-slot-${slot.index}`"
            :x="slot.slotX"
            :y="PAD_TOP"
            :width="slot.slotW"
            :height="PLOT_H + PAD_BOTTOM - 8"
            fill="transparent"
            tabindex="0"
            role="button"
            :aria-label="slotAriaLabel(slot.point, card.series)"
            class="cursor-pointer focus:outline-none"
            @mouseenter="selectPeriod(card.key, slot.index)"
            @click="selectPeriod(card.key, slot.index)"
            @focus="selectPeriod(card.key, slot.index)"
            @keydown.enter.prevent="selectPeriod(card.key, slot.index)"
            @keydown.space.prevent="selectPeriod(card.key, slot.index)"
          />
        </svg>
      </div>

      <!-- Legend -->
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
        <span class="inline-flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-[2px] bg-primary/85" />
          营业收入
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-[2px] bg-emerald-600/80 dark:bg-emerald-400/80" />
          归母净利润
        </span>
        <span v-if="card.hasNegative" class="inline-flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-[2px] bg-rose-500/80 dark:bg-rose-400/80" />
          亏损期
        </span>
        <span v-if="card.revYoYDots.length > 0" class="inline-flex items-center gap-1.5">
          <span class="inline-block h-0.5 w-3.5 bg-amber-500 dark:bg-amber-400" />
          营收同比
        </span>
        <span v-if="card.niYoYDots.length > 0" class="inline-flex items-center gap-1.5">
          <span class="inline-block h-0.5 w-3.5 border-t-2 border-dashed border-sky-500 dark:border-sky-400" />
          净利同比
        </span>
      </div>
    </article>
  </section>
</template>
