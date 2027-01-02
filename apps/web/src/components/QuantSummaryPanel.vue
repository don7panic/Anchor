<script setup lang="ts">
import DcfInteractiveControls from "@/components/DcfInteractiveControls.vue";
import MetricTooltip from "@/components/MetricTooltip.vue";
import ReportReferences from "@/components/ReportReferences.vue";
import {
  type DcfAdjustment,
  type DcfBaseline,
  type DcfSliderBounds,
  type DcfSliderField,
  applySliderGuard,
  computeSliderBounds,
  extractDcfBaseline,
  formatDcfError,
  recomputeDcf,
} from "@/utils/adapters/dcf-baseline";
import { formatCompact, formatNumber, formatPercent, isFiniteNumber } from "@/utils/format";
import type { CitationSource, Dcf, EvidenceRecord } from "@anchor/shared";
import { Calculator, Grid3x3 } from "lucide-vue-next";
import { computed, reactive, watch } from "vue";

const props = defineProps<{
  evidence: readonly EvidenceRecord[];
  sources: readonly CitationSource[];
}>();

const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();

interface DcfSensitivityGrid {
  discount_pcts: number[];
  growth_pcts: number[];
  values: (number | null)[][];
}

interface DcfCardData {
  evidenceId: string;
  title: string;
  enterpriseValue?: number;
  equityValue?: number;
  impliedSharePrice?: number;
  vsMarketCapPct?: number;
  terminalSharePct?: number;
  discountPct?: number;
  terminalGrowthPct?: number;
  grid?: DcfSensitivityGrid;
  baseline?: DcfBaseline;
  bounds?: DcfSliderBounds;
}

interface DcfCardInteractiveState {
  adjustment: DcfAdjustment;
  guardMessage: string | null;
}

interface DcfDisplayState {
  isModified: boolean;
  impliedSharePrice?: number;
  equityValue?: number;
  vsMarketCapPct?: number;
  terminalSharePct?: number;
  grid?: DcfSensitivityGrid;
  perShareDeltaPct?: number;
  equityDeltaPct?: number;
  vsMarketCapDeltaPp?: number;
  terminalShareDeltaPp?: number;
  errorMessage: string | null;
  activeCell?: { rIdx: number; cIdx: number };
}

interface CorrCardData {
  evidenceId: string;
  title: string;
  labels: string[];
  matrix: (number | null)[][];
}

const citedIds = computed(() => new Set(props.sources.map((s) => s.evidenceId)));

const dcfCards = computed<DcfCardData[]>(() => {
  const out: DcfCardData[] = [];
  for (const record of props.evidence) {
    if (record.kind !== "compute" || record.source !== "quant:dcf") continue;
    if (!citedIds.value.has(record.evidenceId)) continue;
    const payload = record.rawPayload as Record<string, unknown> | null | undefined;
    if (!payload || typeof payload !== "object") continue;

    let grid: DcfSensitivityGrid | undefined;
    const rawGrid = (payload.grid ?? payload.sensitivity) as
      | Record<string, unknown>
      | null
      | undefined;
    const rawValues = rawGrid?.equity_values ?? rawGrid?.values;
    if (
      rawGrid &&
      Array.isArray(rawGrid.discount_pcts) &&
      Array.isArray(rawGrid.growth_pcts) &&
      Array.isArray(rawValues) &&
      rawGrid.discount_pcts.length > 0 &&
      rawGrid.growth_pcts.length > 0
    ) {
      grid = {
        discount_pcts: rawGrid.discount_pcts.filter(isFiniteNumber),
        growth_pcts: rawGrid.growth_pcts.filter(isFiniteNumber),
        values: (rawValues as unknown[]).map((row) =>
          Array.isArray(row) ? row.map((v) => (isFiniteNumber(v) ? v : null)) : [],
        ),
      };
    }

    const perShareVal = isFiniteNumber(payload.per_share)
      ? payload.per_share
      : isFiniteNumber(payload.implied_share_price)
        ? payload.implied_share_price
        : undefined;

    const baseline = extractDcfBaseline(record);
    const bounds = baseline ? computeSliderBounds(baseline) : undefined;
    const discountPct = isFiniteNumber(payload.discount_pct)
      ? payload.discount_pct
      : baseline?.discountPct;
    const terminalGrowthPct = isFiniteNumber(payload.terminal_growth_pct)
      ? payload.terminal_growth_pct
      : baseline?.terminalGrowthPct;

    const card: DcfCardData = {
      evidenceId: record.evidenceId,
      title: record.title || "DCF 估值模型",
      ...(isFiniteNumber(payload.enterprise_value)
        ? { enterpriseValue: payload.enterprise_value }
        : {}),
      ...(isFiniteNumber(payload.equity_value) ? { equityValue: payload.equity_value } : {}),
      ...(perShareVal !== undefined ? { impliedSharePrice: perShareVal } : {}),
      ...(isFiniteNumber(payload.vs_market_cap_pct)
        ? { vsMarketCapPct: payload.vs_market_cap_pct }
        : {}),
      ...(isFiniteNumber(payload.terminal_share_pct)
        ? { terminalSharePct: payload.terminal_share_pct }
        : {}),
      ...(discountPct !== undefined ? { discountPct } : {}),
      ...(terminalGrowthPct !== undefined ? { terminalGrowthPct } : {}),
      ...(grid ? { grid } : {}),
      ...(baseline ? { baseline } : {}),
      ...(bounds ? { bounds } : {}),
    };

    if (
      card.impliedSharePrice !== undefined ||
      card.equityValue !== undefined ||
      card.enterpriseValue !== undefined ||
      card.grid !== undefined
    ) {
      out.push(card);
    }
  }
  return out.slice(0, 2);
});

