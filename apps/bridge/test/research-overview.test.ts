import {
  type EvidenceRecord,
  type ReportBundle,
  citationsOf,
  reportBundleSchema,
  researchOverviewSchema,
  workbenchEventSchema,
} from "@anchor/shared";
import { describe, expect, it } from "vitest";
import { extractFinalReport, extractResearchOverview } from "../src/acp/final-report.js";
import { buildMainSystemPrompt } from "../src/agents/prompts.js";
import { eventView, reportView } from "../src/server/evidence-view.js";
import { frozenMarketSnapshots, marketEvidenceSnapshot } from "../src/server/market-snapshot.js";
import { validatedOverview } from "../src/server/research-overview.js";

const quote: EvidenceRecord = {
  evidenceId: "ev_aaaa1111",
  sessionId: "same",
  kind: "data",
  source: "yahoo:quote",
  title: "Yahoo Finance Quote: AAPL",
  url: "https://finance.yahoo.com/quote/AAPL",
  asOf: "2026-12-19T12:00:00Z",
  createdAt: "2026-12-19T12:00:00Z",
  summary: "Quote",
  contentHash: "quote",
  rawPayload: {
    ticker: "AAPL",
    marketTimeKnown: true,
    marketSymbolKnown: true,
    price: 123,
    currency: "USD",
    asOf: "2026-12-19T12:00:00Z",
    changePercent: 0,
    trailingPE: 20,
    token: "secret",
  },
};
const dates = Array.from({ length: 400 }, (_, i) =>
  new Date(Date.UTC(2026, 11, 19 - 399 + i)).toISOString().slice(0, 10),
);
const history: EvidenceRecord = {
  ...quote,
  evidenceId: "ev_bbbb2222",
  source: "yahoo:price_history",
  title: "Yahoo Finance Price History: AAPL",
  url: "https://finance.yahoo.com/quote/AAPL/history",
  rawPayload: {
    ticker: "AAPL",
    marketTimeKnown: true,
    marketSymbolKnown: true,
    currency: "USD",
    asOf: quote.asOf,
    interval: "1d",
    dates,
    closes: dates.map((_, i) => 100 + i),
    volumes: dates.map(() => 0),
    secret: "hidden",
  },
};
const gap: EvidenceRecord = { ...quote, evidenceId: "ev_cccc3333", kind: "data_gap" };
const claim = { text: "Risk remains", evidenceIds: [quote.evidenceId] };
const overview = {
  version: 1,
  verdict: {
    rating: "hold",
    summary: "Hold",
    evidenceIds: [quote.evidenceId],
    theses: [claim],
    confidence: 50,
  },
  analyses: [
    {
      dimension: "fundamentals",
      summary: "Quote",
      evidenceIds: [quote.evidenceId],
      metrics: [
        { label: "price", value: 123, unit: "USD", asOf: quote.asOf, evidenceId: quote.evidenceId },
      ],
    },
  ],
  debate: { bullCase: [claim], bearCase: [claim] },
  riskExecution: {
    scenarios: [
      {
        profile: "balanced",
        positionPct: 5,
        stopPrice: 100,
        stopPriceCurrency: "USD",
        assumptions: "Illustrative",
        evidenceIds: [quote.evidenceId],
      },
    ],
    rules: [claim],
  },
};
function bundle(
  records = [quote, history, gap],
  markdown = "Report [ev_aaaa1111] [ev_bbbb2222] [ev_cccc3333]",
): ReportBundle {
  const { validCitations, missingCitations, unusedEvidenceIds } = citationsOf(markdown, records);
  return {
    schemaVersion: 1,
    sessionId: "same",
    markdown,
    frozenEvidence: records,
    audit: { validCitations, missingCitations, unusedEvidenceIds },
  };
}
describe("AR-08 overview prompt collections", () => {
  it("accepts the observed nested risk and RSI metrics through the frozen report view", () => {
    const riskRecord: EvidenceRecord = {
      ...quote,
      evidenceId: "ev_dddd3333",
      kind: "compute",
      source: "quant:risk",
      asOf: "2026-12-20T17:30:21.477Z",
      rawPayload: { max_drawdown: { depth_pct: -8.92 } },
    };
    const rsiResult = {
      name: "rsi",
      periods: [14],
      lines: [{ column: "rsi_14", latest: { date: "2026-12-18", value: 45.17463878739888 } }],
    };
    const rsiRecord: EvidenceRecord = {
      ...quote,
      evidenceId: "ev_eeee4444",
      kind: "compute",
      source: "quant:indicators",
      asOf: "2026-12-20T17:30:21.490Z",
      rawPayload: { results: [{ name: "sma", periods: [20], lines: [] }, rsiResult] },
    };
    const depth = {
      label: "depth_pct",
      value: -8.92,
      unit: "%",
      asOf: riskRecord.asOf,
      evidenceId: riskRecord.evidenceId,
    };
    const rsi = {
      label: "rsi_14",
      value: 45.17463878739888,
      unit: "pure",
      asOf: rsiRecord.asOf,
      evidenceId: rsiRecord.evidenceId,
    };
    const candidate = {
      ...overview,
      analyses: [
        {
          dimension: "technical",
          summary: "Technical observations",
          evidenceIds: [riskRecord.evidenceId, rsiRecord.evidenceId],
          metrics: [depth, rsi],
        },
      ],
    };
    const source = bundle(
      [quote, history, gap, riskRecord, rsiRecord],
      "[ev_aaaa1111] [ev_bbbb2222] [ev_dddd3333] [ev_eeee4444]",
    );
    expect(validatedOverview(candidate, source)).toEqual(candidate);
    const stored = { ...source, researchOverview: researchOverviewSchema.parse(candidate) };
    const projected = reportView(stored);
    expect(projected.researchOverview).toEqual(candidate);
    expect(
      projected.frozenEvidence.find((record) => record.evidenceId === rsiRecord.evidenceId)
        ?.rawPayload,
    ).toEqual({ results: [rsiResult] });
    expect(validatedOverview(projected.researchOverview, projected)).toEqual(candidate);

    for (const invalid of [
      { ...depth, value: 8.92 },
      { ...depth, unit: "pure" },
      { ...depth, label: "max_drawdown.depth_pct" },
      { ...depth, evidenceId: rsiRecord.evidenceId },
      { ...rsi, value: 45.17 },
      { ...rsi, label: "rsi_21" },
      { ...rsi, unit: "%" },
      { ...rsi, asOf: "2026-12-18" },
      { ...rsi, evidenceId: "ev_deadbeef" },
    ]) {
      const pruned = validatedOverview(
        { ...candidate, analyses: [{ ...candidate.analyses[0], metrics: [invalid] }] },
        source,
      );
      expect(pruned?.analyses?.[0]?.metrics).toBeUndefined();
      expect(pruned?.verdict).toEqual(candidate.verdict);
    }
    for (const invalidRecord of [
      { ...rsiRecord, source: "quant:series" },
      { ...rsiRecord, kind: "data" as const },
      { ...rsiRecord, sessionId: "other" },
      { ...rsiRecord, rawPayload: { results: [{ ...rsiResult, name: "sma" }] } },
      { ...rsiRecord, rawPayload: { results: [{ ...rsiResult, periods: [21] }] } },
      {
        ...rsiRecord,
        rawPayload: {
          results: [
            { ...rsiResult, lines: [{ column: "rsi_14", latest: { value: "45.17463878739888" } }] },
          ],
        },
      },
    ]) {
      const altered = {
        ...source,
        frozenEvidence: source.frozenEvidence.map((record) =>
          record.evidenceId === rsiRecord.evidenceId ? invalidRecord : record,
        ),
      };
      const pruned = validatedOverview(candidate, altered);
      expect(
        pruned?.analyses?.[0]?.metrics?.some((metric) => metric.label === "rsi_14"),
      ).toBeFalsy();
    }
    const missingRsiCitation = validatedOverview(candidate, {
      ...source,
      markdown: source.markdown.replace("[ev_eeee4444]", ""),
    });
    expect(missingRsiCitation?.analyses).toBeUndefined();
    expect(missingRsiCitation?.verdict).toEqual(candidate.verdict);
  });

  it("teaches Auto mode the required arrays with a schema-valid minimal JSON example", () => {
    const options = { availableSkills: [], specialists: [] };
    const prompt = buildMainSystemPrompt({ ...options, mode: "auto" });
    expect(prompt).toContain("Every Auto turn must emit both blocks in the same final message");
    expect(prompt).toContain("Always emit exactly one overview block");
    expect(prompt).toContain(
      "populate all four modules (verdict, analyses, debate, riskExecution)",
    );
    expect(prompt).toContain('if no module is supported, emit {"version":1}');
    expect(prompt).not.toMatch(/optionally append|omit metadata/i);
    expect(prompt).toContain("always include both bullCase and bearCase");
    expect(prompt).toContain("always include scenarios, even for rules-only guidance");
    expect(prompt).toContain("Use [] for each of these arrays when no supported items exist");
    expect(prompt).toContain("Every evidenceIds array is required and must contain 1–30 IDs");
    expect(prompt).toContain("riskExecution.riskMetricRefs must also contain 1–30 IDs");
    expect(prompt).toContain("with at least one non-data_gap record");
    expect(prompt).toContain("may be omitted or set to []");
    const example = JSON.parse(
      prompt.split("\n").find((line) => line.startsWith('{"version":1,')) ?? "",
    );
    expect(validatedOverview(example, bundle())).toEqual({
      version: 1,
      debate: { bullCase: [], bearCase: [] },
      riskExecution: { scenarios: [] },
    });
    expect(validatedOverview({ version: 1 }, bundle())).toEqual({ version: 1 });
    expect(buildMainSystemPrompt({ ...options, mode: "plan" })).not.toContain("<anchor-overview>");
  });

  it("accepts rules-only risk guidance and one-sided debate with explicit empty collections", () => {
    const candidate = {
      version: 1,
      debate: { bullCase: [], bearCase: [claim] },
      riskExecution: { scenarios: [], rules: [claim] },
    };
    const source = bundle();
    const final = `<anchor-final>${source.markdown}</anchor-final>`;
    const chunks = [
      { text: `${final}<anchor-overview>${JSON.stringify(candidate)}</anchor-overview>` },
    ];
    expect(validatedOverview(extractResearchOverview(chunks), source)).toEqual(candidate);
    // Graceful normalization defaults omitted scenarios/bullCase/bearCase to []
    const missingScenarios = { ...candidate, riskExecution: { rules: [claim] } };
    expect(validatedOverview(missingScenarios, source)).toEqual({
      version: 1,
      debate: candidate.debate,
      riskExecution: { scenarios: [], rules: [claim] },
    });
    const missingBullCase = { ...candidate, debate: { bearCase: [claim] } };
    expect(validatedOverview(missingBullCase, source)).toEqual({
      version: 1,
      debate: { bullCase: [], bearCase: [claim] },
      riskExecution: candidate.riskExecution,
    });
    // Empty evidenceIds rules are pruned without dropping valid sibling modules
    const emptyRuleIds = {
      ...candidate,
      riskExecution: { scenarios: [], rules: [{ ...claim, evidenceIds: [] }] },
    };
    expect(validatedOverview(emptyRuleIds, source)).toEqual({
      version: 1,
      debate: candidate.debate,
    });
  });
});

