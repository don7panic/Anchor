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
    localValidationError.value = "请填写需要更新的 Longbridge 配置项。";
    return;
  }

  emit("save", payload);
  longportAppKey.value = "";
  longportAppSecret.value = "";
  longportAccessToken.value = "";
  longportOAuthToken.value = "";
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
        title="安全保障：仅只读行情白名单、物理屏蔽下单工具"
        description="可选券商接口仅开放只读行情查询，所有下单、撤单与资金划转能力已在底层物理屏蔽；您填写的密钥仅存放于本机受权限保护的配置文件，不会发送给 AI 模型。"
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
                ? `configured (${datasources?.longport.masked || "****"})`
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

        <p v-if="datasources?.longport.runtime" class="text-xs text-muted-foreground">{{ datasources.longport.runtime.guidance }}</p>
        <label class="block text-xs font-medium">接入方式
          <select v-model="longportTransport" data-testid="longport-transport" class="ml-2 rounded border border-input bg-background p-1">
            <option value="hosted">官方在线 OAuth</option>
            <option value="stdio">本机兼容程序（三项凭证）</option>
          </select>
        </label>
        <label v-if="longportTransport === 'hosted'" class="block space-y-1 text-xs">
          <span>LongPort OAuth access token</span>
          <input v-model="longportOAuthToken" data-testid="longport-oauth-token-input" type="password" autocomplete="off" class="block h-9 w-full rounded-md border border-input bg-background px-3" />
        </label>
        <div v-else class="grid gap-2.5">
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

        <details
          v-if="datasources?.longport.readOnlyAllowlist && datasources.longport.readOnlyAllowlist.length > 0"
          data-testid="longport-allowlist"
          class="space-y-1.5 pt-1"
        >
          <summary class="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            查看已开放的 {{ datasources.longport.readOnlyAllowlist.length }} 项只读行情接口白名单
          </summary>
          <div class="flex flex-wrap gap-1 pt-1.5">
            <Badge
              v-for="tool in datasources.longport.readOnlyAllowlist"
              :key="tool"
              variant="secondary"
              class="font-mono text-[11px]"
            >
              {{ tool }}
            </Badge>
          </div>
        </details>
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
