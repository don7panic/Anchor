<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import type {
  DeniedToolAlert,
  RunErrorState,
  ToolCallProgressItem,
} from "@/composables/useBridgeClient";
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
    return `Longbridge 只读查询 (${toolName.slice("longport_".length)})`;
  }
  return "执行数据源或计算调用";
}

const toolCallItems = computed<ToolCallProgressItem[]>(() => {
  const items: ToolCallProgressItem[] = [];
  const indexByCallId = new Map<string, number>();

  for (const event of props.events) {
    if (event.type !== "tool.called") {
      continue;
    }
    const nextItem: ToolCallProgressItem = {
      seq: event.seq,
      toolName: event.toolName,
      status: event.status ?? "started",
      timestamp: event.timestamp,
      ...(event.callId !== undefined ? { callId: event.callId } : {}),
      ...(event.source !== undefined ? { source: event.source } : {}),
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      ...(event.evidenceId !== undefined ? { evidenceId: event.evidenceId } : {}),
    };

    if (event.callId !== undefined) {
      const existingIdx = indexByCallId.get(event.callId);
      if (existingIdx !== undefined) {
        const existing = items[existingIdx];
        if (existing) {
          items[existingIdx] = {
            ...existing,
            ...nextItem,
            ...(nextItem.source === undefined && existing.source !== undefined
              ? { source: existing.source }
              : {}),
            ...(nextItem.durationMs === undefined && existing.durationMs !== undefined
              ? { durationMs: existing.durationMs }
              : {}),
            ...(nextItem.evidenceId === undefined && existing.evidenceId !== undefined
              ? { evidenceId: existing.evidenceId }
              : {}),
          };
          continue;
        }
      }
      indexByCallId.set(event.callId, items.length);
    }
    items.push(nextItem);
  }

  return items;
});

const deniedAlerts = computed<DeniedToolAlert[]>(() => {
  const alerts: DeniedToolAlert[] = [];
  for (const event of props.events) {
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

const recordedEvidenceCount = computed(() => {
  const ids = new Set<string>();
  for (const event of props.events) {
    if (event.type === "evidence.recorded") {
      ids.add(event.evidenceId);
    } else if (event.type === "run.completed" && event.bundle) {
      for (const item of event.bundle.frozenEvidence) {
        ids.add(item.evidenceId);
      }
    }
  }
  return ids.size;
});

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
        runError?.guidance ??
        runError?.message ??
        '已采集的数据与计算证据已保留在本地账本中，可一键切换另一 AI 引擎从断点继续。'
      "
    >
      <template #icon>
        <AlertTriangle class="h-4 w-4 text-amber-600" />
      </template>
    </Alert>

    <Alert
      v-else-if="sessionStatus === 'FAILED' && runError"
      variant="destructive"
      data-testid="timeline-error-alert"
      :title="`运行异常 (${runError.errorCode})`"
      :description="runError.guidance ? `${runError.message} — ${runError.guidance}` : runError.message"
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
            已拦截未授权调用
            <code class="rounded bg-destructive/15 px-1 py-0.5 font-mono">{{ denied.toolName }}</code>
            ：{{ denied.reason }}
          </p>
        </template>
      </Alert>
    </div>

    <div class="space-y-2.5" data-testid="timeline-tool-calls">
      <div class="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
        <span>已执行步骤与数据源核验</span>
        <span>{{ toolCallItems.length }} 步 · {{ recordedEvidenceCount }} 条落库证据</span>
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
            <Loader2 v-else class="h-2.5 w-2.5 animate-spin text-primary" />
          </span>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-medium text-foreground">{{ toolDisplayLabel(item.toolName) }}</span>
              <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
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
              {{ toolStatusLabel(item.status) }}
            </Badge>
          </div>

          <div class="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span v-if="item.source">{{ item.source }}</span>
            <span v-if="item.durationMs !== undefined">· {{ item.durationMs }} ms</span>
            <button
              v-if="item.evidenceId"
              type="button"
              data-testid="tool-call-evidence-id"
              class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-primary transition-colors hover:bg-primary/20"
              @click="emit('selectEvidence', item.evidenceId)"
            >
              {{ item.evidenceId }}
            </button>
          </div>
        </li>
      </ol>
    </div>
  </section>
</template>
