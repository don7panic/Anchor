<script setup lang="ts">
import DeepResearchProgress from "@/components/DeepResearchProgress.vue";
import ReportReader from "@/components/ReportReader.vue";
import ResearchMarkdown from "@/components/ResearchMarkdown.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import {
  type SpecialistActivityState,
  type TurnStreamState,
  extractLiveStreamingMarkdown,
  isFinalizingOverview,
  useBridgeClient,
} from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { sanitizeDisplayText } from "@/utils/export-report";
import { modelConfigLabel } from "@/utils/model-label";
import {
  type CitationSource,
  type EvidenceRecord,
  type ModelCatalog,
  type SessionTurn,
  type WorkbenchEvent,
  citationsOf,
} from "@anchor/shared";
import { AlertTriangle, ListChecks, Play, Sparkles, Terminal, Zap } from "lucide-vue-next";
import { computed } from "vue";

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
}

const props = withDefaults(defineProps<Props>(), {
  stream: undefined,
  events: () => [],
  sessionTurns: () => [],
  ticker: null,
  processEvidenceCount: null,
  isLatestTurn: false,
  isSessionRunning: false,
});

const emit = defineEmits<{
  selectCitation: [payload: { source: CitationSource; evidence: EvidenceRecord | null }];
  selectUnusedEvidence: [evidence: EvidenceRecord];
  selectEvidence: [evidenceId: string, specialist?: SpecialistActivityState];
  openProcess: [turnId: string];
  executePlan: [turn: SessionTurn];
}>();

const progress = computed(() => turnProgress(props.turn, props.events, props.sessionTurns));
const turnEvidenceCount = computed(() => progress.value.newEvidence.length);

const safePrompt = computed(() => sanitizeDisplayText(props.turn.prompt));

const showExecutePlanBar = computed(
  () => props.turn.mode === "plan" && props.turn.status === "COMPLETED" && props.isLatestTurn,
);

const bridge = useBridgeClient();
const sessionEvidence = computed(() => props.evidence ?? bridge.evidence.value);

const liveStreamingMarkdown = computed(() => extractLiveStreamingMarkdown(props.stream?.rawTrace));

const finalizingOverview = computed(() => isFinalizingOverview(props.stream?.rawTrace));

const showLiveStream = computed(
  () =>
    !props.turn.report && props.turn.status === "RUNNING" && liveStreamingMarkdown.value.length > 0,
);

const showPartialStream = computed(
  () =>
    !props.turn.report &&
    (props.turn.status === "FAILED" ||
      props.turn.status === "INTERRUPTED" ||
      props.turn.status === "PAUSED_QUOTA") &&
    liveStreamingMarkdown.value.length > 0,
);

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
    class="space-y-4"
  >
    <div
      :data-testid="`turn-user-bubble-${turn.turnIndex}`"
      class="space-y-2 border-b border-border/60 pb-4"
    >
      <p class="research-heading whitespace-pre-wrap text-xl font-semibold leading-snug tracking-tight text-foreground sm:text-[22px]">
        {{ safePrompt }}
      </p>

      <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <Badge
          variant="outline"
          data-testid="turn-mode-badge"
          class="gap-1 rounded-full border-border/70 px-2 py-0 text-[10px] font-medium"
        >
          <ListChecks v-if="turn.mode === 'plan'" class="h-2.5 w-2.5 text-amber-600" />
          <Zap v-else class="h-2.5 w-2.5 text-primary" />
          <span>{{ turn.mode === "plan" ? "计划模式" : "自动分析" }}</span>
        </Badge>

        <Badge
          v-if="turn.skillId"
          variant="secondary"
          data-testid="turn-skill-chip"
          class="gap-1 rounded-full px-2 py-0 font-mono text-[10px]"
        >
          <Sparkles class="h-2.5 w-2.5 text-primary" />
          <span>/{{ sanitizeDisplayText(turn.skillId) }}</span>
        </Badge>

        <Badge
          v-if="turn.agentId === 'codex'"
          variant="outline"
          data-testid="turn-actual-config"
          class="rounded-full border-border/60 bg-muted/30 px-2 py-0 text-[10px] font-normal text-muted-foreground"
        >
          {{ modelConfigLabel(catalog, turn.actualConfig?.modelId, turn.actualConfig?.effortId) }}
        </Badge>
      </div>
    </div>

    <DeepResearchProgress
      :turn="turn"
      :events="events"
      :session-turns="sessionTurns"
      :stream="stream"
      @select-evidence="handleSpecialistViewEvidence"
    />

    <div v-if="!turn.report && (turn.status === 'FAILED' || turn.status === 'PAUSED_QUOTA' || turn.status === 'INTERRUPTED')" class="flex justify-end print:hidden">
      <Button variant="ghost" size="sm" data-testid="turn-trace-btn" :aria-label="'查看第 ' + turn.turnIndex + ' 轮 Trace'" class="h-8 gap-1.5 text-xs text-muted-foreground" @click="emit('openProcess', turn.id)">
        <Terminal class="h-3.5 w-3.5" /> Trace
      </Button>
    </div>

    <div
      v-if="turn.report"
      data-testid="turn-report-container"
      class="min-w-0"
    >
      <ReportReader
        :bundle="turn.report"
        :plan="turn.mode === 'plan'"
        :ticker="ticker"
        :portfolio="turn.skillId === 'portfolio-review'"
        :specialists="progress.specialists"
        :agent-id="turn.agentId"
        :process-evidence-count="turnEvidenceCount"
        :denied-count="stream?.deniedTools.length ?? 0"
        @select-citation="emit('selectCitation', $event)"
        @select-unused-evidence="emit('selectUnusedEvidence', $event)"
        @open-process="emit('openProcess', turn.id)"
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
      v-else-if="showPartialStream"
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
