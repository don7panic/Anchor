import { describe, expect, it, vi } from "vitest";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  EASTMONEY_ANNOUNCEMENTS_SOURCE,
  EASTMONEY_FUNDAMENTALS_SOURCE,
  fetchEastmoneyAnnouncements,
  fetchEastmoneyFundamentals,
} from "../src/mcp/providers/eastmoney-fundamentals.js";
import { FREE_MARKET_SOURCE_DESCRIPTORS } from "../src/mcp/providers/market-router.js";
import { PerHostRateLimiter } from "../src/mcp/providers/rate-limiter.js";
import {
  ALLOWED_MARKET_HOSTS,
  safeFetchText,
  validateSafeMarketUrl,
} from "../src/mcp/providers/safe-fetch.js";
import { expectedMarketTitle, expectedMarketUrl } from "../src/mcp/providers/symbol-normalizer.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

describe("Eastmoney fundamentals & announcements providers", () => {
  it("EM-F01: fetches A-share financial indicators + earnings forecasts via URLSearchParams and SECURITY_CODE", async () => {
    const requestedUrls: URL[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      requestedUrls.push(url);
      const reportName = url.searchParams.get("reportName");
      if (reportName === "RPT_F10_FINANCE_MAINFINADATA") {
        return jsonResponse({
          code: 0,
          result: {
            data: [
              {
                SECURITY_CODE: "600519",
                SECURITY_NAME_ABBR: "贵州茅台",
                CURRENCY: "CNY",
                REPORT_DATE: "2025-12-31 00:00:00",
                REPORT_TYPE: "年报",
                NOTICE_DATE: "2026-03-30 00:00:00",
                TOTALOPERATEREVE: 174144000000,
                TOTALOPERATEREVETZ: 15.66,
                PARENTNETPROFIT: 86228000000,
                PARENTNETPROFITTZ: 15.38,
                KCFJCXSYJLR: 86000000000,
                KCFJCXSYJLRTZ: 15.1,
                EPSJB: 68.64,
                EPSXS: 68.64,
                EPSKCJB: 68.45,
                BPS: 192.3,
                MGJYXJJE: 71.2,
                MGZBGJ: 1.1,
                MGWFPLR: 150.5,
                ROEJQ: 36.2,
                ROEKCJQ: 36.0,
                ZZCJLL: 28.1,
                XSMLL: 91.93,
                XSJLL: 52.1,
                ZCFZL: 19.2,
                LD: 4.5,
                SD: 3.1,
                QYCS: 1.24,
                JYXJLYYSR: 0.51,
                JYXJLJLR: 1.04,
                CHZZTS: 1200.5,
                YSZKZZTS: 0.2,
              },
              {
                SECURITY_CODE: "600519",
                SECURITY_NAME_ABBR: "贵州茅台",
                CURRENCY: "CNY",
                REPORT_DATE: "2024-12-31 00:00:00",
                REPORT_TYPE: "年报",
                NOTICE_DATE: "2025-04-02 00:00:00",
                TOTALOPERATEREVE: 150560000000,
                PARENTNETPROFIT: 74734000000,
                EPSJB: 59.49,
                XSMLL: 91.96,
              },
            ],
          },
        });
      }
      if (reportName === "RPT_PUBLIC_OP_NEWPREDICT") {
        return jsonResponse({
          code: 0,
          result: {
            data: [
              {
                SECURITY_CODE: "600519",
                REPORT_DATE: "2026-03-31 00:00:00",
                NOTICE_DATE: "2026-04-15 00:00:00",
                PREDICT_FINANCE: "归属于上市公司股东的净利润",
                PREDICT_TYPE: "预增",
                PREDICT_AMT_LOWER: 24000000000,
                PREDICT_AMT_UPPER: 25500000000,
                ADD_AMP_LOWER: 10.5,
                ADD_AMP_UPPER: 14.2,
                PREDICT_CONTENT: "<b>预计净利润同比增长</b>\u202e持续稳健",
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected reportName: ${String(reportName)}`);
    });

    const result = await fetchEastmoneyFundamentals({
      ticker: "600519.SH",
      periods: 4,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => "2026-04-16T08:00:00.000Z",
    });

    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]?.hostname).toBe("datacenter-web.eastmoney.com");
    expect(requestedUrls[0]?.searchParams.get("reportName")).toBe("RPT_F10_FINANCE_MAINFINADATA");
    expect(requestedUrls[0]?.searchParams.get("filter")).toBe('(SECURITY_CODE="600519")');
    expect(requestedUrls[0]?.searchParams.get("pageSize")).toBe("4");
    expect(requestedUrls[1]?.searchParams.get("reportName")).toBe("RPT_PUBLIC_OP_NEWPREDICT");
    expect(requestedUrls[1]?.searchParams.get("filter")).toBe('(SECURITY_CODE="600519")');

    expect(result.provider).toBe("eastmoney");
    expect(result.market).toBe("a_share");
    expect(result.ticker).toBe("600519.SS");
    expect(result.securityCode).toBe("600519");
    expect(result.name).toBe("贵州茅台");
    expect(result.reportingCurrency).toBe("CNY");
    expect(result.valuationCurrency).toBe("CNY");
    expect(result.sourceUrl).toBe("https://data.eastmoney.com/bbsj/yjbb/600519.html");
    expect(result.asOf).toBe("2026-04-16T08:00:00.000Z");

    expect(result.periods).toHaveLength(2);
    expect(result.periods[0]?.reportDate).toBe("2025-12-31");
    expect(result.periods[0]?.revenue).toBe(174144000000);
    expect(result.periods[0]?.epsBasic).toBe(68.64);
    expect(result.periods[0]?.grossMargin).toBe(91.93);
    expect(result.periods[0]?.receivablesTurnoverDays).toBe(0.2);

    expect(result.forecasts).toHaveLength(1);
    expect(result.forecasts[0]?.reportDate).toBe("2026-03-31");
    expect(result.forecasts[0]?.forecastType).toBe("预增");
    expect(result.forecasts[0]?.summary).toBe("b预计净利润同比增长/b持续稳健");
    expect(result.forecasts[0]?.summary).not.toContain("<");
    expect(result.forecasts[0]?.summary).not.toContain("\u202e");

    expect(result.coverage).toEqual({
      source: EASTMONEY_FUNDAMENTALS_SOURCE,
      requestedPeriods: 4,
      returnedPeriods: 2,
      returnedForecasts: 1,
      droppedMalformedRows: 0,
      empty: false,
      gaps: [],
    });
  });

  it("EM-F02: supports Beijing Stock Exchange (835185.BJ) even when upstream SECUCODE uses .NQ", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("reportName") === "RPT_F10_FINANCE_MAINFINADATA") {
        expect(url.searchParams.get("filter")).toBe('(SECURITY_CODE="835185")');
        return jsonResponse({
          code: 0,
          result: {
            data: [
              {
                SECUCODE: "835185.NQ",
                SECURITY_CODE: "835185",
                SECURITY_NAME_ABBR: "贝特瑞",
                CURRENCY: "CNY",
                REPORT_DATE: "2025-12-31 00:00:00",
                REPORT_TYPE: "年报",
                TOTALOPERATEREVE: 15000000000,
                PARENTNETPROFIT: 1200000000,
              },
            ],
          },
        });
      }
      return jsonResponse({ code: 9201, result: null });
    });

    const result = await fetchEastmoneyFundamentals({
      ticker: "835185.BJ",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
    });

    expect(result.ticker).toBe("835185.BJ");
    expect(result.securityCode).toBe("835185");
    expect(result.reportingCurrency).toBe("CNY");
    expect(result.periods).toHaveLength(1);
    expect(result.periods[0]?.revenue).toBe(15000000000);
    expect(result.sourceUrl).toBe("https://data.eastmoney.com/bbsj/yjbb/835185.html");
    expect(result.coverage.gaps).toContain("forecast_empty");
  });

  it("EM-F03: drops rows with mismatched SECURITY_CODE and increments droppedMalformedRows", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        code: 0,
        result: {
          data: [
            {
              SECURITY_CODE: "600518",
              SECURITY_NAME_ABBR: "错误股票",
              CURRENCY: "CNY",
              REPORT_DATE: "2025-12-31",
              TOTALOPERATEREVE: 999999,
            },
            {
              SECURITY_CODE: "600519",
              SECURITY_NAME_ABBR: "贵州茅台",
              CURRENCY: "CNY",
              REPORT_DATE: "2025-12-31",
              TOTALOPERATEREVE: 174144000000,
            },
            {
              SECURITY_CODE: "600519",
              CURRENCY: "CNY",
              REPORT_DATE: "2025-02-30",
            },
          ],
        },
      }),
    );

    const result = await fetchEastmoneyFundamentals({
      ticker: "600519.SS",
      includeForecast: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
    });

    expect(result.periods).toHaveLength(1);
    expect(result.periods[0]?.revenue).toBe(174144000000);
    expect(result.coverage.droppedMalformedRows).toBe(2);
    expect(result.name).toBe("贵州茅台");
  });

  it("EM-F04: separates HK reportingCurrency (null) from valuationCurrency (HKD) and records HK gaps", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("reportName")).toBe("RPT_HKF10_FN_MAININDICATOR");
      expect(url.searchParams.get("filter")).toBe('(SECURITY_CODE="00700")');
      return jsonResponse({
        code: 0,
        result: {
          data: [
            {
              SECURITY_CODE: "00700",
              SECURITY_NAME_ABBR: "腾讯控股",
              CURRENCY: "HKD",
              REPORT_DATE: "2025-12-31 00:00:00",
              DATE_TYPE_CODE: "年报",
              OPERATE_INCOME: 660257000000,
              OPERATE_INCOME_YOY: 8.4,
              HOLDER_PROFIT: 194073000000,
              HOLDER_PROFIT_YOY: 68.4,
              BASIC_EPS: 20.938,
              ROE_AVG: 21.3,
              GROSS_PROFIT_RATIO: 52.9,
              NET_PROFIT_RATIO: 29.8,
            },
          ],
        },
      });
    });

    const result = await fetchEastmoneyFundamentals({
      ticker: "0700.HK",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.market).toBe("hk_equity");
    expect(result.ticker).toBe("0700.HK");
    expect(result.securityCode).toBe("00700");
    expect(result.reportingCurrency).toBeNull();
    expect(result.valuationCurrency).toBe("HKD");
    expect(result.forecasts).toEqual([]);
    expect(result.sourceUrl).toBe("https://quote.eastmoney.com/hk/00700.html");
    expect(result.periods).toHaveLength(1);
    expect(result.periods[0]?.revenue).toBe(660257000000);
    expect(result.periods[0]?.netProfit).toBe(194073000000);
    expect(result.coverage.gaps).toContain("reporting_currency_unverified");
    expect(result.coverage.gaps).toContain("forecast_not_supported_for_hk");
  });

  it("EM-F05: preserves main A-share fundamentals when forecast request fails (500) or returns code 9201", async () => {
    const makeFetch = (forecastResponse: () => Response) =>
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.searchParams.get("reportName") === "RPT_F10_FINANCE_MAINFINADATA") {
          return jsonResponse({
            code: 0,
            result: {
              data: [
                {
                  SECURITY_CODE: "000001",
                  SECURITY_NAME_ABBR: "平安银行",
                  CURRENCY: "CNY",
                  REPORT_DATE: "2025-12-31",
                  TOTALOPERATEREVE: 146695000000,
                },
              ],
            },
          });
        }
        return forecastResponse();
      });

    const failedForecast = await fetchEastmoneyFundamentals({
      ticker: "000001.SZ",
      fetchImpl: makeFetch(
        () => new Response("server error", { status: 500 }),
      ) as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(failedForecast.periods).toHaveLength(1);
    expect(failedForecast.forecasts).toEqual([]);
    expect(failedForecast.coverage.gaps).toContain("forecast_unavailable");

    const emptyForecast = await fetchEastmoneyFundamentals({
      ticker: "000001.SZ",
      fetchImpl: makeFetch(() =>
        jsonResponse({ code: 9201, result: null }),
      ) as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(emptyForecast.periods).toHaveLength(1);
    expect(emptyForecast.forecasts).toEqual([]);
    expect(emptyForecast.coverage.gaps).toContain("forecast_empty");
  });

  it("EM-F06: treats code 9201 as non-fatal empty_result and marks non-CNY A-share currency as unverified", async () => {
    const emptyFetch = vi.fn(async () => jsonResponse({ code: 9201, result: null }));
    const emptyResult = await fetchEastmoneyFundamentals({
      ticker: "600519.SS",
      includeForecast: false,
      fetchImpl: emptyFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(emptyResult.periods).toEqual([]);
    expect(emptyResult.coverage.empty).toBe(true);
    expect(emptyResult.coverage.gaps).toContain("empty_result");
    expect(emptyResult.reportingCurrency).toBeNull();

    const usdFetch = vi.fn(async () =>
      jsonResponse({
        code: 0,
        result: {
          data: [
            {
              SECURITY_CODE: "600519",
              SECURITY_NAME_ABBR: "测试公司",
              CURRENCY: "USD",
              REPORT_DATE: "2025-12-31",
              TOTALOPERATEREVE: 1000,
            },
          ],
        },
      }),
    );
    const usdResult = await fetchEastmoneyFundamentals({
      ticker: "600519.SS",
      includeForecast: false,
      fetchImpl: usdFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(usdResult.periods).toHaveLength(1);
    expect(usdResult.reportingCurrency).toBeNull();
    expect(usdResult.coverage.gaps).toContain("reporting_currency_unverified");
  });

  it("EM-F07: rejects non-CN/HK symbols without network calls and enforces expectedMarketUrl/Title boundaries", async () => {
    const fetchSpy = vi.fn();
    await expect(
      fetchEastmoneyFundamentals({
        ticker: "AAPL",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(DataSourceError);
    await expect(
      fetchEastmoneyFundamentals({
        ticker: "BTC-USD",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(DataSourceError);
    await expect(
      fetchEastmoneyAnnouncements({
        ticker: "AAPL",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(expectedMarketTitle("eastmoney", "fundamentals", "600519.SS")).toBe(
      "Eastmoney Fundamentals: 600519.SS",
    );
    expect(expectedMarketTitle("eastmoney", "announcements", "0700.HK")).toBe(
      "Eastmoney Announcements: 0700.HK",
    );
    expect(expectedMarketUrl("eastmoney", "600519.SH", "fundamentals")).toBe(
      "https://data.eastmoney.com/bbsj/yjbb/600519.html",
    );
    expect(expectedMarketUrl("eastmoney", "0700.HK", "fundamentals")).toBe(
      "https://quote.eastmoney.com/hk/00700.html",
    );
    expect(expectedMarketUrl("eastmoney", "600519.SH", "announcements")).toBe(
      "https://data.eastmoney.com/notices/stock/600519.html",
    );
    expect(expectedMarketUrl("eastmoney", "0700.HK", "announcements")).toBe(
      "https://data.eastmoney.com/notices/stock/00700.html",
    );
    expect(() => expectedMarketUrl("eastmoney", "AAPL", "fundamentals")).toThrow(DataSourceError);
    expect(() => expectedMarketUrl("eastmoney", "AAPL", "announcements")).toThrow(DataSourceError);

    // Parameter bounds validation
    await expect(fetchEastmoneyFundamentals({ ticker: "600519.SS", periods: 0 })).rejects.toThrow(
      DataSourceError,
    );
    await expect(fetchEastmoneyFundamentals({ ticker: "600519.SS", periods: 13 })).rejects.toThrow(
      DataSourceError,
    );
    await expect(fetchEastmoneyAnnouncements({ ticker: "600519.SS", limit: 21 })).rejects.toThrow(
      DataSourceError,
    );
    await expect(fetchEastmoneyAnnouncements({ ticker: "600519.SS", page: 6 })).rejects.toThrow(
      DataSourceError,
    );
  });

  it("EM-F08: blocks HTML/302/non-whitelisted hosts, shares eastmoney rate limiter, and honors AbortSignal", async () => {
    expect(ALLOWED_MARKET_HOSTS.has("datacenter-web.eastmoney.com")).toBe(true);
    expect(ALLOWED_MARKET_HOSTS.has("np-anotice-stock.eastmoney.com")).toBe(true);
    expect(
      validateSafeMarketUrl(
        "https://datacenter-web.eastmoney.com/api/data/v1/get",
        EASTMONEY_FUNDAMENTALS_SOURCE,
      ).hostKey,
    ).toBe("eastmoney");
    expect(
      validateSafeMarketUrl(
        "https://np-anotice-stock.eastmoney.com/api/security/ann",
        EASTMONEY_ANNOUNCEMENTS_SOURCE,
      ).hostKey,
    ).toBe("eastmoney");

    await expect(
      safeFetchText("https://evil.eastmoney.com.attacker.test/api", {
        source: EASTMONEY_FUNDAMENTALS_SOURCE,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // HTML response rejected
    const htmlFetch = vi.fn(async () => new Response("<html><body>blocked</body></html>"));
    await expect(
      fetchEastmoneyFundamentals({
        ticker: "600519.SS",
        includeForecast: false,
        fetchImpl: htmlFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      }),
    ).rejects.toThrow(DataSourceError);

    // HTTP 302 redirect rejected
    const redirectFetch = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example.com" } }),
    );
    await expect(
      fetchEastmoneyFundamentals({
        ticker: "600519.SS",
        includeForecast: false,
        fetchImpl: redirectFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      }),
    ).rejects.toMatchObject({ status: 302 });

    // Shared eastmoney rate limiter spaces datacenter + announcements calls
    const limiter = new PerHostRateLimiter({ intervalsMs: { eastmoney: 45 } });
    const timestamps: number[] = [];
    const timedFetch = vi.fn(async (input: string | URL) => {
      timestamps.push(Date.now());
      const url = new URL(String(input));
      if (url.hostname === "datacenter-web.eastmoney.com") {
        return jsonResponse({ code: 9201, result: null });
      }
      return jsonResponse({ success: 1, data: { list: [], total_hits: 0 } });
    });

    await fetchEastmoneyFundamentals({
      ticker: "600519.SS",
      includeForecast: false,
      fetchImpl: timedFetch as unknown as typeof fetch,
      rateLimiter: limiter,
    });
    await fetchEastmoneyAnnouncements({
      ticker: "600519.SS",
      fetchImpl: timedFetch as unknown as typeof fetch,
      rateLimiter: limiter,
    });

    expect(timestamps).toHaveLength(2);
    expect((timestamps[1] ?? 0) - (timestamps[0] ?? 0)).toBeGreaterThanOrEqual(35);

    // AbortSignal aborted after main request prevents secondary forecast request
    const controller = new AbortController();
    let calls = 0;
    const abortAfterMainFetch = vi.fn(async () => {
      calls += 1;
      controller.abort();
      return jsonResponse({
        code: 0,
        result: {
          data: [
            {
              SECURITY_CODE: "600519",
              CURRENCY: "CNY",
              REPORT_DATE: "2025-12-31",
              TOTALOPERATEREVE: 100,
            },
          ],
        },
      });
    });

    await expect(
      fetchEastmoneyFundamentals({
        ticker: "600519.SS",
        signal: controller.signal,
        fetchImpl: abortAfterMainFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(calls).toBe(1);
  });

  it("EM-A01: fetches A-share and HK announcements, sanitizes titles, and always marks full_text_unavailable", async () => {
    const requestedUrls: URL[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      requestedUrls.push(url);
      const stockCode = url.searchParams.get("stock_list");
      return jsonResponse({
        success: 1,
        data: {
          total_hits: 42,
          list: [
            {
              art_code: "AN202604151620001234",
              title_ch: `<script>alert(1)</script>2025年年度报告摘要\u0000\u202e${"A".repeat(220)}`,
              notice_date: "2026-04-15 00:00:00",
              display_time: "2026-04-15 18:30:00",
              codes: [{ stock_code: stockCode }],
              columns: [{ column_name: "年度报告" }, { column_name: "定期报告" }],
            },
            {
              art_code: "INVALID_CODE",
              title_ch: "Bad art code should be dropped",
              notice_date: "2026-04-15",
            },
          ],
        },
      });
    });

    const aShare = await fetchEastmoneyAnnouncements({
      ticker: "600519.SH",
      limit: 5,
      page: 1,
      category: "financial_report",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
      now: () => "2026-04-16T08:00:00.000Z",
    });

    expect(requestedUrls[0]?.searchParams.get("ann_type")).toBe("SHA,CYB,SZA,BJA");
    expect(requestedUrls[0]?.searchParams.get("stock_list")).toBe("600519");
    expect(requestedUrls[0]?.searchParams.get("f_node")).toBe("1");
    expect(aShare.sourceUrl).toBe("https://data.eastmoney.com/notices/stock/600519.html");
    expect(aShare.items).toHaveLength(1);
    expect(aShare.items[0]?.artCode).toBe("AN202604151620001234");
    expect(aShare.items[0]?.title.length).toBeLessThanOrEqual(200);
    expect(aShare.items[0]?.title).not.toContain("<");
    expect(aShare.items[0]?.title).not.toContain("\u0000");
    expect(aShare.items[0]?.title).not.toContain("\u202e");
    expect(aShare.items[0]?.noticeDate).toBe("2026-04-15");
    expect(aShare.items[0]?.publishedAt).toBe("2026-04-15 18:30:00");
    expect(aShare.items[0]?.categories).toEqual(["年度报告", "定期报告"]);
    expect(aShare.items[0]?.url).toBe(
      "https://data.eastmoney.com/notices/detail/600519/AN202604151620001234.html",
    );
    expect(aShare.coverage.droppedMalformedRows).toBe(1);
    expect(aShare.coverage.gaps).toContain("full_text_unavailable");

    const hk = await fetchEastmoneyAnnouncements({
      ticker: "0700.HK",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(requestedUrls[1]?.searchParams.get("ann_type")).toBe("H");
    expect(requestedUrls[1]?.searchParams.get("stock_list")).toBe("00700");
    expect(requestedUrls[1]?.searchParams.get("f_node")).toBe("0");
    expect(hk.sourceUrl).toBe("https://data.eastmoney.com/notices/stock/00700.html");
    expect(hk.items[0]?.url).toBe(
      "https://data.eastmoney.com/notices/detail/00700/AN202604151620001234.html",
    );
    expect(hk.coverage.gaps).toEqual(["full_text_unavailable"]);
  });

  it("EM-A02: forces f_node=0 for HK announcements when non-all category is requested and records gap", async () => {
    const requestedUrls: URL[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      requestedUrls.push(new URL(String(input)));
      return jsonResponse({
        success: 1,
        data: {
          total_hits: 1,
          list: [
            {
              art_code: "AN202604151620009999",
              title_ch: "截至二零二六年三月三十一日止之股份发行人的证券变动月报表",
              notice_date: "2026-04-15",
              display_time: "2026-04-15 17:05:00",
            },
          ],
        },
      });
    });

    const result = await fetchEastmoneyAnnouncements({
      ticker: "0700.HK",
      category: "major_event",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 0,
    });

    expect(requestedUrls[0]?.searchParams.get("f_node")).toBe("0");
    expect(result.coverage.gaps).toContain("full_text_unavailable");
    expect(result.coverage.gaps).toContain("category_filter_ignored_for_hk");
  });

  it("EM-A03: handles empty announcements, invalid publishedAt -> null, and all_rows_malformed", async () => {
    const emptyFetch = vi.fn(async () =>
      jsonResponse({ success: 1, data: { total_hits: 0, list: [] } }),
    );
    const empty = await fetchEastmoneyAnnouncements({
      ticker: "600519.SS",
      fetchImpl: emptyFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(empty.items).toEqual([]);
    expect(empty.coverage.empty).toBe(true);
    expect(empty.coverage.gaps).toContain("full_text_unavailable");
    expect(empty.coverage.gaps).toContain("empty_result");

    const invalidTimeFetch = vi.fn(async () =>
      jsonResponse({
        success: 1,
        data: {
          total_hits: 1,
          list: [
            {
              art_code: "AN202604151620005678",
              title_ch: "关于召开股东大会的通知",
              notice_date: "2026-04-15",
              display_time: "2026-04-15 25:99:00",
            },
          ],
        },
      }),
    );
    const withNullPublishedAt = await fetchEastmoneyAnnouncements({
      ticker: "600519.SS",
      fetchImpl: invalidTimeFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(withNullPublishedAt.items).toHaveLength(1);
    expect(withNullPublishedAt.items[0]?.publishedAt).toBeNull();

    const allMalformedFetch = vi.fn(async () =>
      jsonResponse({
        success: 1,
        data: {
          total_hits: 2,
          list: [
            { art_code: "BAD", title_ch: "bad", notice_date: "2026-04-15" },
            { art_code: "AN202604151620005678", title_ch: "", notice_date: "2026-02-30" },
          ],
        },
      }),
    );
    const malformed = await fetchEastmoneyAnnouncements({
      ticker: "600519.SS",
      fetchImpl: allMalformedFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(malformed.items).toEqual([]);
    expect(malformed.coverage.empty).toBe(true);
    expect(malformed.coverage.droppedMalformedRows).toBe(2);
    expect(malformed.coverage.gaps).toContain("full_text_unavailable");
    expect(malformed.coverage.gaps).toContain("all_rows_malformed");
  });

  it("updates FREE_MARKET_SOURCE_DESCRIPTORS eastmoney capabilities with fundamentals and announcements", () => {
    const eastmoney = FREE_MARKET_SOURCE_DESCRIPTORS.find((item) => item.id === "eastmoney");
    expect(eastmoney).toBeDefined();
    expect(eastmoney?.capabilities).toContain("核心财务与业绩预告");
    expect(eastmoney?.capabilities).toContain("官方公告列表");
  });
});
