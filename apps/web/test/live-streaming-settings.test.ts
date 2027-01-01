// @vitest-environment happy-dom
import type {
  DatasourceConfig,
  EvidenceRecord,
  ModelCatalog,
  ReportBundle,
  SessionTurn,
  WorkbenchEvent,
} from "@anchor/shared";
import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, watch } from "vue";
import App from "../src/App.vue";
import CitationDrawer from "../src/components/CitationDrawer.vue";
import ConversationTurn from "../src/components/ConversationTurn.vue";
import DeepResearchProgress from "../src/components/DeepResearchProgress.vue";
import ReportReader from "../src/components/ReportReader.vue";
import ReportReferences, {
  localizeEvidenceTitle,
  localizeSourceName,
} from "../src/components/ReportReferences.vue";
import SettingsPage from "../src/components/SettingsPage.vue";
import SpecialistActivityCard from "../src/components/SpecialistActivityCard.vue";
import StageTimeline from "../src/components/StageTimeline.vue";
import {
  type BridgeWebSocket,
  type TurnStreamState,
  type WebSocketConstructor,
  createBridgeClient,
  extractLiveStreamingMarkdown,
  isFinalizingOverview,
  resetBridgeClient,
  useBridgeClient,
} from "../src/composables/useBridgeClient.js";

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  return {
    id: "turn_stream_1",
    sessionId: "sess_stream_1",
    turnIndex: 1,
    prompt: "分析 NVDA 估值与风险",
    mode: "auto",
    agentId: "agy",
    skillId: "full-analysis",
    status: "RUNNING",
    report: null,
    createdAt: "2026-12-22T10:00:00Z",
    completedAt: null,
    ...overrides,
  };
}

function makeStream(overrides: Partial<TurnStreamState> = {}): TurnStreamState {
  return {
    rawTrace: "",
    thoughtTrace: "",
    toolCalls: [],
    deniedTools: [],
    specialistRuns: [],
    runError: null,
    ...overrides,
  };
}

function makeToolEvents(): WorkbenchEvent[] {
  return [
    {
      seq: 1,
      sessionId: "sess_stream_1",
      turnId: "turn_stream_1",
      timestamp: "2026-12-22T10:00:01Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "tool.called",
      callId: "call_1",
      toolName: "yahoo_quote",
      status: "succeeded",
    },
  ];
}

