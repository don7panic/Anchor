import { humanizePayloadField, lookupMetricHelp } from "@/utils/finance-glossary";
import {
  buildSuggestedFollowups,
  extractMarkdownHeadings,
  extractQuickSummary,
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
});
