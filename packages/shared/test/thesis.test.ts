import { describe, expect, it } from "vitest";
import {
  createThesisRequestSchema,
  deleteThesisResponseSchema,
  listThesesResponseSchema,
  sanitizeMultiLine,
  sanitizeSingleLine,
  thesisAssumptionStatusSchema,
  thesisBaselineAtSchema,
  thesisRatingSchema,
  thesisResponseSchema,
  thesisReviewOutcomeSchema,
  thesisSchema,
  thesisStatusSchema,
  updateThesisRequestSchema,
} from "../src/index.js";

describe("thesis shared contracts", () => {
  it("normalizes valid create requests, sanitizes text, and validates baselineAt (TC-SH-01)", () => {
    const parsed = createThesisRequestSchema.parse({
      symbol: " aapl ",
      name: "  Apple\u0000Inc.\t\n\u007f ",
      rating: "buy",
      coreClaim: "  第一行\u0000核心逻辑\n第二行\u0007继续\t保留制表符\u007f  ",
      assumptions: [
        {
          id: " a1 ",
          text: "  服务收入\u0001增速   维持双位数\n",
          note: "  \u0000  ",
        },
      ],
      killCriteria: ["  毛利率跌破\u001f40%  "],
      baselinePrice: 185.5,
      baselineCurrency: "USD",
      baselineAt: "2026-12-19",
      sourceSessionId: " sess_1 ",
      sourceTurnId: " turn_1 ",
    });

    expect(parsed).toEqual({
      symbol: "AAPL",
      name: "Apple Inc.",
      rating: "buy",
      coreClaim: "第一行核心逻辑\n第二行继续\t保留制表符",
      assumptions: [
        {
          id: "a1",
          text: "服务收入 增速 维持双位数",
          status: "pending",
          note: null,
        },
      ],
      killCriteria: ["毛利率跌破 40%"],
      baselinePrice: 185.5,
      baselineCurrency: "USD",
      baselineAt: "2026-12-19",
      sourceSessionId: "sess_1",
      sourceTurnId: "turn_1",
    });

    expect(thesisBaselineAtSchema.safeParse("2026-12-19").success).toBe(true);
    expect(thesisBaselineAtSchema.safeParse("2026-12-19T16:00:00Z").success).toBe(true);
    expect(thesisBaselineAtSchema.safeParse("2026-12-19T16:00:00+08:00").success).toBe(true);
    expect(thesisBaselineAtSchema.safeParse("2026-02-30").success).toBe(false);
    expect(thesisBaselineAtSchema.safeParse("2026-12-19T16:00:00").success).toBe(false);

    expect(sanitizeSingleLine("a\u0000b\nc\td\u007fe")).toBe("a b c d e");
    expect(sanitizeMultiLine("\u0000a\u0008\nb\u000b\u000c\u000e\u001f\u007f\tc")).toBe("a\nb\tc");
  });

  it("enforces paired baselinePrice and baselineCurrency (TC-SH-02)", () => {
    const base = {
      symbol: "AAPL",
      rating: "hold" as const,
      coreClaim: "等待新周期催化",
    };

    const priceOnly = createThesisRequestSchema.safeParse({
      ...base,
      baselinePrice: 180,
    });
    expect(priceOnly.success).toBe(false);
    if (!priceOnly.success) {
      expect(priceOnly.error.issues[0]?.path).toEqual(["baselineCurrency"]);
    }

    const currencyOnly = createThesisRequestSchema.safeParse({
      ...base,
      baselineCurrency: "USD",
    });
    expect(currencyOnly.success).toBe(false);
    if (!currencyOnly.success) {
      expect(currencyOnly.error.issues[0]?.path).toEqual(["baselinePrice"]);
    }

    expect(
      createThesisRequestSchema.safeParse({
        ...base,
        baselinePrice: null,
        baselineCurrency: null,
      }).success,
    ).toBe(true);

    expect(createThesisRequestSchema.safeParse(base).success).toBe(true);
  });

  it("validates finite positive baselinePrice and currency format (TC-SH-03)", () => {
    const base = {
      symbol: "NVDA",
      rating: "buy" as const,
      coreClaim: "算力资本开支延续",
    };

    for (const invalidPrice of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        createThesisRequestSchema.safeParse({
          ...base,
          baselinePrice: invalidPrice,
          baselineCurrency: "USD",
        }).success,
      ).toBe(false);
    }

    for (const validCurrency of ["USD", "HKD", "CNY", "USDT"]) {
      expect(
        createThesisRequestSchema.safeParse({
          ...base,
          baselinePrice: 100,
          baselineCurrency: validCurrency,
        }).success,
      ).toBe(true);
    }

    for (const invalidCurrency of ["us", "123", "US", "USDX"]) {
      expect(
        createThesisRequestSchema.safeParse({
          ...base,
          baselinePrice: 100,
          baselineCurrency: invalidCurrency,
        }).success,
      ).toBe(false);
    }
  });

  it("rejects oversized text, oversized arrays, and duplicate assumption ids (TC-SH-04)", () => {
    const base = {
      symbol: "MSFT",
      rating: "buy" as const,
      coreClaim: "云业务持续扩张",
    };

    expect(
      createThesisRequestSchema.safeParse({
        ...base,
        coreClaim: "a".repeat(1001),
      }).success,
    ).toBe(false);

    expect(
      createThesisRequestSchema.safeParse({
        ...base,
        assumptions: Array.from({ length: 11 }, (_, i) => ({
          id: `a${i}`,
          text: `假设 ${i}`,
        })),
      }).success,
    ).toBe(false);

    expect(
      createThesisRequestSchema.safeParse({
        ...base,
        killCriteria: Array.from({ length: 11 }, (_, i) => `红线 ${i}`),
      }).success,
    ).toBe(false);

    const dupCreate = createThesisRequestSchema.safeParse({
      ...base,
      assumptions: [
        { id: "dup", text: "第一条" },
        { id: "dup", text: "第二条" },
      ],
    });
    expect(dupCreate.success).toBe(false);
    if (!dupCreate.success) {
      expect(dupCreate.error.issues[0]?.path).toEqual(["assumptions"]);
    }

    const dupUpdate = updateThesisRequestSchema.safeParse({
      assumptions: [
        { id: "dup", text: "第一条" },
        { id: "dup", text: "第二条" },
      ],
    });
    expect(dupUpdate.success).toBe(false);
    if (!dupUpdate.success) {
      expect(dupUpdate.error.issues[0]?.path).toEqual(["assumptions"]);
    }
  });

  it("rejects empty update requests and accepts partial updates (TC-SH-05)", () => {
    expect(updateThesisRequestSchema.safeParse({}).success).toBe(false);
    expect(updateThesisRequestSchema.safeParse({ rating: undefined }).success).toBe(false);

    const assumptionsOnly = updateThesisRequestSchema.parse({
      assumptions: [{ id: "a1", text: "毛利率稳定", status: "confirmed", note: "Q3 已验证" }],
    });
    expect(assumptionsOnly.assumptions?.[0]).toEqual({
      id: "a1",
      text: "毛利率稳定",
      status: "confirmed",
      note: "Q3 已验证",
    });

    const archivePatch = updateThesisRequestSchema.parse({
      status: "archived",
      reviewOutcome: "right_logic_profit",
      reviewNote: "  核心假设逐一兑现\n按纪律止盈  ",
    });
    expect(archivePatch).toEqual({
      status: "archived",
      reviewOutcome: "right_logic_profit",
      reviewNote: "核心假设逐一兑现\n按纪律止盈",
    });

    expect(
      updateThesisRequestSchema.parse({
        reviewNote: "   ",
      }).reviewNote,
    ).toBeNull();
  });

  it("exports enums and validates response DTO schemas strictly", () => {
    expect(thesisRatingSchema.options).toEqual(["buy", "hold", "avoid", "neutral"]);
    expect(thesisStatusSchema.options).toEqual(["active", "archived"]);
    expect(thesisAssumptionStatusSchema.options).toEqual([
      "pending",
      "confirmed",
      "challenged",
      "invalidated",
    ]);
    expect(thesisReviewOutcomeSchema.options).toEqual([
      "right_logic_profit",
      "lucky_profit",
      "wrong_logic_loss",
      "discipline_breach",
    ]);

    const record = {
      id: "thesis_0123456789ab",
      symbol: "AAPL",
      name: "Apple Inc.",
      rating: "buy" as const,
      coreClaim: "生态现金流稳健",
      assumptions: [{ id: "a1", text: "服务占比提升", status: "pending" as const }],
      killCriteria: ["核心地区销量大幅下滑"],
      baselinePrice: 185,
      baselineCurrency: "USD",
      baselineAt: "2026-12-19T16:00:00Z",
      sourceSessionId: null,
      sourceTurnId: null,
      status: "active" as const,
      reviewOutcome: null,
      reviewNote: null,
      createdAt: "2026-12-19T16:00:00.000Z",
      updatedAt: "2026-12-19T16:00:00.000Z",
      archivedAt: null,
    };

    expect(thesisSchema.parse(record)).toEqual(record);
    expect(listThesesResponseSchema.parse({ theses: [record] }).theses).toHaveLength(1);
    expect(thesisResponseSchema.parse({ thesis: record }).thesis.id).toBe(record.id);
    expect(deleteThesisResponseSchema.parse({ id: record.id, deleted: true })).toEqual({
      id: record.id,
      deleted: true,
    });
    expect(thesisResponseSchema.safeParse({ thesis: record, extra: 1 }).success).toBe(false);
  });
});
