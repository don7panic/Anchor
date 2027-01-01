<script setup lang="ts">
import ClarificationCard from "@/components/ClarificationCard.vue";
import DeepResearchProgress from "@/components/DeepResearchProgress.vue";
import ReportReader, { type ReportViewTab } from "@/components/ReportReader.vue";
import ResearchMarkdown from "@/components/ResearchMarkdown.vue";
import Button from "@/components/ui/Button.vue";
import {
  type SpecialistActivityState,
  type TurnClarificationState,
  type TurnStreamState,
  extractLiveStreamingMarkdown,
  isFinalizingOverview,
  useBridgeClient,
} from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { sanitizeDisplayText } from "@/utils/export-report";
import { modelConfigLabel } from "@/utils/model-label";
import { hasLegacyPlainLanguageNote, stripLegacyPlainLanguageNote } from "@/utils/report-helpers";
import {
  type CitationSource,
  type ClarificationAnswerRequest,
  type EvidenceRecord,
  type ModelCatalog,
  type SessionTurn,
  type WorkbenchEvent,
  citationsOf,
} from "@anchor/shared";
import { AlertTriangle, ChevronDown, ListChecks, Play, Terminal, Zap } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

interface Props {
  turn: SessionTurn;
  catalog?: ModelCatalog | null;
  stream?: TurnStreamState | undefined;
  events?: readonly WorkbenchEvent[];
  sessionTurns?: readonly SessionTurn[];
  evidence?: readonly EvidenceRecord[];
  ticker?: string | null;
  processEvidenceCount?: number | null;
  isLatestTurn?: boolean;
  isSessionRunning?: boolean;
  clarificationSubmitting?: boolean;
  clarificationError?: string | null;
  forcePrintExpanded?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  stream: undefined,
  events: () => [],
  sessionTurns: () => [],
  ticker: null,
  processEvidenceCount: null,
  isLatestTurn: false,
  isSessionRunning: false,
  clarificationSubmitting: false,
  clarificationError: null,
  forcePrintExpanded: false,
});

const emit = defineEmits<{
  selectCitation: [payload: { source: CitationSource; evidence: EvidenceRecord | null }];
  selectUnusedEvidence: [evidence: EvidenceRecord];
  selectEvidence: [evidenceId: string, specialist?: SpecialistActivityState];
  openProcess: [turnId: string];
  executePlan: [turn: SessionTurn];
  saveThesis: [turn: SessionTurn];
  submitClarification: [payload: { turnId: string; answer: ClarificationAnswerRequest }];
  reportTabChange: [payload: { turnId: string; tab: ReportViewTab }];
}>();

const mountedWithoutReport = props.turn.report === null;
const completedLive = ref(false);

watch(
  () => props.turn.report,
  (next, prev) => {
    if (mountedWithoutReport && !prev && next) {
      completedLive.value = true;
    }
  },
);

const progress = computed(() => turnProgress(props.turn, props.events, props.sessionTurns));
const turnEvidenceCount = computed(() => progress.value.newEvidence.length);

const isPlainLanguage = computed(
  () => props.turn.plainLanguage === true || hasLegacyPlainLanguageNote(props.turn.prompt),
);
const reportModelLabel = computed<string | null>(() => {
  const modelId = props.turn.actualConfig?.modelId;
  if (!modelId) return null;
  return modelConfigLabel(props.catalog, modelId, props.turn.actualConfig?.effortId);
});
const safePrompt = computed(() =>
  stripLegacyPlainLanguageNote(sanitizeDisplayText(props.turn.prompt)),
);

const isCollapsedFailedHistory = computed(
  () =>
    !props.isLatestTurn &&
    !props.turn.report &&
    (props.turn.status === "FAILED" || props.turn.status === "INTERRUPTED"),
);
const failedHistoryExpanded = ref(false);

const showExecutePlanBar = computed(
  () => props.turn.mode === "plan" && props.turn.status === "COMPLETED" && props.isLatestTurn,
);

const bridge = useBridgeClient();
const sessionEvidence = computed(() => props.evidence ?? bridge.evidence.value);

const activeClarification = computed<TurnClarificationState | null>(() => {
  const streamClarification = props.stream?.clarification;
  if (streamClarification) {
    if (
      streamClarification.status === "answered" ||
      props.turn.status === "AWAITING_CLARIFICATION"
    ) {
      return streamClarification;
    }
    return null;
  }
  const pending = bridge.pendingClarification.value;
  if (
    props.turn.status === "AWAITING_CLARIFICATION" &&
    pending &&
    pending.turnId === props.turn.id
  ) {
    return {
      set: pending,
      answers: [],
      status: "pending",
    };
  }
  return null;
});

const liveStreamingMarkdown = computed(() => extractLiveStreamingMarkdown(props.stream?.rawTrace));

const finalizingOverview = computed(() => isFinalizingOverview(props.stream?.rawTrace));

const showLiveStream = computed(
  () =>
    !props.turn.report &&
    (props.turn.status === "RUNNING" || props.turn.status === "COMPLETED") &&
    liveStreamingMarkdown.value.length > 0,
);

