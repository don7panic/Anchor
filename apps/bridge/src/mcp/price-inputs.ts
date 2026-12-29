import { isCalendarDate } from "./compute/dates.js";
import { CONTROLLED_PRICE_HISTORY_SOURCES } from "./providers/market-router.js";
import { type ReferenceSource, resolveEvidencePath } from "./references.js";

export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const RATE_SYMBOLS = new Set(["^IRX", "^FVX", "^TNX", "^TYX"]);
const COLUMN = /^\.?((?:adjusted\.)?)(dates|closes|highs|lows|opens)(\[(?:-?\d+)?:(?:-?\d+)?\])?$/;
const ALIGNED_COLUMN = /^\.?columns\[(\d+)\](\[(?:-?\d+)?:(?:-?\d+)?\])?$/;
const ALIGNED_DATE = /^\.?dates(\[(?:-?\d+)?:(?:-?\d+)?\])?$/;

export interface PriceInput {
  evidenceId?: string;
  priceBasis: "split_dividend_adjusted" | "provider_close" | "unadjusted" | "unknown";
  currency: string | null;
  interval: string | null;
  perYear: number | null;
  coverageComplete: null;
  possibleGapDates?: string[];
  lastBarStatus?: "final" | "provisional";
  observationCount?: number;
  ticker?: string;
  instrumentType?: string;
  /** Alignment removed observations inside the output window. */
  alignmentDroppedDates?: boolean;
}

/** Track transitive input provenance for compute outputs whose price semantics are unknown. */
function hasPriceProvenance(id: string, source: ReferenceSource): boolean {
  const pending = [id];
  const visited = new Set<string>();
  while (pending.length) {
    const next = pending.pop();
    if (!next || visited.has(next)) continue;
    visited.add(next);
    const found = source.payload(next);
    if (
      found?.kind === "data" &&
      typeof found.source === "string" &&
      CONTROLLED_PRICE_HISTORY_SOURCES.has(found.source)
    )
      return true;
    if (found?.kind !== "compute") continue;
    const payload = recordOf(found.payload);
    const priceInputs = payload?.priceInputs;
    if (
      Array.isArray(priceInputs) &&
      priceInputs.some((entry) => {
        const price = recordOf(entry);
        return (
          price &&
          (price.currency != null ||
            price.interval != null ||
            price.perYear != null ||
            price.ticker != null ||
            price.instrumentType != null)
        );
      })
    )
      return true;
    const inputs = payload?.inputEvidenceIds;
    if (Array.isArray(inputs))
      for (const input of inputs) if (typeof input === "string") pending.push(input);
  }
  return false;
}

/** Effective arrays can themselves contain references to individual observations. */
export function containsPriceReference(value: unknown, source: ReferenceSource): boolean {
  const ref = recordOf(value);
  if (typeof ref?.ref === "string") return hasPriceProvenance(ref.ref, source);
  return Array.isArray(value) && value.some((item) => containsPriceReference(item, source));
}

function prepareAlignedColumn(
  root: Record<string, unknown>,
  id: string,
  priceRef: Record<string, unknown> | undefined,
  dateRef: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
  undated: boolean | undefined,
): { metadata: Record<string, unknown>; value: Record<string, unknown> } | undefined {
  const price = typeof priceRef?.path === "string" ? ALIGNED_COLUMN.exec(priceRef.path) : null;
  const date = typeof dateRef?.path === "string" ? ALIGNED_DATE.exec(dateRef.path) : null;
  const entries = root.alignedPriceInputs;
  if (
    !price ||
    !Array.isArray(entries) ||
    (!undated && (!date || dateRef?.ref !== id || date[1] !== price[2]))
  )
    return undefined;
  const metadata = recordOf(entries[Number(price[1])]);
  if (!metadata || !Array.isArray(root.dates)) return undefined;
  const slice = price[2] ?? "";
  const dates = resolveEvidencePath(id, root, `dates${slice}`);
  const status = Array.isArray(metadata.status)
    ? resolveEvidencePath(id, metadata, `status${slice}`)
    : undefined;
  return { metadata, value: { ...args, dates, ...(status ? { status } : {}) } };
}

