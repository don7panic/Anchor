import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dcfOf as sharedDcfOf, waccOf as sharedWaccOf } from "@anchor/shared";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { LEAST, relativeOf, riskOf } from "../src/mcp/compute/risk.js";
import { align, round, simpleReturns } from "../src/mcp/compute/series.js";
import { dcfOf, waccOf } from "../src/mcp/compute/valuation.js";

function makeDates(count: number, startIso = "2025-01-01"): string[] {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
}

describe("compute/series", () => {
  it("aligns dated series on shared sorted dates and skips null or non-finite values", () => {
    const res = align([
      {
        label: "A",
        dates: ["2025-01-03", "2025-01-01", "2025-01-02", "2025-01-04"],
        values: [103, 101, null, 104],
      },
      {
        label: "B",
        dates: ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04"],
        values: [201, 202, 203, Number.NaN],
      },
    ]);
    expect(res).toEqual({
      dates: ["2025-01-01", "2025-01-03"],
      columns: [
        [101, 103],
        [201, 203],
      ],
    });
  });

  it("aligns undated series by position and rejects mismatched or missing inputs", () => {
    expect(
      align([
        { label: "X", values: [1, 2, 3] },
        { label: "Y", values: [4, 5, 6] },
      ]),
    ).toEqual({
      columns: [
        [1, 2, 3],
        [4, 5, 6],
      ],
    });

    expect(align([{ label: "BadDateLen", dates: ["2025-01-01"], values: [1, 2] }])).toHaveProperty(
      "error",
    );

    expect(
      align([
        { label: "Dated", dates: ["2025-01-01"], values: [1] },
        { label: "Undated", values: [2] },
      ]),
    ).toHaveProperty("error");

    expect(
      align([
        { label: "Short", values: [1] },
        { label: "Long", values: [1, 2] },
      ]),
    ).toHaveProperty("error");

    expect(align([{ label: "Gap", values: [1, null] }])).toHaveProperty("error");
  });

  it("computes simple returns and rounds numbers", () => {
    const returns = simpleReturns([100, 110, 99]);
    expect(returns).toHaveLength(2);
    expect(returns[0]).toBeCloseTo(0.1, 10);
    expect(returns[1]).toBeCloseTo(-0.1, 10);
    expect(simpleReturns([100])).toEqual([]);
    expect(round(1.23456)).toBe(1.23);
    expect(round(1.23456, 4)).toBe(1.2346);
  });
});