describe("AR-03 optional report metadata", () => {
  it("uses a separate unique boundary, and malformed metadata preserves the report", () => {
    const final = "<anchor-final>text [ev_aaaa1111]</anchor-final>";
    const metadata = `<anchor-overview>${JSON.stringify(overview)}</anchor-overview>`;
    expect(extractResearchOverview([{ text: final + metadata }])).toEqual(overview);
    for (const suffix of [
      "<anchor-overview>{bad}</anchor-overview>",
      metadata + metadata,
      "<anchor-overview>{",
      `unrelated ${metadata}`,
    ]) {
      expect(extractFinalReport([{ text: final + suffix }])).toBe("text [ev_aaaa1111]");
      expect(extractResearchOverview([{ text: final + suffix }])).toBeUndefined();
    }
    expect(
      extractResearchOverview([
        { text: final, messageId: "a" },
        { text: metadata, messageId: "b" },
      ]),
    ).toBeUndefined();
  });
  it("validates all modules with only audited same-session frozen evidence", () => {
    expect(validatedOverview(overview, bundle())).toEqual(overview);
    const completelyInvalid = [
      { ...overview, surprise: true },
      { ...overview, version: 2 },
      { version: 1, verdict: { ...overview.verdict, confidence: Number.POSITIVE_INFINITY } },
      {
        version: 1,
        verdict: { ...overview.verdict, evidenceIds: [gap.evidenceId] },
      },
      {
        version: 1,
        riskExecution: { scenarios: [], riskMetricRefs: [gap.evidenceId] },
      },
      {
        version: 1,
        debate: {
          bullCase: [],
          bearCase: [],
          synthesis: { ...claim, evidenceIds: ["ev_deadbeef"] },
        },
      },
    ];
    for (const candidate of completelyInvalid) {
      expect(validatedOverview(candidate, bundle())).toBeUndefined();
    }
    // Single invalid metric or claim is pruned while valid sibling modules survive (TC-B9)
    const mixed = validatedOverview(
      {
        version: 1,
        verdict: {
          ...overview.verdict,
          rating: "买入",
          theses: [claim, { text: "Gap only", evidenceIds: [gap.evidenceId] }],
        },
        analyses: [
          {
            ...overview.analyses[0],
            metrics: [
              overview.analyses[0]?.metrics[0],
              { ...overview.analyses[0]?.metrics[0], value: 999 },
            ],
          },
        ],
        debate: { bullCase: [claim] },
      },
      bundle(),
    );
    expect(mixed).toEqual({
      version: 1,
      verdict: { ...overview.verdict, rating: "buy", theses: [claim] },
      analyses: overview.analyses,
      debate: { bullCase: [claim], bearCase: [] },
    });
    expect(
      validatedOverview(overview, bundle([{ ...quote, sessionId: "other" }, history, gap])),
    ).toBeUndefined();
    expect(
      validatedOverview(overview, bundle([quote, history, gap], "[ev_bbbb2222]")),
    ).toBeUndefined();
    expect(
      validatedOverview(overview, bundle([quote], "[ev_aaaa1111] [ev_deadbeef]")),
    ).toBeUndefined();
    expect(
      reportBundleSchema.parse({ ...bundle(), researchOverview: { version: 2 } }).researchOverview,
    ).toBeUndefined();
    expect(
      researchOverviewSchema.safeParse({
        ...overview,
        verdict: { ...overview.verdict, positionPct: -1 },
      }).success,
    ).toBe(false);
  });
  it("requires positive provider confirmation and matching market identity for snapshots and metrics", () => {
    const raw = quote.rawPayload as Record<string, unknown>;
    const variants = [
      { ...quote, title: "Yahoo Finance Quote: MSFT" },
      { ...quote, url: "https://finance.yahoo.com/quote/MSFT" },
      { ...quote, rawPayload: { ...raw, ticker: "MSFT" } },
      { ...quote, rawPayload: { ...raw, marketTimeKnown: undefined } },
      { ...quote, rawPayload: { ...raw, marketSymbolKnown: undefined } },
      { ...quote, rawPayload: { ...raw, marketTimeKnown: false } },
      { ...quote, rawPayload: { ...raw, marketSymbolKnown: false } },
    ];
    for (const record of variants) {
      expect(marketEvidenceSnapshot(record)).toBeUndefined();
      const persisted = {
        ...bundle([record], "[ev_aaaa1111]"),
        researchOverview: researchOverviewSchema.parse(overview),
        marketSnapshots: frozenMarketSnapshots(bundle([quote], "[ev_aaaa1111]")),
      };
      const validated = validatedOverview(overview, persisted);
      expect(validated?.analyses?.[0]?.metrics).toBeUndefined();
      expect(reportView(persisted)).toMatchObject({
        markdown: persisted.markdown,
        marketSnapshots: [],
      });
      expect(reportView(persisted).researchOverview?.analyses?.[0]?.metrics).toBeUndefined();
    }
    const oldHistory = {
      ...history,
      rawPayload: {
        ...(history.rawPayload as object),
        marketSymbolKnown: undefined,
        marketTimeKnown: undefined,
      },
    };
    expect(marketEvidenceSnapshot(oldHistory)).toBeUndefined();
    expect(reportView(bundle([oldHistory], "[ev_bbbb2222]"))).toMatchObject({
      markdown: "[ev_bbbb2222]",
      marketSnapshots: undefined,
    });
    expect(validatedOverview(overview, bundle())).toEqual(overview);
  });
  it("projects full bounded history separately from raw preview, rejects gap, mismatched symbol and time", () => {
    const source = bundle();
    source.marketSnapshots = frozenMarketSnapshots(source);
    source.researchOverview = validatedOverview(overview, source);
    expect(source.marketSnapshots).toHaveLength(2);
    expect(source.marketSnapshots[0]).toMatchObject({
      kind: "quote",
      symbol: "AAPL",
      quote: { price: 123, changePercent: 0, trailingPE: 20 },
    });
    expect(source.marketSnapshots[1]).toMatchObject({
      kind: "history",
      series: expect.arrayContaining([{ date: "2026-12-19", close: 499, volume: 0 }]),
    });
    const projected = reportView(source);
    expect(
      projected.marketSnapshots?.[1]?.kind === "history" &&
        projected.marketSnapshots[1].series.length,
    ).toBe(366);
    expect(projected.frozenEvidence[1]?.rawPayload).toHaveProperty("dates", dates.slice(0, 30));
    expect(JSON.stringify(projected)).not.toContain("secret");
    expect(projected.researchOverview).toEqual(overview);
    const event = workbenchEventSchema.parse({
      type: "run.completed",
      seq: 1,
      sessionId: "same",
      schemaVersion: 1,
      timestamp: quote.asOf,
      bundle: source,
    });
    const replay = eventView(event);
    expect(replay.type === "run.completed" && replay.bundle).toEqual(projected);
    expect(marketEvidenceSnapshot(gap)).toBeUndefined();
    expect(
      marketEvidenceSnapshot({ ...quote, title: "Yahoo Finance Quote: MSFT" }),
    ).toBeUndefined();
    expect(
      marketEvidenceSnapshot({
        ...quote,
        rawPayload: { ...(quote.rawPayload as object), marketTimeKnown: false },
      }),
    ).toBeUndefined();
    expect(frozenMarketSnapshots(bundle([quote, history], "[ev_aaaa1111]"))).toHaveLength(1);
    expect(reportView(bundle()).marketSnapshots).toBeUndefined();
  });

  it("treats non-array claim inputs as undefined rather than coercing to empty arrays", () => {
    const res = validatedOverview(
      {
        version: 1,
        verdict: {
          rating: "hold",
          summary: "Summary",
          evidenceIds: ["ev_aaaa1111"],
          risks: "not-an-array",
        },
        riskExecution: {
          scenarios: [],
          rules: { invalid: true },
        },
      },
      bundle(),
    );
    expect(res?.verdict?.risks).toBeUndefined();
    expect(res?.riskExecution?.rules).toBeUndefined();
  });

  it("EV-06: supports multi-source USDT/CNY snapshots, transitive history citations, and multi-source quote metrics", () => {
    const tencentQuote: EvidenceRecord = {
      ...quote,
      evidenceId: "ev_1111aaaa",
      source: "tencent:quote",
      title: "Tencent Finance Quote: 600519.SS",
      url: "https://gu.qq.com/sh600519",
      asOf: "2026-12-19T07:00:00.000Z",
      rawPayload: {
        ticker: "600519.SS",
        shortName: "贵州茅台",
        marketTimeKnown: true,
        marketSymbolKnown: true,
        price: 1520.5,
        currency: "CNY",
        asOf: "2026-12-19T07:00:00.000Z",
        changePercent: 1.12,
      },
    };
    const tencentHistory: EvidenceRecord = {
      ...history,
      evidenceId: "ev_2222bbbb",
      source: "tencent:price_history",
      title: "Tencent Finance Price History: 600519.SS",
      url: "https://gu.qq.com/sh600519",
      asOf: "2026-12-19T07:00:00.000Z",
      rawPayload: {
        ticker: "600519.SS",
        marketTimeKnown: true,
        marketSymbolKnown: true,
        currency: "CNY",
        asOf: "2026-12-19T07:00:00.000Z",
        interval: "1d",
        priceBasis: "provider_close",
        dates: ["2026-12-18", "2026-12-19"],
        closes: [1500, 1520.5],
        volumes: [100_000, 120_000],
      },
    };
    const okxQuote: EvidenceRecord = {
      ...quote,
      evidenceId: "ev_3333cccc",
      source: "okx:quote",
      title: "OKX Quote: BTC-USD",
      url: "https://www.okx.com/trade-spot/btc-usdt",
      asOf: "2026-12-19T12:00:00.000Z",
      rawPayload: {
        ticker: "BTC-USD",
        marketTimeKnown: true,
        marketSymbolKnown: true,
        price: 95_000,
        currency: "USDT",
        asOf: "2026-12-19T12:00:00.000Z",
        changePercent: 2.5,
      },
    };
    const sinaHistory: EvidenceRecord = {
      ...history,
      evidenceId: "ev_4444dddd",
      source: "sina:price_history",
      title: "Sina Finance Price History: AAPL",
      url: "https://stock.finance.sina.com.cn/usstock/quotes/AAPL.html",
      asOf: "2026-12-19T21:00:00.000Z",
      rawPayload: {
        ticker: "AAPL",
        marketTimeKnown: true,
        marketSymbolKnown: true,
        currency: "USD",
        asOf: "2026-12-19T21:00:00.000Z",
        interval: "1d",
        priceBasis: "unadjusted",
        dates: ["2026-12-18", "2026-12-19"],
        closes: [240, 242],
      },
    };
    const riskCompute: EvidenceRecord = {
      ...quote,
      evidenceId: "ev_5555eeee",
      kind: "compute",
      source: "quant:risk",
      title: "Risk Metrics",
      url: null,
      asOf: "2026-12-19T12:05:00.000Z",
      rawPayload: {
        inputEvidenceIds: [tencentHistory.evidenceId],
        riskPriceHistoryEvidenceId: tencentHistory.evidenceId,
        volatility_pct: 18.5,
      },
    };

    // Individual snapshots validate strictly
    expect(marketEvidenceSnapshot(tencentQuote)).toMatchObject({
      kind: "quote",
      symbol: "600519.SS",
      currency: "CNY",
      name: "贵州茅台",
      quote: { price: 1520.5, changePercent: 1.12 },
    });
    expect(marketEvidenceSnapshot(okxQuote)).toMatchObject({
      kind: "quote",
      symbol: "BTC-USD",
      currency: "USDT",
      quote: { price: 95_000, changePercent: 2.5 },
    });
    expect(marketEvidenceSnapshot(sinaHistory)).toMatchObject({
      kind: "history",
      symbol: "AAPL",
      currency: "USD",
      priceBasis: "unadjusted",
    });

    // Reject mismatched title or URL on new controlled sources
    expect(
      marketEvidenceSnapshot({ ...tencentQuote, url: "https://finance.yahoo.com/quote/600519.SS" }),
    ).toBeUndefined();
    expect(
      marketEvidenceSnapshot({ ...okxQuote, title: "Yahoo Finance Quote: BTC-USD" }),
    ).toBeUndefined();

    // Transitive citation: report cites tencentQuote, okxQuote, and riskCompute (NOT tencentHistory directly)
    const multiBundle = bundle(
      [tencentQuote, tencentHistory, okxQuote, sinaHistory, riskCompute],
      "Report [ev_1111aaaa] [ev_3333cccc] [ev_4444dddd] [ev_5555eeee]",
    );
    const snapshots = frozenMarketSnapshots(multiBundle);
    expect(snapshots.map((s) => `${s.kind}:${s.symbol}:${s.currency}`)).toEqual([
      "quote:600519.SS:CNY",
      "history:600519.SS:CNY",
      "quote:BTC-USD:USDT",
      "history:AAPL:USD",
    ]);

    // matchesMetric accepts tencent:quote (CNY) and okx:quote (USDT), rejects wrong currency (USD for USDT)
    const multiOverview = {
      version: 1,
      analyses: [
        {
          dimension: "fundamentals" as const,
          summary: "Multi-source quotes",
          evidenceIds: [tencentQuote.evidenceId, okxQuote.evidenceId],
          metrics: [
            {
              label: "price",
              value: 1520.5,
              unit: "CNY",
              asOf: tencentQuote.asOf,
              evidenceId: tencentQuote.evidenceId,
            },
            {
              label: "price",
              value: 95_000,
              unit: "USDT",
              asOf: okxQuote.asOf,
              evidenceId: okxQuote.evidenceId,
            },
            {
              label: "price",
              value: 95_000,
              unit: "USD",
              asOf: okxQuote.asOf,
              evidenceId: okxQuote.evidenceId,
            },
          ],
        },
      ],
    };
    const validated = validatedOverview(multiOverview, multiBundle);
    expect(validated?.analyses?.[0]?.metrics).toEqual([
      {
        label: "price",
        value: 1520.5,
        unit: "CNY",
        asOf: tencentQuote.asOf,
        evidenceId: tencentQuote.evidenceId,
      },
      {
        label: "price",
        value: 95_000,
        unit: "USDT",
        asOf: okxQuote.asOf,
        evidenceId: okxQuote.evidenceId,
      },
    ]);
  });
});