const evidenceById = computed(() => {
  const map = new Map<string, EvidenceRecord>();
  for (const item of props.evidence) {
    if (!map.has(item.evidenceId)) map.set(item.evidenceId, item);
  }
  return map;
});

function extractLabelFromEvidence(evidenceId: unknown, fallbackIdx: number): string {
  if (typeof evidenceId === "string") {
    const rec = evidenceById.value.get(evidenceId);
    if (rec?.title) {
      const m = /(?:·|:)\s*([A-Z0-9^.\-]{1,12})\b/.exec(rec.title);
      if (m?.[1]) return m[1];
      return rec.title.slice(0, 12);
    }
  }
  return `序列 ${fallbackIdx + 1}`;
}

const corrCards = computed<CorrCardData[]>(() => {
  const out: CorrCardData[] = [];
  for (const record of props.evidence) {
    if (record.kind !== "compute" || record.source !== "quant:correlation") continue;
    if (!citedIds.value.has(record.evidenceId)) continue;
    const payload = record.rawPayload as Record<string, unknown> | null | undefined;
    if (!payload || typeof payload !== "object") continue;
    const matrix = Array.isArray(payload.matrix)
      ? (payload.matrix as unknown[]).map((row) =>
          Array.isArray(row) ? row.map((v) => (isFiniteNumber(v) ? v : null)) : [],
        )
      : [];
    if (matrix.length < 2) continue;
    let labels = Array.isArray(payload.labels)
      ? payload.labels.filter((l): l is string => typeof l === "string" && l.trim().length > 0)
      : [];
    if (labels.length !== matrix.length) {
      const priceInputs = Array.isArray(payload.priceInputs) ? payload.priceInputs : [];
      const inputIds = Array.isArray(payload.inputEvidenceIds) ? payload.inputEvidenceIds : [];
      labels = matrix.map((_, idx) => {
        const pi = priceInputs[idx] as { evidenceId?: unknown } | undefined;
        return extractLabelFromEvidence(pi?.evidenceId ?? inputIds[idx], idx);
      });
    }
    if (labels.length >= 2 && matrix.length === labels.length) {
      out.push({
        evidenceId: record.evidenceId,
        title: record.title || "跨资产相关性矩阵",
        labels,
        matrix,
      });
    }
  }
  return out.slice(0, 1);
});

function corrCellClass(val: number | null): string {
  if (val === null) return "bg-muted/30 text-muted-foreground";
  if (val >= 0.75) return "bg-primary/20 text-foreground font-semibold";
  if (val >= 0.4) return "bg-primary/10 text-foreground";
  if (val <= -0.4) return "bg-amber-500/20 text-foreground font-semibold";
  return "bg-muted/20 text-muted-foreground";
}

const dcfStateMap = reactive<Record<string, DcfCardInteractiveState>>({});

