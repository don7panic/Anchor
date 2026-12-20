// @vitest-environment happy-dom
import type {
  MarketQuoteResponse,
  MarketSearchResponse,
  ReportBundle,
  ResearchSession,
  SessionDetailResponse,
} from "@anchor/shared";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import ResearchCommand from "../src/components/ResearchCommand.vue";
import SidebarNav from "../src/components/SidebarNav.vue";
import {
  FROZEN_QUOTES_STORAGE_KEY,
  WATCHLIST_STORAGE_KEY,
  useWatchlist,
} from "../src/composables/useWatchlist";

const quote = {
  symbol: "AAPL",
  price: 123.45,
  currency: "USD",
  changePercent: 0,
  asOf: "2026-12-18T21:00:00Z",
};
function frozenBundle(): ReportBundle {
  const id = "ev_12345678";
  return {
    schemaVersion: 1,
    sessionId: "s1",
    markdown: "Apple [ev_12345678]",
    frozenEvidence: [
      {
        evidenceId: id,
        sessionId: "s1",
        kind: "data",
        source: "yahoo:quote",
        title: "Apple",
        asOf: quote.asOf,
        summary: "Frozen quote",
        rawPayload: {},
        contentHash: id,
        createdAt: quote.asOf,
      },
    ],
    audit: { validCitations: [id], unusedEvidenceIds: [], missingCitations: [] },
    marketSnapshots: [
      {
        kind: "quote",
        symbol: "AAPL",
        currency: "USD",
        asOf: quote.asOf,
        evidenceId: id,
        quote: { price: quote.price, changePercent: 0 },
      },
    ],
  };
}
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: globalThis.localStorage,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("watchlist and history", () => {
  it("persists normalized unique symbols, rejects stale removed responses and reloads", async () => {
    let resolveQuote!: (quote: MarketQuoteResponse) => void;
    const getQuote = vi.fn(
      () =>
        new Promise<MarketQuoteResponse>((resolve) => {
          resolveQuote = resolve;
        }),
    );
    let list!: ReturnType<typeof useWatchlist>;
    const Host = defineComponent({
      setup() {
        list = useWatchlist(getQuote);
        return () => h("div");
      },
    });
    const wrapper = mount(Host);
    list.add(" aapl ");
    list.add("AAPL");
    expect(list.symbols.value).toEqual(["AAPL"]);
    expect(getQuote).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(WATCHLIST_STORAGE_KEY) ?? "[]")).toEqual([
      "AAPL",
    ]);
    list.remove("AAPL");
    resolveQuote({ symbol: "AAPL", quote });
    await flushPromises();
    expect(list.items.value).toEqual([]);
    list.add("AAPL");
    resolveQuote({ symbol: "AAPL", quote });
    await flushPromises();
    expect(list.items.value[0]?.quote).toEqual(quote);
    wrapper.unmount();
    const restored = mount(Host);
    expect(list.symbols.value).toEqual(["AAPL"]);
    restored.unmount();
  });
  it("falls back to audited frozen quotes on missing or failed market reads", async () => {
    const bundle = frozenBundle();
    const fetch = vi
      .fn<(symbol: string) => Promise<MarketQuoteResponse>>()
      .mockResolvedValueOnce({ symbol: "AAPL", quote: null })
      .mockResolvedValueOnce({ symbol: "AAPL", quote: { ...quote, price: 125 } })
      .mockRejectedValueOnce(new Error("offline"));
    let list!: ReturnType<typeof useWatchlist>;
    const wrapper = mount(
      defineComponent({
        setup() {
          list = useWatchlist(fetch);
          return () => h("div");
        },
      }),
    );
    list.rememberReport(bundle);
    expect(
      JSON.parse(window.localStorage.getItem(FROZEN_QUOTES_STORAGE_KEY) ?? "[]"),
    ).toMatchObject([
      { sessionId: "s1", snapshot: { evidenceId: "ev_12345678", quote: { price: 123.45 } } },
    ]);
    list.add("AAPL");
    await flushPromises();
    expect(list.items.value[0]).toMatchObject({ source: "frozen", quote: { price: 123.45 } });
    await list.refreshAll();
    expect(list.items.value[0]).toMatchObject({ source: "market", quote: { price: 125 } });
    await list.refreshAll();
    expect(list.items.value[0]).toMatchObject({ source: "frozen", quote: { price: 123.45 } });
    expect(bundle.marketSnapshots?.[0]).toMatchObject({ quote: { price: 123.45 } });
    wrapper.unmount();
    const offline = vi.fn().mockRejectedValue(new Error("offline"));
    const reloaded = mount(
      defineComponent({
        setup() {
          list = useWatchlist(offline);
          return () => h("div");
        },
      }),
    );
    await flushPromises();
    expect(list.symbols.value).toEqual(["AAPL"]);
    expect(list.items.value[0]).toMatchObject({
      source: "frozen",
      quote,
      frozenSource: { sessionId: "s1", evidenceId: "ev_12345678" },
    });
    reloaded.unmount();
  });
  it("recovers a pre-existing uncached SQLite report without navigation and rejects unaudited or plan snapshots", async () => {
    window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(["AAPL"]));
    const session: ResearchSession = {
      id: "s1",
      title: "Apple",
      ticker: "AAPL",
      status: "COMPLETED",
      preferredAgent: "codex",
      updatedAt: quote.asOf,
      createdAt: quote.asOf,
    };
    const bundle = frozenBundle();
    const detail: SessionDetailResponse = {
      session,
      report: bundle,
      evidence: [],
      turns: [
        {
          id: "t1",
          sessionId: "s1",
          turnIndex: 1,
          prompt: "Apple",
          mode: "auto",
          agentId: "codex",
          skillId: null,
          status: "COMPLETED",
          report: bundle,
          createdAt: quote.asOf,
          completedAt: quote.asOf,
        },
      ],
    };
    const offline = vi.fn().mockRejectedValue(new Error("offline"));
    let list!: ReturnType<typeof useWatchlist>;
    const wrapper = mount(
      defineComponent({
        setup() {
          list = useWatchlist(offline);
          return () => h("div");
        },
      }),
    );
    await flushPromises();
    expect(list.items.value[0]?.source).toBeNull();
    list.rememberReport(bundle, true);
    list.rememberReport({ ...bundle, audit: { ...bundle.audit, validCitations: [] } });
    expect(window.localStorage.getItem(FROZEN_QUOTES_STORAGE_KEY)).toBeNull();
    const read = vi.fn().mockResolvedValue(detail);
    const signal = new AbortController().signal;
    await list.recoverHistory([session], read, signal);
    expect(read).toHaveBeenCalledWith("s1", signal);
    expect(list.items.value[0]).toMatchObject({
      source: "frozen",
      quote: { price: 123.45, asOf: quote.asOf },
    });
    expect(window.localStorage.getItem(FROZEN_QUOTES_STORAGE_KEY)).not.toBeNull();
    await list.recoverHistory([session], read, signal);
    expect(read).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it("shows real zero change, frozen cutoff and missing quotes, and groups history by symbol", async () => {
    const sessions: ResearchSession[] = [
      {
        id: "a",
        title: "Apple",
        ticker: "AAPL",
        status: "COMPLETED",
        preferredAgent: "codex",
        updatedAt: quote.asOf,
        createdAt: quote.asOf,
      },
      {
        id: "b",
        title: "Market",
        status: "COMPLETED",
        preferredAgent: "codex",
        updatedAt: quote.asOf,
        createdAt: quote.asOf,
      },
    ];
    const wrapper = mount(SidebarNav, {
      props: {
        sessions,
        activeSessionId: null,
        envStatus: { tone: "ok", label: "就绪" },
        historyGrouping: "symbol",
        watchlist: [
          { symbol: "AAPL", quote, source: "frozen", loading: false },
          { symbol: "MSFT", quote: null, source: null, loading: false },
        ],
      },
    });
    const row = wrapper.get('[data-testid="watchlist-symbol-AAPL"]');
    expect(row.text()).toContain("123.45");
    expect(row.text()).toContain("0%");
    expect(row.text()).toContain("冻结报价");
    expect(wrapper.get('[data-testid="watchlist-symbol-MSFT"]').text()).toContain("暂无报价");
    expect(wrapper.get('[data-testid="session-list"]').text()).toContain("主题 / 组合研究");
    await row.trigger("click");
    expect(wrapper.emitted("researchSymbol")).toEqual([["AAPL"]]);
    await wrapper.get('[data-testid="history-group-time"]').trigger("click");
    expect(wrapper.emitted("updateHistoryGrouping")).toEqual([["time"]]);
    wrapper.unmount();
  });
});

