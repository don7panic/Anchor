<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import type {
  DeniedToolAlert,
  RunErrorState,
  ToolCallProgressItem,
} from "@/composables/useBridgeClient";
import { researchProgress } from "@/utils/adapters/research-progress";
import { formatDuration } from "@/utils/format";
import type { SessionStatus, WorkbenchEvent } from "@anchor/shared";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-vue-next";
import { computed } from "vue";

interface Props {
  events: readonly WorkbenchEvent[];
  sessionStatus: SessionStatus;
  runError?: RunErrorState | null;
  newEvidenceCount?: number | undefined;
  trace?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  runError: null,
});

const emit = defineEmits<{
  selectEvidence: [evidenceId: string];
}>();

const TOOL_DISPLAY_LABELS: Record<string, string> = {
  yahoo_quote: "获取实时行情快照",
  yahoo_price_history: "拉取历史价格序列",
  sec_company_facts: "检索 SEC 财务报表科目",
  sec_filings: "查询 SEC 监管公告",
  quant_dcf: "执行 DCF 估值计算",
  quant_risk: "计算收益率与风险回撤",
  quant_series: "对齐时间序列指标",
  get_evidence: "读取已落库证据切片",
  list_evidence: "盘点研究证据账本",
};

function toolDisplayLabel(toolName: string): string {
  if (TOOL_DISPLAY_LABELS[toolName]) {
    return TOOL_DISPLAY_LABELS[toolName];
  }
  if (toolName.startsWith("longport_")) {
    return "Longbridge 只读查询";
  }
  return "执行数据源或计算调用";
}

const progress = computed(() => researchProgress(props.events));
const toolCallItems = computed(() => progress.value.tools);

const deniedAlerts = computed<DeniedToolAlert[]>(() => {
  const alerts: DeniedToolAlert[] = [];
  for (const event of progress.value.events) {
    if (event.type === "tool.denied") {
      alerts.push({
        seq: event.seq,
        toolName: event.toolName,
        reason: event.reason,
        timestamp: event.timestamp,
        ...(event.serverName !== undefined ? { serverName: event.serverName } : {}),
      });
    }
  }
  return alerts;
});

const recordedEvidenceCount = computed(
  () => props.newEvidenceCount ?? progress.value.evidence.length,
);

const statusLabel = computed(() => {
  switch (props.sessionStatus) {
    case "RUNNING":
      return "正在深度研究";
    case "PAUSED_QUOTA":
      return "限流暂停";
    case "INTERRUPTED":
      return "已中断";
    case "COMPLETED":
      return "已完成";
    case "FAILED":
      return "运行失败";
    default:
      return "准备中";
  }
});

