import { marketSearchQuerySchema, marketSymbolSchema } from "@anchor/shared";
import {
  DataSourceError,
  type YahooProviderOptions,
  createYahooClient,
  exchangeDateFormatter,
  extractStatusCode,
  searchYahooSymbols,
} from "./yahoo.js";

const INSTRUMENT_LIMIT = 12;
const NEWS_LIMIT = 20;
const ACTION_LIMIT = 100;
const LOOKUP_URL = "https://finance.yahoo.com/lookup/";
const TYPES = new Set([
  "EQUITY",
  "ETF",
  "MUTUALFUND",
  "INDEX",
  "CURRENCY",
  "CRYPTOCURRENCY",
  "FUTURE",
  "OPTION",
  "MONEY_MARKET",
]);
const GAPS = new Set([
  "search_coverage_unknown",
  "invalid_or_missing_fields",
  "result_limit",
  "article_full_text_unavailable",
  "news_history_pagination_unavailable",
  "sentiment_and_impact_unavailable",
  "publication_time_unknown",
  "public_article_link_unavailable",
  "related_tickers_unknown",
  "corporate_action_coverage_unknown",
  "event_currency_unknown",
  "future_window_unobserved",
  "split_ratio_unreported",
  "adjustment_action_type_unverified",
  "exchange_timezone_unknown",
  "dividend_payment_and_declared_amount_unverified",
]);

