import {
  type Correlation,
  type Series as CorrelationSeries,
  correlate,
} from "./compute/correlation.js";
import { type Value as CalcValue, evaluate } from "./compute/expression.js";
import {
  type Bars,
  INDICATOR_NAMES,
  type IndicatorName,
  type IndicatorRequest,
  indicatorsOf,
} from "./compute/indicators.js";
import { INDICATORS, PORTFOLIO } from "./compute/limits.js";
import { type OptimizeMethod, optimizeOf } from "./compute/optimize.js";
import { type Holding, portfolioRiskOf } from "./compute/portfolio.js";
import { type PriceSeries, relativeOf, riskOf } from "./compute/risk.js";
import { type ScreenRow, screenOf } from "./compute/screen.js";
import { type Series, align, simpleReturns } from "./compute/series.js";
import { type DcfInputs, type WaccInputs, dcfOf, waccOf } from "./compute/valuation.js";
import {
  type PriceInput,
  compatibilityError,
  containsPriceReference,
  preparePriceInput,
  recordOf,
} from "./price-inputs.js";
import {
  ID as EVIDENCE_ID_RE,
  type ReferenceErrorCode,
  ReferenceResolutionError,
  type ReferenceSource,
  resolveReferences,
} from "./references.js";

export const QUANT_TOOL_NAMES = [
  "quant_dcf",
  "quant_risk",
  "quant_series",
  "quant_correlation",
  "quant_calc",
  "quant_indicators",
  "quant_portfolio_risk",
  "quant_optimize_portfolio",
  "quant_screen",
] as const;

export type QuantToolName = (typeof QUANT_TOOL_NAMES)[number];

export interface QuantToolDefinition {
  name: QuantToolName;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, object>;
    required?: string[];
  };
}

export interface QuantToolExecutionSuccess {
  ok: true;
  source: string;
  title: string;
  computed: Record<string, unknown>;
  inputEvidenceIds: string[];
  riskPriceHistoryEvidenceId?: string;
}

export interface QuantToolExecutionFailure {
  ok: false;
  error: string;
  code: ReferenceErrorCode | "INVALID_ARGUMENTS" | "COMPUTE_ERROR" | "UNKNOWN_TOOL";
  evidenceId?: string | undefined;
  path?: string | undefined;
  example?: string | undefined;
}

export const QUANT_TOOL_EXAMPLES: Record<QuantToolName, string> = {
  quant_dcf: '{"fcf":100,"growthRate":0.08,"wacc":0.10,"terminalGrowth":0.03,"years":5}',
  quant_risk:
    '{"evidenceId":"ev_a1b2c3d4"} or {"evidenceId":"ev_a1b2c3d4","benchmarkEvidenceId":"ev_e5f6a7b8"}',
  quant_series:
    '{"operation":"align","series":[{"ref":"ev_a1b2c3d4","label":"AAPL"},{"ref":"ev_e5f6a7b8","label":"MSFT"}]}',
  quant_correlation:
    '{"series":[{"ref":"ev_a1b2c3d4","label":"AAPL"},{"ref":"ev_e5f6a7b8","label":"MSFT"}]}',
  quant_calc: '{"expression":"(a - b) / b","vars":{"a":120,"b":100}}',
  quant_indicators: '{"evidenceId":"ev_a1b2c3d4","indicators":["sma20","rsi14"]}',
  quant_portfolio_risk:
    '{"holdings":[{"weight":0.6,"series":{"ref":"ev_a1b2c3d4"}},{"weight":0.4,"series":{"ref":"ev_e5f6a7b8"}}]}',
  quant_optimize_portfolio:
    '{"method":"max_sharpe","series":[{"ref":"ev_a1b2c3d4","label":"AAPL"},{"ref":"ev_e5f6a7b8","label":"MSFT"}]}',
  quant_screen:
    '{"rows":[{"symbol":"AAPL","pe":28}],"filters":[{"field":"pe","op":"lt","value":30}]}',
};

export type QuantToolExecutionResult = QuantToolExecutionSuccess | QuantToolExecutionFailure;

export interface ExecuteQuantToolOptions {
  signal?: AbortSignal | undefined;
}

