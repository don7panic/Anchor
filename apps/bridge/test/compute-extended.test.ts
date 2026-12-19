import { describe, expect, it } from "vitest";
import { correlate } from "../src/mcp/compute/correlation.js";
import { dayOf, daysBetween, isCalendarDate } from "../src/mcp/compute/dates.js";
import { evaluate } from "../src/mcp/compute/expression.js";
import { INDICATOR_NAMES, indicatorsOf } from "../src/mcp/compute/indicators.js";
import { INDICATORS, OPTIMIZER, PORTFOLIO, SCREEN } from "../src/mcp/compute/limits.js";
import {
  ledoitWolf,
  meanVariance,
  optimizeOf,
  projectCapped,
  riskParity,
} from "../src/mcp/compute/optimize.js";
import { portfolioRiskOf } from "../src/mcp/compute/portfolio.js";
import type { PriceSeries } from "../src/mcp/compute/risk.js";
import { type ScreenRow, screenOf } from "../src/mcp/compute/screen.js";

function makeDates(count: number, startIso = "2025-01-01"): string[] {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
}

function makeSeries(
  label: string,
  returns: readonly number[],
  startPrice = 100,
  perYear = 252,
): PriceSeries {
  const values = [startPrice];
  for (const r of returns) {
    values.push((values.at(-1) as number) * (1 + r));
  }
  return {
    label,
    dates: makeDates(values.length),
    values,
    perYear,
  };
}

describe("compute/limits & dates", () => {
  it("exports expected compute limits and UTC date helpers", () => {
    expect(SCREEN).toEqual({ offCalendarDays: 183, lengthDays: 30 });
    expect(PORTFOLIO.holdings).toBe(20);
    expect(OPTIMIZER.activeSetIterations).toBe(1_000);
    expect(INDICATORS.perCall).toBe(6);

    expect(dayOf(new Date("2026-03-15T23:59:59Z"))).toBe("2026-03-15");
    expect(isCalendarDate("2026-02-28")).toBe(true);
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-02-31")).toBe(false);
    expect(daysBetween("2026-01-01", "2026-01-31")).toBe(30);
  });
});

