<script setup lang="ts">
import AppearanceSettings from "@/components/AppearanceSettings.vue";
import ModelSelector from "@/components/ModelSelector.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type {
  DatasourceConfig,
  McpDiscoveryResponse,
  ModelCatalog,
  PortfolioSnapshot,
  PreflightResponse,
  UpdateDatasourcesRequest,
} from "@anchor/shared";
import {
  ArrowLeft,
  CheckCircle2,
  Cpu,
  Database,
  Lock,
  Palette,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  XCircle,
} from "lucide-vue-next";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";

export type SettingsTab = "acp" | "mcp" | "appearance";

export interface AgentModelState {
  catalog: ModelCatalog | null;
  modelId: string | undefined;
  effortId: string | undefined;
  busy: boolean;
  error: string;
}

interface Props {
  activeTab: SettingsTab;
  preflight: PreflightResponse | null;
  datasources: DatasourceConfig | null;
  loading?: boolean;
  savingDatasources?: boolean;
  preflightError?: string | null;
  connectionError?: string | null;
  datasourceError?: string | null;
  selectedAgentId?: string;
  agentModels?: Record<string, AgentModelState>;
  mcpDiscovery?: McpDiscoveryResponse | null;
  discoveringMcp?: boolean;
  importingLongport?: boolean;
  portfolio?: PortfolioSnapshot | null;
  syncingPortfolio?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  savingDatasources: false,
  preflightError: null,
  connectionError: null,
  datasourceError: null,
  selectedAgentId: "codex",
  agentModels: () => ({}),
  mcpDiscovery: null,
  discoveringMcp: false,
  importingLongport: false,
  portfolio: null,
  syncingPortfolio: false,
});

const emit = defineEmits<{
  back: [];
  "update:activeTab": [tab: SettingsTab];
  refreshPreflight: [];
  refreshDatasources: [];
  discoverMcp: [];
  importLongport: [candidateId: string];
  toggleEngine: [id: string, enabled: boolean];
  selectAgent: [id: string];
  saveDatasources: [payload: UpdateDatasourcesRequest];
  startLongbridgeOAuth: [];
  syncPortfolio: [];
  selectModel: [agentId: "codex" | "agy", value: string];
  selectEffort: [agentId: "codex" | "agy", value: string];
  refreshCatalog: [agentId: "codex" | "agy"];
}>();

const FUYAO_DEFAULT_ENDPOINT_URL = "https://fuyao.aicubes.cn/mcp/a-share";
const FUYAO_PATH_RE = /^\/mcp\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const FUYAO_API_KEY_RE = /^[\x21-\x7e]{1,512}$/;

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || /\s/.test(value[i] ?? "")) {
      return true;
    }
  }
  return false;
}

const searchQuery = ref("");
const longportConfigOpen = ref(false);
const longportEnabled = ref(false);
const longportTransport = ref<"hosted" | "stdio">("stdio");
const longportOAuthToken = ref("");
const longportAppKey = ref("");
const longportAppSecret = ref("");
const longportAccessToken = ref("");
const localValidationError = ref<string | null>(null);

const fuyaoConfigOpen = ref(false);
const fuyaoEnabled = ref(false);
const fuyaoEndpointUrl = ref(FUYAO_DEFAULT_ENDPOINT_URL);
const fuyaoApiKey = ref("");
const fuyaoValidationError = ref<string | null>(null);

watch(
  () => props.datasources,
  (next) => {
    if (next) {
      longportEnabled.value = next.longport.enabled;
      longportTransport.value = next.longport.transport ?? "stdio";
      if (next.fuyao) {
        fuyaoEnabled.value = next.fuyao.enabled;
        fuyaoEndpointUrl.value = next.fuyao.endpointUrl || FUYAO_DEFAULT_ENDPOINT_URL;
      }
    }
  },
  { immediate: true },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && !event.isComposing) {
    emit("back");
  }
}

onMounted(() => {
  emit("refreshDatasources");
  emit("discoverMcp");
  window.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
});

const availableAgentCount = computed(
  () =>
    props.preflight?.agents.filter((agent) => agent.available && agent.enabled !== false).length ??
    0,
);

function handleSaveDatasources(): void {
  localValidationError.value = null;
  const trimmedAppKey = longportAppKey.value.trim();
  const trimmedAppSecret = longportAppSecret.value.trim();
  const trimmedAccessToken = longportAccessToken.value.trim();
  const oauthToken = longportOAuthToken.value.trim();

  const payload: UpdateDatasourcesRequest = {};

  const hasLongportCredentials =
    trimmedAppKey.length > 0 ||
    trimmedAppSecret.length > 0 ||
    trimmedAccessToken.length > 0 ||
    oauthToken.length > 0;
  const enabledChanged =
    props.datasources !== null &&
    (longportEnabled.value !== props.datasources.longport.enabled ||
      longportTransport.value !== (props.datasources.longport.transport ?? "stdio"));

  if (hasLongportCredentials || enabledChanged || longportEnabled.value) {
    payload.longport = {
      enabled: longportEnabled.value,
      transport: longportTransport.value,
      ...(oauthToken && longportTransport.value === "hosted"
        ? { oauthAccessToken: oauthToken }
        : {}),
      ...(longportTransport.value === "stdio" && trimmedAppKey.length > 0
        ? { appKey: trimmedAppKey }
        : {}),
      ...(longportTransport.value === "stdio" && trimmedAppSecret.length > 0
        ? { appSecret: trimmedAppSecret }
        : {}),
      ...(longportTransport.value === "stdio" && trimmedAccessToken.length > 0
        ? { accessToken: trimmedAccessToken }
        : {}),
    };
  }

  if (payload.longport === undefined) {
    localValidationError.value = "请更新 Longbridge 配置项。";
    return;
  }

  emit("saveDatasources", payload);
  longportAppKey.value = "";
  longportAppSecret.value = "";
  longportAccessToken.value = "";
  longportOAuthToken.value = "";
}

