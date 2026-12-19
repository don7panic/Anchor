<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Sheet from "@/components/ui/Sheet.vue";
import type { DatasourceConfig, UpdateDatasourcesRequest } from "@anchor/shared";
import { Lock, RefreshCw, ShieldCheck } from "lucide-vue-next";
import { ref, watch } from "vue";

interface Props {
  open: boolean;
  datasources: DatasourceConfig | null;
  saving?: boolean;
  error?: string | null;
}

const props = withDefaults(defineProps<Props>(), {
  saving: false,
  error: null,
});

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [payload: UpdateDatasourcesRequest];
  refresh: [];
}>();

const secUserAgent = ref("");
const longportEnabled = ref(false);
const longportAppKey = ref("");
const longportAppSecret = ref("");
const longportAccessToken = ref("");
const localValidationError = ref<string | null>(null);

watch(
  () => props.datasources,
  (next) => {
    if (next) {
      longportEnabled.value = next.longport.enabled;
    }
  },
  { immediate: true },
);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      localValidationError.value = null;
      emit("refresh");
    }
  },
);

function handleSubmit(): void {
  localValidationError.value = null;

  const trimmedUa = secUserAgent.value.trim();
  const trimmedAppKey = longportAppKey.value.trim();
  const trimmedAppSecret = longportAppSecret.value.trim();
  const trimmedAccessToken = longportAccessToken.value.trim();

  const payload: UpdateDatasourcesRequest = {};

  if (trimmedUa.length > 0) {
    payload.secEdgar = { userAgent: trimmedUa };
  }

  const hasLongportCredentials =
    trimmedAppKey.length > 0 || trimmedAppSecret.length > 0 || trimmedAccessToken.length > 0;
  const enabledChanged =
    props.datasources !== null && longportEnabled.value !== props.datasources.longport.enabled;

  if (hasLongportCredentials || enabledChanged || longportEnabled.value) {
    payload.longport = {
      enabled: longportEnabled.value,
      ...(trimmedAppKey.length > 0 ? { appKey: trimmedAppKey } : {}),
      ...(trimmedAppSecret.length > 0 ? { appSecret: trimmedAppSecret } : {}),
      ...(trimmedAccessToken.length > 0 ? { accessToken: trimmedAccessToken } : {}),
    };
  }

  if (payload.secEdgar === undefined && payload.longport === undefined) {
    localValidationError.value = "请填写需要更新的 SEC User-Agent 或 Longbridge 配置项。";
    return;
  }

  emit("save", payload);
  secUserAgent.value = "";
  longportAppKey.value = "";
  longportAppSecret.value = "";
  longportAccessToken.value = "";
}
</script>

