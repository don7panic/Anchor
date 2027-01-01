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
  yahoo_profile: "获取公司概况与估值快照",
  yahoo_estimates: "获取盈利预期与分析师评级",
  yahoo_find_instrument: "检索证券标的",
  yahoo_news: "检索相关市场新闻资讯",
  yahoo_corporate_actions: "查询分红与拆股公司行动",
  yahoo_comps: "拉取同业可比公司估值",
  yahoo_ownership: "查询机构持股与内部人交易",
  markets: "获取跨市场指数与大类资产快照",
  prediction_markets: "检索预测市场隐含概率",
  macro_series: "拉取宏观经济与利率时间序列",
  screen: "执行行业财务指标筛选",
  use_skill: "加载专项投研分析框架",
  eastmoney_fund_flow: "获取东方财富主力资金流",
  cn_hk_fundamentals: "查询 A/港股核心财务与业绩预告",
  cn_hk_announcements: "查询 A/港股官方公告",
  longport_financial_report_key_metrics: "检索 Longbridge 财务报表指标",
  longport_financial_report: "查询 Longbridge 财务报表",
  longport_financial_report_latest: "获取 Longbridge 最新财报",
  longport_filings: "查询 Longbridge 监管公告",
  sec_statements: "查询 SEC 财务报表",
  sec_filings: "查询 SEC 监管公告",
  sec_facts: "获取 SEC 财务数据",
  sec_submissions: "查询 SEC 申报文件",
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
  "eastmoney:fundamentals": "东方财富财务指标",
  "eastmoney:announcements": "东方财富公司公告",
  "eastmoney:find_instrument": "东方财富证券检索",
  "sina:price_history": "新浪美股日线",
  "okx:quote": "OKX 行情",
  "okx:price_history": "OKX 历史价格",
  "binance:quote": "Binance 行情",
  "binance:price_history": "Binance 历史价格",
  "longport:financial_report": "Longbridge 财报",
  "longport:filings": "Longbridge 公告",
  "sec:statements": "SEC 财务报表",
  "sec:filings": "SEC 监管公告",
  "sec:facts": "SEC 财务数据",
  "sec:submissions": "SEC 申报文件",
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
const COLLAPSED_STEP_LIMIT = 16;

const stepsExpanded = ref(false);
const sourcesExpanded = ref(false);

