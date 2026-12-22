import { describe, expect, it } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import {
  ID,
  NAME_CHARS,
  PATH,
  REFERENCE_EXAMPLES,
  ReferenceResolutionError,
  createRepositoryReferenceSource,
  holdsReference,
  referenceTo,
  resolveEvidencePath,
  resolveReferences,
} from "../src/mcp/references.js";

describe("references", () => {
  it("exports ev_<8hex> ID regex, PATH regex, and reference helpers", () => {
    expect(ID.test("ev_1a2b3c4d")).toBe(true);
    expect(ID.test("e1")).toBe(false);
    expect(ID.test("ev_1234")).toBe(false);
    expect(ID.test("ev_123456789")).toBe(false);
    expect(ID.test("ev_ABCDEF12")).toBe(false);

    expect(PATH.test("closes[-60:]")).toBe(true);
    expect(PATH.test("facts.us_gaap.Revenues[0]")).toBe(true);
    expect(PATH.test("bad..path")).toBe(false);

    expect(referenceTo("ev_a1b2c3d4")).toBe('{"ref":"ev_a1b2c3d4"}');
    expect(referenceTo("ev_a1b2c3d4", "closes[-60:]")).toBe(
      '{"ref":"ev_a1b2c3d4","path":"closes[-60:]"}',
    );
    expect(REFERENCE_EXAMPLES.column).toBe('{"ref":"ev_a1b2c3d4","path":"closes"}');
    expect(REFERENCE_EXAMPLES.value).toBe('{"ref":"ev_a1b2c3d4","path":"closes[-1]"}');
  });

  describe("TC-MCP-02: cross-session isolation, invalid paths, and invalid IDs", () => {
    it("isolates evidence across sessions and throws structured errors for missing/invalid paths and IDs", () => {
      const repo = new AnchorRepository(":memory:");
      try {
        repo.createSession({ id: "S1", title: "Session 1", preferredAgent: "agy" });
        repo.createSession({ id: "S2", title: "Session 2", preferredAgent: "agy" });

        const record = repo.recordEvidence({
          sessionId: "S1",
          kind: "data",
          source: "yahoo:price_history",
          title: "AAPL history",
          asOf: "2026-12-19T00:00:00.000Z",
          summary: "AAPL closes",
          rawPayload: {
            ticker: "AAPL",
            closes: [100, 102, 101, 105, 108],
          },
        });

        const s1Source = createRepositoryReferenceSource(repo, "S1");
        const s2Source = createRepositoryReferenceSource(repo, "S2");

        // 1. Cross-session lookup in S2 must fail with EVIDENCE_NOT_FOUND
        try {
          resolveReferences({ prices: { ref: record.evidenceId, path: "closes" } }, s2Source);
          expect.unreachable("Expected cross-session reference lookup to throw");
        } catch (error) {
          expect(error).toBeInstanceOf(ReferenceResolutionError);
          const refErr = error as ReferenceResolutionError;
          expect(refErr.code).toBe("EVIDENCE_NOT_FOUND");
          expect(refErr.evidenceId).toBe(record.evidenceId);
          expect(refErr.message).toContain("not found");
        }

        // 2. Non-existent field path in S1 must fail with PATH_NOT_FOUND
        try {
          resolveReferences(
            { prices: { ref: record.evidenceId, path: "nonexistent.field[0]" } },
            s1Source,
          );
          expect.unreachable("Expected missing field path to throw");
        } catch (error) {
          expect(error).toBeInstanceOf(ReferenceResolutionError);
          const refErr = error as ReferenceResolutionError;
          expect(refErr.code).toBe("PATH_NOT_FOUND");
          expect(refErr.evidenceId).toBe(record.evidenceId);
          expect(refErr.path).toBe("nonexistent.field[0]");
          expect(refErr.message).toContain("has no field nonexistent");
        }

        // 3. Non-compliant ID { ref: "e1", path: "closes" } must fail with INVALID_EVIDENCE_ID
        try {
          resolveReferences({ prices: { ref: "e1", path: "closes" } }, s1Source);
          expect.unreachable("Expected non-compliant ID to throw");
        } catch (error) {
          expect(error).toBeInstanceOf(ReferenceResolutionError);
          const refErr = error as ReferenceResolutionError;
          expect(refErr.code).toBe("INVALID_EVIDENCE_ID");
          expect(refErr.evidenceId).toBe("e1");
          expect(refErr.message).toContain("invalid evidence ID");
        }
      } finally {
        repo.close();
      }
    });
  });

  it("resolves nested objects, arrays, slices, negative indexes, leading dots, and labels", () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 + i);
    const source = {
      payload(id: string) {
        if (id === "ev_11111111") {
          return {
            payload: {
              ticker: "NVDA",
              closes,
              periods: [{ lines: [10, 20, 30] }, { lines: [40, 50, 60] }],
            },
          };
        }
        return undefined;
      },
    };

    const resolved = resolveReferences(
      {
        last60: { ref: "ev_11111111", path: "closes[-60:]" },
        firstTwo: { ref: "ev_11111111", path: "closes[:2]" },
        middle: { ref: "ev_11111111", path: "closes[2:4]" },
        lastClose: { ref: "ev_11111111", path: ".closes[-1]" },
        nestedLine: { ref: "ev_11111111", path: "periods[1].lines[0]" },
        tickerPrefix: { ref: "ev_11111111", path: "ticker[0:2]" },
        labeled: { ref: "ev_11111111", label: "NVDA" },
        whole: [{ ref: "ev_11111111" }, "literal", 42, null],
      },
      source,
    );

    expect(resolved.inputs).toEqual(["ev_11111111"]);
    const val = resolved.value as Record<string, unknown>;
    expect(val.last60).toEqual(closes.slice(-60));
    expect(val.firstTwo).toEqual([100, 101]);
    expect(val.middle).toEqual([102, 103]);
    expect(val.lastClose).toBe(179);
    expect(val.nestedLine).toBe(40);
    expect(val.tickerPrefix).toBe("NV");
    expect((val.labeled as Record<string, unknown>).label).toBe("NVDA");
    expect((val.labeled as Record<string, unknown>).ticker).toBe("NVDA");
    expect((val.whole as unknown[])[1]).toBe("literal");
    expect((val.whole as unknown[])[2]).toBe(42);
    expect((val.whole as unknown[])[3]).toBeNull();
  });

  it("throws structured errors for malformed references, invalid paths, and bounds/slice errors", () => {
    const source = {
      payload(id: string) {
        if (id === "ev_aaaaaaaa") {
          return {
            payload: {
              closes: [10, 20, 30],
              ticker: "AAPL",
              count: 3,
              nested: { value: null },
            },
          };
        }
        if (id === "ev_bbbbbbbb") {
          return { payload: [1, 2, 3] };
        }
        return undefined;
      },
    };

    const expectErrorCode = (fn: () => unknown, code: string) => {
      try {
        fn();
        expect.unreachable(`Expected error with code ${code}`);
      } catch (error) {
        expect(error).toBeInstanceOf(ReferenceResolutionError);
        expect((error as ReferenceResolutionError).code).toBe(code);
      }
    };

    // Non-string ref
    expectErrorCode(() => resolveReferences({ ref: 123 }, source), "INVALID_EVIDENCE_ID");
    // Extra keys on ref object
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes", extra: true }, source),
      "INVALID_REFERENCE",
    );
    // Both path and label
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes", label: "AAPL" }, source),
      "INVALID_REFERENCE",
    );
    // Non-string path
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: 123 }, source),
      "INVALID_PATH",
    );
    // Invalid label (empty / too long / non-string)
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", label: "   " }, source),
      "INVALID_REFERENCE",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", label: "x".repeat(NAME_CHARS + 1) }, source),
      "INVALID_REFERENCE",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", label: 42 }, source),
      "INVALID_REFERENCE",
    );
    // Label applied to non-record payload (array)
    expectErrorCode(
      () => resolveReferences({ ref: "ev_bbbbbbbb", label: "LIST" }, source),
      "INVALID_REFERENCE",
    );

    // Invalid path syntax
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "." }, source),
      "INVALID_PATH",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes[bad]" }, source),
      "INVALID_PATH",
    );
    // Slice on non-array/non-string
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "count[0:1]" }, source),
      "INVALID_PATH",
    );
    // Empty slice on array and string
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes[5:10]" }, source),
      "EMPTY_SLICE",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "ticker[10:20]" }, source),
      "EMPTY_SLICE",
    );
    // Field access on array, primitive, and null
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes.foo" }, source),
      "PATH_NOT_FOUND",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "count.foo" }, source),
      "PATH_NOT_FOUND",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "nested.value.foo" }, source),
      "PATH_NOT_FOUND",
    );
    // Index on non-array
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "count[0]" }, source),
      "INVALID_PATH",
    );
    // Index out of bounds (positive and negative)
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes[99]" }, source),
      "INDEX_OUT_OF_BOUNDS",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "closes[-99]" }, source),
      "INDEX_OUT_OF_BOUNDS",
    );
    // Inherited prototype properties must not resolve (Object.hasOwn guard)
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "constructor" }, source),
      "PATH_NOT_FOUND",
    );
    expectErrorCode(
      () => resolveReferences({ ref: "ev_aaaaaaaa", path: "toString" }, source),
      "PATH_NOT_FOUND",
    );
    // Direct resolveEvidencePath with invalid ID
    expectErrorCode(() => resolveEvidencePath("bad_id", { a: 1 }, "a"), "INVALID_EVIDENCE_ID");
  });

  it("detects references anywhere in nested arguments via holdsReference", () => {
    expect(holdsReference({ ref: "ev_12345678" })).toBe(true);
    expect(holdsReference({ nested: [{ ref: "e1" }] })).toBe(true);
    expect(holdsReference({ a: [1, 2, { b: "ok" }] })).toBe(false);
    expect(holdsReference("plain")).toBe(false);
    expect(holdsReference(null)).toBe(false);
  });

  it("rejects dangerous own keys and inherited fields in arguments and resolved payloads", () => {
    const emptySource = { payload: () => undefined };
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const malicious = { nested: [{ [key]: { dates: ["2025-07-09"], closes: [50] } }] };
      expect(() => resolveReferences(malicious, emptySource)).toThrow(
        expect.objectContaining({ code: "INVALID_REFERENCE" }),
      );
      const source = { payload: () => ({ payload: malicious }) };
      expect(() => resolveReferences({ ref: "ev_12345678" }, source)).toThrow(
        expect.objectContaining({ code: "INVALID_REFERENCE" }),
      );
      expect(() => resolveEvidencePath("ev_12345678", { [key]: 1 }, key)).toThrow(
        expect.objectContaining({ code: "PATH_NOT_FOUND" }),
      );
    }
    const inherited = Object.create({ dates: ["2025-07-09"], closes: [50] });
    expect(() => resolveReferences({ series: inherited }, emptySource)).toThrow(
      expect.objectContaining({ code: "INVALID_REFERENCE" }),
    );
    const { value } = resolveReferences({ nested: { price: 50 } }, emptySource);
    expect(Object.getPrototypeOf(value)).toBeNull();
    expect(Object.getPrototypeOf((value as { nested: unknown }).nested)).toBeNull();
    const evidence = { ref: "literal-data", label: "original" };
    const resolved = resolveReferences(
      { ref: "ev_12345678", label: "renamed" },
      {
        payload: () => ({ payload: evidence }),
      },
    );
    expect(resolved.value).toEqual({ ref: "literal-data", label: "renamed" });
    expect(resolved.inputs).toEqual(["ev_12345678"]);
  });
});