describe("research command", () => {
  it("debounces quick typing and ignores late success or rejection from obsolete searches", async () => {
    vi.useFakeTimers();
    const pending = new Map<
      string,
      {
        resolve: (value: MarketSearchResponse) => void;
        reject: (error: Error) => void;
        signal?: AbortSignal;
      }
    >();
    const searchMarket = vi.fn(
      (query: string, signal?: AbortSignal) =>
        new Promise<MarketSearchResponse>((resolve, reject) =>
          pending.set(query, { resolve, reject, signal }),
        ),
    );
    const wrapper = mount(ResearchCommand, {
      props: {
        open: true,
        mode: "research",
        sessions: [],
        watched: [],
        knownSymbols: [],
        searchMarket,
      },
      attachTo: document.body,
    });
    try {
      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();
      const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);
      async function fill(value: string) {
        const input = find("command-search-input");
        if (!(input instanceof HTMLInputElement)) throw new Error("Command input missing");
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await flushPromises();
      }
      await fill("A");
      await vi.advanceTimersByTimeAsync(100);
      await fill("Apple");
      await vi.advanceTimersByTimeAsync(250);
      expect(searchMarket).toHaveBeenCalledTimes(1);
      await fill("Microsoft");
      expect(pending.get("Apple")?.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(250);
      await fill("Nvidia");
      expect(pending.get("Microsoft")?.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(250);
      pending.get("Nvidia")?.resolve({ results: [{ symbol: "NVDA", name: "Nvidia" }] });
      await flushPromises();
      expect(!!find("command-symbol-NVDA")).toBe(true);
      pending.get("Apple")?.resolve({ results: [{ symbol: "AAPL", name: "Apple" }] });
      pending.get("Microsoft")?.reject(new Error("stale request"));
      await flushPromises();
      expect(!!find("command-symbol-AAPL")).toBe(false);
      expect(!!find("command-symbol-NVDA")).toBe(true);
      expect(document.body.textContent).not.toContain("标的搜索暂不可用");
      await fill("Tesla");
      await vi.advanceTimersByTimeAsync(250);
      await wrapper.setProps({ open: false });
      expect(pending.get("Tesla")?.signal?.aborted).toBe(true);
      pending.get("Tesla")?.resolve({ results: [{ symbol: "TSLA", name: "Tesla" }] });
      await flushPromises();
      await wrapper.setProps({ open: true });
      expect(!!find("command-symbol-TSLA")).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });
});