watch(
  dcfCards,
  (cards) => {
    const validIds = new Set(cards.map((c) => c.evidenceId));
    for (const key of Object.keys(dcfStateMap)) {
      if (!validIds.has(key)) {
        delete dcfStateMap[key];
      }
    }
  },
  { immediate: true },
);

function getDefaultAdjustment(baseline: DcfBaseline): DcfAdjustment {
  return {
    discountPct: baseline.discountPct,
    terminalGrowthPct: baseline.terminalGrowthPct,
    growthDeltaPct: 0,
  };
}

function getCardAdjustment(card: DcfCardData): DcfAdjustment {
  if (!card.baseline) {
    return { discountPct: 0, terminalGrowthPct: 0, growthDeltaPct: 0 };
  }
  return dcfStateMap[card.evidenceId]?.adjustment ?? getDefaultAdjustment(card.baseline);
}

function getCardGuardMessage(card: DcfCardData): string | null {
  return dcfStateMap[card.evidenceId]?.guardMessage ?? null;
}

function handleSliderAdjust(card: DcfCardData, field: DcfSliderField, value: number) {
  if (!card.baseline || !card.bounds) return;
  const current = getCardAdjustment(card);
  const { adjustment, guardMessage } = applySliderGuard(current, field, value, card.bounds);
  dcfStateMap[card.evidenceId] = { adjustment, guardMessage };
}

function handleSliderReset(card: DcfCardData) {
  delete dcfStateMap[card.evidenceId];
}

function calcRelativeDeltaPct(current: number, base: number | undefined): number | undefined {
  if (!isFiniteNumber(base) || base === 0) return undefined;
  const delta = ((current - base) / Math.abs(base)) * 100;
  return Number.isFinite(delta) ? delta : undefined;
}

function findClosestGridCell(
  grid: DcfSensitivityGrid,
  discountPct: number,
  terminalGrowthPct: number,
): { rIdx: number; cIdx: number } | undefined {
  let bestR = -1;
  let bestRDist = Number.POSITIVE_INFINITY;
  for (let r = 0; r < grid.discount_pcts.length; r++) {
    const val = grid.discount_pcts[r];
    if (val === undefined) continue;
    const dist = Math.abs(val - discountPct);
    if (dist < bestRDist) {
      bestRDist = dist;
      bestR = r;
    }
  }
  let bestC = -1;
  let bestCDist = Number.POSITIVE_INFINITY;
  for (let c = 0; c < grid.growth_pcts.length; c++) {
    const val = grid.growth_pcts[c];
    if (val === undefined) continue;
    const dist = Math.abs(val - terminalGrowthPct);
    if (dist < bestCDist) {
      bestCDist = dist;
      bestC = c;
    }
  }
  return bestR >= 0 && bestC >= 0 ? { rIdx: bestR, cIdx: bestC } : undefined;
}