const QUANT_TOOL_NAME_SET = new Set<string>(QUANT_TOOL_NAMES);
const INDICATOR_NAME_SET = new Set<string>(INDICATOR_NAMES);
const FORBIDDEN_VAR_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const QUANT_TOOL_DEFINITIONS: readonly QuantToolDefinition[] = [
  {
    name: "quant_dcf",
    description:
      'Deterministic DCF (mode="dcf", default) or CAPM WACC (mode="wacc"). Accepts numeric inputs or {"ref":"ev_<8hex>","path":"..."} evidence references for base/flows, stages, discount_pct, terminal_growth_pct, net_debt, shares, market_cap, and sensitivity grid. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["dcf", "wacc"] },
        flows: { description: "Projected annual cash flows array or evidence reference." },
        base: { description: "Base cash flow number or evidence reference." },
        stages: { description: "Growth stages array [{ years, growth_pct }]." },
        terminal_growth_pct: { description: "Terminal growth rate in percent (e.g. 2.5)." },
        discount_pct: { description: "Discount rate / WACC in percent (e.g. 9)." },
        net_debt: { description: "Total debt minus cash." },
        shares: { description: "Diluted share count." },
        market_cap: { description: "Current market capitalization." },
        mid_year: { type: "boolean" },
        grid: { description: "Sensitivity grid { discount_pcts, growth_pcts }." },
        risk_free_pct: { description: "WACC: risk-free rate in percent." },
        beta: { description: "WACC: equity beta." },
        equity_risk_premium_pct: { description: "WACC: equity risk premium in percent." },
        cost_of_debt_pct: { description: "WACC: pre-tax cost of debt in percent." },
        tax_rate_pct: {
          description:
            "Effective tax rate in percent; required in evidence DCF even with direct discount_pct.",
        },
        equity_value: { description: "WACC: market value of equity." },
        debt_value: { description: "WACC: market value of debt." },
      },
    },
  },
  {
    name: "quant_risk",
    description:
      'Deterministic risk & return metrics (volatility, Sharpe, Sortino, Calmar, max drawdown, 1d VaR/ES) or benchmark-relative metrics (beta, alpha, tracking error). Simplest recommended usage: pass {"evidenceId":"ev_<8hex>"} (and optional "benchmarkEvidenceId":"ev_<8hex>" for relative risk); automatically extracts adjusted price history and provenance. Also supports {"ref":"ev_<8hex>"} or {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        evidenceId: {
          type: "string",
          description:
            'Recommended simplest input: price history evidence ID "ev_<8hex>" (auto-extracts adjusted closes/dates/perYear/ticker).',
        },
        priceHistoryEvidenceId: {
          type: "string",
          description: 'Alias for evidenceId ("ev_<8hex>").',
        },
        benchmarkEvidenceId: {
          type: "string",
          description:
            'Relative mode recommended input: benchmark price history evidence ID "ev_<8hex>".',
        },
        label: { type: "string" },
        dates: { description: "ISO date array or evidence reference." },
        prices: {
          description:
            'Close prices array, whole evidence reference {"ref":"ev_<8hex>"}, or "ev_<8hex>" string (aliases: values, closes).',
        },
        values: { description: "Alias for prices." },
        closes: { description: "Alias for prices." },
        perYear: { type: "number", description: "Trading sessions per year (default: 252)." },
        riskFreePct: {
          type: "number",
          description: "Annual risk-free rate in percent (default: 0).",
        },
        series: {
          description:
            'Optional PriceSeries object { label?, dates, values/closes/prices, perYear? } or whole evidence reference {"ref":"ev_<8hex>"}.',
        },
        asset: {
          description:
            'Relative mode: asset PriceSeries object or whole evidence reference {"ref":"ev_<8hex>"}.',
        },
        benchmark: {
          description:
            'Relative mode: benchmark PriceSeries object, {"ref":"ev_<8hex>"}, or "ev_<8hex>" string.',
        },
      },
    },
  },
  {
    name: "quant_series",
    description:
      'Deterministic series alignment (operation="align") and simple returns (operation="simple_returns"). Supports {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["align", "simple_returns", "both"] },
        series: { description: "Array of { label, dates?, values/closes/prices }." },
        values: { description: "Numeric array or evidence reference for simple_returns." },
        prices: { description: "Alias for values." },
        closes: { description: "Alias for values." },
      },
    },
  },
  {
    name: "quant_correlation",
    description:
      'Deterministic Pearson correlation matrix across 2+ price/value series on shared dates (of="returns", default) or levels (of="levels"). Supports {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        series: {
          description:
            "Array of 2+ series objects { label?, dates?, values/closes/prices } or evidence references.",
        },
        of: {
          type: "string",
          enum: ["returns", "levels"],
          description: 'Correlate simple returns ("returns", default) or raw levels ("levels").',
        },
      },
      required: ["series"],
    },
  },
  {
    name: "quant_calc",
    description:
      'Deterministic expression evaluator over scalars and series (+, -, *, /, ^, indexing, Python slices, and safe math/stats functions like mean/stdev/pct_change). Supports {"ref":"ev_<8hex>","path":"..."} references in vars. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          description: "Arithmetic/statistical expression to evaluate safely without eval.",
        },
        vars: {
          type: "object",
          description:
            "Named scalar numbers or (number | null)[] series (each entry may be an evidence reference).",
        },
      },
      required: ["expression"],
    },
  },
  {
    name: "quant_indicators",
    description:
      'Deterministic TA-Lib-aligned technical indicators (sma, ema, rsi, macd, bollinger, atr, adx, stochastic, roc) with window facts and crossings. Simplest recommended usage: pass {"evidenceId":"ev_<8hex>","indicators":[...]}; automatically extracts adjusted OHLC/dates/ticker. Also supports bars={"ref":"ev_<8hex>"} or explicit column references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        evidenceId: {
          type: "string",
          description:
            'Recommended simplest input: price history evidence ID "ev_<8hex>" (auto-extracts adjusted dates/closes/highs/lows/ticker).',
        },
        priceHistoryEvidenceId: {
          type: "string",
          description: 'Alias for evidenceId ("ev_<8hex>").',
        },
        bars: {
          description:
            'OHLC bar object { dates, highs?, lows?, closes }, yahoo_price_history reference {"ref":"ev_<8hex>"}, or "ev_<8hex>" string.',
        },
        dates: { description: "ISO date array or evidence reference (when bars is omitted)." },
        opens: { description: "Optional open prices array or evidence reference." },
        highs: {
          description: "High prices array or evidence reference (required for atr/adx/stochastic).",
        },
        lows: {
          description: "Low prices array or evidence reference (required for atr/adx/stochastic).",
        },
        closes: { description: "Close prices array or evidence reference (when bars is omitted)." },
        volumes: { description: "Optional volumes array or evidence reference." },
        indicators: {
          description: `Array of 1..${INDICATORS.perCall} indicator specs: [{ name, periods? }] with integer periods in [1, ${INDICATORS.maxPeriod}].`,
        },
        window: {
          type: "number",
          description: "Optional trailing session count for facts/crossings summary.",
        },
      },
      required: ["indicators"],
    },
  },
  {
    name: "quant_portfolio_risk",
    description:
      'Deterministic long-only portfolio risk, covariance, variance share decomposition, effective holdings, and optional benchmark relative metrics. Supports {"ref":"ev_<8hex>"} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        holdings: {
          description: `Array of 1..${PORTFOLIO.holdings} holdings: [{ series: PriceSeries, weight: finite number }].`,
        },
        riskFreePct: {
          type: "number",
          description: "Annual risk-free rate in percent (default: 0).",
        },
        benchmark: {
          description: "Optional benchmark PriceSeries or evidence reference.",
        },
      },
      required: ["holdings"],
    },
  },
  {
    name: "quant_optimize_portfolio",
    description:
      'Deterministic long-only portfolio optimization (min_variance, max_sharpe, risk_parity, frontier) using Ledoit-Wolf shrinkage covariance. Supports {"ref":"ev_<8hex>"} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        series: {
          description: `Array of 2..${PORTFOLIO.holdings} PriceSeries objects or evidence references.`,
        },
        method: {
          type: "string",
          enum: ["min_variance", "max_sharpe", "risk_parity", "frontier"],
          description: "Optimization objective.",
        },
        riskFreePct: {
          type: "number",
          description: "Annual risk-free rate in percent (default: 0).",
        },
        maxWeight: {
          type: "number",
          description: "Per-holding upper weight cap in (0, 1] (default: 1).",
        },
        points: {
          type: "number",
          description: `Number of efficient-frontier points in [1, ${PORTFOLIO.frontierPoints}].`,
        },
      },
      required: ["series", "method"],
    },
  },
  {
    name: "quant_screen",
    description:
      'Deterministic sector financial statement screening and YoY change ranking within the dominant unit, matching companies across years by CIK. Supports {"ref":"ev_<8hex>","path":"..."} references. Persisted as compute evidence.',
    inputSchema: {
      type: "object",
      properties: {
        rows: {
          description: "Array of current-period ScreenRow objects or evidence reference.",
        },
        priorRows: {
          description: "Optional array of prior-period ScreenRow objects or evidence reference.",
        },
        rankBy: {
          type: "string",
          enum: ["value", "change_pct", "change"],
          description: 'Rank by "value" (default) or "change_pct".',
        },
        order: {
          type: "string",
          enum: ["desc", "asc"],
          description: 'Sort order: "desc" (default) or "asc".',
        },
        limit: {
          type: "number",
          description: "Maximum ranked rows to return (default: 20).",
        },
      },
      required: ["rows"],
    },
  },
];

export function isQuantToolName(name: string): name is QuantToolName {
  return QUANT_TOOL_NAME_SET.has(name);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function failInvalid(error: string): QuantToolExecutionFailure {
  return { ok: false, error, code: "INVALID_ARGUMENTS" };
}

function failCompute(error: string): QuantToolExecutionFailure {
  return { ok: false, error, code: "COMPUTE_ERROR" };
}

function parseNumberArray(value: unknown, fieldName: string): number[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of finite numbers` };
  }
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isFiniteNumber(item)) {
      return { error: `"${fieldName}[${i}]" must be a finite number` };
    }
    out.push(item);
  }
  return out;
}

function parseNullableNumberArray(
  value: unknown,
  fieldName: string,
): (number | null)[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of numbers or nulls` };
  }
  const out: (number | null)[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (item !== null && !isFiniteNumber(item)) {
      return { error: `"${fieldName}[${i}]" must be a finite number or null` };
    }
    out.push(item);
  }
  return out;
}

function parseStringArray(value: unknown, fieldName: string): string[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `"${fieldName}" must be a non-empty array of strings` };
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string" || item.trim().length === 0) {
      return { error: `"${fieldName}[${i}]" must be a non-empty string` };
    }
    out.push(item);
  }
  return out;
}

function parseOptionalStringArray(value: unknown, fieldName: string): string[] | { error: string } {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    return { error: `"${fieldName}" must be an array of strings` };
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string") {
      return { error: `"${fieldName}[${i}]" must be a string` };
    }
    out.push(item);
  }
  return out;
}

function resolveSeriesLabel(input: Record<string, unknown>, defaultLabel: string): string {
  if (typeof input.label === "string" && input.label.trim().length > 0) {
    return input.label.trim();
  }
  if (typeof input.ticker === "string" && input.ticker.trim().length > 0) {
    return input.ticker.trim();
  }
  return defaultLabel;
}

function parsePriceSeriesObject(
  input: unknown,
  defaultLabel: string,
  fieldPrefix: string,
): PriceSeries | { error: string } {
  if (!isPlainRecord(input)) {
    return { error: `"${fieldPrefix}" must be an object with dates and prices/values` };
  }
  const label = resolveSeriesLabel(input, defaultLabel);
  const dates = parseStringArray(input.dates, `${fieldPrefix}.dates`);
  if ("error" in dates) return dates;

  const rawValues = input.values ?? input.prices ?? input.closes;
  const values = parseNullableNumberArray(rawValues, `${fieldPrefix}.values`);
  if ("error" in values) return values;

  const rawPerYear = input.perYear ?? input.per_year ?? 252;
  if (!isFiniteNumber(rawPerYear) || rawPerYear <= 0) {
    return { error: `"${fieldPrefix}.perYear" must be a positive number` };
  }

  return { label, dates, values, perYear: rawPerYear };
}

