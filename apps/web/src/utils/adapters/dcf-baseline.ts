import { isFiniteNumber } from "@/utils/format";
import { type Dcf, type DcfInputs, type EvidenceRecord, dcfOf } from "@anchor/shared";

export const MIN_WACC_PCT = 1.0;
export const MIN_WACC_G_SPREAD = 0.5;
export const MIN_GROWTH_DELTA_PCT = -10;
export const MAX_GROWTH_DELTA_PCT = 10;

export interface DcfStageInput {
  years: number;
  growth_pct: number;
}

export interface DcfBaseline {
  sourceTier: "evidence_dcf" | "explicit_inputs" | "recovered_legacy";
  discountPct: number;
  terminalGrowthPct: number;
  netDebt: number;
  midYear: boolean;
  shares?: number;
  marketCap?: number;
  currency?: string;
  base?: number;
  stages?: DcfStageInput[];
  flows: number[];
  grid?: { discount_pcts: number[]; growth_pcts: number[] };
  baselineResult: {
    enterpriseValue?: number;
    equityValue?: number;
    perShare?: number;
    vsMarketCapPct?: number;
    terminalSharePct?: number;
  };
}

export interface DcfAdjustment {
  discountPct: number;
  terminalGrowthPct: number;
  growthDeltaPct: number;
}

export interface DcfSliderBounds {
  minWacc: number;
  maxWacc: number;
  minG: number;
  maxG: number;
  minGrowthDelta: number;
  maxGrowthDelta: number;
}

export type DcfSliderField = "discountPct" | "terminalGrowthPct" | "growthDeltaPct";

function round(value: number, digits = 2): number {
  return Number(value.toFixed(digits));
}

function floorHalf(value: number): number {
  return Math.floor(value * 2) / 2;
}

function ceilHalf(value: number): number {
  return Math.ceil(value * 2) / 2;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseStrictFiniteArray(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: number[] = [];
  for (const item of raw) {
    if (!isFiniteNumber(item)) return undefined;
    out.push(item);
  }
  return out;
}

function parseValidStages(raw: unknown): DcfStageInput[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: DcfStageInput[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) return undefined;
    const years = rec.years;
    const growthPct = rec.growth_pct;
    if (
      !isFiniteNumber(years) ||
      !Number.isInteger(years) ||
      years <= 0 ||
      !isFiniteNumber(growthPct)
    ) {
      return undefined;
    }
    out.push({ years, growth_pct: growthPct });
  }
  return out;
}

function extractPayloadFlows(payload: Record<string, unknown>): number[] | undefined {
  if (!Array.isArray(payload.flows) || payload.flows.length === 0) return undefined;
  const out: number[] = [];
  for (const item of payload.flows) {
    const rec = asRecord(item);
    if (!rec || !isFiniteNumber(rec.flow)) return undefined;
    out.push(rec.flow);
  }
  return out;
}

function extractGrid(
  payload: Record<string, unknown>,
  dcfInputs?: Record<string, unknown> | null,
): { discount_pcts: number[]; growth_pcts: number[] } | undefined {
  const rawGrid =
    asRecord(payload.grid) ?? asRecord(payload.sensitivity) ?? asRecord(dcfInputs?.grid);
  if (!rawGrid) return undefined;
  if (!Array.isArray(rawGrid.discount_pcts) || !Array.isArray(rawGrid.growth_pcts)) {
    return undefined;
  }
  const discountPcts = rawGrid.discount_pcts.filter(isFiniteNumber);
  const growthPcts = rawGrid.growth_pcts.filter(isFiniteNumber);
  if (discountPcts.length === 0 || growthPcts.length === 0) return undefined;
  return { discount_pcts: discountPcts, growth_pcts: growthPcts };
}

