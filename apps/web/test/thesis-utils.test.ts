import { extractThesisDraftFromReport } from "@/utils/thesis-extractor";
import { computeThesisPerformance } from "@/utils/thesis-metrics";
import { buildThesisReviewPrompt } from "@/utils/thesis-review-prompt";
import {
  type MarketQuote,
  type ReportBundle,
  type ResearchSession,
  type ThesisRecord,
  createThesisRequestSchema,
} from "@anchor/shared";
import { describe, expect, it } from "vitest";

const EV1 = "ev_11111111";
const EV2 = "ev_22222222";

function createSession(overrides: Partial<ResearchSession> = {}): ResearchSession {
  return {
    id: "sess_001",
    title: "AAPL 深度研究",
    ticker: "aapl",
    status: "COMPLETED",
    preferredAgent: "codex",
    createdAt: "2026-12-19T10:00:00Z",
    updatedAt: "2026-12-19T10:30:00Z",
    ...overrides,
  };
}

function createBundle(overrides: Partial<ReportBundle> = {}): ReportBundle {
  return {
    schemaVersion: 1,
    sessionId: "sess_001",
    title: "AAPL 2026 投资报告",
    markdown: "# AAPL\n\n这是报告正文摘要，服务业务维持稳健增长并持续回购股份。",
    frozenEvidence: [],
    audit: {
      validCitations: [EV1],
      missingCitations: [],
      unusedEvidenceIds: [],
    },
    ...overrides,
  };
}

function createQuote(overrides: Partial<MarketQuote> = {}): MarketQuote {
  return {
    symbol: "AAPL",
    name: "Apple Inc.",
    price: 230,
    currency: "USD",
    changePercent: 1.5,
    asOf: "2026-12-20T16:00:00Z",
    provider: "yahoo",
    ...overrides,
  };
}

function createThesis(overrides: Partial<ThesisRecord> = {}): ThesisRecord {
  return {
    id: "thesis_001",
    symbol: "AAPL",
    name: "Apple Inc.",
    rating: "buy",
    coreClaim: "服务收入占比持续提升，驱动毛利率中枢上行与稳定自由现金流。",
    assumptions: [
      { id: "a1", text: "服务业务同比增速保持两位数", status: "confirmed", note: "Q4 +12%" },
      { id: "a2", text: "大中华区出货企稳", status: "challenged", note: null },
      { id: "a3", text: "AI 终端带动换机周期", status: "pending" },
      { id: "a4", text: "毛利率高于 45%", status: "invalidated" },
    ],
    killCriteria: ["核心服务增速连续两季低于 5%", "监管导致 App Store 费率大幅下滑"],
    baselinePrice: 200,
    baselineCurrency: "USD",
    baselineAt: "2026-12-19",
    sourceSessionId: "sess_001",
    sourceTurnId: "turn_001",
    status: "active",
    reviewOutcome: null,
    reviewNote: null,
    createdAt: "2026-12-19T12:00:00Z",
    updatedAt: "2026-12-19T12:00:00Z",
    archivedAt: null,
    ...overrides,
  };
}

