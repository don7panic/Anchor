<script setup lang="ts">
import { localizeSourceName } from "@/components/CitationReference.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import type {
  DeniedToolAlert,
  RunErrorState,
  SpecialistActivityState,
  ToolCallProgressItem,
} from "@/composables/useBridgeClient";
import { researchProgress } from "@/utils/adapters/research-progress";
import { formatDuration } from "@/utils/format";
import type { SessionStatus, WorkbenchEvent } from "@anchor/shared";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
  Loader2,
  PauseCircle,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-vue-next";
import { computed, ref } from "vue";

interface Props {
  events: readonly WorkbenchEvent[];
  sessionStatus: SessionStatus;
  runError?: RunErrorState | null;
  newEvidenceCount?: number | undefined;
  trace?: boolean;
  embedded?: boolean;
  hasLiveStream?: boolean;
  finalizingOverview?: boolean;
  specialists?: readonly SpecialistActivityState[] | undefined;
}

const props = withDefaults(defineProps<Props>(), {
  runError: null,
  hasLiveStream: false,
  finalizingOverview: false,
});

const emit = defineEmits<{
  selectEvidence: [evidenceId: string];
}>();

const TOOL_DISPLAY_LABELS: Record<string, string> = {
  yahoo_quote: "获取实时行情快照",
  yahoo_price_history: "拉取历史价格序列",
  yahoo_find_instrument: "检索证券标的",
  eastmoney_fund_flow: "获取东方财富主力资金流",
  longport_financial_report_key_metrics: "检索 Longbridge 财务报表指标",
  longport_filings: "查询 Longbridge 监管公告",
  quant_dcf: "执行 DCF 估值计算",
  quant_calc: "计算核心财务与估值指标",
  quant_risk: "计算收益率与风险回撤",
  quant_relative: "计算相对风险与超额收益",
  quant_series: "对齐时间序列指标",
  quant_screen: "横向对比同业估值指标",
  quant_indicators: "计算技术面趋势指标",
  quant_correlation: "计算跨资产相关性矩阵",
  quant_portfolio_risk: "评估组合整体风险与回撤",
  quant_optimize_portfolio: "测算组合优化权重",
  run_agent: "调度专项研究分析",
  run_agents: "批量并行调度专项研究",
  get_evidence: "读取已落库证据切片",
  list_evidence: "盘点研究证据账本",
  ask_user: "发起研究需求澄清",
};

const SOURCE_GROUP_LABELS: Record<string, string> = {
  "yahoo:quote": "Yahoo 行情",
  "yahoo:price_history": "Yahoo 历史价格",
  "yahoo:find_instrument": "Yahoo 证券检索",
  "tencent:quote": "腾讯行情",
  "tencent:price_history": "腾讯历史价格",
  "eastmoney:quote": "东方财富行情",
  "eastmoney:price_history": "东方财富历史价格",
  "eastmoney:fund_flow": "东方财富主力资金流",
  "eastmoney:find_instrument": "东方财富证券检索",
  "sina:price_history": "新浪美股日线",
  "okx:quote": "OKX 行情",
  "okx:price_history": "OKX 历史价格",
  "binance:quote": "Binance 行情",
  "binance:price_history": "Binance 历史价格",
  "longport:financial_report": "Longbridge 财报",
  "longport:filings": "Longbridge 公告",
  "quant:calc": "财务与估值计算",
  "quant:dcf": "DCF 估值",
  "quant:risk": "风险回撤",
  "quant:relative": "相对风险",
  "quant:series": "时序指标",
  "quant:screen": "同业筛选",
  "quant:indicators": "技术指标",
  "quant:correlation": "相关性矩阵",
  "quant:portfolio_risk": "组合风险",
  "quant:optimize_portfolio": "组合权重",
};

const INTERNAL_TOOLS = new Set(["list_evidence", "get_evidence"]);
const COLLAPSED_STEP_LIMIT = 6;

const stepsExpanded = ref(false);
const sourcesExpanded = ref(false);

