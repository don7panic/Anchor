import type { EvidenceRecord } from "@anchor/shared";
import { describe, expect, it } from "vitest";
import { extractFinalReport, extractResearchOverview } from "../src/acp/final-report.js";
import { requireReport } from "../src/orchestrator/run-manager.js";

const data: EvidenceRecord = {
  evidenceId: "ev_aaaa1111",
  sessionId: "session",
  kind: "data",
  source: "yahoo:quote",
  title: "Quote",
  summary: "Quote",
  asOf: "2026-01-01",
  createdAt: "2026-01-01",
  contentHash: "hash",
  rawPayload: { price: 123 },
};
const compute: EvidenceRecord = {
  ...data,
  evidenceId: "ev_bbbb2222",
  kind: "compute",
  rawPayload: { value: 999999, inputEvidenceIds: [data.evidenceId] },
};
it("requires end_turn and direct data citation without missing references (Plan exempt from data minimum)", () => {
  expect(() =>
    requireReport({ stopReason: "end_turn", finalMessage: "[ev_bbbb2222]" }, [data, compute]),
  ).toThrow("证据不足");
  expect(() =>
    requireReport({ stopReason: "end_turn", finalMessage: "[ev_aaaa1111] [ev_cccc3333]" }, [data]),
  ).toThrow("证据不足");
  expect(() =>
    requireReport({ stopReason: "max_tokens", finalMessage: "[ev_aaaa1111]" }, [data]),
  ).toThrow("报告未完成");
  expect(() =>
    requireReport({ stopReason: "end_turn", finalMessage: "[ev_aaaa1111]" }, [data]),
  ).not.toThrow();
  expect(() =>
    requireReport({ stopReason: "end_turn", finalMessage: "Plan" }, [], true),
  ).not.toThrow();
});

