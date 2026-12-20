import { type Quote, researchReportView } from "@/utils/adapters/research-report";
import {
  type MarketQuote,
  type MarketQuoteResponse,
  type ReportBundle,
  type ResearchSession,
  type SessionDetailResponse,
  marketSnapshotSchema,
  marketSymbolSchema,
} from "@anchor/shared";
import { computed, onMounted, onUnmounted, ref } from "vue";

export const WATCHLIST_STORAGE_KEY = "anchor.watchlist";
export const FROZEN_QUOTES_STORAGE_KEY = "anchor.watchlist.frozen.v1";

interface FrozenQuote {
  sessionId: string;
  snapshot: Quote;
}

function loadFrozenQuotes(): Map<string, FrozenQuote> {
  const quotes = new Map<string, FrozenQuote>();
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(FROZEN_QUOTES_STORAGE_KEY) ?? "[]",
    );
    if (!Array.isArray(stored)) return quotes;
    for (const entry of stored) {
      if (!entry || typeof entry.sessionId !== "string" || !entry.sessionId.trim()) continue;
      const parsed = marketSnapshotSchema.safeParse(entry.snapshot);
      if (!parsed.success || parsed.data.kind !== "quote") continue;
      const previous = quotes.get(parsed.data.symbol);
      if (!previous || Date.parse(previous.snapshot.asOf) < Date.parse(parsed.data.asOf)) {
        quotes.set(parsed.data.symbol, { sessionId: entry.sessionId, snapshot: parsed.data });
      }
    }
  } catch {
    /* invalid or unavailable cache */
  }
  return quotes;
}

function asMarketQuote(snapshot: Quote): MarketQuote {
  return {
    symbol: snapshot.symbol,
    name: snapshot.name,
    price: snapshot.quote.price,
    currency: snapshot.currency,
    changePercent: snapshot.quote.changePercent ?? null,
    asOf: snapshot.asOf,
  };
}
export interface WatchlistItem {
  symbol: string;
  quote: MarketQuote | null;
  source: "market" | "frozen" | null;
  loading: boolean;
  frozenSource?: { sessionId: string; evidenceId: string };
}

export function normalizeSymbol(value: string): string | null {
  const result = marketSymbolSchema.safeParse(value.trim().toUpperCase());
  return result.success ? result.data : null;
}

function loadSymbols(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return [
      ...new Set(
        stored.flatMap((item) => {
          const symbol = typeof item === "string" ? normalizeSymbol(item) : null;
          return symbol ? [symbol] : [];
        }),
      ),
    ];
  } catch {
    return [];
  }
}

