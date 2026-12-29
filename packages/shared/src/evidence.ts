import { z } from "zod";

export const EVIDENCE_ID_REGEX = /^ev_[0-9a-f]{8}$/;

export const evidenceIdSchema = z
  .string()
  .regex(EVIDENCE_ID_REGEX, "Evidence ID must match ev_<8hex>");
export type EvidenceId = z.infer<typeof evidenceIdSchema>;

export const evidenceKindSchema = z.enum(["data", "compute", "data_gap", "agent_report"]);
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

export const evidenceRecordSchema = z.object({
  evidenceId: evidenceIdSchema,
  sessionId: z.string().min(1),
  kind: evidenceKindSchema,
  source: z.string().min(1),
  title: z.string().min(1),
  url: z.string().nullable().optional(),
  asOf: z.string().min(1),
  summary: z.string(),
  rawPayload: z.unknown(),
  contentHash: z.string().min(1),
  createdAt: z.string().min(1),
});
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;

export const dataGapRecordSchema = evidenceRecordSchema.extend({
  kind: z.literal("data_gap"),
});
export type DataGapRecord = z.infer<typeof dataGapRecordSchema>;

export const reportAuditSchema = z.object({
  validCitations: z.array(evidenceIdSchema),
  missingCitations: z.array(evidenceIdSchema),
  unusedEvidenceIds: z.array(evidenceIdSchema),
});
export type ReportAudit = z.infer<typeof reportAuditSchema>;

// Percentages are in percentage points. Observations carry explicit units and timestamps.
const finite = z.number().finite();
const percentage = finite.min(0).max(100);
const text = z.string().trim().min(1).max(2000);
const refs = z.array(evidenceIdSchema).min(1).max(30);
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(date);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  });
const observationTime = z.union([dateOnly, z.string().datetime({ offset: true })]);
const currency = z.string().regex(/^(?:[A-Z]{3}|USDT)$/);
const claim = z.object({ text, evidenceIds: refs }).strict();
const claims = z.array(claim).max(20);
const metric = z
  .object({
    label: text,
    value: finite,
    unit: z.string().trim().min(1).max(32),
    asOf: observationTime,
    evidenceId: evidenceIdSchema,
  })
  .strict();

export const verdictSchema = z
  .object({
    rating: z.enum(["buy", "hold", "avoid", "neutral"]).nullable().optional(),
    summary: text,
    evidenceIds: refs,
    theses: claims.max(3).optional(),
    risks: claims.optional(),
    thesisKillers: claims.optional(),
    positionPct: percentage.nullable().optional(),
    confidence: percentage.nullable().optional(), // Subjective model estimate.
  })
  .strict();

export const analysisSchema = z
  .object({
    dimension: z.enum(["fundamentals", "technical", "news", "sentiment"]),
    specialistRole: z.enum(["equity", "macro", "quant", "risk"]).optional(),
    stance: z.enum(["bullish", "neutral", "bearish"]).nullable().optional(),
    summary: text,
    evidenceIds: refs,
    metrics: z.array(metric).max(20).optional(),
  })
  .strict();

export const debateSchema = z
  .object({
    bullCase: claims,
    bearCase: claims,
    contentionPoints: claims.optional(),
    synthesis: claim.optional(),
  })
  .strict();

export const riskExecutionSchema = z
  .object({
    scenarios: z
      .array(
        z
          .object({
            profile: z.enum(["aggressive", "balanced", "conservative"]),
            positionPct: percentage.nullable().optional(),
            stopPrice: finite.positive().nullable().optional(),
            stopPriceCurrency: currency.optional(),
            drawdownPct: percentage.nullable().optional(),
            assumptions: text,
            evidenceIds: refs,
          })
          .strict()
          .refine(
            (scenario) => scenario.stopPrice == null || !!scenario.stopPriceCurrency,
            "Stop price requires currency",
          ),
      )
      .max(3),
    rules: claims.optional(),
    riskMetricRefs: refs.optional(),
  })
  .strict();

export const researchOverviewSchema = z
  .object({
    version: z.literal(1),
    verdict: verdictSchema.optional(),
    analyses: z
      .array(analysisSchema)
      .max(4)
      .refine((items) => new Set(items.map((item) => item.dimension)).size === items.length)
      .optional(),
    debate: debateSchema.optional(),
    riskExecution: riskExecutionSchema.optional(),
  })
  .strict();
export type ResearchOverview = z.infer<typeof researchOverviewSchema>;

const marketBase = z.object({
  symbol: z.string().regex(/^[A-Z0-9.^=-]{1,32}$/),
  currency,
  asOf: observationTime,
  evidenceId: evidenceIdSchema,
});
const quoteSnapshot = marketBase
  .extend({
    kind: z.literal("quote"),
    name: z.string().trim().min(1).max(200).optional(),
    quote: z
      .object({
        price: finite.positive(),
        changePercent: finite.nullable().optional(),
        marketCap: finite.nonnegative().nullable().optional(),
        trailingPE: finite.nullable().optional(),
        fiftyTwoWeekLow: finite.positive().nullable().optional(),
        fiftyTwoWeekHigh: finite.positive().nullable().optional(),
      })
      .strict(),
  })
  .strict();
const historySnapshot = marketBase
  .extend({
    kind: z.literal("history"),
    priceBasis: z.enum(["provider_close", "unadjusted"]).optional(),
    marketDate: dateOnly.optional(),
    adjustedSeries: z
      .array(
        z
          .object({
            date: dateOnly,
            close: finite.positive().nullable(),
            open: finite.positive().optional(),
            high: finite.positive().optional(),
            low: finite.positive().optional(),
            status: z.enum(["final", "provisional"]),
          })
          .strict(),
      )
      .max(367)
      .optional(),
    series: z
      .array(
        z
          .object({
            date: dateOnly,
            close: finite.positive(),
            open: finite.positive().optional(),
            high: finite.positive().optional(),
            low: finite.positive().optional(),
            volume: finite.nonnegative().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(367),
  })
  .strict();

export const marketSnapshotSchema = z
  .discriminatedUnion("kind", [quoteSnapshot, historySnapshot])
  .superRefine((snapshot, ctx) => {
    if (snapshot.kind !== "history") return;
    const end = snapshot.marketDate ?? snapshot.asOf.slice(0, 10);
    const start = new Date(`${end}T00:00:00Z`);
    if (!Number.isFinite(start.getTime())) return;
    const month = start.getUTCMonth();
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    if (start.getUTCMonth() !== month) start.setUTCDate(0);
    const earliest = start.toISOString().slice(0, 10);
    if (
      [snapshot.series, snapshot.adjustedSeries ?? []].some((series) =>
        series.some(
          (point, index) =>
            point.date < earliest ||
            point.date > end ||
            (index > 0 && point.date <= (series[index - 1]?.date ?? "")),
        ),
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "History must be unique, ordered and within one year",
      });
    }
  });
export type MarketSnapshot = z.infer<typeof marketSnapshotSchema>;

export const reportBundleSchema = z.object({
  schemaVersion: z.literal(1),
  sessionId: z.string().min(1).optional(),
  title: z.string().optional(),
  markdown: z.string(),
  frozenEvidence: z.array(evidenceRecordSchema),
  audit: reportAuditSchema,
  generatedAt: z.string().min(1).optional(),
  researchOverview: researchOverviewSchema.optional().catch(undefined),
  marketSnapshots: z.array(marketSnapshotSchema).max(100).optional().catch(undefined),
});
export type ReportBundle = z.infer<typeof reportBundleSchema>;
