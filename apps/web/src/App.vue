<script setup lang="ts">
import CitationDrawer, { type CitationDisplayItem } from "@/components/CitationDrawer.vue";
import DataSourceSettings from "@/components/DataSourceSettings.vue";
import OnboardingWizard from "@/components/OnboardingWizard.vue";
import RawTraceDrawer from "@/components/RawTraceDrawer.vue";
import ReportReader from "@/components/ReportReader.vue";
import SidebarNav from "@/components/SidebarNav.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Sheet from "@/components/ui/Sheet.vue";
import { BridgeApiError, useBridgeClient } from "@/composables/useBridgeClient";
import { sanitizeDisplayText } from "@/utils/export-report";
import type {
  CitationSource,
  CreateSessionRequest,
  EvidenceRecord,
  SessionStatus,
  UpdateDatasourcesRequest,
} from "@anchor/shared";
import {
  ArrowRightLeft,
  Compass,
  Menu,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";

const ACTIVE_SESSION_STORAGE_KEY = "anchor.activeSessionId";

interface QuickExample {
  title: string;
  subtitle: string;
  ticker: string;
  skillId: "equity-full-analysis" | "company-snapshot";
  prompt: string;
}

const QUICK_EXAMPLES: readonly QuickExample[] = [
  {
    title: "AAPL 深度基本面与 DCF 估值",
    subtitle: "财报核查 · 现金流折现",
    ticker: "AAPL",
    skillId: "equity-full-analysis",
    prompt: "对 AAPL 做一次完整基本面与估值分析，核查最新财报营收、利润率与 DCF 估值区间。",
  },
  {
    title: "NVDA 公司速览与核心风险",
    subtitle: "业务拆解 · 风险提示",
    ticker: "NVDA",
    skillId: "company-snapshot",
    prompt: "生成 NVDA 公司速览，梳理核心增长驱动力、当前估值倍数与主要下行风险。",
  },
  {
    title: "MSFT 收益率与最大回撤分析",
    subtitle: "量化风险 · 历史序列",
    ticker: "MSFT",
    skillId: "equity-full-analysis",
    prompt: "分析 MSFT 近年股价收益率、波动率与最大回撤表现，并结合基本面给出估值参考。",
  },
];

const bridge = useBridgeClient();

const mobileSidebarOpen = ref(false);
const onboardingOpen = ref(false);
const settingsOpen = ref(false);
const reopenOnboardingOnSettingsClose = ref(false);
const processDrawerOpen = ref(false);
const reopenProcessOnCitationClose = ref(false);

const savingDatasources = ref(false);
const datasourceError = ref<string | null>(null);
const preflightError = ref<string | null>(null);

const citationDrawerOpen = ref(false);
const selectedCitation = ref<CitationDisplayItem | null>(null);

const promptInputRef = ref<HTMLTextAreaElement | null>(null);
const researchPrompt = ref("");
const researchTicker = ref("");
const selectedAgentId = ref("agy");
const selectedSkillId = ref("equity-full-analysis");
const formError = ref<string | null>(null);
const submittingSession = ref(false);

const resumeAgentId = ref("codex");
const resumingSession = ref(false);

const skillOptions = [
  { value: "equity-full-analysis", label: "深度基本面与估值" },
  { value: "company-snapshot", label: "公司速览" },
] as const;

const viewState = computed<"home" | "researching" | "report">(() => {
  if (!bridge.activeSession.value) {
    return "home";
  }
  if (bridge.report.value !== null || bridge.sessionStatus.value === "COMPLETED") {
    return "report";
  }
  return "researching";
});

const agentOptions = computed(() => {
  const preflightAgents = bridge.preflight.value?.agents;
  if (preflightAgents && preflightAgents.length > 0) {
    return preflightAgents.map((agent) => ({
      id: agent.id,
      label: agent.name ?? agent.id,
      available: agent.available,
    }));
  }
  return [
    { id: "agy", label: "agy", available: true },
    { id: "codex", label: "codex", available: true },
  ];
});

const availableAgentCount = computed(
  () => bridge.preflight.value?.agents.filter((agent) => agent.available).length ?? 0,
);

const envStatus = computed<{ tone: "ok" | "warn" | "error"; label: string }>(() => {
  if (bridge.authRequired.value) {
    return { tone: "error", label: "未安全连接" };
  }
  if (!bridge.preflight.value) {
    return {
      tone: preflightError.value ? "error" : "warn",
      label: preflightError.value ? "环境检测异常" : "正在检测环境",
    };
  }
  if (availableAgentCount.value === 0) {
    return { tone: "error", label: "无可用 AI 引擎" };
  }
  if (!bridge.preflight.value.datasources.secEdgar.userAgentSet) {
    return { tone: "warn", label: "建议配置 SEC 标识" };
  }
  return { tone: "ok", label: `AI 引擎就绪 (${availableAgentCount.value})` };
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
  return ids.size;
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
  await Promise.all([
    refreshPreflight(),
    bridge.getDatasources().catch(() => null),
    bridge.listSessions().catch(() => []),
  ]);
}

function goHome(): void {
  bridge.disconnect();
  bridge.resetSessionState();
  bridge.activeSession.value = null;
  bridge.apiError.value = null;
  formError.value = null;
  processDrawerOpen.value = false;
  mobileSidebarOpen.value = false;
  persistActiveSessionId(null);
}

async function selectSession(id: string): Promise<void> {
  persistActiveSessionId(id);
  mobileSidebarOpen.value = false;
  processDrawerOpen.value = false;
  await bridge.getSession(id);
  bridge.connect(id);
}

function applyQuickExample(example: QuickExample): void {
  researchPrompt.value = example.prompt;
  researchTicker.value = example.ticker;
  selectedSkillId.value = example.skillId;
  formError.value = null;
  promptInputRef.value?.focus();
}

async function handleCreateSession(): Promise<void> {
  formError.value = null;
  const promptText = researchPrompt.value.trim();
  if (!promptText) {
    formError.value = "请输入研究问题。";
    return;
  }

  const tickerText = researchTicker.value.trim().toUpperCase();
  const payload: CreateSessionRequest = {
    prompt: promptText,
    agentId: selectedAgentId.value,
    skillId: selectedSkillId.value,
    ...(tickerText.length > 0 ? { ticker: tickerText } : {}),
  };

  submittingSession.value = true;
  try {
    const session = await bridge.createSession(payload);
    persistActiveSessionId(session.id);
    researchPrompt.value = "";
    researchTicker.value = "";
    bridge.connect(session.id);
  } catch (err) {
    formError.value = err instanceof Error ? err.message : "创建研究会话失败";
  } finally {
    submittingSession.value = false;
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

function openEvidenceById(evidenceId: string): void {
  const fromSession = bridge.evidence.value.find((item) => item.evidenceId === evidenceId);
  const fromReport = bridge.report.value?.frozenEvidence.find(
    (item) => item.evidenceId === evidenceId,
  );
  const match = fromReport ?? fromSession;
  if (match) {
    if (processDrawerOpen.value) {
      reopenProcessOnCitationClose.value = true;
      processDrawerOpen.value = false;
    }
    openCitationFromEvidence(match);
  }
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
          :env-status="envStatus"
          @new-research="goHome"
          @select-session="selectSession"
          @refresh-sessions="bridge.listSessions().catch(() => [])"
          @open-onboarding="openOnboardingFromSidebar"
          @open-datasource-settings="openSettingsFromSidebar"
        />
      </div>
    </Sheet>

    <main data-testid="main-workspace" class="flex-1 overflow-y-auto">
      <div
        v-if="viewState === 'home'"
        data-testid="research-home"
        class="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-4 py-10 sm:px-6"
      >
        <div class="space-y-6">
          <div class="space-y-2 text-center">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              想研究哪只标的或金融问题？
            </h1>
            <p class="text-sm text-muted-foreground">
              直接调用本机 AI 引擎查财报、算估值，生成每项数据可溯源的投研报告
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
                  请先在本机安装并登录 agy 或 codex 命令行工具，再发起研究。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  class="h-7 shrink-0 text-xs"
                  @click="onboardingOpen = true"
                >
                  <Compass class="h-3 w-3" />
                  查看环境检测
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

          <form
            data-testid="new-research-form"
            class="rounded-2xl border bg-card shadow-sm transition-all focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-ring/20"
            @submit.prevent="handleCreateSession"
          >
            <Alert
              v-if="formError"
              variant="destructive"
              data-testid="research-form-error"
              :description="formError"
              class="m-3 mb-0 rounded-xl"
            />

            <textarea
              ref="promptInputRef"
              v-model="researchPrompt"
              data-testid="research-prompt-input"
              aria-label="研究问题"
              rows="3"
              placeholder="例如：对 AAPL 做一次完整基本面与估值分析（Cmd/Ctrl + Enter 开始）"
              class="w-full resize-none rounded-t-2xl border-0 bg-transparent px-4 pb-3 pt-4 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
              @keydown.meta.enter.prevent="handleCreateSession"
              @keydown.ctrl.enter.prevent="handleCreateSession"
            />

            <div class="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t bg-muted/20 px-3 py-2.5">
              <div class="flex flex-wrap items-center gap-2">
                <select
                  v-model="selectedSkillId"
                  data-testid="research-skill-select"
                  aria-label="研究深度"
                  class="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option v-for="skill in skillOptions" :key="skill.value" :value="skill.value">
                    {{ skill.label }}
                  </option>
                </select>

                <select
                  v-model="selectedAgentId"
                  data-testid="research-agent-select"
                  aria-label="AI 引擎"
                  class="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option v-for="opt in agentOptions" :key="opt.id" :value="opt.id">
                    {{ opt.label }}{{ opt.available ? "" : " (未就绪)" }}
                  </option>
                </select>

                <input
                  v-model="researchTicker"
                  data-testid="research-ticker-input"
                  aria-label="标的代号（可选）"
                  type="text"
                  placeholder="标的 (如 AAPL)"
                  class="h-8 w-28 rounded-lg border border-input bg-background px-2.5 text-xs uppercase placeholder:normal-case placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:w-32"
                />
              </div>

              <Button
                type="submit"
                size="sm"
                data-testid="start-research-btn"
                :disabled="submittingSession"
                class="h-8 rounded-lg px-3.5 text-xs"
              >
                <Play class="h-3.5 w-3.5" />
                {{ submittingSession ? "正在启动..." : "开始研究" }}
              </Button>
            </div>
          </form>

          <div data-testid="quick-examples" class="grid gap-2.5 sm:grid-cols-3">
            <button
              v-for="(example, idx) in QUICK_EXAMPLES"
              :key="example.title"
              type="button"
              :data-testid="`quick-example-${idx}`"
              class="group flex flex-col items-start gap-1 rounded-xl border bg-muted/15 p-3.5 text-left transition-colors hover:border-primary/30 hover:bg-muted/40"
              @click="applyQuickExample(example)"
            >
              <div class="flex w-full items-center justify-between gap-1.5">
                <Badge variant="secondary" class="px-1.5 py-0 font-mono text-[10px]">
                  {{ example.ticker }}
                </Badge>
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
        v-else-if="viewState === 'researching' && bridge.activeSession.value"
        data-testid="researching-view"
        class="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6"
      >
        <Alert
          v-if="bridge.apiError.value"
          variant="destructive"
          data-testid="api-error-alert"
          title="连接或请求异常"
          :description="bridge.apiError.value"
          class="rounded-xl"
        />

        <header
          data-testid="researching-header"
          class="flex flex-wrap items-center justify-between gap-3 border-b pb-4"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <Badge v-if="bridge.activeSession.value.ticker" variant="secondary" class="font-mono">
                {{ sanitizeDisplayText(bridge.activeSession.value.ticker) }}
              </Badge>
              <h1 class="truncate text-lg font-semibold tracking-tight text-foreground">
                {{ sanitizeDisplayText(bridge.activeSession.value.title) }}
              </h1>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <Badge
                :variant="sessionStatusVariant(bridge.sessionStatus.value)"
                data-testid="session-status-badge"
              >
                {{ sessionStatusLabel(bridge.sessionStatus.value) }} ·
                {{ bridge.activeSession.value.preferredAgent }}
              </Badge>
              <Badge variant="outline" data-testid="ws-status-badge" class="text-xs font-normal">
                {{ wsStatusLabel(bridge.wsStatus.value) }}
              </Badge>
            </div>
          </div>

          <Button
            v-if="bridge.sessionStatus.value === 'RUNNING'"
            size="sm"
            variant="destructive"
            data-testid="cancel-session-btn"
            @click="handleCancelSession"
          >
            <Square class="h-3.5 w-3.5" />
            停止运行
          </Button>
        </header>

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

        <StageTimeline
          :events="bridge.events.value"
          :session-status="bridge.sessionStatus.value"
          :run-error="bridge.runError.value"
          @select-evidence="openEvidenceById"
        />

        <section
          v-if="bridge.rawTrace.value.trim().length > 0"
          data-testid="live-stream-preview"
          class="space-y-2 rounded-xl border bg-muted/15 p-4"
        >
          <p class="text-xs font-medium text-muted-foreground">AI 实时研究草稿</p>
          <div class="max-h-80 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
            {{ bridge.rawTrace.value }}
          </div>
        </section>

        <RawTraceDrawer
          :raw-trace="bridge.rawTrace.value"
          :thought-trace="bridge.thoughtTrace.value"
          :events="bridge.events.value"
          :default-open="false"
        />
      </div>

      <div v-else-if="bridge.activeSession.value" data-testid="report-view" class="min-h-full">
        <ReportReader
          v-if="bridge.report.value"
          :bundle="bridge.report.value"
          :ticker="bridge.activeSession.value.ticker ?? null"
          :agent-id="bridge.activeSession.value.preferredAgent ?? null"
          :process-evidence-count="processEvidenceCount"
          :denied-count="bridge.deniedTools.value.length"
          @select-citation="openCitationFromSource"
          @select-unused-evidence="openCitationFromEvidence"
          @open-process="processDrawerOpen = true"
        >
          <template #toolbar-status>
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
          </template>
        </ReportReader>

        <div v-else class="mx-auto max-w-2xl space-y-4 px-4 py-12 text-center sm:px-6">
          <div class="flex flex-wrap items-center justify-center gap-2">
            <Badge
              :variant="sessionStatusVariant(bridge.sessionStatus.value)"
              data-testid="session-status-badge"
            >
              {{ sessionStatusLabel(bridge.sessionStatus.value) }} ·
              {{ bridge.activeSession.value.preferredAgent }}
            </Badge>
            <Badge variant="outline" data-testid="ws-status-badge" class="text-xs font-normal">
              {{ wsStatusLabel(bridge.wsStatus.value) }}
            </Badge>
          </div>
          <h2 class="text-lg font-semibold">
            {{ sanitizeDisplayText(bridge.activeSession.value.title) }}
          </h2>
          <p class="text-sm text-muted-foreground">
            当前会话已完成，但尚未生成冻结研报快照。可点击下方按钮查看研究过程与已采集证据。
          </p>
          <Button
            variant="outline"
            size="sm"
            data-testid="open-process-drawer-btn"
            @click="processDrawerOpen = true"
          >
            研究过程与证据 ({{ processEvidenceCount }})
          </Button>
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
          :events="bridge.events.value"
          :session-status="bridge.sessionStatus.value"
          :run-error="bridge.runError.value"
          @select-evidence="openEvidenceById"
        />

        <RawTraceDrawer
          :raw-trace="bridge.rawTrace.value"
          :thought-trace="bridge.thoughtTrace.value"
          :events="bridge.events.value"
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