/** Preserve metadata from the effective price operands. Whole Yahoo history defaults to adjusted. */
export function preparePriceInput(
  raw: unknown,
  value: unknown,
  source: ReferenceSource,
  options: { daily: boolean; returns: boolean; bars?: boolean; undated?: boolean },
): { value: Record<string, unknown>; metadata: PriceInput } | { error: string } {
  const args = recordOf(value);
  const input = recordOf(raw);
  if (!args || !input) return { error: "Expected a price series object" };
  const field = options.bars
    ? args.closes != null
      ? "closes"
      : args.prices != null
        ? "prices"
        : "values"
    : args.values != null
      ? "values"
      : args.prices != null
        ? "prices"
        : "closes";
  const priceRef = recordOf(input[field]);
  const dateRef = recordOf(input.dates);
  const wholeRef = typeof input.ref === "string" ? input : undefined;
  const ref = wholeRef ?? priceRef ?? dateRef;
  const id = typeof ref?.ref === "string" ? ref.ref : undefined;
  const found = id ? source.payload(id) : undefined;
  const root = recordOf(found?.payload);
  const yahoo =
    found?.kind === "data" &&
    typeof found.source === "string" &&
    CONTROLLED_PRICE_HISTORY_SOURCES.has(found.source);
  const isUnadjustedSource =
    yahoo && (found?.source === "sina:price_history" || root?.priceBasis === "unadjusted");
  if (options.returns && isUnadjustedSource) {
    return {
      error:
        "Unadjusted price history (e.g. sina:price_history) cannot be used for adjusted return or risk calculations; use a split/dividend-adjusted price history source.",
    };
  }
  const native =
    yahoo && root?.priceBasis === "provider_close" ? recordOf(root.adjusted) : undefined;
  const derived = found?.kind === "compute" && id !== undefined && hasPriceProvenance(id, source);
  const priceIsReferenced = Boolean(wholeRef || priceRef?.ref);
  if (!priceIsReferenced && containsPriceReference(input[field], source))
    return {
      error: "Use the original Yahoo history or a verified aligned column for price inputs",
    };
  if (
    options.bars &&
    ["highs", "lows", "opens"].some(
      (key) =>
        containsPriceReference(input[key], source) && (!yahoo || !native || !priceIsReferenced),
    )
  )
    return { error: "Use matching OHLC column references" };
  let effective = args;
  let metadata = args;
  let authoritative = false;
  let paired = false;
  let aligned = false;
  if (derived && priceIsReferenced && root && id) {
    const column =
      found?.source === "quant:series"
        ? prepareAlignedColumn(root, id, priceRef, dateRef, args, options.undated)
        : undefined;
    if (!column)
      return {
        error:
          "Derived market prices require a verified aligned column and matching dates; use original Yahoo evidence for other calculations",
      };
    metadata = column.metadata;
    effective = column.value;
    authoritative = paired = aligned = true;
    if (options.bars && ["highs", "lows", "opens"].some((key) => args[key] !== undefined))
      return {
        error: "Aligned close columns do not provide matching OHLC; use original adjusted bars",
      };
  } else if (wholeRef && root) {
    const path = wholeRef.path ?? "";
    if (path === "" || path === "adjusted" || path === ".adjusted") {
      metadata = native && (options.returns || path !== "") ? native : root;
      effective = native
        ? { ...metadata, ...(typeof args.label === "string" ? { label: args.label } : {}) }
        : args;
      authoritative = true;
      paired = Boolean(
        native ||
          (args.values == null &&
            args.prices == null &&
            Array.isArray(args.closes) &&
            Array.isArray(args.dates)),
      );
    } else if (yahoo)
      return { error: "Unsupported Yahoo price object reference; use whole history or adjusted" };
  } else if (root && id) {
    const price = typeof priceRef?.path === "string" ? COLUMN.exec(priceRef.path) : null;
    const date = typeof dateRef?.path === "string" ? COLUMN.exec(dateRef.path) : null;
    paired = Boolean(
      price &&
        price[2] === "closes" &&
        (options.undated ||
          (date &&
            date[2] === "dates" &&
            dateRef?.ref === id &&
            date[1] === price[1] &&
            date[3] === price[3])),
    );
    metadata = price?.[1] === "adjusted." ? (recordOf(root.adjusted) ?? root) : root;
    authoritative = Boolean(price);
    if (
      (yahoo && priceIsReferenced && !paired) ||
      ((native || root.interval !== undefined) && !paired && price)
    )
      return {
        error:
          "Use matching Yahoo dates and closes references (same basis and slice) or reference the whole adjusted object",
      };
    if (paired && price && native) {
      const slice = price[3] ?? "";
      const path = price[1] ?? "";
      const statuses = Array.isArray(metadata.status)
        ? resolveEvidencePath(id, root, `${path}status${slice}`)
        : undefined;
      effective = {
        ...args,
        ...(options.undated
          ? { dates: resolveEvidencePath(id, root, `${path}dates${slice}`) }
          : {}),
        ...(statuses ? { status: statuses } : {}),
      };
      if (options.bars) {
        for (const key of ["highs", "lows", "opens"] as const) {
          if (args[key] === undefined) continue;
          const column = recordOf(input[key]);
          const part = typeof column?.path === "string" ? COLUMN.exec(column.path) : null;
          if (
            column?.ref !== id ||
            !part ||
            part[1] !== path ||
            part[2] !== key ||
            (part[3] ?? "") !== slice
          )
            return { error: "Adjusted OHLC columns must use one evidence, basis and slice" };
        }
      }
    }
  }
  if (authoritative && metadata !== args) {
    if (
      !wholeRef &&
      args.per_year != null &&
      metadata.perYear != null &&
      args.per_year !== metadata.perYear
    )
      return { error: "Price series per_year conflicts with evidence" };
    for (const key of [
      "interval",
      "currency",
      "perYear",
      "instrumentType",
      "ticker",
      "priceBasis",
    ] as const) {
      if (args[key] != null && metadata[key] != null && args[key] !== metadata[key] && !wholeRef)
        return { error: `Price series ${key} conflicts with evidence` };
    }
    effective = {
      ...effective,
      ...Object.fromEntries(
        ["ticker", "interval", "currency", "perYear", "instrumentType", "priceBasis"]
          .filter((key) => metadata[key] !== undefined)
          .map((key) => [key, metadata[key]]),
      ),
    };
  }
  const basis =
    authoritative &&
    (native || aligned) &&
    metadata.priceBasis === "split_dividend_adjusted" &&
    paired
      ? "split_dividend_adjusted"
      : authoritative && (native || aligned) && metadata.priceBasis === "provider_close" && paired
        ? "provider_close"
        : authoritative &&
            (isUnadjustedSource || aligned) &&
            metadata.priceBasis === "unadjusted" &&
            paired
          ? "unadjusted"
          : "unknown";
  const ticker = typeof effective.ticker === "string" ? effective.ticker.toUpperCase() : "";
  if (
    options.returns &&
    (RATE_SYMBOLS.has(ticker) ||
      ["INTEREST_RATE", "YIELD", "RATE"].includes(String(effective.instrumentType).toUpperCase()))
  )
    return { error: "Yield/rate levels are not asset prices; use level analysis" };
  if (
    options.daily &&
    ((effective.interval != null && effective.interval !== "1d") ||
      ((effective.perYear ?? effective.per_year) != null &&
        (effective.perYear ?? effective.per_year) !== 252 &&
        (effective.perYear ?? effective.per_year) !== 365))
  )
    return {
      error:
        "Daily risk and portfolio calculations require daily prices (252 or 365 observations/year)",
    };
  if (options.returns && basis === "provider_close")
    return {
      error:
        "Use the adjusted price history for returns and risk; provider_close is for quotes/charts",
    };
  if (options.returns && basis === "unadjusted")
    return {
      error:
        "Unadjusted price history (e.g. sina:price_history) cannot be used for adjusted return or risk calculations; use a split/dividend-adjusted price history source.",
    };
  if (
    basis === "split_dividend_adjusted" &&
    !aligned &&
    (root?.marketSymbolKnown !== true ||
      root?.marketTimeKnown !== true ||
      typeof metadata.exchangeTimezone !== "string" ||
      typeof metadata.currency !== "string" ||
      typeof metadata.instrumentType !== "string")
  )
    return {
      error:
        "Yahoo research history lacks confirmed market identity, timestamp, timezone or currency",
    };
  const values = options.bars
    ? (effective.closes ?? effective.prices ?? effective.values)
    : (effective.values ?? effective.prices ?? effective.closes);
  if (
    options.returns &&
    basis !== "unknown" &&
    Array.isArray(values) &&
    values.some((item) => item === null)
  )
    return {
      error: "Missing prices in selected window; choose a contiguous complete observation slice",
    };
  if (
    Array.isArray(effective.status) &&
    effective.status.some((status) => status !== "final" && status !== "provisional")
  )
    return { error: "Selected price window contains incomplete or unknown observations" };
  if (
    basis === "split_dividend_adjusted" &&
    (!Array.isArray(effective.status) ||
      !Array.isArray(values) ||
      effective.status.length !== values.length)
  )
    return { error: "Adjusted price status is missing or misaligned" };
  if (options.returns && metadata.alignmentDroppedDates === true)
    return {
      error:
        "Alignment removed interior price observations; use contiguous original market histories",
    };
  if (
    basis !== "unknown" &&
    Array.isArray(effective.dates) &&
    effective.dates.some(
      (date, i, dates) =>
        typeof date !== "string" || !isCalendarDate(date) || (i > 0 && date <= dates[i - 1]),
    )
  )
    return { error: "Price dates must be valid, unique and increasing" };
  const dates = Array.isArray(effective.dates) ? effective.dates : [];
  const coverage = recordOf(metadata.coverage);
  const possibleGapDates = Array.isArray(coverage?.possibleGapDates)
    ? coverage.possibleGapDates.filter(
        (date): date is string =>
          typeof date === "string" && date > dates[0] && date < dates.at(-1),
      )
    : [];
  if (options.returns && effective.instrumentType === "CRYPTOCURRENCY" && possibleGapDates.length)
    return { error: "Daily crypto series is missing observations" };
  return {
    value: effective,
    metadata: {
      ...(aligned && typeof metadata.evidenceId === "string"
        ? { evidenceId: metadata.evidenceId }
        : paired && id
          ? { evidenceId: id }
          : {}),
      priceBasis: basis,
      currency: typeof effective.currency === "string" ? effective.currency : null,
      interval: typeof effective.interval === "string" ? effective.interval : null,
      perYear:
        typeof effective.perYear === "number"
          ? effective.perYear
          : typeof effective.per_year === "number"
            ? effective.per_year
            : null,
      coverageComplete: null,
      ...(typeof effective.ticker === "string" ? { ticker: effective.ticker } : {}),
      ...(typeof effective.instrumentType === "string"
        ? { instrumentType: effective.instrumentType }
        : {}),
      ...(metadata.alignmentDroppedDates === true ? { alignmentDroppedDates: true } : {}),
      ...(Array.isArray(values) ? { observationCount: values.length } : {}),
      ...(basis === "split_dividend_adjusted" && Array.isArray(effective.dates)
        ? {
            possibleGapDates,
            ...(Array.isArray(effective.status) &&
            ["final", "provisional"].includes(effective.status.at(-1))
              ? { lastBarStatus: effective.status.at(-1) as "final" | "provisional" }
              : {}),
          }
        : {}),
    },
  };
}

export function compatibilityError(inputs: readonly PriceInput[]): string | undefined {
  for (const key of ["currency", "interval", "perYear"] as const) {
    const known = new Set(inputs.map((input) => input[key]).filter((value) => value !== null));
    if (known.size > 1)
      return `Incompatible price series ${key}; use a common currency and frequency`;
  }
  return undefined;
}