const dcfDisplayMap = computed<Record<string, DcfDisplayState>>(() => {
  const result: Record<string, DcfDisplayState> = {};
  for (const card of dcfCards.value) {
    const baseline = card.baseline;
    if (!baseline) {
      result[card.evidenceId] = {
        isModified: false,
        ...(card.impliedSharePrice !== undefined
          ? { impliedSharePrice: card.impliedSharePrice }
          : {}),
        ...(card.equityValue !== undefined ? { equityValue: card.equityValue } : {}),
        ...(card.vsMarketCapPct !== undefined ? { vsMarketCapPct: card.vsMarketCapPct } : {}),
        ...(card.terminalSharePct !== undefined ? { terminalSharePct: card.terminalSharePct } : {}),
        ...(card.grid ? { grid: card.grid } : {}),
        errorMessage: null,
      };
      continue;
    }

    const adj = getCardAdjustment(card);
    const isModified =
      Math.abs(adj.discountPct - baseline.discountPct) > 1e-6 ||
      Math.abs(adj.terminalGrowthPct - baseline.terminalGrowthPct) > 1e-6 ||
      Math.abs(adj.growthDeltaPct) > 1e-6;

    if (!isModified) {
      result[card.evidenceId] = {
        isModified: false,
        ...(card.impliedSharePrice !== undefined
          ? { impliedSharePrice: card.impliedSharePrice }
          : {}),
        ...(card.equityValue !== undefined ? { equityValue: card.equityValue } : {}),
        ...(card.vsMarketCapPct !== undefined ? { vsMarketCapPct: card.vsMarketCapPct } : {}),
        ...(card.terminalSharePct !== undefined ? { terminalSharePct: card.terminalSharePct } : {}),
        ...(card.grid ? { grid: card.grid } : {}),
        errorMessage: null,
      };
      continue;
    }

    const recomputed: Dcf | { error: string } = recomputeDcf(baseline, adj);
    if ("error" in recomputed) {
      result[card.evidenceId] = {
        isModified: true,
        ...(card.impliedSharePrice !== undefined
          ? { impliedSharePrice: card.impliedSharePrice }
          : {}),
        ...(card.equityValue !== undefined ? { equityValue: card.equityValue } : {}),
        ...(card.vsMarketCapPct !== undefined ? { vsMarketCapPct: card.vsMarketCapPct } : {}),
        ...(card.terminalSharePct !== undefined ? { terminalSharePct: card.terminalSharePct } : {}),
        ...(card.grid ? { grid: card.grid } : {}),
        errorMessage: formatDcfError(recomputed.error),
      };
      continue;
    }

    const nextPerShare = recomputed.per_share ?? card.impliedSharePrice;
    const nextEquity = recomputed.equity_value;
    const nextVsMcap = recomputed.vs_market_cap_pct ?? card.vsMarketCapPct;
    const nextTermShare = recomputed.terminal_share_pct;
    const nextGrid: DcfSensitivityGrid | undefined = recomputed.grid
      ? {
          discount_pcts: recomputed.grid.discount_pcts,
          growth_pcts: recomputed.grid.growth_pcts,
          values: recomputed.grid.equity_values,
        }
      : card.grid;

    const perShareDeltaPct =
      nextPerShare !== undefined
        ? calcRelativeDeltaPct(nextPerShare, card.impliedSharePrice)
        : undefined;
    const equityDeltaPct = calcRelativeDeltaPct(nextEquity, card.equityValue);
    const vsMarketCapDeltaPp =
      nextVsMcap !== undefined && card.vsMarketCapPct !== undefined
        ? nextVsMcap - card.vsMarketCapPct
        : undefined;
    const terminalShareDeltaPp =
      card.terminalSharePct !== undefined ? nextTermShare - card.terminalSharePct : undefined;
    const activeCell = nextGrid
      ? findClosestGridCell(nextGrid, adj.discountPct, adj.terminalGrowthPct)
      : undefined;

    result[card.evidenceId] = {
      isModified: true,
      ...(nextPerShare !== undefined ? { impliedSharePrice: nextPerShare } : {}),
      equityValue: nextEquity,
      ...(nextVsMcap !== undefined ? { vsMarketCapPct: nextVsMcap } : {}),
      terminalSharePct: nextTermShare,
      ...(nextGrid ? { grid: nextGrid } : {}),
      ...(perShareDeltaPct !== undefined ? { perShareDeltaPct } : {}),
      ...(equityDeltaPct !== undefined ? { equityDeltaPct } : {}),
      ...(vsMarketCapDeltaPp !== undefined ? { vsMarketCapDeltaPp } : {}),
      ...(terminalShareDeltaPp !== undefined ? { terminalShareDeltaPp } : {}),
      ...(activeCell ? { activeCell } : {}),
      errorMessage: null,
    };
  }
  return result;
});

function formatSignedPp(delta: number): string {
  const fixed = Math.abs(delta).toFixed(1);
  if (fixed === "0.0") return "0.0 pp";
  return `${delta > 0 ? "+" : "-"}${fixed} pp`;
}

function isBaseDcfCell(
  card: DcfCardData,
  grid: DcfSensitivityGrid,
  rIdx: number,
  cIdx: number,
): boolean {
  const wacc = grid.discount_pcts[rIdx];
  const g = grid.growth_pcts[cIdx];
  const baseWacc = card.baseline?.discountPct ?? card.discountPct;
  const baseG = card.baseline?.terminalGrowthPct ?? card.terminalGrowthPct;
  return (
    baseWacc !== undefined &&
    baseG !== undefined &&
    wacc !== undefined &&
    g !== undefined &&
    Math.abs(wacc - baseWacc) < 0.05 &&
    Math.abs(g - baseG) < 0.05
  );
}

