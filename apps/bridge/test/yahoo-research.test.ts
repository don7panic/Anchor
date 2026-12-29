import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type EvidenceRecord, type WorkbenchEvent, citationsOf } from "@anchor/shared";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { CredentialsStore } from "../src/config/credentials.js";
import { AnchorRepository } from "../src/db/repository.js";
import { fetchYahooCorporateActions, fetchYahooNews } from "../src/mcp/providers/yahoo-research.js";
import type { YahooFinanceClient } from "../src/mcp/providers/yahoo.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";
import { RunManager, requireReport } from "../src/orchestrator/run-manager.js";
import { eventView, evidenceView, reportView } from "../src/server/evidence-view.js";
import { AnchorHttpWsServer } from "../src/server/http-ws-server.js";

const collectedAt = "2026-12-21T19:35:00.000Z";
const newsUrl = "https://finance.yahoo.com/markets/stocks/articles/apple-story-123.html";
const newsTime = "2026-12-20T14:00:00.000Z";
const actionArgs = { ticker: "AAPL", startDate: "2020-08-01", endDate: "2020-09-01" };

it("records bounded research search, news and actions through run-scoped HTTP MCP and SQLite", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "anchor-rp03c-"));
  const repository = new AnchorRepository(path.join(dir, "evidence.sqlite"));
  const search = vi
    .fn()
    .mockImplementation(async (query: string, options: { newsCount: number }) => {
      if (query === "FAIL") throw new Error("HTTP 429 https://example.org/?token=fixture-secret");
      if (query === "EMPTY") return { quotes: [], news: [] };
      if (query === "BAD") return { quotes: null, news: null };
      if (options.newsCount === 0)
        return {
          quotes: [
            {
              symbol: "0700.HK",
              isYahooFinance: true,
              shortname: "TENCENT",
              exchDisp: "Hong Kong",
              quoteType: "EQUITY",
              secret: "fixture-secret",
            },
            {
              symbol: "AAPL",
              isYahooFinance: true,
              shortname: "X".repeat(201),
              quoteType: "EQUITY",
            },
            { symbol: "AAPL", isYahooFinance: true },
            { symbol: "PRIVATE", isYahooFinance: false },
            { symbol: "../private", isYahooFinance: true },
          ],
        };
      return {
        quotes: [],
        news: [
          {
            title: "Public headline",
            publisher: "Publisher",
            link: newsUrl,
            providerPublishTime: new Date(newsTime),
            relatedTickers: ["AAPL"],
            body: "fixture-secret",
            sentiment: "positive",
          },
          {
            title: "Incomplete metadata",
            link: "https://finance.yahoo.com/news/article.html?secret=fixture-secret",
            providerPublishTime: "2026-02-30T00:00:00Z",
            relatedTickers: ["AAPL", "../private"],
          },
          { title: "Unsafe link", link: "https://127.0.0.1/news/article.html" },
          { title: "Unsafe scheme", link: "javascript:alert(1)" },
          { title: "Unsafe host", link: "https://finance.yahoo.com.evil.net/news/article.html" },
          { title: "X".repeat(301), publisher: "Publisher" },
          { title: "<script>fixture-secret</script>" },
          ...Array.from({ length: 25 }, (_, i) => ({
            title: String(i) + "公".repeat(280),
            publisher: "Publisher",
            link: `https://finance.yahoo.com/news/article-${i}.html`,
            providerPublishTime: new Date(newsTime),
          })),
        ],
      };
    });
  const chart = vi.fn().mockImplementation(async (ticker: string) => {
    if (ticker === "FAIL") throw new Error("upstream https://example.org/?token=fixture-secret");
    if (ticker === "EMPTY") return { meta: { symbol: ticker }, quotes: [] };
    if (ticker === "WRONG") return { meta: { symbol: "AAPL" }, quotes: [] };
    return {
      meta: {
        symbol: ticker,
        ...(ticker === "MISSING"
          ? {}
          : {
              currency: ticker === "0700.HK" ? "HKD" : "USD",
              exchangeTimezoneName: ticker === "0700.HK" ? "Asia/Hong_Kong" : "America/New_York",
            }),
      },
      quotes: [],
      events: {
        dividends: [
          {
            date: new Date("2020-08-07T13:30:00Z"),
            amount: ticker === "0700.HK" ? 3.4 : 0.205,
            token: "fixture-secret",
          },
          { date: new Date("2020-08-01T00:00:00Z"), amount: 1 },
          { date: new Date("2020-09-01T00:00:00Z"), amount: 100 },
          { date: new Date("2020-08-10"), amount: -1 },
        ],
        splits: [
          {
            date: new Date("2020-08-31T13:30:00Z"),
            numerator: 4,
            denominator: 1,
            splitRatio: "4:1",
          },
          { date: new Date("2020-08-20"), numerator: 2, denominator: 1, splitRatio: "5:1" },
          { date: new Date("2020-08-20"), numerator: 1, denominator: 0 },
        ],
      },
    };
  });
  const client: YahooFinanceClient = { quote: vi.fn(), search, chart };
  const server = new AnchorMcpHttpServer({
    repository,
    yahooProviderOptions: { client, now: () => new Date(collectedAt) },
    providers: {
      marketRouter: {
        searchEastmoneySymbols: vi.fn().mockResolvedValue([]),
      },
    },
    maxToolCalls: 30,
  });
  try {
    const session = repository.createSession({ title: "RP03C", preferredAgent: "agy" });
    const other = repository.createSession({ title: "Other", preferredAgent: "agy" });
    const run = server.registerRun(session.id);
    const otherRun = server.registerRun(other.id);
    const { port } = await server.listen(0);
    const rpc = async (method: string, params = {}, runId = run) => {
      const response = await fetch(`http://127.0.0.1:${port}/mcp/${runId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    const call = async (name: string, args: Record<string, unknown>, runId = run) => {
      const result = await rpc("tools/call", { name, arguments: args }, runId);
      const text = result.content[0].text as string;
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      expect(text).not.toContain("fixture-secret");
      return { isError: result.isError === true, ...JSON.parse(text) };
    };
    const stored = (id: string) => {
      const record = repository.getEvidence(session.id, id);
      if (!record) throw new Error("Missing evidence");
      return record;
    };
    expect((await rpc("tools/list")).tools.map((item: { name: string }) => item.name)).toEqual(
      expect.arrayContaining(["yahoo_find_instrument", "yahoo_news", "yahoo_corporate_actions"]),
    );
    const identities = await call("yahoo_find_instrument", { query: "Tencent" });
    expect(identities.data).toMatchObject({
      asOf: collectedAt,
      asOfBasis: "collection_time",
      results: [
        { symbol: "0700.HK", name: "TENCENT", exchange: "Hong Kong", quoteType: "EQUITY" },
        { symbol: "AAPL", name: null, exchange: null },
      ],
      gaps: expect.arrayContaining(["search_coverage_unknown", "invalid_or_missing_fields"]),
    });
    expect(identities.kind).toBe("data");
    const news = await call("yahoo_news", { query: "AAPL" });
    expect(news.truncated).toBe(true);
    expect(news.asOf).toBe(newsTime);
    const newsRecord = stored(news.evidenceId);
    const first = await call("get_evidence", { evidenceId: news.evidenceId, path: "articles[0]" });
    expect(first.data).toEqual({
      title: "Public headline",
      publisher: "Publisher",
      articleUrl: newsUrl,
      publishedAt: newsTime,
      relatedTickers: ["AAPL"],
    });
    expect(
      (await call("get_evidence", { evidenceId: news.evidenceId, path: "articles[1]" })).data,
    ).toMatchObject({ articleUrl: null, publishedAt: null, publisher: null });
    expect(newsRecord.rawPayload).toMatchObject({
      collectedAt,
      asOfBasis: "latest_publication",
      gaps: expect.arrayContaining([
        "article_full_text_unavailable",
        "news_history_pagination_unavailable",
        "sentiment_and_impact_unavailable",
        "result_limit",
        "public_article_link_unavailable",
        "publication_time_unknown",
      ]),
    });
    expect((await call("get_evidence", { evidenceId: news.evidenceId }, otherRun)).isError).toBe(
      true,
    );
    const actions = await call("yahoo_corporate_actions", actionArgs);
    expect(actions.data).toMatchObject({
      asOf: "2020-08-31T13:30:00.000Z",
      collectedAt,
      currency: "USD",
      dividends: [
        { date: "2020-07-31", amount: 1, currency: "USD" },
        { date: "2020-08-07", amount: 0.205, currency: "USD" },
      ],
      splits: [{ date: "2020-08-31", numerator: 4, denominator: 1, splitRatio: "4:1" }],
      priceBasis: "split_dividend_adjusted",
      dividendAmountBasis: "yahoo_chart_reported",
    });
    expect(chart).toHaveBeenCalledWith(
      "AAPL",
      {
        period1: new Date(actionArgs.startDate),
        period2: new Date(actionArgs.endDate),
        interval: "1d",
        events: "div|split",
      },
      { fetchOptions: { signal: expect.any(AbortSignal) }, validateResult: false },
    );
    const hk = await call("yahoo_corporate_actions", { ...actionArgs, ticker: "0700.HK" });
    expect(hk.data.dividends[1]).toMatchObject({
      amount: 3.4,
      currency: "HKD",
      date: "2020-08-07",
    });
    const missing = await call("yahoo_corporate_actions", { ...actionArgs, ticker: "MISSING" });
    expect(missing.data).toMatchObject({
      currency: null,
      exchangeTimezone: null,
      dividends: [
        { date: null, currency: null },
        { date: null, currency: null },
      ],
      gaps: expect.arrayContaining(["event_currency_unknown", "exchange_timezone_unknown"]),
    });
    const failed = await call("yahoo_news", { query: "FAIL", ignored: "fixture-secret" });
    expect(failed).toMatchObject({ isError: true, kind: "data_gap" });
    expect(stored(failed.evidenceId).rawPayload).toMatchObject({ status: 429 });
    for (const query of ["EMPTY", "BAD"])
      for (const tool of ["yahoo_news", "yahoo_find_instrument"])
        expect((await call(tool, { query })).kind).toBe("data_gap");
    for (const ticker of ["FAIL", "EMPTY", "WRONG"])
      expect((await call("yahoo_corporate_actions", { ...actionArgs, ticker })).kind).toBe(
        "data_gap",
      );
    const count = repository.listEvidence(session.id).length;
    for (const args of [
      { ...actionArgs, startDate: "2020-02-30" },
      { ...actionArgs, startDate: "1900-01-01" },
      { ...actionArgs, ticker: "https://private.local" },
    ])
      expect((await call("yahoo_corporate_actions", args)).isError).toBe(true);
    expect((await call("yahoo_news", { query: "X".repeat(81) })).isError).toBe(true);
    expect(repository.listEvidence(session.id)).toHaveLength(count);
    const records = [stored(identities.evidenceId), newsRecord, stored(actions.evidenceId)];
    const markdown = records.map(({ evidenceId }) => `[${evidenceId}]`).join(" ");
    requireReport({ stopReason: "end_turn", finalMessage: markdown }, records);
    expect(() =>
      requireReport({ stopReason: "end_turn", finalMessage: `[${failed.evidenceId}]` }, [
        stored(failed.evidenceId),
      ]),
    ).toThrow();
    const bundle = repository.saveReportSnapshot(session.id, {
      schemaVersion: 1,
      markdown,
      audit: citationsOf(markdown, records),
      frozenEvidence: records,
    }).bundle;
    const frozen = reportView(bundle);
    expect(frozen.frozenEvidence[1]?.rawPayload).toMatchObject({
      articles: expect.arrayContaining([first.data]),
    });
    expect(frozen.frozenEvidence[2]?.rawPayload).toMatchObject({
      dividends: actions.data.dividends,
      splits: actions.data.splits,
    });
    expect(repository.getLatestReportSnapshot(session.id)?.bundle).toEqual(bundle);
    const legacy = {
      ...newsRecord,
      rawPayload: { articles: [{ title: "old", articleUrl: "http://localhost" }] },
    };
    expect(evidenceView(legacy).rawPayload).toBeNull();
    const tampered = {
      ...newsRecord,
      rawPayload: {
        ...(newsRecord.rawPayload as object),
        articles: [
          {
            title: "Public headline",
            articleUrl: "https://finance.yahoo.com/news/article.html?secret=fixture-secret",
            body: "fixture-secret",
          },
        ],
      },
    };
    const projected = evidenceView(tampered);
    expect(projected.rawPayload).toMatchObject({ articles: [{ articleUrl: null }] });
    expect(JSON.stringify(projected)).not.toContain("fixture-secret");
    expect(
      eventView(
        {
          type: "evidence.recorded",
          seq: 1,
          schemaVersion: 1,
          timestamp: collectedAt,
          sessionId: session.id,
          evidenceId: newsRecord.evidenceId,
          kind: "data",
          title: newsRecord.title,
          source: newsRecord.source,
          asOf: newsRecord.asOf,
          summary: newsRecord.summary,
          url: newsRecord.url,
        },
        tampered,
      ),
    ).toMatchObject({ rawPayload: projected.rawPayload });
  } finally {
    await server.close();
    repository.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("retains partial epoch event timestamps, caps action payloads, and recomputes frozen metadata", async () => {
  const chart = vi.fn().mockResolvedValue({
    meta: { symbol: "AAPL", currency: "USD", exchangeTimezoneName: "America/New_York" },
    quotes: [],
    events: {
      dividends: Array.from({ length: 120 }, (_, i) => ({
        date: Date.parse("2020-01-01T14:30:00Z") / 1000 + i * 86400,
        amount: 0.25,
      })),
      splits: [{ date: new Date("2020-04-01T14:30:00Z"), numerator: 1, denominator: 4 }],
    },
  });
  const client: YahooFinanceClient = { chart, quote: vi.fn() };
  const raw = await fetchYahooCorporateActions("AAPL", "2020-01-01", "2021-01-01", {
    client,
    now: () => new Date(collectedAt),
  });
  expect(raw.dividends).toHaveLength(100);
  expect(raw.dividends[0]).toMatchObject({
    timestamp: "2020-01-01T14:30:00.000Z",
    date: "2020-01-01",
    amount: 0.25,
  });
  expect(raw.splits[0]).toMatchObject({ splitRatio: "1:4" });
  expect(raw.gaps).toEqual(expect.arrayContaining(["result_limit", "split_ratio_unreported"]));
  const projected = evidenceView({
    evidenceId: "ev_00000001",
    sessionId: "session",
    kind: "data",
    source: "yahoo:corporate_actions",
    title: "Actions",
    summary: "Actions",
    asOf: raw.asOf,
    createdAt: collectedAt,
    contentHash: "hash",
    rawPayload: { ...raw, asOf: "2020-01-02T00:00:00.000Z", secret: "fixture-secret" },
  });
  expect(projected.rawPayload).toMatchObject({
    asOf: raw.asOf,
    adjustedReturnTreatment: "dividends_already_reflected",
    previewTruncated: true,
    dividends: raw.dividends.slice(0, 30),
  });
  expect(JSON.stringify(projected)).not.toContain("fixture-secret");
});

it("cancels stalled requests and differentiates missing, rate-limited and invalid upstream data", async () => {
  const controller = new AbortController();
  const stalled = vi.fn().mockImplementation(() => new Promise(() => {}));
  const client: YahooFinanceClient = { search: stalled, quote: vi.fn(), chart: vi.fn() };
  const pending = fetchYahooNews("AAPL", { client, signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow("请求已取消");
  expect(stalled).toHaveBeenCalledTimes(1);
  const news = vi.fn().mockResolvedValue({
    quotes: [],
    news: [
      {
        title: "Partial article",
        publisher: "Example",
        link: "https://finance.yahoo.com/technology/ai/articles/story-123.html",
        providerPublishTime: Date.parse(newsTime) / 1000,
      },
      { title: "Future article", providerPublishTime: new Date("2027-01-01") },
    ],
  });
  const payload = await fetchYahooNews("AAPL", {
    client: { ...client, search: news },
    now: () => new Date(collectedAt),
  });
  expect(payload.articles).toMatchObject([
    {
      publishedAt: newsTime,
      articleUrl: "https://finance.yahoo.com/technology/ai/articles/story-123.html",
    },
    { publishedAt: null },
  ]);
  await expect(
    fetchYahooNews("AAPL", {
      client: {
        ...client,
        search: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error("fixture-secret"), { code: 429 })),
      },
    }),
  ).rejects.toMatchObject({ status: 429, message: expect.stringContaining("限流") });
  await expect(
    fetchYahooNews("AAPL", {
      client: {
        ...client,
        search: vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error("fixture-secret"), { name: "FailedYahooValidationError" }),
          ),
      },
    }),
  ).rejects.toThrow("响应格式异常");
  await expect(
    fetchYahooCorporateActions("AAPL", "2020-01-01", "2021-01-01", {
      client: {
        ...client,
        chart: vi.fn().mockRejectedValue(new Error("No data found, symbol may be delisted")),
      },
    }),
  ).rejects.toThrow("未找到标的或有效数据");
});

it("projects R1 adjustment classifications, instrument fallbacks, timezone and news gaps through real HTTP and WS", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "anchor-rp03c-r1-"));
  const repository = new AnchorRepository(path.join(dir, "evidence.sqlite"));
  const client: YahooFinanceClient = {
    quote: vi.fn(),
    search: vi.fn().mockResolvedValue({
      quotes: [
        {
          symbol: "TLT",
          isYahooFinance: true,
          shortname: "iShares 20+ Year Treasury Bond ",
          longname: "iShares 20+ Year Treasury Bond ETF",
          exchDisp: "NASDAQ",
          quoteType: "ETF",
        },
        {
          symbol: "TBIL",
          isYahooFinance: true,
          shortname: "F/m US Treasury 3 Month Bill Fu",
          longname: "F/m US Treasury 3 Month Bill Fund - ETF Class Shares",
          exchDisp: "<>",
          exchange: "NGM",
          quoteType: "ETF",
        },
        {
          symbol: "AAPL",
          isYahooFinance: true,
          shortname: "Apple Inc.",
          longname: "<script>bad</script>",
          exchDisp: "<>",
          exchange: "NMS",
          quoteType: "EQUITY",
        },
      ],
      news: [
        {
          title: "News",
          publisher: "Publisher",
          link: newsUrl,
          relatedTickers: ["AAPL"],
          providerPublishTime: new Date(newsTime),
        },
      ],
    }),
    chart: vi.fn().mockImplementation(async (ticker: string) => ({
      meta: {
        symbol: ticker,
        currency: "USD",
        exchangeTimezoneName: ticker === "AAPL" ? ["America/New_York"] : "America/New_York",
      },
      quotes: [],
      events: {
        splits: [
          {
            date: new Date("2020-08-31T13:30:00Z"),
            numerator: ticker === "T" ? 1324 : ticker === "GE" ? 1281 : ticker === "UVXY" ? 1 : 4,
            denominator: ticker === "T" || ticker === "GE" ? 1000 : ticker === "UVXY" ? 5 : 1,
          },
        ],
      },
    })),
  };
  const session = repository.createSession({ title: "RP03C R1", preferredAgent: "agy" });
  const append = (record: EvidenceRecord) =>
    repository.appendEvent({
      type: "evidence.recorded",
      sessionId: session.id,
      evidenceId: record.evidenceId,
      kind: record.kind,
      source: record.source,
      title: record.title,
      asOf: record.asOf,
      summary: record.summary,
      url: record.url,
    });
  const mcpServer = new AnchorMcpHttpServer({
    repository,
    yahooProviderOptions: { client, now: () => new Date(collectedAt) },
    providers: {
      marketRouter: {
        searchEastmoneySymbols: vi.fn().mockResolvedValue([]),
      },
    },
    onEvidenceRecorded: append,
  });
  const runManager = new RunManager({ repository, mcpServer });
  const server = new AnchorHttpWsServer({
    repository,
    mcpServer,
    runManager,
    credentialsStore: new CredentialsStore(path.join(dir, "credentials.json")),
  });
  let ws: WebSocket | undefined;
  try {
    const { baseUrl } = await server.listen(0);
    const run = mcpServer.registerRun(session.id);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/mcp/${run}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const { result } = await res.json();
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.content[0].text);
    };
    const records: EvidenceRecord[] = [];
    const collect = async (name: string, args: Record<string, unknown>) => {
      const response = await call(name, args);
      const record = repository.getEvidence(session.id, response.evidenceId);
      if (!record) throw new Error("Missing SQLite evidence");
      expect((await call("get_evidence", { evidenceId: record.evidenceId })).data).toEqual(
        record.rawPayload,
      );
      records.push(record);
      return record;
    };
    const identity = await collect("yahoo_find_instrument", { query: "Treasury" });
    expect(identity.rawPayload).toMatchObject({
      results: [
        { symbol: "TLT", name: "iShares 20+ Year Treasury Bond ETF", exchange: "NASDAQ" },
        {
          symbol: "TBIL",
          name: "F/m US Treasury 3 Month Bill Fund - ETF Class Shares",
          exchange: "NGM",
        },
        { symbol: "AAPL", name: "Apple Inc.", exchange: "NMS" },
      ],
    });
    for (const [ticker, ratio] of [
      ["T", "1324:1000"],
      ["GE", "1281:1000"],
      ["AAPL", "4:1"],
      ["UVXY", "1:5"],
    ]) {
      const record = await collect("yahoo_corporate_actions", { ...actionArgs, ticker });
      expect(record.rawPayload).toMatchObject({
        splitsBasis: "yahoo_reported_price_adjustment_events",
        splits: [{ splitRatio: ratio, actionType: "unverified", providerEvent: "splits" }],
        gaps: expect.arrayContaining(["adjustment_action_type_unverified"]),
      });
      if (ticker === "AAPL")
        expect(record.rawPayload).toMatchObject({
          exchangeTimezone: null,
          splits: [{ date: null }],
          gaps: expect.arrayContaining(["exchange_timezone_unknown"]),
        });
    }
    const news = await collect("yahoo_news", { query: "AAPL" });
    const legacyNews = repository.recordEvidence({
      ...news,
      rawPayload: {
        query: "AAPL",
        collectedAt,
        asOf: newsTime,
        asOfBasis: "latest_publication",
        articles: [
          {
            title: "News",
            publisher: "Publisher",
            relatedTickers: ["AAPL"],
            articleUrl: `${newsUrl}?secret=fixture-secret`,
            publishedAt: "2027-01-01T00:00:00.000Z",
          },
        ],
        gaps: [],
      },
    });
    append(legacyNews);
    records.push(legacyNews);
    const previousAction = records[1];
    if (!previousAction) throw new Error("Missing action evidence");
    const legacyAction = repository.recordEvidence({
      ...previousAction,
      rawPayload: {
        ...(previousAction.rawPayload as object),
        exchangeTimezone: ["America/New_York"],
        splits: [
          {
            timestamp: "2020-08-31T13:30:00.000Z",
            date: "2020-08-31",
            numerator: 1324,
            denominator: 1000,
            splitRatio: "1324:1000",
          },
        ],
        gaps: [],
      },
    });
    append(legacyAction);
    records.push(legacyAction);
    const markdown = records.map((r) => `[${r.evidenceId}]`).join(" ");
    repository.saveReportSnapshot(session.id, {
      schemaVersion: 1,
      markdown,
      audit: citationsOf(markdown, records),
      frozenEvidence: records,
    });
    const auth = await fetch(`${baseUrl}/auth/session`, {
      method: "POST",
      headers: { Origin: baseUrl },
    });
    expect(auth.status).toBe(204);
    const cookie = auth.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("Missing session cookie");
    const detailRes = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      headers: { Cookie: cookie },
    });
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    const projected = detail.evidence.find(
      (r: EvidenceRecord) => r.evidenceId === legacyNews.evidenceId,
    );
    expect(projected).toMatchObject({
      asOf: collectedAt,
      rawPayload: {
        asOf: collectedAt,
        asOfBasis: "collection_time",
        articles: [{ articleUrl: null, publishedAt: null }],
        gaps: expect.arrayContaining([
          "publication_time_unknown",
          "public_article_link_unavailable",
        ]),
      },
    });
    const actionView = detail.evidence.find(
      (r: EvidenceRecord) => r.evidenceId === legacyAction.evidenceId,
    );
    expect(actionView.rawPayload).toMatchObject({
      exchangeTimezone: null,
      splitsBasis: "yahoo_reported_price_adjustment_events",
      splits: [{ date: null, actionType: "unverified", splitRatio: "1324:1000" }],
      gaps: expect.arrayContaining([
        "exchange_timezone_unknown",
        "adjustment_action_type_unverified",
      ]),
    });
    const expected = records.map(evidenceView);
    expect(detail.report.frozenEvidence).toEqual(expected);
    expect(detail.evidence).toEqual(expect.arrayContaining(expected));
    expect(JSON.stringify(detail)).not.toContain("fixture-secret");
    // Verify true WS replay (and the live projection of the same persisted evidence).
    ws = new WebSocket(`${baseUrl.replace("http:", "ws:")}/ws`, {
      headers: { Origin: baseUrl, Cookie: cookie },
    });
    const received: WorkbenchEvent[] = [];
    ws.on("message", (message) => {
      const frame = JSON.parse(message.toString());
      if (frame.type === "event") received.push(frame.event);
    });
    await new Promise<void>((resolve, reject) => {
      ws?.once("open", resolve);
      ws?.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "subscribe", sessionId: session.id, lastSeq: 0 }));
    await vi.waitFor(() => expect(received).toHaveLength(records.length));
    for (const r of expected) {
      const event = received.find(
        (e) => e.type === "evidence.recorded" && e.evidenceId === r.evidenceId,
      );
      expect(event).toMatchObject({ rawPayload: r.rawPayload, asOf: r.asOf });
      expect(detail.events).toContainEqual(event);
    }
    server.broadcastEvent(append(legacyNews));
    await vi.waitFor(() => expect(received).toHaveLength(records.length + 1));
    expect(received.at(-1)).toMatchObject({ asOf: collectedAt, rawPayload: projected.rawPayload });
    expect(repository.getEvidence(session.id, legacyNews.evidenceId)).toEqual(legacyNews);
    expect(repository.getLatestReportSnapshot(session.id)?.bundle.frozenEvidence).toEqual(records);
  } finally {
    ws?.terminate();
    await server.close();
    await mcpServer.close();
    repository.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("validates raw news publication instants before Yahoo SDK coercion across evidence surfaces", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "anchor-rp03c-r2-"));
  const repository = new AnchorRepository(path.join(dir, "evidence.sqlite"));
  const session = repository.createSession({ title: "RP03C R2", preferredAgent: "agy" });
  const latest = "2026-02-28T12:00:00.000Z";
  const earlier = "2026-02-26T12:00:00.000Z";
  const fixtures = [
    ["impossible-day", "2026-02-30T12:00:00Z", null],
    ["only-date", "2026-02-27", null],
    ["valid", "2026-02-28T12:00:00Z", latest],
    ["epoch", Date.parse(earlier) / 1000, earlier],
    ["raw-epoch", { raw: Date.parse(earlier) / 1000 }, earlier],
    ["millis", earlier, earlier],
    ["no-seconds", "2026-02-27T12:00Z", null],
    ["no-zone", "2026-02-27T12:00:00", null],
    ["midnight-rollover", "2026-02-27T24:00:00Z", null],
    ["invalid-leap-day", "2025-02-29T12:00:00Z", null],
    ["valid-leap-day", "2024-02-29T12:00:00Z", "2024-02-29T12:00:00.000Z"],
    ["milliseconds-epoch", Date.parse(earlier), null],
    ["fractional-epoch", Date.parse(earlier) / 1000 + 0.5, null],
    ["future", "2027-01-01T00:00:00Z", null],
    ["missing", undefined, null],
  ] as const;
  const realFetch = globalThis.fetch;
  let upstreamRequests = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname.endsWith(".finance.yahoo.com") && url.pathname === "/v1/finance/search") {
      upstreamRequests++;
      const entries =
        url.searchParams.get("q") === "UNKNOWN"
          ? fixtures.filter(([, , expected]) => expected === null)
          : fixtures;
      return Response.json({
        quotes: [],
        news: entries.map(([title, providerPublishTime]) => ({
          uuid: title,
          title,
          publisher: "Publisher",
          link: `https://finance.yahoo.com/news/${title}.html`,
          providerPublishTime,
          type: "STORY",
          relatedTickers: ["AAPL"],
        })),
      });
    }
    return realFetch(input, init);
  });
  const mcpServer = new AnchorMcpHttpServer({
    repository,
    yahooProviderOptions: { now: () => new Date(collectedAt) },
    onEvidenceRecorded: (record) =>
      repository.appendEvent({
        type: "evidence.recorded",
        sessionId: session.id,
        evidenceId: record.evidenceId,
        kind: record.kind,
        source: record.source,
        title: record.title,
        asOf: record.asOf,
        summary: record.summary,
        url: record.url,
      }),
  });
  const server = new AnchorHttpWsServer({
    repository,
    mcpServer,
    runManager: new RunManager({ repository, mcpServer }),
    credentialsStore: new CredentialsStore(path.join(dir, "credentials.json")),
  });
  let ws: WebSocket | undefined;
  try {
    const { baseUrl } = await server.listen(0);
    const run = mcpServer.registerRun(session.id);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/mcp/${run}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const { result } = await res.json();
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.content[0].text);
    };
    const records: EvidenceRecord[] = [];
    for (const query of ["AAPL", "UNKNOWN"]) {
      const response = await call("yahoo_news", { query });
      const expected = query === "AAPL" ? fixtures : fixtures.filter(([, , time]) => time === null);
      const asOf = query === "AAPL" ? latest : collectedAt;
      const asOfBasis = query === "AAPL" ? "latest_publication" : "collection_time";
      expect(response).toMatchObject({
        kind: "data",
        asOf,
        data: {
          asOf,
          asOfBasis,
          articles: expected.map(([title, , publishedAt]) => ({ title, publishedAt })),
          gaps: expect.arrayContaining(["publication_time_unknown"]),
        },
      });
      const record = repository.getEvidence(session.id, response.evidenceId);
      if (!record) throw new Error("Missing persisted news evidence");
      expect(record.asOf).toBe(asOf);
      expect(record.rawPayload).toEqual(response.data);
      expect((await call("get_evidence", { evidenceId: record.evidenceId })).data).toEqual(
        record.rawPayload,
      );
      records.push(record);
    }
    expect(upstreamRequests).toBe(2);
    const markdown = records.map((record) => `[${record.evidenceId}]`).join(" ");
    repository.saveReportSnapshot(session.id, {
      schemaVersion: 1,
      markdown,
      audit: citationsOf(markdown, records),
      frozenEvidence: records,
    });
    const auth = await fetch(`${baseUrl}/auth/session`, {
      method: "POST",
      headers: { Origin: baseUrl },
    });
    expect(auth.status).toBe(204);
    const cookie = auth.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("Missing session cookie");
    const detailResponse = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      headers: { Cookie: cookie },
    });
    expect(detailResponse.status).toBe(200);
    const detail = await detailResponse.json();
    ws = new WebSocket(`${baseUrl.replace("http:", "ws:")}/ws`, {
      headers: { Origin: baseUrl, Cookie: cookie },
    });
    const received: WorkbenchEvent[] = [];
    ws.on("message", (message) => {
      const frame = JSON.parse(message.toString());
      if (frame.type === "event") received.push(frame.event);
    });
    await new Promise<void>((resolve, reject) => {
      ws?.once("open", resolve);
      ws?.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "subscribe", sessionId: session.id, lastSeq: 0 }));
    await vi.waitFor(() => expect(received).toHaveLength(records.length));
    for (const record of records) {
      // Public views omit the payload-level sourceUrl, retaining the evidence URL.
      const expected = evidenceView(record);
      expect(expected.rawPayload).toMatchObject({
        asOf: record.asOf,
        articles: (record.rawPayload as { articles: unknown[] }).articles,
        gaps: (record.rawPayload as { gaps: string[] }).gaps,
      });
      expect(
        detail.evidence.find((r: EvidenceRecord) => r.evidenceId === record.evidenceId),
      ).toEqual(expected);
      expect(
        detail.report.frozenEvidence.find(
          (r: EvidenceRecord) => r.evidenceId === record.evidenceId,
        ),
      ).toEqual(expected);
      expect(
        received.find(
          (event) => event.type === "evidence.recorded" && event.evidenceId === record.evidenceId,
        ),
      ).toMatchObject({ asOf: expected.asOf, rawPayload: expected.rawPayload });
    }
  } finally {
    ws?.terminate();
    await server.close();
    await mcpServer.close();
    repository.close();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  }
});