function row(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function symbol(value: unknown): string | null {
  const parsed = marketSymbolSchema.safeParse(value);
  return parsed.success && parsed.data !== "." && parsed.data !== ".." ? parsed.data : null;
}
function text(value: unknown, max: number): string | null {
  return typeof value === "string" &&
    value.length <= max &&
    value.trim().length > 0 &&
    !/[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
    ? value.trim()
    : null;
}
function instrumentName(value: unknown): string | null {
  const name = text(value, 200);
  return name &&
    /^[\p{L}\p{N}\p{M} .,&'’()/+%\-]+$/u.test(name) &&
    !name.startsWith("/") &&
    !name.includes("//")
    ? name
    : null;
}
function exchangeTimezone(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 100 &&
    /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value) &&
    exchangeDateFormatter(value)
    ? value
    : null;
}
function instant(value: unknown): string | null {
  if (
    !(value instanceof Date) &&
    (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))
  )
    return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const iso = date.toISOString();
  return typeof value === "string" &&
    iso !== value.replace(/Z$/, value.includes(".") ? "Z" : ".000Z")
    ? null
    : iso;
}
function validActionDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    instant(`${value}T00:00:00.000Z`) !== null
  );
}
function currency(value: unknown): string | null {
  // Preserve common minor-unit quote currencies exactly as Yahoo reports them.
  return typeof value === "string" && /^(?:[A-Z]{3}|GBp|ZAc|ILa)$/.test(value) ? value : null;
}
function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
/** Preserve only the original public Yahoo article URL in known article path shapes. */
function yahooArticleUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500 || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    )
      return null;
    const article =
      /^(?:\/[a-z]{2})?\/(?:news|(?:markets|technology|energy|personal-finance|economy)(?:\/[a-z-]+){0,3}\/articles?)\/[a-z0-9-]+\.html$/i.test(
        url.pathname,
      );
    return ["finance.yahoo.com", "news.yahoo.com"].includes(url.hostname) &&
      article &&
      url.href === value
      ? value
      : null;
  } catch {
    return null;
  }
}
function gap(message: string, status?: number): DataSourceError {
  return new DataSourceError({
    source: "yahoo",
    message,
    status,
    guidance: "请调整查询范围或稍后重试 Yahoo Finance 数据源。",
  });
}
async function request<T>(
  options: YahooProviderOptions,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  let abort: (() => void) | undefined;
  try {
    if (signal.aborted) throw gap("Yahoo Finance 请求已取消。");
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(gap("Yahoo Finance 请求超时或取消。"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([stopped, operation(signal)]);
  } catch (error) {
    // Raw vendor exceptions can contain request URLs or credentials.
    if (signal.aborted)
      throw gap(deadline.aborted ? "Yahoo Finance 请求超时。" : "Yahoo Finance 请求已取消。");
    const cause =
      error instanceof DataSourceError && error.cause instanceof Error ? error.cause : error;
    const code = row(cause).code;
    const status =
      typeof code === "number" && Number.isInteger(code) && code >= 400 && code <= 599
        ? code
        : extractStatusCode(error);
    if (cause instanceof Error && cause.name === "FailedYahooValidationError")
      throw gap("Yahoo Finance 上游响应格式异常。");
    if (
      cause instanceof Error &&
      /^No data found(?:, symbol may be delisted)?$/i.test(cause.message)
    )
      throw gap("Yahoo Finance 未找到标的或有效数据，标的可能已退市。");
    if (status === 429) throw gap("Yahoo Finance 请求限流（HTTP 429）。", status);
    if (status !== undefined) throw gap(`Yahoo Finance 请求失败（HTTP ${status}）。`, status);
    throw gap("Yahoo Finance 请求失败或上游响应格式异常。");
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
function instrument(value: unknown) {
  const raw = row(value);
  const ticker = symbol(raw.symbol);
  if (!ticker) return null;
  const name = instrumentName(raw.name);
  const exchange = instrumentName(raw.exchange);
  const type = typeof raw.quoteType === "string" && TYPES.has(raw.quoteType) ? raw.quoteType : null;
  return {
    symbol: ticker,
    name,
    exchange,
    quoteType: type,
    sourceUrl: `https://finance.yahoo.com/quote/${ticker}`,
  };
}
function providerInstant(value: unknown): unknown {
  // The library coerces epoch seconds when the schema matches. Partial responses may retain seconds.
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value < 100_000_000_000
    ? new Date(value * 1000)
    : value;
}
/** Validate the original SDK-supported wire formats before Date coercion. */
function rawNewsInstant(value: unknown): string | null {
  if (typeof value === "string") return instant(value);
  const seconds = typeof value === "number" ? value : row(value).raw;
  return typeof seconds === "number" ? instant(providerInstant(seconds)) : null;
}

const fetchNewsWithValidatedTimes: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!response.ok) return response;
  let payload: unknown;
  try {
    payload = await response.clone().json();
  } catch {
    // Let the SDK handle non-JSON responses and upstream errors as usual.
    return response;
  }
  const news = row(payload).news;
  if (!Array.isArray(news)) return response;
  for (const item of news) {
    const article = row(item);
    // SDK 4.0.6 coerces date-only strings and impossible calendar dates even
    // with validateResult:false. Null survives coercion and yields an explicit gap.
    if (article === item) article.providerPublishTime = rawNewsInstant(article.providerPublishTime);
  }
  return new Response(JSON.stringify(payload), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

function newsArticle(value: unknown, collectedAt: string, gaps: Set<string>) {
  const raw = row(value);
  const title = text(raw.title, 300);
  if (!title) {
    gaps.add("invalid_or_missing_fields");
    return null;
  }
  const timestamp = instant(raw.publishedAt);
  const relatedTickers = Array.isArray(raw.relatedTickers)
    ? [
        ...new Set(
          raw.relatedTickers
            .slice(0, 20)
            .map(symbol)
            .filter((item) => item !== null),
        ),
      ]
    : [];
  const publisher = text(raw.publisher, 100);
  const articleUrl = yahooArticleUrl(raw.articleUrl);
  const publishedAt = timestamp && timestamp <= collectedAt ? timestamp : null;
  if (!publisher) gaps.add("invalid_or_missing_fields");
  if (!articleUrl) gaps.add("public_article_link_unavailable");
  if (!publishedAt) gaps.add("publication_time_unknown");
  if (
    !relatedTickers.length ||
    (Array.isArray(raw.relatedTickers) && raw.relatedTickers.length > relatedTickers.length)
  )
    gaps.add("related_tickers_unknown");
  return { title, publisher, articleUrl, publishedAt, relatedTickers };
}
export async function fetchYahooInstruments(query: string, options: YahooProviderOptions = {}) {
  if (!marketSearchQuerySchema.safeParse(query).success)
    throw gap("Yahoo Finance 证券检索参数无效。");
  if (options.client && !options.client.search)
    throw gap("Yahoo Finance 客户端不具备证券检索能力。");
  const quotes = await request(options, (signal) =>
    searchYahooSymbols(query, signal, options.client, true),
  );
  if (!Array.isArray(quotes)) throw gap("Yahoo Finance 证券检索响应格式异常。");
  const collectedAt = (options.now ?? (() => new Date()))().toISOString();
  const gaps = new Set(["search_coverage_unknown"]);
  if (quotes.length >= INSTRUMENT_LIMIT) gaps.add("result_limit");
  const results = [];
  const seen = new Set<string>();
  for (const value of quotes.slice(0, INSTRUMENT_LIMIT)) {
    const raw = row(value);
    if (raw.isYahooFinance !== true) {
      if (raw.isYahooFinance !== false) gaps.add("invalid_or_missing_fields");
      continue;
    }
    const item = instrument({
      symbol: raw.symbol,
      name: instrumentName(raw.longname) ?? instrumentName(raw.shortname),
      exchange: instrumentName(raw.exchDisp) ?? instrumentName(raw.exchange),
      quoteType: raw.quoteType,
    });
    if (!item || !item.name || !item.exchange || !item.quoteType)
      gaps.add("invalid_or_missing_fields");
    if (item && !seen.has(item.symbol)) {
      results.push(item);
      seen.add(item.symbol);
    }
  }
  if (!results.length) throw gap("Yahoo Finance 未返回有效证券检索结果；覆盖范围未知。");
  return {
    query,
    results,
    limit: INSTRUMENT_LIMIT,
    collectedAt,
    asOf: collectedAt,
    asOfBasis: "collection_time",
    sourceUrl: LOOKUP_URL,
    gaps: [...gaps],
  };
}
export async function fetchYahooNews(query: string, options: YahooProviderOptions = {}) {
  if (!marketSearchQuerySchema.safeParse(query).success)
    throw gap("Yahoo Finance 新闻检索参数无效。");
  const client = options.client ?? createYahooClient();
  if (!client.search) throw gap("Yahoo Finance 客户端不具备新闻检索能力。");
  const search = client.search.bind(client);
  const raw = await request(options, (signal) =>
    search(
      query,
      { quotesCount: 0, newsCount: NEWS_LIMIT },
      { fetchOptions: { signal }, validateResult: false, fetch: fetchNewsWithValidatedTimes },
    ),
  );
  if (!Array.isArray(raw?.news)) throw gap("Yahoo Finance 新闻检索响应缺少新闻列表。");
  const collectedAt = (options.now ?? (() => new Date()))().toISOString();
  const gaps = new Set([
    "article_full_text_unavailable",
    "news_history_pagination_unavailable",
    "sentiment_and_impact_unavailable",
  ]);
  if (raw.news.length >= NEWS_LIMIT) gaps.add("result_limit");
  const articles = [];
  const seen = new Set<string>();
  for (const value of raw.news.slice(0, NEWS_LIMIT)) {
    const item = row(value);
    const article = newsArticle(
      {
        title: item.title,
        publisher: item.publisher,
        articleUrl: item.link,
        publishedAt: providerInstant(item.providerPublishTime),
        relatedTickers: item.relatedTickers,
      },
      collectedAt,
      gaps,
    );
    if (!article) continue;
    const key = article.articleUrl ?? JSON.stringify(article);
    if (!seen.has(key)) {
      articles.push(article);
      seen.add(key);
    }
  }
  if (!articles.length)
    throw gap("Yahoo Finance 未返回有效新闻元数据；全文、历史分页和结构化情绪/影响均未取得。");
  const latest = articles
    .flatMap(({ publishedAt }) => (publishedAt ? [publishedAt] : []))
    .sort()
    .at(-1);
  return {
    query,
    articles,
    limit: NEWS_LIMIT,
    collectedAt,
    asOf: latest ?? collectedAt,
    asOfBasis: latest ? "latest_publication" : "collection_time",
    sourceUrl: LOOKUP_URL,
    gaps: [...gaps],
  };
}
function actionTime(
  raw: Record<string, unknown>,
  start: string,
  end: string,
  collectedAt: string,
  timezone: string | null,
) {
  const timestamp = instant(raw.timestamp);
  if (!timestamp || timestamp < start || timestamp >= end || timestamp > collectedAt) return null;
  return {
    timestamp,
    date: timezone ? (exchangeDateFormatter(timezone)?.format(new Date(timestamp)) ?? null) : null,
  };
}
function dividend(
  raw: Record<string, unknown>,
  time: { timestamp: string; date: string | null },
  unit: string | null,
) {
  const amount = positive(raw.amount);
  return amount === null ? null : { ...time, amount, currency: unit };
}
function priceAdjustment(
  raw: Record<string, unknown>,
  time: { timestamp: string; date: string | null },
) {
  const numerator = positive(raw.numerator);
  const denominator = positive(raw.denominator);
  if (!numerator || !denominator || !Number.isFinite(numerator / denominator)) return null;
  const splitRatio = `${numerator}:${denominator}`;
  if (raw.splitRatio !== undefined && raw.splitRatio !== null && raw.splitRatio !== splitRatio)
    return null;
  // Yahoo groups price adjustment events (including spin-offs) under events.splits.
  // Preserve the vendor ratio and field for compatible evidence paths without inferring legal action type.
  return {
    ...time,
    numerator,
    denominator,
    splitRatio,
    actionType: "unverified",
    providerEvent: "splits",
  };
}
export function validActionWindow(start: unknown, end: unknown): boolean {
  return (
    validActionDate(start) &&
    validActionDate(end) &&
    start < end &&
    (Date.parse(end) - Date.parse(start)) / 86_400_000 <= 3660
  );
}
export async function fetchYahooCorporateActions(
  ticker: string,
  startDate: string,
  endDate: string,
  options: YahooProviderOptions = {},
) {
  if (!symbol(ticker) || !validActionWindow(startDate, endDate))
    throw gap("Yahoo Finance 公司行动参数无效。");
  const now = options.now ?? (() => new Date());
  const requestedAt = now().toISOString();
  const start = new Date(startDate).toISOString();
  const end = new Date(endDate).toISOString();
  if (start >= requestedAt) throw gap("Yahoo Finance 公司行动查询开始日期尚未到达。");
  const client = options.client ?? createYahooClient();
  const requestedThrough = end < requestedAt ? end : requestedAt;
  const raw = await request(options, (signal) =>
    client.chart(
      ticker,
      {
        period1: new Date(start),
        period2: new Date(requestedThrough),
        interval: "1d",
        events: "div|split",
      },
      { fetchOptions: { signal }, validateResult: false },
    ),
  );
  if (raw?.meta?.symbol !== ticker) throw gap("Yahoo Finance 公司行动返回标的缺失或不匹配。");
  const collectedAt = now().toISOString();
  const unit = currency(raw.meta.currency);
  const timezone = exchangeTimezone(raw.meta.exchangeTimezoneName);
  const gaps = new Set([
    "corporate_action_coverage_unknown",
    "dividend_payment_and_declared_amount_unverified",
  ]);
  if (!unit) gaps.add("event_currency_unknown");
  if (requestedThrough < end) gaps.add("future_window_unobserved");
  if (!timezone) gaps.add("exchange_timezone_unknown");
  const dividends = [];
  const splits = [];
  const seen = new Set<string>();
  for (const kind of ["dividends", "splits"] as const) {
    const values = raw.events?.[kind];
    if (values === undefined) continue;
    if (!Array.isArray(values)) {
      gaps.add("invalid_or_missing_fields");
      continue;
    }
    if (values.length > ACTION_LIMIT) gaps.add("result_limit");
    for (const value of values.slice(0, ACTION_LIMIT)) {
      const item = row(value);
      const time = actionTime(
        { timestamp: providerInstant(item.date) },
        start,
        requestedThrough,
        collectedAt,
        timezone,
      );
      if (!time) {
        gaps.add("invalid_or_missing_fields");
        continue;
      }
      const event = kind === "dividends" ? dividend(item, time, unit) : priceAdjustment(item, time);
      if (!event) {
        gaps.add("invalid_or_missing_fields");
        continue;
      }
      if (kind === "splits" && item.splitRatio == null) gaps.add("split_ratio_unreported");
      const key = JSON.stringify(event);
      if (seen.has(key)) continue;
      seen.add(key);
      if ("amount" in event) dividends.push(event);
      else splits.push(event);
    }
  }
  if (splits.length) gaps.add("adjustment_action_type_unverified");
  if (!dividends.length && !splits.length)
    throw gap("Yahoo Finance 未返回该区间有效分红或价格调整事件；无法确认无公司行动或完整覆盖。");
  dividends.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  splits.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const latest = [...dividends, ...splits]
    .map(({ timestamp }) => timestamp)
    .sort()
    .at(-1);
  return {
    ticker,
    startDate,
    endDate,
    requestedThrough,
    collectedAt,
    asOf: latest ?? collectedAt,
    asOfBasis: "latest_event",
    currency: unit,
    exchangeTimezone: timezone,
    dividends,
    splits,
    splitsBasis: "yahoo_reported_price_adjustment_events",
    limitPerType: ACTION_LIMIT,
    priceBasis: "split_dividend_adjusted",
    adjustedReturnTreatment: "dividends_already_reflected",
    dividendAmountBasis: "yahoo_chart_reported",
    sourceUrl: `https://finance.yahoo.com/quote/${ticker}/history/`,
    gaps: [...gaps],
  };
}

/** Re-validate stored payloads at the public REST/event/frozen projection boundary. */
export function projectYahooResearch(source: string, value: unknown): unknown {
  const raw = row(value);
  const collectedAt = instant(raw.collectedAt);
  if (!collectedAt) return null;
  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps.filter((v): v is string => typeof v === "string" && GAPS.has(v)).slice(0, GAPS.size)
    : [];
  const query = marketSearchQuerySchema.safeParse(raw.query);
  if (source === "yahoo:find_instrument" && query.success && Array.isArray(raw.results)) {
    return {
      query: query.data,
      collectedAt,
      asOf: collectedAt,
      asOfBasis: "collection_time",
      limit: INSTRUMENT_LIMIT,
      results: raw.results.slice(0, INSTRUMENT_LIMIT).map(instrument).filter(Boolean),
      gaps: [...new Set(["search_coverage_unknown", ...gaps])],
    };
  }
  if (source === "yahoo:news" && query.success && Array.isArray(raw.articles)) {
    const newsGaps = new Set([
      "article_full_text_unavailable",
      "news_history_pagination_unavailable",
      "sentiment_and_impact_unavailable",
      ...gaps,
    ]);
    if (raw.articles.length >= NEWS_LIMIT) newsGaps.add("result_limit");
    const articles = raw.articles
      .slice(0, NEWS_LIMIT)
      .map((item) => newsArticle(item, collectedAt, newsGaps))
      .filter((v) => v !== null);
    const latest = articles
      .flatMap(({ publishedAt }) => (publishedAt ? [publishedAt] : []))
      .sort()
      .at(-1);
    return {
      query: query.data,
      collectedAt,
      asOf: latest ?? collectedAt,
      asOfBasis: latest ? "latest_publication" : "collection_time",
      limit: NEWS_LIMIT,
      articles,
      gaps: [...newsGaps],
    };
  }
  const ticker = symbol(raw.ticker);
  if (
    source !== "yahoo:corporate_actions" ||
    !ticker ||
    !validActionDate(raw.startDate) ||
    !validActionDate(raw.endDate) ||
    !validActionWindow(raw.startDate, raw.endDate)
  )
    return null;
  const requestedThrough = instant(raw.requestedThrough);
  const start = `${raw.startDate}T00:00:00.000Z`;
  if (
    !requestedThrough ||
    requestedThrough > `${raw.endDate}T00:00:00.000Z` ||
    requestedThrough <= start ||
    requestedThrough > collectedAt
  )
    return null;
  const timezone = exchangeTimezone(raw.exchangeTimezone);
  const unit = currency(raw.currency);
  const dividends = Array.isArray(raw.dividends)
    ? raw.dividends.slice(0, ACTION_LIMIT).flatMap((value) => {
        const item = row(value);
        const time = actionTime(item, start, requestedThrough, collectedAt, timezone);
        const event = time && dividend(item, time, unit);
        return event ? [event] : [];
      })
    : [];
  const splits = Array.isArray(raw.splits)
    ? raw.splits.slice(0, ACTION_LIMIT).flatMap((value) => {
        const item = row(value);
        const time = actionTime(item, start, requestedThrough, collectedAt, timezone);
        const event = time && priceAdjustment(item, time);
        return event ? [event] : [];
      })
    : [];
  const latest = [...dividends, ...splits]
    .map(({ timestamp }) => timestamp)
    .sort()
    .at(-1);
  if (!latest) return null;
  const actionGaps = new Set([
    "corporate_action_coverage_unknown",
    "dividend_payment_and_declared_amount_unverified",
    ...gaps,
  ]);
  if (!timezone) actionGaps.add("exchange_timezone_unknown");
  if (!unit) actionGaps.add("event_currency_unknown");
  if (splits.length) actionGaps.add("adjustment_action_type_unverified");
  return {
    ticker,
    startDate: raw.startDate,
    endDate: raw.endDate,
    requestedThrough,
    collectedAt,
    asOf: latest,
    asOfBasis: "latest_event",
    currency: unit,
    exchangeTimezone: timezone,
    priceBasis: "split_dividend_adjusted",
    adjustedReturnTreatment: "dividends_already_reflected",
    dividendAmountBasis: "yahoo_chart_reported",
    dividends: dividends.slice(0, 30),
    splits: splits.slice(0, 30),
    splitsBasis: "yahoo_reported_price_adjustment_events",
    limitPerType: ACTION_LIMIT,
    gaps: [...actionGaps],
    previewTruncated:
      (Array.isArray(raw.dividends) && raw.dividends.length > 30) ||
      (Array.isArray(raw.splits) && raw.splits.length > 30),
  };
}