describe("TC-P2-COMP-01: compute/correlation", () => {
  it("aligns dated series on shared dates and computes symmetric return correlation matrix", () => {
    const dates = makeDates(6);
    const a = { label: "A", dates, values: [100, 110, 121, 133.1, null, 146.41] };
    const b = { label: "B", dates, values: [50, 55, 60.5, 66.55, 70, 73.205] };
    const c = { label: "C", dates, values: [100, 100, 100, 100, 100, 100] };

    const res = correlate([a, b, c], "returns");
    expect("error" in res).toBe(false);
    if ("error" in res) return;

    expect(res.of).toBe("returns");
    expect(res.observations).toBe(5);
    expect(res.from).toBe("2025-01-01");
    expect(res.to).toBe("2025-01-06");
    expect(res.labels).toEqual(["A", "B", "C"]);
    expect(res.matrix[0]?.[0]).toBeCloseTo(1, 10);
    expect(res.matrix[0]?.[1]).toBeCloseTo(1, 10);
    expect(res.matrix[1]?.[0]).toBeCloseTo(1, 10);
    // Constant series has zero variance -> null correlation
    expect(res.matrix[0]?.[2]).toBeNull();
    expect(res.matrix[2]?.[2]).toBeNull();
  });

  it("computes levels correlation for undated series including negative correlation", () => {
    const res = correlate(
      [
        { label: "Up", values: [1, 2, 3, 4] },
        { label: "Down", values: [40, 30, 20, 10] },
      ],
      "levels",
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;

    expect(res.of).toBe("levels");
    expect(res.from).toBeUndefined();
    expect(res.to).toBeUndefined();
    expect(res.matrix[0]?.[1]).toBeCloseTo(-1, 10);
    expect(res.matrix[1]?.[0]).toBeCloseTo(-1, 10);
  });

  it("returns explicit errors when shared points < 3 or non-positive values exist for returns", () => {
    const tooFewReturns = correlate(
      [
        { label: "A", dates: makeDates(3), values: [100, 105, 110] },
        { label: "B", dates: makeDates(3), values: [200, 210, 220] },
      ],
      "returns",
    );
    expect(tooFewReturns).toHaveProperty("error");

    const tooFewLevels = correlate(
      [
        { label: "A", values: [1, 2] },
        { label: "B", values: [3, 4] },
      ],
      "levels",
    );
    expect(tooFewLevels).toHaveProperty("error");

    const nonPositive = correlate(
      [
        { label: "A", values: [100, 0, 110, 120] },
        { label: "B", values: [100, 102, 104, 106] },
      ],
      "returns",
    );
    expect(nonPositive).toHaveProperty("error");
  });
});

describe("TC-P2-COMP-02: compute/expression", () => {
  const vars = {
    a: 100,
    b: 25,
    c: 30,
    d: 10,
    closes: [10, 12, 14, 16, 18, 20, 22],
    withNull: [10, null, 20, 30, 40],
  };

  it("evaluates arithmetic, precedence, lists, negative indexing, slices, and built-in functions", () => {
    expect(evaluate("2 + 3 * 4 ^ 2", {})).toEqual({ value: 50 });
    expect(evaluate("-(a / b) + 10", vars)).toEqual({ value: 6 });
    expect(evaluate("[a / b, c / d]", vars)).toEqual({ value: [4, 3] });
    expect(evaluate("closes[-1]", vars)).toEqual({ value: 22 });
    expect(evaluate("closes[0]", vars)).toEqual({ value: 10 });
    expect(evaluate("closes[-5:]", vars)).toEqual({ value: [14, 16, 18, 20, 22] });
    expect(evaluate("mean(closes[-5:])", vars)).toEqual({ value: 18 });
    expect(evaluate("sum(withNull)", vars)).toEqual({ value: 100 });
    expect(evaluate("count(withNull)", vars)).toEqual({ value: 4 });
    const pctRes = evaluate("pct_change(closes[0], closes[-1])", vars);
    expect("value" in pctRes && pctRes.value).toBeCloseTo(120, 10);
    expect(evaluate("round(1.23456, 3)", vars)).toEqual({ value: 1.235 });
    expect(evaluate("first(withNull) + last(withNull)", vars)).toEqual({ value: 50 });
    expect(evaluate("median(closes)", vars)).toEqual({ value: 16 });
    expect(evaluate("percentile(closes, 50)", vars)).toEqual({ value: 16 });
    expect(evaluate("min(closes) + max(closes)", vars)).toEqual({ value: 32 });
    const stdevRes = evaluate("round(stdev([2, 4, 4, 4, 5, 5, 7, 9]), 4)", {});
    expect("value" in stdevRes && stdevRes.value).toBeCloseTo(2.1381, 4);
  });

  it("rejects prototype access, unknown identifiers/functions, syntax injection, and out-of-bounds", () => {
    const malicious = [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
      "constructor('return 1')()",
      "toString()",
      "process.exit(1)",
      "unknownVar + 1",
      "evilFn(1)",
      "1 + 2; 3",
      "1 / 0",
      "pct_change(0, 10)",
      "ln(-1)",
      "closes[99]",
      "closes[-99]",
      "closes[10:20]",
      "closes[0:5:2]",
      "withNull[1]",
      "a[0]",
    ];

    for (const expr of malicious) {
      const res = evaluate(expr, vars);
      expect(res, `Expected error for "${expr}"`).toHaveProperty("error");
    }
  });
});

describe("TC-P2-COMP-03: compute/indicators", () => {
  it("computes all 9 TA-Lib-aligned indicators with facts and crossings", () => {
    const count = 40;
    const dates = makeDates(count);
    // Oscillating upward price action to produce both up/down changes and crossings
    const closes = Array.from({ length: count }, (_, i) => 100 + i * 0.8 + Math.sin(i * 0.6) * 6);
    const highs = closes.map((c) => c + 2.5);
    const lows = closes.map((c) => c - 2.2);

    const { columns, results } = indicatorsOf(
      { dates, highs, lows, closes },
      [
        { name: "sma", periods: [3, 6] },
        { name: "ema", periods: [5] },
        { name: "rsi", periods: [14] },
        { name: "macd", periods: [12, 26, 9] },
        { name: "bollinger", periods: [10] },
        { name: "atr", periods: [14] },
        { name: "adx", periods: [14] },
        { name: "stochastic", periods: [14, 3] },
        { name: "roc", periods: [10] },
      ],
      10,
    );

    expect(results).toHaveLength(INDICATOR_NAMES.length);
    for (const item of results) {
      expect("error" in item).toBe(false);
    }

    // SMA(3, 6) warm-up and exact arithmetic mean check
    const sma3 = columns.sma_3 as (number | null)[];
    expect(sma3[0]).toBeNull();
    expect(sma3[1]).toBeNull();
    expect(sma3[2]).toBeCloseTo(
      ((closes[0] as number) + (closes[1] as number) + (closes[2] as number)) / 3,
      10,
    );

    // EMA(5) warm-up and TA-Lib SMA seed check
    const ema5 = columns.ema_5 as (number | null)[];
    expect(ema5.slice(0, 4).every((v) => v === null)).toBe(true);
    const seed5 = closes.slice(0, 5).reduce((a, b) => a + b, 0) / 5;
    expect(ema5[4]).toBeCloseTo(seed5, 10);
    const alpha5 = 2 / (5 + 1);
    expect(ema5[5]).toBeCloseTo(((closes[5] as number) - seed5) * alpha5 + seed5, 10);

    // RSI(14) warm-up: first value at index 14, bounded 0..100
    const rsi14 = columns.rsi_14 as (number | null)[];
    expect(rsi14.slice(0, 14).every((v) => v === null)).toBe(true);
    expect(rsi14[14]).not.toBeNull();
    expect(rsi14[14] as number).toBeGreaterThanOrEqual(0);
    expect(rsi14[14] as number).toBeLessThanOrEqual(100);

    // MACD(12, 26, 9): line starts at 25, signal starts at 25 + 8 = 33
    const macdLine = columns.macd_12_26_9 as (number | null)[];
    const macdSig = columns.macd_signal_12_26_9 as (number | null)[];
    expect(macdLine.slice(0, 25).every((v) => v === null)).toBe(true);
    expect(macdLine[25]).not.toBeNull();
    expect(macdSig.slice(0, 33).every((v) => v === null)).toBe(true);
    expect(macdSig[33]).not.toBeNull();

    // Bollinger(10): upper > middle > lower
    const upper = columns.bb_upper_10 as (number | null)[];
    const mid = columns.bb_middle_10 as (number | null)[];
    const lower = columns.bb_lower_10 as (number | null)[];
    expect(upper[9] as number).toBeGreaterThan(mid[9] as number);
    expect(mid[9] as number).toBeGreaterThan(lower[9] as number);

    // ATR(14) warm-up: first value at index 14
    const atr14 = columns.atr_14 as (number | null)[];
    expect(atr14.slice(0, 14).every((v) => v === null)).toBe(true);
    expect(atr14[14] as number).toBeGreaterThan(0);

    // ADX(14): +DI/-DI at 14, ADX at 2*14 - 1 = 27
    const plusDi = columns.plus_di_14 as (number | null)[];
    const adx14 = columns.adx_14 as (number | null)[];
    expect(plusDi[14]).not.toBeNull();
    expect(adx14.slice(0, 27).every((v) => v === null)).toBe(true);
    expect(adx14[27]).not.toBeNull();

    // Stochastic(14, 3): needs 14 + 2*(3-1) = 18 -> first %D at index 17
    const stochD = columns.stoch_d_14_3 as (number | null)[];
    expect(stochD.slice(0, 17).every((v) => v === null)).toBe(true);
    expect(stochD[17]).not.toBeNull();

    // ROC(10)
    const roc10 = columns.roc_10 as (number | null)[];
    expect(roc10[10]).toBeCloseTo(((closes[10] as number) / (closes[0] as number) - 1) * 100, 10);

    // Facts & crossings populated
    const smaRes = results[0];
    expect(smaRes && !("error" in smaRes)).toBe(true);
    if (smaRes && !("error" in smaRes)) {
      expect(smaRes.lines[0]?.facts?.values).toBe(count - 10);
      expect(smaRes.lines[0]?.facts?.slope).not.toBeNull();
      const cross = smaRes.crossings.find((c) => c.kind.includes("SMA 3 vs SMA 6"));
      expect(cross?.total).toBeGreaterThan(0);
      expect(cross?.events[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("reports clear errors for insufficient bars, missing highs/lows, and invalid periods", () => {
    const dates = makeDates(5);
    const closes = [10, 11, 12, 13, 14];
    const highs = [11, null, 13, 14, 15];
    const lows = [9, 10, 11, 12, 13];

    const { results } = indicatorsOf(
      { dates, highs, lows, closes },
      [
        { name: "sma", periods: [10] },
        { name: "sma", periods: [20, 10] },
        { name: "atr", periods: [3] },
        { name: "macd", periods: [12, 26] },
      ],
      0,
    );

    expect(results).toHaveLength(4);
    for (const r of results) {
      expect(r).toHaveProperty("error");
    }
  });
});

describe("TC-P2-COMP-04: compute/portfolio", () => {
  it("normalizes weights, computes risk, variance shares (~100%), effective holdings, and benchmark relative metrics", () => {
    const rA = Array.from({ length: 70 }, (_, i) => (i % 2 === 0 ? 0.015 : -0.008));
    const rB = Array.from({ length: 70 }, (_, i) => (i % 3 === 0 ? 0.012 : -0.004));
    const rMkt = Array.from(
      { length: 70 },
      (_, i) => (rA[i] as number) * 0.5 + (rB[i] as number) * 0.5 + 0.0005,
    );

    const sA = makeSeries("AAPL", rA);
    const sB = makeSeries("TLT", rB);
    const bench = makeSeries("SPY", rMkt);

    const res = portfolioRiskOf(
      [
        { series: sA, weight: 6 },
        { series: sB, weight: 4 },
      ],
      { benchmark: bench, riskFreePct: 2 },
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;

    expect(res.notes.some((n) => n.includes("weights given sum to 10"))).toBe(true);
    expect(res.holdings.map((h) => h.weight)).toEqual([0.6, 0.4]);
    const shareSum = res.holdings.reduce((sum, h) => sum + (h.variance_share_pct ?? 0), 0);
    expect(shareSum).toBeCloseTo(100, 1);
    expect(res.effective_holdings.by_weight).toBeCloseTo(1 / (0.6 ** 2 + 0.4 ** 2), 2);
    expect(res.effective_holdings.by_risk).toBeGreaterThan(1);
    expect(res.correlation.matrix[0]?.[0]).toBe(1);
    expect(res.benchmark).not.toBeNull();
    expect(res.benchmark?.benchmark).toBe("SPY");
  });

  it("rejects negative weights, zero total weight, and insufficient shared returns", () => {
    const sA = makeSeries(
      "A",
      Array.from({ length: 25 }, () => 0.01),
    );
    const sB = makeSeries(
      "B",
      Array.from({ length: 25 }, () => -0.005),
    );

    expect(
      portfolioRiskOf([
        { series: sA, weight: -0.2 },
        { series: sB, weight: 1.2 },
      ]),
    ).toHaveProperty("error");

    expect(
      portfolioRiskOf([
        { series: sA, weight: 0 },
        { series: sB, weight: 0 },
      ]),
    ).toHaveProperty("error");

    const shortA = makeSeries(
      "ShortA",
      Array.from({ length: 10 }, () => 0.01),
    );
    const shortB = makeSeries(
      "ShortB",
      Array.from({ length: 10 }, () => 0.02),
    );
    expect(
      portfolioRiskOf([
        { series: shortA, weight: 0.5 },
        { series: shortB, weight: 0.5 },
      ]),
    ).toHaveProperty("error");
  });
});

describe("TC-P2-COMP-05: compute/optimize", () => {
  const rA = Array.from({ length: 40 }, (_, i) => 0.001 + (i % 3 === 0 ? 0.018 : -0.006));
  const rB = Array.from({ length: 40 }, (_, i) => 0.0005 + (i % 2 === 0 ? -0.008 : 0.011));
  const rC = Array.from({ length: 40 }, (_, i) => 0.002 + (i % 4 === 0 ? 0.025 : -0.007));

  const series = [makeSeries("A", rA), makeSeries("B", rB), makeSeries("C", rC)];

  it("solves min_variance, max_sharpe + frontier, and risk_parity with Ledoit-Wolf shrinkage and weight caps", async () => {
    const columns = [rA, rB, rC];
    const lw = ledoitWolf(columns);
    expect(lw.shrinkage).toBeGreaterThanOrEqual(0);
    expect(lw.shrinkage).toBeLessThanOrEqual(1);

    const projected = projectCapped([0.8, 0.2, 0.1], 0.5);
    expect(projected.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(projected.every((w) => w >= 0 && w <= 0.5 + 1e-12)).toBe(true);

    const minVar = await optimizeOf(series, {
      method: "min_variance",
      maxWeight: 0.6,
      frontierPoints: 4,
    });
    expect("error" in minVar).toBe(false);
    if ("error" in minVar) return;

    const mvWeights = minVar.portfolio.weights.map((w) => w.weight);
    expect(mvWeights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
    expect(mvWeights.every((w) => w >= -1e-12 && w <= 0.6 + 1e-12)).toBe(true);
    expect(minVar.frontier).toHaveLength(4);
    expect(minVar.frontier[3]?.return_pct).toBeGreaterThanOrEqual(
      minVar.frontier[0]?.return_pct ?? 0,
    );

    const sharpeRes = await optimizeOf(series, {
      method: "max_sharpe",
      maxWeight: 0.55,
      riskFreePct: 1,
      frontierPoints: 3,
    });
    expect("error" in sharpeRes).toBe(false);
    if ("error" in sharpeRes) return;
    const spWeights = sharpeRes.portfolio.weights.map((w) => w.weight);
    expect(spWeights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
    expect(spWeights.every((w) => w >= -1e-12 && w <= 0.55 + 1e-12)).toBe(true);

    const rpRes = await optimizeOf(series, {
      method: "risk_parity",
      maxWeight: 0.5,
    });
    expect("error" in rpRes).toBe(false);
    if ("error" in rpRes) return;
    expect(rpRes.notes.some((n) => n.includes("max_weight does not apply"))).toBe(true);
    const rpWeights = rpRes.portfolio.weights.map((w) => w.weight);
    expect(rpWeights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
    for (const w of rpRes.portfolio.weights) {
      expect(w.risk_share_pct ?? 0).toBeCloseTo(100 / 3, 1);
    }

    // Direct meanVariance / riskParity checks
    expect(
      meanVariance(lw.sigma, [0.001, 0.0005, 0.002], 0, 0.5).reduce((a, b) => a + b, 0),
    ).toBeCloseTo(1, 8);
    expect(riskParity(lw.sigma)).not.toBeNull();
  });

  it("validates infeasible caps, flat series, and risk-free thresholds", async () => {
    const badCap = await optimizeOf(series, { method: "min_variance", maxWeight: 0.2 });
    expect(badCap).toHaveProperty("error");

    const flat = makeSeries(
      "FLAT",
      Array.from({ length: 40 }, () => 0),
    );
    const flatRes = await optimizeOf([series[0] as PriceSeries, flat], {
      method: "min_variance",
    });
    expect(flatRes).toHaveProperty("error");

    const tooHighRf = await optimizeOf(series, {
      method: "max_sharpe",
      riskFreePct: 500,
    });
    expect(tooHighRf).toHaveProperty("error");
  });
});

describe("TC-P2-COMP-06: compute/screen", () => {
  function row(overrides: Partial<ScreenRow>): ScreenRow {
    return {
      ciks: ["0000001"],
      name: "Company",
      symbols: ["CMP"],
      value: 100,
      unit: "USD",
      unit_group: "currency:USD",
      period_start: "2025-01-01",
      period_end: "2025-12-31",
      derivation: "filed",
      missing_because: null,
      accession: "0001",
      ...overrides,
    };
  }

  it("filters to main unit, matches prior by CIK, detects off_calendar, and guards YoY changes", () => {
    const current: ScreenRow[] = [
      row({ ciks: ["1"], name: "Alpha", symbols: ["ALP"], value: 300 }),
      row({
        ciks: ["2"],
        name: "Beta",
        symbols: ["BET", "BETB"],
        value: 200,
        period_start: "2024-06-01",
        period_end: "2025-05-31", // > 183 days from 2025-12
        derivation: "summed_quarters",
      }),
      row({ ciks: ["3"], name: "Gamma", symbols: ["GAM"], value: 150 }), // prior non-positive
      row({ ciks: ["4"], name: "Delta", symbols: ["DEL"], value: 120 }), // length mismatch
      row({
        ciks: ["5"],
        name: "EuroCo",
        symbols: ["EUR"],
        value: 900,
        unit: "EUR",
        unit_group: "currency:EUR",
      }),
      row({
        ciks: ["6"],
        name: "MissingCo",
        symbols: ["MIS"],
        value: null,
        missing_because: "not_reported",
      }),
    ];

    const prior: ScreenRow[] = [
      row({
        ciks: ["1"],
        name: "Alpha",
        value: 200,
        period_start: "2024-01-01",
        period_end: "2024-12-31",
      }),
      row({
        ciks: ["2"],
        name: "Beta",
        value: 100,
        period_start: "2023-06-01",
        period_end: "2024-05-31",
      }),
      row({
        ciks: ["3"],
        name: "Gamma",
        value: -50,
        period_start: "2024-01-01",
        period_end: "2024-12-31",
      }),
      row({
        ciks: ["4"],
        name: "Delta",
        value: 100,
        period_start: "2024-07-01",
        period_end: "2024-12-31",
      }), // ~183 days vs 364
    ];

    const byChange = screenOf({
      current,
      prior,
      rankBy: "change",
      order: "desc",
      top: 10,
    });

    expect(byChange.unit).toBe("USD");
    expect(byChange.read).toBe(6);
    expect(byChange.with_value).toBe(5);
    expect(byChange.in_unit).toBe(4);
    expect(byChange.eligible).toBe(2);
    expect(byChange.ranked.map((r) => r.name)).toEqual(["Beta", "Alpha"]);
    expect(byChange.ranked[0]).toMatchObject({
      symbol: "BET +1",
      off_calendar: true,
      derived: "summed_quarters",
      change_pct: 100,
    });
    expect(byChange.ranked[1]?.change_pct).toBe(50);
    expect(byChange.off_calendar).toBe(1);
    expect(byChange.derived).toBe(1);
    expect(byChange.other_units).toEqual([{ unit: "EUR", companies: 1, examples: ["EuroCo"] }]);
    expect(byChange.without_value).toEqual([{ reason: "not_reported", companies: 1 }]);
    expect(byChange.not_eligible).toEqual(
      expect.arrayContaining([
        { reason: "prior year not positive", companies: 1 },
        { reason: "the two years are not of the same length", companies: 1 },
      ]),
    );
  });

  it("supports ranking by value ascending and instant balance-sheet comparisons", () => {
    const current = [
      row({ ciks: ["10"], name: "B", value: 500, period_start: null, period_end: "2025-12-31" }),
      row({ ciks: ["11"], name: "A", value: 100, period_start: null, period_end: "2025-12-31" }),
    ];
    const prior = [
      row({ ciks: ["10"], name: "B", value: 400, period_start: null, period_end: "2024-12-31" }),
      row({ ciks: ["11"], name: "A", value: 80, period_start: null, period_end: "2024-12-31" }),
    ];

    const res = screenOf({ current, prior, rankBy: "value", order: "asc", top: 1 });
    expect(res.ranked).toHaveLength(1);
    expect(res.ranked[0]?.name).toBe("A");
    expect(res.ranked[0]?.change_pct).toBe(25);
  });
});
