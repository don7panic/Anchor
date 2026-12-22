import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ID_REGEX,
  type EvidenceRecord,
  WORKBENCH_SCHEMA_VERSION,
  citationsOf,
  citedIds,
  numberCitations,
  sourceLine,
  workbenchEventSchema,
  wsClientFrameSchema,
  wsServerFrameSchema,
} from "../src/index.js";

function makeEvidence(evidenceId: string, overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    evidenceId,
    sessionId: "sess_test_1",
    kind: "data",
    source: "Longbridge",
    title: `Evidence ${evidenceId}`,
    asOf: "2026-12-19T00:00:00Z",
    summary: `Summary for ${evidenceId}`,
    rawPayload: { value: 42 },
    contentHash: "0123456789abcdef",
    createdAt: "2026-12-19T00:00:00Z",
    ...overrides,
  };
}

describe("citations (TC-CIT-01..04)", () => {
  it("TC-CIT-01: numbers [ev_<8hex>] by first appearance, reuses repeated IDs, and reports unused evidence", () => {
    const evidence: EvidenceRecord[] = [
      makeEvidence("ev_1a2b3c4d", {
        title: "Operating Margin",
        url: "https://www.sec.gov/Archives/edgar/data/320193",
      }),
      makeEvidence("ev_5e6f7a8b", { title: "Revenue Growth" }),
      makeEvidence("ev_9c0d1e2f", { title: "Unused Note" }),
    ];

    const markdown =
      "营收增长 [ev_5e6f7a8b]，利润率提升 [ev_1a2b3c4d]，再次确认营收 [ev_5e6f7a8b]。";
    const result = citationsOf(markdown, evidence);

    expect(result.numberedMarkdown).toBe("营收增长 [1]，利润率提升 [2]，再次确认营收 [1]。");
    expect(result.sources.map((s) => s.evidenceId)).toEqual(["ev_5e6f7a8b", "ev_1a2b3c4d"]);
    expect(result.sources.map((s) => s.n)).toEqual([1, 2]);
    expect(result.sources[1]?.url).toBe("https://www.sec.gov/Archives/edgar/data/320193");
    expect(result.sources[0]?.url).toBeUndefined();
    expect(result.validCitations).toEqual(["ev_5e6f7a8b", "ev_1a2b3c4d"]);
    expect(result.missingCitations).toEqual([]);
    expect(result.unusedEvidenceIds).toEqual(["ev_9c0d1e2f"]);
    const firstSource = result.sources[0];
    expect(firstSource).toBeDefined();
    if (firstSource) {
      expect(sourceLine(firstSource)).toBe(
        "[1] Revenue Growth (Longbridge, as of 2026-12-19T00:00:00Z)",
      );
    }
  });

  it("TC-CIT-02: handles multi-citation brackets and never expands hash ranges", () => {
    const evidence: EvidenceRecord[] = [
      makeEvidence("ev_aaaaaaaa", { title: "Valuation A" }),
      makeEvidence("ev_bbbbbbbb", { title: "Valuation B" }),
    ];

    const markdown = "综合估值 [ev_aaaaaaaa, ev_bbbbbbbb]，非区间标记 [ev_aaaaaaaa-ev_bbbbbbbb]。";
    const result = citationsOf(markdown, evidence);

    expect(result.numberedMarkdown).toBe("综合估值 [1, 2]，非区间标记 [ev_aaaaaaaa-ev_bbbbbbbb]。");
    expect(result.validCitations).toEqual(["ev_aaaaaaaa", "ev_bbbbbbbb"]);
    expect(result.missingCitations).toEqual([]);
    expect(result.unusedEvidenceIds).toEqual([]);

    // Semicolon separator and duplicate within the same bracket
    expect(numberCitations("复核 [ev_bbbbbbbb; ev_aaaaaaaa; ev_bbbbbbbb]", result.sources)).toBe(
      "复核 [2, 1]",
    );
  });

  it("TC-CIT-03: audits and deduplicates dangling citations while preserving inline markers", () => {
    const evidence: EvidenceRecord[] = [makeEvidence("ev_11111111", { title: "Real Data" })];

    const markdown =
      "引用真实数据 [ev_11111111] 与捏造来源 [ev_deadbeef] 以及重复捏造 [ev_deadbeef]。";
    const result = citationsOf(markdown, evidence);

    expect(result.missingCitations).toEqual(["ev_deadbeef"]);
    expect(result.validCitations).toEqual(["ev_11111111"]);
    expect(result.numberedMarkdown).toBe(
      "引用真实数据 [1] 与捏造来源 [ev_deadbeef] 以及重复捏造 [ev_deadbeef]。",
    );
    expect(result.unusedEvidenceIds).toEqual([]);

    // Mixed valid and dangling citation in the same bracket
    expect(numberCitations("混合 [ev_11111111, ev_deadbeef]", result.sources)).toBe(
      "混合 [1, ev_deadbeef]",
    );
  });

  it("TC-CIT-04: ignores legacy or malformed IDs and leaves text untouched", () => {
    const markdown =
      "旧版 [e1]，不足八位 [ev_1234]，超过八位 [ev_123456789]，非十六进制 [ev_ZZZZZZZZ]。";

    expect(citedIds(markdown)).toEqual([]);

    const result = citationsOf(markdown, []);
    expect(result.missingCitations).toEqual([]);
    expect(result.validCitations).toEqual([]);
    expect(result.sources).toEqual([]);
    expect(result.unusedEvidenceIds).toEqual([]);
    expect(result.numberedMarkdown).toBe(markdown);
  });

  it("deduplicates duplicate evidence records when building audit map", () => {
    const dup = makeEvidence("ev_abcdef01", { title: "First Copy" });
    const dup2 = makeEvidence("ev_abcdef01", { title: "Second Copy" });
    const result = citationsOf("引用 [ev_abcdef01]", [dup, dup2]);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.title).toBe("First Copy");
    expect(result.unusedEvidenceIds).toEqual([]);
  });
});

describe("shared contract schemas sanity", () => {
  it("validates evidence ID regex, WorkbenchEvent envelope, and WS frames", () => {
    expect(EVIDENCE_ID_REGEX.test("ev_0123abcd")).toBe(true);
    expect(EVIDENCE_ID_REGEX.test("ev_0123ABCD")).toBe(false);
    expect(WORKBENCH_SCHEMA_VERSION).toBe(1);

    const parsedEvent = workbenchEventSchema.parse({
      seq: 1,
      sessionId: "sess_1",
      timestamp: "2026-12-19T00:00:00Z",
      schemaVersion: 1,
      type: "run.failed",
      errorCode: "ENGINE_QUOTA_OR_AUTH",
      message: "Quota exhausted",
    });
    expect(parsedEvent.type).toBe("run.failed");

    expect(
      wsClientFrameSchema.parse({ type: "subscribe", sessionId: "sess_1", lastSeq: 0 }).type,
    ).toBe("subscribe");
    expect(wsServerFrameSchema.parse({ type: "event", event: parsedEvent }).type).toBe("event");
    expect(wsServerFrameSchema.parse({ type: "pong" }).type).toBe("pong");
  });
});
