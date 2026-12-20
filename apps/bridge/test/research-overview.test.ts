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
      expect(
        validatedOverview(
          { ...candidate, analyses: [{ ...candidate.analyses[0], metrics: [invalid] }] },
          source,
        ),
      ).toBeUndefined();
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
      expect(validatedOverview(candidate, altered)).toBeUndefined();
    }
    expect(
      validatedOverview(candidate, {
        ...source,
        markdown: source.markdown.replace("[ev_eeee4444]", ""),
      }),
    ).toBeUndefined();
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
    const invalid = [
      { ...candidate, riskExecution: { rules: [claim] } },
      { ...candidate, debate: { bearCase: [claim] } },
      { ...candidate, debate: { bullCase: [] } },
      { ...candidate, riskExecution: { ...candidate.riskExecution, riskMetricRefs: [] } },
      {
        ...candidate,
        riskExecution: { scenarios: [], rules: [{ ...claim, evidenceIds: [] }] },
      },
    ];
    for (const metadata of invalid) {
      const chunks = [
        { text: `${final}<anchor-overview>${JSON.stringify(metadata)}</anchor-overview>` },
      ];
      expect(validatedOverview(extractResearchOverview(chunks), source)).toBeUndefined();
      expect(extractFinalReport(chunks)).toBe(source.markdown);
    }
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
    const invalid = [
      { ...overview, surprise: true },
      { ...overview, version: 2 },
      { ...overview, verdict: { ...overview.verdict, confidence: Number.POSITIVE_INFINITY } },
      {
        ...overview,
        verdict: { ...overview.verdict, theses: [{ ...claim, evidenceIds: [gap.evidenceId] }] },
      },
      {
        ...overview,
        analyses: [
          {
            ...overview.analyses[0],
            metrics: [{ ...overview.analyses[0]?.metrics[0], value: 999 }],
          },
        ],
      },
      {
        ...overview,
        analyses: [
          {
            ...overview.analyses[0],
            metrics: [{ ...overview.analyses[0]?.metrics[0], evidenceId: gap.evidenceId }],
          },
        ],
      },
      {
        ...overview,
        riskExecution: { ...overview.riskExecution, riskMetricRefs: [gap.evidenceId] },
      },
      {
        ...overview,
        debate: { ...overview.debate, synthesis: { ...claim, evidenceIds: ["ev_deadbeef"] } },
      },
    ];
    for (const candidate of invalid) expect(validatedOverview(candidate, bundle())).toBeUndefined();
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
      expect(validatedOverview(overview, persisted)).toBeUndefined();
      expect(reportView(persisted)).toMatchObject({
        markdown: persisted.markdown,
        marketSnapshots: [],
        researchOverview: undefined,
      });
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
});