<template>
  <Sheet
    :open="open"
    side="right"
    title="数据源与凭证设置"
    description="配置免费官方数据源标识及可选只读行情凭证。所有凭证均以脱敏形式回显。"
    class="overflow-y-auto sm:max-w-lg"
    @update:open="emit('update:open', $event)"
  >
    <form
      data-testid="datasource-settings"
      class="space-y-5"
      @submit.prevent="handleSubmit"
    >
      <Alert
        data-testid="datasource-security-notice"
        title="安全边界：仅只读行情白名单、物理屏蔽下单工具"
        description="Longbridge 仅开放只读行情与基础信息查询白名单，所有下单、撤单与资金划转工具在数据源接入层已物理屏蔽；密钥仅保存于本机 0600 权限文件中，不会传入 AI 引擎。"
      >
        <template #icon>
          <ShieldCheck class="h-4 w-4" />
        </template>
      </Alert>

      <Alert
        v-if="localValidationError || error"
        variant="destructive"
        data-testid="datasource-error-alert"
        title="配置保存失败"
        :description="localValidationError ?? error ?? ''"
      />

      <div class="rounded-md border p-3.5 space-y-2" data-testid="datasource-yahoo-section">
        <div class="flex items-center justify-between">
          <span class="text-sm font-medium">Yahoo Finance（内置免费数据源）</span>
          <Badge variant="secondary">
            {{ datasources?.yahoo.enabled !== false ? "已启用" : "未启用" }}
          </Badge>
        </div>
        <p class="text-xs text-muted-foreground">无需配置密钥，自动提供实时报价与历史价格序列。</p>
      </div>

      <div class="rounded-md border p-3.5 space-y-3" data-testid="datasource-sec-section">
        <div class="flex items-center justify-between gap-2">
          <div>
            <p class="text-sm font-medium">SEC EDGAR</p>
            <p class="text-xs text-muted-foreground">合规请求标识（User-Agent），自动限流不超过 8 次/秒</p>
          </div>
          <Badge
            data-testid="sec-status-badge"
            :variant="datasources?.secEdgar.configured ? 'default' : 'outline'"
          >
            {{
              datasources?.secEdgar.configured
                ? `configured (${datasources.secEdgar.masked || "****"})`
                : "未配置"
            }}
          </Badge>
        </div>

        <div class="space-y-1.5">
          <label for="sec-ua-input" class="block text-xs font-medium text-foreground">
            更新 SEC User-Agent（留空则保留当前配置）
          </label>
          <input
            id="sec-ua-input"
            v-model="secUserAgent"
            data-testid="sec-user-agent-input"
            type="text"
            autocomplete="off"
            placeholder="例如: AnchorResearch/1.0 (analyst@example.com)"
            class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>

      <div class="rounded-md border p-3.5 space-y-3" data-testid="datasource-longport-section">
        <div class="flex items-center justify-between gap-2">
          <div>
            <p class="text-sm font-medium">Longbridge 只读行情（可选）</p>
            <p class="text-xs text-muted-foreground">仅注入外部行情数据源进程，不传给 AI 引擎</p>
          </div>
          <Badge
            data-testid="longport-status-badge"
            :variant="datasources?.longport.configured ? 'default' : 'outline'"
          >
            {{
              datasources?.longport.configured
                ? `configured (${datasources.longport.masked || "****"})`
                : "未配置"
            }}
          </Badge>
        </div>

        <label class="flex items-center gap-2 text-sm">
          <input
            v-model="longportEnabled"
            data-testid="longport-enabled-toggle"
            type="checkbox"
            class="h-4 w-4 rounded border-input"
          />
          <span>启用 Longbridge 只读行情数据源</span>
        </label>

        <div class="grid gap-2.5">
          <div class="space-y-1">
            <label for="lp-app-key" class="flex items-center gap-1 text-xs font-medium">
              <Lock class="h-3 w-3 text-muted-foreground" />
              <span>App Key</span>
            </label>
            <input
              id="lp-app-key"
              v-model="longportAppKey"
              data-testid="longport-app-key-input"
              type="password"
              autocomplete="off"
              :placeholder="datasources?.longport.configured ? '已配置（****），输入新值以覆盖' : '输入 App Key'"
              class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div class="space-y-1">
            <label for="lp-app-secret" class="flex items-center gap-1 text-xs font-medium">
              <Lock class="h-3 w-3 text-muted-foreground" />
              <span>App Secret</span>
            </label>
            <input
              id="lp-app-secret"
              v-model="longportAppSecret"
              data-testid="longport-app-secret-input"
              type="password"
              autocomplete="off"
              :placeholder="datasources?.longport.configured ? '已配置（****），输入新值以覆盖' : '输入 App Secret'"
              class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div class="space-y-1">
            <label for="lp-access-token" class="flex items-center gap-1 text-xs font-medium">
              <Lock class="h-3 w-3 text-muted-foreground" />
              <span>Access Token</span>
            </label>
            <input
              id="lp-access-token"
              v-model="longportAccessToken"
              data-testid="longport-access-token-input"
              type="password"
              autocomplete="off"
              :placeholder="datasources?.longport.configured ? '已配置（****），输入新值以覆盖' : '输入 Access Token'"
              class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>

        <div
          v-if="datasources?.longport.readOnlyAllowlist && datasources.longport.readOnlyAllowlist.length > 0"
          data-testid="longport-allowlist"
          class="space-y-1.5 pt-1"
        >
          <p class="text-xs font-medium text-muted-foreground">只读工具白名单：</p>
          <div class="flex flex-wrap gap-1">
            <Badge
              v-for="tool in datasources.longport.readOnlyAllowlist"
              :key="tool"
              variant="secondary"
              class="font-mono text-[11px]"
            >
              {{ tool }}
            </Badge>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2 pt-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="refresh-datasources-btn"
          @click="emit('refresh')"
        >
          <RefreshCw class="h-3.5 w-3.5" />
          刷新状态
        </Button>

        <div class="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            @click="emit('update:open', false)"
          >
            关闭
          </Button>
          <Button
            type="submit"
            size="sm"
            data-testid="save-datasources-btn"
            :disabled="saving"
          >
            {{ saving ? "保存中..." : "保存配置" }}
          </Button>
        </div>
      </div>
    </form>
  </Sheet>
</template>
