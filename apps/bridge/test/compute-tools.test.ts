import { describe, expect, it } from "vitest";
import {
  QUANT_TOOL_DEFINITIONS,
  QUANT_TOOL_NAMES,
  executeQuantTool,
  isQuantToolName,
} from "../src/mcp/compute-tools.js";
import { INDICATORS, PORTFOLIO } from "../src/mcp/compute/limits.js";
import type { ReferenceSource } from "../src/mcp/references.js";

function makeDates(count: number, startIso = "2025-01-01"): string[] {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
}

function makeOscillatingCloses(count: number, base = 100, drift = 0.35, phase = 0): number[] {
  return Array.from({ length: count }, (_, i) =>
    Number((base + i * drift + Math.sin(i * 0.5 + phase) * 4).toFixed(4)),
  );
}

function createMockSource(records: Record<string, unknown>): ReferenceSource {
  return {
    payload(id: string) {
      if (Object.hasOwn(records, id)) {
        return { payload: records[id] };
      }
      return undefined;
    },
  };
}

describe("quant_* compute-tools registry & definitions", () => {
  it("registers all 9 quant_* tools with valid MCP JSON Schemas", () => {
    expect(QUANT_TOOL_NAMES).toEqual([
      "quant_dcf",
      "quant_risk",
      "quant_series",
      "quant_correlation",
      "quant_calc",
      "quant_indicators",
      "quant_portfolio_risk",
      "quant_optimize_portfolio",
      "quant_screen",
    ]);
    expect(QUANT_TOOL_DEFINITIONS).toHaveLength(9);

    const names = QUANT_TOOL_DEFINITIONS.map((def) => def.name);
    expect(names).toEqual([...QUANT_TOOL_NAMES]);

    for (const def of QUANT_TOOL_DEFINITIONS) {
      expect(isQuantToolName(def.name)).toBe(true);
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.inputSchema.type).toBe("object");
      expect(typeof def.inputSchema.properties).toBe("object");
      expect(Object.keys(def.inputSchema.properties).length).toBeGreaterThan(0);
    }

    expect(isQuantToolName("quant_unknown")).toBe(false);
    expect(isQuantToolName("yahoo_quote")).toBe(false);
  });
});

