import { DataSourceError } from "./data-source-error.js";

const GAMMA_BASE_URL = "https://gamma-api.polymarket.com";
const POLYMARKET_BASE_URL = "https://polymarket.com";
const MAX_QUERY_LENGTH = 100;
const MAX_LIMIT = 20;
const MAX_OFFSET = 10_000;
const RESPONSE_BYTES = 4 * 1024 * 1024;

export interface PredictionMarketSearchOptions {
  query: string;
  limit?: number | undefined;
  offset?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => Date) | undefined;
}

export interface PredictionMarketOutcome {
  outcome: string;
  price: number;
  probability: number;
}

export interface PredictionMarket {
  id: string;
  title: string;
  question: string;
  endDate: string;
  observedAt: string;
  sourceUrl: string;
  publicLinks: string[];
  outcomes: PredictionMarketOutcome[];
}

export interface PredictionMarketCoverage {
  requested: number;
  returned: number;
  dropped: number;
  gaps: Array<{ reason: string; count: number }>;
  page: {
    offset: number;
    limit: number;
    returned: number;
    nextOffset: number | null;
    hasMore: boolean;
  };
}

export interface PredictionMarketSearchResult {
  query: string;
  observedAt: string;
  sourceUrl: string;
  publicLinks: string[];
  markets: PredictionMarket[];
  coverage: PredictionMarketCoverage;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? value : null;
}

function boundedNumber(value: unknown): number | null {
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
}

