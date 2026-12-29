import { describe, expect, it } from "vitest";
import {
  type CreateSessionRequest,
  type CreateTurnRequest,
  type DatasourceConfig,
  type FreeMarketSource,
  type ListSkillsResponse,
  type MarketProvider,
  type MarketQuote,
  type MarketSearchResult,
  type SessionDetailResponse,
  type SessionTurn,
  type SpecialistStatusEvent,
  type SubmitClarificationResponse,
  WORKBENCH_SCHEMA_VERSION,
  createSessionRequestSchema,
  createTurnRequestSchema,
  createTurnResponseSchema,
  datasourceConfigSchema,
  evidenceKindSchema,
  evidenceRecordSchema,
  freeMarketSourceSchema,
  listSkillsResponseSchema,
  marketCurrencySchema,
  marketProviderSchema,
  marketQuoteResponseSchema,
  marketQuoteSchema,
  marketSearchResultSchema,
  marketSnapshotSchema,
  researchModeSchema,
  riskExecutionSchema,
  sessionDetailResponseSchema,
  sessionStatusSchema,
  sessionTurnSchema,
  sessionTurnStatusSchema,
  skillGroupSchema,
  skillSummarySchema,
  specialistRoleSchema,
  specialistStatusEventSchema,
  specialistStatusSchema,
  submitClarificationResponseSchema,
  workbenchEventSchema,
} from "../src/index.js";

const SAMPLE_SESSION = {
  id: "sess_p2_1",
  title: "NVDA Deep Research",
  ticker: "NVDA",
  status: "COMPLETED" as const,
  preferredAgent: "agy",
  createdAt: "2026-12-19T10:00:00Z",
  updatedAt: "2026-12-19T10:05:00Z",
};

const SAMPLE_EVIDENCE = {
  evidenceId: "ev_a1b2c3d4",
  sessionId: "sess_p2_1",
  kind: "agent_report" as const,
  source: "specialist:equity",
  title: "权益基本面研究 专项报告",
  url: null,
  asOf: "2026-12-19T10:02:00Z",
  summary: "NVDA FY26 data center revenue growth and gross margin trajectory.",
  rawPayload: {
    agent: "equity",
    markdown: "Data center demand remains elevated [ev_a1b2c3d4].",
  },
  contentHash: "abcdef0123456789",
  createdAt: "2026-12-19T10:02:00Z",
};

const SAMPLE_REPORT = {
  schemaVersion: 1 as const,
  sessionId: "sess_p2_1",
  title: "NVDA Research Plan",
  markdown: "# Plan\n1. Check SEC filings [ev_a1b2c3d4].",
  frozenEvidence: [SAMPLE_EVIDENCE],
  audit: {
    validCitations: ["ev_a1b2c3d4"],
    missingCitations: [],
    unusedEvidenceIds: [],
  },
  generatedAt: "2026-12-19T10:05:00Z",
};

const SAMPLE_TURN: SessionTurn = {
  id: "turn_1",
  sessionId: "sess_p2_1",
  turnIndex: 1,
  prompt: "Analyze NVDA valuation and key risks",
  mode: "plan",
  agentId: "agy",
  skillId: "full-analysis",
  status: "COMPLETED",
  report: SAMPLE_REPORT,
  createdAt: "2026-12-19T10:00:00Z",
  completedAt: "2026-12-19T10:05:00Z",
};