function toolDisplayLabel(toolName: string): string {
  if (TOOL_DISPLAY_LABELS[toolName]) {
    return TOOL_DISPLAY_LABELS[toolName];
  }
  if (toolName.startsWith("longport_")) {
    return "Longbridge 只读查询";
  }
  if (toolName.startsWith("ths_fuyao_")) {
    return "同花顺扶摇只读查询";
  }
  if (toolName.startsWith("sec_")) {
    return "查询 SEC 监管数据";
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

interface GroupedToolStep {
  key: string;
  label: string;
  toolName: string;
  status: ToolCallProgressItem["status"];
  hasCallId: boolean;
  count: number;
  evidenceIds: string[];
  latestEvidenceId: string | undefined;
  source: string | undefined;
  durationMs: number | undefined;
  callId: string | undefined;
  seq: number;
}

const evidenceMetricLabelById = computed(() => {
  const labels = new Map<string, string>();
  for (const event of progress.value.evidence) {
    if (event.type !== "evidence.recorded") continue;
    const payload = event.rawPayload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const metricLabel = (payload as Record<string, unknown>).metricLabel;
      if (typeof metricLabel === "string" && metricLabel.trim()) {
        labels.set(event.evidenceId, metricLabel.trim());
      }
    }
  }
  return labels;
});

const groupedToolItems = computed<GroupedToolStep[]>(() => {
  if (props.trace) {
    return visibleToolItems.value.map((item) => {
      const baseLabel = toolDisplayLabel(item.toolName);
      const metricLabel =
        item.toolName === "quant_calc" && item.evidenceId
          ? evidenceMetricLabelById.value.get(item.evidenceId)
          : undefined;
      return {
        key: String(item.callId ?? item.seq),
        label: metricLabel ? `${baseLabel} · ${metricLabel}` : baseLabel,
        toolName: item.toolName,
        status: item.status,
        hasCallId: item.callId !== undefined,
        count: 1,
        evidenceIds: item.evidenceId ? [item.evidenceId] : [],
        latestEvidenceId: item.evidenceId,
        source: item.source,
        durationMs: item.durationMs,
        callId: item.callId,
        seq: item.seq,
      };
    });
  }

  const groups: GroupedToolStep[] = [];
  for (const item of visibleToolItems.value) {
    const label = toolDisplayLabel(item.toolName);
    const hasCallId = item.callId !== undefined;
    const last = groups[groups.length - 1];
    if (
      last &&
      last.label === label &&
      last.status === item.status &&
      last.hasCallId === hasCallId
    ) {
      last.count += 1;
      if (item.evidenceId) {
        if (!last.evidenceIds.includes(item.evidenceId)) {
          last.evidenceIds.push(item.evidenceId);
        }
        last.latestEvidenceId = item.evidenceId;
      }
    } else {
      groups.push({
        key: String(item.callId ?? item.seq),
        label,
        toolName: item.toolName,
        status: item.status,
        hasCallId,
        count: 1,
        evidenceIds: item.evidenceId ? [item.evidenceId] : [],
        latestEvidenceId: item.evidenceId,
        source: item.source,
        durationMs: item.durationMs,
        callId: item.callId,
        seq: item.seq,
      });
    }
  }
  return groups;
});

const shouldCollapseSteps = computed(
  () =>
    !props.trace && !stepsExpanded.value && groupedToolItems.value.length > COLLAPSED_STEP_LIMIT,
);

const displayedToolItems = computed(() => {
  if (!shouldCollapseSteps.value) {
    return groupedToolItems.value;
  }
  return groupedToolItems.value.slice(-COLLAPSED_STEP_LIMIT);
});

const hiddenStepCount = computed(() =>
  shouldCollapseSteps.value ? groupedToolItems.value.length - COLLAPSED_STEP_LIMIT : 0,
);

interface GroupedSourceChip {
  key: string;
  baseLabel: string;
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
    const key = `${baseLabel}:${isGap ? "gap" : "ok"}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.latestEvidenceId = event.evidenceId;
    } else {
      groups.set(key, {
        key,
        baseLabel,
        label: isGap ? `${baseLabel} 缺口` : baseLabel,
        count: 1,
        isGap,
        latestEvidenceId: event.evidenceId,
      });
    }
  }
  return [...groups.values()];
});

const normalEvidenceChips = computed(() =>
  groupedEvidenceChips.value.filter((chip) => !chip.isGap),
);
const gapEvidenceChips = computed(() => groupedEvidenceChips.value.filter((chip) => chip.isGap));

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
    name.startsWith("eastmoney_") ||
    name.startsWith("ths_fuyao_") ||
    name === "cn_hk_fundamentals" ||
    name === "cn_hk_announcements" ||
    name === "markets" ||
    name === "macro_series" ||
    name === "prediction_markets";
  const isAnalysisTool = (name: string) =>
    name.startsWith("quant_") || name === "screen" || name === "run_agent" || name === "run_agents";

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
      return props.trace ? "失败" : "已跳过";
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
        ? 'space-y-1.5'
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

    <!-- Lightweight Single-Line Phase Indicator (only while RUNNING) -->
    <ol
      v-if="!trace && sessionStatus === 'RUNNING'"
      data-testid="timeline-phase-stepper"
      :class="
        embedded
          ? 'flex flex-wrap items-center gap-x-2 gap-y-1 pb-0.5 text-[11px]'
          : 'flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/50 px-4 py-2 text-[11px]'
      "
    >
      <li
        v-for="(phase, idx) in researchPhases"
        :key="phase.label"
        class="inline-flex items-center gap-1"
        :class="
          phase.state === 'done'
            ? 'text-foreground/85'
            : phase.state === 'active'
              ? 'font-medium text-primary'
              : 'text-muted-foreground/70'
        "
      >
        <span v-if="idx > 0" class="mr-1 text-muted-foreground/40">›</span>
        <CheckCircle2
          v-if="phase.state === 'done'"
          class="h-3 w-3 shrink-0 text-emerald-600/80 dark:text-emerald-400/80"
        />
        <span
          v-else-if="phase.state === 'active'"
          class="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary"
        />
        <span
          v-else
          class="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/35"
        />
        <span>{{ phase.label }}</span>
      </li>
    </ol>

    <!-- Alerts -->
    <div
      v-if="
        (!embedded && sessionStatus === 'PAUSED_QUOTA') ||
        (!embedded && (sessionStatus === 'FAILED' || (trace && sessionStatus === 'INTERRUPTED')) && runError) ||
        deniedAlerts.length > 0
      "
      :class="embedded ? 'space-y-1.5' : 'space-y-2 border-b border-border/50 px-4 py-3'"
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

    <!-- Deduplicated Sources Strip (Trace drawer / standalone only; embedded uses minimal bottom line) -->
    <div
      v-if="!embedded && progress.evidence.length"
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
            v-if="trace || chip.count > 1"
            class="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums"
          >
            {{ trace ? chip.count : `×${chip.count}` }}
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

    <!-- Step Feed -->
    <div :class="embedded ? 'space-y-1.5' : 'px-4 py-3'" data-testid="timeline-tool-calls">
      <div
        :class="
          embedded
            ? 'sr-only'
            : 'mb-2 flex items-center justify-between text-[11px] text-muted-foreground'
        "
      >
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
        :class="
          embedded
            ? 'py-1 text-xs text-muted-foreground'
            : 'rounded-xl border border-dashed border-border/70 bg-muted/10 px-4 py-5 text-center text-xs text-muted-foreground'
        "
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
          class="mb-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          @click="stepsExpanded = true"
        >
          <ChevronDown class="h-3 w-3" />
          <span>展开更早的 {{ hiddenStepCount }} 个步骤（共 {{ groupedToolItems.length }} 组）</span>
        </button>

        <!-- Embedded minimal Claude + Linear aligned vertical timeline -->
        <ol
          v-if="embedded"
          class="relative space-y-0.5 pl-5"
          :class="
            displayedToolItems.length > 1
              ? 'before:pointer-events-none before:absolute before:bottom-3 before:left-[7px] before:top-3 before:w-px before:bg-border/75'
              : ''
          "
        >
          <li
            v-for="(item, idx) in displayedToolItems"
            :key="item.key"
            :data-testid="`tool-call-item-${idx}`"
            class="group relative -mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted/45"
          >
            <span
              v-if="item.status === 'started' && item.hasCallId && sessionStatus === 'RUNNING'"
              class="pointer-events-none absolute -left-[4.5px] top-1/2 flex h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card"
            >
              <Loader2 class="h-3 w-3 animate-spin text-primary" />
            </span>
            <span
              v-else
              class="pointer-events-none absolute -left-[4.5px] top-1/2 h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card"
              :class="
                item.status === 'succeeded'
                  ? 'bg-emerald-500/80 dark:bg-emerald-400/80'
                  : item.status === 'failed'
                    ? 'bg-amber-500/80'
                    : 'bg-muted-foreground/45'
              "
            />

            <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              <span
                class="min-w-0 truncate"
                :class="item.status === 'failed' ? 'text-muted-foreground' : 'text-foreground/85'"
                :title="item.label"
              >
                {{ item.label }}
              </span>
              <span
                v-if="item.count > 1"
                data-testid="tool-call-group-count"
                class="shrink-0 rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums"
              >
                ×{{ item.count }}
              </span>
              <span v-if="item.status !== 'failed'" data-testid="verified-tool-badge" class="sr-only">
                已验证工具
              </span>
            </div>

            <div class="flex shrink-0 items-center gap-2 text-[11px]">
              <button
                v-if="item.latestEvidenceId"
                type="button"
                data-testid="tool-call-evidence-id"
                class="text-muted-foreground/55 transition-colors group-hover:text-primary hover:underline"
                @click="emit('selectEvidence', item.latestEvidenceId)"
              >
                {{ item.evidenceIds.length > 1 ? `查看 ${item.evidenceIds.length} 条证据` : "查看证据" }}
              </button>
              <span
                v-if="item.status === 'failed'"
                class="text-amber-600/90 dark:text-amber-400/90"
              >
                已跳过
              </span>
              <span
                v-else-if="item.status === 'started'"
                :class="
                  item.hasCallId && sessionStatus === 'RUNNING'
                    ? 'text-primary/80'
                    : 'text-muted-foreground/75'
                "
              >
                {{
                  !item.hasCallId
                    ? "结果未知"
                    : sessionStatus === "RUNNING"
                      ? "执行中"
                      : "未记录"
                }}
              </span>
              <span v-else class="sr-only">已完成</span>
            </div>
          </li>
        </ol>

        <!-- Trace drawer / standalone detailed timeline -->
        <ol
          v-else
          class="relative space-y-0.5 pl-6 before:absolute before:bottom-3 before:left-[9px] before:top-3 before:w-px before:bg-border/70"
        >
          <li
            v-for="(item, idx) in displayedToolItems"
            :key="item.key"
            :data-testid="`tool-call-item-${idx}`"
            class="relative flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-muted/50"
          >
            <span
              class="absolute -left-[22px] top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full bg-card"
            >
              <CheckCircle2
                v-if="item.status === 'succeeded'"
                class="h-3 w-3 text-emerald-600 dark:text-emerald-400"
              />
              <XCircle
                v-else-if="item.status === 'failed'"
                class="h-3 w-3"
                :class="trace ? 'text-destructive' : 'text-amber-600'"
              />
              <Loader2
                v-else-if="item.hasCallId && sessionStatus === 'RUNNING'"
                class="h-3 w-3 animate-spin text-primary"
              />
              <Clock v-else class="h-3 w-3 text-muted-foreground" />
            </span>

            <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              <span
                class="min-w-0 truncate font-medium"
                :class="
                  item.status === 'failed'
                    ? trace
                      ? 'text-destructive/90'
                      : 'text-muted-foreground'
                    : 'text-foreground/90'
                "
                :title="item.label"
              >
                {{ item.label }}
              </span>
              <span
                v-if="!trace && item.count > 1"
                data-testid="tool-call-group-count"
                class="shrink-0 rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums"
              >
                ×{{ item.count }}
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
                v-if="trace && item.durationMs !== undefined"
                class="font-mono text-muted-foreground tabular-nums"
              >
                {{ formatDuration(item.durationMs) }}
              </span>
              <button
                v-if="item.latestEvidenceId"
                type="button"
                data-testid="tool-call-evidence-id"
                class="font-medium text-primary transition-colors hover:underline"
                :class="trace ? 'font-mono text-[10px]' : ''"
                @click="emit('selectEvidence', item.latestEvidenceId)"
              >
                {{
                  trace
                    ? item.latestEvidenceId
                    : item.evidenceIds.length > 1
                      ? `查看 ${item.evidenceIds.length} 条证据`
                      : "查看证据"
                }}
              </button>
              <span
                v-if="trace || item.status !== 'succeeded'"
                class="min-w-[3.5rem] text-right font-medium"
                :class="
                  item.status === 'failed'
                    ? trace
                      ? 'text-destructive'
                      : 'text-amber-600 dark:text-amber-400'
                    : item.status === 'succeeded'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-primary'
                "
              >
                {{
                  !item.hasCallId
                    ? item.status === "started"
                      ? "结果未知"
                      : toolStatusLabel(item.status)
                    : item.status === "started" && sessionStatus !== "RUNNING"
                      ? "未记录"
                      : toolStatusLabel(item.status)
                }}
              </span>
              <span v-else class="sr-only">已完成</span>
            </div>
          </li>
        </ol>

        <button
          v-if="!trace && stepsExpanded && groupedToolItems.length > COLLAPSED_STEP_LIMIT"
          type="button"
          class="mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          @click="stepsExpanded = false"
        >
          <ChevronUp class="h-3 w-3" />
          <span>收起为最近 {{ COLLAPSED_STEP_LIMIT }} 步</span>
        </button>
      </template>
    </div>

    <!-- Embedded subtle sources footer & amber data gap note -->
    <div
      v-if="embedded && progress.evidence.length > 0"
      data-testid="live-evidence-sources"
      class="mt-3 space-y-1.5 border-t border-border/45 pt-2.5 text-[11px]"
    >
      <div
        v-if="normalEvidenceChips.length > 0"
        class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground/65"
      >
        <span>参考来源：</span>
        <template v-for="(chip, idx) in normalEvidenceChips" :key="chip.key">
          <span v-if="idx > 0" class="text-muted-foreground/40">·</span>
          <button
            type="button"
            class="transition-colors hover:text-foreground hover:underline"
            @click="emit('selectEvidence', chip.latestEvidenceId)"
          >
            {{ chip.baseLabel }}
          </button>
        </template>
      </div>

      <div
        v-if="gapEvidenceChips.length > 0"
        data-testid="timeline-data-gaps"
        class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-amber-700/90 dark:text-amber-400/90"
      >
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500/80" />
        <span>部分数据源暂无记录：</span>
        <template v-for="(chip, idx) in gapEvidenceChips" :key="chip.key">
          <span v-if="idx > 0" class="text-amber-600/60">、</span>
          <button
            type="button"
            class="underline decoration-amber-500/40 underline-offset-2 transition-colors hover:text-amber-800 dark:hover:text-amber-300"
            @click="emit('selectEvidence', chip.latestEvidenceId)"
          >
            {{ chip.baseLabel }}
          </button>
        </template>
      </div>
    </div>
  </section>
</template>