function parseStringList(value: unknown): string[] | null {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  if (!Array.isArray(parsed)) return null;
  const result = parsed.map(nonEmptyString);
  return result.every((item): item is string => item !== null) ? result : null;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function safePublicUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !["polymarket.com", "www.polymarket.com"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !/^\/event\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function generatedEventUrl(slug: unknown): string | null {
  const value = nonEmptyString(slug);
  return value && /^[A-Za-z0-9_-]+$/.test(value)
    ? safePublicUrl(`${POLYMARKET_BASE_URL}/event/${value}`)
    : null;
}

function generatedMarketUrl(eventSlug: unknown, marketSlug: unknown): string | null {
  const event = nonEmptyString(eventSlug);
  const market = nonEmptyString(marketSlug);
  return event && market && /^[A-Za-z0-9_-]+$/.test(event) && /^[A-Za-z0-9_-]+$/.test(market)
    ? safePublicUrl(`${POLYMARKET_BASE_URL}/event/${event}/${market}`)
    : null;
}

function addGap(gaps: Map<string, number>, reason: string): void {
  gaps.set(reason, (gaps.get(reason) ?? 0) + 1);
}

function isClosedOrExpired(item: RecordValue, now: number): boolean {
  if (item.closed === true || item.archived === true || item.active === false) return true;
  const endDate = validDate(item.endDate);
  return endDate !== null && Date.parse(endDate) <= now;
}

function toMarket(
  event: RecordValue,
  raw: unknown,
  observedAt: string,
  sourceUrl: string,
  now: number,
  gaps: Map<string, number>,
): PredictionMarket | null {
  if (!isRecord(raw)) {
    addGap(gaps, "invalid_market");
    return null;
  }
  const eventEndDate = validDate(event.endDate);
  if (event.endDate !== undefined && eventEndDate === null) {
    addGap(gaps, "invalid_event_end_date");
    return null;
  }
  if (isClosedOrExpired(event, now)) {
    addGap(gaps, "closed_or_expired_event");
    return null;
  }
  const id = nonEmptyString(raw.id);
  const question = nonEmptyString(raw.question);
  const title = nonEmptyString(raw.title) ?? nonEmptyString(event.title) ?? question;
  const endDate = validDate(raw.endDate) ?? eventEndDate;
  if (raw.endDate !== undefined && validDate(raw.endDate) === null) {
    addGap(gaps, "invalid_market_end_date");
    return null;
  }
  if (!id || !question || !title || !endDate) {
    addGap(gaps, "invalid_market_fields");
    return null;
  }
  if (isClosedOrExpired(raw, now)) {
    addGap(gaps, "closed_or_expired_market");
    return null;
  }
  const outcomes = parseStringList(raw.outcomes);
  const prices = parseStringList(raw.outcomePrices);
  if (!outcomes || !prices || outcomes.length === 0 || outcomes.length !== prices.length) {
    addGap(gaps, "invalid_outcomes");
    return null;
  }
  const parsedOutcomes = prices.map((price, index) => {
    const number = boundedNumber(price);
    const outcome = outcomes[index];
    return number === null || outcome === undefined
      ? null
      : { outcome, price: number, probability: number };
  });
  if (parsedOutcomes.some((outcome) => outcome === null)) {
    addGap(gaps, "invalid_odds");
    return null;
  }

  const publicLinks: string[] = [];
  const eventUrl = generatedEventUrl(event.slug);
  const marketUrl = generatedMarketUrl(event.slug, raw.slug);
  if (eventUrl) publicLinks.push(eventUrl);
  if (marketUrl && marketUrl !== eventUrl) publicLinks.push(marketUrl);
  const upstreamUrl = raw.url ?? event.url;
  if (upstreamUrl !== undefined && safePublicUrl(upstreamUrl) === null) {
    addGap(gaps, "invalid_url");
    return null;
  }

  return {
    id,
    title,
    question,
    endDate,
    observedAt,
    sourceUrl,
    publicLinks,
    outcomes: parsedOutcomes as PredictionMarketOutcome[],
  };
}

function parseHasMore(body: RecordValue, returned: number): boolean {
  const pagination = isRecord(body.pagination) ? body.pagination : {};
  if (pagination.hasMore === true || pagination.has_more === true) return true;
  const total = pagination.total ?? body.total;
  return typeof total === "number" && Number.isInteger(total) && total > returned;
}

export async function fetchPolymarketPredictionMarkets(
  options: PredictionMarketSearchOptions,
): Promise<PredictionMarketSearchResult> {
  const query = options.query.trim();
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(options.limit ?? 10)));
  const offset = Math.min(MAX_OFFSET, Math.max(0, Math.trunc(options.offset ?? 0)));
  if (query.length < 2 || query.length > MAX_QUERY_LENGTH) {
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket query must contain 2 to 100 characters.",
      guidance: "Provide a short public prediction-market search query.",
    });
  }

  const url = new URL(`${GAMMA_BASE_URL}/public-search`);
  url.searchParams.set("q", query);
  url.searchParams.set("limit_per_type", String(limit));
  url.searchParams.set("offset", String(offset));
  const sourceUrl = url.href;
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(sourceUrl, {
      signal: AbortSignal.any([
        AbortSignal.timeout(10_000),
        ...(options.signal ? [options.signal] : []),
      ]),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket could not be reached.",
      guidance: "Retry the public prediction-market search later.",
      cause: error,
    });
  }
  if (response.status === 429) {
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket is rate limiting the public search.",
      guidance: "Retry the prediction-market search later.",
      status: 429,
    });
  }
  if (!response.ok) {
    throw new DataSourceError({
      source: "polymarket",
      message: `Polymarket answered HTTP ${response.status}.`,
      guidance: "Retry the public prediction-market search later.",
      status: response.status,
    });
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > RESPONSE_BYTES) {
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket returned an oversized search response.",
      guidance: "Narrow the query or retry the public search later.",
    });
  }
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch (error) {
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket returned invalid JSON.",
      guidance: "Retry the public prediction-market search later.",
      cause: error,
    });
  }
  if (!isRecord(body)) {
    throw new DataSourceError({
      source: "polymarket",
      message: "Polymarket returned an unreadable search response.",
      guidance: "Retry the public prediction-market search later.",
    });
  }

  const observedAtDate = (options.now ?? (() => new Date()))();
  const observedAt = observedAtDate.toISOString();
  const observedAtMs = observedAtDate.getTime();
  const gaps = new Map<string, number>();
  const events = Array.isArray(body.events) ? body.events : [];
  const directMarkets = Array.isArray(body.markets) ? body.markets : [];
  const markets: PredictionMarket[] = [];
  const seen = new Set<string>();
  const eventEntries = events.length > 0 ? events : [{ markets: directMarkets }];
  for (const eventValue of eventEntries) {
    if (!isRecord(eventValue)) {
      addGap(gaps, "invalid_event");
      continue;
    }
    const rawMarkets = Array.isArray(eventValue.markets) ? eventValue.markets : [];
    for (const rawMarket of rawMarkets) {
      const market = toMarket(eventValue, rawMarket, observedAt, sourceUrl, observedAtMs, gaps);
      if (!market) continue;
      if (seen.has(market.id)) {
        addGap(gaps, "duplicate_market");
        continue;
      }
      seen.add(market.id);
      markets.push(market);
    }
  }
  const dropped = [...gaps.values()].reduce((sum, count) => sum + count, 0);
  const hasMore = parseHasMore(body, markets.length);
  const nextOffset = hasMore ? offset + limit : null;
  const coverage: PredictionMarketCoverage = {
    requested: limit,
    returned: markets.length,
    dropped,
    gaps: [...gaps.entries()].map(([reason, count]) => ({ reason, count })),
    page: { offset, limit, returned: markets.length, nextOffset, hasMore },
  };
  if (markets.length === 0) {
    throw new DataSourceError({
      source: "polymarket",
      message:
        dropped > 0
          ? "Polymarket returned no readable open markets."
          : "Polymarket returned an empty search response.",
      guidance: "Try another public prediction-market query or disclose the coverage gap.",
    });
  }
  return {
    query,
    observedAt,
    sourceUrl,
    publicLinks: [...new Set(markets.flatMap((market) => market.publicLinks))],
    markets,
    coverage,
  };
}
