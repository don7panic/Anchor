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
  selectModel: [agentId: "codex" | "agy", value: string];
  selectEffort: [agentId: "codex" | "agy", value: string];
  refreshCatalog: [agentId: "codex" | "agy"];
}>();

const searchQuery = ref("");
const longportEnabled = ref(false);
const longportTransport = ref<"hosted" | "stdio">("stdio");
const longportOAuthToken = ref("");
const longportAppKey = ref("");
const longportAppSecret = ref("");
const longportAccessToken = ref("");
const localValidationError = ref<string | null>(null);

watch(
  () => props.datasources,
  (next) => {
    if (next) {
      longportEnabled.value = next.longport.enabled;
      longportTransport.value = next.longport.transport ?? "stdio";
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

const navItems: ReadonlyArray<{
  id: SettingsTab;
  label: string;
  subtitle: string;
  keywords: string;
}> = [
  {
    id: "acp",
    label: "AI 引擎 (ACP)",
    subtitle: "本机代理与专属模型",
    keywords: "acp agent engine codex agy antigravity model effort 引擎 模型 推理",
  },
  {
    id: "mcp",
    label: "数据源 (MCP)",
    subtitle: "行情、财报与凭证",
    keywords: "mcp datasource yahoo longbridge longport 行情 财报 凭证 数据源",
  },
  {
    id: "appearance",
    label: "界面与偏好",
    subtitle: "主题与涨跌色",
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
    <!-- Orca-style Left Settings Rail -->
    <aside class="flex shrink-0 flex-col border-b border-border/60 bg-muted/30 sm:w-64 sm:border-b-0 sm:border-r">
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
            placeholder="搜索设置 (ACP / MCP)…"
            class="h-8 w-full rounded-lg border border-border/70 bg-background pl-8 pr-2.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>

        <nav aria-label="设置分组" class="flex gap-1 overflow-x-auto sm:flex-col">
          <button
            v-for="item in filteredNavItems"
            :key="item.id"
            type="button"
            :data-testid="'settings-tab-' + item.id"
            class="flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors sm:w-full"
            :class="
              activeTab === item.id
                ? 'bg-card text-foreground shadow-sm ring-1 ring-border/70'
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
              <h1 class="research-heading text-xl font-semibold tracking-tight text-foreground">AI 引擎 (ACP)</h1>
              <p class="text-xs text-muted-foreground">
                管理本机已安装的 ACP 代理引擎，每个引擎独立绑定各自的可用模型与推理强度。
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
                class="overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors"
                :class="
                  selectedAgentId === agent.id && agent.enabled !== false
                    ? 'border-primary/40 ring-1 ring-primary/15'
                    : 'border-border/80'
                "
              >
                <div class="flex items-start justify-between gap-4 p-5">
                  <div class="min-w-0 flex-1 space-y-1.5">
                    <div class="flex flex-wrap items-center gap-2">
                      <CheckCircle2 v-if="agent.available" class="size-4 shrink-0 text-emerald-600" />
                      <XCircle v-else class="size-4 shrink-0 text-destructive" />
                      <span class="text-sm font-semibold text-foreground">{{ agent.name ?? agent.id }}</span>
                      <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {{ agent.command }}
                      </code>
                      <Badge
                        :data-testid="`onboarding-agent-status-${agent.id}`"
                        :variant="agent.available ? 'secondary' : 'outline'"
                        class="text-[10px]"
                      >
                        {{ agent.available ? "就绪" : "未检测到" }}
                      </Badge>
                      <Badge
                        v-if="selectedAgentId === agent.id && agent.enabled !== false"
                        variant="default"
                        class="px-1.5 py-0 text-[10px]"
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
                  class="border-t border-border/60 bg-muted/20 px-5 py-4"
                >
                  <p class="mb-3 text-[11px] font-medium text-muted-foreground">
                    {{ agent.name ?? agent.id }} 专属模型与推理强度（从当前 {{ agent.command }} 会话实时获取）
                  </p>
                  <ModelSelector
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

          <section class="space-y-3 border-t border-border/60 pt-5" data-testid="onboarding-datasources">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-semibold text-foreground">数据源连接概览</h2>
              <Button
                size="sm"
                variant="ghost"
                data-testid="onboarding-configure-datasource-btn"
                class="h-7 text-xs text-primary"
                @click="emit('update:activeTab', 'mcp')"
              >
                管理 MCP 数据源 →
              </Button>
            </div>
            <div class="grid gap-3 sm:grid-cols-3">
              <div data-testid="onboarding-ds-yahoo" class="rounded-xl border border-border/70 bg-card p-3.5">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold">Yahoo Finance</span>
                  <span class="h-2 w-2 rounded-full" :class="preflight?.datasources.yahoo ? 'bg-emerald-500' : 'bg-muted-foreground'" />
                </div>
                <p class="mt-1 text-[11px] text-muted-foreground">{{ preflight?.datasources.yahoo ? "内置免费行情 · 就绪" : "未连接" }}</p>
              </div>
              <div data-testid="onboarding-ds-longport-duplicate" class="hidden">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold">Longbridge</span>
                  <span class="h-2 w-2 rounded-full" :class="preflight?.datasources.longport.configured ? 'bg-emerald-500' : 'bg-amber-500'" />
                </div>
                <p class="mt-1 text-[11px] text-muted-foreground">{{ preflight?.datasources.longport.configured ? "已连接" : "需要 OAuth 授权" }}</p>
              </div>
              <div data-testid="onboarding-ds-longport" class="rounded-xl border border-border/70 bg-card p-3.5">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold">Longbridge</span>
                  <span class="h-2 w-2 rounded-full" :class="preflight?.datasources.longport.configured ? 'bg-emerald-500' : 'bg-muted-foreground/40'" />
                </div>
                <p class="mt-1 text-[11px] text-muted-foreground">{{ preflight?.datasources.longport.configured ? "已配置" : "可选只读行情" }}</p>
              </div>
            </div>
          </section>
        </div>

        <!-- MCP Data Sources Tab -->
        <form
          v-else-if="activeTab === 'mcp'"
          data-testid="datasource-settings"
          class="space-y-6"
          @submit.prevent="handleSaveDatasources"
        >
          <header class="space-y-1 border-b border-border/60 pb-4">
            <h1 class="research-heading text-xl font-semibold tracking-tight text-foreground">数据源 (MCP)</h1>
            <p class="text-xs text-muted-foreground">
              所有外部数据源通过 Bridge 只读 MCP 代理接入，凭证仅保存在本机 0600 权限文件中。
            </p>
          </header>

          <Alert
            data-testid="datasource-security-notice"
            title="安全保障：仅只读行情白名单、物理屏蔽下单工具"
            description="所有外部 MCP 数据源均经过只读白名单物理过滤，禁止任何下单、撤单或资金写操作；凭证仅注入本地数据子进程，不会传入 AI 模型。"
          >
            <template #icon>
              <ShieldCheck class="size-4 text-primary" />
            </template>
          </Alert>

          <Alert
            v-if="localValidationError || datasourceError"
            variant="destructive"
            data-testid="datasource-error-alert"
            title="配置保存失败"
            :description="localValidationError ?? datasourceError ?? ''"
          />

          <div class="space-y-4">
            <!-- Yahoo MCP -->
            <div class="rounded-xl border border-border/80 bg-card p-5" data-testid="datasource-yahoo-section">
              <div class="flex items-center justify-between gap-2">
                <div class="space-y-0.5">
                  <div class="flex items-center gap-2">
                    <p class="text-sm font-semibold">Yahoo Finance</p>
                    <Badge variant="outline" class="font-mono text-[10px]">内置只读 MCP</Badge>
                  </div>
                  <p class="text-xs text-muted-foreground">免费数据源，无需凭证，自动提供美港股实时报价与历史收盘序列。</p>
                </div>
                <Badge variant="secondary" class="text-[11px]">
                  {{ datasources?.yahoo.enabled !== false ? "已启用" : "未启用" }}
                </Badge>
              </div>
            </div>

            <!-- Longbridge MCP -->
            <div class="space-y-4 rounded-xl border border-border/80 bg-card p-5" data-testid="datasource-longport-section">
              <div class="flex items-start justify-between gap-3">
                <div class="space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <p class="text-sm font-semibold">Longbridge OpenAPI（长桥只读行情）</p>
                    <code class="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      <Terminal class="size-3" /> {{ longportTransport === "hosted" ? "官方在线服务" : "本机兼容程序" }}
                    </code>
                  </div>
                  <p class="text-xs text-muted-foreground">
                    支持官方在线 OAuth 服务或既有本机兼容程序。凭证仅由本机 Bridge 使用。
                  </p>
                </div>
                <Badge
                  data-testid="longport-status-badge"
                  :variant="datasources?.longport.configured ? 'default' : 'outline'"
                  class="shrink-0 text-[11px]"
                >
                  {{
                    datasources?.longport.configured
                      ? `configured (${datasources?.longport.masked || "****"})`
                      : "未配置"
                  }}
                </Badge>
              </div>

              <div
                data-testid="mcp-discovery-panel"
                class="space-y-2.5 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3 text-xs"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    <span class="font-medium text-foreground">自动发现本机 Agent MCP</span>
                    <Badge
                      v-if="mcpDiscovery"
                      variant="outline"
                      class="h-5 rounded-md px-1.5 text-[10px] font-normal"
                    >
                      {{ mcpDiscovery.longportBinaryFound ? "已检测到 longport-mcp" : "未检测到 longport-mcp" }}
                    </Badge>
                  </div>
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

                <div
                  v-if="mcpDiscovery && mcpDiscovery.longportCandidates.length > 0"
                  class="space-y-2"
                >
                  <div
                    v-for="cand in mcpDiscovery.longportCandidates"
                    :key="cand.id"
                    class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/[0.04] px-3 py-2"
                  >
                    <div class="min-w-0 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="font-medium text-foreground">{{ cand.sourceAgent }}</span>
                        <code class="rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {{ cand.serverName }} · {{ cand.transport }}
                        </code>
                      </div>
                      <p class="truncate font-mono text-[10px] text-muted-foreground">
                        {{ cand.sourcePath }}
                      </p>
                    </div>
                    <Button
                      v-if="cand.importable"
                      type="button"
                      size="sm"
                      :disabled="importingLongport"
                      class="h-7 shrink-0 px-2.5 text-[11px]"
                      @click="emit('importLongport', cand.id)"
                    >
                      {{ importingLongport ? "导入中..." : "一键导入并启用" }}
                    </Button>
                    <span v-else class="text-[11px] text-muted-foreground">
                      缺少三项环境变量凭证，请手动填写
                    </span>
                  </div>
                </div>

                <p v-else class="text-[11px] leading-relaxed text-muted-foreground">
                  {{
                    mcpDiscovery
                      ? `已扫描本机 ${mcpDiscovery.scannedAgents.length > 0 ? mcpDiscovery.scannedAgents.join(" / ") : "Claude / Cursor / Codex / Antigravity"} 配置，暂未发现已配置的 Longbridge MCP。`
                      : "正在扫描本机 Claude / Cursor / Codex / Antigravity 的 MCP 配置..."
                  }}
                </p>
              </div>

              <label class="inline-flex cursor-pointer items-center gap-2.5 text-xs font-medium">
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
                <span>启用 Longbridge 只读行情数据源</span>
              </label>

              <p v-if="datasources?.longport.runtime" data-testid="longport-runtime" class="text-xs text-muted-foreground">
                {{ datasources.longport.runtime.guidance }} {{ datasources.longport.runtime.reachable ? '可用接口：' + datasources.longport.runtime.tools.length : '' }}
              </p>
              <div v-if="longportEnabled || datasources?.longport.configured" class="space-y-2.5">
                <label class="block text-xs font-medium">接入方式
                  <select v-model="longportTransport" data-testid="longport-transport" class="ml-2 rounded border border-input bg-background p-1">
                    <option value="hosted">官方在线 OAuth</option>
                    <option value="stdio">本机兼容程序（三项凭证）</option>
                  </select>
                </label>
                <label v-if="longportTransport === 'hosted'" class="block space-y-1 text-xs">
                  <span>LongPort OAuth access token（官方账户授权后取得）</span>
                  <input v-model="longportOAuthToken" data-testid="longport-oauth-token-input" type="password" autocomplete="off" class="block h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs" />
                </label>
                <button
                  v-if="longportTransport === 'hosted'"
                  type="button"
                  data-testid="longport-oauth-connect"
                  class="rounded-lg border border-primary/40 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/10"
                  @click="emit('startLongbridgeOAuth')"
                >
                  扫码连接 Longbridge
                </button>
                <template v-else>
                <p class="text-[11px] leading-relaxed text-muted-foreground">
                  本机模式仅支持已有可执行的 stdio 兼容版本，请填入 <code class="font-mono">open.longportapp.com</code> 的三项凭证：
                </p>
                <div class="grid gap-3 sm:grid-cols-3">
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
                </template>
              </div>

              <details
                v-if="datasources?.longport.readOnlyAllowlist && datasources.longport.readOnlyAllowlist.length > 0"
                data-testid="longport-allowlist"
                class="pt-1"
              >
                <summary class="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                  查看已开放的 {{ datasources.longport.readOnlyAllowlist.length }} 项只读行情接口白名单
                </summary>
                <div class="mt-2 flex flex-wrap gap-1.5">
                  <Badge
                    v-for="tool in datasources.longport.readOnlyAllowlist"
                    :key="tool"
                    variant="secondary"
                    class="font-mono text-[10px]"
                  >
                    {{ tool }}
                  </Badge>
                </div>
              </details>
            </div>
          </div>

          <div class="flex items-center justify-between border-t border-border/60 pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="refresh-datasources-btn"
              class="h-8 gap-1.5 text-xs"
              @click="emit('refreshDatasources')"
            >
              <RefreshCw class="size-3.5" />
              刷新状态
            </Button>
            <div class="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" class="h-8 text-xs" @click="emit('back')">
                返回工作台
              </Button>
              <Button type="submit" size="sm" data-testid="save-datasources-btn" :disabled="savingDatasources" class="h-8 text-xs">
                {{ savingDatasources ? "保存中..." : "保存配置" }}
              </Button>
            </div>
          </div>
        </form>

        <!-- Appearance Tab -->
        <div v-else class="space-y-6">
          <header class="space-y-1 border-b border-border/60 pb-4">
            <h1 class="research-heading text-xl font-semibold tracking-tight text-foreground">界面与偏好</h1>
            <p class="text-xs text-muted-foreground">切换深浅色主题与美港股 / A 股涨跌色习惯，即时生效并自动保存。</p>
          </header>
          <div class="rounded-xl border border-border/80 bg-card p-5">
            <AppearanceSettings />
          </div>
        </div>
      </div>
    </main>
  </div>
</template>