function parseSeriesList(
  rawSeries: unknown,
  minCount: number,
  toolName: string,
  maxCount?: number,
): Series[] | { error: string } {
  if (!Array.isArray(rawSeries) || rawSeries.length < minCount) {
    return {
      error:
        minCount === 1
          ? `${toolName} requires a non-empty "series" array.`
          : `${toolName} requires at least ${minCount} series.`,
    };
  }
  if (maxCount !== undefined && rawSeries.length > maxCount) {
    return { error: `${toolName} accepts at most ${maxCount} series.` };
  }

  const seriesList: Series[] = [];
  for (let i = 0; i < rawSeries.length; i++) {
    const entry = rawSeries[i];
    if (!isPlainRecord(entry)) {
      return { error: `"series[${i}]" must be an object.` };
    }
    const label = resolveSeriesLabel(entry, `series_${i + 1}`);
    const values = parseNullableNumberArray(
      entry.values ?? entry.prices ?? entry.closes,
      `series[${i}].values`,
    );
    if ("error" in values) return values;

    let dates: string[] | undefined;
    if (entry.dates !== undefined) {
      const parsedDates = parseStringArray(entry.dates, `series[${i}].dates`);
      if ("error" in parsedDates) return parsedDates;
      dates = parsedDates;
    }

    seriesList.push({
      label,
      values,
      ...(dates !== undefined ? { dates } : {}),
    });
  }
  return seriesList;
}

function parseWaccInputs(args: Record<string, unknown>): WaccInputs | { error: string } {
  const requiredFields = [
    "risk_free_pct",
    "beta",
    "equity_risk_premium_pct",
    "cost_of_debt_pct",
    "tax_rate_pct",
    "equity_value",
    "debt_value",
  ] as const;

  for (const key of requiredFields) {
    if (!isFiniteNumber(args[key])) {
      return { error: `WACC input "${key}" must be a finite number` };
    }
  }

  return {
    risk_free_pct: args.risk_free_pct as number,
    beta: args.beta as number,
    equity_risk_premium_pct: args.equity_risk_premium_pct as number,
    cost_of_debt_pct: args.cost_of_debt_pct as number,
    tax_rate_pct: args.tax_rate_pct as number,
    equity_value: args.equity_value as number,
    debt_value: args.debt_value as number,
  };
}

function parseDcfInputs(args: Record<string, unknown>): DcfInputs | { error: string } {
  if (!isFiniteNumber(args.terminal_growth_pct)) {
    return { error: 'DCF input "terminal_growth_pct" must be a finite number' };
  }
  if (!isFiniteNumber(args.discount_pct)) {
    return { error: 'DCF input "discount_pct" must be a finite number' };
  }
  if (!isFiniteNumber(args.net_debt)) {
    return { error: 'DCF input "net_debt" must be a finite number' };
  }

  const out: DcfInputs = {
    terminal_growth_pct: args.terminal_growth_pct,
    discount_pct: args.discount_pct,
    net_debt: args.net_debt,
  };

  if (args.flows !== undefined) {
    const flows = parseNumberArray(args.flows, "flows");
    if ("error" in flows) return flows;
    out.flows = flows;
  }

  if (args.base !== undefined) {
    if (!isFiniteNumber(args.base)) {
      return { error: 'DCF input "base" must be a finite number' };
    }
    out.base = args.base;
  }

  if (args.stages !== undefined) {
    if (!Array.isArray(args.stages) || args.stages.length === 0) {
      return { error: 'DCF input "stages" must be a non-empty array of { years, growth_pct }' };
    }
    const stages: { years: number; growth_pct: number }[] = [];
    for (let i = 0; i < args.stages.length; i++) {
      const stage = args.stages[i];
      if (
        !isPlainRecord(stage) ||
        !isFiniteNumber(stage.years) ||
        !Number.isInteger(stage.years) ||
        stage.years <= 0 ||
        !isFiniteNumber(stage.growth_pct)
      ) {
        return {
          error: `DCF input "stages[${i}]" must have positive integer "years" and numeric "growth_pct"`,
        };
      }
      stages.push({ years: stage.years, growth_pct: stage.growth_pct });
    }
    out.stages = stages;
  }

  if (args.shares !== undefined) {
    if (!isFiniteNumber(args.shares)) {
      return { error: 'DCF input "shares" must be a finite number' };
    }
    out.shares = args.shares;
  }

  if (args.market_cap !== undefined) {
    if (!isFiniteNumber(args.market_cap)) {
      return { error: 'DCF input "market_cap" must be a finite number' };
    }
    out.market_cap = args.market_cap;
  }

  if (args.mid_year !== undefined) {
    if (typeof args.mid_year !== "boolean") {
      return { error: 'DCF input "mid_year" must be a boolean' };
    }
    out.mid_year = args.mid_year;
  }

  if (args.grid !== undefined) {
    if (!isPlainRecord(args.grid)) {
      return { error: 'DCF input "grid" must be an object with discount_pcts and growth_pcts' };
    }
    const discountPcts = parseNumberArray(args.grid.discount_pcts, "grid.discount_pcts");
    if ("error" in discountPcts) return discountPcts;
    const growthPcts = parseNumberArray(args.grid.growth_pcts, "grid.growth_pcts");
    if ("error" in growthPcts) return growthPcts;
    out.grid = { discount_pcts: discountPcts, growth_pcts: growthPcts };
  }

  return out;
}

function executeQuantDcf(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  const explicitMode = args.mode;
  if (explicitMode !== undefined && explicitMode !== "dcf" && explicitMode !== "wacc") {
    return failInvalid('quant_dcf "mode" must be "dcf" or "wacc".');
  }

  const mode: "dcf" | "wacc" =
    explicitMode ??
    (args.risk_free_pct !== undefined && args.discount_pct === undefined ? "wacc" : "dcf");

  if (mode === "wacc") {
    const parsed = parseWaccInputs(args);
    if ("error" in parsed) return failInvalid(parsed.error);
    const wacc = waccOf(parsed);
    if ("error" in wacc) return failCompute(wacc.error);
    return {
      ok: true,
      source: "quant:wacc",
      title: "WACC Calculation",
      computed: wacc,
      inputEvidenceIds: inputs,
    };
  }

  const parsed = parseDcfInputs(args);
  if ("error" in parsed) return failInvalid(parsed.error);
  const dcf = dcfOf(parsed);
  if ("error" in dcf) return failCompute(dcf.error);
  return {
    ok: true,
    source: "quant:dcf",
    title: "DCF Valuation",
    computed: {
      ...dcf,
      discount_pct: parsed.discount_pct,
      terminal_growth_pct: parsed.terminal_growth_pct,
      net_debt: parsed.net_debt,
      mid_year: parsed.mid_year === true,
      ...(parsed.shares !== undefined ? { shares: parsed.shares } : {}),
      ...(parsed.market_cap !== undefined ? { market_cap: parsed.market_cap } : {}),
      ...(parsed.base !== undefined ? { base: parsed.base } : {}),
      ...(parsed.stages !== undefined ? { stages: parsed.stages } : {}),
    },
    inputEvidenceIds: inputs,
  };
}

function withOptionalLabel(seriesInput: unknown, label: unknown): unknown {
  if (
    typeof label !== "string" ||
    label.trim().length === 0 ||
    !isPlainRecord(seriesInput) ||
    seriesInput.label !== undefined
  ) {
    return seriesInput;
  }
  return { ...seriesInput, label: label.trim() };
}

function executeQuantRisk(
  args: Record<string, unknown>,
  inputs: string[],
  rawArgs: Record<string, unknown>,
): QuantToolExecutionResult {
  const rawRiskFree = args.riskFreePct ?? args.risk_free_pct ?? 0;
  if (!isFiniteNumber(rawRiskFree)) {
    return failInvalid('"riskFreePct" must be a finite number.');
  }

  if (args.benchmark !== undefined) {
    const assetInput = withOptionalLabel(
      args.asset ??
        args.series ?? {
          label: args.label,
          dates: args.dates,
          values: args.values ?? args.prices ?? args.closes,
          perYear: args.perYear ?? args.per_year,
        },
      args.label,
    );
    const asset = parsePriceSeriesObject(assetInput, "asset", "asset");
    if ("error" in asset) return failInvalid(asset.error);

    const benchmark = parsePriceSeriesObject(args.benchmark, "benchmark", "benchmark");
    if ("error" in benchmark) return failInvalid(benchmark.error);

    const rel = relativeOf(asset, benchmark, rawRiskFree);
    if ("error" in rel) return failCompute(rel.error);
    return {
      ok: true,
      source: "quant:relative",
      title: `Relative Risk (${asset.label} vs ${benchmark.label})`,
      computed: rel,
      inputEvidenceIds: inputs,
    };
  }

  const seriesInput = withOptionalLabel(
    args.series ?? {
      label: args.label,
      dates: args.dates,
      values: args.values ?? args.prices ?? args.closes,
      perYear: args.perYear ?? args.per_year,
    },
    args.label,
  );
  const series = parsePriceSeriesObject(seriesInput, "asset", "series");
  if ("error" in series) return failInvalid(series.error);

  const risk = riskOf(series, rawRiskFree);
  if ("error" in risk) return failCompute(risk.error);
  const historyId = riskPriceHistoryReference(
    args.series == null ? rawArgs : rawArgs.series,
    args.series ?? args,
  );
  return {
    ok: true,
    source: "quant:risk",
    title: `Risk Metrics (${series.label})`,
    computed: risk,
    inputEvidenceIds: inputs,
    ...(historyId ? { riskPriceHistoryEvidenceId: historyId } : {}),
  };
}

