<script setup lang="ts">
import ChatComposer, {
  type ChatComposerSubmitPayload,
  type EngineOption,
} from "@/components/ChatComposer.vue";
import CitationDrawer, { type CitationDisplayItem } from "@/components/CitationDrawer.vue";
import ConversationTurn from "@/components/ConversationTurn.vue";
import DataSourceSettings from "@/components/DataSourceSettings.vue";
import OnboardingWizard from "@/components/OnboardingWizard.vue";
import RawTraceDrawer from "@/components/RawTraceDrawer.vue";
import SidebarNav from "@/components/SidebarNav.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Sheet from "@/components/ui/Sheet.vue";
import {
  BridgeApiError,
  LEGACY_TURN_KEY,
  type SpecialistActivityState,
  useBridgeClient,
} from "@/composables/useBridgeClient";
import { sanitizeDisplayText } from "@/utils/export-report";
import type {
  CitationSource,
  CreateSessionRequest,
  CreateTurnRequest,
  EvidenceRecord,
  ResearchMode,
  SessionStatus,
  SessionTurn,
  SessionTurnStatus,
  UpdateDatasourcesRequest,
} from "@anchor/shared";
import {
  ArrowRightLeft,
  Compass,
  ListChecks,
  Menu,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
} from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";

const ACTIVE_SESSION_STORAGE_KEY = "anchor.activeSessionId";

interface QuickExample {
  category: string;
  title: string;
  subtitle: string;
  ticker: string;
  skillId: string;
  prompt: string;
}

const QUICK_EXAMPLES: readonly QuickExample[] = [
  {
    category: "公司深度",
    title: "AAPL 深度基本面与 DCF 估值",
    subtitle: "多专家协同 · 财报核查 · 现金流折现",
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
    category: "组合优化",
    title: "SPY / QQQ / TLT 组合风险与权重优化",
    subtitle: "相关性矩阵 · 回撤拆解 · 风险平价",
    ticker: "SPY",
    skillId: "portfolio-review",
    prompt: "对比分析 SPY、QQQ 与 TLT 组合的波动率、最大回撤、相关性矩阵及风险平价优化权重。",
  },
  {
    category: "宏观脉搏",
    title: "跨资产宏观利率与市场脉搏",
    subtitle: "美债收益率 · 信用利差 · 跨资产联动",
    ticker: "",
    skillId: "macro-outlook",
    prompt: "评估当前美债收益率、信用利差、大宗商品与美股指数的跨资产宏观联动与市场背景。",
  },
];

const bridge = useBridgeClient();

const mobileSidebarOpen = ref(false);
const onboardingOpen = ref(false);
const settingsOpen = ref(false);
const reopenOnboardingOnSettingsClose = ref(false);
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
const conversationScrollRef = ref<HTMLElement | null>(null);

const researchPrompt = ref("");
const researchTicker = ref("");
const selectedAgentId = ref("agy");
const selectedSkillId = ref<string | null>("full-analysis");
const selectedMode = ref<ResearchMode>("auto");
const formError = ref<string | null>(null);
const submittingSession = ref(false);

const followupPrompt = ref("");
const followupSkillId = ref<string | null>(null);
const followupMode = ref<ResearchMode>("auto");
const turnError = ref<string | null>(null);
const submittingTurn = ref(false);

const lastCreatedPrompt = ref("");
const lastCreatedMode = ref<ResearchMode>("auto");
const lastCreatedSkillId = ref<string | null>(null);

const resumeAgentId = ref("codex");
const resumingSession = ref(false);

const agentOptions = computed<EngineOption[]>(() => {
  const preflightAgents = bridge.preflight.value?.agents;
  if (preflightAgents && preflightAgents.length > 0) {
    return preflightAgents.map((agent) => ({
      id: agent.id,
      label: agent.name ?? agent.id,
      available: agent.available,
    }));
  }
  return [
    { id: "agy", label: "Antigravity", available: true },
    { id: "codex", label: "Codex", available: true },
  ];
});

const availableAgentCount = computed(
  () => bridge.preflight.value?.agents.filter((agent) => agent.available).length ?? 0,
);

const secUserAgentReady = computed(
  () => bridge.preflight.value?.datasources.secEdgar.userAgentSet ?? false,
);

