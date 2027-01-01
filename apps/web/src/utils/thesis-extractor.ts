import { normalizeSymbol } from "@/composables/useWatchlist";
import { extractQuickSummary } from "@/utils/report-helpers";
import {
  type MarketQuote,
  type MarketSnapshot,
  type ReportBundle,
  type ResearchSession,
  type ThesisAssumptionStatus,
  type ThesisRating,
  marketCurrencySchema,
  sanitizeMultiLine,
  sanitizeSingleLine,
  thesisBaselineAtSchema,
} from "@anchor/shared";

const MAX_NAME_LENGTH = 200;
const MAX_CORE_CLAIM_LENGTH = 1000;
const MAX_ITEM_TEXT_LENGTH = 300;
const MAX_LIST_ITEMS = 10;
const MAX_FALLBACK_ASSUMPTIONS = 3;
const MAX_FALLBACK_KILL_CRITERIA = 3;
const MAX_SOURCE_ID_LENGTH = 128;

export interface ExtractThesisDraftInput {
  bundle: ReportBundle;
  session?: ResearchSession | null | undefined;
  turnId?: string | null | undefined;
  fallbackQuote?: MarketQuote | null | undefined;
}

export interface ThesisDraftAssumption {
  id: string;
  text: string;
  status: ThesisAssumptionStatus;
}

export interface ThesisDraft {
  symbol: string;
  name: string | null;
  rating: ThesisRating;
  coreClaim: string;
  assumptions: ThesisDraftAssumption[];
  killCriteria: string[];
  baselinePrice: number | null;
  baselineCurrency: string | null;
  baselineAt: string | null;
  sourceSessionId: string | null;
  sourceTurnId: string | null;
}

function stripTrailingHighSurrogate(value: string): string {
  if (value.length === 0) return value;
  const lastCode = value.charCodeAt(value.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return value.slice(0, -1);
  }
  return value;
}

function truncateCleanSingleLine(value: string, max: number): string {
  const cleaned = sanitizeSingleLine(value);
  if (cleaned.length <= max) return cleaned;
  return sanitizeSingleLine(stripTrailingHighSurrogate(cleaned.slice(0, max)));
}

function truncateCleanMultiLine(value: string, max: number): string {
  const cleaned = sanitizeMultiLine(value);
  if (cleaned.length <= max) return cleaned;
  return sanitizeMultiLine(stripTrailingHighSurrogate(cleaned.slice(0, max)));
}

function extractCleanedTexts(
  items: readonly { text: string }[] | undefined,
  limit: number,
): string[] {
  if (!items || items.length === 0) return [];
  const results: string[] = [];
  for (const item of items) {
    const cleaned = truncateCleanSingleLine(item.text, MAX_ITEM_TEXT_LENGTH);
    if (!cleaned) continue;
    results.push(cleaned);
    if (results.length >= limit) break;
  }
  return results;
}

function cleanSourceId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_SOURCE_ID_LENGTH ? trimmed : null;
}

function toValidBaseline(
  price: number | undefined,
  currency: string | undefined,
  rawAt: string | undefined,
): {
  baselinePrice: number;
  baselineCurrency: string;
  baselineAt: string | null;
} | null {
  if (price === undefined || !Number.isFinite(price) || price <= 0) return null;
  const currencyParsed = marketCurrencySchema.safeParse(currency);
  if (!currencyParsed.success) return null;
  const atParsed = rawAt ? thesisBaselineAtSchema.safeParse(rawAt) : null;
  return {
    baselinePrice: price,
    baselineCurrency: currencyParsed.data,
    baselineAt: atParsed?.success ? atParsed.data : null,
  };
}