const statusBadgeVariant = computed(() => {
  switch (props.sessionStatus) {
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
});

function toolStatusLabel(status: ToolCallProgressItem["status"]): string {
  switch (status) {
    case "succeeded":
      return "已完成";
    case "failed":
      return "失败";
    default:
      return "执行中";
  }
}
</script>

<template>
  <section data-testid="stage-timeline" class="space-y-4">
    <div
      data-testid="timeline-status-banner"
      class="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/30 px-4 py-2.5"
    >
      <div class="flex items-center gap-2.5 text-sm font-medium">
        <Activity
          v-if="sessionStatus === 'RUNNING'"
          class="h-4 w-4 animate-pulse text-primary"
        />
        <PauseCircle
          v-else-if="sessionStatus === 'PAUSED_QUOTA' || sessionStatus === 'INTERRUPTED'"
          class="h-4 w-4 text-amber-600"
        />
        <CheckCircle2
          v-else-if="sessionStatus === 'COMPLETED'"
          class="h-4 w-4 text-emerald-600"
        />
        <XCircle v-else-if="sessionStatus === 'FAILED'" class="h-4 w-4 text-destructive" />
        <Clock v-else class="h-4 w-4 text-muted-foreground" />
        <span>实时研究进展</span>
      </div>

      <div class="flex items-center gap-2">
        <Badge variant="outline" data-testid="timeline-evidence-count" class="font-normal">
          {{ recordedEvidenceCount }} 条证据
        </Badge>
        <Badge :variant="statusBadgeVariant" data-testid="timeline-status-badge">
          {{ statusLabel }}
        </Badge>
      </div>
    </div>

    <Alert
      v-if="sessionStatus === 'PAUSED_QUOTA'"
      data-testid="timeline-quota-alert"
      title="AI 引擎配额或鉴权受限，已暂停"
      :description="
        trace && runError ? [runError.message, runError.guidance].filter(Boolean).join(' · ') : runError?.guidance ??
        '已采集的数据与计算证据已保留在本地账本中，可一键切换另一 AI 引擎从断点继续。'
      "
    >
      <template #icon>
        <AlertTriangle class="h-4 w-4 text-amber-600" />
      </template>
    </Alert>

    <Alert
      v-else-if="(sessionStatus === 'FAILED' || (trace && sessionStatus === 'INTERRUPTED')) && runError"
      variant="destructive"
      data-testid="timeline-error-alert"
      :title="trace ? runError.errorCode : '研究未完成'"
      :description="trace ? [runError.message, runError.guidance].filter(Boolean).join(' · ') : runError.guidance || '请稍后重试，或切换其他 AI 引擎继续研究。'"
    />

    <div
      v-if="deniedAlerts.length > 0"
      data-testid="timeline-denied-alerts"
      class="space-y-2"
    >
      <Alert
        v-for="denied in deniedAlerts"
        :key="denied.seq"
        variant="destructive"
        :data-testid="`tool-denied-alert-${denied.seq}`"
        title="危险操作已拦截"
        class="bg-destructive/5"
      >
        <template #icon>
          <ShieldAlert class="h-4 w-4" />
        </template>
        <template #description>
          <p class="text-xs">
            <template v-if="trace">
              已拦截未授权调用 <code class="rounded bg-destructive/15 px-1 py-0.5 font-mono">{{ denied.toolName }}</code>：{{ denied.reason }}
            </template>
            <span v-else>已拦截未授权操作，研究数据已保留。</span>
          </p>
        </template>
      </Alert>
    </div>

    <div v-if="progress.evidence.length" class="flex flex-wrap gap-2" data-testid="live-evidence-sources">
      <template v-for="event in progress.evidence" :key="event.evidenceId">
        <button v-if="event.type === 'evidence.recorded'" type="button" class="max-w-full break-all rounded-lg border px-2 py-1 text-left text-xs hover:bg-muted" @click="emit('selectEvidence', event.evidenceId)">{{ !trace && event.kind === 'data_gap' ? '数据缺口' : event.title }} · {{ event.source }}</button>
      </template>
    </div>
    <div class="space-y-2.5" data-testid="timeline-tool-calls">
      <div class="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
        <span>已执行步骤与数据源核验</span>
        <span>{{ toolCallItems.some(item => item.callId === undefined) ? '含历史工具事件，调用次数无法精确统计' : `${toolCallItems.length} 步` }} · {{ recordedEvidenceCount }} 条{{ newEvidenceCount === undefined ? '落库证据' : '新增证据' }}</span>
      </div>

      <div
        v-if="toolCallItems.length === 0"
        data-testid="timeline-empty-tools"
        class="rounded-xl border border-dashed bg-muted/10 px-4 py-6 text-center text-xs text-muted-foreground"
      >
        {{
          sessionStatus === "RUNNING"
            ? "正在连接 AI 引擎并调度数据源查询..."
            : "暂无工具调用记录。"
        }}
      </div>

      <ol v-else class="relative space-y-2.5 pl-4 before:absolute before:bottom-3 before:left-[7px] before:top-3 before:w-px before:bg-border">
        <li
          v-for="(item, idx) in toolCallItems"
          :key="item.callId ?? item.seq"
          :data-testid="`tool-call-item-${idx}`"
          class="relative rounded-xl border bg-card px-3.5 py-2.5 text-xs shadow-sm transition-colors"
        >
          <span
            class="absolute -left-4 top-3.5 flex h-3.5 w-3.5 -translate-x-1/2 items-center justify-center rounded-full border bg-background"
          >
            <CheckCircle2 v-if="item.status === 'succeeded'" class="h-2.5 w-2.5 text-emerald-600" />
            <XCircle v-else-if="item.status === 'failed'" class="h-2.5 w-2.5 text-destructive" />
            <Loader2 v-else-if="item.callId && sessionStatus === 'RUNNING'" class="h-2.5 w-2.5 animate-spin text-primary" />
            <Clock v-else class="h-2.5 w-2.5 text-muted-foreground" />
          </span>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-medium text-foreground">{{ toolDisplayLabel(item.toolName) }}</span>
              <code v-if="trace" class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {{ item.toolName }}
              </code>
              <Badge
                variant="secondary"
                data-testid="verified-tool-badge"
                class="gap-1 px-1.5 py-0 text-[10px] font-normal"
              >
                <ShieldCheck class="h-3 w-3 text-emerald-600" />
                已验证工具
              </Badge>
            </div>

            <Badge
              :variant="
                item.status === 'failed'
                  ? 'destructive'
                  : item.status === 'succeeded'
                    ? 'default'
                    : 'outline'
              "
              class="px-1.5 py-0 text-[10px]"
            >
              {{ item.callId === undefined ? `历史事件：${item.status === 'started' ? '已开始（结果未知）' : toolStatusLabel(item.status)}` : item.status === 'started' && sessionStatus !== 'RUNNING' ? '未记录结果' : toolStatusLabel(item.status) }}
            </Badge>
          </div>

          <div class="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span v-if="trace && item.source">{{ item.source }}</span>
            <span v-if="item.durationMs !== undefined">· {{ formatDuration(item.durationMs) }}</span>
            <button
              v-if="item.evidenceId"
              type="button"
              data-testid="tool-call-evidence-id"
              class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-primary transition-colors hover:bg-primary/20"
              @click="emit('selectEvidence', item.evidenceId)"
            >
              {{ trace ? item.evidenceId : "查看证据" }}
            </button>
          </div>
        </li>
      </ol>
    </div>
  </section>
</template>