function toolDisplayLabel(toolName: string): string {
  if (TOOL_DISPLAY_LABELS[toolName]) {
    return TOOL_DISPLAY_LABELS[toolName];
  }
  if (toolName.startsWith("longport_")) {
    return "Longbridge 只读查询";
  }
  return "执行数据源或计算调用";
}

function sourceDisplayLabel(source: string): string {
  if (SOURCE_GROUP_LABELS[source]) return SOURCE_GROUP_LABELS[source];
  return localizeSourceName(source);
}

const progress = computed(() => researchProgress(props.events));
const toolCallItems = computed(() => progress.value.tools);
const visibleToolItems = computed(() =>
  props.trace
    ? toolCallItems.value
    : toolCallItems.value.filter((item) => !INTERNAL_TOOLS.has(item.toolName)),
);

const shouldCollapseSteps = computed(
  () =>
    !props.trace && !stepsExpanded.value && visibleToolItems.value.length > COLLAPSED_STEP_LIMIT,
);

const displayedToolItems = computed(() => {
  if (!shouldCollapseSteps.value) {
    return visibleToolItems.value;
  }
  return visibleToolItems.value.slice(-COLLAPSED_STEP_LIMIT);
});

const hiddenStepCount = computed(() =>
  shouldCollapseSteps.value ? visibleToolItems.value.length - COLLAPSED_STEP_LIMIT : 0,
);

interface GroupedSourceChip {
  key: string;
  label: string;
  count: number;
  isGap: boolean;
  latestEvidenceId: string;
}