function isActiveDcfCell(
  display: DcfDisplayState | undefined,
  rIdx: number,
  cIdx: number,
): boolean {
  return (
    display?.isModified === true &&
    display.activeCell !== undefined &&
    display.activeCell.rIdx === rIdx &&
    display.activeCell.cIdx === cIdx
  );
}

function dcfCellClass(
  card: DcfCardData,
  display: DcfDisplayState | undefined,
  grid: DcfSensitivityGrid,
  rIdx: number,
  cIdx: number,
): string {
  const isBase = isBaseDcfCell(card, grid, rIdx, cIdx);
  const isActive = isActiveDcfCell(display, rIdx, cIdx);
  if (isBase) {
    return "bg-primary/15 font-bold text-primary ring-1 ring-inset ring-primary/40";
  }
  if (isActive) {
    return "bg-amber-500/15 font-semibold text-amber-700 dark:text-amber-300 ring-1 ring-inset ring-amber-500/40";
  }
  return "text-foreground/90";
}

function isBaseDcfCellForCard(card: DcfCardData, rIdx: number, cIdx: number): boolean {
  const grid = dcfDisplayMap.value[card.evidenceId]?.grid;
  if (!grid) return false;
  return isBaseDcfCell(card, grid, rIdx, cIdx);
}

function dcfCellClassForCard(card: DcfCardData, rIdx: number, cIdx: number): string {
  const display = dcfDisplayMap.value[card.evidenceId];
  const grid = display?.grid;
  if (!grid) return "text-foreground/90";
  return dcfCellClass(card, display, grid, rIdx, cIdx);
}
</script>