const showPartialStream = computed(() => {
  if (props.turn.report) return false;
  if (
    props.turn.status !== "FAILED" &&
    props.turn.status !== "INTERRUPTED" &&
    props.turn.status !== "PAUSED_QUOTA"
  ) {
    return false;
  }
  const text = liveStreamingMarkdown.value.trim();
  if (text.length < 40) return false;
  if (/^(?:DimAgent|Error|HTTP\s+\d|请求参数无效)/i.test(text) && !text.includes("\n")) {
    return false;
  }
  // Suppress intermediate agent tool-use narration (no Markdown headings, ends with "现在输出完整报告" etc.)
  if (
    !/^#{1,3}\s/m.test(text) &&
    /(?:我先查找|工具已就绪|现在拉取|现在输出完整报告|所有行情数据均已获取)/.test(text)
  ) {
    return false;
  }
  return true;
});

const liveCitationAudit = computed(() => {
  if (!showLiveStream.value && !showPartialStream.value) {
    return {
      numberedMarkdown: "",
      sources: [],
      validCitations: [],
      missingCitations: [],
      unusedEvidenceIds: [],
    };
  }
  return citationsOf(liveStreamingMarkdown.value, sessionEvidence.value);
});

function handleLiveCitationSelect(source: CitationSource): void {
  const record =
    sessionEvidence.value.find((item) => item.evidenceId === source.evidenceId) ?? null;
  emit("selectCitation", { source, evidence: record });
}

function handleSpecialistViewEvidence(
  evidenceId: string,
  specialist?: SpecialistActivityState,
): void {
  emit("selectEvidence", evidenceId, specialist);
}
</script>

