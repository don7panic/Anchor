<script setup lang="ts">
import ReportCompareDialog from "@/components/ReportCompareDialog.vue";
import ResearchCommand from "@/components/ResearchCommand.vue";
import ResearchContext, { type TocItem } from "@/components/ResearchContext.vue";
import SaveThesisDialog from "@/components/SaveThesisDialog.vue";
import SettingsPage, {
  type AgentModelState,
  type SettingsTab,
} from "@/components/SettingsPage.vue";
import ThesisLibraryView from "@/components/ThesisLibraryView.vue";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Toaster } from "@/components/ui/sonner";
import { useAppearance } from "@/composables/useAppearance";
import { normalizeSymbol, useWatchlist } from "@/composables/useWatchlist";
import { useOptionalRouter } from "@/router";
import { toast } from "vue-sonner";
import "vue-sonner/style.css";
import ChatComposer, {
  type ChatComposerSubmitPayload,
  type EngineOption,
} from "@/components/ChatComposer.vue";
import CitationDrawer, { type CitationDisplayItem } from "@/components/CitationDrawer.vue";
import ConversationTurn from "@/components/ConversationTurn.vue";
import ModelSelector from "@/components/ModelSelector.vue";
import RawTraceDrawer from "@/components/RawTraceDrawer.vue";
import type { ReportViewTab } from "@/components/ReportReader.vue";
import SidebarNav from "@/components/SidebarNav.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Sheet from "@/components/ui/Sheet.vue";
import {
  LEGACY_TURN_KEY,
  applyTurnConfigEvents,
  useBridgeClient,
} from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { researchReportView } from "@/utils/adapters/research-report";
import {
  type ReportExportMeta,
  buildOfflineReportHtml,
  buildReportMarkdown,
  downloadTextFile,
  sanitizeDisplayText,
  triggerPrintPdf,
} from "@/utils/export-report";
import { formatFixed, formatPercent } from "@/utils/format";
import { modelConfigLabel } from "@/utils/model-label";
import { buildPortfolioCheckupPrompt } from "@/utils/portfolio-checkup";
import {
  buildSuggestedFollowups,
  extractMarkdownHeadings,
  formatHeaderSessionTitle,
  stripLegacyPlainLanguageNote,
} from "@/utils/report-helpers";
import { type ThesisDraft, extractThesisDraftFromReport } from "@/utils/thesis-extractor";
import { buildThesisReviewPrompt } from "@/utils/thesis-review-prompt";
import {
  DEFAULT_RESEARCH_PREFERENCE,
  type ModelCatalog,
  type ModelSelection,
  type ResearchPreference,
} from "@anchor/shared";
import type {
  CitationSource,
  ClarificationAnswerRequest,
  CreateSessionRequest,
  CreateThesisRequest,
  CreateTurnRequest,
  EvidenceRecord,
  MarketQuote,
  ResearchMode,
  SessionStatus,
  SessionTurn,
  SessionTurnStatus,
  ThesisRecord,
  UpdateDatasourcesRequest,
  UpdateThesisRequest,
} from "@anchor/shared";
import {
  Activity,
  Anchor,
  ArrowRightLeft,
  BookMarked,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Download,
  FileCode2,
  ListTree,
  Menu,
  PanelLeftOpen,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Star,
  Terminal,
} from "lucide-vue-next";
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from "vue";

const ACTIVE_SESSION_STORAGE_KEY = "anchor.activeSessionId";

interface QuickExample {
  category: string;
  title: string;
  subtitle: string;
  ticker: string;
  skillId: string;
  prompt: string;
  plainLanguage?: boolean;
}

const QUICK_EXAMPLES: readonly QuickExample[] = [
  {
    category: "公司深度",
    title: "AAPL 深度基本面与 DCF 估值",
    subtitle: "财务拆解 · 估值区间 · 现金流折现",
    ticker: "AAPL",
    skillId: "full-analysis",
    prompt: "对 AAPL 做一次完整基本面与估值分析，协同权益、量化与风险专家核查财报与 DCF 估值区间。",
  },
  {
    category: "财报速览",
    title: "NVDA 公司速览与核心风险",
    subtitle: "业务拆解 · 估值快照 · 风险提示",
    ticker: "NVDA",
    skillId: "company-snapshot",
    prompt: "生成 NVDA 公司速览，梳理核心增长驱动力、当前估值倍数与主要下行风险。",
  },
  {
    category: "新手入门",
    title: "投入 3 万元买英伟达，最坏可能亏多少？",
    subtitle: "大白话解读 · 历史最大回撤 · 风险底线",
    ticker: "NVDA",
    skillId: "risk-assessment",
    plainLanguage: true,
    prompt:
      "如果我现在投入 3 万元人民币买入英伟达 (NVDA)，请结合历史波动与最大回撤帮我算算最坏情况下大概会亏多少钱，有哪些必须警惕的风险？请用通俗大白话讲清楚。",
  },
  {
    category: "新手入门",
    title: "贵州茅台现在贵不贵？普通人值不值得买？",
    subtitle: "大白话解读 · 估值高低 · 买卖参考",
    ticker: "600519.SS",
    skillId: "company-snapshot",
    plainLanguage: true,
    prompt:
      "请用通俗大白话帮我分析贵州茅台 (600519.SS)：现在这个价格算贵还是便宜？公司赚钱能力稳不稳？普通投资者现在值不值得考虑？",
  },
  {
    category: "港股速览",
    title: "腾讯控股 (0700.HK) 业务与估值速览",
    subtitle: "港股龙头 · 估值快照 · 风险提示",
    ticker: "0700.HK",
    skillId: "company-snapshot",
    prompt: "生成腾讯控股 (0700.HK) 公司速览，梳理核心增长驱动力、当前估值倍数与主要下行风险。",
  },
  {
    category: "港股对比",
    title: "阿里巴巴 (9988.HK) 同行相对估值对比",
    subtitle: "电商竞争 · 估值倍数 · 盈利质量",
    ticker: "9988.HK",
    skillId: "relative-valuation",
    prompt: "对阿里巴巴 (9988.HK) 做相对估值对比，分析其与主要电商同行在估值倍数与利润率上的差异。",
  },
];

const bridge = useBridgeClient();
const { router, route } = useOptionalRouter();
let navigationIntent = 0;
const watchlist = useWatchlist(bridge.getMarketQuote);
const commandOpen = ref(false);
const commandMode = ref<"research" | "watchlist">("research");
const historyGrouping = ref<"time" | "symbol">("time");
try {
  if (window.localStorage.getItem("anchor.historyGrouping") === "symbol")
    historyGrouping.value = "symbol";
} catch {
  /* storage unavailable */
}
watch(historyGrouping, (value) => {
  try {
    window.localStorage.setItem("anchor.historyGrouping", value);
  } catch {
    /* storage unavailable */
  }
});
const knownSymbols = computed(() => {
  const symbols = new Map(
    Object.values(watchlist.frozen.value).map((quote) => [
      quote.symbol,
      { symbol: quote.symbol, name: quote.name },
    ]),
  );
  for (const item of watchlist.items.value)
    symbols.set(item.symbol, { symbol: item.symbol, name: item.quote?.name });
  return [...symbols.values()];
});
const activeTicker = computed(() => normalizeSymbol(bridge.activeSession.value?.ticker ?? ""));
watch(
  [bridge.activeSession, bridge.report, bridge.turns],
  ([session, report, turns]) => {
    if (!session) return;
    for (const turn of turns) {
      if (turn.status === "COMPLETED" && turn.report?.sessionId === session.id) {
        watchlist.rememberReport(turn.report, turn.mode === "plan");
      }
    }
    if (!turns.length && report?.sessionId === session.id) watchlist.rememberReport(report);
  },
  { immediate: true },
);
watch(
  [watchlist.symbols, bridge.sessions],
  ([, sessions], _, onCleanup) => {
    if (!sessions.length) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void watchlist.recoverHistory(sessions, bridge.readSessionDetail, controller.signal);
  },
  { immediate: true },
);

const mobileSidebarOpen = ref(false);
const mobileTocOpen = ref(false);
const sidebarCollapsed = ref(false);
const { isDark } = useAppearance();
const settingsViewOpen = ref(false);
const settingsTab = ref<SettingsTab>("acp");
const isSettingsPage = computed(() => (route ? route.name === "settings" : settingsViewOpen.value));
const activeSettingsTab = computed<SettingsTab>(() => {
  if (route?.name === "settings") {
    const t = route.params.tab;
    if (t === "acp" || t === "mcp" || t === "appearance") return t;
  }
  return settingsTab.value;
});

const thesesViewOpen = ref(false);
const localThesisId = ref<string | null>(null);
const isThesesPage = computed(() =>
  route ? route.name === "theses" || route.name === "thesis" : thesesViewOpen.value,
);
const activeThesisId = computed<string | null>(() => {
  if (route) {
    if (route.name === "thesis" && typeof route.params.id === "string" && route.params.id) {
      return route.params.id;
    }
    return null;
  }
  return localThesisId.value;
});

const loadingTheses = ref(false);
const thesisQuotes = ref<Record<string, MarketQuote>>({});
const refreshingThesisQuote = ref(false);
const updatingThesisId = ref<string | null>(null);
const deletingThesisId = ref<string | null>(null);
const reviewingThesisId = ref<string | null>(null);

const saveThesisDialogOpen = ref(false);
const saveThesisDraft = ref<ThesisDraft | null>(null);
const savingThesis = ref(false);
const saveThesisError = ref<string | null>(null);

const activeThesisCount = computed(
  () => bridge.theses.value.filter((item) => item.status === "active").length,
);

const activeThesesBySymbol = computed<Record<string, ThesisRecord>>(() => {
  const result: Record<string, ThesisRecord> = {};
  for (const thesis of bridge.theses.value) {
    if (thesis.status !== "active") continue;
    const symbol = normalizeSymbol(thesis.symbol) ?? thesis.symbol;
    const existing = result[symbol];
    if (!existing || Date.parse(thesis.updatedAt) > Date.parse(existing.updatedAt)) {
      result[symbol] = thesis;
    }
  }
  return result;
});

const thesisQuotesBySymbol = computed<Map<string, MarketQuote>>(() => {
  const map = new Map<string, MarketQuote>();
  for (const [symbol, quote] of Object.entries(watchlist.frozen.value)) {
    map.set(symbol, quote);
  }
  for (const item of watchlist.items.value) {
    if (item.quote) {
      map.set(item.symbol, item.quote);
    }
  }
  for (const [symbol, quote] of Object.entries(thesisQuotes.value)) {
    map.set(symbol, quote);
  }
  return map;
});

const saveThesisAlreadyInWatchlist = computed(() => {
  const symbol = normalizeSymbol(saveThesisDraft.value?.symbol ?? "");
  return symbol !== null && watchlist.symbols.value.includes(symbol);
});
const processDrawerOpen = ref(false);
const processDrawerTurnId = ref<string | null>(null);
const reopenProcessOnCitationClose = ref(false);

const savingDatasources = ref(false);
const datasourceError = ref<string | null>(null);
const preflightError = ref<string | null>(null);

const citationDrawerOpen = ref(false);
const selectedCitation = ref<CitationDisplayItem | null>(null);

interface HomeComposerExposed {
  focus: () => void;
}

const homeComposerRef = ref<HomeComposerExposed | null>(null);
const followupComposerRef = ref<HomeComposerExposed | null>(null);
const conversationScrollRef = ref<HTMLElement | null>(null);

const researchPrompt = ref("");
const researchTicker = ref("");
const researchPlainLanguage = ref(false);
const selectedAgentId = ref("codex");
const previewAgentId = ref("codex");
watch(selectedAgentId, (next) => {
  previewAgentId.value = next;
});
const agentModels = reactive<Record<"codex" | "agy", AgentModelState>>({
  codex: {
    catalog: null,
    modelId: DEFAULT_RESEARCH_PREFERENCE.modelId,
    effortId: DEFAULT_RESEARCH_PREFERENCE.effortId,
    busy: false,
    error: "",
  },
  agy: {
    catalog: null,
    modelId: undefined,
    effortId: undefined,
    busy: false,
    error: "",
  },
});
const activeAgentKey = computed<"codex" | "agy">(() =>
  selectedAgentId.value === "agy" ? "agy" : "codex",
);
const previewAgentKey = computed<"codex" | "agy">(() =>
  previewAgentId.value === "agy" ? "agy" : "codex",
);
watch(previewAgentKey, (next) => {
  if (supportsCatalog(next)) {
    if (agentModels[next].catalog === null && !agentModels[next].busy) {
      void refreshCatalogFor(next);
    }
  } else if (
    agentModels[next].catalog === null &&
    !agentModels[next].busy &&
    selectedAgentId.value !== previewAgentId.value
  ) {
    selectedAgentId.value = previewAgentId.value;
  }
});
const hasPreviewCatalog = computed(
  () =>
    supportsCatalog(previewAgentKey.value) ||
    agentModels[previewAgentKey.value].catalog !== null ||
    agentModels[previewAgentKey.value].busy,
);
const modelId = computed<string | undefined>({
  get: () => agentModels[activeAgentKey.value].modelId,
  set: (v) => {
    agentModels[activeAgentKey.value].modelId = v;
  },
});
const effortId = computed<string | undefined>({
  get: () => agentModels[activeAgentKey.value].effortId,
  set: (v) => {
    agentModels[activeAgentKey.value].effortId = v;
  },
});
const catalog = computed(() => agentModels[activeAgentKey.value].catalog);
const catalogError = computed({
  get: () => agentModels[activeAgentKey.value].error,
  set: (v) => {
    agentModels[activeAgentKey.value].error = v;
  },
});
const catalogBusy = computed(() => agentModels[activeAgentKey.value].busy);
const preferenceLoaded = ref(false);
const choices = (item: ModelCatalog["model"] | undefined) =>
  item?.options.flatMap((o) => ("options" in o ? o.options : [o])) ?? [];
