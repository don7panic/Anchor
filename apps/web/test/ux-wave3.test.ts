// @vitest-environment happy-dom
import AppearanceSettings from "@/components/AppearanceSettings.vue";
import ChatComposer, { type ChatComposerSubmitPayload } from "@/components/ChatComposer.vue";
import ConversationTurn from "@/components/ConversationTurn.vue";
import ModelSelector from "@/components/ModelSelector.vue";
import ReportReader from "@/components/ReportReader.vue";
import ResearchContext from "@/components/ResearchContext.vue";
import ResearchMarkdown from "@/components/ResearchMarkdown.vue";
import SettingsPage from "@/components/SettingsPage.vue";
import SidebarNav from "@/components/SidebarNav.vue";
import TickerHeader from "@/components/TickerHeader.vue";
import WatchlistPanel from "@/components/WatchlistPanel.vue";
import { resetAppearance, useAppearance } from "@/composables/useAppearance";
import { cleanModelDisplayName, modelConfigLabel } from "@/utils/model-label";
import { formatChartTickMark } from "@/utils/price-history";
import {
  extractQuickSummary,
  hasLegacyPlainLanguageNote,
  stripLegacyPlainLanguageNote,
} from "@/utils/report-helpers";
import type { ModelCatalog, ReportBundle, ResearchSession, SessionTurn } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

const mountedWrappers: Array<{ unmount: () => void }> = [];

afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
  vi.restoreAllMocks();
});