export function useWatchlist(
  getQuote: (symbol: string, signal?: AbortSignal) => Promise<MarketQuoteResponse>,
) {
  const symbols = ref(loadSymbols());
  const market = ref<Record<string, MarketQuote | null>>({});
  const frozenEntries = ref(loadFrozenQuotes());
  const frozen = computed(() =>
    Object.fromEntries(
      [...frozenEntries.value].map(([symbol, entry]) => [symbol, asMarketQuote(entry.snapshot)]),
    ),
  );
  const loading = ref<string[]>([]);
  const requests = new Map<string, AbortController>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  const items = computed<WatchlistItem[]>(() =>
    symbols.value.map((symbol) => {
      const current = market.value[symbol];
      const entry = frozenEntries.value.get(symbol);
      const previous = entry ? asMarketQuote(entry.snapshot) : null;
      const useFrozen = previous && !current;
      return {
        symbol,
        quote: useFrozen ? previous : (current ?? null),
        source: useFrozen ? "frozen" : current ? "market" : null,
        loading: loading.value.includes(symbol),
        ...(useFrozen && entry
          ? { frozenSource: { sessionId: entry.sessionId, evidenceId: entry.snapshot.evidenceId } }
          : {}),
      };
    }),
  );

  function persist() {
    try {
      window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(symbols.value));
    } catch {
      /* storage unavailable */
    }
  }

  async function refresh(symbol: string) {
    requests.get(symbol)?.abort();
    const controller = new AbortController();
    requests.set(symbol, controller);
    if (!loading.value.includes(symbol)) loading.value = [...loading.value, symbol];
    try {
      const response = await getQuote(symbol, controller.signal);
      if (!controller.signal.aborted) {
        market.value[symbol] =
          response.symbol === symbol && response.quote?.symbol === symbol ? response.quote : null;
      }
    } catch {
      if (!controller.signal.aborted) market.value[symbol] = null;
    } finally {
      if (requests.get(symbol) === controller) {
        requests.delete(symbol);
        loading.value = loading.value.filter((item) => item !== symbol);
      }
    }
  }

  async function refreshAll() {
    const pending = [...symbols.value];
    await Promise.all(
      Array.from({ length: Math.min(4, pending.length) }, async () => {
        for (let symbol = pending.shift(); symbol && !disposed; symbol = pending.shift()) {
          if (symbols.value.includes(symbol) && !requests.has(symbol)) await refresh(symbol);
        }
      }),
    );
  }

  function add(value: string) {
    const symbol = normalizeSymbol(value);
    if (!symbol || symbols.value.includes(symbol)) return;
    symbols.value = [...symbols.value, symbol];
    persist();
    void refresh(symbol);
  }

  function remove(symbol: string) {
    symbols.value = symbols.value.filter((item) => item !== symbol);
    requests.get(symbol)?.abort();
    requests.delete(symbol);
    loading.value = loading.value.filter((item) => item !== symbol);
    delete market.value[symbol];
    persist();
  }

  function mergeFrozen(entries: Map<string, FrozenQuote>) {
    for (const [symbol, entry] of entries) {
      const previous = frozenEntries.value.get(symbol);
      if (!previous || Date.parse(entry.snapshot.asOf) > Date.parse(previous.snapshot.asOf)) {
        frozenEntries.value.set(symbol, entry);
      }
    }
  }

  function rememberReport(bundle: ReportBundle, plan = false) {
    if (plan || !bundle.sessionId) return;
    const entries = new Map<string, FrozenQuote>();
    for (const { quote } of researchReportView(bundle, { plan }).markets) {
      if (!quote) continue;
      const snapshot = marketSnapshotSchema.safeParse(quote);
      if (!snapshot.success || snapshot.data.kind !== "quote") continue;
      const previous = entries.get(quote.symbol);
      if (!previous || Date.parse(quote.asOf) > Date.parse(previous.snapshot.asOf)) {
        entries.set(quote.symbol, { sessionId: bundle.sessionId, snapshot: snapshot.data });
      }
    }
    if (!entries.size) return;
    // Merge other tabs' audited cache before writing. Live quotes never enter this store.
    mergeFrozen(loadFrozenQuotes());
    mergeFrozen(entries);
    try {
      window.localStorage.setItem(
        FROZEN_QUOTES_STORAGE_KEY,
        JSON.stringify([...frozenEntries.value.values()]),
      );
    } catch {
      /* storage unavailable */
    }
  }

  function rememberDetail(detail: SessionDetailResponse) {
    for (const turn of detail.turns ?? []) {
      if (turn.status === "COMPLETED" && turn.report?.sessionId === detail.session.id) {
        rememberReport(turn.report, turn.mode === "plan");
      }
    }
    if (!detail.turns?.length && detail.report?.sessionId === detail.session.id) {
      rememberReport(detail.report);
    }
  }

  // Prefer matching ticker histories, then other reports (including portfolios).
  // Stop once all watched symbols have an audited frozen snapshot. The read is independent of navigation.
  async function recoverHistory(
    sessions: readonly ResearchSession[],
    readDetail: (id: string, signal?: AbortSignal) => Promise<SessionDetailResponse>,
    signal: AbortSignal,
  ) {
    const missing = () => symbols.value.filter((symbol) => !frozenEntries.value.has(symbol));
    if (!missing().length) return;
    const pending = new Set(missing());
    const sorted = [...sessions].sort(
      (a, b) =>
        Number(pending.has(normalizeSymbol(b.ticker ?? "") ?? "")) -
          Number(pending.has(normalizeSymbol(a.ticker ?? "") ?? "")) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    for (const session of sorted) {
      if (signal.aborted || disposed || !missing().length) return;
      try {
        const detail = await readDetail(session.id, signal);
        if (signal.aborted || disposed) return;
        if (detail.session.id === session.id) rememberDetail(detail);
      } catch {
        if (signal.aborted || disposed) return;
      }
    }
  }

  function syncStorage(event: StorageEvent) {
    if (event.key === FROZEN_QUOTES_STORAGE_KEY || event.key === null) {
      mergeFrozen(loadFrozenQuotes());
    }
    if (event.key !== WATCHLIST_STORAGE_KEY && event.key !== null) return;
    const next = loadSymbols();
    for (const symbol of symbols.value) {
      if (!next.includes(symbol)) {
        requests.get(symbol)?.abort();
        requests.delete(symbol);
        delete market.value[symbol];
        loading.value = loading.value.filter((item) => item !== symbol);
      }
    }
    symbols.value = next;
    void refreshAll();
  }

  onMounted(() => {
    window.addEventListener("storage", syncStorage);
    void refreshAll();
    timer = setInterval(() => {
      if (!document.hidden) void refreshAll();
    }, 60_000);
  });
  onUnmounted(() => {
    disposed = true;
    window.removeEventListener("storage", syncStorage);
    clearInterval(timer);
    for (const controller of requests.values()) controller.abort();
    requests.clear();
  });
  return {
    symbols,
    items,
    frozen,
    add,
    remove,
    refreshAll,
    rememberReport,
    rememberDetail,
    recoverHistory,
  };
}