const validModel = computed(
  () =>
    !!catalog.value &&
    choices(catalog.value.model).filter((o) => o.value === modelId.value).length === 1,
);
const validEffort = computed(() =>
  catalog.value?.effort
    ? choices(catalog.value.effort).filter((o) => o.value === effortId.value).length === 1
    : effortId.value === undefined,
);
const requiresCatalog = computed(
  () =>
    selectedAgentId.value === "codex" &&
    bridge.preflight.value?.agents.some((a) => a.id === "codex" && a.command === "codex-acp"),
);
const hasActiveCatalog = computed(
  () => supportsCatalog(activeAgentKey.value) || catalog.value !== null || catalogBusy.value,
);
const selectionReady = computed(
  () =>
    preferenceLoaded.value &&
    agentOptions.value.some((a) => a.id === selectedAgentId.value && a.available) &&
    (!requiresCatalog.value || (!catalogBusy.value && validModel.value && validEffort.value)),
);
const catalogRequests: Record<"codex" | "agy", number> = { codex: 0, agy: 0 };
const catalogRefreshes: Record<"codex" | "agy", Promise<void> | null> = {
  codex: null,
  agy: null,
};
const catalogProbedModel: Record<"codex" | "agy", string | undefined> = {
  codex: undefined,
  agy: undefined,
};
const CATALOG_PROBE_TIMEOUT_MS = 12_000;

async function probeCatalogWithTimeout(
  model: string | undefined,
  agentId: "codex" | "agy",
  forceRefresh = false,
): Promise<ModelCatalog> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      bridge.probeCatalog(model, agentId, forceRefresh ? true : undefined),
      new Promise<ModelCatalog>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`模型目录探测超时（${CATALOG_PROBE_TIMEOUT_MS / 1000} 秒）`)),
          CATALOG_PROBE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}
const preferenceError = ref("");
let preferenceQueue = Promise.resolve();
let savedPreference = "";
let preferenceRevision = 0;
function supportsCatalog(agentId: "codex" | "agy"): boolean {
  const agent = bridge.preflight.value?.agents.find((a) => a.id === agentId);
  if (!agent || !agent.available || agent.enabled === false) return false;
  if (agentId === "codex") return agent.command === "codex-acp";
  return true;
}
async function refreshCatalogFor(target: "codex" | "agy", explicit = false): Promise<void> {
  if (!explicit && agentModels[target].catalog !== null && supportsCatalog(target)) {
    return;
  }
  if (catalogRefreshes[target]) {
    await catalogRefreshes[target];
    if (explicit && agentModels[target].modelId !== catalogProbedModel[target]) {
      await refreshCatalogFor(target, true);
    }
    return;
  }
  const refresh = refreshCatalogForInternal(target, explicit);
  catalogRefreshes[target] = refresh;
  try {
    await refresh;
  } finally {
    if (catalogRefreshes[target] === refresh) catalogRefreshes[target] = null;
  }
}

async function refreshCatalogForInternal(
  target: "codex" | "agy",
  explicit: boolean,
): Promise<void> {
  const token = ++catalogRequests[target];
  const state = agentModels[target];
  state.error = "";
  if (!supportsCatalog(target)) {
    state.catalog = null;
    state.busy = false;
    return;
  }
  if (!explicit && state.catalog !== null) {
    state.busy = false;
    return;
  }
  const requestedModel = state.modelId;
  catalogProbedModel[target] = requestedModel;
  state.busy = true;
  try {
    let initial: ModelCatalog;
    try {
      initial = await probeCatalogWithTimeout(requestedModel, target, explicit);
    } catch (error) {
      if (requestedModel === undefined || token !== catalogRequests[target]) {
        throw error;
      }
      catalogProbedModel[target] = undefined;
      initial = await probeCatalogWithTimeout(undefined, target, explicit);
    }
    if (token !== catalogRequests[target]) return;
    state.catalog = initial;
    if (target === "agy" && !state.modelId) {
      state.modelId = initial.model.currentValue;
      state.effortId = initial.effort?.currentValue;
    }
    const modelExists =
      choices(initial.model).filter((o) => o.value === state.modelId).length === 1;
    if (!modelExists) {
      if (target === "agy") {
        state.modelId = initial.model.currentValue;
      } else {
        state.error = "所选模型不可用，请重新选择";
        return;
      }
    }
    if (
      initial.model.currentValue !== state.modelId &&
      state.modelId &&
      modelExists &&
      !initial.effort
    ) {
      catalogProbedModel[target] = state.modelId;
      const updated = await probeCatalogWithTimeout(state.modelId, target, explicit);
      if (token !== catalogRequests[target]) return;
      state.catalog = updated;
    }
    if (token !== catalogRequests[target]) return;
    if (!state.catalog?.effort) {
      state.effortId = undefined;
    } else if (
      choices(state.catalog.effort).filter((o) => o.value === state.effortId).length !== 1
    ) {
      if (target === "agy" || explicit) {
        state.effortId = state.catalog.effort.currentValue;
      } else {
        state.error = "所选推理强度不可用，请重新选择";
      }
    }
  } catch {
    if (token === catalogRequests[target]) {
      state.error =
        target === "agy"
          ? "无法拉取 Antigravity 模型目录，请确认本机 Bridge 已重启并已登录 agy，再点击刷新"
          : "模型选项获取失败，请重试";
    }
  } finally {
    if (token === catalogRequests[target]) state.busy = false;
  }
}
async function refreshCatalog(): Promise<void> {
  await refreshCatalogFor(activeAgentKey.value, true);
}
function handleSelectAgentModel(agentId: "codex" | "agy", nextModel: string): void {
  agentModels[agentId].modelId = nextModel;
  void refreshCatalogFor(agentId, true);
}
function handleSelectAgentEffort(agentId: "codex" | "agy", nextEffort: string): void {
  agentModels[agentId].effortId = nextEffort;
  agentModels[agentId].error = "";
}
function handleCommitComposerModel(agentId: "codex" | "agy", nextModel: string): void {
  selectedAgentId.value = agentId;
  handleSelectAgentModel(agentId, nextModel);
}
function handleCommitComposerEffort(agentId: "codex" | "agy", nextEffort: string): void {
  selectedAgentId.value = agentId;
  handleSelectAgentEffort(agentId, nextEffort);
}
function currentSelection(): ModelSelection {
  if (requiresCatalog.value) return { modelId: modelId.value, effortId: effortId.value };
  if (catalog.value && modelId.value) {
    return {
      modelId: modelId.value,
      ...(effortId.value !== undefined ? { effortId: effortId.value } : {}),
    };
  }
  return {};
}
async function savePreference(): Promise<void> {
  if (!selectionReady.value) throw new Error("请选择可用的研究引擎、模型和推理强度");
  const preference = {
    agentId: selectedAgentId.value as ResearchPreference["agentId"],
    ...currentSelection(),
  };
  const key = JSON.stringify(preference);
  const revision = ++preferenceRevision;
  // Serialize writes: a slow earlier request cannot persist over a later choice.
  const pending = preferenceQueue.then(async () => {
    if (key !== savedPreference) {
      await bridge.setPreference(preference);
      savedPreference = key;
    }
  });
  preferenceQueue = pending.catch(() => {});
  try {
    await pending;
    if (revision === preferenceRevision) preferenceError.value = "";
  } catch (error) {
    if (revision === preferenceRevision) preferenceError.value = "偏好保存失败，请重试";
    throw error;
  }
}
async function toggleEngine(id: string, enabled: boolean): Promise<void> {
  try {
    await bridge.setEngineEnabled(id, enabled);
    preflightError.value = null;
    if (enabled && (id === "codex" || id === "agy")) {
      void refreshCatalogFor(id, false);
    }
  } catch (error) {
    preflightError.value = error instanceof Error ? error.message : "引擎设置失败";
  }
}
const selectedSkillId = ref<string | null>(null);
const selectedMode = ref<ResearchMode>("auto");
const formError = ref<string | null>(null);
const submittingSession = ref(false);

const followupPrompt = ref("");
const followupSkillId = ref<string | null>(null);
const followupMode = ref<ResearchMode>("auto");
const turnError = ref<string | null>(null);
const submittingTurn = ref(false);
const submittingClarification = ref(false);
const clarificationError = ref<string | null>(null);

const lastCreatedPrompt = ref("");
const lastCreatedMode = ref<ResearchMode>("auto");
const lastCreatedSkillId = ref<string | null>(null);

const resumeAgentId = ref("codex");
const resumingSession = ref(false);
const cancellingSession = ref(false);
const compareOpen = ref(false);
const compareSymbol = ref("");
const compareSessions = computed(() =>
  bridge.sessions.value.filter(
    (s) => normalizeSymbol(s.ticker ?? "") === normalizeSymbol(compareSymbol.value),
  ),
);
function openCompare(symbol: string): void {
  compareSymbol.value = symbol;
  compareOpen.value = true;
}

const agentOptions = computed<EngineOption[]>(() => {
  const preflightAgents = bridge.preflight.value?.agents;
  if (preflightAgents && preflightAgents.length > 0) {
    return preflightAgents
      .filter((a) => a.enabled !== false)
      .map((agent) => ({
        id: agent.id,
        label: agent.name ?? agent.id,
        available: agent.available,
      }));
  }
  return [{ id: "codex", label: "Codex", available: false }];
});

const availableAgentCount = computed(
  () =>
    bridge.preflight.value?.agents.filter((agent) => agent.available && agent.enabled !== false)
      .length ?? 0,
);

const envStatus = computed<{ tone: "ok" | "warn" | "error"; label: string }>(() => {
  if (bridge.connectionError.value) {
    return { tone: "error", label: "本地连接异常" };
  }
  if (!bridge.preflight.value) {
    return {
      tone: preflightError.value ? "error" : "warn",
      label: preflightError.value ? "环境检测异常" : "正在检测引擎",
    };
  }
  if (availableAgentCount.value === 0) {
    return { tone: "error", label: "无可用 AI 引擎" };
  }
  return { tone: "ok", label: `引擎就绪 (${availableAgentCount.value})` };
});

const showLightEngineHint = computed(() => {
  if (bridge.connectionError.value) {
    return false;
  }
  if (preflightError.value) {
    return true;
  }
  if (bridge.preflight.value && availableAgentCount.value === 0) {
    return false;
  }
  return false;
});

const alternateAgentId = computed(() => {
  const current = bridge.activeSession.value?.preferredAgent ?? selectedAgentId.value;
  const other = agentOptions.value.find((item) => item.id !== current && item.available);
  if (other) {
    return other.id;
  }
  return agentOptions.value.find((item) => item.available)?.id ?? "";
});

const canResumeActiveSession = computed(() => {
  if (!bridge.activeSession.value) {
    return false;
  }
  const status = bridge.sessionStatus.value;
  return status === "PAUSED_QUOTA" || status === "INTERRUPTED" || status === "FAILED";
});

const processEvidenceCount = computed(() => {
  const ids = new Set<string>();
  for (const item of bridge.evidence.value) {
    ids.add(item.evidenceId);
  }
  if (bridge.report.value) {
    for (const item of bridge.report.value.frozenEvidence) {
      ids.add(item.evidenceId);
    }
  }
  for (const turn of bridge.turns.value) {
    if (turn.report) {
      for (const item of turn.report.frozenEvidence) {
        ids.add(item.evidenceId);
      }
    }
  }
  return ids.size;
});

function toTurnStatus(status: SessionStatus): SessionTurnStatus {
  switch (status) {
    case "AWAITING_CLARIFICATION":
    case "COMPLETED":
    case "PAUSED_QUOTA":
    case "INTERRUPTED":
    case "FAILED":
      return status;
    default:
      return "RUNNING";
  }
}

const displayTurns = computed<SessionTurn[]>(() => {
  const session = bridge.activeSession.value;
  if (!session) {
    return [];
  }
  if (bridge.turns.value.length > 0) {
    return bridge.turns.value;
  }
  const fallbackTurnId =
    bridge.events.value.find((ev) => ev.turnId !== undefined)?.turnId ?? LEGACY_TURN_KEY;
  return [
    applyTurnConfigEvents(
      {
        id: fallbackTurnId,
        sessionId: session.id,
        turnIndex: 1,
        prompt: lastCreatedPrompt.value || session.title,
        mode: lastCreatedMode.value,
        agentId: session.preferredAgent,
        skillId: lastCreatedSkillId.value,
        status: toTurnStatus(bridge.sessionStatus.value),
        report: bridge.report.value,
        createdAt: session.createdAt,
        completedAt: bridge.sessionStatus.value === "COMPLETED" ? session.updatedAt : null,
      },
      bridge.events.value,
    ),
  ];
});

const latestCompletedTurn = computed(() =>
  [...displayTurns.value].reverse().find((turn) => turn.status === "COMPLETED" && turn.report),
);

const headerCopied = ref(false);
let headerCopyTimer: ReturnType<typeof setTimeout> | undefined;
const headerExportMenuOpen = ref(false);
const headerExportMenuRef = ref<HTMLElement | null>(null);
const headerExportMenuBtnRef = ref<HTMLButtonElement | null>(null);
const printingReport = ref(false);