const envStatus = computed<{ tone: "ok" | "warn" | "error"; label: string }>(() => {
  if (bridge.authRequired.value) {
    return { tone: "error", label: "未安全连接" };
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
  if (!secUserAgentReady.value) {
    return { tone: "warn", label: "建议配置 SEC 标识" };
  }
  return { tone: "ok", label: `引擎就绪 (${availableAgentCount.value})` };
});

const showLightEngineHint = computed(() => {
  if (bridge.authRequired.value) {
    return false;
  }
  if (preflightError.value) {
    return true;
  }
  if (bridge.preflight.value && availableAgentCount.value === 0) {
    return false;
  }
  if (bridge.preflight.value && !secUserAgentReady.value) {
    return true;
  }
  return false;
});

const alternateAgentId = computed(() => {
  const current = bridge.activeSession.value?.preferredAgent ?? selectedAgentId.value;
  const other = agentOptions.value.find((item) => item.id !== current && item.available);
  if (other) {
    return other.id;
  }
  const fallbackOther = agentOptions.value.find((item) => item.id !== current);
  if (fallbackOther) {
    return fallbackOther.id;
  }
  return current === "agy" ? "codex" : "agy";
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
  ];
});

const isReportView = computed(
  () =>
    bridge.activeSession.value !== null &&
    (bridge.report.value !== null || bridge.sessionStatus.value === "COMPLETED"),
);

const drawerEvents = computed(() => {
  if (processDrawerTurnId.value) {
    const byTurn = bridge.eventsByTurn.value[processDrawerTurnId.value];
    if (byTurn && byTurn.length > 0) {
      return byTurn;
    }
  }
  return bridge.events.value;
});

const drawerStream = computed(() => {
  if (processDrawerTurnId.value) {
    const byTurn = bridge.turnStreams.value[processDrawerTurnId.value];
    if (byTurn) {
      return byTurn;
    }
  }
  return null;
});

const drawerSessionStatus = computed<SessionStatus>(() => {
  if (processDrawerTurnId.value) {
    const matchedTurn = displayTurns.value.find((t) => t.id === processDrawerTurnId.value);
    if (matchedTurn) {
      return matchedTurn.status;
    }
  }
  return bridge.sessionStatus.value;
});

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
    const currentStillValid = next.agents.some(
      (a) => a.id === selectedAgentId.value && a.available,
    );
    if (!currentStillValid) {
      const firstAvailable = next.agents.find((a) => a.available) ?? next.agents[0];
      if (firstAvailable) {
        selectedAgentId.value = firstAvailable.id;
      }
    }
  },
);

watch(settingsOpen, (isOpen, wasOpen) => {
  if (wasOpen && !isOpen && reopenOnboardingOnSettingsClose.value) {
    reopenOnboardingOnSettingsClose.value = false;
    onboardingOpen.value = true;
  }
});

watch(citationDrawerOpen, (isOpen, wasOpen) => {
  if (wasOpen && !isOpen && reopenProcessOnCitationClose.value) {
    reopenProcessOnCitationClose.value = false;
    processDrawerOpen.value = true;
  }
});