/** Record a source only when both effective columns come from the same evidence.
 * Market identity is checked against the frozen history snapshot when rendering. */
function riskPriceHistoryReference(raw: unknown, resolved: unknown): string | undefined {
  if (!isPlainRecord(raw) || !isPlainRecord(resolved)) return undefined;
  if (
    typeof raw.ref === "string" &&
    (raw.path === undefined || raw.path === "") &&
    resolved.values == null &&
    resolved.prices == null
  ) {
    return raw.ref;
  }
  const dates = raw.dates;
  // Match parsePriceSeriesObject's precedence after reference resolution.
  const prices =
    resolved.values != null ? raw.values : resolved.prices != null ? raw.prices : raw.closes;
  if (
    !isPlainRecord(dates) ||
    !isPlainRecord(prices) ||
    typeof dates.ref !== "string" ||
    dates.ref !== prices.ref ||
    typeof dates.path !== "string" ||
    typeof prices.path !== "string"
  )
    return undefined;
  // Direct dates/closes columns or matching slices. Other paths are unconfirmed.
  const dateSlice = /^\.?dates(\[(?:-?\d+)?:(?:-?\d+)?\])?$/.exec(dates.path);
  const priceSlice = /^\.?closes(\[(?:-?\d+)?:(?:-?\d+)?\])?$/.exec(prices.path);
  return dateSlice && priceSlice && dateSlice[1] === priceSlice[1] ? dates.ref : undefined;
}

function executeQuantSeries(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  const explicitOp = args.operation;
  if (
    explicitOp !== undefined &&
    explicitOp !== "align" &&
    explicitOp !== "simple_returns" &&
    explicitOp !== "both"
  ) {
    return failInvalid('quant_series "operation" must be "align", "simple_returns", or "both".');
  }

  const op: "align" | "simple_returns" | "both" =
    explicitOp ?? (args.series !== undefined ? "align" : "simple_returns");

  if (op === "simple_returns") {
    const rawValues = args.values ?? args.prices ?? args.closes;
    const values = parseNumberArray(rawValues, "values");
    if ("error" in values) return failInvalid(values.error);
    if (values.length < 2) {
      return failInvalid("simple_returns requires at least 2 values.");
    }
    if (values.some((v) => v <= 0)) {
      return failInvalid("simple_returns requires all values to be strictly positive.");
    }
    const returns = simpleReturns(values);
    return {
      ok: true,
      source: "quant:series",
      title: "Simple Returns",
      computed: { returns, count: returns.length },
      inputEvidenceIds: inputs,
    };
  }

  const seriesList = parseSeriesList(args.series, 1, "quant_series");
  if ("error" in seriesList) return failInvalid(seriesList.error);

  const aligned = align(seriesList);
  if ("error" in aligned) return failCompute(aligned.error);

  const payload: Record<string, unknown> = {
    labels: seriesList.map((s) => s.label),
    ...(aligned.dates !== undefined ? { dates: aligned.dates } : {}),
    columns: aligned.columns,
  };

  if (op === "both") {
    payload.returns = aligned.columns.map((col) =>
      col.length >= 2 && col.every((v) => v > 0) ? simpleReturns(col) : [],
    );
  }

  return {
    ok: true,
    source: "quant:series",
    title: op === "both" ? "Aligned Series & Returns" : "Aligned Series",
    computed: payload,
    inputEvidenceIds: inputs,
  };
}

function executeQuantCorrelation(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  const ofValue = args.of ?? "returns";
  if (ofValue !== "returns" && ofValue !== "levels") {
    return failInvalid('quant_correlation "of" must be "returns" or "levels".');
  }

  const seriesList = parseSeriesList(args.series, 2, "quant_correlation");
  if ("error" in seriesList) return failInvalid(seriesList.error);

  const correlation: Correlation | { error: string } = correlate(
    seriesList as readonly CorrelationSeries[],
    ofValue,
  );
  if ("error" in correlation) return failCompute(correlation.error);

  return {
    ok: true,
    source: "quant:correlation",
    title: `Correlation Matrix (${ofValue})`,
    computed: correlation,
    inputEvidenceIds: inputs,
  };
}

function parseCalcVars(
  rawVars: unknown,
): { ok: true; vars: Record<string, CalcValue> } | { ok: false; error: string } {
  if (rawVars === undefined) {
    return { ok: true, vars: Object.create(null) as Record<string, CalcValue> };
  }
  if (!isPlainRecord(rawVars)) {
    return {
      ok: false,
      error: 'quant_calc "vars" must be an object mapping names to finite numbers or series.',
    };
  }

  const out = Object.create(null) as Record<string, CalcValue>;
  for (const [key, value] of Object.entries(rawVars)) {
    if (FORBIDDEN_VAR_KEYS.has(key)) {
      return { ok: false, error: `quant_calc var name "${key}" is not allowed.` };
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return { ok: false, error: `quant_calc var "${key}" must be a finite number.` };
      }
      out[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      const series: (number | null)[] = [];
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (item === null) {
          series.push(null);
        } else if (isFiniteNumber(item)) {
          series.push(item);
        } else {
          return {
            ok: false,
            error: `quant_calc var "${key}[${i}]" must be a finite number or null.`,
          };
        }
      }
      out[key] = series;
      continue;
    }
    return {
      ok: false,
      error: `quant_calc var "${key}" must be a finite number or an array of finite numbers/nulls.`,
    };
  }
  return { ok: true, vars: out };
}

function executeQuantCalc(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  if (typeof args.expression !== "string" || args.expression.trim().length === 0) {
    return failInvalid('quant_calc requires a non-empty "expression" string.');
  }

  const parsedVars = parseCalcVars(args.vars);
  if (!parsedVars.ok) return failInvalid(parsedVars.error);

  const evaluated = evaluate(args.expression, parsedVars.vars);
  if ("error" in evaluated) return failCompute(evaluated.error);

  return {
    ok: true,
    source: "quant:calc",
    title: "Expression Calculation",
    computed: {
      expression: args.expression,
      value: evaluated.value,
    },
    inputEvidenceIds: inputs,
  };
}

function parseBarsInput(
  args: Record<string, unknown>,
): { bars: Bars; ticker?: string } | { error: string } {
  let sourceRecord: Record<string, unknown>;
  if (args.bars !== undefined) {
    if (!isPlainRecord(args.bars)) {
      return { error: 'quant_indicators "bars" must be an object with dates and closes.' };
    }
    sourceRecord = args.bars;
  } else {
    sourceRecord = args;
  }

  const dates = parseStringArray(sourceRecord.dates, "bars.dates");
  if ("error" in dates) return dates;

  const closes = parseNumberArray(
    sourceRecord.closes ?? sourceRecord.prices ?? sourceRecord.values,
    "bars.closes",
  );
  if ("error" in closes) return closes;

  if (dates.length !== closes.length) {
    return {
      error: `bars.dates (${dates.length}) and bars.closes (${closes.length}) must have equal length.`,
    };
  }

  let highs: (number | null)[];
  if (sourceRecord.highs !== undefined) {
    const parsedHighs = parseNullableNumberArray(sourceRecord.highs, "bars.highs");
    if ("error" in parsedHighs) return parsedHighs;
    if (parsedHighs.length !== closes.length) {
      return {
        error: `bars.highs (${parsedHighs.length}) and bars.closes (${closes.length}) must have equal length.`,
      };
    }
    highs = parsedHighs;
  } else {
    highs = Array<number | null>(closes.length).fill(null);
  }

  let lows: (number | null)[];
  if (sourceRecord.lows !== undefined) {
    const parsedLows = parseNullableNumberArray(sourceRecord.lows, "bars.lows");
    if ("error" in parsedLows) return parsedLows;
    if (parsedLows.length !== closes.length) {
      return {
        error: `bars.lows (${parsedLows.length}) and bars.closes (${closes.length}) must have equal length.`,
      };
    }
    lows = parsedLows;
  } else {
    lows = Array<number | null>(closes.length).fill(null);
  }

  const ticker =
    typeof sourceRecord.ticker === "string" && sourceRecord.ticker.trim().length > 0
      ? sourceRecord.ticker.trim()
      : undefined;

  return {
    bars: { dates, highs, lows, closes },
    ...(ticker !== undefined ? { ticker } : {}),
  };
}