function closeHeaderExportMenu(restoreFocus = false): void {
  if (!headerExportMenuOpen.value) return;
  headerExportMenuOpen.value = false;
  if (restoreFocus) {
    void nextTick(() => headerExportMenuBtnRef.value?.focus());
  }
}

function toggleHeaderExportMenu(): void {
  headerExportMenuOpen.value = !headerExportMenuOpen.value;
}

function onHeaderDocumentPointerDown(event: Event): void {
  if (!headerExportMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && headerExportMenuRef.value?.contains(target)) return;
  closeHeaderExportMenu(false);
}

function onHeaderDocumentKeydown(event: KeyboardEvent): void {
  if (!headerExportMenuOpen.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeHeaderExportMenu(true);
  }
}

watch(headerExportMenuOpen, (open) => {
  if (typeof document === "undefined") return;
  if (open) {
    document.addEventListener("pointerdown", onHeaderDocumentPointerDown);
    document.addEventListener("keydown", onHeaderDocumentKeydown);
  } else {
    document.removeEventListener("pointerdown", onHeaderDocumentPointerDown);
    document.removeEventListener("keydown", onHeaderDocumentKeydown);
  }
});

watch(
  () => bridge.activeSession.value?.id ?? null,
  () => {
    mobileTocOpen.value = false;
    closeHeaderExportMenu(false);
    headerCopied.value = false;
    if (headerCopyTimer) {
      clearTimeout(headerCopyTimer);
      headerCopyTimer = undefined;
    }
  },
);

watch([isSettingsPage, () => latestCompletedTurn.value?.id ?? null], () => {
  closeHeaderExportMenu(false);
});

function buildHeaderExportMeta(turn: SessionTurn): ReportExportMeta {
  const rawTitle = turn.report?.title ?? "Anchor 金融研究报告";
  const title =
    stripLegacyPlainLanguageNote(sanitizeDisplayText(rawTitle)) || "Anchor 金融研究报告";
  const ticker = bridge.activeSession.value?.ticker ?? null;
  return {
    title,
    ...(ticker !== null ? { ticker } : {}),
    ...(turn.report?.sessionId !== undefined ? { sessionId: turn.report.sessionId } : {}),
    ...(turn.agentId ? { agentId: turn.agentId } : {}),
    ...(turn.report?.generatedAt !== undefined ? { generatedAt: turn.report.generatedAt } : {}),
  };
}

function headerExportBaseName(): string {
  const rawTicker = bridge.activeSession.value?.ticker;
  const safeTicker = rawTicker ? sanitizeDisplayText(rawTicker) : "";
  return safeTicker ? `anchor-${safeTicker.toLowerCase()}` : "anchor-report";
}

async function handleHeaderCopyMarkdown(): Promise<void> {
  const turn = latestCompletedTurn.value;
  if (!turn?.report) return;
  const md = buildReportMarkdown(turn.report, buildHeaderExportMeta(turn));
  try {
    await navigator.clipboard.writeText(md);
    headerCopied.value = true;
    toast.success("已复制研报 Markdown 到剪贴板");
    if (headerCopyTimer) clearTimeout(headerCopyTimer);
    headerCopyTimer = setTimeout(() => {
      headerCopied.value = false;
      headerCopyTimer = undefined;
    }, 2000);
  } catch {
    toast.error("复制失败，请使用导出 Markdown 按钮");
  }
}

function handleHeaderExportHtml(): void {
  const turn = latestCompletedTurn.value;
  if (!turn?.report) return;
  closeHeaderExportMenu(false);
  const html = buildOfflineReportHtml(turn.report, buildHeaderExportMeta(turn));
  downloadTextFile(`${headerExportBaseName()}.html`, html, "text/html;charset=utf-8");
}

function handleHeaderExportMarkdown(): void {
  const turn = latestCompletedTurn.value;
  if (!turn?.report) return;
  closeHeaderExportMenu(false);
  const md = buildReportMarkdown(turn.report, buildHeaderExportMeta(turn));
  downloadTextFile(`${headerExportBaseName()}.md`, md, "text/markdown;charset=utf-8");
}

async function handleHeaderExportPdf(): Promise<void> {
  if (!latestCompletedTurn.value?.report) return;
  closeHeaderExportMenu(false);
  printingReport.value = true;
  await nextTick();
  try {
    triggerPrintPdf();
  } finally {
    printingReport.value = false;
  }
}

const suggestedFollowups = computed<string[]>(() => {
  const turn = latestCompletedTurn.value;
  if (
    !turn?.report ||
    bridge.sessionStatus.value === "RUNNING" ||
    bridge.sessionStatus.value === "AWAITING_CLARIFICATION" ||
    turn.mode === "plan"
  ) {
    return [];
  }
  const hasDataGap = turn.report.frozenEvidence.some((ev) => ev.kind === "data_gap");
  return buildSuggestedFollowups({
    ticker: bridge.activeSession.value?.ticker ?? null,
    skillId: turn.skillId ?? null,
    hasDataGap,
  });
});

const activeReportView = computed(() => {
  const turn = latestCompletedTurn.value;
  if (!turn?.report) return null;
  return researchReportView(turn.report, {
    plan: turn.mode === "plan",
    ticker: bridge.activeSession.value?.ticker ?? null,
    portfolio: turn.skillId === "portfolio-review",
  });
});

const HOME_PULSE_DEFAULTS = [
  { symbol: "NVDA", name: "英伟达" },
  { symbol: "AAPL", name: "苹果" },
  { symbol: "TSLA", name: "特斯拉" },
  { symbol: "0700.HK", name: "腾讯控股" },
  { symbol: "SPY", name: "标普500" },
] as const;

const activePositionHighlight = computed(() => {
  const ticker = activeTicker.value;
  const positions = bridge.portfolio.value?.positions;
  if (!ticker || !positions?.length) return null;
  const normalized = normalizeSymbol(ticker);
  const match = positions.find((p) => normalizeSymbol(p.symbol) === normalized);
  if (!match) return null;
  return {
    symbol: match.symbol,
    quantity: match.quantity,
    costPrice: match.costPrice ?? null,
    marketValue: match.marketValue ?? null,
    currency: match.currency,
    pnlPct: match.pnlPct ?? null,
    weightPct: match.weightPct ?? null,
  };
});

const homePulseItems = computed(() => {
  const heldPositions = bridge.portfolio.value?.positions ?? [];
  if (heldPositions.length > 0) {
    return heldPositions.slice(0, 6).map((p) => ({
      symbol: p.symbol,
      name: p.name ?? p.symbol,
      price: p.lastPrice ?? p.costPrice ?? null,
      changePercent: p.pnlPct ?? null,
      currency: p.currency,
      isHeld: true,
    }));
  }
  if (watchlist.items.value.length > 0) {
    return watchlist.items.value.slice(0, 6).map((w) => ({
      symbol: w.symbol,
      name: w.quote?.name ?? w.symbol,
      price: w.quote?.price ?? null,
      changePercent: w.quote?.changePercent ?? null,
      currency: w.quote?.currency ?? null,
      isHeld: false,
    }));
  }
  return HOME_PULSE_DEFAULTS.map((d) => ({
    symbol: d.symbol,
    name: d.name,
    price: null as number | null,
    changePercent: null as number | null,
    currency: null as string | null,
    isHeld: false,
  }));
});

const activeReportTabs = reactive<Record<string, ReportViewTab>>({});

watch(
  () => bridge.activeSession.value?.id ?? null,
  () => {
    for (const key of Object.keys(activeReportTabs)) {
      delete activeReportTabs[key];
    }
  },
);

function handleReportTabChange(payload: { turnId: string; tab: ReportViewTab }): void {
  activeReportTabs[payload.turnId] = payload.tab;
}

const activeLatestReportTab = computed<ReportViewTab>(() => {
  const turn = latestCompletedTurn.value;
  if (!turn) return "report";
  const recorded = activeReportTabs[turn.id];
  if (recorded) return recorded;
  return activeReportView.value?.structured ? "overview" : "report";
});

const reportToc = computed<TocItem[]>(() => {
  const turn = latestCompletedTurn.value;
  if (!turn?.report) return [];
  const items: TocItem[] = [];
  const view = activeReportView.value;
  if (!view) return [];
  if (view.structured && activeLatestReportTab.value === "overview") {
    if (view.hasVerdict)
      items.push({
        id: "section-verdict",
        label: "投委会结论",
        level: 2,
        selector: "#section-verdict",
      });
    if (view.markets.length)
      items.push({
        id: "section-market",
        label: "行情与走势",
        level: 2,
        selector: "#section-market",
      });
    if (view.hasAnalysts)
      items.push({
        id: "section-analysts",
        label: "四维分析",
        level: 2,
        selector: "#section-analysts",
      });
    if (view.hasDebate)
      items.push({
        id: "section-debate",
        label: "多空论证",
        level: 2,
        selector: "#section-debate",
      });
    if (view.hasRisk)
      items.push({
        id: "section-risk",
        label: "风控与执行",
        level: 2,
        selector: "#section-risk",
      });
  } else if (view.structured && activeLatestReportTab.value === "report") {
    for (const heading of extractMarkdownHeadings(turn.report.markdown)
      .filter((h) => h.level === 2)
      .slice(0, 20)) {
      items.push({ id: heading.id, label: heading.text, level: heading.level });
    }
  } else {
    items.push({
      id: "section-summary",
      label: "核心速览",
      level: 2,
      selector: "#section-summary",
    });
    if (view.markets.length)
      items.push({
        id: "section-market",
        label: "行情与走势",
        level: 2,
        selector: "#section-market",
      });
    for (const heading of extractMarkdownHeadings(turn.report.markdown)
      .filter((h) => h.level === 2)
      .slice(0, 20)) {
      items.push({ id: heading.id, label: heading.text, level: heading.level });
    }
  }
  items.push({
    id: "section-sources",
    label: "参考来源与证据",
    level: 2,
    selector: "#section-sources",
  });
  return items;
});

const activeTocId = ref<string | null>(null);
let tocScrollRaf = 0;

function resolveTocElement(container: HTMLElement, item: TocItem): HTMLElement | null {
  const latestId = latestCompletedTurn.value?.id;
  const scope =
    (latestId ? container.querySelector<HTMLElement>(`[data-turn-id="${latestId}"]`) : null) ??
    container;
  if (item.selector) {
    return (
      scope.querySelector<HTMLElement>(item.selector) ??
      (scope !== container ? container.querySelector<HTMLElement>(item.selector) : null)
    );
  }
  const findHeading = (root: HTMLElement): HTMLElement | null => {
    const headings = Array.from(
      root.querySelectorAll<HTMLElement>("article h1, article h2, article h3"),
    );
    const exact = item.label.trim();
    const exactMatch = headings.find((el) => (el.textContent ?? "").trim() === exact);
    if (exactMatch) return exactMatch;
    const needle = exact.slice(0, 10).trim();
    return headings.find((el) => (el.textContent ?? "").includes(needle)) ?? null;
  };
  return findHeading(scope) ?? (scope !== container ? findHeading(container) : null);
}

function updateActiveTocFromScroll(): void {
  const container = conversationScrollRef.value;
  const items = reportToc.value;
  if (!container || items.length === 0) {
    activeTocId.value = null;
    return;
  }
  if (
    container.scrollHeight > container.clientHeight &&
    container.scrollTop + container.clientHeight >= container.scrollHeight - 24
  ) {
    activeTocId.value = items[items.length - 1]?.id ?? null;
    return;
  }
  const offset = Math.max(140, Math.min(260, Math.round(container.clientHeight * 0.28)));
  const threshold = container.getBoundingClientRect().top + offset;
  let current: string | null = items[0]?.id ?? null;
  for (const item of items) {
    const el = resolveTocElement(container, item);
    if (!el) continue;
    if (el.getBoundingClientRect().top <= threshold) {
      current = item.id;
    }
  }
  activeTocId.value = current;
}

function handleConversationScroll(): void {
  if (tocScrollRaf) return;
  tocScrollRaf = window.requestAnimationFrame(() => {
    tocScrollRaf = 0;
    updateActiveTocFromScroll();
  });
}

watch(
  reportToc,
  (items) => {
    activeTocId.value = items[0]?.id ?? null;
    void nextTick(() => updateActiveTocFromScroll());
  },
  { immediate: true },
);

