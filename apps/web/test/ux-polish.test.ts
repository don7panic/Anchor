import { humanizePayloadField, lookupMetricHelp } from "@/utils/finance-glossary";
import { formatFixed, formatPercent } from "@/utils/format";
import {
  buildSuggestedFollowups,
  extractMarkdownHeadings,
  extractQuickSummary,
  formatHeaderSessionTitle,
} from "@/utils/report-helpers";
import { hasNonAscii, matchSymbolAliases } from "@/utils/symbol-aliases";
import { describe, expect, it } from "vitest";

describe("UX polish helpers", () => {
  it("resolves Chinese aliases for US and HK equities", () => {
    expect(hasNonAscii("英伟达")).toBe(true);
    expect(hasNonAscii("NVDA")).toBe(false);
    expect(matchSymbolAliases("英伟达")[0]?.symbol).toBe("NVDA");
    expect(matchSymbolAliases("腾讯")[0]?.symbol).toBe("0700.HK");
    expect(matchSymbolAliases("阿里").map((x) => x.symbol)).toContain("9988.HK");
  });

  it("provides plain-Chinese glossary help and humanizes evidence payload fields", () => {
    expect(lookupMetricHelp("市盈率 (TTM)")?.title).toContain("Trailing P/E");
    expect(lookupMetricHelp("最大回撤")?.summary).toContain("最高点");
    expect(humanizePayloadField("marketCap", 3_390_000_000_000, "USD")).toEqual({
      label: "总市值",
      value: "3.39万亿 USD",
      hidden: false,
    });
    expect(humanizePayloadField("trailingPE", 14.8)).toEqual({
      label: "市盈率 (TTM)",
      value: "14.8×",
      hidden: false,
    });
    expect(humanizePayloadField("marketTimeKnown", "true").hidden).toBe(true);
  });

  it("extracts headings, quick summaries, and tailored follow-up suggestions", () => {
    const md = [
      "## 一、核心结论",
      "- 英伟达当前估值具备一定支撑，但短期波动偏高。[ev_11111111]",
      "- 需关注下一季度数据中心毛利率变化。",
      "## 二、估值分析",
      "### 2.1 市盈率",
    ].join("\n");
    const headings = extractMarkdownHeadings(md);
    expect(headings.map((h) => h.text)).toEqual(["一、核心结论", "二、估值分析", "2.1 市盈率"]);
    const summary = extractQuickSummary(md);
    expect(summary?.bullets.length).toBe(2);
    expect(summary?.bullets[0]).not.toContain("ev_11111111");

    const chips = buildSuggestedFollowups({ ticker: "NVDA", hasDataGap: true });
    expect(chips.length).toBe(4);
    expect(chips[0]).toContain("NVDA");
    expect(chips[3]).toContain("数据缺口");
  });

  it("formats signed percentages with fixed two decimals, thousands separators, and safe zero handling", () => {
    // TC-FMT-01
    expect(formatPercent(0)).toBe("0.00%");
    expect(formatPercent(-1)).toBe("-1.00%");
    expect(formatPercent(1.5)).toBe("+1.50%");
    expect(formatPercent(-0)).toBe("0.00%");
    expect(formatPercent(-0.001)).toBe("0.00%");
    expect(formatPercent(0.001)).toBe("0.00%");

    // TC-FMT-02
    expect(formatPercent(1234.5)).toBe("+1,234.50%");
    expect(formatPercent(-1000)).toBe("-1,000.00%");

    // TC-FMT-03
    expect(formatPercent(0, false)).toBe("0%");
    expect(formatPercent(10, false)).toBe("10%");
    expect(formatPercent(12.5, false)).toBe("12.5%");

    // TC-FMT-04
    expect(formatFixed(1234.5)).toBe("1,234.50");
    expect(formatFixed(0)).toBe("0.00");
    expect(formatFixed(-0)).toBe("0.00");
    expect(formatFixed(null)).toBe("—");
    expect(formatFixed(undefined)).toBe("—");
  });

  it("deduplicates leading ticker prefix from header session titles", () => {
    // TC-TITLE-01
    expect(formatHeaderSessionTitle("0700.HK 研究分析", "0700.HK")).toBe("研究分析");
    // TC-TITLE-02
    expect(formatHeaderSessionTitle("0700.HK · 腾讯控股估值", "0700.HK")).toBe("腾讯控股估值");
    expect(formatHeaderSessionTitle("0700.hk: 估值拆解", "0700.HK")).toBe("估值拆解");
    // TC-TITLE-03
    expect(formatHeaderSessionTitle("0700.HK", "0700.HK")).toBe("研究分析");
    expect(formatHeaderSessionTitle("0700.HK · ", "0700.HK")).toBe("研究分析");
    // TC-TITLE-04
    expect(formatHeaderSessionTitle("腾讯基本面与估值", "0700.HK")).toBe("腾讯基本面与估值");
    // Non-separator suffix must not be stripped
    expect(formatHeaderSessionTitle("NVDA2026 财报分析", "NVDA")).toBe("NVDA2026 财报分析");
    // Empty / missing ticker handling
    expect(formatHeaderSessionTitle("", "0700.HK")).toBe("研究分析");
    expect(formatHeaderSessionTitle("宏观流动性观察", null)).toBe("宏观流动性观察");
  });
});
