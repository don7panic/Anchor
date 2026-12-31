// @vitest-environment happy-dom
import { buildPortfolioCheckupPrompt } from "@/utils/portfolio-checkup";
import type { PortfolioSnapshot } from "@anchor/shared";
import { describe, expect, it } from "vitest";

function createSnapshot(overrides: Partial<PortfolioSnapshot> = {}): PortfolioSnapshot {
  return {
    connectorId: "longport",
    connectorName: "Longbridge",
    connected: true,
    portfolioSupported: true,
    currency: "USD",
    positions: [],
    ...overrides,
  };
}

describe("buildPortfolioCheckupPrompt", () => {
  it("TC-F8-01: includes all 8 positions, summary metrics, and omits missing optional fields", () => {
    const snapshot = createSnapshot({
      totalMarketValue: 125000,
      cashBalance: 15000.5,
      positions: [
        {
          symbol: "AAPL",
          name: "Apple Inc.",
          quantity: 100,
          costPrice: 180,
          lastPrice: 228.5,
          marketValue: 22850,
          weightPct: 18.28,
          pnlPct: 26.94,
          currency: "USD",
        },
        {
          symbol: "NVDA",
          name: "NVIDIA Corp.",
          quantity: 150,
          costPrice: 90,
          lastPrice: 140,
          marketValue: 21000,
          weightPct: 16.8,
          pnlPct: 55.56,
          currency: "USD",
        },
        {
          symbol: "MSFT",
          quantity: 40,
          costPrice: null,
          lastPrice: 420.25,
          marketValue: 16810,
          weightPct: 13.45,
          pnlPct: undefined,
          currency: "USD",
        },
        {
          symbol: "0700.HK",
          name: "腾讯控股",
          quantity: 300,
          lastPrice: 410,
          currency: "HKD",
        },
        {
          symbol: "TSM",
          quantity: 60,
          costPrice: 150,
          lastPrice: 190,
          marketValue: 11400,
          weightPct: 9.12,
          pnlPct: 26.67,
          currency: "USD",
        },
        {
          symbol: "AMZN",
          quantity: 55,
          costPrice: 170,
          lastPrice: 210,
          marketValue: 11550,
          weightPct: 9.24,
          pnlPct: 23.53,
          currency: "USD",
        },
        {
          symbol: "GOOGL",
          quantity: 50,
          costPrice: Number.NaN,
          lastPrice: 185,
          marketValue: 9250,
          weightPct: 7.4,
          pnlPct: Number.POSITIVE_INFINITY,
          currency: "USD",
        },
        {
          symbol: "META",
          name: "Meta Platforms",
          quantity: 20,
          costPrice: 480,
          lastPrice: 590,
          marketValue: 11800,
          weightPct: 9.44,
          pnlPct: 22.92,
          currency: "USD",
        },
      ],
    });

    const prompt = buildPortfolioCheckupPrompt(snapshot);

    expect(prompt).toContain("/portfolio-review");
    expect(prompt).toContain("共 8 只");
    expect(prompt).toContain("总市值 125,000.00 USD");
    expect(prompt).toContain("现金余额 15,000.50 USD");

    for (const symbol of ["AAPL", "NVDA", "MSFT", "0700.HK", "TSM", "AMZN", "GOOGL", "META"]) {
      expect(prompt).toContain(symbol);
    }

    expect(prompt).toContain("AAPL（Apple Inc.）");
    expect(prompt).toContain("100 股");
    expect(prompt).toContain("现价 228.50 USD");
    expect(prompt).toContain("成本价 180.00 USD");
    expect(prompt).toContain("市值 22,850.00 USD");
    expect(prompt).toContain("权重 18.28%");
    expect(prompt).toContain("累计盈亏 +26.94%");

    expect(prompt).toContain("仓位集中度与相关性风险");
    expect(prompt).toContain("单标的波动与风险贡献占比");
    expect(prompt).toContain("历史最大回撤与尾部风险");
    expect(prompt).toContain("具体调仓与风控建议");

    expect(prompt).not.toContain("null");
    expect(prompt).not.toContain("undefined");
    expect(prompt).not.toContain("NaN");
    expect(prompt).not.toContain("Infinity");
  });

  it("TC-F8-05: returns empty string for empty positions and sanitizes malicious names and control characters", () => {
    expect(buildPortfolioCheckupPrompt(createSnapshot({ positions: [] }))).toBe("");

    const dirtyPrompt = buildPortfolioCheckupPrompt(
      createSnapshot({
        currency: "USD\u0007",
        positions: [
          {
            symbol: "AAPL\u0000",
            name: "Apple<script>alert(1)</script><img src=x onerror=alert(2)> Inc.\u001b\u007f",
            quantity: 10,
            lastPrice: 220,
            currency: "USD",
          },
        ],
      }),
    );

    expect(dirtyPrompt).toContain("AAPL（Apple Inc.）");
    expect(dirtyPrompt).not.toContain("<script>");
    expect(dirtyPrompt).not.toContain("<img");
    expect(dirtyPrompt).not.toContain("alert(1)");
    expect(dirtyPrompt).not.toContain("onerror");
    // Ensure no ASCII control chars other than newline (\n = 0x0a)
    for (let i = 0; i < dirtyPrompt.length; i += 1) {
      const code = dirtyPrompt.charCodeAt(i);
      if (code !== 10) {
        expect(code >= 32 && code !== 127).toBe(true);
      }
    }
  });
});