function validateFuyaoEndpointInput(rawUrl: string): string | null {
  if (!rawUrl || rawUrl.length > 256 || hasControlOrSpace(rawUrl)) {
    return "请输入合法的同花顺扶摇官方 HTTPS 服务地址（仅支持 fuyao.aicubes.cn 官方只读路径，不支持端口、查询参数或特殊字符）。";
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "请输入合法的同花顺扶摇官方 HTTPS 服务地址（仅支持 fuyao.aicubes.cn 官方只读路径，不支持端口、查询参数或特殊字符）。";
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "fuyao.aicubes.cn" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.pathname.length > 128 ||
    !FUYAO_PATH_RE.test(parsed.pathname)
  ) {
    return "请输入合法的同花顺扶摇官方 HTTPS 服务地址（仅支持 fuyao.aicubes.cn 官方只读路径，不支持端口、查询参数或特殊字符）。";
  }
  return null;
}

const fuyaoRuntimeState = computed(() => props.datasources?.fuyao?.runtime?.state);

const fuyaoStatusLabel = computed(() => {
  switch (fuyaoRuntimeState.value) {
    case "ready":
      return "已连接";
    case "connecting":
      return "连接中";
    case "unauthorized":
      return "鉴权失败";
    case "unavailable":
      return "服务不可用";
    case "disabled":
      return "已停用";
    default:
      return props.datasources?.fuyao?.configured ? "已配置" : "未连接";
  }
});

const fuyaoStatusBadgeClass = computed(() => {
  switch (fuyaoRuntimeState.value) {
    case "ready":
      return "bg-primary/10 text-primary";
    case "connecting":
      return "bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "unauthorized":
    case "unavailable":
      return "bg-destructive/10 text-destructive";
    default:
      return "bg-muted text-muted-foreground";
  }
});

const fuyaoStatusDotClass = computed(() => {
  switch (fuyaoRuntimeState.value) {
    case "ready":
      return "bg-primary";
    case "connecting":
      return "bg-amber-500";
    case "unauthorized":
    case "unavailable":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
});

function handleSaveFuyao(): void {
  fuyaoValidationError.value = null;
  const trimmedEndpoint = fuyaoEndpointUrl.value.trim() || FUYAO_DEFAULT_ENDPOINT_URL;
  const endpointErr = validateFuyaoEndpointInput(trimmedEndpoint);
  if (endpointErr) {
    fuyaoValidationError.value = endpointErr;
    return;
  }

  const trimmedApiKey = fuyaoApiKey.value.trim();
  if (trimmedApiKey.length > 0 && !FUYAO_API_KEY_RE.test(trimmedApiKey)) {
    fuyaoValidationError.value =
      "API Key 仅支持可见 ASCII 字符且不能包含空格或换行，长度不超过 512。";
    return;
  }

  const payload: UpdateDatasourcesRequest = {
    fuyao: {
      enabled: fuyaoEnabled.value,
      endpointUrl: trimmedEndpoint,
      ...(trimmedApiKey.length > 0 ? { apiKey: trimmedApiKey } : {}),
    },
  };

  emit("saveDatasources", payload);
  fuyaoApiKey.value = "";
}

const navItems: ReadonlyArray<{
  id: SettingsTab;
  label: string;
  subtitle: string;
  keywords: string;
}> = [
  {
    id: "acp",
    label: "分析模型",
    subtitle: "本地模型与推理深度",
    keywords: "acp agent engine codex agy antigravity model effort 引擎 模型 推理",
  },
  {
    id: "mcp",
    label: "连接器 (Connectors)",
    subtitle: "账户持仓与数据源",
    keywords:
      "connector mcp datasource portfolio yahoo longbridge longport oauth fuyao 同花顺 扶摇 持仓 账户 连接器 行情 数据源",
  },
  {
    id: "appearance",
    label: "外观与习惯",
    subtitle: "主题风格与涨跌色",
    keywords: "appearance theme dark light color red green 外观 主题 深色 浅色 红涨绿跌",
  },
];

const filteredNavItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return navItems;
  return navItems.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q) ||
      item.keywords.includes(q),
  );
});

watch(filteredNavItems, (items) => {
  const first = items[0];
  if (first && !items.some((item) => item.id === props.activeTab)) {
    emit("update:activeTab", first.id);
  }
});
</script>

