import { describe, expect, it } from "vitest";
import { parseLongbridgePositions } from "../src/mcp/portfolio-sync.js";

describe("portfolio-sync", () => {
  it("parses nested Longbridge channels/positions and computes weights & P&L", () => {
    const raw = {
      channels: [
        {
          account_channel: "lb",
          positions: [
            {
              symbol: "AAPL.US",
              symbol_name: "Apple Inc.",
              quantity: "100",
              cost_price: "200.00",
              last_done: "250.00",
              currency: "USD",
            },
            {
              symbol: "0700.HK",
              symbol_name: "Tencent",
              quantity: 50,
              cost_price: 400,
              last_done: 500,
              currency: "HKD",
            },
          ],
        },
      ],
    };

    const positions = parseLongbridgePositions(raw);
    expect(positions).toHaveLength(2);
    expect(positions[0]).toMatchObject({
      symbol: "AAPL",
      name: "Apple Inc.",
      quantity: 100,
      costPrice: 200,
      lastPrice: 250,
      marketValue: 25000,
      pnl: 5000,
      pnlPct: 25,
      weightPct: 50,
      currency: "USD",
    });
    expect(positions[1]).toMatchObject({
      symbol: "0700.HK",
      quantity: 50,
      marketValue: 25000,
      weightPct: 50,
      currency: "HKD",
    });
  });
});