describe("Wave 3 UX polish & de-engineering", () => {
  it("ChatComposer sends plainLanguage flag without mutating prompt text", async () => {
    const submitted: ChatComposerSubmitPayload[] = [];
    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "分析英伟达估值",
        mode: "auto",
        agentId: "codex",
        onSubmit: (payload: ChatComposerSubmitPayload) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    await wrapper.get('[data-testid="plain-language-toggle"]').trigger("click");
    await wrapper.get('[data-testid="new-research-form"]').trigger("submit");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.prompt).toBe("分析英伟达估值");
    expect(submitted[0]?.plainLanguage).toBe(true);
    expect(submitted[0]?.prompt).not.toContain("双重否定");
  });

  it("strips legacy plain-language parenthetical instructions and shows badge in ConversationTurn", () => {
    const legacyPrompt =
      "分析苹果基本面\n\n（请用普通投资者能直接听懂的大白话总结核心结论和关键风险，遇到专业金融术语请用括号附一句话通俗解释，避免使用“净现金为负”等双重否定表述。）";
    expect(hasLegacyPlainLanguageNote(legacyPrompt)).toBe(true);
    expect(stripLegacyPlainLanguageNote(legacyPrompt)).toBe("分析苹果基本面");

    const turn: SessionTurn = {
      id: "turn_1",
      sessionId: "sess_1",
      turnIndex: 1,
      prompt: legacyPrompt,
      mode: "auto",
      agentId: "codex",
      status: "COMPLETED",
      createdAt: "2026-12-26T01:00:00Z",
      updatedAt: "2026-12-26T01:01:00Z",
    };

    const wrapper = mount(ConversationTurn, {
      props: { turn, isLatestTurn: true },
    });
    mountedWrappers.push(wrapper);

    const bubble = wrapper.get('[data-testid="turn-user-bubble-1"]');
    expect(bubble.text()).toContain("分析苹果基本面");
    expect(bubble.text()).not.toContain("双重否定");
    expect(wrapper.find('[data-testid="turn-plain-language-badge"]').text()).toBe("大白话");
  });

  it("cleans internal ZDR/DimAgent labels in modelConfigLabel and ModelSelector", () => {
    expect(cleanModelDisplayName("Qwen3.5-35B-A3B · ZDR · DimAgent")).toBe("Qwen3.5-35B-A3B");
    expect(cleanModelDisplayName("GPT-5.4 (ZDR) · routing group: default")).toBe("GPT-5.4");

    const catalog: ModelCatalog = {
      model: {
        id: "model",
        category: "model",
        currentValue: "qwen",
        options: [
          {
            name: "ZDR",
            options: [{ value: "qwen", name: "Qwen3.5-35B-A3B · ZDR · DimAgent" }],
          },
        ],
      },
      effort: {
        id: "effort",
        category: "effort",
        currentValue: "medium",
        options: [{ value: "medium", name: "中" }],
      },
    };

    expect(modelConfigLabel(catalog, "qwen", "medium")).toBe("Qwen3.5-35B-A3B · 中");

    const wrapper = mount(ModelSelector, {
      props: { catalog, modelId: "qwen", effortId: "medium", busy: false, error: "" },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.text()).toContain("Qwen3.5-35B-A3B");
    expect(wrapper.text()).not.toContain("ZDR");
    expect(wrapper.text()).not.toContain("DimAgent");
  });

  it("ChatComposer previewAgentId switches preview tab without changing active agentId", async () => {
    const updatedAgent: string[] = [];
    const updatedPreview: string[] = [];
    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "",
        agentId: "codex",
        previewAgentId: "codex",
        agentOptions: [
          { id: "codex", label: "Codex", available: true },
          { id: "agy", label: "Antigravity", available: true },
        ],
        "onUpdate:agentId": (v: string) => updatedAgent.push(v),
        "onUpdate:previewAgentId": (v: string) => updatedPreview.push(v),
      },
    });
    mountedWrappers.push(wrapper);

    await wrapper.get('[data-testid="advanced-research-settings"] button').trigger("click");
    await nextTick();
    await wrapper.get('[data-testid="engine-tab-agy"]').trigger("click");

    expect(updatedPreview).toEqual(["agy"]);
    expect(updatedAgent).toEqual([]);
  });

  it("extractQuickSummary strips raw markdown stars and CJK punctuation spaces", () => {
    const md =
      "# 标题\n\n**核心结论**：英伟达营收 **同比增长 45%** [ev_11111111] 。\n\n- **盈利质量**：毛利率保持高位 <ev_22222222> 。";
    const summary = extractQuickSummary(md);
    expect(summary).not.toBeNull();
    expect(summary?.headline).not.toContain("**");
    expect(summary?.headline).not.toContain(" 。");
    expect(summary?.headline).toContain("同比增长 45%。");
    expect(summary?.bullets[0]).not.toContain("**");
    expect(summary?.bullets[0]).not.toContain("<ev_");
    expect(summary?.bullets[0]).toContain("毛利率保持高位。");
  });

  it("ResearchMarkdown normalizes bare <ev_...> tags and removes spaces before Chinese punctuation", () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "今日标普指数上涨 0.71% <ev_a1b2c3d4> 。",
        sources: [
          {
            n: 1,
            evidenceId: "ev_a1b2c3d4",
            title: "Yahoo 实时行情",
            source: "yahoo:quote",
            asOf: "2026-12-26T00:00:00Z",
          },
        ],
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.text()).not.toContain("<ev_a1b2c3d4>");
    expect(wrapper.text()).not.toContain("0.71% 。");
    expect(wrapper.find('[data-testid="citation-badge-1"]').exists()).toBe(true);
  });

  it("ReportReader hides HTML/MD/PDF export buttons for plan cards and renders plain-language badge", () => {
    const bundle: ReportBundle = {
      title: "NVDA 研究计划",
      markdown: "## 研究步骤\n\n1. 收集最新行情与财报。",
      frozenEvidence: [],
      generatedAt: "2026-12-26T00:00:00Z",
    };

    const wrapper = mount(ReportReader, {
      props: {
        bundle,
        plan: true,
        plainLanguage: true,
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="copy-markdown-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="export-menu-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="export-html-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="export-markdown-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="export-pdf-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="report-plain-language-badge"]').text()).toBe("大白话");
  });

  it("TickerHeader renders index-specific metrics for ^GSPC without market cap or PE", () => {
    const wrapper = mount(TickerHeader, {
      global: { stubs: { PriceChart: true } },
      props: {
        singleSymbol: true,
        requestedTicker: "^GSPC",
        sources: [],
        markets: [
          {
            symbol: "^GSPC",
            currency: "USD",
            histories: [
              {
                evidenceId: "ev_12345678",
                symbol: "^GSPC",
                currency: "USD",
                asOf: "2026-12-26T00:00:00Z",
                marketDate: "2026-12-25",
                series: [
                  { date: "2026-12-23", close: 5900.0 },
                  { date: "2026-12-24", close: 5950.0 },
                  { date: "2026-12-25", close: 6000.0 },
                ],
              },
            ],
          },
        ],
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.text()).toContain("6000.00");
    expect(wrapper.text()).toContain("最新点位");
    expect(wrapper.text()).not.toContain("报价未覆盖");
    expect(wrapper.text()).not.toContain("市值");
    expect(wrapper.text()).not.toContain("市盈率");
  });

  it("ResearchContext renders wide-screen inline push column with collapse toggle", async () => {
    const wrapper = mount(ResearchContext, {
      props: {
        inline: true,
        toc: [
          { id: "heading-0", label: "核心结论", level: 2 },
          { id: "heading-1", label: "估值分析", level: 2 },
        ],
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.find('[data-testid="research-context-inline"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-toc-inline"]').text()).toContain("核心结论");

    await wrapper.get('[data-testid="inline-toc-collapse"]').trigger("click");
    expect(wrapper.find('[data-testid="inline-toc-expand"]').exists()).toBe(true);
  });

  it("SidebarNav hides per-item ticker badges in symbol grouping mode", () => {
    const sessions: ResearchSession[] = [
      {
        id: "s1",
        title: "英伟达深度研究",
        ticker: "NVDA",
        preferredAgent: "codex",
        status: "COMPLETED",
        createdAt: "2026-12-26T00:00:00Z",
        updatedAt: "2026-12-26T00:00:00Z",
      },
    ];

    const wrapper = mount(SidebarNav, {
      props: {
        sessions,
        activeSessionId: null,
        envStatus: { tone: "ok", label: "就绪" },
        historyGrouping: "symbol",
      },
    });
    mountedWrappers.push(wrapper);

    const itemBtn = wrapper.get('[data-testid="session-item-s1"]');
    expect(itemBtn.text()).toContain("英伟达深度研究");
    expect(itemBtn.text()).not.toContain("NVDA");
  });

  it("WatchlistPanel keeps price visible without hover opacity-0 hiding", () => {
    const wrapper = mount(WatchlistPanel, {
      props: {
        items: [
          {
            symbol: "NVDA",
            loading: false,
            source: "live",
            quote: {
              symbol: "NVDA",
              price: 138.5,
              changePercent: 2.34,
              currency: "USD",
              asOf: "2026-12-26T00:00:00Z",
            },
          },
        ],
      },
    });
    mountedWrappers.push(wrapper);

    const html = wrapper.html();
    expect(html).toContain("138.50");
    expect(html).not.toContain("group-hover:opacity-0");
  });

  it("formatChartTickMark formats 1M/3M as MM/DD and uniformly formats 1Y as YY/MM", () => {
    expect(formatChartTickMark("2026-12-08", 2, "1M")).toBe("12/08");
    expect(formatChartTickMark("2026-12-22", 2, "3M")).toBe("12/22");
    expect(formatChartTickMark({ year: 2026, month: 12, day: 15 }, 1, "1Y")).toBe("26/12");
    expect(formatChartTickMark({ year: 2026, month: 12, day: 22 }, 2, "1Y")).toBe("26/12");
  });

  it("AppearanceSettings renders 2 clean bull/bear cards without redundant Switch", async () => {
    const wrapper = mount(AppearanceSettings);
    mountedWrappers.push(wrapper);

    expect(wrapper.get('[data-testid="theme-light"]').text()).toContain("温润浅色");
    expect(wrapper.get('[data-testid="theme-dark"]').text()).toContain("深色终端");
    expect(wrapper.find('[data-testid="red-up-switch"]').exists()).toBe(false);
    const cnBtn = wrapper.get('[data-testid="red-up-option-cn"]');
    const usBtn = wrapper.get('[data-testid="red-up-option-us"]');
    await usBtn.trigger("click");
    expect(usBtn.attributes("aria-pressed")).toBe("true");
    expect(cnBtn.attributes("aria-pressed")).toBe("false");
  });

  it("TickerHeader renders Mercury ledger split price with subdued decimal fraction", () => {
    const wrapper = mount(TickerHeader, {
      global: { stubs: { PriceChart: true } },
      props: {
        singleSymbol: true,
        requestedTicker: "NVDA",
        sources: [],
        markets: [
          {
            symbol: "NVDA",
            currency: "USD",
            quote: {
              evidenceId: "ev_quote_1",
              symbol: "NVDA",
              currency: "USD",
              asOf: "2026-12-26T00:00:00Z",
              quote: { price: 141.83, changePercent: 2.15 },
            },
            histories: [],
          },
        ],
      },
    });
    mountedWrappers.push(wrapper);

    const priceEl = wrapper.get('[data-testid="ticker-price"]');
    expect(priceEl.text()).toContain("141.83");
    const spans = priceEl.findAll("span");
    expect(spans).toHaveLength(2);
    expect(spans[0]?.text()).toContain("141");
    expect(spans[1]?.text()).toBe(".83");
    expect(spans[1]?.classes()).toContain("text-muted-foreground/80");
  });

  it("ChatComposer ticker autocomplete always opens upward with constrained width to avoid covering ModelSelector", async () => {
    const wrapper = mount(ChatComposer, {
      props: {
        showTickerInput: true,
        ticker: "AAPL",
        popoverPlacement: "bottom",
      },
    });
    mountedWrappers.push(wrapper);

    await wrapper.get('[data-testid="research-ticker-input"]').trigger("focus");
    await nextTick();
    const list = wrapper.get('[data-testid="ticker-autocomplete-list"]');
    expect(list.classes()).toContain("bottom-full");
    expect(list.classes()).toContain("mb-1.5");
    expect(list.classes()).toContain("w-56");
    expect(list.classes()).toContain("sm:w-64");
    expect(list.classes()).not.toContain("top-full");
    expect(list.classes()).not.toContain("w-80");
  });

  it("SettingsPage Connectors grid uses lg:grid-cols-2 so 845px viewport stays single-column", () => {
    const wrapper = mount(SettingsPage, {
      props: {
        activeTab: "mcp",
        preflight: null,
        datasources: null,
      },
    });
    mountedWrappers.push(wrapper);

    const html = wrapper.html();
    expect(html).toContain("lg:grid-cols-2");
    expect(html).not.toContain("grid gap-3.5 sm:grid-cols-2");
  });

  it("TC-CMP-01: forces two-row layout with full-width textarea and plain-language toggle on narrow viewport (<640px)", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query === "(max-width: 639px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const wrapper = mount(ChatComposer, {
      props: {
        compact: true,
        modelValue: "",
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const form = wrapper.get('[data-testid="new-research-form"]');
    expect(form.classes()).toContain("rounded-[24px]");
    expect(form.classes()).not.toContain("rounded-full");

    const textarea = wrapper.get('[data-testid="research-prompt-input"]');
    expect(textarea.classes()).toContain("w-full");

    const plainBtn = wrapper.get('[data-testid="plain-language-toggle"]');
    expect(plainBtn.attributes("aria-pressed")).toBe("false");
    await plainBtn.trigger("click");
    expect(plainBtn.attributes("aria-pressed")).toBe("true");
  });

  it("TC-CMP-02: keeps plain-language toggle available and functional in desktop compact pill mode", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const submitted: ChatComposerSubmitPayload[] = [];
    const wrapper = mount(ChatComposer, {
      props: {
        compact: true,
        modelValue: "继续追问毛利率变化",
        onSubmit: (payload: ChatComposerSubmitPayload) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const form = wrapper.get('[data-testid="new-research-form"]');
    expect(form.classes()).toContain("rounded-full");

    const plainBtn = wrapper.get('[data-testid="plain-language-toggle"]');
    expect(plainBtn.exists()).toBe(true);
    expect(plainBtn.classes()).toContain("order-3");
    await plainBtn.trigger("click");
    await form.trigger("submit");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.plainLanguage).toBe(true);
  });

  it("TC-CMP-03: prevents hard clipping on ticker autocomplete names and uses opaque popover background", async () => {
    const wrapper = mount(ChatComposer, {
      props: {
        showTickerInput: true,
        ticker: "AAPL",
      },
    });
    mountedWrappers.push(wrapper);

    await wrapper.get('[data-testid="research-ticker-input"]').trigger("focus");
    await nextTick();

    expect(wrapper.classes()).toContain("z-30");
    const list = wrapper.get('[data-testid="ticker-autocomplete-list"]');
    expect(list.classes()).toContain("bg-popover");
    expect(list.classes()).not.toContain("bg-popover/95");
    expect(list.classes()).not.toContain("backdrop-blur-md");

    const option = list.get('[role="option"]');
    expect(option.classes()).toContain("min-w-0");
    expect(option.classes()).toContain("overflow-hidden");

    const nameSpan = option.get("span.truncate");
    expect(nameSpan.classes()).toContain("min-w-0");
    expect(nameSpan.classes()).toContain("flex-1");
    expect(nameSpan.classes()).toContain("truncate");
  });

  it("TC-CMP-04: uses opaque bg-popover and elevates composer root to z-30 when model dropdown or slash popover opens", async () => {
    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "",
      },
    });
    mountedWrappers.push(wrapper);

    expect(wrapper.classes()).toContain("z-10");
    expect(wrapper.classes()).not.toContain("z-30");

    const settingsRoot = wrapper.get('[data-testid="advanced-research-settings"]');
    await settingsRoot.get("button").trigger("click");
    await nextTick();

    expect(wrapper.classes()).toContain("z-30");
    const panel = settingsRoot.get("div.absolute");
    expect(panel.classes()).toContain("bg-popover");
    expect(panel.classes()).toContain("ring-1");
    expect(panel.classes()).toContain("shadow-xl");
    expect(panel.classes()).not.toContain("bg-popover/95");
    expect(panel.classes()).not.toContain("backdrop-blur-md");

    // Close settings and open SkillSlashPopover to verify opaque background and z-30 elevation
    await settingsRoot.get("button").trigger("click");
    await nextTick();
    expect(wrapper.classes()).toContain("z-10");

    await wrapper.get('[data-testid="skill-slash-trigger"]').trigger("click");
    await nextTick();
    expect(wrapper.classes()).toContain("z-30");
    const slashPopover = wrapper.get('[data-testid="skill-slash-popover"]');
    expect(slashPopover.classes()).toContain("bg-popover");
    expect(slashPopover.classes()).not.toContain("bg-popover/95");
    expect(slashPopover.classes()).not.toContain("backdrop-blur-md");
  });

  it("TC-F5-04: ChatComposer supports controlled plainLanguage prop and emits update:plainLanguage", async () => {
    const updates: boolean[] = [];
    const submitted: ChatComposerSubmitPayload[] = [];
    const wrapper = mount(ChatComposer, {
      props: {
        modelValue: "用大白话分析茅台",
        plainLanguage: false,
        "onUpdate:plainLanguage": (value: boolean) => updates.push(value),
        onSubmit: (payload: ChatComposerSubmitPayload) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    const toggle = wrapper.get('[data-testid="plain-language-toggle"]');
    expect(toggle.attributes("aria-pressed")).toBe("false");

    await toggle.trigger("click");
    expect(updates).toEqual([true]);
    // Controlled: parent has not updated the prop yet, so aria-pressed stays false
    expect(toggle.attributes("aria-pressed")).toBe("false");

    await wrapper.setProps({ plainLanguage: true });
    expect(toggle.attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-testid="new-research-form"]').trigger("submit");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.plainLanguage).toBe(true);

    await toggle.trigger("click");
    expect(updates).toEqual([true, false]);

    await wrapper.setProps({ plainLanguage: false });
    expect(toggle.attributes("aria-pressed")).toBe("false");

    await wrapper.get('[data-testid="new-research-form"]').trigger("submit");
    expect(submitted).toHaveLength(2);
    expect(submitted[1]?.plainLanguage).toBeUndefined();
  });
});

describe("F6 appearance system theme", () => {
  function mockMatchMedia(initialMatches: boolean) {
    let listener: ((event: MediaQueryListEvent) => void) | null = null;
    const addEventListener = vi.fn(
      (event: string, cb: EventListenerOrEventListenerObject | null) => {
        if (event === "change" && typeof cb === "function") {
          listener = cb as (event: MediaQueryListEvent) => void;
        }
      },
    );
    const removeEventListener = vi.fn(
      (event: string, cb: EventListenerOrEventListenerObject | null) => {
        if (event === "change" && listener === cb) {
          listener = null;
        }
      },
    );
    const mql: MediaQueryList = {
      matches: initialMatches,
      media: "(prefers-color-scheme: dark)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener,
      removeEventListener,
      dispatchEvent: vi.fn(),
    };
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(prefers-color-scheme: dark)" ? mql : { ...mql, matches: false, media: query },
    );
    return {
      mql,
      addEventListener,
      removeEventListener,
      emitChange(matches: boolean) {
        Object.defineProperty(mql, "matches", { value: matches, configurable: true });
        listener?.({ matches, media: mql.media } as MediaQueryListEvent);
      },
    };
  }

  beforeEach(() => {
    const storage = new Map<string, string>();
    const localStorageMock = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    };
    vi.stubGlobal("localStorage", localStorageMock);
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: localStorageMock,
    });
  });

  afterEach(() => {
    resetAppearance();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove("dark");
  });

  it("TC-F6-01: defaults theme to light when localStorage has no anchor.theme", () => {
    resetAppearance();
    localStorage.removeItem("anchor.theme");
    document.documentElement.classList.remove("dark");
    mockMatchMedia(true);

    const { theme, isDark } = useAppearance();

    expect(theme.value).toBe("light");
    expect(isDark.value).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("TC-F6-02: clicking theme-system persists system mode and follows dark prefers-color-scheme", async () => {
    resetAppearance();
    localStorage.removeItem("anchor.theme");
    document.documentElement.classList.remove("dark");
    mockMatchMedia(true);

    const wrapper = mount(AppearanceSettings);
    mountedWrappers.push(wrapper);

    const systemBtn = wrapper.get('[data-testid="theme-system"]');
    expect(systemBtn.text()).toContain("跟随系统");
    expect(systemBtn.attributes("aria-pressed")).toBe("false");

    await systemBtn.trigger("click");
    await nextTick();

    expect(localStorage.getItem("anchor.theme")).toBe("system");
    expect(systemBtn.attributes("aria-pressed")).toBe("true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(useAppearance().isDark.value).toBe(true);
  });

  it("TC-F6-03: reacts in real time when prefers-color-scheme change event fires in system mode", async () => {
    resetAppearance();
    localStorage.setItem("anchor.theme", "system");
    document.documentElement.classList.remove("dark");
    const media = mockMatchMedia(true);

    const { theme, isDark } = useAppearance();
    expect(theme.value).toBe("system");
    expect(isDark.value).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    media.emitChange(false);
    await nextTick();

    expect(isDark.value).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    resetAppearance();
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
  });
});