function jumpToTocItem(item: TocItem): void {
  activeTocId.value = item.id;
  const container = conversationScrollRef.value;
  if (!container) return;
  const target = resolveTocElement(container, item);
  target?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function handleMobileTocJump(item: TocItem): void {
  mobileTocOpen.value = false;
  void nextTick(() => window.requestAnimationFrame(() => jumpToTocItem(item)));
}

function applySuggestedFollowup(prompt: string): void {
  followupPrompt.value = prompt;
  void nextTick(() => followupComposerRef.value?.focus());
}

const isReportView = computed(
  () =>
    bridge.activeSession.value !== null &&
    (bridge.report.value !== null || bridge.sessionStatus.value === "COMPLETED"),
);

const drawerTurn = computed(() =>
  displayTurns.value.find((turn) => turn.id === processDrawerTurnId.value),
);
const drawerProgress = computed(() =>
  drawerTurn.value ? turnProgress(drawerTurn.value, bridge.events.value, displayTurns.value) : null,
);

const drawerEvents = computed(() =>
  processDrawerTurnId.value === null ? bridge.events.value : (drawerProgress.value?.events ?? []),
);
const drawerOutput = computed(() =>
  drawerEvents.value
    .map((event) => (event.type === "agent.delta" && event.stream !== "thought" ? event.text : ""))
    .join(""),
);
const drawerThought = computed(() =>
  drawerEvents.value
    .map((event) => (event.type === "agent.delta" && event.stream === "thought" ? event.text : ""))
    .join(""),
);

const drawerError = computed(() => {
  if (processDrawerTurnId.value === null) return bridge.runError.value;
  const lastResult = [...drawerEvents.value]
    .reverse()
    .find((event) => event.type === "run.failed" || event.type === "run.completed");
  if (lastResult?.type !== "run.failed") return null;
  return {
    errorCode: lastResult.errorCode,
    message: lastResult.message,
    timestamp: lastResult.timestamp,
    ...(lastResult.guidance !== undefined ? { guidance: lastResult.guidance } : {}),
  };
});

const drawerSessionStatus = computed<SessionStatus>(() =>
  processDrawerTurnId.value === null
    ? bridge.sessionStatus.value
    : (drawerTurn.value?.status ?? "IDLE"),
);

watch(
  alternateAgentId,
  (next) => {
    resumeAgentId.value = next;
  },
  { immediate: true },
);

watch(
  () => bridge.preflight.value,
  (next) => {
    if (!next || next.agents.length === 0) {
      return;
    }
    if (!preferenceLoaded.value) {
      const pref = next.preference ?? DEFAULT_RESEARCH_PREFERENCE;
      selectedAgentId.value = pref.agentId;
      if (pref.agentId === "codex") {
        agentModels.codex.modelId = pref.modelId;
        agentModels.codex.effortId = pref.effortId;
      } else {
        agentModels.agy.modelId = pref.modelId;
        agentModels.agy.effortId = pref.effortId;
      }
      savedPreference = JSON.stringify({
        agentId: pref.agentId,
        modelId: pref.modelId,
        effortId: pref.effortId,
      });
      preferenceLoaded.value = true;
    }
  },
);

watch(
  [isSettingsPage, activeSettingsTab, () => bridge.preflight.value],
  ([inSettings, tab]) => {
    if (!inSettings || tab !== "acp") return;
    for (const key of ["codex", "agy"] as const) {
      if (supportsCatalog(key) && !agentModels[key].catalog && !agentModels[key].busy) {
        void refreshCatalogFor(key, false);
      }
    }
  },
  { flush: "post" },
);

if (route) {
  watch(
    () => route.fullPath,
    () => {
      if (route.name === "session") {
        thesesViewOpen.value = false;
        const paramId = typeof route.params.id === "string" ? route.params.id : "";
        if (paramId && paramId !== bridge.activeSession.value?.id) {
          void selectSession(paramId, false);
        }
      } else if (route.name === "home" && bridge.activeSession.value) {
        goHome(false);
      } else if (route.name === "theses" || route.name === "thesis") {
        mobileSidebarOpen.value = false;
        mobileTocOpen.value = false;
      }
    },
  );
}

watch(
  [isThesesPage, activeThesisId, () => bridge.theses.value],
  ([inTheses, selectedId, theses]) => {
    if (!inTheses) return;
    const target =
      (selectedId ? theses.find((item) => item.id === selectedId) : null) ??
      theses.find((item) => item.status === "active") ??
      theses[0] ??
      null;
    if (target && !thesisQuotesBySymbol.value.has(target.symbol)) {
      void fetchThesisQuoteQuietly(target.symbol);
    }
  },
  { immediate: true },
);

watch(
  [selectedAgentId, () => bridge.preflight.value],
  ([nextAgent]) => {
    const key: "codex" | "agy" = nextAgent === "agy" ? "agy" : "codex";
    if (!supportsCatalog(key) || (!agentModels[key].catalog && !agentModels[key].busy)) {
      void refreshCatalogFor(key, false);
    }
  },
  { flush: "post" },
);

watch(
  [selectedAgentId, modelId, effortId, selectionReady, preferenceLoaded],
  () => {
    if (preferenceLoaded.value && selectionReady.value) void savePreference().catch(() => {});
  },
  { flush: "post" },
);

watch(citationDrawerOpen, (isOpen, wasOpen) => {
  if (wasOpen && !isOpen && reopenProcessOnCitationClose.value) {
    reopenProcessOnCitationClose.value = false;
    processDrawerOpen.value = true;
  }
});

watch(
  () =>
    [
      bridge.activeSession.value?.id ?? null,
      displayTurns.value.length,
      bridge.events.value.length,
      bridge.sessionStatus.value,
    ] as const,
  async ([sessionId, turnCount, , status], previous) => {
    const el = conversationScrollRef.value;
    const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    await nextTick();
    const current = conversationScrollRef.value;
    if (!current) return;
    if (sessionId !== previous?.[0]) {
      if (status !== "RUNNING") {
        current.scrollTo?.({ top: 0, behavior: "auto" });
      }
      return;
    }
    if (
      typeof current.scrollTo === "function" &&
      status === "RUNNING" &&
      (nearBottom || turnCount !== previous?.[1])
    ) {
      current.scrollTo({ top: current.scrollHeight, behavior: "auto" });
    }
  },
);

function persistActiveSessionId(id: string | null): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (id === null) {
        window.sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      } else {
        window.sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, id);
      }
    }
  } catch {
    // Ignore storage unavailability
  }
}

function readPersistedSessionId(): string | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
  return null;
}

function wsStatusLabel(status: typeof bridge.wsStatus.value): string {
  switch (status) {
    case "connected":
      return "实时流已连接";
    case "connecting":
      return "正在连接";
    case "reconnecting":
      return "断线重连中";
    default:
      return "未连接实时流";
  }
}

function sessionStatusLabel(status: SessionStatus): string {
  switch (status) {
    case "RUNNING":
      return "研究中";
    case "AWAITING_CLARIFICATION":
      return "等待澄清";
    case "PAUSED_QUOTA":
      return "限流暂停";
    case "INTERRUPTED":
      return "已中断";
    case "COMPLETED":
      return "已完成";
    case "FAILED":
      return "失败";
    default:
      return "空闲";
  }
}

function sessionStatusVariant(status: SessionStatus) {
  switch (status) {
    case "COMPLETED":
      return "default" as const;
    case "FAILED":
      return "destructive" as const;
    case "PAUSED_QUOTA":
    case "INTERRUPTED":
      return "outline" as const;
    default:
      return "secondary" as const;
  }
}

async function refreshPreflight(): Promise<void> {
  preflightError.value = null;
  try {
    await bridge.fetchPreflight();
  } catch (err) {
    preflightError.value = err instanceof Error ? err.message : "预检请求失败";
  }
}

async function initializeWorkbench(): Promise<void> {
  const intent = navigationIntent;
  bridge.apiError.value = null;
  preflightError.value = null;
  try {
    await bridge.ensureSession();
  } catch {
    return;
  }
  let listError: string | null = null;
  await Promise.all([
    refreshPreflight(),
    bridge.getDatasources().catch(() => null),
    bridge.listSessions().catch((err) => {
      if (!bridge.connectionError.value) {
        listError = err instanceof Error ? err.message : "加载历史研究失败";
      }
      return [];
    }),
    bridge.listTheses({ silent: true }).catch(() => []),
    bridge.fetchSkills().catch(() => []),
  ]);
  if (bridge.connectionError.value) return;
  bridge.apiError.value = listError;
  if (listError || bridge.activeSession.value || intent !== navigationIntent) return;
  const routeSessionId =
    route?.name === "session" && typeof route.params.id === "string" ? route.params.id : null;
  const targetId = routeSessionId ?? (route ? null : readPersistedSessionId());
  if (targetId && bridge.sessions.value.some((item) => item.id === targetId)) {
    await bridge.loadSession(targetId).catch(() => null);
  }
}

async function retryConnection(): Promise<void> {
  const intent = navigationIntent;
  const activeId = bridge.activeSession.value?.id;
  const needsReconnect = bridge.wsStatus.value !== "connected";
  await initializeWorkbench();
  if (
    intent === navigationIntent &&
    activeId &&
    needsReconnect &&
    !bridge.connectionError.value &&
    bridge.activeSession.value?.id === activeId
  ) {
    await bridge.loadSession(activeId).catch(() => null);
  }
}

function goHome(syncRoute = true): void {
  navigationIntent += 1;
  thesesViewOpen.value = false;
  localThesisId.value = null;
  bridge.clearCurrentSession();
  formError.value = null;
  turnError.value = null;
  clarificationError.value = null;
  processDrawerOpen.value = false;
  processDrawerTurnId.value = null;
  reopenProcessOnCitationClose.value = false;
  citationDrawerOpen.value = false;
  selectedCitation.value = null;
  mobileSidebarOpen.value = false;
  mobileTocOpen.value = false;
  researchPrompt.value = "";
  researchTicker.value = "";
  researchPlainLanguage.value = false;
  selectedSkillId.value = null;
  selectedMode.value = "auto";
  followupPrompt.value = "";
  followupSkillId.value = null;
  followupMode.value = "auto";
  lastCreatedPrompt.value = "";
  lastCreatedMode.value = "auto";
  lastCreatedSkillId.value = null;
  persistActiveSessionId(null);
  if (syncRoute && router && route?.name !== "home") {
    void router.push({ name: "home" });
  }
}

function openCommand(mode: "research" | "watchlist" = "research") {
  mobileSidebarOpen.value = false;
  commandMode.value = mode;
  commandOpen.value = true;
}
function commandShortcut(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.isComposing) {
    if (event.key.toLowerCase() === "k") {
      event.preventDefault();
      openCommand();
      return;
    }
    if (event.key === ",") {
      event.preventDefault();
      openSettingsTab("acp");
    }
  }
}
async function researchSymbol(symbol: string) {
  goHome();
  researchTicker.value = symbol;
  researchPrompt.value = `请研究 ${symbol} 的最新基本面、估值及主要风险。`;
  await nextTick();
  homeComposerRef.value?.focus();
}
async function openOrResearchSymbol(symbol: string) {
  const normalized = normalizeSymbol(symbol);
  if (normalized) {
    const existing = [...bridge.sessions.value]
      .filter((s) => normalizeSymbol(s.ticker ?? "") === normalized && s.status === "COMPLETED")
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    if (existing) {
      await selectSession(existing.id);
      return;
    }
  }
  await researchSymbol(symbol);
}
async function prepareReevaluation() {
  const turn = [...displayTurns.value]
    .reverse()
    .find((item) => item.mode === "auto" && item.report);
  if (!turn) return;
  followupPrompt.value = `请基于最新可核验资料重新评估此前研究结论，说明关键变化、风险及理由。原研究问题：${turn.prompt}`;
  followupMode.value = "auto";
  followupSkillId.value = turn.skillId ?? null;
  await nextTick();
  followupComposerRef.value?.focus();
}
const canReevaluate = computed(
  () =>
    displayTurns.value.some((turn) => turn.mode === "auto" && turn.report) &&
    bridge.sessionStatus.value !== "RUNNING" &&
    bridge.sessionStatus.value !== "AWAITING_CLARIFICATION" &&
    !submittingTurn.value,
);

async function selectSession(id: string, syncRoute = true): Promise<void> {
  const intent = ++navigationIntent;
  thesesViewOpen.value = false;
  mobileSidebarOpen.value = false;
  mobileTocOpen.value = false;
  processDrawerOpen.value = false;
  processDrawerTurnId.value = null;
  reopenProcessOnCitationClose.value = false;
  citationDrawerOpen.value = false;
  selectedCitation.value = null;
  turnError.value = null;
  clarificationError.value = null;
  followupPrompt.value = "";
  followupSkillId.value = null;
  followupMode.value = "auto";
  const detail = await bridge.loadSession(id).catch(() => null);
  if (detail && intent === navigationIntent) {
    persistActiveSessionId(id);
    if (syncRoute && router && (route?.name !== "session" || route.params.id !== id)) {
      void router.push({ name: "session", params: { id } });
    }
  }
}

function applyQuickExample(example: QuickExample): void {
  researchPrompt.value = example.prompt;
  researchTicker.value = example.ticker;
  researchPlainLanguage.value = example.plainLanguage === true;
  selectedSkillId.value = example.skillId;
  formError.value = null;
  homeComposerRef.value?.focus();
}

const checkupDisabledReason = computed(() => {
  if (submittingSession.value) return "正在发起研究，请稍候...";
  if (availableAgentCount.value === 0) return "请先在设置中配置可用 AI 引擎";
  if (!selectionReady.value) return "正在准备本地 AI 引擎...";
  return "";
});

async function handlePortfolioCheckup(): Promise<void> {
  const portfolio = bridge.portfolio.value;
  if (
    !portfolio?.positions.length ||
    !selectionReady.value ||
    submittingSession.value ||
    availableAgentCount.value === 0
  ) {
    return;
  }
  const prompt = buildPortfolioCheckupPrompt(portfolio);
  if (!prompt) return;
  await handleCreateSession({
    prompt,
    mode: "auto",
    agentId: selectedAgentId.value,
    skillId: "portfolio-review",
  });
}