describe("compute/valuation", () => {
  it("computes WACC and validates equity/debt boundaries", () => {
    const ok = waccOf({
      risk_free_pct: 4,
      beta: 1.2,
      equity_risk_premium_pct: 5,
      cost_of_debt_pct: 6,
      tax_rate_pct: 25,
      equity_value: 800,
      debt_value: 200,
    });
    expect(ok).toEqual({
      cost_of_equity_pct: 10,
      after_tax_cost_of_debt_pct: 4.5,
      equity_weight: 0.8,
      debt_weight: 0.2,
      wacc_pct: 8.9,
    });

    const zeroDebt = waccOf({
      risk_free_pct: 4,
      beta: 1,
      equity_risk_premium_pct: 5,
      cost_of_debt_pct: 5,
      tax_rate_pct: 20,
      equity_value: 100,
      debt_value: 0,
    });
    expect(zeroDebt).toEqual({
      cost_of_equity_pct: 9,
      after_tax_cost_of_debt_pct: 4,
      equity_weight: 1,
      debt_weight: 0,
      wacc_pct: 9,
    });

    expect(
      waccOf({
        risk_free_pct: 4,
        beta: 1,
        equity_risk_premium_pct: 5,
        cost_of_debt_pct: 5,
        tax_rate_pct: 20,
        equity_value: 0,
        debt_value: 100,
      }),
    ).toHaveProperty("error");

    expect(
      waccOf({
        risk_free_pct: 4,
        beta: 1,
        equity_risk_premium_pct: 5,
        cost_of_debt_pct: 5,
        tax_rate_pct: 20,
        equity_value: 100,
        debt_value: -1,
      }),
    ).toHaveProperty("error");
  });

  it("computes DCF from explicit flows, mid-year discounting, and sensitivity grid", () => {
    const res = dcfOf({
      flows: [100, 110, 121],
      terminal_growth_pct: 3,
      discount_pct: 10,
      net_debt: 200,
      shares: 100,
      market_cap: 1500,
      grid: {
        discount_pcts: [9, 10],
        growth_pcts: [2, 10],
      },
    });
    expect("error" in res).toBe(false);
    if ("error" in res) return;

    expect(res.flows).toHaveLength(3);
    // Year 1: 100 / 1.1 = 90.909... -> 91
    expect(res.flows[0]).toEqual({
      year: 1,
      flow: 100,
      discount_factor: 0.909091,
      present_value: 91,
    });
    // Terminal value = 121 * 1.03 / (0.10 - 0.03) = 1780.42857 -> 1780
    expect(res.terminal_value).toBe(1780);
    expect(res.present_value_of_flows).toBe(273);
    expect(res.present_value_of_terminal).toBe(1338);
    expect(res.enterprise_value).toBe(1610);
    expect(res.equity_value).toBe(1410);
    expect(res.per_share).toBe(14.1);
    expect(res.vs_market_cap_pct).toBe(-6);
    expect(res.terminal_share_pct).toBe(83.1);
    expect(res.notes.some((n) => n.includes("terminal value"))).toBe(true);
    // Grid cell (r=10, g=10) is invalid (g >= r) -> null
    expect(res.grid?.equity_values[1]?.[1]).toBeNull();
    expect(typeof res.grid?.equity_values[0]?.[0]).toBe("number");

    const midYear = dcfOf({
      flows: [100, 110, 121],
      terminal_growth_pct: 3,
      discount_pct: 10,
      net_debt: 200,
      mid_year: true,
    });
    expect("error" in midYear).toBe(false);
    if ("error" in midYear) return;
    expect(midYear.present_value_of_flows).toBeGreaterThan(res.present_value_of_flows);
  });

  it("projects multi-stage DCF and enforces boundary validations", () => {
    const staged = dcfOf({
      base: 100,
      stages: [
        { years: 2, growth_pct: 10 },
        { years: 1, growth_pct: 5 },
      ],
      terminal_growth_pct: 2,
      discount_pct: 9,
      net_debt: 5000,
    });
    expect("error" in staged).toBe(false);
    if ("error" in staged) return;
    expect(staged.flows.map((f) => f.flow)).toEqual([110, 121, 127]);
    expect(staged.per_share).toBeNull();
    expect(staged.vs_market_cap_pct).toBeNull();
    expect(staged.notes.some((n) => n.includes("net debt"))).toBe(true);

    expect(dcfOf({ terminal_growth_pct: 2, discount_pct: 9, net_debt: 0 })).toHaveProperty("error");

    expect(
      dcfOf({
        base: 0,
        stages: [{ years: 2, growth_pct: 5 }],
        terminal_growth_pct: 2,
        discount_pct: 9,
        net_debt: 0,
      }),
    ).toHaveProperty("error");

    expect(
      dcfOf({
        flows: [100],
        terminal_growth_pct: 0.2,
        discount_pct: 0.5,
        net_debt: 0,
      }),
    ).toHaveProperty("error");

    expect(
      dcfOf({
        flows: [100],
        terminal_growth_pct: 9,
        discount_pct: 9,
        net_debt: 0,
      }),
    ).toHaveProperty("error");
  });

  it("DCF-01: exports dcfOf and waccOf from @anchor/shared identically to bridge re-export", () => {
    expect(sharedDcfOf).toBe(dcfOf);
    expect(sharedWaccOf).toBe(waccOf);

    const dcfInputs = {
      flows: [100, 110, 121],
      terminal_growth_pct: 3,
      discount_pct: 10,
      net_debt: 200,
      shares: 100,
      market_cap: 1500,
      grid: {
        discount_pcts: [9, 10],
        growth_pcts: [2, 3],
      },
    };
    const fromShared = sharedDcfOf(dcfInputs);
    const fromBridge = dcfOf(dcfInputs);
    expect(fromShared).toEqual(fromBridge);
    expect("error" in fromShared).toBe(false);
    if ("error" in fromShared) return;
    expect(fromShared.enterprise_value).toBe(1610);
    expect(fromShared.equity_value).toBe(1410);
    expect(fromShared.per_share).toBe(14.1);
    expect(fromShared.grid?.equity_values).toEqual([
      [1439, 1682],
      [1232, 1410],
    ]);
  });

  it("DCF-02: enforces boundary guardrails on @anchor/shared dcfOf without NaN/Infinity", () => {
    const lowDiscount = sharedDcfOf({
      flows: [100, 110],
      discount_pct: 0.5,
      terminal_growth_pct: 0.2,
      net_debt: 0,
    });
    expect("error" in lowDiscount && typeof lowDiscount.error === "string").toBe(true);

    const equalRates = sharedDcfOf({
      flows: [100, 110],
      discount_pct: 8,
      terminal_growth_pct: 8,
      net_debt: 0,
    });
    expect("error" in equalRates && typeof equalRates.error === "string").toBe(true);

    const nonPositiveBase = sharedDcfOf({
      base: -10,
      stages: [{ years: 3, growth_pct: 5 }],
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 0,
    });
    expect("error" in nonPositiveBase && typeof nonPositiveBase.error === "string").toBe(true);
  });
});