watch(
  () => [displayTurns.value.length, bridge.events.value.length] as const,
  async () => {
    await nextTick();
    const el = conversationScrollRef.value;
    if (el && typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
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
    if (err instanceof BridgeApiError && err.status === 401) {
      preflightError.value = null;
      return;
    }
    preflightError.value = err instanceof Error ? err.message : "预检请求失败";
  }
}

async function initializeWorkbench(): Promise<void> {
  bridge.apiError.value = null;
  let listError: string | null = null;
  await Promise.all([
    refreshPreflight(),
    bridge.getDatasources().catch(() => null),
    bridge.listSessions().catch((err) => {
      if (!bridge.authRequired.value) {
        listError = err instanceof Error ? err.message : "加载历史研究失败";
      }
      return [];
    }),
    bridge.fetchSkills().catch(() => []),
  ]);
  if (!bridge.authRequired.value) {
    bridge.apiError.value = listError;
  }
}

function goHome(): void {
  bridge.disconnect();
  bridge.resetSessionState();
  bridge.activeSession.value = null;
  bridge.apiError.value = null;
  formError.value = null;
  turnError.value = null;
  processDrawerOpen.value = false;
  processDrawerTurnId.value = null;
  mobileSidebarOpen.value = false;
  lastCreatedPrompt.value = "";
  lastCreatedMode.value = "auto";
  lastCreatedSkillId.value = null;
  persistActiveSessionId(null);
}

async function selectSession(id: string): Promise<void> {
  persistActiveSessionId(id);
  mobileSidebarOpen.value = false;
  processDrawerOpen.value = false;
  processDrawerTurnId.value = null;
  turnError.value = null;
  await bridge.getSession(id);
  bridge.connect(id);
}

function applyQuickExample(example: QuickExample): void {
  researchPrompt.value = example.prompt;
  researchTicker.value = example.ticker;
  selectedSkillId.value = example.skillId;
  formError.value = null;
  homeComposerRef.value?.focus();
}

async function handleCreateSession(payload: ChatComposerSubmitPayload): Promise<void> {
  formError.value = null;
  const requestBody: CreateSessionRequest = {
    prompt: payload.prompt,
    agentId: payload.agentId,
    mode: payload.mode,
    ...(payload.skillId ? { skillId: payload.skillId } : {}),
    ...(payload.ticker ? { ticker: payload.ticker } : {}),
  };

  submittingSession.value = true;
  try {
    lastCreatedPrompt.value = payload.prompt;
    lastCreatedMode.value = payload.mode;
    lastCreatedSkillId.value = payload.skillId;

    const session = await bridge.createSession(requestBody);
    persistActiveSessionId(session.id);
    researchPrompt.value = "";
    researchTicker.value = "";
    followupPrompt.value = "";
    followupSkillId.value = null;
    followupMode.value = "auto";
    bridge.connect(session.id);
  } catch (err) {
    formError.value = err instanceof Error ? err.message : "创建研究会话失败";
  } finally {
    submittingSession.value = false;
  }
}

async function handleCreateTurn(payload: ChatComposerSubmitPayload): Promise<void> {
  const session = bridge.activeSession.value;
  if (!session) {
    return;
  }
  turnError.value = null;
  const requestBody: CreateTurnRequest = {
    prompt: payload.prompt,
    mode: payload.mode,
    agentId: payload.agentId,
    ...(payload.skillId ? { skillId: payload.skillId } : {}),
  };

  submittingTurn.value = true;
  try {
    await bridge.createTurn(session.id, requestBody);
    followupPrompt.value = "";
    followupSkillId.value = null;
  } catch (err) {
    turnError.value = err instanceof Error ? err.message : "提交追问失败";
  } finally {
    submittingTurn.value = false;
  }
}

async function handleExecutePlan(planTurn: SessionTurn): Promise<void> {
  const session = bridge.activeSession.value;
  if (!session || bridge.sessionStatus.value === "RUNNING") {
    return;
  }
  turnError.value = null;
  submittingTurn.value = true;
  try {
    await bridge.createTurn(session.id, {
      prompt: "请按上述研究计划执行完整研究。",
      mode: "auto",
      agentId: selectedAgentId.value,
      ...(planTurn.skillId ? { skillId: planTurn.skillId } : {}),
    });
  } catch (err) {
    turnError.value = err instanceof Error ? err.message : "按计划执行失败";
  } finally {
    submittingTurn.value = false;
  }
}

async function handleResumeSession(targetAgentId?: string): Promise<void> {
  const session = bridge.activeSession.value;
  if (!session) {
    return;
  }
  resumingSession.value = true;
  try {
    await bridge.resumeSession(session.id, targetAgentId);
    bridge.connect(session.id);
  } finally {
    resumingSession.value = false;
  }
}

async function handleCancelSession(): Promise<void> {
  const session = bridge.activeSession.value;
  if (!session) {
    return;
  }
  await bridge.cancelSession(session.id);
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

function openSettingsFromOnboarding(): void {
  reopenOnboardingOnSettingsClose.value = onboardingOpen.value;
  onboardingOpen.value = false;
  settingsOpen.value = true;
}

function openSettingsFromSidebar(): void {
  reopenOnboardingOnSettingsClose.value = false;
  mobileSidebarOpen.value = false;
  settingsOpen.value = true;
}

function openOnboardingFromSidebar(): void {
  mobileSidebarOpen.value = false;
  onboardingOpen.value = true;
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

function openEvidenceById(evidenceId: string, specialist?: SpecialistActivityState): void {
  let match = findEvidenceRecord(evidenceId);
  if (!match && specialist && bridge.activeSession.value) {
    match = {
      evidenceId,
      sessionId: bridge.activeSession.value.id,
      kind: "agent_report",
      source: `specialist:${specialist.agent}`,
      title: `${specialist.label} 专项报告`,
      asOf: specialist.updatedAt,
      summary: specialist.brief || `${specialist.label} 已生成专项研究报告。`,
      rawPayload: null,
      contentHash: "",
      createdAt: specialist.updatedAt,
    };
  }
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

function turnEventsFor(turnId: string) {
  return bridge.eventsByTurn.value[turnId] ?? bridge.eventsByTurn.value[LEGACY_TURN_KEY] ?? [];
}

onMounted(async () => {
  await initializeWorkbench();

  if (bridge.authRequired.value) {
    return;
  }

  const savedId = readPersistedSessionId();
  const savedExists = savedId ? bridge.sessions.value.some((item) => item.id === savedId) : false;

  if (savedExists && savedId) {
    await bridge.getSession(savedId).catch(() => null);
    bridge.connect(savedId);
  }
});
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden bg-background text-foreground md:flex-row">
    <header
      data-testid="mobile-header"
      class="flex items-center justify-between border-b bg-background px-4 py-2.5 md:hidden print:hidden"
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
      class="hidden w-64 shrink-0 border-r bg-muted/20 md:flex md:flex-col print:hidden"
    >
      <SidebarNav
        :sessions="bridge.sessions.value"
        :active-session-id="bridge.activeSession.value?.id ?? null"
        :active-turn-count="bridge.activeSession.value ? displayTurns.length : null"
        :env-status="envStatus"
        @new-research="goHome"
        @select-session="selectSession"
        @refresh-sessions="bridge.listSessions().catch(() => [])"
        @open-onboarding="openOnboardingFromSidebar"
        @open-datasource-settings="openSettingsFromSidebar"
      />
    </aside>

    <Sheet
      v-model:open="mobileSidebarOpen"
      side="left"
      title="Anchor 导航"
      class="w-72 p-0"
    >
      <div class="h-full pt-2">
        <SidebarNav
          test-id-prefix="mobile"
          :sessions="bridge.sessions.value"
          :active-session-id="bridge.activeSession.value?.id ?? null"
          :active-turn-count="bridge.activeSession.value ? displayTurns.length : null"
          :env-status="envStatus"
          @new-research="goHome"
          @select-session="selectSession"
          @refresh-sessions="bridge.listSessions().catch(() => [])"
          @open-onboarding="openOnboardingFromSidebar"
          @open-datasource-settings="openSettingsFromSidebar"
        />
      </div>
    </Sheet>

    <main data-testid="main-workspace" class="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div
        v-if="!bridge.activeSession.value"
        data-testid="research-home"
        class="flex-1 overflow-y-auto px-4 py-10 sm:px-6"
      >
        <div class="mx-auto flex min-h-full max-w-3xl flex-col justify-center space-y-6">
          <div class="space-y-2 text-center">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              想研究哪只标的或市场主题？
            </h1>
            <p class="text-sm text-muted-foreground">
              直接调度本机 AI 引擎协同多位金融专家查财报、算估值、评估风险，生成每项数据可溯源的投研报告
            </p>
          </div>

          <Alert
            v-if="bridge.authRequired.value"
            variant="destructive"
            data-testid="auth-required-banner"
            title="未完成本地安全连接"
            class="rounded-xl bg-destructive/5"
          >
            <template #icon>
              <ShieldAlert class="h-4 w-4" />
            </template>
            <template #description>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs leading-relaxed">
                  当前未完成本地安全连接，请复制终端启动时输出的专属链接在浏览器打开。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="retry-auth-btn"
                  class="h-7 shrink-0 text-xs"
                  @click="initializeWorkbench"
                >
                  <RefreshCw class="h-3 w-3" />
                  重试
                </Button>
              </div>
            </template>
          </Alert>

          <Alert
            v-else-if="bridge.preflight.value && availableAgentCount === 0"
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
                  @click="onboardingOpen = true"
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
                  : "建议配置 SEC EDGAR 合规访问标识，以解锁 10-K/10-Q 财报财务明细。"
              }}
            </span>
            <div class="flex items-center gap-1.5">
              <Button
                v-if="preflightError"
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                @click="onboardingOpen = true"
              >
                本地引擎检测
              </Button>
              <Button
                v-else
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                @click="settingsOpen = true"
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
            v-model:ticker="researchTicker"
            :skills="bridge.skills.value"
            :agent-options="agentOptions"
            :submitting="submittingSession"
            :show-ticker-input="true"
            :error="formError"
            popover-placement="bottom"
            submit-label="开始研究"
            placeholder="例如：对 AAPL 做一次完整基本面与估值分析，或输入 / 选择 16 个金融研究技能"
            @submit="handleCreateSession"
          />

          <div data-testid="quick-examples" class="grid gap-2.5 sm:grid-cols-2">
            <button
              v-for="(example, idx) in QUICK_EXAMPLES"
              :key="example.title"
              type="button"
              :data-testid="`quick-example-${idx}`"
              class="group flex flex-col items-start gap-1 rounded-xl border bg-muted/15 p-3.5 text-left transition-colors hover:border-primary/30 hover:bg-muted/40"
              @click="applyQuickExample(example)"
            >
              <div class="flex w-full items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5">
                  <Badge variant="outline" class="px-1.5 py-0 text-[10px]">
                    {{ example.category }}
                  </Badge>
                  <Badge
                    v-if="example.ticker"
                    variant="secondary"
                    class="px-1.5 py-0 font-mono text-[10px]"
                  >
                    {{ example.ticker }}
                  </Badge>
                </div>
                <Sparkles class="h-3 w-3 text-muted-foreground/70 transition-colors group-hover:text-primary" />
              </div>
              <p class="mt-0.5 text-xs font-medium leading-snug text-foreground">
                {{ example.title }}
              </p>
              <p class="text-[11px] text-muted-foreground">
                {{ example.subtitle }}
              </p>
            </button>
          </div>
        </div>
      </div>

      <div
        v-else
        :data-testid="isReportView ? 'report-view' : 'researching-view'"
        class="flex min-h-0 flex-1 flex-col"
      >
        <header
          data-testid="conversation-header"
          class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-background/95 px-4 py-3 backdrop-blur sm:px-6 print:hidden"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <Badge v-if="bridge.activeSession.value.ticker" variant="secondary" class="font-mono">
                {{ sanitizeDisplayText(bridge.activeSession.value.ticker) }}
              </Badge>
              <h1 class="truncate text-base font-semibold tracking-tight text-foreground sm:text-lg">
                {{ sanitizeDisplayText(bridge.activeSession.value.title) }}
              </h1>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <Badge
                :variant="sessionStatusVariant(bridge.sessionStatus.value)"
                data-testid="session-status-badge"
                class="text-xs font-normal"
              >
                {{ sessionStatusLabel(bridge.sessionStatus.value) }} ·
                {{ bridge.activeSession.value.preferredAgent }}
              </Badge>
              <Badge variant="outline" data-testid="ws-status-badge" class="text-xs font-normal">
                {{ wsStatusLabel(bridge.wsStatus.value) }}
              </Badge>
              <Badge variant="outline" class="text-xs font-normal">
                {{ displayTurns.length }} 轮对话
              </Badge>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              data-testid="header-process-drawer-btn"
              class="h-8 gap-1.5 text-xs"
              @click="openProcessDrawer()"
            >
              <ListChecks class="h-3.5 w-3.5" />
              <span>过程与证据 ({{ processEvidenceCount }})</span>
            </Button>

            <Button
              v-if="bridge.sessionStatus.value === 'RUNNING'"
              size="sm"
              variant="destructive"
              data-testid="header-cancel-session-btn"
              class="h-8 gap-1 text-xs"
              @click="handleCancelSession"
            >
              <Square class="h-3.5 w-3.5" />
              <span>停止分析</span>
            </Button>
          </div>
        </header>

        <div
          ref="conversationScrollRef"
          data-testid="conversation-stream"
          class="flex-1 overflow-y-auto px-4 py-6 sm:px-6"
        >
          <div class="mx-auto max-w-4xl space-y-8">
            <Alert
              v-if="bridge.apiError.value"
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
                  当前研究已暂停或中断，本地已核验证据已完整保留
                </p>
                <p class="text-xs text-muted-foreground">
                  可切换另一 AI 引擎从当前断点继续完成研究，无需重复拉取已有数据。
                </p>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <select
                  v-model="resumeAgentId"
                  data-testid="resume-agent-select"
                  aria-label="选择续跑 AI 引擎"
                  class="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  <option v-for="opt in agentOptions" :key="opt.id" :value="opt.id">
                    {{ opt.label }}
                  </option>
                </select>

                <Button
                  size="sm"
                  variant="default"
                  data-testid="resume-switch-agent-btn"
                  :disabled="resumingSession"
                  @click="handleResumeSession(resumeAgentId)"
                >
                  <ArrowRightLeft class="h-3.5 w-3.5" />
                  切换至 {{ resumeAgentId }} 从断点继续
                </Button>
              </div>
            </div>

            <ConversationTurn
              v-for="(turn, idx) in displayTurns"
              :key="turn.id"
              :turn="turn"
              :stream="turnStreamFor(turn.id)"
              :events="turnEventsFor(turn.id)"
              :ticker="bridge.activeSession.value.ticker ?? null"
              :process-evidence-count="processEvidenceCount"
              :is-latest-turn="idx === displayTurns.length - 1"
              :is-session-running="bridge.sessionStatus.value === 'RUNNING'"
              @select-citation="openCitationFromSource"
              @select-unused-evidence="openCitationFromEvidence"
              @select-evidence="openEvidenceById"
              @open-process="openProcessDrawer"
              @execute-plan="handleExecutePlan"
            />
          </div>
        </div>

        <div
          data-testid="followup-composer-dock"
          class="shrink-0 border-t bg-background/95 px-4 py-3 backdrop-blur sm:px-6 print:hidden"
        >
          <div class="mx-auto max-w-4xl">
            <ChatComposer
              v-model="followupPrompt"
              v-model:skill-id="followupSkillId"
              v-model:mode="followupMode"
              v-model:agent-id="selectedAgentId"
              :skills="bridge.skills.value"
              :agent-options="agentOptions"
              :is-running="bridge.sessionStatus.value === 'RUNNING'"
              :submitting="submittingTurn"
              :error="turnError"
              popover-placement="top"
              submit-label="发送"
              placeholder="继续追问，或输入 / 选择 16 个金融研究技能（Enter 发送，Shift+Enter 换行）"
              @submit="handleCreateTurn"
              @cancel="handleCancelSession"
            />
          </div>
        </div>
      </div>
    </main>

    <Sheet
      v-model:open="processDrawerOpen"
      side="right"
      title="研究过程与证据审计"
      description="查看本次研究调度的核验证据来源、安全拦截记录与原始运行明细。"
      class="overflow-y-auto sm:max-w-xl"
    >
      <div data-testid="process-evidence-drawer" class="space-y-5">
        <StageTimeline
          :events="drawerEvents"
          :session-status="drawerSessionStatus"
          :run-error="drawerStream?.runError ?? bridge.runError.value"
          @select-evidence="id => openEvidenceById(id)"
        />

        <RawTraceDrawer
          :raw-trace="drawerStream?.rawTrace ?? bridge.rawTrace.value"
          :thought-trace="drawerStream?.thoughtTrace ?? bridge.thoughtTrace.value"
          :events="drawerEvents"
          :default-open="false"
        />
      </div>
    </Sheet>

    <CitationDrawer
      v-model:open="citationDrawerOpen"
      :citation="selectedCitation"
    />

    <OnboardingWizard
      v-model:open="onboardingOpen"
      :preflight="bridge.preflight.value"
      :loading="bridge.isLoading.value"
      :error="preflightError"
      :auth-required="bridge.authRequired.value"
      @refresh="refreshPreflight"
      @open-datasource-settings="openSettingsFromOnboarding"
    />

    <DataSourceSettings
      v-model:open="settingsOpen"
      :datasources="bridge.datasources.value"
      :saving="savingDatasources"
      :error="datasourceError"
      @save="handleSaveDatasources"
      @refresh="bridge.getDatasources().catch(() => null)"
    />
  </div>
</template>
