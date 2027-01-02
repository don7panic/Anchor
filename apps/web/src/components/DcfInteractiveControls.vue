<script setup lang="ts">
import type {
  DcfAdjustment,
  DcfBaseline,
  DcfSliderBounds,
  DcfSliderField,
} from "@/utils/adapters/dcf-baseline";
import { RotateCcw, SlidersHorizontal } from "lucide-vue-next";

const props = defineProps<{
  idPrefix?: string;
  baseline: DcfBaseline;
  modelValue: DcfAdjustment;
  bounds: DcfSliderBounds;
  isModified: boolean;
  guardMessage?: string | null;
  errorMessage?: string | null;
}>();

const emit = defineEmits<{
  adjust: [changed: DcfSliderField, value: number];
  reset: [];
}>();

function onSliderInput(field: DcfSliderField, event: Event) {
  const target = event.target as HTMLInputElement | null;
  if (!target) return;
  const val = Number(target.value);
  if (Number.isFinite(val)) {
    emit("adjust", field, val);
  }
}

function formatGrowthDelta(val: number): string {
  if (Math.abs(val) < 1e-6) return "0.0 pp";
  return `${val > 0 ? "+" : ""}${val.toFixed(1)} pp`;
}
</script>

<template>
  <div
    data-testid="dcf-interactive-controls"
    class="mt-4 rounded-xl border border-border/60 bg-muted/25 p-3.5 sm:p-4"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <SlidersHorizontal class="h-3.5 w-3.5 shrink-0 text-primary" />
        <span>本地交互试算 · 拖动参数实时重算，不改动原始研报</span>
      </div>
      <button
        type="button"
        data-testid="dcf-reset-btn"
        :disabled="!isModified"
        class="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45 print:hidden"
        @click="emit('reset')"
      >
        <RotateCcw class="h-3 w-3" />
        <span>重置为研报基准</span>
      </button>
    </div>

    <!-- Print-only static parameter summary -->
    <p class="mt-2 hidden text-[11px] text-muted-foreground tabular-nums print:block">
      当前参数：WACC {{ modelValue.discountPct.toFixed(2) }}%（基准
      {{ baseline.discountPct.toFixed(2) }}%）· 永续增长率 g
      {{ modelValue.terminalGrowthPct.toFixed(2) }}%（基准
      {{ baseline.terminalGrowthPct.toFixed(2) }}%）· 预测期现金流增速调整
      {{ formatGrowthDelta(modelValue.growthDeltaPct) }}
    </p>

    <!-- Interactive sliders (hidden in print mode) -->
    <div class="mt-3 grid grid-cols-1 gap-3.5 sm:grid-cols-3 print:hidden">
      <!-- WACC slider -->
      <div class="space-y-1.5">
        <div class="flex items-baseline justify-between gap-2 text-xs">
          <label class="font-medium text-foreground" :for="`${props.idPrefix ?? 'dcf'}-wacc-range`">折现率 (WACC)</label>
          <span class="font-semibold text-foreground tabular-nums">
            {{ modelValue.discountPct.toFixed(2) }}%
            <span
              v-if="Math.abs(modelValue.discountPct - baseline.discountPct) > 1e-6"
              class="ml-1 text-[10px] font-normal text-muted-foreground"
            >
              (基准 {{ baseline.discountPct.toFixed(2) }}%)
            </span>
          </span>
        </div>
        <input
          :id="`${props.idPrefix ?? 'dcf'}-wacc-range`"
          data-testid="dcf-slider-wacc"
          type="range"
          :min="bounds.minWacc"
          :max="bounds.maxWacc"
          step="0.25"
          :value="modelValue.discountPct"
          aria-label="折现率 WACC"
          :aria-valuetext="`${modelValue.discountPct.toFixed(2)}%`"
          class="h-1.5 w-full cursor-pointer accent-primary"
          @input="onSliderInput('discountPct', $event)"
        />
        <div class="flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{{ bounds.minWacc.toFixed(1) }}%</span>
          <span>{{ bounds.maxWacc.toFixed(1) }}%</span>
        </div>
      </div>

      <!-- Terminal growth g slider -->
      <div class="space-y-1.5">
        <div class="flex items-baseline justify-between gap-2 text-xs">
          <label class="font-medium text-foreground" :for="`${props.idPrefix ?? 'dcf'}-growth-range`">永续增长率 (g)</label>
          <span class="font-semibold text-foreground tabular-nums">
            {{ modelValue.terminalGrowthPct.toFixed(2) }}%
            <span
              v-if="Math.abs(modelValue.terminalGrowthPct - baseline.terminalGrowthPct) > 1e-6"
              class="ml-1 text-[10px] font-normal text-muted-foreground"
            >
              (基准 {{ baseline.terminalGrowthPct.toFixed(2) }}%)
            </span>
          </span>
        </div>
        <input
          :id="`${props.idPrefix ?? 'dcf'}-growth-range`"
          data-testid="dcf-slider-growth"
          type="range"
          :min="bounds.minG"
          :max="bounds.maxG"
          step="0.25"
          :value="modelValue.terminalGrowthPct"
          aria-label="永续增长率 g"
          :aria-valuetext="`${modelValue.terminalGrowthPct.toFixed(2)}%`"
          class="h-1.5 w-full cursor-pointer accent-primary"
          @input="onSliderInput('terminalGrowthPct', $event)"
        />
        <div class="flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{{ bounds.minG.toFixed(1) }}%</span>
          <span>{{ bounds.maxG.toFixed(1) }}%</span>
        </div>
      </div>

      <!-- Projected FCF growth delta slider -->
      <div class="space-y-1.5">
        <div class="flex items-baseline justify-between gap-2 text-xs">
          <label class="font-medium text-foreground" :for="`${props.idPrefix ?? 'dcf'}-fcf-delta-range`">
            预测期现金流增速
          </label>
          <span class="font-semibold text-foreground tabular-nums">
            {{ formatGrowthDelta(modelValue.growthDeltaPct) }}
          </span>
        </div>
        <input
          :id="`${props.idPrefix ?? 'dcf'}-fcf-delta-range`"
          data-testid="dcf-slider-fcf-delta"
          type="range"
          :min="bounds.minGrowthDelta"
          :max="bounds.maxGrowthDelta"
          step="0.5"
          :value="modelValue.growthDeltaPct"
          aria-label="预测期现金流增速调整"
          :aria-valuetext="formatGrowthDelta(modelValue.growthDeltaPct)"
          class="h-1.5 w-full cursor-pointer accent-primary"
          @input="onSliderInput('growthDeltaPct', $event)"
        />
        <div class="flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{{ bounds.minGrowthDelta }} pp</span>
          <span>+{{ bounds.maxGrowthDelta }} pp</span>
        </div>
      </div>
    </div>

    <p
      v-if="guardMessage"
      data-testid="dcf-guard-message"
      role="status"
      class="mt-2.5 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
    >
      {{ guardMessage }}
    </p>

    <p
      v-if="errorMessage"
      data-testid="dcf-error-message"
      role="alert"
      class="mt-2.5 rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300"
    >
      {{ errorMessage }}
    </p>
  </div>
</template>
