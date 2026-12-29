import { describe, expect, it } from "vitest";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  classifyMarket,
  expectedMarketTitle,
  expectedMarketUrl,
  isSameInstrument,
  normalizeSymbol,
} from "../src/mcp/providers/symbol-normalizer.js";

describe("symbol-normalizer", () => {
  it("SN-01: normalizes A-share symbols across SH/SS/SZ/BJ suffix and prefix forms", () => {
    for (const raw of ["600519.SH", "600519.SS", "sh600519", "SH600519", " 600519.sh "]) {
      const result = normalizeSymbol(raw);
      expect(result.market).toBe("a_share");
      expect(result.exchange).toBe("SH");
      expect(result.canonical).toBe("600519.SS");
      expect(result.currency).toBe("CNY");
      expect(result.exchangeTimezone).toBe("Asia/Shanghai");
      expect(result.regularCloseLocal).toBe("15:00");
      expect(result.perYear).toBe(252);
      expect(result.providers.yahoo).toBe("600519.SS");
      expect(result.providers.tencent).toBe("sh600519");
      expect(result.providers.eastmoneySecid).toBe("1.600519");
      expect(result.providers.stockApi).toBe("SH600519");
      expect(result.providers.sinaUs).toBeNull();
      expect(result.providers.okx).toBeNull();
      expect(result.providers.binance).toBeNull();
    }

    const sz = normalizeSymbol("000001.SZ");
    expect(sz.market).toBe("a_share");
    expect(sz.exchange).toBe("SZ");
    expect(sz.canonical).toBe("000001.SZ");
    expect(sz.providers.tencent).toBe("sz000001");
    expect(sz.providers.eastmoneySecid).toBe("0.000001");
    expect(sz.providers.stockApi).toBe("SZ000001");

    const szPrefix = normalizeSymbol("sz000001");
    expect(szPrefix.canonical).toBe("000001.SZ");

    const bj = normalizeSymbol("830799.BJ");
    expect(bj.market).toBe("a_share");
    expect(bj.exchange).toBe("BJ");
    expect(bj.canonical).toBe("830799.BJ");
    expect(bj.providers.yahoo).toBe("830799.BJ");
    expect(bj.providers.tencent).toBeNull();
    expect(bj.providers.stockApi).toBeNull();
    expect(bj.providers.eastmoneySecid).toBe("0.830799");
  });

  it("SN-02: normalizes Hong Kong 4-digit and 5-digit stock codes", () => {
    for (const raw of ["0700.HK", "00700.HK", "700.HK", "hk00700", "HK0700"]) {
      const result = normalizeSymbol(raw);
      expect(result.market).toBe("hk_equity");
      expect(result.canonical).toBe("0700.HK");
      expect(result.baseCode).toBe("00700");
      expect(result.currency).toBe("HKD");
      expect(result.exchangeTimezone).toBe("Asia/Hong_Kong");
      expect(result.regularCloseLocal).toBe("16:00");
      expect(result.perYear).toBe(252);
      expect(result.providers.yahoo).toBe("0700.HK");
      expect(result.providers.tencent).toBe("hk00700");
      expect(result.providers.eastmoneySecid).toBe("116.00700");
      expect(result.providers.stockApi).toBe("HK00700");
    }

    const fiveDigit = normalizeSymbol("12345.HK");
    expect(fiveDigit.canonical).toBe("12345.HK");
    expect(fiveDigit.providers.tencent).toBe("hk12345");
    expect(fiveDigit.providers.eastmoneySecid).toBe("116.12345");

    expect(() => normalizeSymbol("0000.HK")).toThrow(DataSourceError);
  });

  it("SN-03: normalizes US equity symbols including .US suffix and share classes", () => {
    for (const raw of ["AAPL", "aapl.us", "AAPL.US"]) {
      const result = normalizeSymbol(raw);
      expect(result.market).toBe("us_equity");
      expect(result.canonical).toBe("AAPL");
      expect(result.currency).toBe("USD");
      expect(result.exchangeTimezone).toBe("America/New_York");
      expect(result.regularCloseLocal).toBe("16:00");
      expect(result.perYear).toBe(252);
      expect(result.providers.yahoo).toBe("AAPL");
      expect(result.providers.sinaUs).toBe("AAPL");
      expect(result.providers.eastmoneySearch).toBe("AAPL");
    }

    for (const raw of ["BRK-B", "BRK.B", "brk.b.us"]) {
      const result = normalizeSymbol(raw);
      expect(result.market).toBe("us_equity");
      expect(result.canonical).toBe("BRK-B");
      expect(result.providers.yahoo).toBe("BRK-B");
      expect(result.providers.sinaUs).toBe("BRK.B");
      expect(result.providers.eastmoneySearch).toBe("BRK_B");
    }
  });

  it("SN-04: normalizes crypto symbols and preserves requested quote currency", () => {
    const btcUsd = normalizeSymbol("BTC-USD");
    expect(btcUsd.market).toBe("crypto");
    expect(btcUsd.canonical).toBe("BTC-USD");
    expect(btcUsd.quoteCurrency).toBe("USD");
    expect(btcUsd.currency).toBe("USD");
    expect(btcUsd.exchangeTimezone).toBe("UTC");
    expect(btcUsd.perYear).toBe(365);
    expect(btcUsd.providers.yahoo).toBe("BTC-USD");
    expect(btcUsd.providers.okx).toBe("BTC-USDT");
    expect(btcUsd.providers.binance).toBe("BTCUSDT");

    const btcUsdt = normalizeSymbol("BTC-USDT");
    expect(btcUsdt.canonical).toBe("BTC-USDT");
    expect(btcUsdt.quoteCurrency).toBe("USDT");
    expect(btcUsdt.currency).toBe("USDT");
    expect(btcUsdt.providers.yahoo).toBe("BTC-USD");
    expect(btcUsdt.providers.okx).toBe("BTC-USDT");
    expect(btcUsdt.providers.binance).toBe("BTCUSDT");

    for (const raw of ["ETHUSDT", "ETH/USDT", "eth-usdt"]) {
      const eth = normalizeSymbol(raw);
      expect(eth.market).toBe("crypto");
      expect(eth.canonical).toBe("ETH-USDT");
      expect(eth.quoteCurrency).toBe("USDT");
      expect(eth.providers.yahoo).toBe("ETH-USD");
      expect(eth.providers.okx).toBe("ETH-USDT");
      expect(eth.providers.binance).toBe("ETHUSDT");
    }
  });

  it("SN-05: classifies indices/futures/FX as index_or_other and rejects invalid/traversal inputs", () => {
    for (const raw of ["^VIX", "^GSPC", "^HSI", "GC=F", "EURUSD=X"]) {
      const result = normalizeSymbol(raw);
      expect(result.market).toBe("index_or_other");
      expect(classifyMarket(raw)).toBe("index_or_other");
      expect(result.canonical).toBe(raw);
      expect(result.currency).toBeNull();
      expect(result.exchangeTimezone).toBeNull();
      expect(result.providers.yahoo).toBe(raw);
      expect(result.providers.tencent).toBeNull();
      expect(result.providers.eastmoneySecid).toBeNull();
      expect(result.providers.sinaUs).toBeNull();
      expect(result.providers.okx).toBeNull();
      expect(result.providers.binance).toBeNull();
    }

    for (const invalid of [
      "",
      "   ",
      "../etc",
      "../../passwd",
      "/AAPL",
      "AAPL/",
      ".AAPL",
      "AAPL.",
      "AAPL?foo=1",
      "A".repeat(33),
      "123456",
      "FOO/BAR",
    ]) {
      expect(() => normalizeSymbol(invalid)).toThrow(DataSourceError);
    }
  });

  it("checks cross-provider instrument identity via isSameInstrument", () => {
    expect(isSameInstrument("600519.SH", "sh600519")).toBe(true);
    expect(isSameInstrument("0700.HK", "hk00700")).toBe(true);
    expect(isSameInstrument("BRK-B", "BRK.B")).toBe(true);
    expect(isSameInstrument("BTC-USD", "BTC-USDT")).toBe(true);
    expect(isSameInstrument("BTC-USD", "BTCUSDT")).toBe(true);
    expect(isSameInstrument("BTC-USD", "ETH-USDT")).toBe(false);
    expect(isSameInstrument("600519.SH", "000001.SZ")).toBe(false);
  });

  it("builds deterministic expectedMarketTitle and expectedMarketUrl for all providers", () => {
    expect(expectedMarketTitle("yahoo", "quote", "AAPL")).toBe("Yahoo Finance Quote: AAPL");
    expect(expectedMarketTitle("yahoo", "price_history", "AAPL")).toBe(
      "Yahoo Finance Price History: AAPL",
    );
    expect(expectedMarketTitle("tencent", "quote", "600519.SS")).toBe(
      "Tencent Finance Quote: 600519.SS",
    );
    expect(expectedMarketTitle("eastmoney", "fund_flow", "600519.SS")).toBe(
      "Eastmoney Fund Flow: 600519.SS",
    );
    expect(expectedMarketTitle("sina", "price_history", "AAPL")).toBe(
      "Sina Finance Price History: AAPL",
    );
    expect(expectedMarketTitle("okx", "quote", "BTC-USD")).toBe("OKX Quote: BTC-USD");
    expect(expectedMarketTitle("binance", "price_history", "BTC-USD")).toBe(
      "Binance Price History: BTC-USD",
    );
    expect(() => expectedMarketTitle("yahoo", "quote", "   ")).toThrow(DataSourceError);
    expect(() => expectedMarketTitle("yahoo", "quote", "<script>alert(1)</script>")).toThrow(
      DataSourceError,
    );
    expect(() => expectedMarketTitle("yahoo", "quote", "AAPL\nINJECTED")).toThrow(DataSourceError);
    expect(() => expectedMarketTitle("yahoo", "quote", "A".repeat(33))).toThrow(DataSourceError);

    expect(expectedMarketUrl("yahoo", "AAPL", "quote")).toBe(
      "https://finance.yahoo.com/quote/AAPL",
    );
    expect(expectedMarketUrl("yahoo", "^VIX", "price_history")).toBe(
      "https://finance.yahoo.com/quote/%5EVIX/history",
    );
    expect(expectedMarketUrl("tencent", "600519.SH")).toBe("https://gu.qq.com/sh600519");
    expect(expectedMarketUrl("tencent", "0700.HK")).toBe("https://gu.qq.com/hk00700");
    expect(() => expectedMarketUrl("tencent", "830799.BJ")).toThrow(DataSourceError);

    expect(expectedMarketUrl("eastmoney", "600519.SH", "quote")).toBe(
      "https://quote.eastmoney.com/sh600519.html",
    );
    expect(expectedMarketUrl("eastmoney", "0700.HK", "quote")).toBe(
      "https://quote.eastmoney.com/hk/00700.html",
    );
    expect(expectedMarketUrl("eastmoney", "AAPL", "quote")).toBe(
      "https://quote.eastmoney.com/us/AAPL.html",
    );
    expect(expectedMarketUrl("eastmoney", "600519.SH", "fund_flow")).toBe(
      "https://data.eastmoney.com/zjlx/600519.html",
    );
    expect(expectedMarketUrl("eastmoney", "0700.HK", "fund_flow")).toBe(
      "https://quote.eastmoney.com/hk/00700.html",
    );
    expect(() => expectedMarketUrl("eastmoney", "AAPL", "fund_flow")).toThrow(DataSourceError);
    expect(() => expectedMarketUrl("eastmoney", "BTC-USD", "quote")).toThrow(DataSourceError);

    expect(expectedMarketUrl("sina", "BRK-B", "price_history")).toBe(
      "https://stock.finance.sina.com.cn/usstock/quotes/BRK.B.html",
    );
    expect(() => expectedMarketUrl("sina", "0700.HK", "price_history")).toThrow(DataSourceError);

    expect(expectedMarketUrl("okx", "BTC-USD")).toBe("https://www.okx.com/trade-spot/btc-usdt");
    expect(() => expectedMarketUrl("okx", "AAPL")).toThrow(DataSourceError);

    expect(expectedMarketUrl("binance", "BTC-USD")).toBe(
      "https://www.binance.com/en/trade/BTC_USDT",
    );
    expect(() => expectedMarketUrl("binance", "AAPL")).toThrow(DataSourceError);
  });
});