describe("Phase 2 shared contracts (TC-P2-SHARED-01..03)", () => {
  describe("TC-P2-SHARED-01: evidenceKindSchema & agent_report", () => {
    it("accepts agent_report alongside Phase 1 kinds and rejects unknown kinds", () => {
      for (const kind of ["data", "compute", "data_gap", "agent_report"] as const) {
        expect(evidenceKindSchema.parse(kind)).toBe(kind);
      }

      expect(evidenceKindSchema.safeParse("unknown").success).toBe(false);
      expect(evidenceKindSchema.safeParse("").success).toBe(false);

      const parsedRecord = evidenceRecordSchema.parse(SAMPLE_EVIDENCE);
      expect(parsedRecord.kind).toBe("agent_report");
      expect(parsedRecord.evidenceId).toBe("ev_a1b2c3d4");
    });
  });

  describe("TC-P2-SHARED-02: turnId envelope & specialist.status events", () => {
    it("parses specialist.status events across all statuses, roles, and optional fields", () => {
      const roles = ["equity", "macro", "quant", "risk"] as const;
      const statuses = ["queued", "running", "completed", "failed"] as const;

      for (const role of roles) {
        expect(specialistRoleSchema.parse(role)).toBe(role);
      }
      for (const status of statuses) {
        expect(specialistStatusSchema.parse(status)).toBe(status);
      }

      const baseEnvelope = {
        seq: 10,
        sessionId: "sess_p2_1",
        turnId: "turn_2",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
      };

      const queuedEvent: SpecialistStatusEvent = {
        ...baseEnvelope,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "equity",
        label: "权益基本面研究",
        brief: "Review FY26 SEC 10-K revenue breakdown and margins",
        status: "queued",
      };
      expect(workbenchEventSchema.parse(queuedEvent)).toEqual(queuedEvent);

      const runningEvent: SpecialistStatusEvent = {
        ...baseEnvelope,
        seq: 11,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "macro",
        label: "宏观策略研究",
        brief: "Assess rates and semiconductor cycle",
        status: "running",
      };
      expect(workbenchEventSchema.parse(runningEvent)).toEqual(runningEvent);

      const completedEvent: SpecialistStatusEvent = {
        ...baseEnvelope,
        seq: 12,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "quant",
        label: "量化与技术研究",
        brief: "Compute volatility, drawdown, and RSI/MACD",
        status: "completed",
        evidenceId: "ev_a1b2c3d4",
        durationMs: 4250,
      };
      expect(workbenchEventSchema.parse(completedEvent)).toEqual(completedEvent);

      const failedEvent: SpecialistStatusEvent = {
        ...baseEnvelope,
        seq: 13,
        type: "specialist.status",
        subRunId: "sub_02",
        agent: "risk",
        label: "风险评估",
        brief: "Run VaR and leverage check",
        status: "failed",
        durationMs: 1200,
        error: "Sub-agent timed out",
      };
      expect(workbenchEventSchema.parse(failedEvent)).toEqual(failedEvent);
    });

    it("rejects invalid specialist.status payloads", () => {
      const invalidRole = specialistStatusEventSchema.safeParse({
        seq: 1,
        sessionId: "sess_p2_1",
        turnId: "turn_1",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "unknown_role",
        label: "Unknown",
        brief: "Test",
        status: "running",
      });
      expect(invalidRole.success).toBe(false);

      const invalidEvidenceId = specialistStatusEventSchema.safeParse({
        seq: 2,
        sessionId: "sess_p2_1",
        turnId: "turn_1",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "equity",
        label: "权益基本面研究",
        brief: "Test",
        status: "completed",
        evidenceId: "e7",
      });
      expect(invalidEvidenceId.success).toBe(false);

      const negativeDuration = specialistStatusEventSchema.safeParse({
        seq: 3,
        sessionId: "sess_p2_1",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_01",
        agent: "risk",
        label: "风险评估",
        brief: "Test",
        status: "completed",
        durationMs: -10,
      });
      expect(negativeDuration.success).toBe(false);
    });

    it("remains backward-compatible with Phase 1 events without turnId and accepts turnId on existing events", () => {
      const phase1ToolEvent = {
        seq: 4,
        sessionId: "sess_p1",
        timestamp: "2026-12-19T09:00:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called" as const,
        toolName: "yahoo_quote",
        status: "succeeded" as const,
        durationMs: 180,
        evidenceId: "ev_11223344",
      };
      expect(workbenchEventSchema.parse(phase1ToolEvent)).toEqual(phase1ToolEvent);

      const phase2ToolEvent = {
        ...phase1ToolEvent,
        turnId: "turn_1",
      };
      expect(workbenchEventSchema.parse(phase2ToolEvent)).toEqual(phase2ToolEvent);

      const emptyTurnId = workbenchEventSchema.safeParse({
        ...phase1ToolEvent,
        turnId: "",
      });
      expect(emptyTurnId.success).toBe(false);
    });
  });

  describe("TC-P2-SHARED-03: session/turn/skills API contracts", () => {
    it("validates createSessionRequestSchema with optional mode and backward compatibility", () => {
      expect(researchModeSchema.parse("auto")).toBe("auto");
      expect(researchModeSchema.parse("plan")).toBe("plan");
      expect(researchModeSchema.safeParse("manual").success).toBe(false);

      const phase1Req: CreateSessionRequest = {
        prompt: "Analyze AAPL",
        agentId: "agy",
      };
      expect(createSessionRequestSchema.parse(phase1Req)).toEqual(phase1Req);

      const phase2Req: CreateSessionRequest = {
        title: "AAPL Plan",
        ticker: "AAPL",
        prompt: "Create research plan for AAPL",
        agentId: "codex",
        skillId: "full-analysis",
        mode: "plan",
      };
      expect(createSessionRequestSchema.parse(phase2Req)).toEqual(phase2Req);

      expect(
        createSessionRequestSchema.safeParse({
          prompt: "",
          agentId: "agy",
        }).success,
      ).toBe(false);

      expect(
        createSessionRequestSchema.safeParse({
          prompt: "Analyze AAPL",
          agentId: "agy",
          mode: "invalid",
        }).success,
      ).toBe(false);
    });

    it("validates createTurnRequestSchema, createTurnResponseSchema, and sessionTurnSchema", () => {
      for (const status of [
        "RUNNING",
        "AWAITING_CLARIFICATION",
        "COMPLETED",
        "PAUSED_QUOTA",
        "INTERRUPTED",
        "FAILED",
      ] as const) {
        expect(sessionTurnStatusSchema.parse(status)).toBe(status);
      }

      const minimalTurnReq: CreateTurnRequest = {
        prompt: "Execute the research plan above.",
      };
      expect(createTurnRequestSchema.parse(minimalTurnReq)).toEqual(minimalTurnReq);

      const fullTurnReq: CreateTurnRequest = {
        prompt: "Run DCF sensitivity on WACC",
        mode: "auto",
        agentId: "agy",
        skillId: "dcf-valuation",
      };
      expect(createTurnRequestSchema.parse(fullTurnReq)).toEqual(fullTurnReq);

      expect(createTurnRequestSchema.safeParse({ prompt: "" }).success).toBe(false);
      expect(createTurnRequestSchema.safeParse({ prompt: "Follow up", mode: "fast" }).success).toBe(
        false,
      );

      expect(sessionTurnSchema.parse(SAMPLE_TURN)).toEqual(SAMPLE_TURN);
      expect(
        sessionTurnSchema.safeParse({
          ...SAMPLE_TURN,
          turnIndex: 0,
        }).success,
      ).toBe(false);

      const turnResp = createTurnResponseSchema.parse({
        session: SAMPLE_SESSION,
        turn: SAMPLE_TURN,
      });
      expect(turnResp.turn.turnIndex).toBe(1);
    });

    it("validates sessionDetailResponseSchema with and without turns[]", () => {
      const phase1Detail: SessionDetailResponse = {
        session: SAMPLE_SESSION,
        report: SAMPLE_REPORT,
        evidence: [SAMPLE_EVIDENCE],
      };
      expect(sessionDetailResponseSchema.parse(phase1Detail)).toEqual(phase1Detail);

      const phase2Detail: SessionDetailResponse = {
        session: SAMPLE_SESSION,
        turns: [SAMPLE_TURN],
        report: SAMPLE_REPORT,
        evidence: [SAMPLE_EVIDENCE],
        events: [],
      };
      const parsed = sessionDetailResponseSchema.parse(phase2Detail);
      expect(parsed.turns).toHaveLength(1);
      expect(parsed.turns?.[0]?.mode).toBe("plan");
    });

    it("validates skillGroupSchema, skillSummarySchema, and 16-skill listSkillsResponseSchema", () => {
      const groups = ["Companies", "Valuation", "Markets", "Risk"] as const;
      for (const group of groups) {
        expect(skillGroupSchema.parse(group)).toBe(group);
      }
      expect(skillGroupSchema.safeParse("Other").success).toBe(false);

      const sixteenSkills: ListSkillsResponse = {
        skills: [
          {
            id: "company-snapshot",
            name: "Company Snapshot",
            group: "Companies",
            description: "Quick company overview",
            recommendedTools: ["yahoo_quote", "longport_financial_report_key_metrics"],
          },
          {
            id: "earnings-preview",
            name: "Earnings Preview",
            group: "Companies",
            description: "Pre-earnings checklist",
            recommendedTools: ["yahoo_quote", "longport_filings"],
          },
          {
            id: "earnings-review",
            name: "Earnings Review",
            group: "Companies",
            description: "Post-earnings analysis",
            recommendedTools: ["longport_financial_report_key_metrics", "quant_calc"],
          },
          {
            id: "filing-review",
            name: "Filing Review",
            group: "Companies",
            description: "10-K/10-Q deep dive",
            recommendedTools: ["longport_filings"],
          },
          {
            id: "full-analysis",
            name: "Full Analysis",
            group: "Companies",
            description: "Comprehensive equity research",
            recommendedTools: ["yahoo_quote", "longport_financial_report_key_metrics", "quant_dcf"],
          },
          {
            id: "dcf-valuation",
            name: "DCF Valuation",
            group: "Valuation",
            description: "Discounted cash flow model",
            recommendedTools: ["longport_financial_report_key_metrics", "quant_dcf"],
          },
          {
            id: "relative-valuation",
            name: "Relative Valuation",
            group: "Valuation",
            description: "Peer multiples comparison",
            recommendedTools: ["quant_screen", "quant_calc"],
          },
          {
            id: "scenario-analysis",
            name: "Scenario Analysis",
            group: "Valuation",
            description: "Bull/base/bear cases",
            recommendedTools: ["quant_dcf", "quant_calc"],
          },
          {
            id: "macro-outlook",
            name: "Macro Outlook",
            group: "Markets",
            description: "Macroeconomic regime review",
            recommendedTools: ["yahoo_price_history", "quant_correlation"],
          },
          {
            id: "market-brief",
            name: "Market Brief",
            group: "Markets",
            description: "Broad market update",
            recommendedTools: ["yahoo_quote", "quant_series"],
          },
          {
            id: "performance-comparison",
            name: "Performance Comparison",
            group: "Markets",
            description: "Multi-asset return comparison",
            recommendedTools: ["yahoo_price_history", "quant_series"],
          },
          {
            id: "sector-review",
            name: "Sector Review",
            group: "Markets",
            description: "Sector rotation and fundamentals",
            recommendedTools: ["quant_screen", "quant_correlation"],
          },
          {
            id: "technical-analysis",
            name: "Technical Analysis",
            group: "Markets",
            description: "Indicators and trend structure",
            recommendedTools: ["yahoo_price_history", "quant_indicators"],
          },
          {
            id: "portfolio-review",
            name: "Portfolio Review",
            group: "Risk",
            description: "Portfolio risk decomposition",
            recommendedTools: ["quant_portfolio_risk", "quant_optimize_portfolio"],
          },
          {
            id: "risk-assessment",
            name: "Risk Assessment",
            group: "Risk",
            description: "Downside risk and drawdown review",
            recommendedTools: ["quant_risk", "longport_filings"],
          },
          {
            id: "thesis-review",
            name: "Thesis Review",
            group: "Risk",
            description: "Stress test investment thesis",
            recommendedTools: ["quant_calc", "list_evidence"],
          },
        ],
      };

      const parsed = listSkillsResponseSchema.parse(sixteenSkills);
      expect(parsed.skills).toHaveLength(16);

      expect(
        skillSummarySchema.safeParse({
          id: "",
          name: "Bad",
          group: "Companies",
          description: "Missing id",
          recommendedTools: [],
        }).success,
      ).toBe(false);
    });
  });

  describe("Phase 5 clarification status & API contracts (TC-CLR-SH-01)", () => {
    const SAMPLE_CLARIFICATION_SET = {
      turnId: "turn_1",
      sessionId: "sess_p2_1",
      questions: [
        {
          id: "horizon",
          prompt: "Which investment horizon should we focus on?",
          options: [
            { id: "short", label: "1-2 quarters" },
            { id: "long", label: "3-5 years" },
          ],
          allowCustom: true,
        },
      ],
      createdAt: "2026-12-19T10:00:00.000Z",
      expiresAt: "2026-12-19T10:30:00.000Z",
    };

    it("accepts AWAITING_CLARIFICATION in sessionStatusSchema, sessionTurnStatusSchema, and session.state events", () => {
      expect(sessionStatusSchema.parse("AWAITING_CLARIFICATION")).toBe("AWAITING_CLARIFICATION");
      expect(sessionTurnStatusSchema.parse("AWAITING_CLARIFICATION")).toBe(
        "AWAITING_CLARIFICATION",
      );

      const awaitingEvent = workbenchEventSchema.parse({
        seq: 20,
        sessionId: "sess_p2_1",
        turnId: "turn_1",
        timestamp: "2026-12-19T10:01:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "session.state",
        status: "AWAITING_CLARIFICATION",
      });
      expect(awaitingEvent.type).toBe("session.state");
    });

    it("supports optional pendingClarification in sessionDetailResponseSchema", () => {
      const withNull = sessionDetailResponseSchema.parse({
        session: SAMPLE_SESSION,
        report: SAMPLE_REPORT,
        evidence: [SAMPLE_EVIDENCE],
        pendingClarification: null,
      });
      expect(withNull.pendingClarification).toBeNull();

      const withSet = sessionDetailResponseSchema.parse({
        session: { ...SAMPLE_SESSION, status: "AWAITING_CLARIFICATION" },
        turns: [
          {
            ...SAMPLE_TURN,
            status: "AWAITING_CLARIFICATION",
            report: null,
            completedAt: null,
          },
        ],
        report: null,
        evidence: [],
        pendingClarification: SAMPLE_CLARIFICATION_SET,
      });
      expect(withSet.pendingClarification?.turnId).toBe("turn_1");
    });

    it("validates submitClarificationResponseSchema for single and resumed batch responses", () => {
      const singleResp: SubmitClarificationResponse = submitClarificationResponseSchema.parse({
        set: SAMPLE_CLARIFICATION_SET,
        answer: {
          answerToTurnId: "turn_1",
          questionId: "horizon",
          optionId: "long",
        },
      });
      expect(singleResp.answer?.optionId).toBe("long");

      const batchResumedResp: SubmitClarificationResponse = submitClarificationResponseSchema.parse(
        {
          set: SAMPLE_CLARIFICATION_SET,
          answers: [
            {
              answerToTurnId: "turn_1",
              questionId: "horizon",
              optionId: "long",
              customText: "Focus on FY26-FY28",
            },
          ],
          resumed: true,
          session: { ...SAMPLE_SESSION, status: "RUNNING" },
          turn: { ...SAMPLE_TURN, status: "RUNNING", report: null, completedAt: null },
        },
      );
      expect(batchResumedResp.resumed).toBe(true);
      expect(batchResumedResp.answers).toHaveLength(1);
      expect(batchResumedResp.turn?.status).toBe("RUNNING");
    });
  });

  describe("Free market data sources shared schema extensions", () => {
    it("validates marketProviderSchema, USDT currency, and optional provider on market schemas", () => {
      const providers: MarketProvider[] = [
        "yahoo",
        "tencent",
        "sina",
        "eastmoney",
        "okx",
        "binance",
      ];
      for (const provider of providers) {
        expect(marketProviderSchema.parse(provider)).toBe(provider);
      }
      expect(marketProviderSchema.safeParse("auto").success).toBe(false);
      expect(marketProviderSchema.safeParse("unknown").success).toBe(false);
      expect(marketProviderSchema.safeParse("").success).toBe(false);

      for (const curr of ["USD", "CNY", "HKD", "USDT"]) {
        expect(marketCurrencySchema.parse(curr)).toBe(curr);
      }
      for (const badCurr of ["US", "usdt", "USDC", "ABCDE", ""]) {
        expect(marketCurrencySchema.safeParse(badCurr).success).toBe(false);
      }

      const legacyQuote: MarketQuote = {
        symbol: "AAPL",
        name: "Apple Inc.",
        price: 210.5,
        currency: "USD",
        changePercent: 1.25,
        asOf: "2026-12-29T14:00:00Z",
      };
      expect(marketQuoteSchema.parse(legacyQuote)).toEqual(legacyQuote);

      const usdtQuote: MarketQuote = {
        symbol: "BTC-USD",
        name: "Bitcoin",
        price: 95000.5,
        currency: "USDT",
        changePercent: -0.42,
        asOf: "2026-12-29T14:00:00Z",
        provider: "okx",
      };
      expect(marketQuoteSchema.parse(usdtQuote)).toEqual(usdtQuote);
      expect(
        marketQuoteResponseSchema.parse({
          symbol: "BTC-USD",
          quote: usdtQuote,
        }).quote?.currency,
      ).toBe("USDT");

      expect(
        marketQuoteResponseSchema.safeParse({
          symbol: "BTC-USDT",
          quote: usdtQuote,
        }).success,
      ).toBe(false);

      expect(
        marketQuoteSchema.safeParse({
          ...usdtQuote,
          provider: "invalid_source",
        }).success,
      ).toBe(false);

      const searchResultWithProvider: MarketSearchResult = {
        symbol: "600519.SS",
        name: "贵州茅台",
        exchange: "SSE",
        provider: "eastmoney",
      };
      expect(marketSearchResultSchema.parse(searchResultWithProvider)).toEqual(
        searchResultWithProvider,
      );
      expect(
        marketSearchResultSchema.parse({
          symbol: "0700.HK",
          name: "Tencent Holdings",
        }),
      ).toEqual({
        symbol: "0700.HK",
        name: "Tencent Holdings",
      });
      expect(
        marketSearchResultSchema.safeParse({
          symbol: "600519.SS",
          provider: "auto",
        }).success,
      ).toBe(false);
    });

    it("supports USDT currency and unadjusted priceBasis in evidence market snapshots and risk execution", () => {
      const usdtQuoteSnapshot = marketSnapshotSchema.parse({
        kind: "quote",
        symbol: "BTC-USD",
        currency: "USDT",
        asOf: "2026-12-29T14:00:00Z",
        evidenceId: "ev_a1b2c3d4",
        quote: {
          price: 95200.25,
          changePercent: 2.1,
        },
      });
      expect(usdtQuoteSnapshot.currency).toBe("USDT");

      const usdtHistorySnapshot = marketSnapshotSchema.parse({
        kind: "history",
        symbol: "BTC-USD",
        currency: "USDT",
        asOf: "2026-12-29T00:00:00Z",
        evidenceId: "ev_11223344",
        priceBasis: "provider_close",
        series: [
          { date: "2026-12-27", close: 93000 },
          { date: "2026-12-28", close: 94500 },
        ],
      });
      expect(usdtHistorySnapshot.kind).toBe("history");
      if (usdtHistorySnapshot.kind === "history") {
        expect(usdtHistorySnapshot.priceBasis).toBe("provider_close");
      }

      const sinaUnadjustedHistory = marketSnapshotSchema.parse({
        kind: "history",
        symbol: "AAPL",
        currency: "USD",
        asOf: "2026-12-29",
        evidenceId: "ev_55667788",
        priceBasis: "unadjusted",
        series: [
          { date: "2026-12-26", close: 208.1 },
          { date: "2026-12-29", close: 210.5 },
        ],
      });
      expect(sinaUnadjustedHistory.kind).toBe("history");
      if (sinaUnadjustedHistory.kind === "history") {
        expect(sinaUnadjustedHistory.priceBasis).toBe("unadjusted");
      }

      expect(
        marketSnapshotSchema.safeParse({
          kind: "history",
          symbol: "AAPL",
          currency: "USD",
          asOf: "2026-12-29",
          evidenceId: "ev_55667788",
          priceBasis: "split_dividend_adjusted",
          series: [{ date: "2026-12-29", close: 210.5 }],
        }).success,
      ).toBe(false);

      expect(
        marketSnapshotSchema.safeParse({
          kind: "quote",
          symbol: "BTC-USD",
          currency: "USDT1",
          asOf: "2026-12-29T14:00:00Z",
          evidenceId: "ev_a1b2c3d4",
          quote: { price: 95200.25 },
        }).success,
      ).toBe(false);

      const riskWithUsdt = riskExecutionSchema.parse({
        scenarios: [
          {
            profile: "balanced",
            stopPrice: 88000,
            stopPriceCurrency: "USDT",
            assumptions: "Stop below recent support",
            evidenceIds: ["ev_a1b2c3d4"],
          },
        ],
      });
      expect(riskWithUsdt.scenarios[0]?.stopPriceCurrency).toBe("USDT");

      expect(
        riskExecutionSchema.safeParse({
          scenarios: [
            {
              profile: "balanced",
              stopPrice: 88000,
              stopPriceCurrency: "usdt",
              assumptions: "Invalid lowercase currency",
              evidenceIds: ["ev_a1b2c3d4"],
            },
          ],
        }).success,
      ).toBe(false);
    });

    it("supports optional freeMarketSources in datasourceConfigSchema while staying backward-compatible", () => {
      const legacyConfig: DatasourceConfig = {
        yahoo: { enabled: true },
        longport: {
          enabled: false,
          configured: false,
          masked: "",
        },
      };
      expect(datasourceConfigSchema.parse(legacyConfig)).toEqual(legacyConfig);

      const freeSources: FreeMarketSource[] = [
        {
          id: "tencent",
          name: "腾讯行情",
          enabled: true,
          markets: ["A 股", "港股"],
          capabilities: ["quote", "history"],
          description: "A 股与港股实时报价及双列复权日线",
        },
        {
          id: "eastmoney",
          name: "东方财富",
          enabled: true,
          markets: ["A 股", "港股", "美股"],
          capabilities: ["quote", "history", "search", "fund_flow"],
        },
        {
          id: "sina",
          name: "新浪财经",
          enabled: true,
          markets: ["美股"],
          capabilities: ["history"],
          description: "美股日线兜底（不复权）",
        },
        {
          id: "okx",
          name: "OKX",
          enabled: true,
          markets: ["加密货币"],
        },
      ];

      const extendedConfig = datasourceConfigSchema.parse({
        ...legacyConfig,
        freeMarketSources: freeSources,
      });
      expect(extendedConfig.freeMarketSources).toHaveLength(4);
      expect(extendedConfig.freeMarketSources?.[0]?.id).toBe("tencent");

      expect(
        freeMarketSourceSchema.safeParse({
          id: "",
          name: "腾讯行情",
          enabled: true,
          markets: ["A 股"],
        }).success,
      ).toBe(false);

      expect(
        freeMarketSourceSchema.safeParse({
          id: "tencent",
          name: "腾讯行情",
          enabled: true,
          markets: [""],
        }).success,
      ).toBe(false);

      expect(
        freeMarketSourceSchema.safeParse({
          id: "tencent",
          name: "腾讯行情",
          enabled: true,
          markets: ["A 股"],
          description: "",
        }).success,
      ).toBe(false);
    });
  });
});