async function handleCreateSession(payload: ChatComposerSubmitPayload): Promise<void> {
  const intent = ++navigationIntent;
  bridge.invalidateNavigation();
  formError.value = null;
  const requestBody: CreateSessionRequest = {
    prompt: payload.prompt,
    agentId: payload.agentId,
    ...currentSelection(),
    mode: payload.mode,
    ...(payload.skillId ? { skillId: payload.skillId } : {}),
    ...(payload.ticker ? { ticker: payload.ticker } : {}),
    ...(payload.plainLanguage ? { plainLanguage: true } : {}),
  };

  submittingSession.value = true;
  try {
    lastCreatedPrompt.value = payload.prompt;
    lastCreatedMode.value = payload.mode;
    lastCreatedSkillId.value = payload.skillId;

    await savePreference();
    if (intent !== navigationIntent) return;
    const session = await bridge.createSession(requestBody);
    if (intent !== navigationIntent || bridge.activeSession.value?.id !== session.id) return;
    thesesViewOpen.value = false;
    localThesisId.value = null;
    persistActiveSessionId(session.id);
    if (router) {
      void router.push({ name: "session", params: { id: session.id } });
    }
    researchPrompt.value = "";
    researchTicker.value = "";
    researchPlainLanguage.value = false;
    followupPrompt.value = "";
    followupSkillId.value = null;
    followupMode.value = "auto";
    bridge.connect(session.id);
  } catch (err) {
    if (intent === navigationIntent)
      formError.value = err instanceof Error ? err.message : "创建研究会话失败";
  } finally {
    submittingSession.value = false;
  }
}

async function handleCreateTurn(payload: ChatComposerSubmitPayload): Promise<void> {
  const intent = navigationIntent;
  const session = bridge.activeSession.value;
  if (!session) {
    return;
  }
  turnError.value = null;
  const requestBody: CreateTurnRequest = {
    prompt: payload.prompt,
    mode: payload.mode,
    agentId: payload.agentId,
    ...currentSelection(),
    ...(payload.skillId ? { skillId: payload.skillId } : {}),
    ...(payload.plainLanguage ? { plainLanguage: true } : {}),
  };

  submittingTurn.value = true;
  try {
    await savePreference();
    if (intent !== navigationIntent) return;
    await bridge.createTurn(session.id, requestBody);
    if (intent !== navigationIntent) return;
    followupPrompt.value = "";
    followupSkillId.value = null;
  } catch (err) {
    if (intent === navigationIntent)
      turnError.value = err instanceof Error ? err.message : "提交追问失败";
  } finally {
    submittingTurn.value = false;
  }
}

async function handleSubmitClarification(payload: {
  turnId: string;
  answer: ClarificationAnswerRequest;
}): Promise<void> {
  const intent = navigationIntent;
  const session = bridge.activeSession.value;
  if (!session || submittingClarification.value) {
    return;
  }
  clarificationError.value = null;
  submittingClarification.value = true;
  try {
    await bridge.submitClarification(session.id, payload.turnId, payload.answer);
  } catch (err) {
    if (intent === navigationIntent) {
      clarificationError.value = err instanceof Error ? err.message : "提交澄清回答失败";
    }
  } finally {
    submittingClarification.value = false;
  }
}

async function handleExecutePlan(planTurn: SessionTurn): Promise<void> {
  const intent = navigationIntent;
  const session = bridge.activeSession.value;
  if (!session || bridge.sessionStatus.value === "RUNNING") {
    return;
  }
  turnError.value = null;
  submittingTurn.value = true;
  try {
    await savePreference();
    if (intent !== navigationIntent) return;
    await bridge.createTurn(session.id, {
      ...currentSelection(),
      prompt: "请按上述研究计划执行完整研究。",
      mode: "auto",
      agentId: selectedAgentId.value,
      approvedPlanTurnId: planTurn.id,
      ...(planTurn.skillId ? { skillId: planTurn.skillId } : {}),
    });
  } catch (err) {
    if (intent === navigationIntent)
      turnError.value = err instanceof Error ? err.message : "按计划执行失败";
  } finally {
    submittingTurn.value = false;
  }
}

async function handleResumeSession(targetAgentId: string, useCurrent = false): Promise<void> {
  const intent = navigationIntent;
  const session = bridge.activeSession.value;
  if (!session) {
    return;
  }
  resumingSession.value = true;
  try {
    if (!agentOptions.value.some((agent) => agent.id === targetAgentId && agent.available)) {
      throw new Error("所选研究引擎不可用");
    }
    if (useCurrent && (targetAgentId !== selectedAgentId.value || !selectionReady.value)) {
      throw new Error("请选择可用的研究引擎、模型和推理强度");
    }
    await bridge.resumeSession(
      session.id,
      targetAgentId,
      useCurrent ? currentSelection() : undefined,
    );
    if (intent === navigationIntent && bridge.activeSession.value?.id === session.id)
      bridge.connect(session.id);
  } catch (error) {
    if (intent === navigationIntent)
      turnError.value = error instanceof Error ? error.message : "恢复失败";
  } finally {
    resumingSession.value = false;
  }
}

async function handleCancelSession(): Promise<void> {
  const session = bridge.activeSession.value;
  if (!session || cancellingSession.value) {
    return;
  }
  cancellingSession.value = true;
  try {
    await bridge.cancelSession(session.id);
  } finally {
    cancellingSession.value = false;
  }
}

async function handleDeleteSession(id: string): Promise<void> {
  try {
    const wasActive = bridge.activeSession.value?.id === id;
    await bridge.deleteSession(id);
    if (wasActive) {
      persistActiveSessionId(null);
      goHome();
    }
    toast.success("已删除研究记录");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "删除失败");
  }
}

const discoveringMcp = ref(false);
const importingLongport = ref(false);
const syncingPortfolio = ref(false);

async function handleSyncPortfolio(): Promise<void> {
  syncingPortfolio.value = true;
  try {
    const snap = await bridge.syncPortfolio();
    if (snap.positions.length > 0) {
      toast.success(`已同步 ${snap.positions.length} 只持仓`);
    } else if (snap.note) {
      toast.info(snap.note);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "持仓同步失败";
    toast.error(
      /404|not found|json|unexpected token/i.test(msg)
        ? "请先重启本地 Bridge 服务（pnpm dev）以启用持仓同步接口"
        : msg,
    );
  } finally {
    syncingPortfolio.value = false;
  }
}

async function handleDiscoverMcp(): Promise<void> {
  discoveringMcp.value = true;
  try {
    await bridge.discoverMcpServers();
  } catch {
    // non-fatal: local MCP discovery is optional
  } finally {
    discoveringMcp.value = false;
  }
}

async function handleImportLongport(candidateId: string): Promise<void> {
  importingLongport.value = true;
  datasourceError.value = null;
  try {
    await bridge.importLongportFromDiscovery(candidateId);
    await refreshPreflight();
    toast.success("已从本机 Agent 配置自动导入并启用 Longbridge");
  } catch (err) {
    datasourceError.value = err instanceof Error ? err.message : "自动导入 Longbridge 失败";
  } finally {
    importingLongport.value = false;
  }
}

async function handleSaveDatasources(payload: UpdateDatasourcesRequest): Promise<void> {
  savingDatasources.value = true;
  datasourceError.value = null;
  try {
    await bridge.updateDatasources(payload);
    await refreshPreflight();
  } catch (err) {
    datasourceError.value = err instanceof Error ? err.message : "保存数据源设置失败";
  } finally {
    savingDatasources.value = false;
  }
}

async function handleStartLongbridgeOAuth(): Promise<void> {
  datasourceError.value = null;
  try {
    const authorizationUrl = await bridge.startLongbridgeOAuth();
    window.open(authorizationUrl, "_blank", "noopener,noreferrer");
    toast.success("已打开 Longbridge 授权页，完成扫码后返回此页");
  } catch (err) {
    datasourceError.value = err instanceof Error ? err.message : "无法发起 Longbridge OAuth";
  }
}

function openSettingsTab(tab: SettingsTab): void {
  mobileSidebarOpen.value = false;
  thesesViewOpen.value = false;
  settingsTab.value = tab;
  if (router) {
    void router.push({ name: "settings", params: { tab } });
  } else {
    settingsViewOpen.value = true;
  }
}

async function fetchThesisQuoteQuietly(symbol: string): Promise<void> {
  try {
    const response = await bridge.getMarketQuote(symbol);
    if (response.quote) {
      thesisQuotes.value = {
        ...thesisQuotes.value,
        [symbol]: response.quote,
      };
    }
  } catch {
    // Non-fatal: quote refresh can be retried manually
  }
}

async function handleRefreshThesisQuote(symbol: string): Promise<void> {
  if (refreshingThesisQuote.value) return;
  refreshingThesisQuote.value = true;
  try {
    const response = await bridge.getMarketQuote(symbol);
    if (response.quote) {
      thesisQuotes.value = {
        ...thesisQuotes.value,
        [symbol]: response.quote,
      };
    } else {
      toast.info(`暂未获取到 ${symbol} 的最新报价`);
    }
  } catch {
    toast.error("刷新报价失败，请稍后重试");
  } finally {
    refreshingThesisQuote.value = false;
  }
}

function openTheses(thesisId: string | null = null): void {
  mobileSidebarOpen.value = false;
  mobileTocOpen.value = false;
  settingsViewOpen.value = false;
  thesesViewOpen.value = true;
  localThesisId.value = thesisId;
  if (router) {
    if (thesisId) {
      if (route?.name !== "thesis" || route.params.id !== thesisId) {
        void router.push({ name: "thesis", params: { id: thesisId } });
      }
    } else if (route?.name !== "theses") {
      void router.push({ name: "theses" });
    }
  }
  if (bridge.theses.value.length === 0) {
    loadingTheses.value = true;
    void bridge
      .listTheses({ silent: true })
      .catch(() => [])
      .finally(() => {
        loadingTheses.value = false;
      });
  }
}

function handleSelectThesis(id: string | null): void {
  localThesisId.value = id;
  if (router) {
    if (id) {
      if (route?.name !== "thesis" || route.params.id !== id) {
        void router.push({ name: "thesis", params: { id } });
      }
    } else if (route?.name !== "theses") {
      void router.push({ name: "theses" });
    }
  }
}

function openSaveThesisForTurn(turn: SessionTurn): void {
  if (!turn.report || turn.mode === "plan") return;
  const sessionSymbol = normalizeSymbol(bridge.activeSession.value?.ticker ?? "");
  const fallbackQuote = sessionSymbol
    ? (thesisQuotesBySymbol.value.get(sessionSymbol) ?? null)
    : null;
  saveThesisDraft.value = extractThesisDraftFromReport({
    bundle: turn.report,
    session: bridge.activeSession.value,
    turnId: turn.id,
    fallbackQuote,
  });
  saveThesisError.value = null;
  saveThesisDialogOpen.value = true;
}

async function handleSaveThesisSubmit(
  payload: CreateThesisRequest,
  addToWatchlist: boolean,
): Promise<void> {
  if (savingThesis.value) return;
  savingThesis.value = true;
  saveThesisError.value = null;
  try {
    const created = await bridge.createThesis(payload);
    if (addToWatchlist && !watchlist.symbols.value.includes(created.symbol)) {
      watchlist.add(created.symbol);
    }
    saveThesisDialogOpen.value = false;
    toast.success("已沉淀至投研逻辑库", {
      action: {
        label: "查看逻辑库",
        onClick: () => {
          openTheses(created.id);
        },
      },
    });
  } catch (err) {
    saveThesisError.value = err instanceof Error ? err.message : "保存逻辑卡失败";
  } finally {
    savingThesis.value = false;
  }
}

async function handleUpdateThesis(id: string, patch: UpdateThesisRequest): Promise<void> {
  if (updatingThesisId.value === id) return;
  updatingThesisId.value = id;
  try {
    await bridge.updateThesis(id, patch);
    if (patch.status === "archived") {
      toast.success("已归档并保存复盘记录");
    } else if (patch.status === "active") {
      toast.success("已重新激活该逻辑卡");
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "更新逻辑卡失败，已恢复原状态");
  } finally {
    updatingThesisId.value = null;
  }
}

async function handleDeleteThesis(id: string): Promise<void> {
  if (deletingThesisId.value === id) return;
  deletingThesisId.value = id;
  try {
    await bridge.deleteThesis(id);
    if (activeThesisId.value === id) {
      handleSelectThesis(null);
    }
    toast.success("已删除逻辑卡");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "删除逻辑卡失败");
  } finally {
    deletingThesisId.value = null;
  }
}

async function handleReviewThesis(thesis: ThesisRecord): Promise<void> {
  if (reviewingThesisId.value || submittingSession.value) return;
  if (!selectionReady.value || availableAgentCount.value === 0) {
    toast.error("请先在设置中配置可用的本地 AI 引擎");
    return;
  }
  reviewingThesisId.value = thesis.id;
  try {
    const currentQuote = thesisQuotesBySymbol.value.get(thesis.symbol) ?? null;
    const prompt = buildThesisReviewPrompt(thesis, currentQuote);
    await handleCreateSession({
      prompt,
      ticker: thesis.symbol,
      mode: "auto",
      agentId: selectedAgentId.value,
      skillId: null,
    });
  } finally {
    reviewingThesisId.value = null;
  }
}

function closeSettingsPage(): void {
  settingsViewOpen.value = false;
  if (router) {
    const activeId = bridge.activeSession.value?.id;
    if (activeId) {
      void router.push({ name: "session", params: { id: activeId } });
    } else {
      void router.push({ name: "home" });
    }
  }
}

function openSettingsFromSidebar(): void {
  openSettingsTab("mcp");
}

function openOnboardingFromSidebar(): void {
  openSettingsTab("acp");
}