function extractBaselineResult(payload: Record<string, unknown>): DcfBaseline["baselineResult"] {
  const perShareVal = isFiniteNumber(payload.per_share)
    ? payload.per_share
    : isFiniteNumber(payload.implied_share_price)
      ? payload.implied_share_price
      : undefined;
  return {
    ...(isFiniteNumber(payload.enterprise_value)
      ? { enterpriseValue: payload.enterprise_value }
      : {}),
    ...(isFiniteNumber(payload.equity_value) ? { equityValue: payload.equity_value } : {}),
    ...(perShareVal !== undefined ? { perShare: perShareVal } : {}),
    ...(isFiniteNumber(payload.vs_market_cap_pct)
      ? { vsMarketCapPct: payload.vs_market_cap_pct }
      : {}),
    ...(isFiniteNumber(payload.terminal_share_pct)
      ? { terminalSharePct: payload.terminal_share_pct }
      : {}),
  };
}

function extractTier1(
  payload: Record<string, unknown>,
  payloadFlows: number[] | undefined,
  baselineResult: DcfBaseline["baselineResult"],
): DcfBaseline | null {
  const dcfInputs = asRecord(payload.dcfInputs);
  if (!dcfInputs) return null;

  const waccObj = asRecord(dcfInputs.wacc);
  const discountPct = isFiniteNumber(dcfInputs.discount_pct)
    ? dcfInputs.discount_pct
    : isFiniteNumber(waccObj?.wacc_pct)
      ? waccObj.wacc_pct
      : undefined;
  const terminalGrowthPct = isFiniteNumber(dcfInputs.terminal_growth_pct)
    ? dcfInputs.terminal_growth_pct
    : undefined;
  const netDebt = isFiniteNumber(dcfInputs.net_debt)
    ? dcfInputs.net_debt
    : isFiniteNumber(payload.enterprise_value) && isFiniteNumber(payload.equity_value)
      ? payload.enterprise_value - payload.equity_value
      : undefined;

  if (
    discountPct === undefined ||
    discountPct < MIN_WACC_PCT ||
    terminalGrowthPct === undefined ||
    terminalGrowthPct >= discountPct ||
    netDebt === undefined
  ) {
    return null;
  }

  const base = isFiniteNumber(dcfInputs.base) && dcfInputs.base > 0 ? dcfInputs.base : undefined;
  const stages = parseValidStages(dcfInputs.stages);
  const flows = parseStrictFiniteArray(dcfInputs.projectedFlows) ?? payloadFlows ?? [];
  const hasBaseStages = base !== undefined && stages !== undefined && stages.length > 0;

  if (!hasBaseStages && flows.length === 0) return null;

  const shares =
    isFiniteNumber(dcfInputs.shares) && dcfInputs.shares > 0 ? dcfInputs.shares : undefined;
  const marketCap =
    isFiniteNumber(dcfInputs.market_cap) && dcfInputs.market_cap > 0
      ? dcfInputs.market_cap
      : undefined;
  const currency =
    typeof dcfInputs.currency === "string" && dcfInputs.currency.trim().length > 0
      ? dcfInputs.currency.trim()
      : undefined;
  const grid = extractGrid(payload, dcfInputs);

  return {
    sourceTier: "evidence_dcf",
    discountPct,
    terminalGrowthPct,
    netDebt,
    midYear: dcfInputs.mid_year === true,
    flows,
    ...(shares !== undefined ? { shares } : {}),
    ...(marketCap !== undefined ? { marketCap } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(hasBaseStages ? { base, stages } : {}),
    ...(grid ? { grid } : {}),
    baselineResult,
  };
}

function extractTier2(
  payload: Record<string, unknown>,
  payloadFlows: number[] | undefined,
  baselineResult: DcfBaseline["baselineResult"],
): DcfBaseline | null {
  const discountPct = isFiniteNumber(payload.discount_pct) ? payload.discount_pct : undefined;
  const terminalGrowthPct = isFiniteNumber(payload.terminal_growth_pct)
    ? payload.terminal_growth_pct
    : undefined;
  const netDebt = isFiniteNumber(payload.net_debt) ? payload.net_debt : undefined;

  if (
    discountPct === undefined ||
    discountPct < MIN_WACC_PCT ||
    terminalGrowthPct === undefined ||
    terminalGrowthPct >= discountPct ||
    netDebt === undefined
  ) {
    return null;
  }

  const base = isFiniteNumber(payload.base) && payload.base > 0 ? payload.base : undefined;
  const stages = parseValidStages(payload.stages);
  const flows = payloadFlows ?? [];
  const hasBaseStages = base !== undefined && stages !== undefined && stages.length > 0;

  if (!hasBaseStages && flows.length === 0) return null;

  const shares = isFiniteNumber(payload.shares) && payload.shares > 0 ? payload.shares : undefined;
  const marketCap =
    isFiniteNumber(payload.market_cap) && payload.market_cap > 0 ? payload.market_cap : undefined;
  const currency =
    typeof payload.currency === "string" && payload.currency.trim().length > 0
      ? payload.currency.trim()
      : undefined;
  const grid = extractGrid(payload);

  return {
    sourceTier: "explicit_inputs",
    discountPct,
    terminalGrowthPct,
    netDebt,
    midYear: payload.mid_year === true,
    flows,
    ...(shares !== undefined ? { shares } : {}),
    ...(marketCap !== undefined ? { marketCap } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(hasBaseStages ? { base, stages } : {}),
    ...(grid ? { grid } : {}),
    baselineResult,
  };
}

function extractTier3(
  payload: Record<string, unknown>,
  baselineResult: DcfBaseline["baselineResult"],
): DcfBaseline | null {
  if (!Array.isArray(payload.flows) || payload.flows.length < 2) return null;
  const enterpriseValue = payload.enterprise_value;
  const equityValue = payload.equity_value;
  const terminalValue = payload.terminal_value;
  if (
    !isFiniteNumber(enterpriseValue) ||
    !isFiniteNumber(equityValue) ||
    !isFiniteNumber(terminalValue)
  ) {
    return null;
  }

  const flows: number[] = [];
  const discountFactors: number[] = [];
  for (const item of payload.flows) {
    const rec = asRecord(item);
    if (
      !rec ||
      !isFiniteNumber(rec.flow) ||
      !isFiniteNumber(rec.discount_factor) ||
      rec.discount_factor <= 0
    ) {
      return null;
    }
    flows.push(rec.flow);
    discountFactors.push(rec.discount_factor);
  }

  const df0 = discountFactors[0];
  const df1 = discountFactors[1];
  if (df0 === undefined || df1 === undefined || df1 <= 0) return null;

  const r = df0 / df1 - 1;
  if (!Number.isFinite(r) || r < 0.01 || r > 1.0) return null;
  const discountPct = round(r * 100, 2);

  const errEnd = Math.abs(1 / (1 + r) - df0);
  const errMid = Math.abs(1 / (1 + r) ** 0.5 - df0);
  if (Math.min(errEnd, errMid) > 1e-4) return null;
  const midYear = errMid < errEnd;

  const netDebt = enterpriseValue - equityValue;
  const lastFlow = flows[flows.length - 1];
  if (lastFlow === undefined) return null;
  const denom = terminalValue + lastFlow;
  if (!Number.isFinite(denom) || denom === 0) return null;
  const g = (terminalValue * r - lastFlow) / denom;
  if (!Number.isFinite(g)) return null;
  const terminalGrowthPct = round(g * 100, 2);

  if (discountPct < MIN_WACC_PCT || terminalGrowthPct >= discountPct) return null;

  const perShareVal = isFiniteNumber(payload.per_share)
    ? payload.per_share
    : isFiniteNumber(payload.implied_share_price)
      ? payload.implied_share_price
      : undefined;
  const inferredShares =
    perShareVal !== undefined && perShareVal !== 0 && equityValue / perShareVal > 0
      ? equityValue / perShareVal
      : undefined;
  const inferredMarketCap =
    isFiniteNumber(payload.vs_market_cap_pct) && payload.vs_market_cap_pct > -100
      ? (() => {
          const candidate = equityValue / (1 + payload.vs_market_cap_pct / 100);
          return Number.isFinite(candidate) && candidate > 0 ? candidate : undefined;
        })()
      : undefined;

  const check = dcfOf({
    flows,
    discount_pct: discountPct,
    terminal_growth_pct: terminalGrowthPct,
    net_debt: netDebt,
    mid_year: midYear,
    ...(inferredShares !== undefined ? { shares: inferredShares } : {}),
    ...(inferredMarketCap !== undefined ? { market_cap: inferredMarketCap } : {}),
  });
  if ("error" in check) return null;

  const relErr = Math.abs(check.equity_value - equityValue) / Math.max(1, Math.abs(equityValue));
  if (relErr > 0.015) return null;

  const grid = extractGrid(payload);
  return {
    sourceTier: "recovered_legacy",
    discountPct,
    terminalGrowthPct,
    netDebt,
    midYear,
    flows,
    ...(inferredShares !== undefined ? { shares: inferredShares } : {}),
    ...(inferredMarketCap !== undefined ? { marketCap: inferredMarketCap } : {}),
    ...(grid ? { grid } : {}),
    baselineResult,
  };
}

export function extractDcfBaseline(record: EvidenceRecord): DcfBaseline | null {
  if (record.kind !== "compute" || record.source !== "quant:dcf") return null;
  const payload = asRecord(record.rawPayload);
  if (!payload) return null;

  const baselineResult = extractBaselineResult(payload);
  const payloadFlows = extractPayloadFlows(payload);

  return (
    extractTier1(payload, payloadFlows, baselineResult) ??
    extractTier2(payload, payloadFlows, baselineResult) ??
    extractTier3(payload, baselineResult)
  );
}

export function computeSliderBounds(
  baseline: Pick<DcfBaseline, "discountPct" | "terminalGrowthPct">,
): DcfSliderBounds {
  const baseWacc = baseline.discountPct;
  const baseG = baseline.terminalGrowthPct;
  return {
    minWacc: Math.max(MIN_WACC_PCT, Math.min(floorHalf(baseWacc - 5), baseWacc)),
    maxWacc: Math.max(30, ceilHalf(baseWacc + 5)),
    minG: Math.min(-2, floorHalf(baseG - 3)),
    maxG: Math.max(10, ceilHalf(baseG + 3)),
    minGrowthDelta: MIN_GROWTH_DELTA_PCT,
    maxGrowthDelta: MAX_GROWTH_DELTA_PCT,
  };
}

export function applySliderGuard(
  prev: DcfAdjustment,
  changed: DcfSliderField,
  nextValue: number,
  bounds: DcfSliderBounds,
): { adjustment: DcfAdjustment; guardMessage: string | null } {
  if (!Number.isFinite(nextValue)) {
    return { adjustment: prev, guardMessage: null };
  }

  if (changed === "growthDeltaPct") {
    const clamped = Math.max(bounds.minGrowthDelta, Math.min(bounds.maxGrowthDelta, nextValue));
    return {
      adjustment: { ...prev, growthDeltaPct: round(clamped, 2) },
      guardMessage: null,
    };
  }

  if (changed === "discountPct") {
    const wacc = round(Math.max(bounds.minWacc, Math.min(bounds.maxWacc, nextValue)), 2);
    if (wacc - prev.terminalGrowthPct < MIN_WACC_G_SPREAD) {
      const clampedG = round(wacc - MIN_WACC_G_SPREAD, 2);
      if (clampedG >= bounds.minG) {
        return {
          adjustment: { ...prev, discountPct: wacc, terminalGrowthPct: clampedG },
          guardMessage: "折现率须至少高于永续增长率 0.5%，已联动下调永续增长率",
        };
      }
      const blockedWacc = round(Math.max(bounds.minWacc, bounds.minG + MIN_WACC_G_SPREAD), 2);
      return {
        adjustment: { ...prev, discountPct: blockedWacc, terminalGrowthPct: bounds.minG },
        guardMessage: "折现率须至少高于永续增长率 0.5%",
      };
    }
    return {
      adjustment: { ...prev, discountPct: wacc },
      guardMessage: null,
    };
  }

  // changed === "terminalGrowthPct"
  const g = round(Math.max(bounds.minG, Math.min(bounds.maxG, nextValue)), 2);
  if (prev.discountPct - g < MIN_WACC_G_SPREAD) {
    const clampedWacc = round(g + MIN_WACC_G_SPREAD, 2);
    if (clampedWacc <= bounds.maxWacc) {
      return {
        adjustment: { ...prev, discountPct: clampedWacc, terminalGrowthPct: g },
        guardMessage: "折现率须至少高于永续增长率 0.5%，已联动上调折现率",
      };
    }
    const blockedG = round(bounds.maxWacc - MIN_WACC_G_SPREAD, 2);
    return {
      adjustment: { ...prev, discountPct: bounds.maxWacc, terminalGrowthPct: blockedG },
      guardMessage: "折现率须至少高于永续增长率 0.5%",
    };
  }
  return {
    adjustment: { ...prev, terminalGrowthPct: g },
    guardMessage: null,
  };
}

export function recomputeDcf(
  baseline: DcfBaseline,
  adjustment: DcfAdjustment,
): Dcf | { error: string } {
  const useBaseStages =
    baseline.base !== undefined &&
    baseline.base > 0 &&
    baseline.stages !== undefined &&
    baseline.stages.length > 0;

  const baseInputs: DcfInputs = {
    discount_pct: adjustment.discountPct,
    terminal_growth_pct: adjustment.terminalGrowthPct,
    net_debt: baseline.netDebt,
    mid_year: baseline.midYear,
    ...(baseline.shares !== undefined ? { shares: baseline.shares } : {}),
    ...(baseline.marketCap !== undefined ? { market_cap: baseline.marketCap } : {}),
    ...(baseline.grid ? { grid: baseline.grid } : {}),
  };

  if (useBaseStages && baseline.base !== undefined && baseline.stages !== undefined) {
    const adjustedStages =
      adjustment.growthDeltaPct === 0
        ? baseline.stages
        : baseline.stages.map((s) => ({
            years: s.years,
            growth_pct: Math.max(-99, s.growth_pct + adjustment.growthDeltaPct),
          }));
    return dcfOf({
      ...baseInputs,
      base: baseline.base,
      stages: adjustedStages,
    });
  }

  const adjustedFlows =
    adjustment.growthDeltaPct === 0
      ? baseline.flows
      : baseline.flows.map((flow, i) => flow * (1 + adjustment.growthDeltaPct / 100) ** (i + 1));

  return dcfOf({
    ...baseInputs,
    flows: adjustedFlows,
  });
}

export function formatDcfError(error: string): string {
  const lower = error.toLowerCase();
  if (lower.includes("below 1%")) {
    return "折现率（WACC）不能低于 1%，请调高折现率或重置为研报基准";
  }
  if (lower.includes("must be below the discount rate")) {
    return "永续增长率须低于折现率（WACC），请调整参数后重试";
  }
  if (lower.includes("enterprise value is zero")) {
    return "当前参数下企业价值为零，无法计算终值占比";
  }
  if (lower.includes("non-finite")) {
    return "当前参数组合超出有效计算范围，请调整参数或重置为研报基准";
  }
  return "当前参数组合无法完成 DCF 重算，请调整参数或重置为研报基准";
}