describe("compute/risk", () => {
  it("computes return, volatility, drawdown, Sharpe, Sortino, VaR, and shortfall for long series", () => {
    // 260 closes -> 259 daily returns (>= LEAST.shortfall 250, >= 90 calendar days)
    const dates = makeDates(260, "2025-01-01");
    const closes = dates.map((_, i) => {
      // Deterministic fluctuating upward drift with a clear peak -> trough -> recovery
      if (i >= 50 && i <= 60) return 120 - (i - 50) * 2;
      if (i > 60 && i <= 75) return 100 + (i - 60) * 1.5;
      return 100 + i * 0.25 + (i % 2 === 0 ? 1.2 : -0.8);
    });

    const res = riskOf({ label: "TEST", dates, values: closes, perYear: 252 }, 2);
    expect("error" in res).toBe(false);
    if ("error" in res) return;

    expect(res.returns).toBe(259);
    expect(res.total_return_pct).toBeGreaterThan(0);
    expect(res.annualized_return_pct).not.toBeNull();
    expect(res.volatility_pct).toBeGreaterThan(0);
    expect(res.volatility_20d_pct).toBeGreaterThan(0);
    expect(res.max_drawdown).not.toBeNull();
    expect(res.max_drawdown?.depth_pct).toBeLessThan(0);
    expect(res.max_drawdown?.recovered).not.toBeNull();
    expect(res.var_95_1d_pct).not.toBeNull();
    expect(res.shortfall_95_1d_pct).not.toBeNull();
    if (res.var_95_1d_pct !== null && res.shortfall_95_1d_pct !== null) {
      expect(res.shortfall_95_1d_pct).toBeGreaterThanOrEqual(res.var_95_1d_pct);
    }
    expect(res.sharpe).not.toBeNull();
    expect(res.sortino).not.toBeNull();
    expect(res.calmar).not.toBeNull();
    expect(res.best_day?.return_pct).toBeGreaterThan(0);
    expect(res.worst_day?.return_pct).toBeLessThan(0);
    expect(res.windows.length).toBeGreaterThan(0);
  });

  it("handles short series caveats, split-like drops, and invalid close errors", () => {
    const shortDates = makeDates(10, "2025-06-01");
    const shortCloses = [100, 102, 101, 50, 51, 52, 53, 54, 55, 56];
    const short = riskOf({ label: "SHORT", dates: shortDates, values: shortCloses, perYear: 252 });
    expect("error" in short).toBe(false);
    if ("error" in short) return;

    expect(short.returns).toBe(9);
    expect(short.volatility_pct).toBeNull();
    expect(short.var_95_1d_pct).toBeNull();
    expect(short.sharpe).toBeNull();
    expect(short.sortino).toBeNull();
    expect(short.annualized_return_pct).toBeNull();
    expect(short.max_drawdown?.recovered).toBeNull();
    expect(short.notes.some((n) => n.includes(`${LEAST.volatility}`))).toBe(true);
    expect(short.notes.some((n) => n.includes(`${LEAST.var}`))).toBe(true);
    expect(short.notes.some((n) => n.includes("unadjusted split"))).toBe(true);

    expect(
      riskOf({ label: "ONE", dates: ["2025-01-01"], values: [100], perYear: 252 }),
    ).toHaveProperty("error");

    expect(
      riskOf({
        label: "ZERO",
        dates: ["2025-01-01", "2025-01-02"],
        values: [100, 0],
        perYear: 252,
      }),
    ).toHaveProperty("error");
  });

  it("computes relative metrics against a benchmark and validates minimum returns", () => {
    const dates = makeDates(70, "2025-01-01");
    const bench = dates.map((_, i) => 100 * 1.001 ** i * (i % 2 === 0 ? 1.005 : 0.996));
    const asset = dates.map((_, i) => 50 * 1.002 ** i * (i % 2 === 0 ? 1.01 : 0.992));

    const rel = relativeOf(
      { label: "ASSET", dates, values: asset, perYear: 365 },
      { label: "BENCH", dates, values: bench, perYear: 252 },
    );
    expect("error" in rel).toBe(false);
    if ("error" in rel) return;

    expect(rel.returns).toBe(69);
    expect(rel.beta).toBeGreaterThan(0);
    expect(rel.correlation).toBeGreaterThan(0.5);
    expect(rel.r_squared).toBeGreaterThan(0.25);
    expect(rel.tracking_error_pct).toBeGreaterThan(0);
    expect(rel.information_ratio).not.toBeNull();
    expect(rel.notes.some((n) => n.includes("252-session calendar"))).toBe(true);

    const tooShortDates = makeDates(30, "2025-01-01");
    expect(
      relativeOf(
        {
          label: "A",
          dates: tooShortDates,
          values: tooShortDates.map((_, i) => 100 + i),
          perYear: 252,
        },
        {
          label: "B",
          dates: tooShortDates,
          values: tooShortDates.map((_, i) => 200 + i),
          perYear: 252,
        },
      ),
    ).toHaveProperty("error");

    expect(
      relativeOf(
        { label: "A", dates, values: dates.map((_, i) => 100 + i), perYear: 252 },
        { label: "FLAT", dates, values: dates.map(() => 100), perYear: 252 },
      ),
    ).toHaveProperty("error");
  });
});

describe("better-sqlite3 smoke test", () => {
  it("opens a file database with WAL mode, enforces PRAGMAs, and executes queries", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "anchor-sqlite-smoke-"));
    const db = new Database(join(tmpDir, "smoke.db"));
    try {
      expect(db.pragma("journal_mode = WAL", { simple: true })).toBe("wal");
      db.pragma("busy_timeout = 5000");
      db.pragma("foreign_keys = ON");

      expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(db.pragma("foreign_keys", { simple: true })).toBe(1);

      db.exec(`
        CREATE TABLE compute_smoke (
          id TEXT PRIMARY KEY,
          value REAL NOT NULL
        );
      `);
      db.prepare("INSERT INTO compute_smoke (id, value) VALUES (?, ?)").run("ev_1234abcd", 42.5);
      const row = db
        .prepare("SELECT id, value FROM compute_smoke WHERE id = ?")
        .get("ev_1234abcd") as { id: string; value: number } | undefined;

      expect(row).toEqual({ id: "ev_1234abcd", value: 42.5 });
    } finally {
      db.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