describe("Deterministic Language Gate in validatedOverview (TC-LG01–TC-LG08)", () => {
  const chineseMarkdown =
    "## 核心结论\n贵州茅台（600519.SS）与苹果（AAPL）当前估值处于历史中枢附近，现金流稳健但短期需求节奏偏缓，建议保持理性观察 [ev_aaaa1111] [ev_bbbb2222]。";

  const englishDriftedOverview = {
    version: 1,
    verdict: {
      rating: "hold",
      summary: "Strong revenue growth with elevated valuation multiples; wait for pullback.",
      evidenceIds: [quote.evidenceId],
      theses: [
        {
          text: "Recurring services revenue expands operating margins steadily.",
          evidenceIds: [quote.evidenceId],
        },
      ],
    },
    analyses: [
      {
        dimension: "fundamentals",
        stance: "neutral",
        summary: "Solid balance sheet and cash generation offset modest near-term growth.",
        evidenceIds: [quote.evidenceId],
      },
      {
        dimension: "technical",
        stance: "bearish",
        summary: "Momentum indicators softened after testing upper resistance levels.",
        evidenceIds: [quote.evidenceId],
      },
    ],
    debate: {
      bullCase: [
        {
          text: "Brand moat and loyal ecosystem sustain pricing power across cycles.",
          evidenceIds: [quote.evidenceId],
        },
      ],
      bearCase: [
        {
          text: "Valuation multiple leaves limited margin of safety if demand slows.",
          evidenceIds: [quote.evidenceId],
        },
      ],
    },
    riskExecution: {
      scenarios: [
        {
          profile: "balanced",
          positionPct: 5,
          assumptions:
            "Gradual accumulation only if valuation compresses toward historical median.",
          evidenceIds: [quote.evidenceId],
        },
      ],
      rules: [
        {
          text: "Reduce exposure if quarterly revenue contracts year over year.",
          evidenceIds: [quote.evidenceId],
        },
      ],
    },
  };

  it("TC-LG01: passes English-dominant sessions with all-English overview completely untouched", () => {
    const englishBundle = bundle(
      [quote, history, gap],
      "## Executive Summary\nApple maintains resilient services margins and strong free cash flow generation [ev_aaaa1111] [ev_bbbb2222].",
    );
    expect(validatedOverview(englishDriftedOverview, englishBundle)).toEqual(
      englishDriftedOverview,
    );
  });

  it("TC-LG02: returns undefined when Chinese-dominant markdown has an all-English drifted overview", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    expect(validatedOverview(englishDriftedOverview, zhBundle)).toBeUndefined();
  });

  it("TC-LG03: gracefully prunes only English-drifted modules while preserving valid Chinese modules", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const mixedOverview = {
      version: 1,
      verdict: {
        rating: "hold",
        summary: "估值处于历史中枢附近，建议观望等待业绩兑现。",
        evidenceIds: [quote.evidenceId],
      },
      analyses: [
        {
          dimension: "fundamentals",
          stance: "neutral",
          summary: "Solid balance sheet and cash generation offset modest near-term growth.",
          evidenceIds: [quote.evidenceId],
        },
        {
          dimension: "technical",
          stance: "neutral",
          summary: "近期股价在均线附近震荡整理，量能温和放大，等待方向选择。",
          evidenceIds: [quote.evidenceId],
        },
      ],
      debate: englishDriftedOverview.debate,
      riskExecution: {
        scenarios: [
          {
            profile: "balanced",
            positionPct: 5,
            assumptions: "分批建仓，回撤超过预案阈值时严格控制仓位。",
            evidenceIds: [quote.evidenceId],
          },
        ],
        rules: [
          {
            text: "若季度营收同比转负，则下调目标仓位至防御区间。",
            evidenceIds: [quote.evidenceId],
          },
        ],
      },
    };

    const validated = validatedOverview(mixedOverview, zhBundle);
    expect(validated).toEqual({
      version: 1,
      verdict: mixedOverview.verdict,
      analyses: [mixedOverview.analyses[1]],
      riskExecution: mixedOverview.riskExecution,
    });
  });

  it("TC-LG04: does not falsely flag Chinese overview containing dense finance acronyms and tickers", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const financeMixedChinese = {
      version: 1,
      verdict: {
        rating: "hold",
        summary:
          "AAPL 与 600519.SS 当前 PE 28x、ROE 30%，DCF 估值中性，95% VaR 与 RSI_14 均在合理区间，以 USD 计价风险可控。",
        evidenceIds: [quote.evidenceId],
      },
      analyses: [
        {
          dimension: "fundamentals",
          stance: "neutral",
          summary: "Apple Services 增速放缓，但 Free Cash Flow 依然强劲，PE 与 ROE 保持稳健。",
          evidenceIds: [quote.evidenceId],
        },
      ],
      debate: {
        bullCase: [
          {
            text: "核心业务 EBITDA 与 FCF 表现优异，YoY 增长稳健。",
            evidenceIds: [quote.evidenceId],
          },
        ],
        bearCase: [
          {
            text: "若 CPI 或 VIX 走高，USD 资产估值倍数存在回落压力。",
            evidenceIds: [quote.evidenceId],
          },
        ],
      },
      riskExecution: {
        scenarios: [
          {
            profile: "conservative",
            positionPct: 3,
            assumptions: "结合 95% VaR 与最大回撤控制单日风险敞口。",
            evidenceIds: [quote.evidenceId],
          },
        ],
      },
    };

    expect(validatedOverview(financeMixedChinese, zhBundle)).toEqual(financeMixedChinese);
  });

  it("TC-LG05: does not falsely prune ultra-short text with fewer than 12 cleaned script characters", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const shortOverview = {
      version: 1,
      verdict: {
        rating: "hold",
        summary: "AAPL PE 28x",
        evidenceIds: [quote.evidenceId],
      },
    };
    expect(validatedOverview(shortOverview, zhBundle)).toEqual(shortOverview);
  });

  it("TC-LG06: still blocks English-drifted paragraphs that sprinkle minimal Chinese words", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const sprinkledEnglish = {
      version: 1,
      verdict: {
        rating: "hold",
        summary: "Maintain hold rating given stretched valuation and macro headwinds（风险）.",
        evidenceIds: [quote.evidenceId],
      },
    };
    expect(validatedOverview(sprinkledEnglish, zhBundle)).toBeUndefined();
  });

  it("TC-LG07: automatically sanitizes persisted Chinese bundles with English-drifted overview via reportView()", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const persisted = {
      ...zhBundle,
      researchOverview: researchOverviewSchema.parse(englishDriftedOverview),
    };
    const projected = reportView(persisted);
    expect(projected.researchOverview).toBeUndefined();
  });

  it("TC-LG08: returns undefined when pruning leaves only empty-array shell modules", () => {
    const zhBundle = bundle([quote, history, gap], chineseMarkdown);
    const shellAfterPrune = {
      version: 1,
      verdict: englishDriftedOverview.verdict,
      debate: { bullCase: [], bearCase: [] },
      riskExecution: { scenarios: [] },
    };
    expect(validatedOverview(shellAfterPrune, zhBundle)).toBeUndefined();
  });
});