function resolveBaseline(
  symbol: string,
  bundle: ReportBundle,
  fallbackQuote: MarketQuote | null | undefined,
): {
  baselinePrice: number | null;
  baselineCurrency: string | null;
  baselineAt: string | null;
} {
  const empty = { baselinePrice: null, baselineCurrency: null, baselineAt: null };
  if (!symbol) return empty;

  const snapshots = bundle.marketSnapshots ?? [];

  const quoteSnap = snapshots.find(
    (snap): snap is Extract<MarketSnapshot, { kind: "quote" }> =>
      snap.kind === "quote" && normalizeSymbol(snap.symbol) === symbol,
  );
  if (quoteSnap) {
    const valid = toValidBaseline(quoteSnap.quote.price, quoteSnap.currency, quoteSnap.asOf);
    if (valid) return valid;
  }

  const historySnap = snapshots.find(
    (snap): snap is Extract<MarketSnapshot, { kind: "history" }> =>
      snap.kind === "history" && normalizeSymbol(snap.symbol) === symbol,
  );
  if (historySnap) {
    const lastPoint = historySnap.series.at(-1);
    const valid = toValidBaseline(
      lastPoint?.close,
      historySnap.currency,
      historySnap.marketDate ?? historySnap.asOf,
    );
    if (valid) return valid;
  }

  if (fallbackQuote && normalizeSymbol(fallbackQuote.symbol) === symbol) {
    const valid = toValidBaseline(fallbackQuote.price, fallbackQuote.currency, fallbackQuote.asOf);
    if (valid) return valid;
  }

  return empty;
}

/**
 * 从研报 ReportBundle（含纯 Markdown 回退）无损提取可编辑的逻辑卡草稿。
 * 所有文本与数组均经过清洗、安全截断与条数封顶，确保与 createThesisRequestSchema 对齐。
 */
export function extractThesisDraftFromReport(input: ExtractThesisDraftInput): ThesisDraft {
  const { bundle, session, turnId, fallbackQuote } = input;
  const sessionSymbol = session?.ticker ? normalizeSymbol(session.ticker) : null;
  const quoteSnapshots = (bundle.marketSnapshots ?? []).filter(
    (snap): snap is Extract<MarketSnapshot, { kind: "quote" }> => snap.kind === "quote",
  );

  const matchedQuote =
    (sessionSymbol
      ? quoteSnapshots.find((snap) => normalizeSymbol(snap.symbol) === sessionSymbol)
      : undefined) ?? quoteSnapshots[0];

  const symbol =
    (matchedQuote ? normalizeSymbol(matchedQuote.symbol) : null) ?? sessionSymbol ?? "";

  const matchedFallback =
    fallbackQuote && symbol && normalizeSymbol(fallbackQuote.symbol) === symbol
      ? fallbackQuote
      : null;

  const rawName = matchedQuote?.name ?? matchedFallback?.name;
  const cleanName =
    typeof rawName === "string" ? truncateCleanSingleLine(rawName, MAX_NAME_LENGTH) : "";
  const name = cleanName.length > 0 ? cleanName : null;

  const rating: ThesisRating = bundle.researchOverview?.verdict?.rating ?? "neutral";

  const summaryCandidates = [
    bundle.researchOverview?.verdict?.summary,
    extractQuickSummary(bundle.markdown)?.headline,
    bundle.title,
  ];
  let coreClaim = "";
  for (const candidate of summaryCandidates) {
    if (typeof candidate !== "string") continue;
    const cleaned = truncateCleanMultiLine(candidate, MAX_CORE_CLAIM_LENGTH);
    if (cleaned.length > 0) {
      coreClaim = cleaned;
      break;
    }
  }

  const primaryAssumptions = extractCleanedTexts(
    bundle.researchOverview?.verdict?.theses,
    MAX_LIST_ITEMS,
  );
  const assumptionTexts =
    primaryAssumptions.length > 0
      ? primaryAssumptions
      : extractCleanedTexts(bundle.researchOverview?.debate?.bullCase, MAX_FALLBACK_ASSUMPTIONS);
  const assumptions: ThesisDraftAssumption[] = assumptionTexts.map((text, index) => ({
    id: `a${index + 1}`,
    text,
    status: "pending",
  }));

  const primaryKillCriteria = extractCleanedTexts(
    bundle.researchOverview?.verdict?.thesisKillers,
    MAX_LIST_ITEMS,
  );
  const killCriteria =
    primaryKillCriteria.length > 0
      ? primaryKillCriteria
      : extractCleanedTexts(bundle.researchOverview?.verdict?.risks, MAX_FALLBACK_KILL_CRITERIA);

  const baseline = resolveBaseline(symbol, bundle, fallbackQuote);
  const sourceSessionId = cleanSourceId(session?.id ?? bundle.sessionId);
  const sourceTurnId = sourceSessionId ? cleanSourceId(turnId) : null;

  return {
    symbol,
    name,
    rating,
    coreClaim,
    assumptions,
    killCriteria,
    baselinePrice: baseline.baselinePrice,
    baselineCurrency: baseline.baselineCurrency,
    baselineAt: baseline.baselineAt,
    sourceSessionId,
    sourceTurnId,
  };
}