describe("quant_* compute-tools execution & Pre-validation resolveReferences", () => {
  const dates = makeDates(80);
  const aaplCloses = makeOscillatingCloses(80, 180, 0.4, 0);
  const msftCloses = makeOscillatingCloses(80, 400, 0.25, 1.2);
  const spyCloses = makeOscillatingCloses(80, 500, 0.2, 0.5);

  const source = createMockSource({
    ev_11111111: {
      ticker: "AAPL",
      dates,
      closes: aaplCloses,
      highs: aaplCloses.map((c) => c + 2),
      lows: aaplCloses.map((c) => c - 2),
      perYear: 252,
    },
    ev_22222222: {
      ticker: "MSFT",
      dates,
      closes: msftCloses,
      perYear: 252,
    },
    ev_33333333: {
      ticker: "SPY",
      dates,
      closes: spyCloses,
      perYear: 252,
    },
    ev_44444444: {
      baseFcf: 1000,
      netDebt: -200,
      shares: 100,
      marketCap: 15000,
    },
    ev_55555555: {
      rows: [
        {
          ciks: ["0000320193"],
          name: "Apple Inc.",
          symbols: ["AAPL"],
          value: 391000,
          unit: "USD",
          unit_group: "currency:USD",
          period_start: "2024-10-01",
          period_end: "2025-09-30",
        },
        {
          ciks: ["0000789019"],
          name: "Microsoft Corp.",
          symbols: ["MSFT"],
          value: 245000,
          unit: "USD",
          unit_group: "currency:USD",
          period_start: "2024-07-01",
          period_end: "2025-06-30",
        },
      ],
      priorRows: [
        {
          ciks: ["0000320193"],
          name: "Apple Inc.",
          symbols: ["AAPL"],
          value: 380000,
          unit: "USD",
          unit_group: "currency:USD",
          period_start: "2023-10-01",
          period_end: "2024-09-30",
        },
        {
          ciks: ["0000789019"],
          name: "Microsoft Corp.",
          symbols: ["MSFT"],
          value: 210000,
          unit: "USD",
          unit_group: "currency:USD",
          period_start: "2023-07-01",
          period_end: "2024-06-30",
        },
      ],
    },
    ev_bad00001: {
      badValues: [100, Number.POSITIVE_INFINITY, 102],
      badScalar: Number.NaN,
    },
  });

  it("executes quant_dcf (dcf + wacc) with Pre-validation reference injection", async () => {
    const dcfRes = await executeQuantTool(
      "quant_dcf",
      {
        base: { ref: "ev_44444444", path: "baseFcf" },
        stages: [{ years: 3, growth_pct: 8 }],
        terminal_growth_pct: 2.5,
        discount_pct: 9,
        net_debt: { ref: "ev_44444444", path: "netDebt" },
        shares: { ref: "ev_44444444", path: "shares" },
        market_cap: { ref: "ev_44444444", path: "marketCap" },
      },
      source,
    );
    expect(dcfRes.ok).toBe(true);
    if (!dcfRes.ok) return;
    expect(dcfRes.source).toBe("quant:dcf");
    expect(dcfRes.inputEvidenceIds).toEqual(["ev_44444444"]);
    expect(typeof dcfRes.computed.equity_value).toBe("number");
    expect(typeof dcfRes.computed.per_share).toBe("number");

    const waccRes = await executeQuantTool(
      "quant_dcf",
      {
        mode: "wacc",
        risk_free_pct: 4.2,
        beta: 1.1,
        equity_risk_premium_pct: 5,
        cost_of_debt_pct: 4.5,
        tax_rate_pct: 20,
        equity_value: 900,
        debt_value: 100,
      },
      source,
    );
    expect(waccRes.ok).toBe(true);
    if (!waccRes.ok) return;
    expect(waccRes.source).toBe("quant:wacc");
    expect(typeof waccRes.computed.wacc_pct).toBe("number");
  });

  it("DCF-03: exposes validated DCF input parameters in executeQuantDcf computed payload", async () => {
    const stages = [
      { years: 3, growth_pct: 8 },
      { years: 2, growth_pct: 5 },
    ];
    const execution = await executeQuantTool(
      "quant_dcf",
      {
        base: 1000,
        stages,
        discount_pct: 9.5,
        terminal_growth_pct: 2.5,
        net_debt: -200,
        shares: 100,
        market_cap: 15000,
        mid_year: true,
      },
      source,
    );
    expect(execution.ok).toBe(true);
    if (!execution.ok) return;
    expect(execution.source).toBe("quant:dcf");
    expect(execution.computed).toMatchObject({
      base: 1000,
      stages,
      discount_pct: 9.5,
      terminal_growth_pct: 2.5,
      net_debt: -200,
      shares: 100,
      market_cap: 15000,
      mid_year: true,
    });

    const defaultMidYear = await executeQuantTool(
      "quant_dcf",
      {
        flows: [100, 110, 121],
        discount_pct: 10,
        terminal_growth_pct: 3,
        net_debt: 200,
      },
      source,
    );
    expect(defaultMidYear.ok).toBe(true);
    if (!defaultMidYear.ok) return;
    expect(defaultMidYear.computed.mid_year).toBe(false);
    expect(defaultMidYear.computed).not.toHaveProperty("shares");
    expect(defaultMidYear.computed).not.toHaveProperty("market_cap");
    expect(defaultMidYear.computed).not.toHaveProperty("base");
    expect(defaultMidYear.computed).not.toHaveProperty("stages");
  });

  it("executes quant_risk (single + benchmark relative) with references", async () => {
    const single = await executeQuantTool(
      "quant_risk",
      {
        label: "AAPL",
        dates: { ref: "ev_11111111", path: "dates" },
        closes: { ref: "ev_11111111", path: "closes" },
      },
      source,
    );
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(single.source).toBe("quant:risk");
    expect(single.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(single.riskPriceHistoryEvidenceId).toBe("ev_11111111");
    expect(single.computed.returns).toBe(79);

    const relative = await executeQuantTool(
      "quant_risk",
      {
        asset: { ref: "ev_11111111", label: "AAPL" },
        benchmark: { ref: "ev_33333333", label: "SPY" },
        riskFreePct: 2,
      },
      source,
    );
    expect(relative.ok).toBe(true);
    if (!relative.ok) return;
    expect(relative.source).toBe("quant:relative");
    expect(relative.inputEvidenceIds).toEqual(["ev_11111111", "ev_33333333"]);
    expect(typeof relative.computed.beta).toBe("number");
  });

  it("records risk price provenance only for the effective paired history columns", async () => {
    const datesRef = { ref: "ev_11111111", path: "dates[-4:]" };
    const closesRef = { ref: "ev_11111111", path: "closes[-4:]" };
    const prices = [100, 90, 85, 95];
    const cases = [
      { args: { dates: datesRef, prices }, expected: undefined },
      { args: { dates: datesRef, closes: closesRef, prices }, expected: undefined },
      {
        args: { series: { dates: datesRef, closes: closesRef, values: prices } },
        expected: undefined,
      },
      {
        args: { dates: datesRef, prices: { ref: "ev_22222222", path: "closes[-4:]" } },
        expected: undefined,
      },
      {
        args: { dates: datesRef, prices: { ref: "ev_11111111", path: "closes[:4]" } },
        expected: undefined,
      },
      { args: { dates: datesRef, prices: closesRef }, expected: "ev_11111111" },
      { args: { series: { ref: "ev_11111111", label: "AAPL" } }, expected: "ev_11111111" },
    ];
    for (const { args, expected } of cases) {
      const result = await executeQuantTool("quant_risk", args, source);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      expect(result.riskPriceHistoryEvidenceId).toBe(expected);
      if (args.dates === datesRef) expect(result.inputEvidenceIds).toContain("ev_11111111");
    }
  });

  it("executes quant_series (simple_returns, align, both) with slice references", async () => {
    const simple = await executeQuantTool(
      "quant_series",
      {
        operation: "simple_returns",
        values: { ref: "ev_11111111", path: "closes[-6:]" },
      },
      source,
    );
    expect(simple.ok).toBe(true);
    if (!simple.ok) return;
    expect(simple.computed.count).toBe(5);

    const both = await executeQuantTool(
      "quant_series",
      {
        operation: "both",
        series: [
          { ref: "ev_11111111", label: "AAPL" },
          { ref: "ev_22222222", label: "MSFT" },
        ],
      },
      source,
    );
    expect(both.ok).toBe(true);
    if (!both.ok) return;
    expect(both.computed.labels).toEqual(["AAPL", "MSFT"]);
    expect(Array.isArray(both.computed.returns)).toBe(true);
  });

  it("executes quant_correlation for returns and levels with references", async () => {
    const corrReturns = await executeQuantTool(
      "quant_correlation",
      {
        series: [
          { ref: "ev_11111111", label: "AAPL" },
          { ref: "ev_22222222", label: "MSFT" },
          { ref: "ev_33333333", label: "SPY" },
        ],
        of: "returns",
      },
      source,
    );
    expect(corrReturns.ok).toBe(true);
    if (!corrReturns.ok) return;
    expect(corrReturns.source).toBe("quant:correlation");
    expect(corrReturns.inputEvidenceIds).toEqual(["ev_11111111", "ev_22222222", "ev_33333333"]);
    expect(corrReturns.computed.of).toBe("returns");
    expect(corrReturns.computed.labels).toEqual(["AAPL", "MSFT", "SPY"]);
    const matrix = corrReturns.computed.matrix as (number | null)[][];
    expect(matrix[0]?.[0]).toBeCloseTo(1, 10);

    const corrLevels = await executeQuantTool(
      "quant_correlation",
      {
        series: [
          { label: "X", values: [1, 2, 3, 4] },
          { label: "Y", values: [10, 20, 30, 40] },
        ],
        of: "levels",
      },
      source,
    );
    expect(corrLevels.ok).toBe(true);
    if (!corrLevels.ok) return;
    expect((corrLevels.computed.matrix as number[][])[0]?.[1]).toBeCloseTo(1, 10);
  });

  it("executes quant_calc with nested $ev ref injection into vars (Pre-validation proof)", async () => {
    const res = await executeQuantTool(
      "quant_calc",
      {
        expression: "round(pct_change(closes[0], closes[-1]) + mean(last5) * 0, 2)",
        vars: {
          closes: { ref: "ev_11111111", path: "closes[-10:]" },
          last5: { ref: "ev_11111111", path: "closes[-5:]" },
        },
      },
      source,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.source).toBe("quant:calc");
    expect(res.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(typeof res.computed.value).toBe("number");
  });

  it("executes quant_indicators with full bars ref and flat fields", async () => {
    const res = await executeQuantTool(
      "quant_indicators",
      {
        bars: { ref: "ev_11111111" },
        indicators: [
          { name: "sma", periods: [10, 20] },
          { name: "rsi", periods: [14] },
          { name: "atr", periods: [14] },
        ],
        window: 20,
      },
      source,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.source).toBe("quant:indicators");
    expect(res.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(res.computed.ticker).toBe("AAPL");
    expect(res.computed.bars).toBe(80);
    expect(Array.isArray(res.computed.results)).toBe(true);
    expect((res.computed.results as unknown[]).length).toBe(3);

    // Close-only indicators work when highs/lows are omitted
    const closeOnly = await executeQuantTool(
      "quant_indicators",
      {
        dates: { ref: "ev_22222222", path: "dates" },
        closes: { ref: "ev_22222222", path: "closes" },
        indicators: [{ name: "ema", periods: [12] }],
      },
      source,
    );
    expect(closeOnly.ok).toBe(true);
  });

  it("executes quant_portfolio_risk with holdings and benchmark references", async () => {
    const res = await executeQuantTool(
      "quant_portfolio_risk",
      {
        holdings: [
          { series: { ref: "ev_11111111", label: "AAPL" }, weight: 60 },
          { series: { ref: "ev_22222222", label: "MSFT" }, weight: 40 },
        ],
        riskFreePct: 2,
        benchmark: { ref: "ev_33333333", label: "SPY" },
      },
      source,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.source).toBe("quant:portfolio");
    expect(res.inputEvidenceIds).toEqual(["ev_11111111", "ev_22222222", "ev_33333333"]);
    const holdings = res.computed.holdings as Array<{ weight: number }>;
    expect(holdings.map((h) => h.weight)).toEqual([0.6, 0.4]);
    expect(res.computed.benchmark).not.toBeNull();
  });

  it("executes quant_optimize_portfolio across min_variance, max_sharpe, risk_parity, and frontier", async () => {
    const minVar = await executeQuantTool(
      "quant_optimize_portfolio",
      {
        series: [
          { ref: "ev_11111111", label: "AAPL" },
          { ref: "ev_22222222", label: "MSFT" },
          { ref: "ev_33333333", label: "SPY" },
        ],
        method: "min_variance",
        maxWeight: 0.6,
      },
      source,
    );
    expect(minVar.ok).toBe(true);
    if (!minVar.ok) return;
    expect(minVar.source).toBe("quant:optimize");
    expect(minVar.computed.method).toBe("min_variance");

    const frontierRes = await executeQuantTool(
      "quant_optimize_portfolio",
      {
        series: [
          { ref: "ev_11111111", label: "AAPL" },
          { ref: "ev_22222222", label: "MSFT" },
          { ref: "ev_33333333", label: "SPY" },
        ],
        method: "frontier",
        points: 4,
      },
      source,
    );
    expect(frontierRes.ok).toBe(true);
    if (!frontierRes.ok) return;
    expect(frontierRes.computed.method).toBe("frontier");
    expect((frontierRes.computed.frontier as unknown[]).length).toBe(4);

    const rpRes = await executeQuantTool(
      "quant_optimize_portfolio",
      {
        series: [
          { ref: "ev_11111111", label: "AAPL" },
          { ref: "ev_22222222", label: "MSFT" },
        ],
        method: "risk_parity",
      },
      source,
    );
    expect(rpRes.ok).toBe(true);
  });

  it("executes quant_screen with rows/priorRows references and change_pct ranking", async () => {
    const res = await executeQuantTool(
      "quant_screen",
      {
        rows: { ref: "ev_55555555", path: "rows" },
        priorRows: { ref: "ev_55555555", path: "priorRows" },
        rankBy: "change_pct",
        order: "desc",
        limit: 5,
      },
      source,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.source).toBe("quant:screen");
    expect(res.inputEvidenceIds).toEqual(["ev_55555555"]);
    const ranked = res.computed.ranked as Array<{ symbol: string; change_pct: number }>;
    expect(ranked[0]?.symbol).toBe("MSFT");
    expect(ranked[0]?.change_pct).toBeGreaterThan(ranked[1]?.change_pct ?? 0);
  });

  it("propagates structured ReferenceResolutionError codes and enforces post-resolution validation", async () => {
    const missing = await executeQuantTool(
      "quant_calc",
      {
        expression: "mean(x)",
        vars: { x: { ref: "ev_99999999", path: "closes" } },
      },
      source,
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("EVIDENCE_NOT_FOUND");
      expect(missing.evidenceId).toBe("ev_99999999");
    }

    const badId = await executeQuantTool(
      "quant_calc",
      {
        expression: "mean(x)",
        vars: { x: { ref: "bad_id", path: "closes" } },
      },
      source,
    );
    expect(badId.ok).toBe(false);
    if (!badId.ok) {
      expect(badId.code).toBe("INVALID_EVIDENCE_ID");
    }

    // Post-resolution validation rejects Infinity/NaN resolved from evidence
    const badResolvedArr = await executeQuantTool(
      "quant_calc",
      {
        expression: "mean(x)",
        vars: { x: { ref: "ev_bad00001", path: "badValues" } },
      },
      source,
    );
    expect(badResolvedArr.ok).toBe(false);
    if (!badResolvedArr.ok) {
      expect(badResolvedArr.code).toBe("INVALID_ARGUMENTS");
      expect(badResolvedArr.error).toContain("finite number");
    }

    const badResolvedScalar = await executeQuantTool(
      "quant_calc",
      {
        expression: "x + 1",
        vars: { x: { ref: "ev_bad00001", path: "badScalar" } },
      },
      source,
    );
    expect(badResolvedScalar.ok).toBe(false);
    if (!badResolvedScalar.ok) {
      expect(badResolvedScalar.code).toBe("INVALID_ARGUMENTS");
    }
  });
});

describe("quant_* security hardening & invalid input rejection", () => {
  const dates = makeDates(30);
  const closes = makeOscillatingCloses(30);
  const source = createMockSource({});

  it("rejects quant_indicators periods <= 0, non-integers, or > INDICATORS.maxPeriod", async () => {
    const invalidCases = [
      [{ name: "sma", periods: [0] }],
      [{ name: "sma", periods: [-14] }],
      [{ name: "rsi", periods: [14.5] }],
      [{ name: "sma", periods: [INDICATORS.maxPeriod + 1] }],
      [{ name: "sma", periods: [] }],
      [{ name: "sma", periods: [Number.POSITIVE_INFINITY] }],
    ];

    for (const indicators of invalidCases) {
      const res = await executeQuantTool("quant_indicators", { dates, closes, indicators }, source);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("INVALID_ARGUMENTS");
      }
    }

    // Exceeding INDICATORS.perCall
    const tooMany = await executeQuantTool(
      "quant_indicators",
      {
        dates,
        closes,
        indicators: Array.from({ length: INDICATORS.perCall + 1 }, () => ({
          name: "sma",
          periods: [5],
        })),
      },
      source,
    );
    expect(tooMany.ok).toBe(false);

    // Invalid window <= 0
    const badWindow = await executeQuantTool(
      "quant_indicators",
      {
        dates,
        closes,
        indicators: [{ name: "sma", periods: [5] }],
        window: 0,
      },
      source,
    );
    expect(badWindow.ok).toBe(false);

    // All indicators failing (insufficient bars for SMA 200) -> COMPUTE_ERROR
    const insufficient = await executeQuantTool(
      "quant_indicators",
      {
        dates,
        closes,
        indicators: [{ name: "sma", periods: [200] }],
      },
      source,
    );
    expect(insufficient.ok).toBe(false);
    if (!insufficient.ok) {
      expect(insufficient.code).toBe("COMPUTE_ERROR");
    }
  });

  it("rejects Infinity/NaN weights in quant_portfolio_risk and invalid caps in quant_optimize_portfolio", async () => {
    const seriesA = { label: "A", dates, values: closes, perYear: 252 };
    const seriesB = { label: "B", dates, values: closes.map((c) => c * 1.1), perYear: 252 };

    for (const badWeight of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
      const res = await executeQuantTool(
        "quant_portfolio_risk",
        {
          holdings: [
            { series: seriesA, weight: badWeight },
            { series: seriesB, weight: 0.5 },
          ],
        },
        source,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("INVALID_ARGUMENTS");
        expect(res.error).toContain("finite number");
      }
    }

    const tooManyHoldings = await executeQuantTool(
      "quant_portfolio_risk",
      {
        holdings: Array.from({ length: PORTFOLIO.holdings + 1 }, () => ({
          series: seriesA,
          weight: 1,
        })),
      },
      source,
    );
    expect(tooManyHoldings.ok).toBe(false);

    const badCap = await executeQuantTool(
      "quant_optimize_portfolio",
      {
        series: [seriesA, seriesB],
        method: "min_variance",
        maxWeight: Number.POSITIVE_INFINITY,
      },
      source,
    );
    expect(badCap.ok).toBe(false);

    const badPoints = await executeQuantTool(
      "quant_optimize_portfolio",
      {
        series: [seriesA, seriesB],
        method: "frontier",
        points: PORTFOLIO.frontierPoints + 1,
      },
      source,
    );
    expect(badPoints.ok).toBe(false);
  });

  it("rejects Infinity/NaN in quant_calc vars, forbidden var names, and prototype-chain expressions", async () => {
    for (const badVal of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
      const scalarRes = await executeQuantTool(
        "quant_calc",
        { expression: "x + 1", vars: { x: badVal } },
        source,
      );
      expect(scalarRes.ok).toBe(false);
      if (!scalarRes.ok) expect(scalarRes.code).toBe("INVALID_ARGUMENTS");

      const arrRes = await executeQuantTool(
        "quant_calc",
        { expression: "mean(xs)", vars: { xs: [1, badVal, 3] } },
        source,
      );
      expect(arrRes.ok).toBe(false);
      if (!arrRes.ok) expect(arrRes.code).toBe("INVALID_ARGUMENTS");
    }

    // Prototype chain expression attacks must be rejected cleanly
    const maliciousExpressions = [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
      "constructor('return 1')()",
      "process.exit(1)",
      "1 + 2; 3",
      "1 / 0",
    ];
    for (const expr of maliciousExpressions) {
      const res = await executeQuantTool(
        "quant_calc",
        { expression: expr, vars: { a: 1 } },
        source,
      );
      expect(res.ok, `Expected rejection for "${expr}"`).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("COMPUTE_ERROR");
      }
    }

    // Forbidden var keys
    for (const forbiddenKey of ["constructor", "prototype"]) {
      const forbiddenRes = await executeQuantTool(
        "quant_calc",
        { expression: "1 + 1", vars: { [forbiddenKey]: 1 } },
        source,
      );
      expect(forbiddenRes.ok).toBe(false);
      if (!forbiddenRes.ok) {
        expect(forbiddenRes.code).toBe("INVALID_REFERENCE");
      }
    }

    // Legitimate variable named "error" must work without colliding with internal error wrappers
    const errorVarRes = await executeQuantTool(
      "quant_calc",
      { expression: "error * 100", vars: { error: 0.05 } },
      source,
    );
    expect(errorVarRes.ok).toBe(true);
    if (errorVarRes.ok) {
      expect(errorVarRes.computed.value).toBe(5);
    }
  });

  it("rejects invalid quant_correlation, quant_screen, and unknown quant tool calls", async () => {
    const oneSeries = await executeQuantTool(
      "quant_correlation",
      { series: [{ label: "A", values: [1, 2, 3, 4] }] },
      source,
    );
    expect(oneSeries.ok).toBe(false);

    const emptyScreen = await executeQuantTool("quant_screen", { rows: [] }, source);
    expect(emptyScreen.ok).toBe(false);

    const badScreenVal = await executeQuantTool(
      "quant_screen",
      { rows: [{ value: Number.POSITIVE_INFINITY }] },
      source,
    );
    expect(badScreenVal.ok).toBe(false);

    const unknownTool = await executeQuantTool("quant_nonexistent", {}, source);
    expect(unknownTool.ok).toBe(false);
    if (!unknownTool.ok) {
      expect(unknownTool.code).toBe("UNKNOWN_TOOL");
    }
  });
});

describe("P6-T1.2: quant_* smart evidenceId/shorthand autofill & AGENTS §1.7 guards", () => {
  const dates = makeDates(80);
  const aaplCloses = makeOscillatingCloses(80, 180, 0.4, 0);
  const spyCloses = makeOscillatingCloses(80, 500, 0.2, 0.5);
  const msftCloses = makeOscillatingCloses(80, 400, 0.25, 1.2);

  const mockSource = createMockSource({
    ev_11111111: {
      ticker: "AAPL",
      dates,
      closes: aaplCloses,
      highs: aaplCloses.map((c) => c + 2),
      lows: aaplCloses.map((c) => c - 2),
      perYear: 252,
    },
    ev_22222222: {
      ticker: "MSFT",
      dates,
      closes: msftCloses,
      perYear: 252,
    },
    ev_33333333: {
      ticker: "SPY",
      dates,
      closes: spyCloses,
      perYear: 252,
    },
  });

  function makeYahooHistoryPayload(
    ticker: string,
    closes: number[],
    opts: {
      marketSymbolKnown?: boolean;
      marketTimeKnown?: boolean;
      exchangeTimezone?: string | null;
      nullIndex?: number;
    } = {},
  ) {
    const adjustedCloses: (number | null)[] = closes.map((c, i) =>
      opts.nullIndex === i ? null : Number((c * 0.95).toFixed(4)),
    );
    return {
      ticker,
      marketSymbolKnown: opts.marketSymbolKnown ?? true,
      marketTimeKnown: opts.marketTimeKnown ?? true,
      range: "1y",
      interval: "1d",
      currency: "USD",
      dates,
      closes,
      opens: closes,
      highs: closes.map((c) => c + 2),
      lows: closes.map((c) => c - 2),
      volumes: closes.map(() => 1_000_000),
      perYear: 252,
      priceBasis: "provider_close",
      exchangeTimezone:
        opts.exchangeTimezone === undefined ? "America/New_York" : opts.exchangeTimezone,
      marketDate: dates.at(-1),
      instrumentType: "EQUITY",
      status: dates.map(() => "final"),
      adjusted: {
        ticker,
        currency: "USD",
        interval: "1d",
        perYear: 252,
        priceBasis: "split_dividend_adjusted",
        exchangeTimezone:
          opts.exchangeTimezone === undefined ? "America/New_York" : opts.exchangeTimezone,
        marketDate: dates.at(-1),
        instrumentType: "EQUITY",
        dates,
        closes: adjustedCloses,
        opens: adjustedCloses,
        highs: adjustedCloses.map((c) => (c == null ? null : c + 2)),
        lows: adjustedCloses.map((c) => (c == null ? null : c - 2)),
        status: dates.map(() => "final"),
        coverage: {
          complete: null,
          missingAdjustedDates: [],
          excludedDates: [],
          missingObservationDates: [],
          possibleGapDates: [],
        },
      },
    };
  }

  const yahooSource: ReferenceSource = {
    payload(id: string) {
      const records: Record<string, unknown> = {
        ev_aa000001: makeYahooHistoryPayload("AAPL", aaplCloses),
        ev_bb000002: makeYahooHistoryPayload("SPY", spyCloses),
        ev_cc000003: makeYahooHistoryPayload("BADTZ", aaplCloses, { exchangeTimezone: null }),
        ev_dd000004: makeYahooHistoryPayload("BADSYM", aaplCloses, { marketSymbolKnown: false }),
        ev_ee000005: makeYahooHistoryPayload("GAP", aaplCloses, { nullIndex: 10 }),
      };
      if (Object.hasOwn(records, id)) {
        return { kind: "data", source: "yahoo:price_history", payload: records[id] };
      }
      return undefined;
    },
  };

  it("documents evidenceId and benchmarkEvidenceId in quant_risk and quant_indicators tool schemas", () => {
    const riskDef = QUANT_TOOL_DEFINITIONS.find((def) => def.name === "quant_risk");
    const indicatorsDef = QUANT_TOOL_DEFINITIONS.find((def) => def.name === "quant_indicators");

    expect(riskDef?.description).toContain("evidenceId");
    expect(riskDef?.description).toContain("benchmarkEvidenceId");
    expect(riskDef?.inputSchema.properties).toHaveProperty("evidenceId");
    expect(riskDef?.inputSchema.properties).toHaveProperty("priceHistoryEvidenceId");
    expect(riskDef?.inputSchema.properties).toHaveProperty("benchmarkEvidenceId");

    expect(indicatorsDef?.description).toContain("evidenceId");
    expect(indicatorsDef?.inputSchema.properties).toHaveProperty("evidenceId");
    expect(indicatorsDef?.inputSchema.properties).toHaveProperty("priceHistoryEvidenceId");
  });

  it("executes quant_risk with top-level evidenceId, priceHistoryEvidenceId, benchmarkEvidenceId, and prices ref/string shorthands", async () => {
    const single = await executeQuantTool("quant_risk", { evidenceId: "ev_11111111" }, mockSource);
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(single.source).toBe("quant:risk");
    expect(single.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(single.riskPriceHistoryEvidenceId).toBe("ev_11111111");
    expect(single.computed.returns).toBe(79);

    const aliasSingle = await executeQuantTool(
      "quant_risk",
      { priceHistoryEvidenceId: "ev_11111111", label: "Apple" },
      mockSource,
    );
    expect(aliasSingle.ok).toBe(true);
    if (!aliasSingle.ok) return;
    expect(aliasSingle.title).toBe("Risk Metrics (Apple)");
    expect(aliasSingle.inputEvidenceIds).toEqual(["ev_11111111"]);

    const pricesRef = await executeQuantTool(
      "quant_risk",
      { prices: { ref: "ev_11111111" } },
      mockSource,
    );
    expect(pricesRef.ok).toBe(true);
    if (!pricesRef.ok) return;
    expect(pricesRef.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(pricesRef.riskPriceHistoryEvidenceId).toBe("ev_11111111");

    const pricesString = await executeQuantTool(
      "quant_risk",
      { prices: "ev_11111111" },
      mockSource,
    );
    expect(pricesString.ok).toBe(true);
    if (!pricesString.ok) return;
    expect(pricesString.inputEvidenceIds).toEqual(["ev_11111111"]);

    const relativeById = await executeQuantTool(
      "quant_risk",
      { evidenceId: "ev_11111111", benchmarkEvidenceId: "ev_33333333", riskFreePct: 2 },
      mockSource,
    );
    expect(relativeById.ok).toBe(true);
    if (!relativeById.ok) return;
    expect(relativeById.source).toBe("quant:relative");
    expect(relativeById.inputEvidenceIds).toEqual(["ev_11111111", "ev_33333333"]);
    expect(typeof relativeById.computed.beta).toBe("number");

    const relativeByMixed = await executeQuantTool(
      "quant_risk",
      { prices: { ref: "ev_11111111" }, benchmark: "ev_33333333" },
      mockSource,
    );
    expect(relativeByMixed.ok).toBe(true);
    if (!relativeByMixed.ok) return;
    expect(relativeByMixed.source).toBe("quant:relative");
    expect(relativeByMixed.inputEvidenceIds).toHaveLength(2);
    expect(relativeByMixed.inputEvidenceIds).toEqual(
      expect.arrayContaining(["ev_11111111", "ev_33333333"]),
    );
  });

  it("executes quant_indicators and quant_series with evidenceId and shorthand refs", async () => {
    const indById = await executeQuantTool(
      "quant_indicators",
      {
        evidenceId: "ev_11111111",
        indicators: [
          { name: "sma", periods: [10] },
          { name: "rsi", periods: [14] },
          { name: "atr", periods: [14] },
        ],
      },
      mockSource,
    );
    expect(indById.ok).toBe(true);
    if (!indById.ok) return;
    expect(indById.source).toBe("quant:indicators");
    expect(indById.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(indById.computed.ticker).toBe("AAPL");
    expect(indById.computed.bars).toBe(80);

    const indByClosesRef = await executeQuantTool(
      "quant_indicators",
      {
        closes: { ref: "ev_11111111" },
        indicators: [{ name: "ema", periods: [12] }],
      },
      mockSource,
    );
    expect(indByClosesRef.ok).toBe(true);
    if (!indByClosesRef.ok) return;
    expect(indByClosesRef.inputEvidenceIds).toEqual(["ev_11111111"]);

    const seriesReturns = await executeQuantTool(
      "quant_series",
      { evidenceId: "ev_11111111" },
      mockSource,
    );
    expect(seriesReturns.ok).toBe(true);
    if (!seriesReturns.ok) return;
    expect(seriesReturns.inputEvidenceIds).toEqual(["ev_11111111"]);
    expect(seriesReturns.computed.count).toBe(79);

    const seriesAlign = await executeQuantTool(
      "quant_series",
      { operation: "both", series: ["ev_11111111", "ev_22222222"] },
      mockSource,
    );
    expect(seriesAlign.ok).toBe(true);
    if (!seriesAlign.ok) return;
    expect(seriesAlign.inputEvidenceIds).toEqual(["ev_11111111", "ev_22222222"]);
    expect(seriesAlign.computed.labels).toEqual(["AAPL", "MSFT"]);
  });

  it("extracts adjusted series from yahoo:price_history while preserving AGENTS §1.7 guards", async () => {
    const yahooRisk = await executeQuantTool(
      "quant_risk",
      { evidenceId: "ev_aa000001" },
      yahooSource,
    );
    expect(yahooRisk.ok).toBe(true);
    if (!yahooRisk.ok) return;
    expect(yahooRisk.inputEvidenceIds).toEqual(["ev_aa000001"]);
    expect(yahooRisk.riskPriceHistoryEvidenceId).toBe("ev_aa000001");
    expect(yahooRisk.computed.priceInputs).toMatchObject([
      { evidenceId: "ev_aa000001", priceBasis: "split_dividend_adjusted", currency: "USD" },
    ]);

    const yahooRel = await executeQuantTool(
      "quant_risk",
      { prices: { ref: "ev_aa000001" }, benchmarkEvidenceId: "ev_bb000002" },
      yahooSource,
    );
    expect(yahooRel.ok).toBe(true);
    if (!yahooRel.ok) return;
    expect(yahooRel.inputEvidenceIds).toEqual(["ev_aa000001", "ev_bb000002"]);

    const yahooInd = await executeQuantTool(
      "quant_indicators",
      {
        evidenceId: "ev_aa000001",
        indicators: [{ name: "rsi", periods: [14] }],
      },
      yahooSource,
    );
    expect(yahooInd.ok).toBe(true);
    if (!yahooInd.ok) return;
    expect(yahooInd.inputEvidenceIds).toEqual(["ev_aa000001"]);
    expect(yahooInd.computed.priceInputs).toMatchObject([
      { evidenceId: "ev_aa000001", priceBasis: "split_dividend_adjusted" },
    ]);

    // AGENTS §1.7 guards must NOT be bypassed for missing timezone, unconfirmed symbol, or adjusted nulls
    for (const badId of ["ev_cc000003", "ev_dd000004", "ev_ee000005"]) {
      const blockedRisk = await executeQuantTool("quant_risk", { evidenceId: badId }, yahooSource);
      expect(blockedRisk.ok).toBe(false);
      if (!blockedRisk.ok) expect(blockedRisk.code).toBe("INVALID_ARGUMENTS");

      const blockedInd = await executeQuantTool(
        "quant_indicators",
        { evidenceId: badId, indicators: [{ name: "rsi", periods: [14] }] },
        yahooSource,
      );
      expect(blockedInd.ok).toBe(false);
      if (!blockedInd.ok) expect(blockedInd.code).toBe("INVALID_ARGUMENTS");
    }
  });
});