describe("Live streaming markdown & zero-spinner agy settings", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    resetBridgeClient();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders sanitized live streaming Markdown, hides skeleton, and auto-collapses process panel while RUNNING", async () => {
    const rawTrace = [
      "<anchor-final>",
      "## 核心结论",
      "营收同比稳健增长。",
      '[安全链接](https://example.com/report) [危险链接](javascript:alert(1)) <script>alert("xss")</script>',
      "</anchor-final>",
      '<anchor-overview>{"version":1,"verdict":{"summary":"tail',
    ].join("\n");

    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn({ status: "RUNNING" }),
        stream: makeStream({ rawTrace }),
        events: makeToolEvents(),
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const liveStream = wrapper.find('[data-testid="turn-live-stream"]');
    expect(liveStream.exists()).toBe(true);
    expect(liveStream.text()).toContain("正在实时撰写…");
    expect(liveStream.text()).toContain("核心结论");
    expect(liveStream.text()).toContain("营收同比稳健增长");
    expect(liveStream.text()).not.toContain("<anchor-final>");
    expect(liveStream.text()).not.toContain("<anchor-overview>");
    expect(liveStream.text()).not.toContain('alert("xss")');
    expect(liveStream.find("script").exists()).toBe(false);
    expect(liveStream.find('a[href^="javascript:"]').exists()).toBe(false);
    expect(liveStream.findAll("a[href]").map((a) => a.attributes("href"))).toEqual([
      "https://example.com/report",
    ]);

    expect(wrapper.find('[data-testid="turn-live-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);

    // User can still expand process details manually, while skeleton remains hidden.
    await wrapper.get('[data-testid="turn-process-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="turn-live-skeleton"]').exists()).toBe(false);
  });

  it("shows skeleton while RUNNING with empty rawTrace and transitions smoothly once text arrives", async () => {
    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn({ status: "RUNNING" }),
        stream: makeStream({ rawTrace: "   " }),
        events: makeToolEvents(),
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    expect(wrapper.find('[data-testid="turn-live-skeleton"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="turn-live-stream"]').exists()).toBe(false);

    await wrapper.setProps({
      stream: makeStream({
        rawTrace: '## 实时洞察\n已收到首批分析文本。\n```json\n{"partial":true',
      }),
    });
    await nextTick();

    expect(wrapper.find('[data-testid="turn-live-stream"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="turn-live-stream"]').text()).toContain("已收到首批分析文本");
    expect(wrapper.find('[data-testid="turn-live-stream"]').text()).not.toContain('"partial"');
    expect(wrapper.find('[data-testid="turn-live-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);
  });

  it("preserves partial streamed Markdown on FAILED, INTERRUPTED, and PAUSED_QUOTA without report", async () => {
    for (const status of ["FAILED", "INTERRUPTED", "PAUSED_QUOTA"] as const) {
      const wrapper = mount(ConversationTurn, {
        props: {
          turn: makeTurn({ status, report: null }),
          isLatestTurn: true,
          stream: makeStream({
            rawTrace:
              '## 中断前分析\n已完成收入拆解。<img src=x onerror="alert(1)"><script>bad()</script>',
          }),
          events: makeToolEvents(),
        },
      });
      mountedWrappers.push(wrapper);
      await nextTick();

      const partial = wrapper.find('[data-testid="turn-partial-stream"]');
      expect(partial.exists()).toBe(true);
      expect(partial.text()).toContain("已保留中断前生成的分析内容");
      expect(partial.text()).toContain("中断前分析");
      expect(partial.text()).toContain("已完成收入拆解");
      expect(partial.find("script, [onerror]").exists()).toBe(false);
      expect(wrapper.find('[data-testid="turn-live-stream"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="turn-live-skeleton"]').exists()).toBe(false);
    }

    // Historical failed turns stay collapsed until manually expanded, then reveal preserved partial Markdown.
    const collapsed = mount(ConversationTurn, {
      props: {
        turn: makeTurn({ status: "FAILED", report: null }),
        isLatestTurn: false,
        stream: makeStream({
          rawTrace:
            "## 中断前分析\n已完成收入拆解与盈利能力分析，正在等待补充现金流验证与同业对比。",
        }),
        events: makeToolEvents(),
      },
    });
    mountedWrappers.push(collapsed);
    await nextTick();
    expect(collapsed.find('[data-testid="turn-partial-stream"]').exists()).toBe(false);
    await collapsed.get('[data-testid="turn-user-bubble-1"] button').trigger("click");
    await nextTick();
    expect(collapsed.find('[data-testid="turn-partial-stream"]').exists()).toBe(true);
  });

  it("passes forceRefresh in probeCatalog only when explicitly true", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const bodies: Array<Record<string, unknown>> = [];
    const sampleCatalog: ModelCatalog = {
      model: {
        id: "model",
        category: "model",
        currentValue: "gemini-2.5-pro",
        options: [{ value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }],
      },
    };

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      if (url.endsWith("/api/model-catalog")) {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify(sampleCatalog), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    await client.probeCatalog("gemini-2.5-pro", "agy");
    await client.probeCatalog("gemini-2.5-pro", "agy", false);
    await client.probeCatalog("gemini-2.5-pro", "agy", true);

    expect(bodies).toEqual([
      { agentId: "agy", modelId: "gemini-2.5-pro" },
      { agentId: "agy", modelId: "gemini-2.5-pro" },
      { agentId: "agy", modelId: "gemini-2.5-pro", forceRefresh: true },
    ]);
  });

  it("caches agy catalog across settings visits without spinner and keeps catalog visible on explicit refresh", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const agyCatalog: ModelCatalog = {
      model: {
        id: "model",
        category: "model",
        currentValue: "gemini-2.5-pro",
        options: [
          { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
          { value: "claude-sonnet-4", name: "Claude Sonnet 4" },
        ],
      },
      effort: {
        id: "effort",
        category: "thought_level",
        currentValue: "medium",
        options: [{ value: "medium", name: "Medium" }],
      },
    };
    const codexCatalog: ModelCatalog = {
      model: {
        id: "model",
        category: "model",
        currentValue: "dim-oauth/gpt-6.2-sol",
        options: [{ value: "dim-oauth/gpt-6.2-sol", name: "GPT-6.2 Sol" }],
      },
      effort: {
        id: "effort",
        category: "thought_level",
        currentValue: "medium",
        options: [{ value: "medium", name: "Medium" }],
      },
    };

    const catalogCalls: Array<{ agentId?: string; modelId?: string; forceRefresh?: boolean }> = [];
    let resolveDeferredAgyRefresh: ((catalog: ModelCatalog) => void) | null = null;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

      if (url.endsWith("/api/preflight")) {
        return json({
          preference: { agentId: "codex", modelId: "dim-oauth/gpt-6.2-sol", effortId: "medium" },
          agents: [
            { id: "codex", name: "Codex", command: "codex-acp", available: true, enabled: true },
            { id: "agy", name: "Antigravity", command: "agy", available: true, enabled: true },
          ],
          datasources: { yahoo: true, longport: { configured: false } },
        });
      }
      if (url.endsWith("/api/model-catalog")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          agentId?: string;
          modelId?: string;
          forceRefresh?: boolean;
        };
        catalogCalls.push(parsed);
        if (parsed.agentId === "agy") {
          if (parsed.forceRefresh) {
            const refreshed = await new Promise<ModelCatalog>((resolve) => {
              resolveDeferredAgyRefresh = resolve;
            });
            return json(refreshed);
          }
          return json(agyCatalog);
        }
        return json(codexCatalog);
      }
      if (url.endsWith("/api/datasources")) {
        return json({
          yahoo: { enabled: true },
          longport: { enabled: false, configured: false, masked: "" },
        });
      }
      if (url.endsWith("/api/mcp/discover")) return json({ candidates: [] });
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      if (url.endsWith("/api/research-preference"))
        return json(JSON.parse(String(init?.body ?? "{}")));
      return json({});
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const wrapper = mount(App, { attachTo: document.body });
    mountedWrappers.push(wrapper);

    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await vi.waitFor(() =>
      expect(catalogCalls.some((call) => call.agentId === "codex")).toBe(true),
    );
    expect(catalogCalls.filter((call) => call.agentId === "agy")).toHaveLength(0);

    // First entry into Settings -> acp tab probes agy once (no forceRefresh, no duplicate probe).
    await wrapper.get('[data-testid="open-onboarding-btn"]').trigger("click");
    await vi.waitFor(() =>
      expect(catalogCalls.filter((call) => call.agentId === "agy")).toHaveLength(1),
    );
    const agySection = () => wrapper.get('[data-testid="agy-agent-model-config"]');
    await vi.waitFor(() =>
      expect(
        agySection().get('[data-testid="research-model-select"]').attributes("data-value"),
      ).toBe("gemini-2.5-pro"),
    );
    expect(catalogCalls.filter((call) => call.agentId === "agy")[0]).toEqual({
      agentId: "agy",
    });

    // Switch to mcp tab and back to acp tab -> zero additional agy probes, no spinner.
    await wrapper.get('[data-testid="settings-tab-mcp"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-testid="settings-tab-acp"]').trigger("click");
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    expect(catalogCalls.filter((call) => call.agentId === "agy")).toHaveLength(1);
    expect(agySection().text()).not.toContain("刷新中…");

    // Close settings and re-open settings -> still zero additional agy probes, 0ms instant open.
    await wrapper.get('[data-testid="onboarding-continue-btn"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-testid="open-onboarding-btn"]').trigger("click");
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    expect(catalogCalls.filter((call) => call.agentId === "agy")).toHaveLength(1);
    expect(agySection().get('[data-testid="research-model-select"]').attributes("data-value")).toBe(
      "gemini-2.5-pro",
    );

    // Explicit refresh sends forceRefresh: true and keeps existing catalog visible while in-flight.
    await agySection().get("button:not([role='combobox'])").trigger("click");
    await vi.waitFor(() =>
      expect(catalogCalls.filter((call) => call.agentId === "agy")).toHaveLength(2),
    );
    expect(catalogCalls.filter((call) => call.agentId === "agy")[1]).toEqual({
      agentId: "agy",
      modelId: "gemini-2.5-pro",
      forceRefresh: true,
    });
    expect(
      agySection().get<HTMLButtonElement>('[data-testid="research-model-select"]').element.disabled,
    ).toBe(false);
    expect(agySection().get('[data-testid="research-model-select"]').attributes("data-value")).toBe(
      "gemini-2.5-pro",
    );

    resolveDeferredAgyRefresh?.(agyCatalog);
    await vi.waitFor(() => expect(agySection().text()).not.toContain("刷新中…"));
  });

  it("avoids duplicate secondary probe when effort is present and only re-probes when effort is missing", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const catalogCalls: Array<{ agentId?: string; modelId?: string }> = [];
    let includeEffort = true;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

      if (url.endsWith("/api/preflight")) {
        return json({
          preference: { agentId: "codex", modelId: "model-b", effortId: "medium" },
          agents: [{ id: "codex", name: "Codex", command: "codex-acp", available: true }],
          datasources: { yahoo: true, longport: { configured: false } },
        });
      }
      if (url.endsWith("/api/model-catalog")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          agentId?: string;
          modelId?: string;
        };
        catalogCalls.push(parsed);
        const currentValue = includeEffort ? "model-a" : (parsed.modelId ?? "model-a");
        return json({
          model: {
            id: "model",
            category: "model",
            currentValue,
            options: [
              { value: "model-a", name: "Model A" },
              { value: "model-b", name: "Model B" },
            ],
          },
          ...(includeEffort || catalogCalls.length > 1
            ? {
                effort: {
                  id: "effort",
                  category: "thought_level",
                  currentValue: "medium",
                  options: [{ value: "medium", name: "Medium" }],
                },
              }
            : {}),
        });
      }
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      if (url.endsWith("/api/research-preference"))
        return json(JSON.parse(String(init?.body ?? "{}")));
      return json({});
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const wrapper = mount(App);
    mountedWrappers.push(wrapper);

    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    // Initial probe passes saved modelId ("model-b"); even though currentValue was "model-a",
    // effort is already present so no duplicate secondary probe is triggered, and submit stays enabled.
    expect(catalogCalls).toEqual([{ agentId: "codex", modelId: "model-b" }]);
    await wrapper.get('[data-testid="research-prompt-input"]').setValue("分析 AAPL 估值");
    await vi.waitFor(() =>
      expect(
        wrapper.get<HTMLButtonElement>('[data-testid="start-research-btn"]').element.disabled,
      ).toBe(false),
    );

    // Now test when effort is missing and currentValue !== modelId: secondary probe is triggered.
    wrapper.unmount();
    mountedWrappers.pop();
    resetBridgeClient();
    catalogCalls.length = 0;
    includeEffort = false;

    const client2 = useBridgeClient({
      fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/auth/session") return new Response(null, { status: 204 });
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url.endsWith("/api/preflight")) {
          return json({
            preference: { agentId: "codex", modelId: "model-b", effortId: "medium" },
            agents: [{ id: "codex", name: "Codex", command: "codex-acp", available: true }],
            datasources: { yahoo: true, longport: { configured: false } },
          });
        }
        if (url.endsWith("/api/model-catalog")) {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            agentId?: string;
            modelId?: string;
          };
          catalogCalls.push(parsed);
          const isSecond = catalogCalls.length > 1;
          return json({
            model: {
              id: "model",
              category: "model",
              currentValue: isSecond ? "model-b" : "model-a",
              options: [
                { value: "model-a", name: "Model A" },
                { value: "model-b", name: "Model B" },
              ],
            },
            ...(isSecond
              ? {
                  effort: {
                    id: "effort",
                    category: "thought_level",
                    currentValue: "medium",
                    options: [{ value: "medium", name: "Medium" }],
                  },
                }
              : {}),
          });
        }
        if (url.endsWith("/api/skills")) return json({ skills: [] });
        if (url.endsWith("/api/sessions")) return json({ sessions: [] });
        if (url.endsWith("/api/research-preference"))
          return json(JSON.parse(String(init?.body ?? "{}")));
        return json({});
      }),
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const wrapper2 = mount(App);
    mountedWrappers.push(wrapper2);

    await vi.waitFor(() => expect(client2.preflight.value).not.toBeNull());
    await vi.waitFor(() => expect(catalogCalls).toHaveLength(2));
    expect(catalogCalls).toEqual([
      { agentId: "codex", modelId: "model-b" },
      { agentId: "codex", modelId: "model-b" },
    ]);
  });

  it("falls back to probing without retired modelId when initial saved-model probe fails", async () => {
    class StubSocket implements BridgeWebSocket {
      readyState = 1;
      send(): void {}
      close(): void {}
    }

    const catalogCalls: Array<{ agentId?: string; modelId?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/auth/session") return new Response(null, { status: 204 });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

      if (url.endsWith("/api/preflight")) {
        return json({
          preference: { agentId: "codex", modelId: "retired-model", effortId: "medium" },
          agents: [{ id: "codex", name: "Codex", command: "codex-acp", available: true }],
          datasources: { yahoo: true, longport: { configured: false } },
        });
      }
      if (url.endsWith("/api/model-catalog")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          agentId?: string;
          modelId?: string;
        };
        catalogCalls.push(parsed);
        if (parsed.modelId === "retired-model") {
          return new Response(JSON.stringify({ message: "Model retired" }), { status: 400 });
        }
        return json({
          model: {
            id: "model",
            category: "model",
            currentValue: "model-a",
            options: [{ value: "model-a", name: "Model A" }],
          },
          effort: {
            id: "effort",
            category: "thought_level",
            currentValue: "medium",
            options: [{ value: "medium", name: "Medium" }],
          },
        });
      }
      if (url.endsWith("/api/skills")) return json({ skills: [] });
      if (url.endsWith("/api/sessions")) return json({ sessions: [] });
      return json({});
    });

    const client = useBridgeClient({
      fetchImpl,
      WebSocketImpl: StubSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });
    const wrapper = mount(App);
    mountedWrappers.push(wrapper);

    await vi.waitFor(() => expect(client.preflight.value).not.toBeNull());
    await vi.waitFor(() => expect(catalogCalls).toHaveLength(2));
    expect(catalogCalls).toEqual([
      { agentId: "codex", modelId: "retired-model" },
      { agentId: "codex" },
    ]);
    await vi.waitFor(() =>
      expect(wrapper.get('[data-testid="research-model-select"]').text()).not.toContain(
        "加载模型中",
      ),
    );
    expect(wrapper.text()).toContain("所选模型不可用，请重新选择");
  });

  it("extractLiveStreamingMarkdown handles comparison operators, closed/unclosed JSON fences, and partial anchor tags", () => {
    expect(extractLiveStreamingMarkdown("当前 PE < 15，估值较低。")).toBe(
      "当前 PE < 15，估值较低。",
    );

    const closedJson = '## 示例\n```json\n{"a": 1}\n```\n结论完成';
    expect(extractLiveStreamingMarkdown(closedJson)).toBe(closedJson);

    const closedPlusTrailingUnclosed =
      '## 示例\n```json\n{"a": 1}\n```\n中间正文\n```json\n{"partial": true';
    expect(extractLiveStreamingMarkdown(closedPlusTrailingUnclosed)).toBe(
      '## 示例\n```json\n{"a": 1}\n```\n中间正文',
    );

    expect(extractLiveStreamingMarkdown("分析完成 <anchor-ov")).toBe("分析完成");
    expect(extractLiveStreamingMarkdown("分析完成 </anchor-fi")).toBe("分析完成");

    // Trailing incomplete citation hashes are stripped without hiding completed ones.
    expect(extractLiveStreamingMarkdown("营收增速亮眼 [ev_761")).toBe("营收增速亮眼");
    expect(extractLiveStreamingMarkdown("营收增速亮眼 [ev_76150986, ev_9ca")).toBe("营收增速亮眼");
    expect(extractLiveStreamingMarkdown("营收增速亮眼 [ev_76150986, ")).toBe("营收增速亮眼");
    expect(extractLiveStreamingMarkdown("营收增速亮眼 [ev_76150986]")).toBe(
      "营收增速亮眼 [ev_76150986]",
    );

    expect(isFinalizingOverview("正文写作中")).toBe(false);
    expect(isFinalizingOverview("正文完成</anchor-final>")).toBe(true);
    expect(isFinalizingOverview('正文完成<anchor-overview>{"version":1')).toBe(true);
  });

  it("renders live [1] citation pills instead of raw ev_ hashes during streaming and emits selectCitation", async () => {
    const ev1: EvidenceRecord = {
      evidenceId: "ev_76150986",
      sessionId: "sess_stream_1",
      kind: "data",
      source: "yahoo:quote",
      title: "Yahoo Finance Quote: NVDA",
      asOf: "2026-12-22T10:00:00Z",
      summary: "NVDA spot price $140.50",
      rawPayload: { price: 140.5 },
      contentHash: "h1",
      createdAt: "2026-12-22T10:00:00Z",
    };

    const rawTrace = [
      "<anchor-final>",
      "英伟达当前估值具备支撑 [ev_76150986]，且暂未同步证据 [ev_99999999] 不应出现报错红字 [ev_761",
    ].join("\n");

    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn({ status: "RUNNING" }),
        stream: makeStream({ rawTrace }),
        events: makeToolEvents(),
        evidence: [ev1],
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const liveStream = wrapper.get('[data-testid="turn-live-stream"]');
    expect(liveStream.text()).not.toContain("ev_76150986");
    expect(liveStream.text()).not.toContain("ev_99999999");
    expect(liveStream.text()).not.toContain("ev_761");
    expect(liveStream.text()).not.toContain("未核验引用");
    expect(liveStream.find('[data-testid="streaming-pending-citation-ev_99999999"]').exists()).toBe(
      true,
    );

    const badge = liveStream.get('[data-testid="citation-badge-1"]');
    expect(badge.text()).toBe("[1]");
    await badge.trigger("click");

    const emitted = wrapper.emitted("selectCitation");
    expect(emitted).toHaveLength(1);
    expect(emitted?.[0]?.[0]).toMatchObject({
      source: { n: 1, evidenceId: "ev_76150986" },
      evidence: ev1,
    });

    await wrapper.setProps({
      stream: makeStream({
        rawTrace: `${rawTrace}]\n</anchor-final>\n<anchor-overview>{"version":1}`,
      }),
    });
    await nextTick();
    expect(wrapper.find('[data-testid="live-finalizing-hint"]').text()).toContain(
      "正在整理核心结论与引用核验…",
    );
  });

  it("enforces honest event-driven stage FSM in StageTimeline and honest auto-collapse in DeepResearchProgress", async () => {
    const stepItems = (w: ReturnType<typeof mount>) =>
      w.findAll('[data-testid="timeline-phase-stepper"] li');
    const isActiveStep = (li: { classes: () => string[] } | undefined) =>
      li?.classes().some((cls) => cls.includes("text-primary")) ?? false;
    const isDoneStep = (li: { classes: () => string[] } | undefined) =>
      li?.classes().some((cls) => cls.includes("text-foreground/85")) ?? false;

    // 1. Opening streaming text before any tool runs: Stage 1 & Stage 2 stay pending (never falsely done).
    const timeline = mount(StageTimeline, {
      props: {
        events: [],
        sessionStatus: "RUNNING",
        hasLiveStream: true,
      },
    });
    mountedWrappers.push(timeline);

    expect(isDoneStep(stepItems(timeline)[0])).toBe(false);
    expect(isDoneStep(stepItems(timeline)[1])).toBe(false);
    expect(isActiveStep(stepItems(timeline)[1])).toBe(false);
    expect(isActiveStep(stepItems(timeline)[2])).toBe(true);
    expect(stepItems(timeline)[2]?.text()).toContain("撰写与核验研报");

    // 2. Active quant_risk or run_agent: Stage 1 done (after yahoo_quote), Stage 2 active, Stage 3 pending even with hasLiveStream=true.
    const activeQuantEvents: WorkbenchEvent[] = [
      ...makeToolEvents(),
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "quant_risk",
        status: "started",
      },
    ];
    await timeline.setProps({ events: activeQuantEvents, hasLiveStream: true });
    expect(isDoneStep(stepItems(timeline)[0])).toBe(true);
    expect(isActiveStep(stepItems(timeline)[1])).toBe(true);
    expect(isActiveStep(stepItems(timeline)[2])).toBe(false);
    expect(isDoneStep(stepItems(timeline)[2])).toBe(false);

    // Also verifies run_agent started keeps Stage 2 active and Stage 3 pending.
    const activeAgentEvents: WorkbenchEvent[] = [
      ...makeToolEvents(),
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "run_agent",
        status: "started",
      },
    ];
    await timeline.setProps({ events: activeAgentEvents, hasLiveStream: false });
    expect(isDoneStep(stepItems(timeline)[0])).toBe(true);
    expect(isActiveStep(stepItems(timeline)[1])).toBe(true);
    expect(isActiveStep(stepItems(timeline)[2])).toBe(false);

    // 3. Once data & quant tools have succeeded and live stream resumes: Stage 1 & 2 done, Stage 3 active.
    const completedQuantEvents: WorkbenchEvent[] = [
      ...makeToolEvents(),
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "quant_risk",
        status: "succeeded",
      },
    ];
    await timeline.setProps({ events: completedQuantEvents, hasLiveStream: true });
    expect(isDoneStep(stepItems(timeline)[0])).toBe(true);
    expect(isDoneStep(stepItems(timeline)[1])).toBe(true);
    expect(isActiveStep(stepItems(timeline)[2])).toBe(true);
    expect(stepItems(timeline)[2]?.text()).toContain("撰写与核验研报");

    // 4. Finalizing overview updates Stage 3 label while staying single active stage.
    await timeline.setProps({ finalizingOverview: true });
    expect(stepItems(timeline).filter(isActiveStep)).toHaveLength(1);
    expect(stepItems(timeline)[2]?.text()).toContain("整理核心结论与核验");

    // 5. Completed: phase stepper is removed on COMPLETED for minimal vertical timeline.
    await timeline.setProps({ sessionStatus: "COMPLETED" });
    expect(timeline.find('[data-testid="timeline-phase-stepper"]').exists()).toBe(false);

    // 6. DeepResearchProgress: stays expanded while specialist is running even with opening text,
    //    and auto-collapses only after specialist & tools finish while streaming.
    const runningSpecialistEvents: WorkbenchEvent[] = [
      ...makeToolEvents(),
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "specialist.status",
        subRunId: "sub_equity_1",
        agent: "equity",
        label: "权益基本面研究",
        brief: "分析估值与盈利",
        status: "running",
      },
    ];
    const progressWrapper = mount(DeepResearchProgress, {
      props: {
        turn: makeTurn({ status: "RUNNING" }),
        stream: makeStream({ rawTrace: "我将先调取财务与估值数据。" }),
        events: runningSpecialistEvents,
        sessionTurns: [makeTurn({ status: "RUNNING" })],
      },
    });
    mountedWrappers.push(progressWrapper);
    expect(progressWrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
    expect(progressWrapper.get('[data-testid="turn-process-toggle"]').text()).toContain(
      "研究进行中",
    );
    expect(isActiveStep(stepItems(progressWrapper)[1])).toBe(true);

    await progressWrapper.setProps({
      events: [
        ...runningSpecialistEvents,
        {
          seq: 3,
          sessionId: "sess_stream_1",
          turnId: "turn_stream_1",
          timestamp: "2026-12-22T10:00:05Z",
          schemaVersion: WORKBENCH_SCHEMA_VERSION,
          type: "specialist.status",
          subRunId: "sub_equity_1",
          agent: "equity",
          label: "权益基本面研究",
          brief: "已完成权益分析",
          status: "completed",
        },
      ],
      stream: makeStream({ rawTrace: "## 实时研报\n正文开始" }),
    });
    await nextTick();
    expect(progressWrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);
    expect(progressWrapper.get('[data-testid="turn-process-toggle"]').text()).toContain(
      "正在实时撰写研报",
    );

    await progressWrapper.setProps({
      stream: makeStream({ rawTrace: "## 实时研报\n正文结束</anchor-final>" }),
    });
    expect(progressWrapper.get('[data-testid="turn-process-toggle"]').text()).toContain(
      "正在整理核心结论与核验",
    );
  });

  it("groups adjacent steps, deduplicates localized sources, tracks aria-expanded, and preserves raw trace mode", async () => {
    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_1",
        toolName: "yahoo_quote",
        status: "succeeded",
        durationMs: 12,
        evidenceId: "ev_11111111",
      },
      ...Array.from({ length: 7 }, (_, idx) => ({
        seq: idx + 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: `2026-12-22T10:00:0${idx + 2}Z`,
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called" as const,
        callId: `call_calc_${idx + 1}`,
        toolName: "quant_calc",
        status: "succeeded" as const,
        durationMs: 12,
        evidenceId: `ev_aaaa000${idx + 1}`,
      })),
      {
        seq: 9,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:09Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_fail_1",
        toolName: "sec_statements",
        status: "failed",
        durationMs: 12,
      },
      // Three distinct raw Longbridge sources that all localize to "Longbridge 数据源"
      {
        seq: 10,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:10Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_33333331",
        kind: "data",
        title: "Longbridge quote",
        source: "longport:quote",
        asOf: "2026-12-22T10:00:10Z",
        summary: "Quote",
      },
      {
        seq: 11,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:11Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_33333332",
        kind: "data",
        title: "Longbridge kline",
        source: "longport:kline",
        asOf: "2026-12-22T10:00:11Z",
        summary: "Kline",
      },
      {
        seq: 12,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:12Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_33333333",
        kind: "data",
        title: "Longbridge market",
        source: "longport:market",
        asOf: "2026-12-22T10:00:12Z",
        summary: "Market",
      },
      {
        seq: 13,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:13Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_22222222",
        kind: "data_gap",
        title: "SEC statements gap",
        source: "sec:statements",
        asOf: "2026-12-22T10:00:13Z",
        summary: "No filing available",
      },
    ];

    const wrapper = mount(DeepResearchProgress, {
      props: {
        turn: makeTurn({ status: "COMPLETED" }),
        events,
        sessionTurns: [makeTurn({ status: "COMPLETED" })],
      },
      slots: {
        meta: '<span data-testid="meta-slot-probe">自动分析</span>',
      },
    });
    mountedWrappers.push(wrapper);

    const toggle = wrapper.get('[data-testid="turn-process-toggle"]');
    expect(toggle.find('[data-testid="meta-slot-probe"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="meta-slot-probe"]').exists()).toBe(true);
    expect(toggle.attributes("aria-expanded")).toBe("false");

    await toggle.trigger("click");
    await nextTick();
    expect(toggle.attributes("aria-expanded")).toBe("true");

    const body = wrapper.get('[data-testid="turn-process-body"]');
    expect(body.find('[data-testid="timeline-phase-stepper"]').exists()).toBe(false);

    // 1 yahoo_quote + 7 grouped quant_calc + 1 failed sec_statements => 3 grouped rows
    const rows = body.findAll('[data-testid^="tool-call-item-"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.text()).toContain("获取实时行情快照");
    expect(rows[0]?.text()).toContain("查看证据");
    expect(rows[1]?.text()).toContain("计算核心财务与估值指标");
    expect(rows[1]?.get('[data-testid="tool-call-group-count"]').text()).toBe("×7");
    expect(rows[1]?.get('[data-testid="tool-call-evidence-id"]').text()).toBe("查看 7 条证据");
    expect(rows[2]?.text()).toContain("查询 SEC 财务报表");
    expect(rows[2]?.text()).toContain("已跳过");

    expect(body.text()).not.toContain("展开更早");
    expect(body.text()).not.toContain("12 ms");
    expect(body.text()).not.toContain("失败");
    expect(body.text()).not.toContain("sec:statements");
    expect(body.get('[data-testid="timeline-data-gaps"]').text()).toContain("SEC 财务报表");

    // Bottom normal sources deduplicate 3 distinct longport:* keys into 1 "Longbridge 数据源" button
    const sourcesBox = body.get('[data-testid="live-evidence-sources"]');
    const normalButtons = sourcesBox
      .findAll("button")
      .filter((btn) => btn.text().trim() === "Longbridge 数据源");
    expect(normalButtons).toHaveLength(1);

    await normalButtons[0]?.trigger("click");
    expect(wrapper.emitted("selectEvidence")).toEqual([["ev_33333333"]]);

    // Trace mode keeps every raw call unmerged with duration, raw toolName, raw ev_ ID, and single "失败" label
    const traceTimeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
        trace: true,
      },
    });
    mountedWrappers.push(traceTimeline);

    const traceRows = traceTimeline.findAll('[data-testid^="tool-call-item-"]');
    expect(traceRows).toHaveLength(9);
    expect(traceTimeline.find('[data-testid="tool-call-group-count"]').exists()).toBe(false);
    expect(traceRows[0]?.text()).toContain("yahoo_quote");
    expect(traceRows[0]?.text()).toContain("12 ms");
    expect(traceRows[0]?.text()).toContain("ev_11111111");
    expect(traceRows[1]?.text()).toContain("quant_calc");
    expect(traceRows[1]?.text()).toContain("ev_aaaa0001");
    const failedRowText = traceRows[8]?.text() ?? "";
    expect(failedRowText).toContain("sec_statements");
    expect(failedRowText).toContain("12 ms");
    expect(failedRowText.match(/失败/g)).toHaveLength(1);
  });

  it("renders agent_report Markdown cleanly in CitationDrawer with inline citations, sanitization, and localized sources", async () => {
    const underlyingEv: EvidenceRecord = {
      evidenceId: "ev_ddefe80b",
      sessionId: "sess_tsla",
      kind: "data",
      source: "yahoo:quote",
      title: "Yahoo Finance Quote: TSLA",
      asOf: "2026-12-23T09:00:00Z",
      summary: "TSLA 实时股价 $412.50",
      rawPayload: { price: 412.5, currency: "USD" },
      contentHash: "h_tsla",
      createdAt: "2026-12-23T09:00:00Z",
    };

    const specialistEv: EvidenceRecord = {
      evidenceId: "ev_abcd9999",
      sessionId: "sess_tsla",
      kind: "agent_report",
      source: "specialist:equity",
      title: "权益基本面研究 专项报告",
      asOf: "2026-12-23T09:05:00Z",
      summary: "# TSLA 权益研究 ## 一、核心结论 - **盈利承压** [ev_ddefe80b]",
      rawPayload: {
        agent: "equity",
        report: [
          "# TSLA 权益研究",
          "",
          "## 一、核心结论",
          "",
          "- **盈利承压** [ev_ddefe80b]",
          "",
          '[非法链接](javascript:alert(1)) <script>alert("xss")</script>',
        ].join("\n"),
      },
      contentHash: "h_spec",
      createdAt: "2026-12-23T09:05:00Z",
    };

    const wrapper = mount(CitationDrawer, {
      props: {
        open: true,
        citation: specialistEv,
        evidence: [underlyingEv, specialistEv],
      },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const drawer = document.body.querySelector('[data-testid="citation-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("权益基本面专家");
    expect(drawer?.textContent).not.toContain("specialist:equity");
    expect(drawer?.textContent).not.toContain("此来源无可安全展示的结构化数值");
    expect(drawer?.textContent).not.toContain("关键冻结数值");

    const reportContainer = drawer?.querySelector('[data-testid="citation-specialist-report"]');
    expect(reportContainer).not.toBeNull();
    expect(reportContainer?.querySelector("h1")?.textContent).toContain("TSLA 权益研究");
    expect(reportContainer?.querySelector("h2")?.textContent).toContain("一、核心结论");
    expect(reportContainer?.querySelector("strong")?.textContent).toContain("盈利承压");
    expect(reportContainer?.textContent).not.toContain("# TSLA");
    expect(reportContainer?.textContent).not.toContain("## 一、核心结论");
    expect(reportContainer?.textContent).not.toContain("**盈利承压**");
    expect(reportContainer?.textContent).not.toContain("ev_ddefe80b");
    expect(reportContainer?.querySelector("script")).toBeNull();
    expect(reportContainer?.querySelector('a[href^="javascript:"]')).toBeNull();

    const pill = reportContainer?.querySelector<HTMLButtonElement>(
      '[data-testid="citation-badge-1"]',
    );
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toBe("[1]");

    // Clicking [1] inside the specialist report inspects the underlying Yahoo quote evidence and allows returning.
    pill?.click();
    await nextTick();
    expect(drawer?.querySelector('[data-testid="citation-source"]')?.textContent).toContain(
      "Yahoo 实时行情",
    );
    expect(drawer?.querySelector('[data-testid="citation-values"]')?.textContent).toContain(
      "412.5",
    );

    const backBtn = drawer?.querySelector<HTMLButtonElement>(
      '[data-testid="citation-back-to-report"]',
    );
    expect(backBtn).not.toBeNull();
    backBtn?.click();
    await nextTick();
    expect(drawer?.querySelector('[data-testid="citation-specialist-report"]')).not.toBeNull();

    // Legacy agent_report without rawPayload.report still renders summary via ResearchMarkdown.
    await wrapper.setProps({
      citation: {
        evidenceId: "ev_legacy01",
        sessionId: "sess_tsla",
        kind: "agent_report",
        source: "specialist:macro",
        title: "宏观策略研究 专项报告",
        asOf: "2026-12-23T09:06:00Z",
        summary: "## 历史宏观摘要\n\n- **利率高位维持**",
        rawPayload: null,
        contentHash: "h_legacy",
        createdAt: "2026-12-23T09:06:00Z",
      },
    });
    await nextTick();
    const legacyReport = drawer?.querySelector('[data-testid="citation-specialist-report"]');
    expect(legacyReport?.querySelector("h2")?.textContent).toContain("历史宏观摘要");
    expect(legacyReport?.querySelector("strong")?.textContent).toContain("利率高位维持");
    expect(legacyReport?.textContent).not.toContain("## 历史宏观摘要");
    expect(legacyReport?.textContent).not.toContain("**利率高位维持**");
    expect(drawer?.textContent).toContain("宏观策略专家");
    expect(drawer?.textContent).not.toContain("此来源无可安全展示的结构化数值");
  });

  it("removes top horizontal sources strip, collapses bottom ReportReferences by default, and localizes source names", async () => {
    expect(localizeEvidenceTitle("longport_financial_report_latest data")).toBe(
      "Longbridge 财务报表",
    );
    expect(localizeEvidenceTitle("longport_financial_report data")).toBe("Longbridge 财务报表");
    expect(localizeEvidenceTitle("longport_filings data")).toBe("Longbridge 监管公告");
    expect(localizeEvidenceTitle("Yahoo Finance Quote: NVDA")).toBe("Yahoo 实时行情 · NVDA");
    expect(localizeEvidenceTitle("Yahoo Finance Profile: NVDA")).toBe("Yahoo 公司概况 · NVDA");
    expect(localizeEvidenceTitle("Yahoo Finance Price History: NVDA")).toBe(
      "Yahoo 历史行情 · NVDA",
    );
    expect(localizeEvidenceTitle("Yahoo Finance Estimates: NVDA")).toBe("Yahoo 盈利预期 · NVDA");
    expect(localizeEvidenceTitle("Yahoo Finance Comps: NVDA")).toBe("Yahoo 同业估值 · NVDA");
    expect(localizeEvidenceTitle("Risk Metrics (NVDA)")).toBe("量化风险回撤模型 · NVDA");
    expect(localizeEvidenceTitle("Technical Indicators (NVDA)")).toBe("技术趋势指标模型 · NVDA");
    expect(localizeSourceName("longport:financial_report")).toBe("Longbridge 财务报表");
    expect(localizeSourceName("yahoo:quote")).toBe("Yahoo 实时行情");

    const frozenEvidence: EvidenceRecord[] = [
      {
        evidenceId: "ev_11111111",
        sessionId: "sess_nvda",
        kind: "data",
        source: "longport:financial_report",
        title: "longport_financial_report_latest data",
        asOf: "2026-12-22T08:00:00Z",
        summary: "FY26 revenue surged YoY.",
        rawPayload: null,
        contentHash: "h1",
        createdAt: "2026-12-22T08:00:00Z",
      },
      {
        evidenceId: "ev_22222222",
        sessionId: "sess_nvda",
        kind: "data",
        source: "yahoo:quote",
        title: "Yahoo Finance Quote: NVDA",
        asOf: "2026-12-22T08:05:00Z",
        summary: "NVDA quote snapshot.",
        rawPayload: null,
        contentHash: "h2",
        createdAt: "2026-12-22T08:05:00Z",
      },
      {
        evidenceId: "ev_33333333",
        sessionId: "sess_nvda",
        kind: "compute",
        source: "quant:risk",
        title: "Risk Metrics (NVDA)",
        asOf: "2026-12-22T08:06:00Z",
        summary: "Annualized volatility 42%.",
        rawPayload: null,
        contentHash: "h3",
        createdAt: "2026-12-22T08:06:00Z",
      },
    ];

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_nvda",
      title: "NVDA 深度投研报告",
      markdown:
        "营收增长强劲 [ev_11111111]，实时行情支撑估值 [ev_22222222]，风险可控 [ev_33333333]。",
      frozenEvidence,
      audit: {
        validCitations: ["ev_11111111", "ev_22222222", "ev_33333333"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-22T09:00:00Z",
    };

    const wrapper = mount(ReportReader, {
      props: { bundle, ticker: "NVDA", agentId: "codex" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    // Top horizontal card strip is removed.
    expect(wrapper.find('[data-testid="top-sources-strip"]').exists()).toBe(false);

    // Toolbar has clickable citation-audit-badge to jump to sources (no duplicate header-sources-link).
    expect(wrapper.find('[data-testid="header-sources-link"]').exists()).toBe(false);
    const citationBadge = wrapper.get('[data-testid="citation-audit-badge"]');
    expect(citationBadge.text()).toContain("3 条引用已匹配");

    // Bottom ReportReferences is collapsed by default.
    const toggle = wrapper.get('[data-testid="sources-section-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('[data-testid="sources-section-content"]').isVisible()).toBe(false);

    // Clicking toolbar citation badge expands bottom references and displays Chinese business names only.
    await citationBadge.trigger("click");
    await nextTick();
    expect(toggle.attributes("aria-expanded")).toBe("true");
    const sourcesContent = wrapper.get('[data-testid="sources-section-content"]');
    expect(sourcesContent.isVisible()).toBe(true);
    expect(sourcesContent.text()).toContain("Longbridge 财务报表");
    expect(sourcesContent.text()).toContain("Yahoo 实时行情 · NVDA");
    expect(sourcesContent.text()).toContain("量化风险回撤模型 · NVDA");
    expect(sourcesContent.text()).not.toContain("longport_financial_report_latest");

    // Standalone ReportReferences inline pill mode remains functional.
    const inlineRefs = mount(ReportReferences, {
      props: {
        ids: ["ev_11111111"],
        sources: [
          {
            n: 1,
            evidenceId: "ev_11111111",
            kind: "data",
            source: "longport:financial_report",
            title: "longport_financial_report_latest data",
            asOf: "2026-12-22T08:00:00Z",
            summary: "FY26 revenue",
          },
        ],
      },
    });
    mountedWrappers.push(inlineRefs);
    expect(inlineRefs.get('[data-testid="overview-reference-1"]').text()).toBe("[1]");
  });

  it("batches high-frequency WS agent.delta events via rAF without waking events watchers or breaking seq dedup", async () => {
    class MockSocket implements BridgeWebSocket {
      static instances: MockSocket[] = [];
      readyState = 1;
      onopen: ((event: unknown) => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onclose: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor(_url: string) {
        MockSocket.instances.push(this);
      }
      send(): void {}
      close(): void {}
      triggerOpen(): void {
        this.onopen?.({});
      }
      triggerEvent(event: WorkbenchEvent): void {
        this.onmessage?.({ data: JSON.stringify({ type: "event", event }) });
      }
    }

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }),
    );

    const client = createBridgeClient({
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/auth/session") return new Response(null, { status: 204 });
        return new Response("{}", { status: 200 });
      }),
      WebSocketImpl: MockSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    await client.connect("sess_perf_1");
    const socket = MockSocket.instances[0];
    socket?.triggerOpen();

    let eventsWatchHits = 0;
    const stopWatch = watch(
      () => client.events.value,
      () => {
        eventsWatchHits += 1;
      },
    );

    const chunkCount = 5000;
    for (let i = 1; i <= chunkCount; i += 1) {
      socket?.triggerEvent({
        seq: i,
        sessionId: "sess_perf_1",
        turnId: "turn_perf_1",
        timestamp: "2026-12-22T10:00:00Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "agent.delta",
        stream: "message",
        text: "a",
      });
    }
    // Duplicate seq should be ignored cleanly.
    socket?.triggerEvent({
      seq: 5000,
      sessionId: "sess_perf_1",
      turnId: "turn_perf_1",
      timestamp: "2026-12-22T10:00:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "DUP",
    });

    expect(client.lastSeq.value).toBe(5000);
    expect(eventsWatchHits).toBe(0);
    expect(rafCallbacks).toHaveLength(1);
    expect(client.liveRawTraces.value.turn_perf_1).toBeUndefined();

    // Flush the single coalesced animation frame.
    rafCallbacks[0]?.(16);
    await nextTick();

    expect(client.liveRawTraces.value.turn_perf_1).toBe("a".repeat(5000));
    expect(client.turnStreams.value.turn_perf_1?.rawTrace).toBe("a".repeat(5000));
    expect(client.rawTrace.value).toBe("a".repeat(5000));
    expect(client.events.value).toHaveLength(5000);

    stopWatch();
    client.disconnect();
  });

  it("cancels pending rAF flush on disconnect() and session switch without leaking stale buffers", async () => {
    class MockSocket implements BridgeWebSocket {
      static instances: MockSocket[] = [];
      readyState = 1;
      onopen: ((event: unknown) => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onclose: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor(_url: string) {
        MockSocket.instances.push(this);
      }
      send(): void {}
      close(): void {}
      triggerOpen(): void {
        this.onopen?.({});
      }
      triggerEvent(event: WorkbenchEvent): void {
        this.onmessage?.({ data: JSON.stringify({ type: "event", event }) });
      }
    }

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    const cancelledIds: number[] = [];
    let nextRafId = 100;

    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        const id = ++nextRafId;
        rafCallbacks.push({ id, cb });
        return id;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => {
        cancelledIds.push(id);
      }),
    );

    const client = createBridgeClient({
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/auth/session") return new Response(null, { status: 204 });
        return new Response("{}", { status: 200 });
      }),
      WebSocketImpl: MockSocket as unknown as WebSocketConstructor,
      autoReconnect: false,
    });

    // 1. Pending rAF flush is cancelled immediately on disconnect().
    await client.connect("sess_cancel_a");
    const socketA = MockSocket.instances[0];
    socketA?.triggerOpen();
    socketA?.triggerEvent({
      seq: 1,
      sessionId: "sess_cancel_a",
      turnId: "turn_a",
      timestamp: "2026-12-22T10:00:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "stale session A output",
    });

    expect(rafCallbacks).toHaveLength(1);
    const firstRaf = rafCallbacks[0];
    expect(firstRaf).toBeDefined();

    client.disconnect();
    expect(cancelledIds).toEqual([firstRaf?.id]);

    // Even if a stale rAF callback fires after disconnect, buffers are not flushed.
    firstRaf?.cb(16);
    await nextTick();
    expect(client.liveRawTraces.value.turn_a).toBeUndefined();

    // 2. Pending rAF flush is cancelled on session switch and never leaks into the new session.
    await client.connect("sess_cancel_a");
    const socketA2 = MockSocket.instances[1];
    socketA2?.triggerOpen();
    socketA2?.triggerEvent({
      seq: 2,
      sessionId: "sess_cancel_a",
      turnId: "turn_a",
      timestamp: "2026-12-22T10:01:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "old buffer before switch",
    });
    expect(rafCallbacks).toHaveLength(2);
    const secondRaf = rafCallbacks[1];

    await client.connect("sess_cancel_b");
    expect(cancelledIds).toEqual([firstRaf?.id, secondRaf?.id]);
    expect(client.liveRawTraces.value).toEqual({});

    // Stale rAF from sess_cancel_a must not pollute sess_cancel_b.
    secondRaf?.cb(32);
    await nextTick();
    expect(client.liveRawTraces.value.turn_a).toBeUndefined();

    const socketB = MockSocket.instances[2];
    socketB?.triggerOpen();
    socketB?.triggerEvent({
      seq: 1,
      sessionId: "sess_cancel_b",
      turnId: "turn_b",
      timestamp: "2026-12-22T10:02:00Z",
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "agent.delta",
      stream: "message",
      text: "clean session B output",
    });
    expect(rafCallbacks).toHaveLength(3);
    rafCallbacks[2]?.cb(48);
    await nextTick();

    expect(client.liveRawTraces.value).toEqual({ turn_b: "clean session B output" });
    expect(client.turnStreams.value.turn_a).toBeUndefined();
    expect(client.turnStreams.value.turn_b?.rawTrace).toBe("clean session B output");

    client.disconnect();
  });

  it("displays sanitized real failure reason in SpecialistActivityCard and falls back only when error is empty", async () => {
    const withRealError = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_risk_timeout",
          agent: "risk",
          label: "风险评估",
          brief: "计算风险回撤",
          status: "failed",
          error: "子专家「风险评估」运行超时（已超过 240 秒上限）。<script>alert(1)</script>",
          seq: 1,
          updatedAt: "2026-12-23T10:00:00Z",
        },
      },
    });
    mountedWrappers.push(withRealError);
    const realText = withRealError.get('[data-testid="specialist-error"]').text();
    expect(realText).toContain("子专家「风险评估」运行超时（已超过 240 秒上限）。");
    expect(realText).not.toContain("专家任务未完成");
    expect(realText).not.toContain("alert(1)");
    expect(withRealError.find('[data-testid="specialist-error"] script').exists()).toBe(false);
    expect(realText.length).toBeLessThanOrEqual(160);

    const withJargonAndLongError = mount(SpecialistActivityCard, {
      props: {
        specialist: {
          subRunId: "sub_jargon",
          agent: "quant",
          label: "量化技术",
          brief: "计算指标",
          status: "failed",
          error: `ACP Agent 调用 MCP Server JSON-RPC 失败：${"错误详情".repeat(50)}`,
          seq: 2,
          updatedAt: "2026-12-23T10:01:00Z",
        },
      },
    });
    mountedWrappers.push(withJargonAndLongError);
    const scrubbedText = withJargonAndLongError.get('[data-testid="specialist-error"]').text();
    expect(scrubbedText).not.toMatch(/\b(ACP|MCP|JSON-RPC|stdio)\b/i);
    expect(scrubbedText).toContain("AI 引擎");
    expect(scrubbedText).toContain("数据源服务");
    expect(scrubbedText.length).toBeLessThanOrEqual(160);

    for (const emptyError of [undefined, "", "   ", "<script>bad()</script>"]) {
      const fallbackCard = mount(SpecialistActivityCard, {
        props: {
          specialist: {
            subRunId: "sub_empty",
            agent: "macro",
            label: "宏观策略",
            brief: "分析利率",
            status: "failed",
            ...(emptyError !== undefined ? { error: emptyError } : {}),
            seq: 3,
            updatedAt: "2026-12-23T10:02:00Z",
          },
        },
      });
      mountedWrappers.push(fallbackCard);
      expect(fallbackCard.get('[data-testid="specialist-error"]').text()).toBe(
        "专家任务未完成，详情见 Trace。",
      );
    }
  });

  it("renders initial RUNNING waiting state without nested card border or duplicate spinners", () => {
    const turn = makeTurn({ status: "RUNNING" });
    const wrapper = mount(DeepResearchProgress, {
      props: {
        turn,
        stream: makeStream({ rawTrace: "" }),
        events: [],
        sessionTurns: [turn],
      },
    });
    mountedWrappers.push(wrapper);

    // Only the header trigger keeps the single spinning loader.
    const toggle = wrapper.get('[data-testid="turn-process-toggle"]');
    expect(toggle.findAll(".animate-spin")).toHaveLength(1);

    const body = wrapper.get('[data-testid="turn-process-body"]');
    expect(body.findAll(".animate-spin")).toHaveLength(0);

    // Active phase indicator uses a pulsing primary dot instead of a spinner.
    const stepper = body.get('[data-testid="timeline-phase-stepper"]');
    expect(stepper.findAll(".animate-spin")).toHaveLength(0);
    expect(stepper.findAll(".animate-pulse.bg-primary")).toHaveLength(1);

    // Single status hint + 3 soft skeleton bars with no nested card border/background.
    expect(body.get('[data-testid="timeline-empty-tools"]').text()).toContain("正在连接 AI 引擎");
    const skeleton = body.get('[data-testid="turn-live-skeleton"]');
    expect(skeleton.classes()).not.toContain("border");
    expect(skeleton.classes()).not.toContain("rounded-lg");
    expect(skeleton.classes()).not.toContain("rounded-xl");
    expect(skeleton.classes()).not.toContain("bg-card");
    expect(skeleton.text()).toBe("");
    expect(skeleton.findAll(".animate-pulse")).toHaveLength(3);
  });

  it("never re-collapses DeepResearchProgress after user manually expands when subsequent tools start and finish", async () => {
    const turn = makeTurn({ status: "RUNNING" });
    const baseEvents: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_1",
        toolName: "macro_series",
        status: "started",
      },
    ];

    const wrapper = mount(DeepResearchProgress, {
      props: {
        turn,
        stream: makeStream({ rawTrace: "## 宏观展望\n正在拉取利率曲线。" }),
        events: baseEvents,
        sessionTurns: [turn],
      },
    });
    mountedWrappers.push(wrapper);

    // Initially open while tool is active.
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);

    // First tool finishes while streaming -> auto-collapses once.
    const afterTool1: WorkbenchEvent[] = [
      ...baseEvents,
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_1",
        toolName: "macro_series",
        status: "succeeded",
      },
    ];
    await wrapper.setProps({ events: afterTool1 });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);

    // User manually clicks to expand the timeline.
    await wrapper.get('[data-testid="turn-process-toggle"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);

    // Subsequent tool call starts and finishes -> must NOT auto-collapse again.
    const tool2Started: WorkbenchEvent[] = [
      ...afterTool1,
      {
        seq: 3,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:03Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "markets",
        status: "started",
      },
    ];
    await wrapper.setProps({ events: tool2Started });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);

    const tool2Finished: WorkbenchEvent[] = [
      ...tool2Started,
      {
        seq: 4,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:04Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "markets",
        status: "succeeded",
      },
    ];
    await wrapper.setProps({ events: tool2Finished });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);

    // Even when turn transitions to COMPLETED, user's manual expand choice is respected.
    await wrapper.setProps({
      turn: makeTurn({ status: "COMPLETED", completedAt: "2026-12-22T10:00:10Z" }),
    });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);
  });

  it("auto-collapses only once across multiple tool rounds when user does not intervene", async () => {
    const turn = makeTurn({ status: "RUNNING" });
    const events1: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_1",
        toolName: "macro_series",
        status: "started",
      },
    ];

    const wrapper = mount(DeepResearchProgress, {
      props: {
        turn,
        stream: makeStream({ rawTrace: "## 宏观展望\n实时输出开始。" }),
        events: events1,
        sessionTurns: [turn],
      },
    });
    mountedWrappers.push(wrapper);
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(true);

    // Round 1 finishes -> auto-collapses.
    const events2: WorkbenchEvent[] = [
      ...events1,
      {
        seq: 2,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_1",
        toolName: "macro_series",
        status: "succeeded",
      },
    ];
    await wrapper.setProps({ events: events2 });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);

    // Round 2 starts and finishes -> stays collapsed stably without flipping open/closed.
    const events3: WorkbenchEvent[] = [
      ...events2,
      {
        seq: 3,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:03Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "prediction_markets",
        status: "started",
      },
    ];
    await wrapper.setProps({ events: events3 });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);

    const events4: WorkbenchEvent[] = [
      ...events3,
      {
        seq: 4,
        sessionId: "sess_stream_1",
        turnId: "turn_stream_1",
        timestamp: "2026-12-22T10:00:04Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_2",
        toolName: "prediction_markets",
        status: "succeeded",
      },
    ];
    await wrapper.setProps({ events: events4 });
    await nextTick();
    expect(wrapper.find('[data-testid="turn-process-body"]').exists()).toBe(false);
  });

  it("renders Chinese labels for macro, markets, prediction_markets, and research tools instead of generic fallback", () => {
    const toolCases: Array<[string, string]> = [
      ["macro_series", "拉取宏观经济与利率时间序列"],
      ["markets", "获取跨市场指数与大类资产快照"],
      ["prediction_markets", "检索预测市场隐含概率"],
      ["yahoo_profile", "获取公司概况与估值快照"],
      ["yahoo_estimates", "获取盈利预期与分析师评级"],
      ["yahoo_news", "检索相关市场新闻资讯"],
      ["yahoo_corporate_actions", "查询分红与拆股公司行动"],
      ["yahoo_comps", "拉取同业可比公司估值"],
      ["yahoo_ownership", "查询机构持股与内部人交易"],
      ["screen", "执行行业财务指标筛选"],
      ["use_skill", "加载专项投研分析框架"],
    ];

    const events: WorkbenchEvent[] = toolCases.map(([toolName], idx) => ({
      seq: idx + 1,
      sessionId: "sess_macro_1",
      turnId: "turn_macro_1",
      timestamp: `2026-12-22T10:00:${String(idx + 1).padStart(2, "0")}Z`,
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      type: "tool.called",
      callId: `call_macro_${idx + 1}`,
      toolName,
      status: "succeeded",
    }));

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
        embedded: true,
      },
    });
    mountedWrappers.push(timeline);

    const text = timeline.text();
    expect(text).not.toContain("执行数据源或计算调用");
    for (const [, expectedLabel] of toolCases) {
      expect(text).toContain(expectedLabel);
    }
  });

  it("TC-TRACE-01: deduplicates trace evidence source chips by localized Chinese label and shows counts", () => {
    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_trace_1",
        turnId: "turn_trace_1",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_11111111",
        kind: "data",
        source: "longport:quote",
        title: "Longport quote",
        asOf: "2026-12-22T10:00:01Z",
      },
      {
        seq: 2,
        sessionId: "sess_trace_1",
        turnId: "turn_trace_1",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_22222222",
        kind: "data",
        source: "longport:depth",
        title: "Longport depth",
        asOf: "2026-12-22T10:00:02Z",
      },
      {
        seq: 3,
        sessionId: "sess_trace_1",
        turnId: "turn_trace_1",
        timestamp: "2026-12-22T10:00:03Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_33333333",
        kind: "data",
        source: "longport:trades",
        title: "Longport trades",
        asOf: "2026-12-22T10:00:03Z",
      },
      {
        seq: 4,
        sessionId: "sess_trace_1",
        turnId: "turn_trace_1",
        timestamp: "2026-12-22T10:00:04Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_44444444",
        kind: "data",
        source: "yahoo:quote",
        title: "Yahoo quote",
        asOf: "2026-12-22T10:00:04Z",
      },
    ];

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
        trace: true,
      },
    });
    mountedWrappers.push(timeline);

    const sourcesStrip = timeline.get('[data-testid="live-evidence-sources"]');
    const chips = sourcesStrip.findAll("button");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.text()).toContain("Longbridge 数据源");
    expect(chips[0]?.text()).toContain("3");
    expect(chips[1]?.text()).toContain("Yahoo 行情");
    expect(chips[1]?.text()).toContain("1");
  });

  it("TC-F3-03: StageTimeline trace mode appends quant_calc metricLabel from correlated evidence.recorded event", () => {
    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_trace_qc",
        turnId: "turn_trace_qc",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_aaaa1111",
        kind: "compute",
        source: "quant:calc",
        title: "Quant calculation",
        asOf: "2026-12-22T10:00:01Z",
        summary: "PE = 25.0",
        rawPayload: { metricLabel: "市盈率 (PE)", result: 25 },
      },
      {
        seq: 2,
        sessionId: "sess_trace_qc",
        turnId: "turn_trace_qc",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_qc_1",
        toolName: "quant_calc",
        source: "quant:calc",
        status: "succeeded",
        durationMs: 18,
        evidenceId: "ev_aaaa1111",
      },
      {
        seq: 3,
        sessionId: "sess_trace_qc",
        turnId: "turn_trace_qc",
        timestamp: "2026-12-22T10:00:03Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_qc_2",
        toolName: "quant_calc",
        source: "quant:calc",
        status: "succeeded",
        durationMs: 12,
        evidenceId: "ev_bbbb2222",
      },
    ];

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
        trace: true,
      },
    });
    mountedWrappers.push(timeline);

    const firstRow = timeline.get('[data-testid="tool-call-item-0"]').text();
    expect(firstRow).toContain("计算核心财务与估值指标 · 市盈率 (PE)");
    expect(firstRow).toContain("quant_calc");
    expect(firstRow).toContain("ev_aaaa1111");
    expect(firstRow).toContain("18 ms");

    const secondRow = timeline.get('[data-testid="tool-call-item-1"]').text();
    expect(secondRow).toContain("计算核心财务与估值指标");
    expect(secondRow).not.toContain("计算核心财务与估值指标 ·");
  });

  it("TC-F3-04: StageTimeline embedded non-trace mode still merges 7 quant_calc calls into a single ×7 group", () => {
    const events: WorkbenchEvent[] = [];
    for (let i = 1; i <= 7; i += 1) {
      const evId = `ev_0000000${i}`;
      events.push({
        seq: i * 2 - 1,
        sessionId: "sess_emb_qc",
        turnId: "turn_emb_qc",
        timestamp: `2026-12-22T10:00:0${i}Z`,
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: evId,
        kind: "compute",
        source: "quant:calc",
        title: `Quant calculation ${i}`,
        asOf: `2026-12-22T10:00:0${i}Z`,
        summary: `Metric ${i}`,
        rawPayload: { metricLabel: "市盈率 (PE)" },
      });
      events.push({
        seq: i * 2,
        sessionId: "sess_emb_qc",
        turnId: "turn_emb_qc",
        timestamp: `2026-12-22T10:00:0${i}Z`,
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: `call_qc_${i}`,
        toolName: "quant_calc",
        source: "quant:calc",
        status: "succeeded",
        durationMs: 10,
        evidenceId: evId,
      });
    }

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
        embedded: true,
      },
    });
    mountedWrappers.push(timeline);

    const rows = timeline.findAll('[data-testid^="tool-call-item-"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text()).toContain("计算核心财务与估值指标");
    expect(rows[0]?.get('[data-testid="tool-call-group-count"]').text()).toBe("×7");
    expect(rows[0]?.text()).not.toContain("市盈率 (PE)");
  });

  it("UI-01: localizes CN/HK fundamentals, announcements, and Fuyao sources & timeline actions into Chinese without leaking raw names", () => {
    expect(localizeSourceName("eastmoney:fundamentals")).toBe("东方财富财务指标");
    expect(localizeSourceName("eastmoney:announcements")).toBe("东方财富公司公告");
    expect(localizeSourceName("cn_hk_fundamentals")).toBe("东方财富财务指标");
    expect(localizeSourceName("cn_hk_announcements")).toBe("东方财富公司公告");
    expect(localizeSourceName("ths_fuyao:get_financial_report")).toBe("同花顺扶摇");
    expect(localizeSourceName("ths_fuyao_search_announcements")).toBe("同花顺扶摇");

    expect(localizeEvidenceTitle("Eastmoney Fundamentals: 600519.SS")).toBe(
      "东方财富财务指标 · 600519.SS",
    );
    expect(localizeEvidenceTitle("Eastmoney Announcements: 0700.HK")).toBe(
      "东方财富公司公告 · 0700.HK",
    );
    expect(localizeEvidenceTitle("cn_hk_fundamentals data gap")).toBe(
      "东方财富财务指标（数据缺口）",
    );
    expect(localizeEvidenceTitle("cn_hk_announcements data")).toBe("东方财富公司公告");
    expect(localizeEvidenceTitle("ths_fuyao_get_financial_report")).toBe("同花顺扶摇");

    const events: WorkbenchEvent[] = [
      {
        seq: 1,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:01Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_cn_fund",
        toolName: "cn_hk_fundamentals",
        source: "eastmoney:fundamentals",
        status: "succeeded",
        evidenceId: "ev_1111aaaa",
      },
      {
        seq: 2,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:02Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_1111aaaa",
        kind: "data",
        source: "eastmoney:fundamentals",
        title: "Eastmoney Fundamentals: 600519.SS",
        asOf: "2026-12-22T10:00:02Z",
      },
      {
        seq: 3,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:03Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_cn_ann",
        toolName: "cn_hk_announcements",
        source: "eastmoney:announcements",
        status: "succeeded",
        evidenceId: "ev_2222bbbb",
      },
      {
        seq: 4,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:04Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_2222bbbb",
        kind: "data",
        source: "eastmoney:announcements",
        title: "Eastmoney Announcements: 0700.HK",
        asOf: "2026-12-22T10:00:04Z",
      },
      {
        seq: 5,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:05Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.called",
        callId: "call_fuyao",
        toolName: "ths_fuyao_get_financial_report",
        source: "ths_fuyao:get_financial_report",
        status: "succeeded",
        evidenceId: "ev_3333cccc",
      },
      {
        seq: 6,
        sessionId: "sess_ui_01",
        turnId: "turn_ui_01",
        timestamp: "2026-12-22T10:00:06Z",
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "evidence.recorded",
        evidenceId: "ev_3333cccc",
        kind: "data",
        source: "ths_fuyao:get_financial_report",
        title: "ths_fuyao_get_financial_report",
        asOf: "2026-12-22T10:00:06Z",
      },
    ];

    const timeline = mount(StageTimeline, {
      props: {
        events,
        sessionStatus: "COMPLETED",
      },
    });
    mountedWrappers.push(timeline);

    const text = timeline.text();
    expect(text).toContain("查询 A/港股核心财务与业绩预告");
    expect(text).toContain("查询 A/港股官方公告");
    expect(text).toContain("同花顺扶摇只读查询");
    expect(text).toContain("东方财富财务指标");
    expect(text).toContain("东方财富公司公告");
    expect(text).toContain("同花顺扶摇");

    expect(text).not.toContain("cn_hk_fundamentals");
    expect(text).not.toContain("cn_hk_announcements");
    expect(text).not.toContain("eastmoney:fundamentals");
    expect(text).not.toContain("eastmoney:announcements");
    expect(text).not.toContain("ths_fuyao_get_financial_report");
    expect(text).not.toContain("ths_fuyao:get_financial_report");
  });

  it("UI-02: renders Fuyao connector card with independent save, URL validation, secret clearing, and zero protocol jargon", async () => {
    const baseDatasources: DatasourceConfig = {
      yahoo: { enabled: true },
      longport: {
        enabled: true,
        configured: true,
        masked: "****",
        transport: "hosted",
      },
      fuyao: {
        enabled: false,
        configured: false,
        masked: "",
        endpointUrl: "https://fuyao.aicubes.cn/mcp/a-share",
        runtime: {
          state: "unconfigured",
          reachable: false,
          tools: [],
          guidance: "尚未配置同花顺扶摇密钥，填写后即可启用。",
        },
      },
    };

    const wrapper = mount(SettingsPage, {
      props: {
        activeTab: "mcp",
        preflight: null,
        datasources: baseDatasources,
      },
    });
    mountedWrappers.push(wrapper);
    await nextTick();

    const fuyaoCard = wrapper.get('[data-testid="datasource-fuyao-section"]');
    expect(fuyaoCard.text()).toContain("同花顺扶摇");
    expect(fuyaoCard.get('[data-testid="fuyao-status-badge"]').text()).toContain("未连接");
    expect(wrapper.find('[data-testid="fuyao-config-drawer"]').exists()).toBe(false);

    // Open collapsible Fuyao config drawer.
    await fuyaoCard.get('[data-testid="toggle-fuyao-config-btn"]').trigger("click");
    await nextTick();

    const fuyaoDrawer = wrapper.get('[data-testid="fuyao-config-drawer"]');
    expect(fuyaoDrawer.get('[data-testid="fuyao-runtime"]').text()).toContain(
      "尚未配置同花顺扶摇密钥",
    );

    // Verify zero protocol jargon in both card and form drawer visible copy.
    const protocolJargonRe = /\b(mcp|acp|json-rpc|x-api-key|streamable\s+http)\b/i;
    expect(fuyaoCard.text()).not.toMatch(protocolJargonRe);
    expect(fuyaoDrawer.text()).not.toMatch(protocolJargonRe);

    const endpointInput = fuyaoDrawer.get<HTMLInputElement>('[data-testid="fuyao-endpoint-input"]');
    const apiKeyInput = fuyaoDrawer.get<HTMLInputElement>('[data-testid="fuyao-api-key-input"]');
    expect(apiKeyInput.attributes("type")).toBe("password");
    expect(endpointInput.element.value).toBe("https://fuyao.aicubes.cn/mcp/a-share");

    // Reject unofficial domain, traversal path, and empty suffix before emitting.
    for (const badUrl of [
      "https://evil.com/mcp/a-share",
      "http://fuyao.aicubes.cn/mcp/a-share",
      "https://fuyao.aicubes.cn/mcp/../secret",
      "https://fuyao.aicubes.cn/mcp/",
    ]) {
      await endpointInput.setValue(badUrl);
      await fuyaoDrawer.get('[data-testid="save-fuyao-btn"]').trigger("click");
      await nextTick();
      const errAlert = fuyaoDrawer.get('[data-testid="fuyao-error-alert"]');
      expect(errAlert.text()).toContain("fuyao.aicubes.cn");
      expect(errAlert.text()).not.toMatch(protocolJargonRe);
    }
    expect(wrapper.emitted("saveDatasources")).toBeUndefined();

    // Submit valid endpoint + API key -> emits ONLY { fuyao: ... } and clears plaintext key.
    await fuyaoDrawer.get('[data-testid="fuyao-enabled-toggle"]').setValue(true);
    await endpointInput.setValue("https://fuyao.aicubes.cn/mcp/v2/a-share");
    await apiKeyInput.setValue("fuyao_secret_key_123");
    await fuyaoDrawer.get('[data-testid="save-fuyao-btn"]').trigger("click");
    await nextTick();

    const emitted = wrapper.emitted("saveDatasources");
    expect(emitted).toHaveLength(1);
    expect(emitted?.[0]?.[0]).toEqual({
      fuyao: {
        enabled: true,
        endpointUrl: "https://fuyao.aicubes.cn/mcp/v2/a-share",
        apiKey: "fuyao_secret_key_123",
      },
    });
    expect(apiKeyInput.element.value).toBe("");
    expect(fuyaoDrawer.find('[data-testid="fuyao-error-alert"]').exists()).toBe(false);

    // Runtime badge & tool count update when connected.
    await wrapper.setProps({
      datasources: {
        ...baseDatasources,
        fuyao: {
          enabled: true,
          configured: true,
          masked: "****",
          endpointUrl: "https://fuyao.aicubes.cn/mcp/v2/a-share",
          runtime: {
            state: "ready",
            reachable: true,
            tools: ["ths_fuyao_a", "ths_fuyao_b", "ths_fuyao_c"],
            guidance: "同花顺扶摇已就绪，可提供 A 股只读财报与公告解读。",
          },
        },
      },
    });
    await nextTick();

    expect(fuyaoCard.get('[data-testid="fuyao-status-badge"]').text()).toContain("已连接");
    expect(fuyaoCard.text()).toContain("3 项只读能力");
    expect(fuyaoDrawer.get('[data-testid="fuyao-runtime"]').text()).toContain("同花顺扶摇已就绪");
    expect(fuyaoCard.text()).not.toMatch(protocolJargonRe);
    expect(fuyaoDrawer.text()).not.toMatch(protocolJargonRe);
  });
});