<template>
  <section
    :data-testid="`conversation-turn-${turn.turnIndex}`"
    :data-turn-id="turn.id"
    :data-turn-status="turn.status"
    class="space-y-3"
  >
    <div
      v-if="isCollapsedFailedHistory && !failedHistoryExpanded"
      :data-testid="`turn-user-bubble-${turn.turnIndex}`"
      class="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-2 text-xs text-muted-foreground"
    >
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 text-left transition-colors hover:text-foreground"
        @click="failedHistoryExpanded = true"
      >
        <AlertTriangle class="h-3.5 w-3.5 shrink-0 text-amber-600/80" />
        <span class="shrink-0 font-medium">第 {{ turn.turnIndex }} 轮未完成</span>
        <span class="truncate text-muted-foreground/80">{{ safePrompt }}</span>
        <ChevronDown class="h-3.5 w-3.5 shrink-0" />
      </button>
      <Button
        variant="ghost"
        size="sm"
        data-testid="turn-trace-btn"
        :aria-label="'查看第 ' + turn.turnIndex + ' 轮 Trace'"
        class="h-6 shrink-0 gap-1 px-2 text-[11px] text-muted-foreground"
        @click="emit('openProcess', turn.id)"
      >
        <Terminal class="h-3 w-3" /> Trace
      </Button>
    </div>

    <template v-else>
    <div class="space-y-3">
      <div :data-testid="`turn-user-bubble-${turn.turnIndex}`">
        <p
          :class="
            turn.turnIndex === 1
              ? 'editorial-heading text-xl font-medium leading-snug tracking-tight text-foreground sm:text-2xl'
              : 'text-sm font-medium leading-snug text-foreground/90'
          "
        >
          {{ safePrompt }}
        </p>
      </div>

      <DeepResearchProgress
        :turn="turn"
        :events="events"
        :session-turns="sessionTurns"
        :stream="stream"
        @select-evidence="handleSpecialistViewEvidence"
      >
        <template #meta>
          <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-normal text-muted-foreground/75">
            <span
              data-testid="turn-mode-badge"
              class="inline-flex items-center gap-1"
            >
              <ListChecks v-if="turn.mode === 'plan'" class="h-3 w-3 text-amber-600/75" />
              <Zap v-else class="h-3 w-3 text-muted-foreground/70" />
              <span>{{ turn.mode === "plan" ? "计划模式" : "自动分析" }}</span>
            </span>

            <span
              v-if="isPlainLanguage"
              data-testid="turn-plain-language-badge"
              class="inline-flex items-center rounded bg-muted/70 px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
            >
              大白话
            </span>

            <span
              v-if="turn.skillId"
              data-testid="turn-skill-chip"
              class="inline-flex items-center gap-0.5 font-mono text-[11px] text-muted-foreground/70"
            >
              <span>·</span>
              <span>/{{ sanitizeDisplayText(turn.skillId) }}</span>
            </span>

            <span
              v-if="turn.agentId === 'codex'"
              data-testid="turn-actual-config"
              class="hidden text-[11px] text-muted-foreground/65 sm:inline"
            >
              · {{ modelConfigLabel(catalog, turn.actualConfig?.modelId, turn.actualConfig?.effortId) }}
            </span>
          </div>
        </template>
      </DeepResearchProgress>
    </div>

    <ClarificationCard
      v-if="activeClarification"
      :clarification="activeClarification"
      :submitting="clarificationSubmitting"
      :error="clarificationError"
      @submit="emit('submitClarification', { turnId: turn.id, answer: $event })"
    />

    <div v-if="!turn.report && (turn.status === 'FAILED' || turn.status === 'PAUSED_QUOTA' || turn.status === 'INTERRUPTED')" class="flex justify-end print:hidden">
      <Button variant="ghost" size="sm" data-testid="turn-trace-btn" :aria-label="'查看第 ' + turn.turnIndex + ' 轮 Trace'" class="h-8 gap-1.5 text-xs text-muted-foreground" @click="emit('openProcess', turn.id)">
        <Terminal class="h-3.5 w-3.5" /> Trace
      </Button>
    </div>
    </template>

    <div
      v-if="turn.report"
      data-testid="turn-report-container"
      class="min-w-0"
    >
      <ReportReader
        :bundle="turn.report"
        :prompt="turn.prompt"
        :plan="turn.mode === 'plan'"
        :plain-language="isPlainLanguage"
        :ticker="ticker"
        :portfolio="turn.skillId === 'portfolio-review'"
        :specialists="progress.specialists"
        :agent-id="turn.agentId"
        :model-label="reportModelLabel"
        :process-evidence-count="turnEvidenceCount"
        :denied-count="stream?.deniedTools.length ?? 0"
        :default-tab="completedLive ? 'report' : 'overview'"
        :just-completed-live="completedLive"
        :force-print-expanded="forcePrintExpanded"
        :can-save-thesis="turn.mode !== 'plan' && turn.status === 'COMPLETED' && Boolean(turn.report)"
        @select-citation="emit('selectCitation', $event)"
        @select-unused-evidence="emit('selectUnusedEvidence', $event)"
        @open-process="emit('openProcess', turn.id)"
        @save-thesis="emit('saveThesis', turn)"
        @tab-change="emit('reportTabChange', { turnId: turn.id, tab: $event })"
      />
    </div>

    <div
      v-else-if="showLiveStream"
      data-testid="turn-live-stream"
      class="space-y-3 rounded-2xl border border-border/70 bg-card/70 px-5 py-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
    >
      <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <span class="relative flex h-2 w-2">
          <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/60 opacity-75" />
          <span class="relative inline-flex h-2 w-2 rounded-full bg-primary" />
        </span>
        <span>正在实时撰写…</span>
      </div>
      <ResearchMarkdown
        :content="liveStreamingMarkdown"
        :sources="liveCitationAudit.sources"
        :missing-citations="liveCitationAudit.missingCitations"
        :final="false"
        @select-citation="handleLiveCitationSelect"
      />
      <p
        v-if="finalizingOverview"
        data-testid="live-finalizing-hint"
        class="flex items-center gap-2 border-t border-border/50 pt-2.5 text-xs text-muted-foreground"
      >
        <span class="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-primary/70" />
        <span>正在整理核心结论与引用核验…</span>
      </p>
    </div>

    <div
      v-else-if="showPartialStream && !(isCollapsedFailedHistory && !failedHistoryExpanded)"
      data-testid="turn-partial-stream"
      class="space-y-3 rounded-2xl border border-amber-500/35 bg-card/70 px-5 py-4"
    >
      <div class="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
        <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
        <span>已保留中断前生成的分析内容</span>
      </div>
      <ResearchMarkdown
        :content="liveStreamingMarkdown"
        :sources="liveCitationAudit.sources"
        :missing-citations="liveCitationAudit.missingCitations"
        :final="true"
        @select-citation="handleLiveCitationSelect"
      />
    </div>

    <div
      v-else-if="turn.status === 'COMPLETED'"
      data-testid="turn-empty-report"
      class="space-y-3 rounded-2xl border bg-muted/15 p-5 text-center"
    >
      <p class="text-sm text-muted-foreground">
        本轮研究已完成，但尚未生成结构化研报快照。可点击查看研究过程与已采集证据。
      </p>
      <Button
        variant="outline"
        size="sm"
        data-testid="open-process-drawer-btn"
        @click="emit('openProcess', turn.id)"
      >
        查看 Trace
      </Button>
    </div>

    <div
      v-if="showExecutePlanBar"
      data-testid="execute-plan-bar"
      class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3"
    >
      <div class="space-y-0.5">
        <p class="text-xs font-semibold text-foreground">研究计划已就绪</p>
        <p class="text-xs text-muted-foreground">
          可一键按此计划启动多专家完整研究，或在下方输入框补充修改意见。
        </p>
      </div>
      <Button
        size="sm"
        data-testid="execute-plan-btn"
        :disabled="isSessionRunning"
        class="gap-1.5 shadow-sm"
        @click="emit('executePlan', turn)"
      >
        <Play class="h-3.5 w-3.5" />
        <span>按此计划执行</span>
      </Button>
    </div>
  </section>
</template>