<template>
  <section
    v-if="dcfCards.length > 0 || corrCards.length > 0"
    data-testid="quant-summary-panel"
    class="space-y-4"
  >
    <!-- DCF Valuation & Sensitivity Matrix Cards -->
    <article
      v-for="dcf in dcfCards"
      :key="dcf.evidenceId"
      data-testid="quant-dcf-card"
      class="mercury-surface p-5 sm:p-6"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-3">
        <div class="flex items-center gap-2">
          <Calculator class="h-4 w-4 text-primary" />
          <h3 class="text-sm font-semibold text-foreground">{{ dcf.title }}</h3>
          <span class="rounded-full bg-accent px-2 py-0.5 text-[10px] font-medium text-accent-foreground">
            确定性量化计算
          </span>
          <span
            v-if="dcfDisplayMap[dcf.evidenceId]?.isModified"
            data-testid="dcf-modified-badge"
            class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
          >
            试算中
          </span>
        </div>
        <ReportReferences :ids="[dcf.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" />
      </div>

      <dl class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div
          v-if="dcfDisplayMap[dcf.evidenceId]?.impliedSharePrice !== undefined"
          class="rounded-xl bg-muted/45 p-3"
        >
          <dt class="text-[11px] text-muted-foreground">隐含每股价值</dt>
          <dd
            data-testid="dcf-metric-per-share"
            class="mt-1 text-lg font-normal tracking-tight text-foreground tabular-nums"
          >
            {{ formatNumber(dcfDisplayMap[dcf.evidenceId]?.impliedSharePrice) }}
          </dd>
          <p
            v-if="dcfDisplayMap[dcf.evidenceId]?.perShareDeltaPct !== undefined"
            data-testid="dcf-delta-per-share"
            class="mt-0.5 text-[11px] font-medium tabular-nums"
            :class="
              (dcfDisplayMap[dcf.evidenceId]?.perShareDeltaPct ?? 0) > 0
                ? 'text-bull'
                : (dcfDisplayMap[dcf.evidenceId]?.perShareDeltaPct ?? 0) < 0
                  ? 'text-bear'
                  : 'text-muted-foreground'
            "
          >
            较基准 {{ formatPercent(dcfDisplayMap[dcf.evidenceId]?.perShareDeltaPct) }}
          </p>
        </div>
        <div
          v-if="dcfDisplayMap[dcf.evidenceId]?.equityValue !== undefined"
          class="rounded-xl bg-muted/45 p-3"
        >
          <dt class="text-[11px] text-muted-foreground">隐含股权价值</dt>
          <dd
            data-testid="dcf-metric-equity"
            class="mt-1 text-sm font-semibold text-foreground tabular-nums"
          >
            {{ formatCompact(dcfDisplayMap[dcf.evidenceId]?.equityValue) }}
          </dd>
          <p
            v-if="dcfDisplayMap[dcf.evidenceId]?.equityDeltaPct !== undefined"
            data-testid="dcf-delta-equity"
            class="mt-0.5 text-[11px] font-medium tabular-nums"
            :class="
              (dcfDisplayMap[dcf.evidenceId]?.equityDeltaPct ?? 0) > 0
                ? 'text-bull'
                : (dcfDisplayMap[dcf.evidenceId]?.equityDeltaPct ?? 0) < 0
                  ? 'text-bear'
                  : 'text-muted-foreground'
            "
          >
            较基准 {{ formatPercent(dcfDisplayMap[dcf.evidenceId]?.equityDeltaPct) }}
          </p>
        </div>
        <div
          v-if="dcfDisplayMap[dcf.evidenceId]?.vsMarketCapPct !== undefined"
          class="rounded-xl bg-muted/45 p-3"
        >
          <dt class="text-[11px] text-muted-foreground">相对当前市值</dt>
          <dd
            data-testid="dcf-metric-vs-mcap"
            class="mt-1 text-sm font-semibold tabular-nums"
            :class="
              (dcfDisplayMap[dcf.evidenceId]?.vsMarketCapPct ?? 0) > 0
                ? 'text-bull'
                : (dcfDisplayMap[dcf.evidenceId]?.vsMarketCapPct ?? 0) < 0
                  ? 'text-bear'
                  : ''
            "
          >
            {{ formatPercent(dcfDisplayMap[dcf.evidenceId]?.vsMarketCapPct) }}
          </dd>
          <p
            v-if="dcfDisplayMap[dcf.evidenceId]?.vsMarketCapDeltaPp !== undefined"
            data-testid="dcf-delta-vs-mcap"
            class="mt-0.5 text-[11px] font-medium tabular-nums"
            :class="
              (dcfDisplayMap[dcf.evidenceId]?.vsMarketCapDeltaPp ?? 0) > 0
                ? 'text-bull'
                : (dcfDisplayMap[dcf.evidenceId]?.vsMarketCapDeltaPp ?? 0) < 0
                  ? 'text-bear'
                  : 'text-muted-foreground'
            "
          >
            较基准 {{ formatSignedPp(dcfDisplayMap[dcf.evidenceId]?.vsMarketCapDeltaPp ?? 0) }}
          </p>
        </div>
        <div
          v-if="dcfDisplayMap[dcf.evidenceId]?.terminalSharePct !== undefined"
          class="rounded-xl bg-muted/45 p-3"
        >
          <dt class="text-[11px] text-muted-foreground"><MetricTooltip label="终值占比" /></dt>
          <dd
            data-testid="dcf-metric-terminal-share"
            class="mt-1 text-sm font-semibold text-foreground tabular-nums"
          >
            {{ (dcfDisplayMap[dcf.evidenceId]?.terminalSharePct ?? 0).toFixed(1) }}%
          </dd>
          <p
            v-if="dcfDisplayMap[dcf.evidenceId]?.terminalShareDeltaPp !== undefined"
            data-testid="dcf-delta-terminal-share"
            class="mt-0.5 text-[11px] font-medium text-muted-foreground tabular-nums"
          >
            较基准 {{ formatSignedPp(dcfDisplayMap[dcf.evidenceId]?.terminalShareDeltaPp ?? 0) }}
          </p>
        </div>
      </dl>

      <DcfInteractiveControls
        v-if="dcf.baseline && dcf.bounds"
        :id-prefix="dcf.evidenceId"
        :baseline="dcf.baseline"
        :model-value="getCardAdjustment(dcf)"
        :bounds="dcf.bounds"
        :is-modified="dcfDisplayMap[dcf.evidenceId]?.isModified ?? false"
        :guard-message="getCardGuardMessage(dcf)"
        :error-message="dcfDisplayMap[dcf.evidenceId]?.errorMessage ?? null"
        @adjust="(field, val) => handleSliderAdjust(dcf, field, val)"
        @reset="handleSliderReset(dcf)"
      />

      <div v-if="dcfDisplayMap[dcf.evidenceId]?.grid" class="mt-4 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-[11px] font-medium text-muted-foreground">
            DCF 敏感性矩阵（行：折现率 WACC · 列：永续增长率 g · 数值为隐含股权价值）
          </p>
          <div
            v-if="dcfDisplayMap[dcf.evidenceId]?.isModified"
            class="flex items-center gap-3 text-[10px] text-muted-foreground"
          >
            <span class="inline-flex items-center gap-1">
              <span class="inline-block h-2 w-2 rounded-sm bg-primary/40 ring-1 ring-primary/60" />
              研报基准
            </span>
            <span class="inline-flex items-center gap-1">
              <span
                class="inline-block h-2 w-2 rounded-sm bg-amber-500/30 ring-1 ring-amber-500/60"
              />
              当前试算最接近格
            </span>
          </div>
        </div>
        <div class="overflow-x-auto rounded-lg border border-border/60">
          <table class="w-full border-collapse text-xs tabular-nums">
            <thead>
              <tr class="bg-muted/50">
                <th class="px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground">
                  WACC \ g
                </th>
                <th
                  v-for="g in dcfDisplayMap[dcf.evidenceId]?.grid?.growth_pcts ?? []"
                  :key="g"
                  class="px-2.5 py-1.5 text-right text-[11px] font-medium text-muted-foreground"
                >
                  {{ g.toFixed(1) }}%
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(wacc, rIdx) in dcfDisplayMap[dcf.evidenceId]?.grid?.discount_pcts ?? []"
                :key="wacc"
                class="border-t border-border/40"
              >
                <td class="bg-muted/25 px-2.5 py-1.5 font-medium text-muted-foreground">
                  {{ wacc.toFixed(1) }}%
                </td>
                <td
                  v-for="(g, cIdx) in dcfDisplayMap[dcf.evidenceId]?.grid?.growth_pcts ?? []"
                  :key="g"
                  :data-dcf-base-cell="isBaseDcfCellForCard(dcf, rIdx, cIdx) ? 'true' : undefined"
                  :data-dcf-active-cell="
                    isActiveDcfCell(dcfDisplayMap[dcf.evidenceId], rIdx, cIdx) ? 'true' : undefined
                  "
                  class="px-2.5 py-1.5 text-right"
                  :class="dcfCellClassForCard(dcf, rIdx, cIdx)"
                >
                  {{
                    dcfDisplayMap[dcf.evidenceId]?.grid?.values[rIdx]?.[cIdx] != null
                      ? formatCompact(
                          dcfDisplayMap[dcf.evidenceId]?.grid?.values[rIdx]?.[cIdx] as number,
                        )
                      : "—"
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </article>

    <!-- Correlation Heatmap Matrix Card -->
    <article
      v-for="corr in corrCards"
      :key="corr.evidenceId"
      data-testid="quant-correlation-card"
      class="mercury-surface p-5 sm:p-6"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-3">
        <div class="flex items-center gap-2">
          <Grid3x3 class="h-4 w-4 text-primary" />
          <h3 class="text-sm font-semibold text-foreground">
            <MetricTooltip label="相关系数" />矩阵
          </h3>
          <span class="rounded-full bg-accent px-2 py-0.5 text-[10px] font-medium text-accent-foreground">
            确定性量化计算
          </span>
        </div>
        <ReportReferences :ids="[corr.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" />
      </div>

      <div class="mt-3 overflow-x-auto rounded-lg border border-border/60">
        <table class="w-full border-collapse text-xs tabular-nums">
          <thead>
            <tr class="bg-muted/50">
              <th class="px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground">标的</th>
              <th
                v-for="label in corr.labels"
                :key="label"
                class="px-2.5 py-1.5 text-right font-mono text-[11px] font-medium text-muted-foreground"
              >
                {{ label }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(rowLabel, rIdx) in corr.labels"
              :key="rowLabel"
              class="border-t border-border/40"
            >
              <td class="bg-muted/25 px-2.5 py-1.5 font-mono font-medium text-foreground">
                {{ rowLabel }}
              </td>
              <td
                v-for="(_, cIdx) in corr.labels"
                :key="cIdx"
                class="px-2.5 py-1.5 text-right font-mono"
                :class="corrCellClass(corr.matrix[rIdx]?.[cIdx] ?? null)"
              >
                {{
                  corr.matrix[rIdx]?.[cIdx] != null
                    ? (corr.matrix[rIdx]?.[cIdx] as number).toFixed(2)
                    : "—"
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>
  </section>
</template>