function openProcessDrawer(turnId?: string): void {
  processDrawerTurnId.value = turnId ?? null;
  processDrawerOpen.value = true;
}

function openCitationFromSource(payload: {
  source: CitationSource;
  evidence: EvidenceRecord | null;
}): void {
  selectedCitation.value = payload.evidence
    ? { ...payload.evidence, n: payload.source.n }
    : payload.source;
  citationDrawerOpen.value = true;
}

function openCitationFromEvidence(evidence: EvidenceRecord): void {
  selectedCitation.value = evidence;
  citationDrawerOpen.value = true;
}

function findEvidenceRecord(evidenceId: string): EvidenceRecord | undefined {
  const fromReport = bridge.report.value?.frozenEvidence.find(
    (item) => item.evidenceId === evidenceId,
  );
  if (fromReport) {
    return fromReport;
  }
  for (const turn of bridge.turns.value) {
    const fromTurnReport = turn.report?.frozenEvidence.find(
      (item) => item.evidenceId === evidenceId,
    );
    if (fromTurnReport) {
      return fromTurnReport;
    }
  }
  return bridge.evidence.value.find((item) => item.evidenceId === evidenceId);
}

function openEvidenceById(evidenceId: string): void {
  const match = findEvidenceRecord(evidenceId);
  if (match) {
    if (processDrawerOpen.value) {
      reopenProcessOnCitationClose.value = true;
      processDrawerOpen.value = false;
    }
    openCitationFromEvidence(match);
  }
}

function turnStreamFor(turnId: string) {
  return bridge.turnStreams.value[turnId] ?? bridge.turnStreams.value[LEGACY_TURN_KEY];
}

let bgPollTimer: ReturnType<typeof setInterval> | undefined;
let desktopMediaQuery: MediaQueryList | null = null;
function handleDesktopMediaChange(event: MediaQueryListEvent): void {
  if (event.matches) {
    mobileTocOpen.value = false;
  }
}
const trackedRunningIds = new Set<string>();
watch(
  () => bridge.sessions.value,
  (list) => {
    const activeId = bridge.activeSession.value?.id;
    for (const s of list) {
      if (s.status === "RUNNING") {
        trackedRunningIds.add(s.id);
      } else if (trackedRunningIds.has(s.id)) {
        trackedRunningIds.delete(s.id);
        if (s.id !== activeId && s.status === "COMPLETED") {
          toast.success(`后台研报已完成：${sanitizeDisplayText(s.title)}`, {
            action: {
              label: "查看",
              onClick: () => {
                void selectSession(s.id);
              },
            },
          });
        }
      }
    }
  },
  { deep: true },
);

onMounted(() => {
  window.addEventListener("keydown", commandShortcut);
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    desktopMediaQuery = window.matchMedia("(min-width: 768px)");
    desktopMediaQuery.addEventListener("change", handleDesktopMediaChange);
  }
  void initializeWorkbench();
  void bridge.getPortfolio().catch(() => null);
  bgPollTimer = setInterval(() => {
    if (
      !document.hidden &&
      trackedRunningIds.size > 0 &&
      bridge.sessionStatus.value !== "RUNNING"
    ) {
      void bridge.listSessions().catch(() => []);
    }
  }, 8000);
});
onUnmounted(() => {
  window.removeEventListener("keydown", commandShortcut);
  desktopMediaQuery?.removeEventListener("change", handleDesktopMediaChange);
  desktopMediaQuery = null;
  if (bgPollTimer) clearInterval(bgPollTimer);
  if (headerCopyTimer) clearTimeout(headerCopyTimer);
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onHeaderDocumentPointerDown);
    document.removeEventListener("keydown", onHeaderDocumentKeydown);
  }
});
</script>