function parseIndicatorRequests(raw: unknown): IndicatorRequest[] | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: 'quant_indicators requires a non-empty "indicators" array.' };
  }
  if (raw.length > INDICATORS.perCall) {
    return {
      error: `quant_indicators accepts at most ${INDICATORS.perCall} indicators per call.`,
    };
  }

  const requests: IndicatorRequest[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!isPlainRecord(entry)) {
      return { error: `"indicators[${i}]" must be an object with "name" and optional "periods".` };
    }
    if (typeof entry.name !== "string" || !INDICATOR_NAME_SET.has(entry.name)) {
      return {
        error: `"indicators[${i}].name" must be one of ${INDICATOR_NAMES.join(", ")}.`,
      };
    }
    const name = entry.name as IndicatorName;
    if (entry.periods !== undefined) {
      if (!Array.isArray(entry.periods) || entry.periods.length === 0) {
        return { error: `"indicators[${i}].periods" must be a non-empty array of integers.` };
      }
      const periods: number[] = [];
      for (let j = 0; j < entry.periods.length; j++) {
        const p = entry.periods[j];
        if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > INDICATORS.maxPeriod) {
          return {
            error: `"indicators[${i}].periods[${j}]" must be an integer in [1, ${INDICATORS.maxPeriod}].`,
          };
        }
        periods.push(p);
      }
      requests.push({ name, periods });
    } else {
      requests.push({ name });
    }
  }
  return requests;
}

function executeQuantIndicators(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  const parsedBars = parseBarsInput(args);
  if ("error" in parsedBars) return failInvalid(parsedBars.error);

  const requests = parseIndicatorRequests(args.indicators);
  if ("error" in requests) return failInvalid(requests.error);

  let windowCount: number | undefined;
  if (args.window !== undefined) {
    if (typeof args.window !== "number" || !Number.isInteger(args.window) || args.window < 1) {
      return failInvalid('quant_indicators "window" must be a positive integer.');
    }
    windowCount = args.window;
  }

  const from =
    windowCount !== undefined ? Math.max(0, parsedBars.bars.closes.length - windowCount) : 0;
  const computed = indicatorsOf(parsedBars.bars, requests, from);

  if (computed.results.length > 0 && computed.results.every((item) => "error" in item)) {
    const errors = computed.results
      .map((item) => ("error" in item ? `${item.label}: ${item.error}` : ""))
      .filter(Boolean)
      .join("; ");
    return failCompute(errors);
  }

  return {
    ok: true,
    source: "quant:indicators",
    title: parsedBars.ticker
      ? `Technical Indicators (${parsedBars.ticker})`
      : "Technical Indicators",
    computed: {
      ...(parsedBars.ticker !== undefined ? { ticker: parsedBars.ticker } : {}),
      from: parsedBars.bars.dates[from],
      to: parsedBars.bars.dates.at(-1),
      bars: parsedBars.bars.closes.length,
      results: computed.results,
      columns: computed.columns,
    },
    inputEvidenceIds: inputs,
  };
}

function executeQuantPortfolioRisk(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  if (!Array.isArray(args.holdings) || args.holdings.length === 0) {
    return failInvalid('quant_portfolio_risk requires a non-empty "holdings" array.');
  }
  if (args.holdings.length > PORTFOLIO.holdings) {
    return failInvalid(
      `quant_portfolio_risk accepts at most ${PORTFOLIO.holdings} holdings per call.`,
    );
  }

  const holdings: Holding[] = [];
  for (let i = 0; i < args.holdings.length; i++) {
    const item = args.holdings[i];
    if (!isPlainRecord(item)) {
      return failInvalid(`"holdings[${i}]" must be an object with "series" and "weight".`);
    }
    if (!isFiniteNumber(item.weight)) {
      return failInvalid(`"holdings[${i}].weight" must be a finite number.`);
    }
    const series = parsePriceSeriesObject(item.series, `holding_${i + 1}`, `holdings[${i}].series`);
    if ("error" in series) return failInvalid(series.error);
    holdings.push({ series, weight: item.weight });
  }

  const rawRiskFree = args.riskFreePct ?? args.risk_free_pct ?? 0;
  if (!isFiniteNumber(rawRiskFree)) {
    return failInvalid('"riskFreePct" must be a finite number.');
  }

  let benchmark: PriceSeries | undefined;
  if (args.benchmark !== undefined) {
    const parsedBenchmark = parsePriceSeriesObject(args.benchmark, "benchmark", "benchmark");
    if ("error" in parsedBenchmark) return failInvalid(parsedBenchmark.error);
    benchmark = parsedBenchmark;
  }

  const result = portfolioRiskOf(holdings, {
    riskFreePct: rawRiskFree,
    ...(benchmark !== undefined ? { benchmark } : {}),
  });
  if ("error" in result) return failCompute(result.error);

  return {
    ok: true,
    source: "quant:portfolio",
    title: "Portfolio Risk Analysis",
    computed: result,
    inputEvidenceIds: inputs,
  };
}