describe("thesis-extractor (TC-FE-U1 & TC-FE-U2)", () => {
  it("TC-FE-U1: extracts structured report fields with quote snapshot and passes Zod schema", () => {
    const bundle = createBundle({
      researchOverview: {
        version: 1,
        verdict: {
          rating: "buy",
          summary: "苹果服务收入高增支撑估值。\n现金流稳健支持回购。",
          evidenceIds: [EV1],
          theses: [
            { text: "服务业务增速维持 10% 以上", evidenceIds: [EV1] },
            { text: "自由现金流年超千亿美元", evidenceIds: [EV2] },
          ],
          thesisKillers: [{ text: "欧盟反垄断大幅削弱抽成", evidenceIds: [EV1] }],
        },
      },
      marketSnapshots: [
        {
          kind: "history",
          symbol: "AAPL",
          currency: "USD",
          asOf: "2026-12-18",
          marketDate: "2026-12-18",
          evidenceId: EV2,
          series: [
            { date: "2026-12-17", close: 195 },
            { date: "2026-12-18", close: 198 },
          ],
        },
        {
          kind: "quote",
          symbol: "AAPL",
          name: "Apple Inc.",
          currency: "USD",
          asOf: "2026-12-19",
          evidenceId: EV1,
          quote: { price: 205.5 },
        },
      ],
    });

    const draft = extractThesisDraftFromReport({
      bundle,
      session: createSession(),
      turnId: "turn_001",
    });

    expect(draft).toEqual({
      symbol: "AAPL",
      name: "Apple Inc.",
      rating: "buy",
      coreClaim: "苹果服务收入高增支撑估值。\n现金流稳健支持回购。",
      assumptions: [
        { id: "a1", text: "服务业务增速维持 10% 以上", status: "pending" },
        { id: "a2", text: "自由现金流年超千亿美元", status: "pending" },
      ],
      killCriteria: ["欧盟反垄断大幅削弱抽成"],
      baselinePrice: 205.5,
      baselineCurrency: "USD",
      baselineAt: "2026-12-19",
      sourceSessionId: "sess_001",
      sourceTurnId: "turn_001",
    });
    expect(createThesisRequestSchema.safeParse(draft).success).toBe(true);
  });

  it("TC-FE-U1: falls back to history date-only baseline when quote snapshot is absent", () => {
    const bundle = createBundle({
      researchOverview: {
        version: 1,
        verdict: {
          rating: "hold",
          summary: "短期估值合理，等待财报验证。",
          evidenceIds: [EV1],
        },
        debate: {
          bullCase: [
            { text: "生态粘性极强", evidenceIds: [EV1] },
            { text: "现金储备充沛", evidenceIds: [EV1] },
            { text: "回购增厚 EPS", evidenceIds: [EV1] },
            { text: "第四条不该被回退纳入", evidenceIds: [EV1] },
          ],
          bearCase: [{ text: "硬件周期放缓", evidenceIds: [EV1] }],
        },
      },
      marketSnapshots: [
        {
          kind: "history",
          symbol: "AAPL",
          currency: "USD",
          asOf: "2026-12-19T16:00:00Z",
          marketDate: "2026-12-18",
          evidenceId: EV1,
          series: [
            { date: "2026-12-17", close: 190 },
            { date: "2026-12-18", close: 192.3 },
          ],
        },
      ],
    });

    const draft = extractThesisDraftFromReport({
      bundle,
      session: createSession(),
      turnId: "turn_002",
    });

    expect(draft.baselinePrice).toBe(192.3);
    expect(draft.baselineCurrency).toBe("USD");
    expect(draft.baselineAt).toBe("2026-12-18");
    expect(draft.assumptions).toHaveLength(3);
    expect(draft.assumptions.map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(createThesisRequestSchema.safeParse(draft).success).toBe(true);
  });

  it("TC-FE-U1: truncates oversized summary/claims/names and caps lists at 10 items", () => {
    const oversizedSummary = `${"核".repeat(1500)}\u0000\u0007`;
    const oversizedName = `Apple ${"Inc".repeat(100)}\u0000`;
    const oversizedKiller = `风险${"A".repeat(498)}\u001f`;
    const oversizedAssumption = `假设${"B".repeat(498)}\n换行`;

    const bundle = createBundle({
      researchOverview: {
        version: 1,
        verdict: {
          rating: "avoid",
          summary: oversizedSummary,
          evidenceIds: [EV1],
          // Note: runtime data may bypass verdictSchema.max(3) in legacy/custom bundles
          theses: Array.from({ length: 12 }, (_, idx) => ({
            text: `${idx + 1}-${oversizedAssumption}`,
            evidenceIds: [EV1],
          })),
          thesisKillers: Array.from({ length: 15 }, (_, idx) => ({
            text: `${idx + 1}-${oversizedKiller}`,
            evidenceIds: [EV1],
          })),
        },
      },
      marketSnapshots: [
        {
          kind: "quote",
          symbol: "AAPL",
          name: oversizedName,
          currency: "USD",
          asOf: "2026-12-19T16:00:00Z",
          evidenceId: EV1,
          quote: { price: 210 },
        },
      ],
    });

    const draft = extractThesisDraftFromReport({
      bundle,
      session: createSession(),
      turnId: "turn_003",
    });

    expect(draft.name).not.toBeNull();
    expect(draft.name?.length).toBeLessThanOrEqual(200);
    expect(draft.name).not.toContain("\u0000");

    expect(draft.coreClaim.length).toBe(1000);
    expect(draft.coreClaim).not.toContain("\u0000");
    expect(draft.coreClaim).not.toContain("\u0007");

    expect(draft.assumptions).toHaveLength(10);
    for (const item of draft.assumptions) {
      expect(item.text.length).toBeLessThanOrEqual(300);
      expect(item.text).not.toContain("\n");
    }

    expect(draft.killCriteria).toHaveLength(10);
    for (const criterion of draft.killCriteria) {
      expect(criterion.length).toBeLessThanOrEqual(300);
      expect(criterion).not.toContain("\u001f");
    }

    const parsed = createThesisRequestSchema.safeParse(draft);
    expect(parsed.success).toBe(true);
  });

  it("TC-FE-U1: uses matching fallbackQuote and ignores mismatched symbol fallbackQuote", () => {
    const bundle = createBundle();
    const matched = extractThesisDraftFromReport({
      bundle,
      session: createSession({ ticker: "AAPL" }),
      fallbackQuote: createQuote({ symbol: "AAPL", price: 222.2, currency: "USD" }),
    });
    expect(matched.baselinePrice).toBe(222.2);
    expect(matched.baselineCurrency).toBe("USD");
    expect(matched.baselineAt).toBe("2026-12-20T16:00:00Z");
    expect(matched.name).toBe("Apple Inc.");

    const mismatched = extractThesisDraftFromReport({
      bundle,
      session: createSession({ ticker: "AAPL" }),
      fallbackQuote: createQuote({ symbol: "MSFT", price: 420, currency: "USD" }),
    });
    expect(mismatched.baselinePrice).toBeNull();
    expect(mismatched.baselineCurrency).toBeNull();
    expect(mismatched.baselineAt).toBeNull();
  });

  it("TC-FE-U2: gracefully falls back to markdown quick summary and nulls baseline when missing", () => {
    const bundle = createBundle({
      markdown:
        "# 苹果研报\n\n苹果公司凭借生态系统优势维持高利润率，短期估值处于历史中枢偏上区间。\n\n- 服务收入持续增长",
      title: "回退标题",
    });
    const draft = extractThesisDraftFromReport({
      bundle,
      session: createSession({ ticker: "aapl" }),
    });

    expect(draft.symbol).toBe("AAPL");
    expect(draft.name).toBeNull();
    expect(draft.rating).toBe("neutral");
    expect(draft.coreClaim).toContain("苹果公司凭借生态系统优势维持高利润率");
    expect(draft.assumptions).toEqual([]);
    expect(draft.killCriteria).toEqual([]);
    expect(draft.baselinePrice).toBeNull();
    expect(draft.baselineCurrency).toBeNull();
    expect(draft.baselineAt).toBeNull();
    expect(draft.sourceTurnId).toBeNull();
    expect(createThesisRequestSchema.safeParse(draft).success).toBe(true);
  });

  it("TC-FE-U2: falls back to verdict.risks (up to 3) and bundle title when overview is partial", () => {
    const bundle = createBundle({
      markdown: "# 标题",
      title: "AAPL 报告标题兜底",
      researchOverview: {
        version: 1,
        verdict: {
          rating: "neutral",
          summary: "   \u0000  ",
          evidenceIds: [EV1],
          risks: [
            { text: "风险1", evidenceIds: [EV1] },
            { text: "风险2", evidenceIds: [EV1] },
            { text: "风险3", evidenceIds: [EV1] },
            { text: "风险4", evidenceIds: [EV1] },
          ],
        },
      },
    });
    const draft = extractThesisDraftFromReport({
      bundle,
      session: null,
    });

    expect(draft.coreClaim).toBe("AAPL 报告标题兜底");
    expect(draft.killCriteria).toEqual(["风险1", "风险2", "风险3"]);
    expect(draft.sourceSessionId).toBe("sess_001");
  });
});

describe("thesis-metrics (TC-FE-U3)", () => {
  it("computes return percentage for matching currencies", () => {
    const thesis = createThesis({ baselinePrice: 100, baselineCurrency: "USD" });
    expect(computeThesisPerformance(thesis, createQuote({ price: 115, currency: "USD" }))).toEqual({
      available: true,
      returnPct: 15,
    });
    expect(computeThesisPerformance(thesis, createQuote({ price: 80, currency: "USD" }))).toEqual({
      available: true,
      returnPct: -20,
    });
  });

  it("rejects cross-currency comparison including USDT vs USD and HKD vs USD", () => {
    const usdtThesis = createThesis({ baselinePrice: 100, baselineCurrency: "USDT" });
    expect(
      computeThesisPerformance(usdtThesis, createQuote({ price: 110, currency: "USD" })),
    ).toEqual({
      available: false,
      returnPct: null,
      reason: "currency_mismatch",
    });

    const hkdThesis = createThesis({ baselinePrice: 400, baselineCurrency: "HKD" });
    expect(
      computeThesisPerformance(hkdThesis, createQuote({ price: 420, currency: "USD" })),
    ).toEqual({
      available: false,
      returnPct: null,
      reason: "currency_mismatch",
    });
  });

  it("handles missing or invalid baseline and current quotes", () => {
    expect(
      computeThesisPerformance(
        createThesis({ baselinePrice: null, baselineCurrency: null }),
        createQuote(),
      ),
    ).toEqual({ available: false, returnPct: null, reason: "no_baseline" });

    expect(
      computeThesisPerformance(
        createThesis({ baselinePrice: 0, baselineCurrency: "USD" }),
        createQuote(),
      ),
    ).toEqual({ available: false, returnPct: null, reason: "no_baseline" });

    expect(
      computeThesisPerformance(
        createThesis({ baselinePrice: Number.NaN, baselineCurrency: "USD" }),
        createQuote(),
      ),
    ).toEqual({ available: false, returnPct: null, reason: "no_baseline" });

    expect(computeThesisPerformance(createThesis(), null)).toEqual({
      available: false,
      returnPct: null,
      reason: "no_quote",
    });

    expect(computeThesisPerformance(createThesis(), createQuote({ price: 0 }))).toEqual({
      available: false,
      returnPct: null,
      reason: "no_quote",
    });
  });
});

describe("thesis-review-prompt (TC-FE-U4)", () => {
  it("builds structured Chinese review prompt with same-currency return and all status labels", () => {
    const thesis = createThesis();
    const prompt = buildThesisReviewPrompt(
      thesis,
      createQuote({ price: 230, currency: "USD", asOf: "2026-12-20T16:00:00Z" }),
    );

    expect(prompt).toContain("AAPL（Apple Inc.）");
    expect(prompt).toContain("原评级：买入");
    expect(prompt).toContain("2026-12-19");
    expect(prompt).toContain("USD 200.00");
    expect(prompt).toContain("USD 230.00");
    expect(prompt).toContain("+15.00%");
    expect(prompt).toContain(thesis.coreClaim);
    expect(prompt).toContain("[已兑现] 服务业务同比增速保持两位数（备注：Q4 +12%）");
    expect(prompt).toContain("[受挑战] 大中华区出货企稳");
    expect(prompt).toContain("[验证中] AI 终端带动换机周期");
    expect(prompt).toContain("[已证伪] 毛利率高于 45%");
    expect(prompt).toContain("核心服务增速连续两季低于 5%");
    expect(prompt).toContain("监管导致 App Store 费率大幅下滑");
    expect(prompt).toContain("维持 / 上调 / 下调");

    for (const jargon of ["ACP", "MCP", "SQLite", "Bridge", "Zod"]) {
      expect(prompt).not.toContain(jargon);
    }
  });

  it("omits return percentage when currency mismatches and handles missing baseline/lists", () => {
    const thesis = createThesis({
      name: null,
      baselinePrice: 100,
      baselineCurrency: "USDT",
      baselineAt: null,
      assumptions: [],
      killCriteria: [],
    });
    const prompt = buildThesisReviewPrompt(thesis, createQuote({ price: 120, currency: "USD" }));

    expect(prompt).toContain("USDT 100.00");
    expect(prompt).toContain("USD 120.00");
    expect(prompt).toContain("与基准币种不一致，不计算涨跌幅");
    expect(prompt).not.toContain("+20.00%");
    expect(prompt).toContain("暂无记录的关键假设");
    expect(prompt).toContain("暂无预设失效红线");
  });
});