<template>
  <SettingsPage
    v-if="isSettingsPage"
    :active-tab="activeSettingsTab"
    :preflight="bridge.preflight.value"
    :datasources="bridge.datasources.value"
    :loading="bridge.isLoading.value"
    :saving-datasources="savingDatasources"
    :preflight-error="preflightError"
    :connection-error="bridge.connectionError.value"
    :datasource-error="datasourceError"
    :selected-agent-id="selectedAgentId"
    :agent-models="agentModels"
    :mcp-discovery="bridge.mcpDiscovery.value"
    :discovering-mcp="discoveringMcp"
    :importing-longport="importingLongport"
    :portfolio="bridge.portfolio.value"
    :syncing-portfolio="syncingPortfolio"
    @back="closeSettingsPage"
    @update:active-tab="openSettingsTab"
    @refresh-preflight="retryConnection"
    @refresh-datasources="bridge.getDatasources().catch(() => null)"
    @discover-mcp="handleDiscoverMcp"
    @import-longport="handleImportLongport"
    @toggle-engine="toggleEngine"
    @select-agent="selectedAgentId = $event"
    @save-datasources="handleSaveDatasources"
    @start-longbridge-o-auth="handleStartLongbridgeOAuth"
    @sync-portfolio="handleSyncPortfolio"
    @select-model="handleSelectAgentModel"
    @select-effort="handleSelectAgentEffort"
    @refresh-catalog="(id) => refreshCatalogFor(id, true)"
  />

  <div
    v-else
    class="flex h-[100dvh] flex-col overflow-hidden bg-background text-foreground md:flex-row"
  >
    <header
      v-if="!bridge.activeSession.value || isThesesPage"
      data-testid="mobile-header"
      class="mercury-glass flex h-14 shrink-0 items-center justify-between border-b px-4 md:hidden print:hidden"
    >
      <div class="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          data-testid="mobile-sidebar-btn"
          class="h-8 w-8"
          aria-label="打开导航菜单"
          @click="mobileSidebarOpen = true"
        >
          <Menu class="h-4 w-4" />
        </Button>
        <span class="text-sm font-semibold tracking-tight">Anchor</span>
        <Button variant="ghost" size="icon" class="size-8" aria-label="搜索研究" data-testid="mobile-command-open" @click="openCommand()"><Search class="size-4" /></Button>
      </div>

      <Button
        size="sm"
        variant="outline"
        class="h-8 gap-1 text-xs"
        @click="goHome"
      >
        <Plus class="h-3.5 w-3.5" />
        新建研究
      </Button>
    </header>

    <aside
      data-testid="sidebar"
      class="hidden shrink-0 border-r border-border/60 bg-muted/35 transition-[width] transition-mercury md:flex md:flex-col print:hidden"
      :class="sidebarCollapsed ? 'w-14' : 'w-64'"
    >
      <div
        v-if="sidebarCollapsed"
        data-testid="sidebar-icon-rail"
        class="flex min-h-0 flex-1 flex-col items-center"
      >
        <div class="flex h-14 w-full shrink-0 items-center justify-center border-b border-border/60">
          <button
            type="button"
            class="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm transition-transform hover:scale-[1.03]"
            aria-label="展开 Anchor 导航"
            title="展开导航"
            @click="sidebarCollapsed = false"
          >
            <Anchor class="h-3.5 w-3.5" />
          </button>
        </div>

        <div class="flex flex-col items-center gap-1.5 py-2.5">
          <Button
            variant="ghost"
            size="icon"
            class="h-8 w-8 text-muted-foreground hover:text-foreground"
            data-testid="sidebar-collapse"
            aria-label="展开导航"
            title="展开导航"
            @click="sidebarCollapsed = false"
          >
            <PanelLeftOpen class="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            class="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="新建研究"
            title="新建研究"
            @click="goHome"
          >
            <Plus class="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            class="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="搜索研究"
            title="搜索研究 (⌘K)"
            @click="openCommand()"
          >
            <Search class="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            class="h-8 w-8"
            :class="isThesesPage ? 'bg-accent/80 text-primary' : 'text-muted-foreground hover:text-foreground'"
            aria-label="投研逻辑库"
            title="投研逻辑库"
            @click="openTheses(null)"
          >
            <BookMarked class="h-4 w-4" />
          </Button>
        </div>

        <div class="mt-auto flex w-full shrink-0 flex-col items-center border-t border-border/40 py-2.5">
          <Button
            size="icon"
            variant="ghost"
            data-testid="collapsed-settings-btn"
            class="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="工作台设置"
            title="工作台设置"
            @click="openOnboardingFromSidebar"
          >
            <Settings class="h-4 w-4" />
          </Button>
        </div>
      </div>
      <SidebarNav
        v-if="!sidebarCollapsed"
        :collapsible="true"
        :sessions="bridge.sessions.value"
        :active-session-id="isThesesPage ? null : (bridge.activeSession.value?.id ?? null)"
        :active-turn-count="bridge.activeSession.value ? displayTurns.length : null"
        :env-status="envStatus"
        :watchlist="watchlist.items.value"
        :active-thesis-count="activeThesisCount"
        :is-theses-active="isThesesPage"
        :active-theses-by-symbol="activeThesesBySymbol"
        :history-grouping="historyGrouping"
        @toggle-collapse="sidebarCollapsed = true"
        @update-history-grouping="historyGrouping = $event"
        @open-command="openCommand()"
        @open-theses="openTheses(null)"
        @open-thesis="openTheses($event)"
        @add-symbol="openCommand('watchlist')"
        @remove-symbol="watchlist.remove"
        @research-symbol="openOrResearchSymbol"
        @new-research-symbol="researchSymbol"
        @compare-symbol="openCompare"
        @refresh-quotes="watchlist.refreshAll"
        @new-research="goHome"
        @select-session="selectSession"
        @delete-session="handleDeleteSession"
        @refresh-sessions="bridge.listSessions().catch(() => [])"
        @open-onboarding="openOnboardingFromSidebar"
        @open-datasource-settings="openSettingsFromSidebar"
      />
    </aside>

    <Sheet
      v-model:open="mobileSidebarOpen"
      side="left"
      title="Anchor 导航"
      class="w-72 px-0 py-3 [&_h2]:px-3"
    >
      <div class="flex h-[calc(100dvh-5rem)] flex-col pt-2">
        <SidebarNav
          class="min-h-0 flex-1"
          test-id-prefix="mobile"
          :sessions="bridge.sessions.value"
          :active-session-id="isThesesPage ? null : (bridge.activeSession.value?.id ?? null)"
          :active-turn-count="bridge.activeSession.value ? displayTurns.length : null"
          :env-status="envStatus"
          :watchlist="watchlist.items.value"
          :active-thesis-count="activeThesisCount"
          :is-theses-active="isThesesPage"
          :active-theses-by-symbol="activeThesesBySymbol"
          :history-grouping="historyGrouping"
          @update-history-grouping="historyGrouping = $event"
          @open-command="openCommand()"
          @open-theses="openTheses(null)"
          @open-thesis="openTheses($event)"
          @add-symbol="openCommand('watchlist')"
          @remove-symbol="watchlist.remove"
          @research-symbol="openOrResearchSymbol"
          @new-research-symbol="researchSymbol"
          @compare-symbol="openCompare"
          @refresh-quotes="watchlist.refreshAll"
          @new-research="goHome"
          @select-session="selectSession"
          @delete-session="handleDeleteSession"
          @refresh-sessions="bridge.listSessions().catch(() => [])"
          @open-onboarding="openOnboardingFromSidebar"
          @open-datasource-settings="openSettingsFromSidebar"
        />
      </div>
    </Sheet>

    <ResearchCommand v-model:open="commandOpen" :mode="commandMode" :sessions="bridge.sessions.value" :known-symbols="knownSymbols" :watched="watchlist.symbols.value" :search-market="bridge.searchMarket" @select-symbol="researchSymbol" @select-session="selectSession" @add-symbol="watchlist.add" />
    <main data-testid="main-workspace" class="flex min-w-0 flex-1 flex-col overflow-hidden">
      <ThesisLibraryView
        v-if="isThesesPage"
        :theses="bridge.theses.value"
        :selected-id="activeThesisId"
        :quotes-by-symbol="thesisQuotesBySymbol"
        :sessions="bridge.sessions.value"
        :loading="loadingTheses"
        :refreshing-quote="refreshingThesisQuote"
        :can-review="selectionReady && availableAgentCount > 0 && !submittingSession"
        :reviewing-id="reviewingThesisId"
        :updating-id="updatingThesisId"
        :deleting-id="deletingThesisId"
        @select="handleSelectThesis"
        @update="handleUpdateThesis"
        @delete="handleDeleteThesis"
        @review="handleReviewThesis"
        @open-session="selectSession($event)"
        @refresh-quote="handleRefreshThesisQuote"
      />
      <div
        v-else-if="!bridge.activeSession.value"
        data-testid="research-home"
        class="flex-1 overflow-y-auto px-4 py-6 sm:px-8 lg:px-10"
      >
        <div class="mercury-enter mx-auto flex min-h-full max-w-3xl flex-col justify-center space-y-6 py-4">
          <div class="space-y-3 text-center">
            <p class="inline-flex items-center gap-1.5 rounded-full bg-accent/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-foreground">
              ANCHOR · FINANCE RESEARCH
            </p>
            <h1 class="research-heading text-3xl font-medium tracking-tight text-foreground sm:text-4xl lg:text-[44px] lg:leading-[1.12]">
              深度投研，<em class="editorial-heading font-normal italic text-primary">有据可查</em>
            </h1>
            <p class="mx-auto max-w-2xl text-balance text-sm leading-relaxed text-muted-foreground sm:text-[15px]">
              输入 A 股、港美股公司名或市场主题，自动采集行情与财报、测算估值与风险，每条结论皆可溯源。
            </p>
          </div>

          <!-- Market Pulse / Portfolio Strip -->
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <div class="flex items-center gap-1.5">
                <span class="font-medium">
                  {{ bridge.portfolio.value?.positions.length ? "我的持仓" : watchlist.items.value.length ? "自选脉搏" : "热门标的" }}
                </span>
                <span
                  v-if="bridge.portfolio.value?.positions.length"
                  data-testid="home-portfolio-basis-badge"
                  class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                >
                  持仓盈亏
                </span>
                <span
                  v-else-if="watchlist.items.value.length"
                  class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                >
                  当日涨跌
                </span>
              </div>
              <div class="flex items-center gap-2.5">
                <button
                  v-if="bridge.portfolio.value?.positions.length"
                  type="button"
                  data-testid="home-portfolio-checkup-btn"
                  :disabled="!selectionReady || submittingSession || availableAgentCount === 0"
                  :title="checkupDisabledReason || '携带当前全部持仓发起一键组合体检'"
                  class="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:border-primary/50 hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-50"
                  @click="handlePortfolioCheckup"
                >
                  <Activity class="h-3 w-3 shrink-0" />
                  <span>一键组合体检</span>
                </button>
                <button
                  type="button"
                  class="text-primary/90 transition-colors hover:text-primary hover:underline"
                  @click="openSettingsTab('mcp')"
                >
                  {{ bridge.portfolio.value?.connected ? "管理数据源 →" : "连接 Longbridge 同步个人持仓 →" }}
                </button>
              </div>
            </div>
            <div
              data-testid="home-market-pulse"
              class="no-scrollbar flex flex-wrap items-center gap-2 pb-0.5 sm:fade-mask-right sm:flex-nowrap sm:overflow-x-auto sm:pr-8"
            >
              <button
                v-for="item in homePulseItems"
                :key="item.symbol"
                type="button"
                class="flex shrink-0 items-center gap-2 rounded-full border border-border/75 bg-card px-3.5 py-1.5 text-xs shadow-[var(--shadow-mercury-card)] transition-all transition-mercury-fast hover:border-primary/35 hover:bg-card"
                @click="openOrResearchSymbol(item.symbol)"
              >
                <span class="font-mono font-semibold text-foreground">{{ item.symbol }}</span>
                <span v-if="item.price === null" class="text-[11px] text-muted-foreground">{{ item.name }}</span>
                <template v-else>
                  <span class="font-mono text-[11px] text-foreground/85 tabular-nums">{{ formatFixed(item.price) }}</span>
                  <span
                    v-if="item.changePercent !== null"
                    :title="item.isHeld ? '持仓累计盈亏率' : '当日涨跌幅'"
                    class="font-mono text-[11px] font-semibold tabular-nums"
                    :class="item.changePercent > 0 ? 'text-bull' : item.changePercent < 0 ? 'text-bear' : 'text-muted-foreground'"
                  >
                    <template v-if="item.isHeld">盈亏 </template>{{ formatPercent(item.changePercent) }}
                  </span>
                </template>
              </button>
            </div>
          </div>

          <Alert
            v-if="bridge.connectionError.value"
            variant="destructive"
            data-testid="connection-error-banner"
            title="本地连接异常"
            class="rounded-xl bg-destructive/5"
          >
            <template #icon>
              <ShieldAlert class="h-4 w-4" />
            </template>
            <template #description>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs leading-relaxed">
                  {{ bridge.connectionError.value }}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="retry-connection-btn"
                  class="h-7 shrink-0 text-xs"
                  @click="retryConnection"
                >
                  <RefreshCw class="h-3 w-3" />
                  重试
                </Button>
              </div>
            </template>
          </Alert>

          <Alert
            v-else-if="bridge.apiError.value == null && bridge.preflight.value && availableAgentCount === 0"
            variant="destructive"
            data-testid="no-agent-banner"
            title="未检测到可用本地 AI 引擎"
            class="rounded-xl bg-destructive/5"
          >
            <template #description>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs leading-relaxed">
                  请先在本机安装并登录 Antigravity (agy) 或 Codex 命令行工具，再发起研究。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  class="h-7 shrink-0 text-xs"
                  @click="openSettingsTab('acp')"
                >
                  <Compass class="h-3 w-3" />
                  本地引擎检测
                </Button>
              </div>
            </template>
          </Alert>

          <Alert
            v-else-if="bridge.apiError.value"
            variant="destructive"
            data-testid="api-error-alert"
            title="连接或请求异常"
            :description="bridge.apiError.value"
            class="rounded-xl"
          />

          <div
            v-if="showLightEngineHint"
            data-testid="engine-status-banner"
            class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs"
          >
            <span class="text-foreground/90">
              {{
                preflightError
                  ? "本地引擎状态预检异常，可点击右侧重新检测。"
                  : "填写联系邮箱即可免费解锁美股 10-K/10-Q 官方财报明细（无需注册账号）。"
              }}
            </span>
            <div class="flex items-center gap-1.5">
              <Button
                v-if="preflightError"
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                @click="openSettingsTab('acp')"
              >
                本地引擎检测
              </Button>
              <Button
                v-else
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                @click="openSettingsTab('mcp')"
              >
                配置数据源
              </Button>
            </div>
          </div>

          <ChatComposer
            ref="homeComposerRef"
            v-model="researchPrompt"
            v-model:skill-id="selectedSkillId"
            v-model:mode="selectedMode"
            v-model:agent-id="selectedAgentId"
            v-model:preview-agent-id="previewAgentId"
            v-model:ticker="researchTicker"
            v-model:plain-language="researchPlainLanguage"
            :skills="bridge.skills.value"
            :agent-options="agentOptions"
            :config-label="hasActiveCatalog ? modelConfigLabel(catalog, modelId, effortId) : undefined"
            :submitting="submittingSession"
            :show-ticker-input="true"
            :error="formError"
            popover-placement="bottom"
            submit-label="开始研究"
            placeholder="例如：帮我分析英伟达或腾讯的基本面与估值，或输入 / 选择 16 个研究模板"
            :submit-disabled="!selectionReady"
            :engine-preparing="catalogBusy"
            @submit="handleCreateSession"
          >
            <template #engine-config>
              <ModelSelector
                v-if="hasPreviewCatalog"
                :catalog="agentModels[previewAgentKey].catalog"
                :model-id="previewAgentKey === activeAgentKey ? agentModels[previewAgentKey].modelId : undefined"
                :effort-id="previewAgentKey === activeAgentKey ? agentModels[previewAgentKey].effortId : undefined"
                :busy="agentModels[previewAgentKey].busy"
                :error="agentModels[previewAgentKey].error || preferenceError"
                @model="handleCommitComposerModel(previewAgentKey, $event)"
                @effort="handleCommitComposerEffort(previewAgentKey, $event)"
                @refresh="refreshCatalogFor(previewAgentKey, true)"
              />
              <button v-if="preferenceError" type="button" class="text-xs text-destructive" @click="savePreference().catch(() => {})">偏好保存失败，点击重试</button>
            </template>
          </ChatComposer>

          <div class="flex items-center justify-between border-b border-border/60 pb-2"><h2 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">常用研究模板</h2><span class="text-[11px] text-muted-foreground">点击快速开始</span></div>
          <div data-testid="quick-examples" class="grid gap-3.5 sm:grid-cols-2">
            <button
              v-for="(example, idx) in QUICK_EXAMPLES"
              :key="example.title"
              type="button"
              :data-testid="`quick-example-${idx}`"
              class="mercury-surface mercury-card-interactive group flex flex-col items-start gap-1.5 p-5 text-left"
              @click="applyQuickExample(example)"
            >
              <div class="flex w-full items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5">
                  <span class="rounded-full bg-accent/80 px-2 py-0.5 text-[10px] font-medium text-accent-foreground">
                    {{ example.category }}
                  </span>
                  <Badge
                    v-if="example.ticker"
                    variant="secondary"
                    class="rounded-full px-2 py-0 font-mono text-[10px]"
                  >
                    {{ example.ticker }}
                  </Badge>
                </div>
                <span class="flex h-6 w-6 items-center justify-center rounded-full text-xs text-muted-foreground/50 transition-all transition-mercury-fast group-hover:translate-x-0.5 group-hover:bg-accent group-hover:text-primary">→</span>
              </div>
              <p class="mt-1 text-sm font-semibold leading-snug text-foreground" style="text-wrap: balance">
                {{ example.title }}
              </p>
              <p class="text-xs leading-relaxed text-muted-foreground">
                {{ example.subtitle }}
              </p>
            </button>
          </div>
        </div>
      </div>

      <div
        v-else
        :data-testid="isReportView ? 'report-view' : 'researching-view'"
        class="relative flex min-h-0 flex-1 flex-col"
      >
        <header
          data-testid="conversation-header"
          class="mercury-glass relative z-30 flex h-14 shrink-0 items-center justify-between gap-1 border-b px-2.5 sm:gap-3 sm:px-6 print:hidden"
        >
          <div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <Button
              variant="ghost"
              size="icon"
              data-testid="mobile-sidebar-btn"
              class="h-8 w-8 shrink-0 md:hidden"
              aria-label="打开导航菜单"
              @click="mobileSidebarOpen = true"
            >
              <Menu class="h-4 w-4" />
            </Button>
            <Badge v-if="bridge.activeSession.value.ticker" variant="secondary" class="shrink-0 rounded-md font-mono text-xs font-semibold">
              {{ sanitizeDisplayText(bridge.activeSession.value.ticker) }}
            </Badge>
            <span class="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground">
              {{ formatHeaderSessionTitle(bridge.activeSession.value.title, bridge.activeSession.value.ticker) }}
            </span>
            <div class="hidden shrink-0 items-center gap-1.5 sm:flex">
              <Badge
                :variant="sessionStatusVariant(bridge.sessionStatus.value)"
                data-testid="session-status-badge"
                class="rounded-full px-2 py-0 text-[11px] font-normal"
              >
                {{ sessionStatusLabel(bridge.sessionStatus.value) }}<span class="sr-only"> · {{ bridge.activeSession.value.preferredAgent }}</span>
              </Badge>
              <Badge
                v-if="bridge.sessionStatus.value === 'RUNNING' || bridge.wsStatus.value !== 'connected'"
                variant="outline"
                data-testid="ws-status-badge"
                class="rounded-full text-[11px] font-normal"
              >
                {{ wsStatusLabel(bridge.wsStatus.value) }}
              </Badge>
            </div>
          </div>

          <div class="flex shrink-0 items-center gap-1.5">
            <Button
              v-if="reportToc.length > 0 || activePositionHighlight"
              variant="ghost"
              size="icon"
              data-testid="mobile-toc-btn"
              class="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground md:hidden"
              aria-label="打开研报目录"
              title="研报目录"
              @click="mobileTocOpen = true"
            >
              <ListTree class="h-3.5 w-3.5" />
            </Button>
            <div
              v-if="latestCompletedTurn"
              data-testid="header-report-actions"
              class="flex items-center gap-0.5 print:hidden"
            >
              <Button
                v-if="latestCompletedTurn.mode !== 'plan' && latestCompletedTurn.report"
                variant="ghost"
                size="sm"
                data-testid="header-save-thesis-btn"
                title="沉淀为投资逻辑卡"
                aria-label="沉淀逻辑卡"
                class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                @click="openSaveThesisForTurn(latestCompletedTurn)"
              >
                <BookMarked class="h-3.5 w-3.5" />
                <span class="hidden sm:inline">沉淀逻辑卡</span>
              </Button>

              <Button
                variant="ghost"
                size="sm"
                data-testid="header-copy-btn"
                title="复制最新研报 Markdown"
                :aria-label="headerCopied ? '已复制最新研报 Markdown' : '复制最新研报 Markdown'"
                class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                @click="handleHeaderCopyMarkdown"
              >
                <Check v-if="headerCopied" class="h-3.5 w-3.5 text-primary" />
                <Copy v-else class="h-3.5 w-3.5" />
                <span class="hidden sm:inline">{{ headerCopied ? "已复制" : "复制" }}</span>
              </Button>

              <div
                v-if="latestCompletedTurn.mode !== 'plan'"
                ref="headerExportMenuRef"
                class="relative"
              >
                <button
                  ref="headerExportMenuBtnRef"
                  type="button"
                  data-testid="header-export-menu-btn"
                  aria-haspopup="menu"
                  :aria-expanded="headerExportMenuOpen"
                  aria-label="导出最新研报"
                  title="导出最新研报"
                  class="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  @click="toggleHeaderExportMenu"
                >
                  <Download class="h-3.5 w-3.5" />
                  <span class="hidden sm:inline">导出</span>
                  <ChevronDown
                    class="h-3 w-3 opacity-70 transition-transform duration-150"
                    :class="{ 'rotate-180': headerExportMenuOpen }"
                  />
                </button>

                <div
                  v-if="headerExportMenuOpen"
                  role="menu"
                  data-testid="header-export-menu"
                  aria-label="导出格式"
                  class="absolute right-0 top-full z-40 mt-1.5 min-w-[144px] rounded-xl border border-border/80 bg-popover p-1 text-popover-foreground shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="header-export-html-btn"
                    title="导出离线自包含 HTML"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="handleHeaderExportHtml"
                  >
                    <FileCode2 class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>HTML</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="header-export-markdown-btn"
                    title="导出 Markdown"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="handleHeaderExportMarkdown"
                  >
                    <Download class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>Markdown</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="header-export-pdf-btn"
                    title="打印或导出 PDF"
                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    @click="handleHeaderExportPdf"
                  >
                    <Printer class="h-3.5 w-3.5 text-muted-foreground" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>

              <Button
                variant="ghost"
                size="sm"
                data-testid="header-trace-btn"
                title="查看研究过程与审计追踪"
                aria-label="查看研究过程与审计追踪"
                class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                @click="openProcessDrawer(latestCompletedTurn.id)"
              >
                <Terminal class="h-3.5 w-3.5" />
                <span class="hidden sm:inline">Trace</span>
              </Button>
            </div>

            <span
              v-if="latestCompletedTurn && (activeTicker || bridge.sessionStatus.value === 'RUNNING')"
              aria-hidden="true"
              class="mx-0.5 h-4 w-px bg-border/60"
            />

            <Button
              v-if="activeTicker"
              variant="outline"
              size="sm"
              class="h-8 gap-1 rounded-full border-border/70 px-2.5 text-xs"
              :aria-label="watchlist.symbols.value.includes(activeTicker) ? '移除自选' : '加入自选'"
              :aria-pressed="watchlist.symbols.value.includes(activeTicker)"
              @click="watchlist.symbols.value.includes(activeTicker) ? watchlist.remove(activeTicker) : watchlist.add(activeTicker)"
            >
              <Star class="size-3.5" :class="watchlist.symbols.value.includes(activeTicker) ? 'fill-current text-primary' : 'text-muted-foreground'" />
              <span class="hidden sm:inline">{{ watchlist.symbols.value.includes(activeTicker) ? '已自选' : '加自选' }}</span>
            </Button>
            <Button
              v-if="!isReportView && !latestCompletedTurn"
              variant="ghost"
              size="icon"
              data-testid="header-process-drawer-btn"
              title="审计追踪与运行明细"
              aria-label="审计追踪与运行明细"
              class="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
              @click="openProcessDrawer()"
            >
              <Terminal class="h-3.5 w-3.5" />
            </Button>

            <Button
              v-if="bridge.sessionStatus.value === 'RUNNING'"
              size="sm"
              variant="destructive"
              data-testid="header-cancel-session-btn"
              aria-label="停止分析"
              :disabled="cancellingSession"
              class="h-8 gap-1 rounded-full px-3 text-xs"
              @click="handleCancelSession"
            >
              <Square class="h-3 w-3" />
              <span class="hidden sm:inline">{{ cancellingSession ? "正在停止..." : "停止分析" }}</span>
            </Button>
          </div>
        </header>

        <div class="flex min-h-0 flex-1 overflow-hidden">
        <div class="relative flex min-w-0 flex-1 flex-col">
        <div
          ref="conversationScrollRef"
          data-testid="conversation-stream"
          class="min-w-0 flex-1 overflow-y-auto px-4 pb-48 pt-4 sm:px-8"
          @scroll.passive="handleConversationScroll"
        >
          <div class="mx-auto max-w-3xl space-y-6">
            <Alert
              v-if="bridge.connectionError.value"
              variant="destructive"
              data-testid="connection-error-banner"
              title="本地连接异常"
              :description="bridge.connectionError.value"
            >
              <Button size="sm" variant="outline" data-testid="retry-connection-btn" @click="retryConnection">
                重试
              </Button>
            </Alert>
            <Alert
              v-else-if="bridge.apiError.value"
              variant="destructive"
              data-testid="api-error-alert"
              title="连接或请求异常"
              :description="bridge.apiError.value"
              class="rounded-xl"
            />

            <div
              v-if="canResumeActiveSession"
              data-testid="quota-resume-banner"
              class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
            >
              <div class="space-y-0.5">
                <p class="text-xs font-semibold text-foreground">
                  {{
                    bridge.activeSession.value?.status === "PAUSED_QUOTA"
                      ? "当前引擎额度受限已暂停，本地证据已完整保留"
                      : "研究在生成阶段中断，已收集的证据与草稿已完整保留"
                  }}
                </p>
                <p class="text-xs text-muted-foreground">
                  {{
                    bridge.runError.value?.message
                      ? `原因：${bridge.runError.value.message}`
                      : "可使用当前配置重试，或切换另一 AI 引擎从断点继续完成研究。"
                  }}
                </p>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <Select :model-value="resumeAgentId" @update:model-value="resumeAgentId = String($event ?? '')">
                  <SelectTrigger data-testid="resume-agent-select" aria-label="选择续跑 AI 引擎" class="h-8 w-40 text-xs"><SelectValue placeholder="选择引擎" /></SelectTrigger>
                  <SelectContent><SelectItem v-for="opt in agentOptions.filter(a => a.available)" :key="opt.id" :value="opt.id">{{ opt.label }}</SelectItem></SelectContent>
                </Select>

                <Button
                  size="sm"
                  variant="default"
                  data-testid="resume-switch-agent-btn"
                  v-if="resumeAgentId"
                  :disabled="resumingSession || !agentOptions.some(a => a.available && a.id === resumeAgentId)"
                  @click="handleResumeSession(resumeAgentId)"
                >
                  <ArrowRightLeft class="h-3.5 w-3.5" />
                  {{
                    resumeAgentId === bridge.activeSession.value?.preferredAgent
                      ? "重新运行研究"
                      : `切换至 ${agentOptions.find((a) => a.id === resumeAgentId)?.label ?? resumeAgentId} 从断点继续`
                  }}
                </Button>
                <Button
                  v-if="agentOptions.filter(a => a.available).length > 1"
                  size="sm"
                  variant="outline"
                  data-testid="resume-current-config-btn"
                  :disabled="resumingSession || !selectionReady"
                  @click="handleResumeSession(selectedAgentId, true)"
                >使用当前配置重试</Button>
              </div>
            </div>

            <ConversationTurn
              v-for="(turn, idx) in displayTurns"
              :key="turn.id"
              :turn="turn"
              :catalog="turn.agentId === 'agy' ? agentModels.agy.catalog : turn.agentId === 'codex' ? agentModels.codex.catalog : catalog"
              :stream="turnStreamFor(turn.id)"
              :events="bridge.events.value"
              :session-turns="displayTurns"
              :ticker="bridge.activeSession.value.ticker ?? null"
              :process-evidence-count="processEvidenceCount"
              :is-latest-turn="idx === displayTurns.length - 1"
              :is-session-running="bridge.sessionStatus.value === 'RUNNING'"
              :clarification-submitting="submittingClarification"
              :clarification-error="clarificationError"
              :force-print-expanded="printingReport && latestCompletedTurn?.id === turn.id"
              @select-citation="openCitationFromSource"
              @select-unused-evidence="openCitationFromEvidence"
              @select-evidence="openEvidenceById"
              @open-process="openProcessDrawer"
              @execute-plan="handleExecutePlan"
              @save-thesis="openSaveThesisForTurn"
              @submit-clarification="handleSubmitClarification"
              @report-tab-change="handleReportTabChange"
            />

            <section
              v-if="suggestedFollowups.length || canReevaluate"
              class="mt-6 rounded-2xl border border-border/60 bg-muted/20 p-4 print:hidden"
            >
              <div class="mb-2.5 flex items-center justify-between gap-2">
                <span class="text-xs font-semibold text-muted-foreground">延伸追问建议</span>
                <Button
                  v-if="canReevaluate"
                  variant="ghost"
                  size="sm"
                  class="h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  data-testid="reevaluate-btn"
                  @click="prepareReevaluation"
                >
                  <RefreshCw class="size-3" />
                  重新评估
                </Button>
              </div>
              <div
                v-if="suggestedFollowups.length"
                data-testid="suggested-followups"
                class="flex flex-wrap gap-2"
              >
                <button
                  v-for="(chip, idx) in suggestedFollowups.slice(0, 3)"
                  :key="idx"
                  type="button"
                  :data-testid="'suggested-followup-' + idx"
                  class="rounded-xl border border-border/70 bg-card px-3 py-2 text-left text-xs leading-snug text-foreground/90 shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground"
                  @click="applySuggestedFollowup(chip)"
                >
                  {{ chip }}
                </button>
              </div>
            </section>
          </div>
        </div>

        <div
          data-testid="followup-composer-dock"
          class="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-4 pt-14 sm:px-8 print:hidden"
        >
          <div
            aria-hidden="true"
            data-testid="followup-composer-fade"
            class="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[calc(100%+2.5rem)] min-h-[96px] bg-gradient-to-t from-background from-55% via-background/85 via-80% to-transparent"
          />
          <div class="pointer-events-auto mx-auto max-w-3xl">
            <ChatComposer ref="followupComposerRef"
              v-model="followupPrompt"
              v-model:skill-id="followupSkillId"
              v-model:mode="followupMode"
              v-model:agent-id="selectedAgentId"
              v-model:preview-agent-id="previewAgentId"
              :skills="bridge.skills.value"
              :agent-options="agentOptions"
              :config-label="hasActiveCatalog ? modelConfigLabel(catalog, modelId, effortId) : undefined"
              :is-running="bridge.sessionStatus.value === 'RUNNING'"
              :disabled="bridge.sessionStatus.value === 'AWAITING_CLARIFICATION'"
              :submitting="submittingTurn"
              :cancelling="cancellingSession"
              :compact="true"
              :error="turnError"
              popover-placement="top"
              submit-label="发送"
              :placeholder="
                bridge.sessionStatus.value === 'AWAITING_CLARIFICATION'
                  ? '请先回答上方的澄清问题'
                  : '继续追问，或输入 / 选模板'
              "
              :submit-disabled="!selectionReady"
              :engine-preparing="catalogBusy"
              @submit="handleCreateTurn"
              @cancel="handleCancelSession"
            >
              <template #engine-config>
                <ModelSelector
                  v-if="hasPreviewCatalog"
                  :catalog="agentModels[previewAgentKey].catalog"
                  :model-id="previewAgentKey === activeAgentKey ? agentModels[previewAgentKey].modelId : undefined"
                  :effort-id="previewAgentKey === activeAgentKey ? agentModels[previewAgentKey].effortId : undefined"
                  :busy="agentModels[previewAgentKey].busy"
                  :error="agentModels[previewAgentKey].error || preferenceError"
                  @model="handleCommitComposerModel(previewAgentKey, $event)"
                  @effort="handleCommitComposerEffort(previewAgentKey, $event)"
                  @refresh="refreshCatalogFor(previewAgentKey, true)"
                />
                <button v-if="preferenceError" type="button" class="text-xs text-destructive" @click="savePreference().catch(() => {})">偏好保存失败，点击重试</button>
              </template>
            </ChatComposer>
          </div>
        </div>
        </div>
        <ResearchContext
          inline
          :toc="reportToc"
          :active-toc-id="activeTocId"
          :markets="activeReportView?.markets"
          :single-symbol="activeReportView?.singleSymbol"
          :requested-ticker="activeReportView?.requestedTicker"
          :sources="activeReportView?.sources"
          :position="activePositionHighlight"
          @jump="jumpToTocItem"
          @select-citation="openCitationFromSource({ source: $event, evidence: null })"
        />
        </div>
      </div>
    </main>
    <ResearchContext
      v-if="!isThesesPage"
      :toc="reportToc"
      :active-toc-id="activeTocId"
      :markets="activeReportView?.markets"
      :single-symbol="activeReportView?.singleSymbol"
      :requested-ticker="activeReportView?.requestedTicker"
      :sources="activeReportView?.sources"
      :position="activePositionHighlight"
      @jump="jumpToTocItem"
      @select-citation="openCitationFromSource({ source: $event, evidence: null })"
    />
    <ReportCompareDialog
      v-model:open="compareOpen"
      :symbol="compareSymbol"
      :sessions="compareSessions"
      :read-session-detail="bridge.readSessionDetail"
      @select-session="selectSession"
    />

    <Sheet
      v-model:open="mobileTocOpen"
      side="bottom"
      title="目录大纲"
      class="max-h-[75dvh] rounded-t-2xl px-4 pb-6 pt-4"
    >
      <ResearchContext
        sheet
        :toc="reportToc"
        :active-toc-id="activeTocId"
        :position="activePositionHighlight"
        @jump="handleMobileTocJump"
      />
    </Sheet>

    <Sheet
      v-model:open="processDrawerOpen"
      side="right"
      title="Trace · 研究运行明细"
      :description="drawerTurn ? '第 ' + drawerTurn.turnIndex + ' 轮研究' : '当前会话的运行记录'"
      class="overflow-y-auto sm:max-w-[580px] lg:max-w-[620px]"
    >
      <div data-testid="process-evidence-drawer" :data-turn-id="drawerTurn?.id" class="space-y-5">
        <StageTimeline
          trace
          :events="drawerEvents"
          :new-evidence-count="drawerProgress?.newEvidence.length"
          :session-status="drawerSessionStatus"
          :run-error="drawerError"
          @select-evidence="id => openEvidenceById(id)"
        />

        <RawTraceDrawer
          :raw-trace="drawerOutput"
          :thought-trace="drawerThought"
          :events="drawerEvents"
          :default-open="false"
        />
      </div>
    </Sheet>

    <CitationDrawer
      v-model:open="citationDrawerOpen"
      :citation="selectedCitation"
    />

    <SaveThesisDialog
      v-model:open="saveThesisDialogOpen"
      :draft="saveThesisDraft"
      :already-in-watchlist="saveThesisAlreadyInWatchlist"
      :saving="savingThesis"
      :error="saveThesisError"
      @submit="handleSaveThesisSubmit"
    />
  </div>

  <Toaster :theme="isDark ? 'dark' : 'light'" position="top-right" />
</template>
