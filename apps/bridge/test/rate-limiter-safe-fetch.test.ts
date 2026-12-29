import { afterEach, describe, expect, it, vi } from "vitest";
import { DataSourceError } from "../src/mcp/providers/data-source-error.js";
import {
  DEFAULT_HOST_INTERVAL_MS,
  PerHostRateLimiter,
  acquireHostSlot,
  resetRateLimiters,
  resolveHostIntervalMs,
} from "../src/mcp/providers/rate-limiter.js";
import {
  ALLOWED_MARKET_HOSTS,
  safeFetchJson,
  safeFetchText,
  validateSafeMarketUrl,
} from "../src/mcp/providers/safe-fetch.js";

afterEach(() => {
  resetRateLimiters();
  vi.unstubAllEnvs();
});

describe("PerHostRateLimiter", () => {
  it("RL-01: serializes concurrent acquires for the same host with >= minIntervalMs spacing", async () => {
    const limiter = new PerHostRateLimiter({ intervalsMs: { eastmoney: 50 } });
    const completedAt: number[] = [];

    await Promise.all([
      limiter.acquire("eastmoney").then(() => completedAt.push(Date.now())),
      limiter.acquire("eastmoney").then(() => completedAt.push(Date.now())),
      limiter.acquire("eastmoney").then(() => completedAt.push(Date.now())),
    ]);

    expect(completedAt).toHaveLength(3);
    const gap1 = (completedAt[1] ?? 0) - (completedAt[0] ?? 0);
    const gap2 = (completedAt[2] ?? 0) - (completedAt[1] ?? 0);
    expect(gap1).toBeGreaterThanOrEqual(40);
    expect(gap2).toBeGreaterThanOrEqual(40);
  });

  it("RL-02: isolates queues across different hosts so slow host does not block fast host", async () => {
    const limiter = new PerHostRateLimiter({
      intervalsMs: { eastmoney: 200, tencent: 20 },
    });

    await limiter.acquire("eastmoney");
    const slowSecond = limiter.acquire("eastmoney");

    const fastStart = Date.now();
    await limiter.acquire("tencent");
    await limiter.acquire("tencent");
    const fastElapsed = Date.now() - fastStart;

    expect(fastElapsed).toBeLessThan(120);
    await slowSecond;
  });

  it("RL-03: aborts queued waiter immediately without blocking subsequent waiters", async () => {
    const limiter = new PerHostRateLimiter({ intervalsMs: { eastmoney: 80 } });
    await limiter.acquire("eastmoney");

    const controller = new AbortController();
    const abortedStart = Date.now();
    const second = limiter.acquire("eastmoney", controller.signal);
    const third = limiter.acquire("eastmoney");

    setTimeout(() => controller.abort(), 15);

    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    const abortElapsed = Date.now() - abortedStart;
    expect(abortElapsed).toBeLessThan(65);

    const thirdStart = Date.now();
    await third;
    // Third should complete after the first slot's 80ms interval, not after 160ms
    expect(Date.now() - thirdStart).toBeLessThan(130);
  });

  it("rejects immediately when signal is already aborted and respects env overrides", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(acquireHostSlot("tencent", controller.signal, 0)).rejects.toMatchObject({
      name: "AbortError",
    });

    vi.stubEnv("ANCHOR_EASTMONEY_MIN_INTERVAL_MS", "1500");
    vi.stubEnv("ANCHOR_SINA_MIN_INTERVAL_MS", "invalid");
    expect(resolveHostIntervalMs("eastmoney")).toBe(1500);
    expect(resolveHostIntervalMs("sina")).toBe(DEFAULT_HOST_INTERVAL_MS.sina);
    expect(resolveHostIntervalMs("eastmoney", { eastmoney: 25 })).toBe(25);
  });
});

