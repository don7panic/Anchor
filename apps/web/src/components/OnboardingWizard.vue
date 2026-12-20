<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Sheet from "@/components/ui/Sheet.vue";
import type { PreflightResponse } from "@anchor/shared";
import { CheckCircle2, Cpu, Database, RefreshCw, Settings2, XCircle } from "lucide-vue-next";
import { computed } from "vue";

interface Props {
  open?: boolean;
  preflight: PreflightResponse | null;
  loading?: boolean;
  error?: string | null;
  connectionError?: string | null;
}

const props = withDefaults(defineProps<Props>(), {
  open: false,
  loading: false,
  error: null,
  connectionError: null,
});

const emit = defineEmits<{
  "update:open": [value: boolean];
  refresh: [];
  toggleEngine: [id: string, enabled: boolean];
  openDatasourceSettings: [];
  continueToWorkbench: [];
}>();

const availableAgentCount = computed(
  () =>
    props.preflight?.agents.filter((agent) => agent.available && agent.enabled !== false).length ??
    0,
);

const secUserAgentReady = computed(
  () => props.preflight?.datasources.secEdgar.userAgentSet ?? false,
);

function handleClose(): void {
  emit("update:open", false);
  emit("continueToWorkbench");
}
</script>

<template>
  <Sheet
    :open="open"
    side="right"
    title="环境预检与运行状态"
    description="检测本机可用的 AI 引擎与默认免费数据源状态，无需任何商业模型 API 密钥。"
    class="overflow-y-auto sm:max-w-lg"
    @update:open="emit('update:open', $event)"
  >
    <div data-testid="onboarding-wizard" class="space-y-5">
      <Alert
        v-if="connectionError"
        variant="destructive"
        data-testid="onboarding-connection-alert"
        title="本地连接异常"
        :description="connectionError"
      />

      <Alert
        v-else-if="error"
        variant="destructive"
        data-testid="onboarding-error-alert"
        title="环境检测失败"
        :description="error"
      />

      <section class="space-y-2.5" data-testid="onboarding-agents">
        <div class="flex items-center justify-between">
          <h4 class="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Cpu class="h-4 w-4 text-primary" />
            <span>本机 AI 引擎状态</span>
          </h4>
          <Badge v-if="preflight" :variant="availableAgentCount > 0 ? 'secondary' : 'destructive'">
            {{ availableAgentCount }} / {{ preflight.agents.length }} 可用
          </Badge>
        </div>

        <div
          v-if="!preflight"
          class="rounded-lg border border-dashed p-3 text-sm text-muted-foreground"
        >
          {{ loading ? "正在检测本机 AI 引擎..." : "尚未获取本机引擎预检信息。" }}
        </div>

        <div v-else class="grid gap-2.5">
          <div
            v-for="agent in preflight.agents"
            :key="agent.id"
            :data-testid="`onboarding-agent-${agent.id}`"
            class="flex items-start justify-between gap-3 rounded-lg border bg-muted/30 p-3"
          >
            <div class="min-w-0 space-y-1">
              <div class="flex items-center gap-2">
                <CheckCircle2 v-if="agent.available" class="h-4 w-4 shrink-0 text-emerald-600" />
                <XCircle v-else class="h-4 w-4 shrink-0 text-destructive" />
                <span class="truncate text-sm font-medium">{{ agent.name ?? agent.id }}</span>
              </div>
              <p class="truncate font-mono text-xs text-muted-foreground">
                {{ agent.command }}
              </p>
              <p v-if="agent.authenticatedHint" class="text-xs text-muted-foreground">
                {{ agent.authenticatedHint }}
              </p>
            </div>
            <Badge
              :data-testid="`onboarding-agent-status-${agent.id}`"
              :variant="agent.available ? 'default' : 'secondary'"
            >
              {{ agent.available ? "就绪" : "不可用" }}
            </Badge>
            <label v-if="agent.id === 'agy' || agent.id === 'codex'" class="flex items-center gap-1 text-xs">
              <input type="checkbox" :checked="agent.enabled !== false" @change="emit('toggleEngine', agent.id, ($event.target as HTMLInputElement).checked)" />
              {{ agent.enabled === false ? '已停用' : '已启用' }}
            </label>
          </div>
        </div>

        <Alert
          v-if="preflight && availableAgentCount === 0"
          variant="destructive"
          data-testid="onboarding-no-agent-alert"
          title="未检测到可用的 AI 引擎"
          description="请先在本机安装并登录 agy 或 codex 命令行工具，然后点击“重新检测”。"
        />
      </section>

      <section class="space-y-2.5" data-testid="onboarding-datasources">
        <h4 class="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Database class="h-4 w-4 text-primary" />
          <span>默认免费与可选数据源</span>
        </h4>

        <div class="grid gap-2.5">
          <div
            data-testid="onboarding-ds-yahoo"
            class="flex items-center justify-between rounded-lg border bg-muted/30 p-3"
          >
            <div>
              <p class="text-sm font-medium">Yahoo Finance</p>
              <p class="text-xs text-muted-foreground">免费行情与历史价格</p>
            </div>
            <Badge :variant="preflight?.datasources.yahoo ? 'default' : 'secondary'">
              {{ preflight?.datasources.yahoo ? "就绪" : "未连接" }}
            </Badge>
          </div>

          <div
            data-testid="onboarding-ds-sec"
            class="flex items-center justify-between rounded-lg border bg-muted/30 p-3"
          >
            <div>
              <p class="text-sm font-medium">SEC EDGAR</p>
              <p class="text-xs text-muted-foreground">官方财报与公告</p>
            </div>
            <Badge :variant="secUserAgentReady ? 'default' : 'secondary'">
              {{ secUserAgentReady ? "已设 User-Agent" : "待配置" }}
            </Badge>
          </div>

          <div
            data-testid="onboarding-ds-longport"
            class="flex items-center justify-between rounded-lg border bg-muted/30 p-3"
          >
            <div>
              <p class="text-sm font-medium">Longbridge</p>
              <p class="text-xs text-muted-foreground">可选只读实时行情</p>
            </div>
            <Badge :variant="preflight?.datasources.longport.configured ? 'default' : 'outline'">
              {{ preflight?.datasources.longport.configured ? "已配置" : "可选" }}
            </Badge>
          </div>
        </div>

        <Alert
          v-if="preflight && !secUserAgentReady"
          data-testid="onboarding-sec-ua-hint"
          title="建议配置 SEC EDGAR User-Agent"
          description="SEC 官方接口要求携带合规 User-Agent 标识（例如：AnchorResearch/1.0 contact@example.com）。配置后即可在研究中拉取 10-K/10-Q 财报数据。"
        >
          <div class="mt-2">
            <Button
              size="sm"
              variant="outline"
              data-testid="onboarding-configure-datasource-btn"
              @click="emit('openDatasourceSettings')"
            >
              <Settings2 class="h-3.5 w-3.5" />
              前往填写 User-Agent
            </Button>
          </div>
        </Alert>
      </section>

      <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div class="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            data-testid="onboarding-refresh-btn"
            :disabled="loading"
            @click="emit('refresh')"
          >
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
            重新检测
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="onboarding-open-settings-btn"
            @click="emit('openDatasourceSettings')"
          >
            <Settings2 class="h-3.5 w-3.5" />
            数据源设置
          </Button>
        </div>

        <Button
          size="sm"
          data-testid="onboarding-continue-btn"
          @click="handleClose"
        >
          完成
        </Button>
      </div>
    </div>
  </Sheet>
</template>