<template>
  <div
    data-testid="settings-page"
    class="flex h-[100dvh] w-full flex-col overflow-hidden bg-background text-foreground sm:flex-row"
  >
    <!-- Mercury-style Left Settings Rail -->
    <aside class="flex shrink-0 flex-col border-b border-border/60 bg-muted/35 sm:w-64 sm:border-b-0 sm:border-r">
      <div class="flex h-14 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="onboarding-continue-btn"
          class="h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-foreground hover:bg-muted"
          @click="emit('back')"
        >
          <ArrowLeft class="h-3.5 w-3.5" />
          <span>返回工作台</span>
        </Button>
      </div>

      <div class="flex flex-col gap-3 p-3">
        <div class="relative hidden sm:block">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            v-model="searchQuery"
            type="text"
            aria-label="搜索设置"
            placeholder="搜索设置项…"
            class="h-8 w-full rounded-lg border border-border/70 bg-background pl-8 pr-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>

        <nav aria-label="设置分组" class="no-scrollbar flex gap-1 overflow-x-auto sm:flex-col">
          <button
            v-for="item in filteredNavItems"
            :key="item.id"
            type="button"
            :data-testid="'settings-tab-' + item.id"
            class="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors sm:w-full"
            :class="
              activeTab === item.id
                ? 'bg-accent/70 text-accent-foreground ring-1 ring-primary/15'
                : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
            "
            @click="emit('update:activeTab', item.id)"
          >
            <Cpu v-if="item.id === 'acp'" class="size-4 shrink-0" :class="activeTab === item.id ? 'text-primary' : ''" />
            <Database v-else-if="item.id === 'mcp'" class="size-4 shrink-0" :class="activeTab === item.id ? 'text-primary' : ''" />
            <Palette v-else class="size-4 shrink-0" :class="activeTab === item.id ? 'text-primary' : ''" />
            <div class="min-w-0">
              <p class="truncate text-xs font-medium">{{ item.label }}</p>
              <p class="hidden truncate text-[10px] text-muted-foreground sm:block">{{ item.subtitle }}</p>
            </div>
            <span
              v-if="item.id === 'mcp' && !props.datasources?.longport.configured"
              class="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
            />
          </button>
        </nav>
      </div>

      <div class="mt-auto hidden border-t border-border/60 px-4 py-3 text-[11px] text-muted-foreground sm:block">
        <p>按 <kbd class="rounded border border-border/70 bg-background px-1 font-mono text-[10px]">Esc</kbd> 返回研究工作台</p>
      </div>
    </aside>

    <!-- Spacious Full-Page Settings Canvas -->
    <main class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-3xl px-5 py-6 sm:px-10 sm:py-8">
        <!-- ACP Tab -->
        <div v-if="activeTab === 'acp'" data-testid="onboarding-wizard" class="space-y-6">
          <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-4">
            <div class="space-y-1">
              <h1 class="research-heading text-xl font-semibold tracking-tight text-foreground">分析模型</h1>
              <p class="text-xs text-muted-foreground">
                管理本机已登录的分析引擎，为每个引擎独立配置默认模型与推理深度。
              </p>
            </div>
            <div class="flex items-center gap-2">
              <Badge v-if="preflight" :variant="availableAgentCount > 0 ? 'secondary' : 'destructive'" class="text-[11px]">
                {{ availableAgentCount }} / {{ preflight.agents.length }} 就绪
              </Badge>
              <Button
                variant="outline"
                size="sm"
                data-testid="onboarding-refresh-btn"
                :disabled="loading"
                class="h-8 gap-1.5 px-3 text-xs"
                @click="emit('refreshPreflight')"
              >
                <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
                <span>重新检测</span>
              </Button>
            </div>
          </header>

          <Alert
            v-if="connectionError"
            variant="destructive"
            data-testid="onboarding-connection-alert"
            title="本地连接异常"
            :description="connectionError"
          />
          <Alert
            v-else-if="preflightError"
            variant="destructive"
            data-testid="onboarding-error-alert"
            title="环境检测失败"
            :description="preflightError"
          />

          <section class="space-y-3" data-testid="onboarding-agents">
            <div v-if="!preflight" class="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
              {{ loading ? "正在检测本机 ACP 引擎..." : "尚未获取本机引擎预检信息。" }}
            </div>

            <div v-else class="space-y-4">
              <article
                v-for="agent in preflight.agents"
                :key="agent.id"
                :data-testid="`onboarding-agent-${agent.id}`"
                class="mercury-surface overflow-hidden transition-colors"
                :class="
                  selectedAgentId === agent.id && agent.enabled !== false
                    ? 'border-primary/40 ring-1 ring-primary/15'
                    : ''
                "
              >
                <div class="flex items-start justify-between gap-4 px-5 py-4">
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <CheckCircle2 v-if="agent.available" class="size-4 shrink-0 text-primary" />
                      <XCircle v-else class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span class="whitespace-nowrap text-sm font-semibold text-foreground">{{ agent.name ?? agent.id }}</span>
                      <Badge
                        :data-testid="`onboarding-agent-status-${agent.id}`"
                        :variant="agent.available ? 'secondary' : 'outline'"
                        class="shrink-0 whitespace-nowrap text-[10px]"
                      >
                        {{ agent.available ? "就绪" : "未检测到" }}
                      </Badge>
                      <Badge
                        v-if="selectedAgentId === agent.id && agent.enabled !== false"
                        variant="default"
                        class="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]"
                      >
                        当前默认
                      </Badge>
                    </div>
                    <p v-if="agent.authenticatedHint" class="text-xs leading-relaxed text-muted-foreground">
                      {{ agent.authenticatedHint }}
                    </p>
                  </div>

                  <div class="flex shrink-0 items-center gap-3 pt-0.5">
                    <Button
                      v-if="agent.available && agent.enabled !== false && selectedAgentId !== agent.id"
                      type="button"
                      size="sm"
                      variant="outline"
                      :data-testid="`set-default-agent-${agent.id}`"
                      class="h-7 px-2.5 text-[11px]"
                      @click="emit('selectAgent', agent.id)"
                    >
                      设为默认
                    </Button>

                    <label
                      v-if="agent.id === 'agy' || agent.id === 'codex'"
                      class="inline-flex cursor-pointer items-center gap-2 text-xs font-medium"
                    >
                      <span class="text-[11px] text-muted-foreground">{{ agent.enabled === false ? "已停用" : "已启用" }}</span>
                      <span class="relative inline-flex h-5 w-9 items-center">
                        <input
                          type="checkbox"
                          :checked="agent.enabled !== false"
                          class="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                          @change="emit('toggleEngine', agent.id, ($event.target as HTMLInputElement).checked)"
                        />
                        <span class="h-5 w-9 rounded-full bg-muted transition-colors peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
                        <span class="pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4" />
                      </span>
                    </label>
                  </div>
                </div>

                <div
                  v-if="agent.available && agent.enabled !== false && (agent.id === 'codex' || agent.id === 'agy')"
                  :data-testid="`${agent.id}-agent-model-config`"
                  class="border-t border-border/60 bg-muted/15 px-5 py-3.5"
                >
                  <ModelSelector
                    layout="inline"
                    :catalog="agentModels[agent.id]?.catalog ?? null"
                    :model-id="agentModels[agent.id]?.modelId"
                    :effort-id="agentModels[agent.id]?.effortId"
                    :busy="agentModels[agent.id]?.busy ?? false"
                    :error="agentModels[agent.id]?.error ?? ''"
                    @model="emit('selectModel', agent.id, $event)"
                    @effort="emit('selectEffort', agent.id, $event)"
                    @refresh="emit('refreshCatalog', agent.id)"
                  />
                </div>
              </article>
            </div>

            <Alert
              v-if="preflight && availableAgentCount === 0"
              variant="destructive"
              data-testid="onboarding-no-agent-alert"
              title="未检测到可用的 AI 引擎"
              description="请先在本机安装并登录 codex 或 agy 命令行工具，然后点击“重新检测”。"
            />
          </section>

          <button
            type="button"
            data-testid="onboarding-configure-datasource-btn"
            class="sr-only"
            @click="emit('update:activeTab', 'mcp')"
          >
            管理连接器
          </button>
        </div>

        <!-- MCP Data Sources Tab -->
        <form
          v-else-if="activeTab === 'mcp'"
          data-testid="datasource-settings"
          class="space-y-6"
          @submit.prevent="handleSaveDatasources"
        >
          <header class="mercury-glass sticky top-0 z-10 -mx-2 flex flex-wrap items-center justify-between gap-3 border-b px-2 pb-4 pt-1">
            <div class="space-y-0.5">
              <h1 class="editorial-heading text-2xl font-medium tracking-tight text-foreground">连接器 (Connectors)</h1>
              <p class="text-xs text-muted-foreground">
                连接券商账户（只读持仓）与市场数据源，让投研结论结合你的真实仓位。
              </p>
            </div>
            <div class="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="refresh-datasources-btn"
                class="h-8 gap-1.5 text-xs"
                @click="emit('refreshDatasources')"
              >
                <RefreshCw class="size-3.5" />
                刷新
              </Button>
              <Button type="submit" size="sm" data-testid="save-datasources-btn" :disabled="savingDatasources" class="h-8 px-3.5 text-xs">
                {{ savingDatasources ? "保存中..." : "保存配置" }}
              </Button>
            </div>
          </header>

          <div
            data-testid="datasource-security-notice"
            class="flex items-center gap-2 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-2.5 text-[11px] text-muted-foreground"
          >
            <ShieldCheck class="size-4 shrink-0 text-primary" />
            <span>安全保护：所有外部行情源均经只读白名单过滤，物理禁止下单与资金操作，授权凭证仅保存在本机。</span>
          </div>

          <Alert
            v-if="localValidationError || datasourceError"
            variant="destructive"
            data-testid="datasource-error-alert"
            title="配置保存失败"
            :description="localValidationError ?? datasourceError ?? ''"
          />

          <div class="space-y-5">
            <!-- 2-Column Connectors Catalog Grid (Linear / Notion / Mercury style) -->
            <div class="grid gap-3.5 lg:grid-cols-2">
              <!-- Yahoo Finance Connector Card -->
              <article
                data-testid="datasource-yahoo-section"
                class="mercury-surface flex flex-col justify-between gap-4 p-5 transition-colors hover:border-border"
              >
                <div class="space-y-2.5">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 font-mono text-xs font-bold text-primary">
                        YF
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-foreground">Yahoo Finance</p>
                        <p class="truncate text-[11px] text-muted-foreground">内置行情源</p>
                      </div>
                    </div>
                    <span class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                      <span class="h-1.5 w-1.5 rounded-full bg-primary" />
                      {{ datasources?.yahoo.enabled !== false ? "已启用" : "未启用" }}
                    </span>
                  </div>
                  <p class="text-xs leading-relaxed text-muted-foreground">
                    免费提供美港股实时报价、历史走势与基础估值指标，开箱即用。
                  </p>
                </div>
                <div class="flex items-center justify-between border-t border-border/50 pt-3 text-[11px] text-muted-foreground">
                  <span>只读 · 无需授权</span>
                  <span class="font-medium text-foreground/70">默认开启</span>
                </div>
              </article>

              <!-- Longbridge Connector Card -->
              <article
                data-testid="datasource-longport-section"
                class="mercury-surface flex flex-col justify-between gap-4 p-5 transition-colors"
                :class="
                  datasources?.longport.configured
                    ? 'border-primary/35'
                    : 'hover:border-border'
                "
              >
                <div class="space-y-2.5">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 font-mono text-xs font-bold text-primary">
                        LB
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-foreground">Longbridge 长桥</p>
                        <p class="truncate text-[11px] text-muted-foreground">
                          {{ datasources?.longport.runtime?.reachable ? `已连接 · ${datasources.longport.runtime.tools.length} 项只读接口` : "券商行情与只读持仓" }}
                        </p>
                      </div>
                    </div>
                    <span
                      data-testid="longport-status-badge"
                      class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
                      :class="
                        datasources?.longport.configured
                          ? 'bg-primary/10 text-primary'
                          : 'bg-muted text-muted-foreground'
                      "
                    >
                      <span
                        class="h-1.5 w-1.5 rounded-full"
                        :class="datasources?.longport.configured ? 'bg-primary' : 'bg-muted-foreground/50'"
                      />
                      <span>{{ datasources?.longport.configured ? "已连接" : "未连接" }}</span>
                      <span v-if="datasources?.longport.configured" class="sr-only">
                        configured ({{ datasources?.longport.masked || "****" }})
                      </span>
                    </span>
                  </div>
                  <p class="text-xs leading-relaxed text-muted-foreground">
                    接入官方只读行情、财务报表与个人持仓，物理禁止下单与资金操作。
                  </p>
                </div>

                <div class="flex items-center justify-between gap-2 border-t border-border/50 pt-3">
                  <Button
                    v-if="datasources?.longport.configured"
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="sync-portfolio-btn"
                    :disabled="syncingPortfolio"
                    class="h-7 gap-1 px-2 text-[11px] text-primary hover:bg-primary/10"
                    @click="emit('syncPortfolio')"
                  >
                    <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': syncingPortfolio }" />
                    {{ syncingPortfolio ? "同步中..." : portfolio?.positions.length ? `已同步 ${portfolio.positions.length} 只持仓` : "同步持仓" }}
                  </Button>
                  <span v-else class="text-[11px] text-muted-foreground">支持 OAuth 一键扫码</span>

                  <Button
                    type="button"
                    size="sm"
                    :variant="longportConfigOpen ? 'secondary' : 'outline'"
                    data-testid="toggle-longport-config-btn"
                    class="h-7 px-2.5 text-[11px]"
                    @click="longportConfigOpen = !longportConfigOpen"
                  >
                    {{ longportConfigOpen ? "收起配置" : datasources?.longport.configured ? "管理" : "连接" }}
                  </Button>
                </div>
              </article>

              <!-- Tonghuashun Fuyao Connector Card -->
              <article
                data-testid="datasource-fuyao-section"
                class="mercury-surface flex flex-col justify-between gap-4 p-5 transition-colors"
                :class="
                  datasources?.fuyao?.runtime?.reachable
                    ? 'border-primary/35'
                    : 'hover:border-border'
                "
              >
                <div class="space-y-2.5">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 font-mono text-xs font-bold text-primary">
                        FY
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-foreground">同花顺扶摇</p>
                        <p class="truncate text-[11px] text-muted-foreground">
                          {{
                            datasources?.fuyao?.runtime?.reachable
                              ? `已连接 · ${datasources.fuyao.runtime.tools.length} 项只读能力`
                              : "A 股官方三表与公告解读"
                          }}
                        </p>
                      </div>
                    </div>
                    <span
                      data-testid="fuyao-status-badge"
                      class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
                      :class="fuyaoStatusBadgeClass"
                    >
                      <span class="h-1.5 w-1.5 rounded-full" :class="fuyaoStatusDotClass" />
                      <span>{{ fuyaoStatusLabel }}</span>
                    </span>
                  </div>
                  <p class="text-xs leading-relaxed text-muted-foreground">
                    接入同花顺扶摇官方只读数据服务，补充 A 股财务三表、估值与公告深度解读，物理禁止下单与资金操作。
                  </p>
                </div>

                <div class="flex items-center justify-between gap-2 border-t border-border/50 pt-3">
                  <span class="text-[11px] text-muted-foreground">
                    {{
                      datasources?.fuyao?.runtime?.reachable
                        ? `只读已就绪 · ${datasources.fuyao.runtime.tools.length} 项能力`
                        : "可选 · API Key 接入"
                    }}
                  </span>

                  <Button
                    type="button"
                    size="sm"
                    :variant="fuyaoConfigOpen ? 'secondary' : 'outline'"
                    data-testid="toggle-fuyao-config-btn"
                    class="h-7 px-2.5 text-[11px]"
                    @click="fuyaoConfigOpen = !fuyaoConfigOpen"
                  >
                    {{ fuyaoConfigOpen ? "收起配置" : datasources?.fuyao?.configured ? "管理" : "配置" }}
                  </Button>
                </div>
              </article>

              <!-- Upcoming Connector: Interactive Brokers -->
              <article class="flex flex-col justify-between gap-4 rounded-xl border border-dashed border-border/70 bg-muted/15 p-4 opacity-75">
                <div class="space-y-2.5">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted font-mono text-xs font-bold text-muted-foreground">
                        IB
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-foreground">Interactive Brokers</p>
                        <p class="truncate text-[11px] text-muted-foreground">盈透证券账户</p>
                      </div>
                    </div>
                    <span class="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      即将支持
                    </span>
                  </div>
                  <p class="text-xs leading-relaxed text-muted-foreground">
                    只读同步美港股、期权持仓与全球资产组合权重。
                  </p>
                </div>
                <div class="border-t border-border/40 pt-3 text-[11px] text-muted-foreground">
                  规划中 · 只读 Flex / Client Portal
                </div>
              </article>

              <!-- Upcoming Connector: Futu / Moomoo -->
              <article class="flex flex-col justify-between gap-4 rounded-xl border border-dashed border-border/70 bg-muted/15 p-4 opacity-75">
                <div class="space-y-2.5">
                  <div class="flex min-w-0 items-start justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted font-mono text-xs font-bold text-muted-foreground">
                        FT
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-foreground">富途 / Moomoo</p>
                        <p class="truncate text-[11px] text-muted-foreground">本地 OpenD 网关</p>
                      </div>
                    </div>
                    <span class="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      即将支持
                    </span>
                  </div>
                  <p class="text-xs leading-relaxed text-muted-foreground">
                    通过本机只读网关接入港美股持仓、自选与行情数据。
                  </p>
                </div>
                <div class="border-t border-border/40 pt-3 text-[11px] text-muted-foreground">
                  规划中 · 本机只读接入
                </div>
              </article>
            </div>

            <!-- Independent Tonghuashun Fuyao Configuration Drawer -->
            <section
              v-if="fuyaoConfigOpen"
              data-testid="fuyao-config-drawer"
              class="divide-y divide-border/60 rounded-xl border border-border/80 bg-card"
            >
              <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div>
                  <p class="text-xs font-semibold text-foreground">同花顺扶摇连接配置</p>
                  <p
                    v-if="datasources?.fuyao?.runtime?.guidance"
                    data-testid="fuyao-runtime"
                    class="mt-0.5 text-[11px] text-muted-foreground"
                  >
                    {{ datasources.fuyao.runtime.guidance }}
                  </p>
                </div>
                <label class="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
                  <span class="text-[11px] text-muted-foreground">{{ fuyaoEnabled ? "已启用" : "已停用" }}</span>
                  <span class="relative inline-flex h-5 w-9 items-center">
                    <input
                      v-model="fuyaoEnabled"
                      data-testid="fuyao-enabled-toggle"
                      type="checkbox"
                      class="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                    />
                    <span class="h-5 w-9 rounded-full bg-muted transition-colors peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
                    <span class="pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4" />
                  </span>
                </label>
              </div>

              <div class="space-y-3.5 px-5 py-4">
                <Alert
                  v-if="fuyaoValidationError"
                  variant="destructive"
                  data-testid="fuyao-error-alert"
                  title="同花顺扶摇配置校验失败"
                  :description="fuyaoValidationError"
                />

                <div class="grid gap-3 sm:grid-cols-2">
                  <div class="space-y-1">
                    <label for="settings-fuyao-endpoint" class="text-[11px] font-medium text-muted-foreground">
                      官方服务地址
                    </label>
                    <input
                      id="settings-fuyao-endpoint"
                      v-model="fuyaoEndpointUrl"
                      data-testid="fuyao-endpoint-input"
                      type="url"
                      autocomplete="off"
                      placeholder="https://fuyao.aicubes.cn/mcp/a-share"
                      class="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      @keydown.enter.prevent="handleSaveFuyao"
                    />
                    <p class="text-[10px] text-muted-foreground">
                      仅支持 fuyao.aicubes.cn 官方只读 HTTPS 服务地址，禁止重定向与第三方域名。
                    </p>
                  </div>

                  <div class="space-y-1">
                    <label for="settings-fuyao-apikey" class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Lock class="size-3 shrink-0" />
                      <span class="truncate">同花顺扶摇 API Key</span>
                    </label>
                    <input
                      id="settings-fuyao-apikey"
                      v-model="fuyaoApiKey"
                      data-testid="fuyao-api-key-input"
                      type="password"
                      autocomplete="off"
                      :placeholder="datasources?.fuyao?.configured ? '已配置（****，留空保持不变）' : '输入同花顺扶摇 API Key'"
                      class="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      @keydown.enter.prevent="handleSaveFuyao"
                    />
                    <p class="text-[10px] text-muted-foreground">
                      密钥仅保存在本机凭证文件，保存后自动清空明文输入框且不回传明文。
                    </p>
                  </div>
                </div>

                <div class="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    data-testid="save-fuyao-btn"
                    :disabled="savingDatasources"
                    class="h-8 px-3.5 text-xs"
                    @click="handleSaveFuyao"
                  >
                    {{ savingDatasources ? "保存中..." : "保存同花顺扶摇配置" }}
                  </Button>
                </div>
              </div>
            </section>

            <!-- Built-in Free Multi-Market Data Sources (Read-Only Status Cards) -->
            <section
              v-if="datasources?.freeMarketSources && datasources.freeMarketSources.length > 0"
              data-testid="datasource-free-sources-section"
              class="space-y-3 rounded-xl border border-border/80 bg-card p-5"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p class="text-sm font-semibold text-foreground">免费多市场行情源（内置免密钥）</p>
                  <p class="mt-0.5 text-xs text-muted-foreground">
                    免配置开箱即用，按标的所属市场自动路由并在上游波动时自动降级。
                  </p>
                </div>
                <span class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
                  免配置 · 自动降级
                </span>
              </div>

              <div class="grid gap-2.5 sm:grid-cols-2">
                <article
                  v-for="source in datasources.freeMarketSources"
                  :key="source.id"
                  :data-testid="`free-market-source-${source.id}`"
                  class="flex flex-col justify-between gap-2.5 rounded-lg border border-border/60 bg-muted/15 p-3.5"
                >
                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="truncate text-xs font-semibold text-foreground">{{ source.name }}</span>
                      <span
                        class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                        :class="
                          source.enabled
                            ? 'bg-primary/10 text-primary'
                            : 'bg-muted text-muted-foreground'
                        "
                      >
                        <span
                          class="h-1.5 w-1.5 rounded-full"
                          :class="source.enabled ? 'bg-primary' : 'bg-muted-foreground/50'"
                        />
                        {{ source.enabled ? "已启用" : "未启用" }}
                      </span>
                    </div>
                    <div class="flex flex-wrap items-center gap-1">
                      <span
                        v-for="market in source.markets"
                        :key="`${source.id}-m-${market}`"
                        class="rounded border border-border/70 bg-background px-1.5 py-0.5 text-[10px] text-foreground/80"
                      >
                        {{ market }}
                      </span>
                      <span
                        v-for="cap in source.capabilities ?? []"
                        :key="`${source.id}-c-${cap}`"
                        class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {{ cap }}
                      </span>
                    </div>
                  </div>
                  <p v-if="source.description" class="text-[11px] leading-relaxed text-muted-foreground">
                    {{ source.description }}
                  </p>
                </article>
              </div>
            </section>

            <!-- Flat, Focused Longbridge Configuration Drawer (shown when managing or not yet configured) -->
            <section
              v-if="longportConfigOpen || !datasources?.longport.configured"
              data-testid="longport-config-drawer"
              class="divide-y divide-border/60 rounded-xl border border-border/80 bg-card"
            >
              <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div>
                  <p class="text-xs font-semibold text-foreground">Longbridge 连接配置</p>
                  <p v-if="datasources?.longport.runtime" data-testid="longport-runtime" class="mt-0.5 text-[11px] text-muted-foreground">
                    {{ datasources.longport.runtime.guidance }}
                  </p>
                </div>
                <label class="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
                  <span class="text-[11px] text-muted-foreground">{{ longportEnabled ? "已启用" : "已停用" }}</span>
                  <span class="relative inline-flex h-5 w-9 items-center">
                    <input
                      v-model="longportEnabled"
                      data-testid="longport-enabled-toggle"
                      type="checkbox"
                      class="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                    />
                    <span class="h-5 w-9 rounded-full bg-muted transition-colors peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
                    <span class="pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4" />
                  </span>
                </label>
              </div>

              <div v-if="longportEnabled || datasources?.longport.configured" class="space-y-3.5 px-5 py-4">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <label for="longport-transport-select" class="text-xs font-medium text-foreground">接入方式</label>
                  <select
                    id="longport-transport-select"
                    v-model="longportTransport"
                    data-testid="longport-transport"
                    class="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="hosted">官方在线 OAuth（推荐）</option>
                    <option value="stdio">本机兼容程序（三项凭证）</option>
                  </select>
                </div>

                <div v-if="longportTransport === 'hosted'" class="space-y-2.5">
                  <div class="flex flex-wrap items-center gap-2">
                    <input
                      v-model="longportOAuthToken"
                      data-testid="longport-oauth-token-input"
                      type="password"
                      autocomplete="off"
                      :placeholder="datasources?.longport.configured ? '已授权（留空保持不变，输入新令牌可更新）' : '输入授权 Access Token 或点击右侧扫码连接'"
                      class="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <button
                      type="button"
                      data-testid="longport-oauth-connect"
                      class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-primary/40 bg-background px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
                      @click="emit('startLongbridgeOAuth')"
                    >
                      扫码连接
                    </button>
                  </div>
                </div>

                <div v-else class="grid gap-3 sm:grid-cols-3">
                  <div class="space-y-1">
                    <label for="settings-lp-key" class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Lock class="size-3 shrink-0" /> <span class="truncate">LONGPORT_APP_KEY</span>
                    </label>
                    <input
                      id="settings-lp-key"
                      v-model="longportAppKey"
                      data-testid="longport-app-key-input"
                      type="password"
                      autocomplete="off"
                      :placeholder="datasources?.longport.configured ? '已配置（****）' : '输入 App Key'"
                      class="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <div class="space-y-1">
                    <label for="settings-lp-secret" class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Lock class="size-3 shrink-0" /> <span class="truncate">LONGPORT_APP_SECRET</span>
                    </label>
                    <input
                      id="settings-lp-secret"
                      v-model="longportAppSecret"
                      data-testid="longport-app-secret-input"
                      type="password"
                      autocomplete="off"
                      :placeholder="datasources?.longport.configured ? '已配置（****）' : '输入 App Secret'"
                      class="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <div class="space-y-1">
                    <label for="settings-lp-token" class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Lock class="size-3 shrink-0" /> <span class="truncate">LONGPORT_ACCESS_TOKEN</span>
                    </label>
                    <input
                      id="settings-lp-token"
                      v-model="longportAccessToken"
                      data-testid="longport-access-token-input"
                      type="password"
                      autocomplete="off"
                      :placeholder="datasources?.longport.configured ? '已配置（****）' : '输入 Access Token'"
                      class="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                </div>
              </div>

              <div class="px-5 py-3 text-xs">
                <details data-testid="mcp-discovery-panel" class="group">
                  <summary class="flex cursor-pointer items-center justify-between text-[11px] text-muted-foreground hover:text-foreground">
                    <span>高级：本机 Agent MCP 自动发现与只读白名单（{{ datasources?.longport.readOnlyAllowlist?.length ?? 0 }} 项）</span>
                  </summary>
                  <div class="mt-3 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span class="text-[11px] text-muted-foreground">
                        {{
                          mcpDiscovery
                            ? `已扫描 ${mcpDiscovery.scannedAgents.join(" / ") || "本机配置"} · ${mcpDiscovery.longportCandidates.length > 0 ? `发现 ${mcpDiscovery.longportCandidates.length} 项` : "未发现已配置项"}`
                            : "点击右侧扫描本机 Agent 配置"
                        }}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="discover-mcp-btn"
                        :disabled="discoveringMcp"
                        class="h-7 gap-1 px-2 text-[11px]"
                        @click="emit('discoverMcp')"
                      >
                        <RefreshCw class="h-3 w-3" :class="discoveringMcp ? 'animate-spin' : ''" />
                        {{ discoveringMcp ? "扫描中..." : "重新扫描" }}
                      </Button>
                    </div>
                    <div v-if="mcpDiscovery && mcpDiscovery.longportCandidates.length > 0" class="space-y-1.5">
                      <div
                        v-for="cand in mcpDiscovery.longportCandidates"
                        :key="cand.id"
                        class="flex items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/[0.04] px-3 py-2"
                      >
                        <span class="text-[11px] font-medium">{{ cand.sourceAgent }} · {{ cand.serverName }}</span>
                        <Button
                          v-if="cand.importable"
                          type="button"
                          size="sm"
                          :disabled="importingLongport"
                          class="h-7 px-2.5 text-[11px]"
                          @click="emit('importLongport', cand.id)"
                        >
                          一键导入
                        </Button>
                      </div>
                    </div>
                    <div
                      v-if="datasources?.longport.readOnlyAllowlist && datasources.longport.readOnlyAllowlist.length > 0"
                      data-testid="longport-allowlist"
                      class="flex flex-wrap gap-1"
                    >
                      <Badge
                        v-for="tool in datasources.longport.readOnlyAllowlist"
                        :key="tool"
                        variant="secondary"
                        class="font-mono text-[10px]"
                      >
                        {{ tool }}
                      </Badge>
                    </div>
                  </div>
                </details>
              </div>
            </section>
          </div>
        </form>

        <!-- Appearance Tab -->
        <div v-else class="space-y-6">
          <header class="space-y-1 border-b border-border/60 pb-4">
            <h1 class="research-heading text-xl font-semibold tracking-tight text-foreground">外观与习惯</h1>
            <p class="text-xs text-muted-foreground">调整界面主题与美港股 / A 股行情涨跌色，所有更改即时生效。</p>
          </header>
          <div class="rounded-2xl border border-border/80 bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <AppearanceSettings />
          </div>
        </div>
      </div>
    </main>
  </div>
</template>