async function executeQuantOptimizePortfolio(
  args: Record<string, unknown>,
  inputs: string[],
  signal?: AbortSignal,
): Promise<QuantToolExecutionResult> {
  const rawMethod = args.method;
  if (
    rawMethod !== "min_variance" &&
    rawMethod !== "max_sharpe" &&
    rawMethod !== "risk_parity" &&
    rawMethod !== "frontier"
  ) {
    return failInvalid(
      'quant_optimize_portfolio "method" must be "min_variance", "max_sharpe", "risk_parity", or "frontier".',
    );
  }

  if (!Array.isArray(args.series) || args.series.length < 2) {
    return failInvalid("quant_optimize_portfolio requires at least 2 price series.");
  }
  if (args.series.length > PORTFOLIO.holdings) {
    return failInvalid(
      `quant_optimize_portfolio accepts at most ${PORTFOLIO.holdings} series per call.`,
    );
  }

  const seriesList: PriceSeries[] = [];
  for (let i = 0; i < args.series.length; i++) {
    const parsed = parsePriceSeriesObject(args.series[i], `asset_${i + 1}`, `series[${i}]`);
    if ("error" in parsed) return failInvalid(parsed.error);
    seriesList.push(parsed);
  }

  const rawRiskFree = args.riskFreePct ?? args.risk_free_pct ?? 0;
  if (!isFiniteNumber(rawRiskFree)) {
    return failInvalid('"riskFreePct" must be a finite number.');
  }

  const rawMaxWeight = args.maxWeight ?? args.max_weight;
  let maxWeight: number | undefined;
  if (rawMaxWeight !== undefined) {
    if (!isFiniteNumber(rawMaxWeight) || rawMaxWeight <= 0 || rawMaxWeight > 1) {
      return failInvalid('"maxWeight" must be a finite number in (0, 1].');
    }
    maxWeight = rawMaxWeight;
  }

  const rawPoints = args.points ?? args.frontierPoints ?? args.frontier_points;
  let points: number | undefined;
  if (rawPoints !== undefined) {
    if (
      typeof rawPoints !== "number" ||
      !Number.isInteger(rawPoints) ||
      rawPoints < 1 ||
      rawPoints > PORTFOLIO.frontierPoints
    ) {
      return failInvalid(`"points" must be an integer in [1, ${PORTFOLIO.frontierPoints}].`);
    }
    points = rawPoints;
  }

  const engineMethod: OptimizeMethod = rawMethod === "frontier" ? "min_variance" : rawMethod;
  const frontierPoints = rawMethod === "frontier" ? (points ?? 5) : points;

  const result = await optimizeOf(seriesList, {
    method: engineMethod,
    riskFreePct: rawRiskFree,
    ...(maxWeight !== undefined ? { maxWeight } : {}),
    ...(frontierPoints !== undefined ? { frontierPoints } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
  if ("error" in result) return failCompute(result.error);

  const computed: Record<string, unknown> =
    rawMethod === "frontier" ? { ...result, method: "frontier" } : result;

  return {
    ok: true,
    source: "quant:optimize",
    title: `Portfolio Optimization (${rawMethod})`,
    computed,
    inputEvidenceIds: inputs,
  };
}

function parseNullableString(value: unknown, fieldName: string): string | null | { error: string } {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    return { error: `"${fieldName}" must be a string or null.` };
  }
  return value;
}

function parseScreenRows(rawRows: unknown, fieldName: string): ScreenRow[] | { error: string } {
  if (!Array.isArray(rawRows)) {
    return { error: `"${fieldName}" must be an array of ScreenRow objects.` };
  }

  const rows: ScreenRow[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const entry = rawRows[i];
    if (!isPlainRecord(entry)) {
      return { error: `"${fieldName}[${i}]" must be an object.` };
    }
    const ciks = parseOptionalStringArray(entry.ciks, `${fieldName}[${i}].ciks`);
    if ("error" in ciks) return ciks;

    const symbols = parseOptionalStringArray(entry.symbols, `${fieldName}[${i}].symbols`);
    if ("error" in symbols) return symbols;

    const name = parseNullableString(entry.name, `${fieldName}[${i}].name`);
    if (name !== null && typeof name === "object") return name;

    let value: number | null = null;
    if (entry.value !== undefined && entry.value !== null) {
      if (!isFiniteNumber(entry.value)) {
        return { error: `"${fieldName}[${i}].value" must be a finite number or null.` };
      }
      value = entry.value;
    }

    const unit = parseNullableString(entry.unit, `${fieldName}[${i}].unit`);
    if (unit !== null && typeof unit === "object") return unit;

    const unitGroupRaw = entry.unit_group === undefined ? unit : entry.unit_group;
    const unitGroup = parseNullableString(unitGroupRaw, `${fieldName}[${i}].unit_group`);
    if (unitGroup !== null && typeof unitGroup === "object") return unitGroup;

    const periodStart = parseNullableString(entry.period_start, `${fieldName}[${i}].period_start`);
    if (periodStart !== null && typeof periodStart === "object") return periodStart;

    const periodEnd = parseNullableString(entry.period_end, `${fieldName}[${i}].period_end`);
    if (periodEnd !== null && typeof periodEnd === "object") return periodEnd;

    const derivation = parseNullableString(entry.derivation, `${fieldName}[${i}].derivation`);
    if (derivation !== null && typeof derivation === "object") return derivation;

    const missingBecause = parseNullableString(
      entry.missing_because,
      `${fieldName}[${i}].missing_because`,
    );
    if (missingBecause !== null && typeof missingBecause === "object") return missingBecause;

    const accession = parseNullableString(entry.accession, `${fieldName}[${i}].accession`);
    if (accession !== null && typeof accession === "object") return accession;

    rows.push({
      ciks,
      name,
      symbols,
      value,
      unit,
      unit_group: unitGroup,
      period_start: periodStart,
      period_end: periodEnd,
      derivation,
      missing_because: missingBecause,
      accession,
    });
  }
  return rows;
}

function executeQuantScreen(
  args: Record<string, unknown>,
  inputs: string[],
): QuantToolExecutionResult {
  const rawCurrent = args.rows ?? args.current;
  const current = parseScreenRows(rawCurrent, "rows");
  if ("error" in current) return failInvalid(current.error);
  if (current.length === 0) {
    return failInvalid('quant_screen requires a non-empty "rows" array.');
  }

  let prior: ScreenRow[] | undefined;
  const rawPrior = args.priorRows ?? args.prior;
  if (rawPrior !== undefined) {
    const parsedPrior = parseScreenRows(rawPrior, "priorRows");
    if ("error" in parsedPrior) return failInvalid(parsedPrior.error);
    prior = parsedPrior;
  }

  const rawRankBy = args.rankBy ?? "value";
  if (rawRankBy !== "value" && rawRankBy !== "change_pct" && rawRankBy !== "change") {
    return failInvalid('quant_screen "rankBy" must be "value" or "change_pct".');
  }
  const rankBy: "value" | "change" = rawRankBy === "value" ? "value" : "change";

  const order = args.order ?? "desc";
  if (order !== "desc" && order !== "asc") {
    return failInvalid('quant_screen "order" must be "desc" or "asc".');
  }

  const rawTop = args.limit ?? args.top ?? 20;
  if (typeof rawTop !== "number" || !Number.isInteger(rawTop) || rawTop < 1) {
    return failInvalid('quant_screen "limit" must be a positive integer.');
  }

  const screen = screenOf({
    current,
    ...(prior !== undefined ? { prior } : {}),
    rankBy,
    order,
    top: rawTop,
  });

  return {
    ok: true,
    source: "quant:screen",
    title: "Sector Financial Screen",
    computed: screen,
    inputEvidenceIds: inputs,
  };
}

function validEvidenceId(value: unknown): string | undefined {
  return typeof value === "string" && EVIDENCE_ID_RE.test(value) ? value : undefined;
}

function shouldDefaultToAdjusted(id: string, source: ReferenceSource): boolean | "array" {
  const found = source.payload(id);
  if (Array.isArray(found?.payload)) return "array";
  return (
    found?.source !== "yahoo:price_history" &&
    isPlainRecord(found?.payload) &&
    found.payload.dates === undefined &&
    found.payload.closes === undefined &&
    found.payload.values === undefined &&
    found.payload.prices === undefined &&
    isPlainRecord(found.payload.adjusted)
  );
}

/**
 * Converts shorthand `"ev_<8hex>"` or whole-object `{"ref":"ev_<8hex>"}` inputs into
 * canonical whole-evidence reference objects while keeping native Yahoo `adjusted` &
 * security guard handling inside `preparePriceInput` untouched.
 */
function asWholeObjectRef(
  value: unknown,
  source: ReferenceSource,
): Record<string, unknown> | undefined {
  const stringId = validEvidenceId(value);
  if (stringId) {
    const mode = shouldDefaultToAdjusted(stringId, source);
    if (mode === "array") return undefined;
    return mode ? { ref: stringId, path: "adjusted" } : { ref: stringId };
  }
  if (!isPlainRecord(value)) return undefined;
  const refId =
    validEvidenceId(value.ref) ??
    validEvidenceId(value.evidenceId) ??
    validEvidenceId(value.priceHistoryEvidenceId);
  if (!refId) return undefined;
  const keys = Object.keys(value);
  if (
    keys.some(
      (key) =>
        key !== "ref" &&
        key !== "evidenceId" &&
        key !== "priceHistoryEvidenceId" &&
        key !== "path" &&
        key !== "label",
    )
  ) {
    return undefined;
  }
  const path = value.path;
  if (path !== undefined && path !== "" && path !== "adjusted" && path !== ".adjusted") {
    return undefined;
  }
  const mode = shouldDefaultToAdjusted(refId, source);
  if (mode === "array") return undefined;
  const out = Object.create(null) as Record<string, unknown>;
  out.ref = refId;
  if ((path === undefined || path === "") && mode) {
    out.path = "adjusted";
  } else if (typeof path === "string" && path.length > 0) {
    out.path = path;
  }
  if (typeof value.label === "string") out.label = value.label;
  return out;
}

function clonePlainArgs(raw: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    out[key] = value;
  }
  return out;
}

function firstSeriesKey(args: Record<string, unknown>): "values" | "prices" | "closes" | undefined {
  if (args.values !== undefined) return "values";
  if (args.prices !== undefined) return "prices";
  if (args.closes !== undefined) return "closes";
  return undefined;
}

function firstBarsKey(args: Record<string, unknown>): "closes" | "prices" | "values" | undefined {
  if (args.closes !== undefined) return "closes";
  if (args.prices !== undefined) return "prices";
  if (args.values !== undefined) return "values";
  return undefined;
}

interface NormalizedQuantInput {
  args: Record<string, unknown>;
  seriesWholeRef?: Record<string, unknown>;
}

/**
 * Normalizes shorthand `evidenceId`, `priceHistoryEvidenceId`, `benchmarkEvidenceId`,
 * and bare `"ev_<8hex>"` / `{"ref":"ev_<8hex>"}` price/benchmark arguments for
 * `quant_risk`, `quant_indicators`, and `quant_series` before `resolveReferences`.
 */
function normalizeQuantInputArgs(
  toolName: QuantToolName,
  rawArgs: Record<string, unknown>,
  source: ReferenceSource,
): NormalizedQuantInput {
  if (toolName !== "quant_risk" && toolName !== "quant_indicators" && toolName !== "quant_series") {
    return { args: rawArgs };
  }

  const args = clonePlainArgs(rawArgs);

  if (toolName === "quant_risk") {
    const benchId =
      args.benchmark === undefined ? validEvidenceId(args.benchmarkEvidenceId) : undefined;
    const hasBenchmark = args.benchmark !== undefined || benchId !== undefined;

    if (args.series !== undefined) {
      const seriesRef = asWholeObjectRef(args.series, source);
      if (seriesRef) args.series = seriesRef;
    }
    if (args.asset !== undefined) {
      const assetRef = asWholeObjectRef(args.asset, source);
      if (assetRef) args.asset = assetRef;
    }

    if (args.series === undefined && args.asset === undefined && args.dates === undefined) {
      const key = firstSeriesKey(args);
      if (key === undefined) {
        const topEvId =
          validEvidenceId(args.evidenceId) ?? validEvidenceId(args.priceHistoryEvidenceId);
        if (topEvId) {
          const refObj = asWholeObjectRef(topEvId, source);
          if (hasBenchmark) args.asset = refObj;
          else args.series = refObj;
          args.evidenceId = undefined;
          args.priceHistoryEvidenceId = undefined;
        }
      } else {
        const whole = asWholeObjectRef(args[key], source);
        if (whole) {
          args[key] = undefined;
          if (hasBenchmark) args.asset = whole;
          else args.series = whole;
        }
      }
    }

    if (benchId) {
      args.benchmark = asWholeObjectRef(benchId, source);
      args.benchmarkEvidenceId = undefined;
    } else if (args.benchmark !== undefined) {
      const benchRef = asWholeObjectRef(args.benchmark, source);
      if (benchRef) args.benchmark = benchRef;
    }
    return { args };
  }

  if (toolName === "quant_indicators") {
    if (args.bars !== undefined) {
      const barsRef = asWholeObjectRef(args.bars, source);
      if (barsRef) args.bars = barsRef;
    } else if (args.dates === undefined) {
      const key = firstBarsKey(args);
      if (key === undefined) {
        const topEvId =
          validEvidenceId(args.evidenceId) ?? validEvidenceId(args.priceHistoryEvidenceId);
        if (topEvId) {
          args.bars = asWholeObjectRef(topEvId, source);
          args.evidenceId = undefined;
          args.priceHistoryEvidenceId = undefined;
        }
      } else {
        const whole = asWholeObjectRef(args[key], source);
        if (whole) {
          args[key] = undefined;
          args.bars = whole;
        }
      }
    }
    return { args };
  }

  // quant_series
  if (args.series === undefined && Array.isArray(args.evidenceIds) && args.evidenceIds.length > 0) {
    const mapped = args.evidenceIds.map((entry) => asWholeObjectRef(entry, source));
    if (mapped.every((entry): entry is Record<string, unknown> => entry !== undefined)) {
      args.series = mapped;
      args.evidenceIds = undefined;
      return { args };
    }
  }
  if (Array.isArray(args.series)) {
    args.series = args.series.map((entry) => asWholeObjectRef(entry, source) ?? entry);
    return { args };
  }
  if (args.operation === "align" || args.operation === "both") {
    if (args.series === undefined) {
      const topEvId =
        validEvidenceId(args.evidenceId) ?? validEvidenceId(args.priceHistoryEvidenceId);
      if (topEvId) {
        args.series = [asWholeObjectRef(topEvId, source)];
        args.evidenceId = undefined;
        args.priceHistoryEvidenceId = undefined;
      }
    }
    return { args };
  }
  if (args.dates === undefined && args.series === undefined) {
    const key = firstSeriesKey(args);
    if (key === undefined) {
      const topEvId =
        validEvidenceId(args.evidenceId) ?? validEvidenceId(args.priceHistoryEvidenceId);
      if (topEvId) {
        args.evidenceId = undefined;
        args.priceHistoryEvidenceId = undefined;
        const whole = asWholeObjectRef(topEvId, source);
        return whole ? { args, seriesWholeRef: whole } : { args };
      }
    } else {
      const whole = asWholeObjectRef(args[key], source);
      if (whole) {
        args[key] = undefined;
        return { args, seriesWholeRef: whole };
      }
    }
  }
  return { args };
}

function attachQuantExample(
  toolName: QuantToolName,
  result: QuantToolExecutionResult,
): QuantToolExecutionResult {
  if (
    !result.ok &&
    result.example === undefined &&
    (result.code === "INVALID_ARGUMENTS" ||
      result.code === "INVALID_REFERENCE" ||
      result.code === "PATH_NOT_FOUND")
  ) {
    return { ...result, example: QUANT_TOOL_EXAMPLES[toolName] };
  }
  return result;
}

/**
 * Resolves all `{"ref":"ev_<8hex>","path"?: "..."}` references BEFORE validating arguments,
 * then validates strictly and executes the requested deterministic `quant_*` compute engine.
 */
export async function executeQuantTool(
  toolName: string,
  rawArgs: unknown,
  source: ReferenceSource,
  options?: ExecuteQuantToolOptions,
): Promise<QuantToolExecutionResult> {
  if (!isQuantToolName(toolName)) {
    return {
      ok: false,
      error: `Unknown quant tool "${toolName}".`,
      code: "UNKNOWN_TOOL",
    };
  }

  return attachQuantExample(
    toolName,
    await executeQuantToolValidated(toolName, rawArgs, source, options),
  );
}

async function executeQuantToolValidated(
  toolName: QuantToolName,
  rawArgs: unknown,
  source: ReferenceSource,
  options?: ExecuteQuantToolOptions,
): Promise<QuantToolExecutionResult> {
  const rawRecord = rawArgs === undefined ? {} : rawArgs;
  if (!isPlainRecord(rawRecord)) {
    return failInvalid("Tool arguments must be an object.");
  }

  const { args: normalizedArgs, seriesWholeRef } = normalizeQuantInputArgs(
    toolName,
    rawRecord,
    source,
  );

  let resolvedValue: unknown;
  let resolvedWholeSeries: unknown;
  let inputEvidenceIds: string[];
  try {
    if (seriesWholeRef !== undefined) {
      const envelope = Object.create(null) as Record<string, unknown>;
      envelope.root = normalizedArgs;
      envelope.whole = seriesWholeRef;
      const resolved = resolveReferences(envelope, source);
      if (!isPlainRecord(resolved.value)) {
        return failInvalid("Tool arguments must resolve to an object.");
      }
      resolvedValue = resolved.value.root;
      resolvedWholeSeries = resolved.value.whole;
      inputEvidenceIds = resolved.inputs;
    } else {
      const resolved = resolveReferences(normalizedArgs, source);
      resolvedValue = resolved.value;
      inputEvidenceIds = resolved.inputs;
    }
  } catch (error) {
    if (error instanceof ReferenceResolutionError) {
      return {
        ok: false,
        error: error.message,
        code: error.code,
        ...(error.evidenceId !== undefined ? { evidenceId: error.evidenceId } : {}),
        ...(error.path !== undefined ? { path: error.path } : {}),
      };
    }
    return failInvalid(error instanceof Error ? error.message : String(error));
  }

  if (!isPlainRecord(resolvedValue)) {
    return failInvalid("Tool arguments must resolve to an object.");
  }

  // Normalize only the effective price inputs, leaving general expressions and financial tools intact.
  const metadata: PriceInput[] = [];
  const preparedSeries: Record<string, unknown>[] = [];
  const args = resolvedValue;
  const daily = ["quant_risk", "quant_portfolio_risk", "quant_optimize_portfolio"].includes(
    toolName,
  );
  const returns =
    !(toolName === "quant_correlation" && args.of === "levels") &&
    !(
      toolName === "quant_series" &&
      (args.operation === "align" || (args.operation === undefined && args.series !== undefined))
    );
  const prepare = (
    raw: unknown,
    value: unknown,
    opts: { bars?: boolean; undated?: boolean } = {},
  ) => {
    const result = preparePriceInput(raw, value, source, { daily, returns, ...opts });
    if ("error" in result) throw new Error(result.error);
    metadata.push(result.metadata);
    preparedSeries.push(result.value);
    return result.value;
  };
  try {
    if (toolName === "quant_risk") {
      if (args.asset !== undefined && args.benchmark !== undefined)
        args.asset = prepare(normalizedArgs.asset, args.asset);
      else if (args.series !== undefined) args.series = prepare(normalizedArgs.series, args.series);
      else Object.assign(args, prepare(normalizedArgs, args));
      if (args.benchmark !== undefined)
        args.benchmark = prepare(normalizedArgs.benchmark, args.benchmark);
    } else if (toolName === "quant_indicators") {
      if (args.bars !== undefined)
        args.bars = prepare(normalizedArgs.bars, args.bars, { bars: true });
      else Object.assign(args, prepare(normalizedArgs, args, { bars: true }));
    } else if (toolName === "quant_portfolio_risk" && Array.isArray(args.holdings)) {
      if (
        !Array.isArray(normalizedArgs.holdings) &&
        containsPriceReference(normalizedArgs.holdings, source)
      )
        return failInvalid("Use individual verified price references for holdings");
      const rawHoldings = Array.isArray(normalizedArgs.holdings)
        ? normalizedArgs.holdings
        : args.holdings;
      args.holdings = args.holdings.map((holding, i) => {
        const item = recordOf(holding);
        const raw = recordOf(rawHoldings[i]);
        if (typeof raw?.ref === "string" && containsPriceReference(raw, source))
          throw new Error("Use individual verified price references for holdings");
        return item && raw ? { ...item, series: prepare(raw.series, item.series) } : holding;
      });
      // Portfolio risk is calculated on the holdings' own intersection, before
      // the optional benchmark is used for a second, relative calculation.
      const holdingsSeries = preparedSeries.slice();
      if (args.benchmark !== undefined)
        args.benchmark = prepare(normalizedArgs.benchmark, args.benchmark);
      const holdingsDates = comparableDates(holdingsSeries, metadata);
      if (holdingsDates.error) return failInvalid(holdingsDates.error);
      if (args.benchmark !== undefined && holdingsDates.dates) {
        const benchmark = preparedSeries.at(-1);
        if (benchmark && differentObservedDates([holdingsDates.dates, observedDates(benchmark)]))
          return failInvalid(
            "Portfolio and benchmark have different observed trading dates in their comparison window",
          );
      }
    } else if (
      ["quant_series", "quant_correlation", "quant_optimize_portfolio"].includes(toolName)
    ) {
      if (
        toolName === "quant_series" &&
        seriesWholeRef !== undefined &&
        resolvedWholeSeries !== undefined
      ) {
        Object.assign(args, prepare(seriesWholeRef, resolvedWholeSeries, { undated: true }));
      } else if (
        toolName === "quant_series" &&
        (args.operation === "simple_returns" ||
          (args.operation === undefined && args.series === undefined))
      ) {
        Object.assign(args, prepare(normalizedArgs, args, { undated: true }));
      } else if (Array.isArray(args.series)) {
        if (Array.isArray(normalizedArgs.series)) {
          const rawSeries = normalizedArgs.series;
          args.series = args.series.map((series, i) => prepare(rawSeries[i], series));
        } else if (containsPriceReference(normalizedArgs.series, source)) {
          return failInvalid("Use individual verified price references for each series");
        }
      }
    }
    const incompatible = compatibilityError(metadata);
    if (incompatible) return failInvalid(incompatible);
    if (
      (daily || (returns && ["quant_series", "quant_correlation"].includes(toolName))) &&
      toolName !== "quant_portfolio_risk"
    ) {
      const calendar = comparableDates(preparedSeries, metadata);
      if (calendar.error) return failInvalid(calendar.error);
    }
  } catch (error) {
    return failInvalid(error instanceof Error ? error.message : String(error));
  }

  const result = await executeResolvedQuantTool(
    toolName,
    args,
    inputEvidenceIds,
    normalizedArgs,
    options,
  );
  if (!result.ok || metadata.length === 0) return result;
  const riskInput =
    toolName === "quant_risk" && args.benchmark === undefined ? metadata[0] : undefined;
  const alignedPriceInputs =
    toolName === "quant_series" &&
    Array.isArray(result.computed.columns) &&
    Array.isArray(result.computed.dates)
      ? alignedInputMetadata(preparedSeries, metadata, result.computed.dates)
      : undefined;
  const provenanceIds = metadata.flatMap((input) => (input.evidenceId ? [input.evidenceId] : []));
  return {
    ...result,
    inputEvidenceIds: [...new Set([...result.inputEvidenceIds, ...provenanceIds])],
    computed: {
      ...result.computed,
      priceInputs: metadata,
      ...(alignedPriceInputs ? { alignedPriceInputs } : {}),
    },
    ...(riskInput?.priceBasis === "split_dividend_adjusted" && riskInput.evidenceId
      ? { riskPriceHistoryEvidenceId: riskInput.evidenceId }
      : {}),
  };
}

function differentObservedDates(calendars: readonly string[][]): boolean {
  const start =
    calendars
      .map((dates) => dates[0] ?? "")
      .sort()
      .at(-1) ?? "";
  const end = calendars.map((dates) => dates.at(-1) ?? "").sort()[0] ?? "";
  return (
    new Set(
      calendars.map((dates) => dates.filter((date) => date >= start && date <= end).join(",")),
    ).size > 1
  );
}

function comparableDates(
  series: readonly Record<string, unknown>[],
  metadata: readonly PriceInput[],
): { dates?: string[]; error?: string } {
  const confirmed = metadata.some((input) => input.priceBasis === "split_dividend_adjusted");
  if (!confirmed) return {};
  // Check the actual holding intersection, including dated legacy/manual inputs.
  const calendars = series.map(observedDates);
  if (differentObservedDates(calendars))
    return {
      error:
        "Daily series have different observed trading dates in their overlapping window; align comparable sessions before annualizing risk",
    };
  const parsed: PriceSeries[] = [];
  for (const one of series) {
    const price = parsePriceSeriesObject(one, "asset", "series");
    if ("error" in price) return { error: price.error };
    parsed.push(price);
  }
  const aligned = align(parsed);
  if ("error" in aligned) return aligned;
  return aligned.dates ? { dates: aligned.dates } : {};
}

function observedDates(one: Record<string, unknown>): string[] {
  const dates = one.dates;
  const values = one.values ?? one.prices ?? one.closes;
  if (!Array.isArray(dates) || !Array.isArray(values)) return [];
  return dates
    .filter(
      (date, i): date is string =>
        typeof date === "string" && typeof values[i] === "number" && Number.isFinite(values[i]),
    )
    .sort();
}

function alignedInputMetadata(
  series: readonly Record<string, unknown>[],
  metadata: readonly PriceInput[],
  dates: string[],
) {
  const sharedDates = new Set(dates);
  const first = dates[0] ?? "";
  const last = dates.at(-1) ?? "";
  const dropped = series.some(
    (one) =>
      Array.isArray(one.dates) &&
      one.dates.some((date) => date >= first && date <= last && !sharedDates.has(date)),
  );
  const earlierDrop = metadata.some((entry) => entry.alignmentDroppedDates === true);
  return series.map((one, i) => {
    const original = Array.isArray(one.dates) ? one.dates : [];
    const byDate = new Map(original.map((date, index) => [date, index]));
    const status = Array.isArray(one.status) ? one.status : undefined;
    const entry = metadata[i];
    return {
      ...entry,
      observationCount: dates.length,
      alignmentDroppedDates: dropped || earlierDrop,
      coverage: { possibleGapDates: entry?.possibleGapDates ?? [] },
      ...(status ? { status: dates.map((date) => status[byDate.get(date) ?? -1]) } : {}),
    };
  });
}

async function executeResolvedQuantTool(
  toolName: QuantToolName,
  resolvedValue: Record<string, unknown>,
  inputEvidenceIds: string[],
  normalizedArgs: Record<string, unknown>,
  options?: ExecuteQuantToolOptions,
): Promise<QuantToolExecutionResult> {
  switch (toolName) {
    case "quant_dcf":
      return executeQuantDcf(resolvedValue, inputEvidenceIds);
    case "quant_risk":
      return executeQuantRisk(resolvedValue, inputEvidenceIds, normalizedArgs);
    case "quant_series":
      return executeQuantSeries(resolvedValue, inputEvidenceIds);
    case "quant_correlation":
      return executeQuantCorrelation(resolvedValue, inputEvidenceIds);
    case "quant_calc":
      return executeQuantCalc(resolvedValue, inputEvidenceIds);
    case "quant_indicators":
      return executeQuantIndicators(resolvedValue, inputEvidenceIds);
    case "quant_portfolio_risk":
      return executeQuantPortfolioRisk(resolvedValue, inputEvidenceIds);
    case "quant_optimize_portfolio":
      return await executeQuantOptimizePortfolio(resolvedValue, inputEvidenceIds, options?.signal);
    case "quant_screen":
      return executeQuantScreen(resolvedValue, inputEvidenceIds);
  }
}