describe("explicit final report boundary", () => {
  it("extracts only the closed report across chunks, excluding diagnostics", () => {
    expect(
      extractFinalReport([
        { text: "startup" },
        { text: "<anchor-", messageId: "final" },
        { text: "final>\n# Conclusion\n</anchor-", messageId: "final" },
        { text: "final>", messageId: "final" },
        { text: "diagnostic" },
      ]),
    ).toBe("# Conclusion");
  });
  it.each([
    "plain",
    "<anchor-final>unfinished",
    "<anchor-final> </anchor-final>",
    "<anchor-final>a</anchor-final><anchor-final>b</anchor-final>",
    "</anchor-final><anchor-final>a</anchor-final>",
  ])("rejects malformed %s", (text) => {
    expect(extractFinalReport([{ text }])).toBe("");
  });
  it("isolates malformed optional metadata from the original final-report gate", () => {
    const final = "<anchor-final>Report [ev_aaaa1111]</anchor-final>";
    for (const suffix of [
      '<anchor-overview>{"summary":"<anchor-final>"}</anchor-overview>',
      '<anchor-overview>{"summary":"</anchor-final>"}</anchor-overview>',
      "<anchor-overview>{bad}</anchor-overview>",
      "<anchor-overview>{",
      "<anchor-overview>{}</anchor-overview><anchor-overview>{}</anchor-overview>",
    ]) {
      const chunks = [
        { text: final, messageId: "report" },
        { text: suffix, messageId: "report" },
      ];
      expect(extractFinalReport(chunks)).toBe("Report [ev_aaaa1111]");
      expect(extractResearchOverview(chunks)).toBeUndefined();
      expect(() =>
        requireReport({ stopReason: "end_turn", finalMessage: extractFinalReport(chunks) }, [data]),
      ).not.toThrow();
    }
    for (const text of [
      `${final}<anchor-overview>{}</anchor-overview><anchor-final>second</anchor-final>`,
      `${final}<anchor-final>second</anchor-final><anchor-overview>{}</anchor-overview>`,
      "<anchor-final>unclosed<anchor-overview><anchor-final>nested</anchor-final>",
      "<anchor-final>unclosed<anchor-overview></anchor-final>",
      "<anchor-overview><anchor-final>metadata only</anchor-final></anchor-overview>",
    ])
      expect(extractFinalReport([{ text }])).toBe("");
  });
  it("does not join different identified messages", () => {
    expect(
      extractFinalReport([
        { text: "<anchor-final>one", messageId: "1" },
        { text: "two</anchor-final>", messageId: "2" },
      ]),
    ).toBe("");
  });
  it("ignores literal metadata boundaries and final markers within JSON strings", () => {
    const final = "<anchor-final>Report [ev_aaaa1111]</anchor-final>";
    const metadata = JSON.stringify({
      summary: 'quote " backslash \\ </anchor-overview><anchor-final>',
    });
    const suffix = `<anchor-overview>${metadata}</anchor-overview>`;
    for (const messageId of ["report", undefined]) {
      const chunks = [final, ...suffix].map((text) => ({
        text,
        ...(messageId === undefined ? {} : { messageId }),
      }));
      expect(extractFinalReport(chunks)).toBe("Report [ev_aaaa1111]");
      expect(extractResearchOverview(chunks)).toBeUndefined();
      expect(extractFinalReport([...chunks, { text: "<anchor-final>second</anchor-final>" }])).toBe(
        "",
      );
    }
  });
  it("keeps later final markers visible when metadata is incomplete or belongs to another message", () => {
    const final = "<anchor-final>Report</anchor-final>";
    const second = "<anchor-final>second</anchor-final>";
    for (const opening of [
      "<anchor-overview>{",
      '<anchor-overview>{"summary":"',
      "<anchor-overview>",
    ]) {
      for (const ending of ["", "</anchor-overview>", '"}</anchor-overview>']) {
        expect(
          extractFinalReport([
            { text: final + opening, messageId: "report" },
            { text: second + ending, messageId: "second" },
          ]),
        ).toBe("");
      }
      expect(extractFinalReport([{ text: final + opening }, { text: second }])).toBe("");
    }
    // An unidentified second chunk may complete syntactically valid JSON by accident.
    expect(
      extractFinalReport([
        { text: `${final}<anchor-overview>{"summary":"` },
        { text: `${second}"}</anchor-overview>` },
      ]),
    ).toBe("");
    expect(
      extractFinalReport([
        { text: `${final}<anchor-overview>{"summary":"`, messageId: "report" },
        { text: `${second}"}</anchor-overview>` },
      ]),
    ).toBe("");
    for (const text of [
      "<anchor-overview><anchor-final>stray",
      "<anchor-overview><anchor-final>duplicate</anchor-final></anchor-overview>",
      "<anchor-overview>{}</anchor-overview><anchor-overview><anchor-final>",
    ]) {
      expect(extractFinalReport([{ text: final + text }])).toBe("");
    }
    const metadata = '<anchor-overview>{"version":1}</anchor-overview>';
    expect(
      extractFinalReport([
        { text: final, messageId: "report" },
        { text: metadata, messageId: "other" },
      ]),
    ).toBe("Report");
    expect(
      extractResearchOverview([
        { text: final, messageId: "report" },
        { text: metadata, messageId: "other" },
      ]),
    ).toBeUndefined();
    expect(
      extractResearchOverview([{ text: final, messageId: "report" }, { text: metadata }]),
    ).toBeUndefined();
    expect(
      extractResearchOverview([{ text: final }, { text: metadata, messageId: "other" }]),
    ).toBeUndefined();
    expect(extractResearchOverview([{ text: final }, { text: metadata }])).toEqual({ version: 1 });
    expect(
      extractResearchOverview([
        { text: "<anchor-final>Report", messageId: "report" },
        { text: "</anchor-final>" },
        { text: metadata },
      ]),
    ).toBeUndefined();
  });

  it("extracts <anchor-overview> JSON wrapped in ```json code fences (TC-B9)", () => {
    const final = "<anchor-final>Report [ev_aaaa1111]</anchor-final>";
    const fenced = `<anchor-overview>\n\`\`\`json\n{"version":1,"verdict":{"rating":"buy","summary":"Strong","evidenceIds":["ev_aaaa1111"]}}\n\`\`\`\n</anchor-overview>`;
    expect(extractFinalReport([{ text: `${final}\n${fenced}` }])).toBe("Report [ev_aaaa1111]");
    expect(extractResearchOverview([{ text: `${final}\n${fenced}` }])).toEqual({
      version: 1,
      verdict: { rating: "buy", summary: "Strong", evidenceIds: ["ev_aaaa1111"] },
    });
  });
});
