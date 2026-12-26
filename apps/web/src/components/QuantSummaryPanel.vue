<script setup lang="ts">
import MetricTooltip from "@/components/MetricTooltip.vue";
import ReportReferences from "@/components/ReportReferences.vue";
import { formatCompact, formatNumber, formatPercent, isFiniteNumber } from "@/utils/format";
import type { CitationSource, EvidenceRecord } from "@anchor/shared";
import { Calculator, Grid3x3 } from "lucide-vue-next";
import { computed } from "vue";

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
      ...(isFiniteNumber(payload.discount_pct) ? { discountPct: payload.discount_pct } : {}),
      ...(isFiniteNumber(payload.terminal_growth_pct)
        ? { terminalGrowthPct: payload.terminal_growth_pct }
        : {}),
      ...(grid ? { grid } : {}),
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

function isBaseDcfCell(card: DcfCardData, rIdx: number, cIdx: number): boolean {
  if (!card.grid) return false;
  const wacc = card.grid.discount_pcts[rIdx];
  const g = card.grid.growth_pcts[cIdx];
  return (
    card.discountPct !== undefined &&
    card.terminalGrowthPct !== undefined &&
    wacc !== undefined &&
    g !== undefined &&
    Math.abs(wacc - card.discountPct) < 0.05 &&
    Math.abs(g - card.terminalGrowthPct) < 0.05
  );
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
      class="rounded-2xl border border-border/70 bg-card p-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)] sm:p-5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
        <div class="flex items-center gap-2">
          <Calculator class="h-4 w-4 text-primary" />
          <h3 class="text-sm font-semibold text-foreground">{{ dcf.title }}</h3>
          <span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            确定性量化计算
          </span>
        </div>
        <ReportReferences :ids="[dcf.evidenceId]" :sources="sources" @select="emit('selectCitation', $event)" />
      </div>

      <dl class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div v-if="dcf.impliedSharePrice !== undefined" class="rounded-xl bg-muted/35 p-2.5">
          <dt class="text-[11px] text-muted-foreground">隐含每股价值</dt>
          <dd class="mt-0.5 text-base font-bold text-foreground tabular-nums">
            {{ formatNumber(dcf.impliedSharePrice) }}
          </dd>
        </div>
        <div v-if="dcf.equityValue !== undefined" class="rounded-xl bg-muted/35 p-2.5">
          <dt class="text-[11px] text-muted-foreground">隐含股权价值</dt>
          <dd class="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
            {{ formatCompact(dcf.equityValue) }}
          </dd>
        </div>
        <div v-if="dcf.vsMarketCapPct !== undefined" class="rounded-xl bg-muted/35 p-2.5">
          <dt class="text-[11px] text-muted-foreground">相对当前市值</dt>
          <dd
            class="mt-0.5 text-sm font-semibold tabular-nums"
            :class="dcf.vsMarketCapPct > 0 ? 'text-bull' : dcf.vsMarketCapPct < 0 ? 'text-bear' : ''"
          >
            {{ formatPercent(dcf.vsMarketCapPct) }}
          </dd>
        </div>
        <div v-if="dcf.terminalSharePct !== undefined" class="rounded-xl bg-muted/35 p-2.5">
          <dt class="text-[11px] text-muted-foreground"><MetricTooltip label="终值占比" /></dt>
          <dd class="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
            {{ dcf.terminalSharePct.toFixed(1) }}%
          </dd>
        </div>
      </dl>

      <div v-if="dcf.grid" class="mt-4 space-y-1.5">
        <p class="text-[11px] font-medium text-muted-foreground">
          DCF 敏感性矩阵（行：折现率 WACC · 列：永续增长率 g · 数值为隐含股权价值）
        </p>
        <div class="overflow-x-auto rounded-lg border border-border/60">
          <table class="w-full border-collapse text-xs tabular-nums">
            <thead>
              <tr class="bg-muted/50">
                <th class="px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground">
                  WACC \ g
                </th>
                <th
                  v-for="g in dcf.grid.growth_pcts"
                  :key="g"
                  class="px-2.5 py-1.5 text-right text-[11px] font-medium text-muted-foreground"
                >
                  {{ g.toFixed(1) }}%
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(wacc, rIdx) in dcf.grid.discount_pcts"
                :key="wacc"
                class="border-t border-border/40"
              >
                <td class="bg-muted/25 px-2.5 py-1.5 font-medium text-muted-foreground">
                  {{ wacc.toFixed(1) }}%
                </td>
                <td
                  v-for="(g, cIdx) in dcf.grid.growth_pcts"
                  :key="g"
                  class="px-2.5 py-1.5 text-right"
                  :class="
                    isBaseDcfCell(dcf, rIdx, cIdx)
                      ? 'bg-primary/15 font-bold text-primary ring-1 ring-inset ring-primary/40'
                      : 'text-foreground/90'
                  "
                >
                  {{
                    dcf.grid.values[rIdx]?.[cIdx] != null
                      ? formatCompact(dcf.grid.values[rIdx]?.[cIdx] as number)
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
      class="rounded-2xl border border-border/70 bg-card p-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)] sm:p-5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
        <div class="flex items-center gap-2">
          <Grid3x3 class="h-4 w-4 text-primary" />
          <h3 class="text-sm font-semibold text-foreground">
            <MetricTooltip label="相关系数" />矩阵
          </h3>
          <span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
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