const groupedEvidenceChips = computed<GroupedSourceChip[]>(() => {
  const groups = new Map<string, GroupedSourceChip>();
  for (const event of progress.value.evidence) {
    if (event.type !== "evidence.recorded") continue;
    const isGap = event.kind === "data_gap";
    const baseLabel = sourceDisplayLabel(event.source);
    const key = `${event.source}:${isGap ? "gap" : "ok"}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.latestEvidenceId = event.evidenceId;
    } else {
      groups.set(key, {
        key,
        label: isGap ? `${baseLabel} 缺口` : baseLabel,
        count: 1,
        isGap,
        latestEvidenceId: event.evidenceId,
      });
    }
  }
  return [...groups.values()];
});

const activeSpecialists = computed(() =>
  props.specialists?.length ? props.specialists : progress.value.specialists,
);

const researchPhases = computed(() => {
  const tools = toolCallItems.value;
  const specialists = activeSpecialists.value;
  const done = props.sessionStatus === "COMPLETED";
  const running = props.sessionStatus === "RUNNING";
  const streaming = props.hasLiveStream === true;

  const isDataTool = (name: string) =>
    name.startsWith("yahoo_") ||
    name.startsWith("longport_") ||
    name.startsWith("sec_") ||
    name.startsWith("eastmoney_");
  const isAnalysisTool = (name: string) =>
    name.startsWith("quant_") || name === "run_agent" || name === "run_agents";

  const hasDataTool = tools.some((t) => isDataTool(t.toolName));
  const hasActiveData =
    running && tools.some((t) => isDataTool(t.toolName) && t.status === "started");

  const hasAnalysisTool = tools.some((t) => isAnalysisTool(t.toolName)) || specialists.length > 0;
  const hasActiveAnalysis =
    running &&
    (tools.some((t) => isAnalysisTool(t.toolName) && t.status === "started") ||
      specialists.some((s) => s.status === "running" || s.status === "queued"));

  const isWriting = running && streaming && !hasActiveData && !hasActiveAnalysis;

  const dataState = hasActiveData
    ? "active"
    : hasDataTool || done
      ? "done"
      : running && !hasActiveAnalysis && !streaming
        ? "active"
        : "pending";

  const analysisState = hasActiveAnalysis ? "active" : hasAnalysisTool ? "done" : "pending";

  const thirdLabel =
    running && streaming && props.finalizingOverview ? "整理核心结论与核验" : "撰写与核验研报";

  const writingState = done ? "done" : isWriting ? "active" : "pending";

  return [
    { label: "采集行情与财报", state: dataState },
    { label: "量化与多维分析", state: analysisState },
    { label: thirdLabel, state: writingState },
  ] as const;
});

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
    case "AWAITING_CLARIFICATION":
      return "等待澄清";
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
      return "secondary" as const;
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
  <section
    data-testid="stage-timeline"
    :class="
      embedded
        ? 'overflow-hidden border-t border-border/50 pt-1'
        : 'overflow-hidden rounded-2xl border border-border/70 bg-card/80 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
    "
  >
    <!-- Header bar (hidden visually when embedded inside DeepResearchProgress to avoid double cards/headers) -->
    <div
      data-testid="timeline-status-banner"
      :class="
        embedded
          ? 'sr-only'
          : 'flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-4 py-2.5'
      "
    >
      <div class="flex items-center gap-2 text-xs font-semibold text-foreground">
        <Activity
          v-if="sessionStatus === 'RUNNING'"
          class="h-3.5 w-3.5 animate-pulse text-primary"
        />
        <HelpCircle
          v-else-if="sessionStatus === 'AWAITING_CLARIFICATION'"
          class="h-3.5 w-3.5 text-primary"
        />
        <PauseCircle
          v-else-if="sessionStatus === 'PAUSED_QUOTA' || sessionStatus === 'INTERRUPTED'"
          class="h-3.5 w-3.5 text-amber-600"
        />
        <CheckCircle2
          v-else-if="sessionStatus === 'COMPLETED'"
          class="h-3.5 w-3.5 text-emerald-600"
        />
        <XCircle v-else-if="sessionStatus === 'FAILED'" class="h-3.5 w-3.5 text-destructive" />
        <Clock v-else class="h-3.5 w-3.5 text-muted-foreground" />
        <span>研究进程</span>
        <span class="font-normal text-muted-foreground">·</span>
        <span
          data-testid="timeline-evidence-count"
          class="font-normal text-muted-foreground tabular-nums"
        >
          {{ recordedEvidenceCount }} 条证据
        </span>
      </div>

      <Badge
        :variant="statusBadgeVariant"
        data-testid="timeline-status-badge"
        class="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      >
        {{ statusLabel }}
      </Badge>
    </div>

    <!-- 3-Stage Inline Stepper -->
    <ol
      v-if="!trace"
      data-testid="timeline-phase-stepper"
      class="grid grid-cols-3 border-b border-border/50 bg-background/40 text-[11px]"
    >
      <li
        v-for="(phase, idx) in researchPhases"
        :key="phase.label"
        class="flex items-center gap-1.5 px-3.5 py-2"
        :class="[
          idx > 0 ? 'border-l border-border/40' : '',
          phase.state === 'done'
            ? 'text-foreground/85'
            : phase.state === 'active'
              ? 'bg-primary/[0.04] font-medium text-primary'
              : 'text-muted-foreground',
        ]"
      >
        <CheckCircle2
          v-if="phase.state === 'done'"
          class="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
        <Loader2 v-else-if="phase.state === 'active'" class="h-3 w-3 shrink-0 animate-spin text-primary" />
        <span
          v-else
          class="flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-border text-[9px] text-muted-foreground"
        >
          {{ idx + 1 }}
        </span>
        <span class="truncate">{{ phase.label }}</span>
      </li>
    </ol>

    <!-- Alerts -->
    <div
      v-if="
        (!embedded && sessionStatus === 'PAUSED_QUOTA') ||
        (!embedded && (sessionStatus === 'FAILED' || (trace && sessionStatus === 'INTERRUPTED')) && runError) ||
        deniedAlerts.length > 0
      "
      class="space-y-2 border-b border-border/50 px-4 py-3"
    >
      <Alert
        v-if="!embedded && sessionStatus === 'PAUSED_QUOTA'"
        data-testid="timeline-quota-alert"
        title="AI 引擎配额或鉴权受限，已暂停"
        :description="
          trace && runError
            ? [runError.message, runError.guidance].filter(Boolean).join(' · ')
            : (runError?.guidance ??
              '已采集的数据与计算证据已保留在本地账本中，可一键切换另一 AI 引擎从断点继续。')
        "
      >
        <template #icon>
          <AlertTriangle class="h-4 w-4 text-amber-600" />
        </template>
      </Alert>

      <div
        v-else-if="!embedded && (sessionStatus === 'FAILED' || (trace && sessionStatus === 'INTERRUPTED')) && runError"
        data-testid="timeline-error-alert"
        role="alert"
        class="flex items-start gap-2 border-l-2 border-destructive/60 bg-destructive/[0.04] px-3.5 py-2 text-xs"
      >
        <XCircle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive/80" />
        <div class="min-w-0 space-y-0.5">
          <p class="font-medium text-foreground">
            {{ trace ? runError.errorCode : "研究未完成" }}
          </p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            {{
              trace
                ? [runError.message, runError.guidance].filter(Boolean).join(" · ")
                : runError.guidance || "请稍后重试，或切换其他 AI 引擎继续研究。"
            }}
          </p>
        </div>
      </div>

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
                已拦截未授权调用
                <code class="rounded bg-destructive/15 px-1 py-0.5 font-mono">{{ denied.toolName }}</code>：{{ denied.reason }}
              </template>
              <span v-else>已拦截未授权操作，研究数据已保留。</span>
            </p>
          </template>
        </Alert>
      </div>
    </div>

    <!-- Deduplicated Live Sources Strip -->
    <div
      v-if="progress.evidence.length"
      data-testid="live-evidence-sources"
      class="flex flex-wrap items-center gap-1.5 border-b border-border/50 bg-muted/10 px-4 py-2.5"
    >
      <span class="mr-1 text-[11px] font-medium text-muted-foreground">来源</span>
      <template v-if="groupedEvidenceChips.length">
        <button
          v-for="chip in trace && !sourcesExpanded ? groupedEvidenceChips.slice(0, 8) : groupedEvidenceChips"
          :key="chip.key"
          type="button"
          class="inline-flex max-w-[220px] items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors"
          :class="
            chip.isGap
              ? 'border-amber-500/30 bg-amber-500/5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300'
              : 'border-border/70 bg-background text-foreground/85 hover:border-primary/40 hover:text-foreground'
          "
          :title="chip.label"
          @click="emit('selectEvidence', chip.latestEvidenceId)"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="chip.isGap ? 'bg-amber-500' : 'bg-primary/75'"
          />
          <span class="truncate">{{ chip.label }}</span>
          <span
            v-if="chip.count > 1"
            class="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums"
          >
            ×{{ chip.count }}
          </span>
        </button>
        <button
          v-if="trace && groupedEvidenceChips.length > 8"
          type="button"
          class="inline-flex items-center rounded-md border border-dashed border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          @click="sourcesExpanded = !sourcesExpanded"
        >
          {{ sourcesExpanded ? "收起" : `展开其余 ${groupedEvidenceChips.length - 8} 类` }}
        </button>
      </template>
    </div>

    <!-- Compact Step Feed -->
    <div class="px-4 py-3" data-testid="timeline-tool-calls">
      <div class="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span class="font-medium">已执行步骤</span>
        <span class="tabular-nums">
          {{
            toolCallItems.some((item) => item.callId === undefined)
              ? "含历史工具事件，调用次数无法精确统计"
              : `${toolCallItems.length} 步`
          }}
          · {{ recordedEvidenceCount }} 条{{ newEvidenceCount === undefined ? "证据" : "新增证据" }}
        </span>
      </div>

      <div
        v-if="visibleToolItems.length === 0 && sessionStatus !== 'FAILED'"
        data-testid="timeline-empty-tools"
        class="rounded-xl border border-dashed border-border/70 bg-muted/10 px-4 py-5 text-center text-xs text-muted-foreground"
      >
        {{
          sessionStatus === "RUNNING"
            ? "正在连接 AI 引擎并调度数据源查询（通常需要 30 秒 ~ 2 分钟）..."
            : sessionStatus === "AWAITING_CLARIFICATION"
              ? "等待补充澄清信息后继续执行..."
              : "暂无工具调用记录。"
        }}
      </div>

      <template v-else-if="visibleToolItems.length > 0">
        <button
          v-if="hiddenStepCount > 0"
          type="button"
          class="mb-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="stepsExpanded = true"
        >
          <ChevronDown class="h-3 w-3" />
          <span>展开更早的 {{ hiddenStepCount }} 个步骤（共 {{ visibleToolItems.length }} 步）</span>
        </button>

        <ol
          class="relative space-y-0.5 pl-6 before:absolute before:bottom-3 before:left-[9px] before:top-3 before:w-px before:bg-border/70"
        >
          <li
            v-for="(item, idx) in displayedToolItems"
            :key="item.callId ?? item.seq"
            :data-testid="`tool-call-item-${idx}`"
            class="relative flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-muted/50"
          >
            <!-- Timeline node centered cleanly on rail (never clipped) -->
            <span
              class="absolute -left-[22px] top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full bg-card"
            >
              <CheckCircle2
                v-if="item.status === 'succeeded'"
                class="h-3 w-3 text-emerald-600 dark:text-emerald-400"
              />
              <XCircle v-else-if="item.status === 'failed'" class="h-3 w-3 text-destructive" />
              <Loader2
                v-else-if="item.callId && sessionStatus === 'RUNNING'"
                class="h-3 w-3 animate-spin text-primary"
              />
              <Clock v-else class="h-3 w-3 text-muted-foreground" />
            </span>

            <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              <span
                class="min-w-0 truncate font-medium"
                :class="item.status === 'failed' ? 'text-destructive/90' : 'text-foreground/90'"
                :title="toolDisplayLabel(item.toolName)"
              >
                {{ toolDisplayLabel(item.toolName) }}
              </span>
              <code
                v-if="trace"
                :title="item.toolName"
                class="hidden max-w-[140px] shrink truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block"
              >
                {{ item.toolName }}
              </code>
              <span
                v-if="item.status !== 'failed'"
                data-testid="verified-tool-badge"
                title="已验证只读工具"
                class="inline-flex shrink-0 items-center text-emerald-600/75 dark:text-emerald-400/75"
              >
                <ShieldCheck class="h-3 w-3" />
                <span class="sr-only">已验证工具</span>
              </span>
              <span
                v-else
                class="shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive"
              >
                失败
              </span>
            </div>

            <div class="flex shrink-0 items-center gap-2 text-[11px]">
              <span
                v-if="trace && item.source"
                :title="item.source"
                class="hidden max-w-[92px] truncate font-mono text-[10px] text-muted-foreground md:inline-block"
              >
                {{ item.source }}
              </span>
              <span
                v-if="item.durationMs !== undefined"
                class="font-mono text-muted-foreground tabular-nums"
              >
                {{ formatDuration(item.durationMs) }}
              </span>
              <button
                v-if="item.evidenceId"
                type="button"
                data-testid="tool-call-evidence-id"
                class="font-medium text-primary transition-colors hover:underline"
                :class="trace ? 'font-mono text-[10px]' : ''"
                @click="emit('selectEvidence', item.evidenceId)"
              >
                {{ trace ? item.evidenceId : "查看证据" }}
              </button>
              <span
                class="min-w-[3.5rem] text-right font-medium"
                :class="
                  item.status === 'failed'
                    ? 'text-destructive'
                    : item.status === 'succeeded'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-primary'
                "
              >
                {{
                  item.callId === undefined
                    ? item.status === "started"
                      ? "结果未知"
                      : toolStatusLabel(item.status)
                    : item.status === "started" && sessionStatus !== "RUNNING"
                      ? "未记录"
                      : toolStatusLabel(item.status)
                }}
              </span>
            </div>
          </li>
        </ol>

        <button
          v-if="!trace && stepsExpanded && visibleToolItems.length > COLLAPSED_STEP_LIMIT"
          type="button"
          class="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="stepsExpanded = false"
        >
          <ChevronUp class="h-3 w-3" />
          <span>收起为最近 {{ COLLAPSED_STEP_LIMIT }} 步</span>
        </button>
      </template>
    </div>
  </section>
</template>