describe("safeFetchText & safeFetchJson", () => {
  it("SF-01: enforces HTTPS and official host whitelist before any network call", async () => {
    const fetchSpy = vi.fn();

    for (const badUrl of [
      "http://web.ifzq.gtimg.cn/appstock/app/kline/kline",
      "https://evil.example.com/api/quote",
      "https://constructor/api",
      "https://__proto__/api",
      "https://toString/api",
      "https://user:pass@qt.gtimg.cn/q=sh600519",
      "https://qt.gtimg.cn:8443/q=sh600519",
      "not-a-valid-url",
    ]) {
      await expect(
        safeFetchText(badUrl, {
          source: "tencent:quote",
          fetchImpl: fetchSpy as unknown as typeof fetch,
          skipRateLimit: true,
        }),
      ).rejects.toThrow(DataSourceError);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ALLOWED_MARKET_HOSTS.has("qt.gtimg.cn")).toBe(true);
    expect(
      validateSafeMarketUrl("https://www.okx.com/api/v5/market/ticker", "okx:quote").hostKey,
    ).toBe("okx");
  });

  it("SF-02: blocks redirects both via redirect:error TypeError and 302 Response", async () => {
    const redirectThrowFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      throw new TypeError("redirect mode is set to error");
    });

    await expect(
      safeFetchText("https://qt.gtimg.cn/q=sh600519", {
        source: "tencent:quote",
        fetchImpl: redirectThrowFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    const status302Fetch = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://evil.com" } }),
    );
    await expect(
      safeFetchText("https://qt.gtimg.cn/q=sh600519", {
        source: "tencent:quote",
        fetchImpl: status302Fetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toMatchObject({ status: 302 });
  });

  it("SF-03: cancels stream and throws DataSourceError when response exceeds maxBytes", async () => {
    let cancelled = false;
    let emitted = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emitted += 1;
        if (emitted <= 10) {
          controller.enqueue(new Uint8Array(1024));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    const mockFetch = vi.fn(async () => new Response(stream, { status: 200 }));
    await expect(
      safeFetchText("https://push2.eastmoney.com/api/qt/stock/get", {
        source: "eastmoney:quote",
        maxBytes: 2048,
        fetchImpl: mockFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(cancelled).toBe(true);

    // Also rejects immediately on declared Content-Length > maxBytes
    const declaredBigFetch = vi.fn(
      async () =>
        new Response("small", {
          status: 200,
          headers: { "content-length": String(5 * 1024 * 1024) },
        }),
    );
    await expect(
      safeFetchText("https://push2.eastmoney.com/api/qt/stock/get", {
        source: "eastmoney:quote",
        maxBytes: 1024,
        fetchImpl: declaredBigFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("SF-04: aborts hanging request within timeoutMs and honors external AbortSignal", async () => {
    const hangingFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const start = Date.now();
    await expect(
      safeFetchText("https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT", {
        source: "okx:quote",
        timeoutMs: 50,
        fetchImpl: hangingFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
    expect(Date.now() - start).toBeLessThan(250);

    // External signal already aborted
    const external = new AbortController();
    external.abort();
    await expect(
      safeFetchText("https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT", {
        source: "binance:quote",
        signal: external.signal,
        fetchImpl: hangingFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });

  it("decodes GB18030 responses, parses JSON, and normalizes HTTP/JSON/queue errors", async () => {
    // "贵州茅台" in GB18030: B9 F3 D6 DD C3 A9 CC A8
    const gbBytes = new Uint8Array([0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8]);
    const gbFetch = vi.fn(async () => new Response(gbBytes, { status: 200 }));
    const decoded = await safeFetchText("https://qt.gtimg.cn/q=sh600519", {
      source: "tencent:quote",
      encoding: "gb18030",
      fetchImpl: gbFetch as unknown as typeof fetch,
      minIntervalMs: 0,
    });
    expect(decoded).toBe("贵州茅台");

    const jsonFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: "0", data: [{ last: "95000" }] }), { status: 200 }),
    );
    const parsed = await safeFetchJson<{ code: string; data: Array<{ last: string }> }>(
      "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
      {
        source: "okx:quote",
        fetchImpl: jsonFetch as unknown as typeof fetch,
        minIntervalMs: 0,
      },
    );
    expect(parsed.code).toBe("0");
    expect(parsed.data[0]?.last).toBe("95000");

    // Non-200 HTTP error
    const errFetch = vi.fn(async () => new Response("rate limited", { status: 429 }));
    await expect(
      safeFetchText(
        "https://stock.finance.sina.com.cn/usstock/api/jsonp_v2.php/x/US_MinKService.getDailyK?symbol=AAPL",
        {
          source: "sina:price_history",
          fetchImpl: errFetch as unknown as typeof fetch,
          skipRateLimit: true,
        },
      ),
    ).rejects.toMatchObject({ status: 429 });

    // Invalid JSON
    const badJsonFetch = vi.fn(async () => new Response("<html>blocked</html>", { status: 200 }));
    await expect(
      safeFetchJson("https://push2.eastmoney.com/api/qt/stock/get", {
        source: "eastmoney:quote",
        fetchImpl: badJsonFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // Rate-limiter queue timeout wrapped as DataSourceError
    const slowLimiter = new PerHostRateLimiter({ intervalsMs: { eastmoney: 200 } });
    await slowLimiter.acquire("eastmoney");
    await expect(
      safeFetchText("https://push2.eastmoney.com/api/qt/stock/get", {
        source: "eastmoney:quote",
        timeoutMs: 30,
        rateLimiter: slowLimiter,
        fetchImpl: jsonFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(DataSourceError);

    // Null-body response fallback (within limit and exceeding limit) + custom headers
    const headersSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).toEqual({ Referer: "https://stock.finance.sina.com.cn/" });
      return {
        ok: true,
        status: 200,
        redirected: false,
        headers: new Headers(),
        body: null,
        arrayBuffer: async () => new TextEncoder().encode("ok-body").buffer,
      } as unknown as Response;
    });
    expect(
      await safeFetchText("https://stock.finance.sina.com.cn/usstock/api/jsonp_v2.php/x/test", {
        source: "sina:price_history",
        headers: { Referer: "https://stock.finance.sina.com.cn/" },
        fetchImpl: headersSpy as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).toBe("ok-body");

    const bigNullBodyFetch = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          redirected: false,
          headers: new Headers(),
          body: null,
          arrayBuffer: async () => new Uint8Array(2048).buffer,
        }) as unknown as Response,
    );
    await expect(
      safeFetchText("https://qt.gtimg.cn/q=sh600519", {
        source: "tencent:quote",
        maxBytes: 512,
        fetchImpl: bigNullBodyFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);

    // Stream read error is normalized to DataSourceError
    const failingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("socket reset"));
      },
    });
    const streamErrFetch = vi.fn(async () => new Response(failingStream, { status: 200 }));
    await expect(
      safeFetchText("https://qt.gtimg.cn/q=sh600519", {
        source: "tencent:quote",
        fetchImpl: streamErrFetch as unknown as typeof fetch,
        skipRateLimit: true,
      }),
    ).rejects.toThrow(DataSourceError);
  });
});
