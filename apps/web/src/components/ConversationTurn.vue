<script setup lang="ts">
import DeepResearchProgress from "@/components/DeepResearchProgress.vue";
import ReportReader from "@/components/ReportReader.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { SpecialistActivityState, TurnStreamState } from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { sanitizeDisplayText } from "@/utils/export-report";
import { modelConfigLabel } from "@/utils/model-label";
import type {
  CitationSource,
  EvidenceRecord,
  ModelCatalog,
  SessionTurn,
  WorkbenchEvent,
} from "@anchor/shared";
import { ListChecks, Play, Sparkles, Terminal, User, Zap } from "lucide-vue-next";
import { computed } from "vue";

interface Props {
  turn: SessionTurn;
  catalog?: ModelCatalog | null;
  stream?: TurnStreamState | undefined;
  events?: readonly WorkbenchEvent[];
  sessionTurns?: readonly SessionTurn[];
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
      class="flex justify-end"
    >
      <div class="max-w-2xl space-y-2 rounded-2xl border bg-muted/40 px-4 py-3 text-sm shadow-sm">
        <div class="flex flex-wrap items-center justify-end gap-1.5">
          <Badge v-if="turn.agentId === 'codex'" variant="outline" data-testid="turn-actual-config">
            {{ modelConfigLabel(catalog, turn.actualConfig?.modelId, turn.actualConfig?.effortId) }}
          </Badge>
          <Badge
            variant="outline"
            data-testid="turn-mode-badge"
            class="gap-1 px-2 py-0 text-[10px] font-medium"
          >
            <ListChecks v-if="turn.mode === 'plan'" class="h-3 w-3 text-amber-600" />
            <Zap v-else class="h-3 w-3 text-primary" />
            <span>{{ turn.mode === "plan" ? "计划模式" : "自动分析" }}</span>
          </Badge>

          <Badge
            v-if="turn.skillId"
            variant="secondary"
            data-testid="turn-skill-chip"
            class="gap-1 px-2 py-0 font-mono text-[10px]"
          >
            <Sparkles class="h-2.5 w-2.5 text-primary" />
            <span>/{{ sanitizeDisplayText(turn.skillId) }}</span>
          </Badge>

          <span class="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-primary">
            <User class="h-3 w-3" />
          </span>
        </div>

        <p class="whitespace-pre-wrap leading-relaxed text-foreground">
          {{ safePrompt }}
        </p>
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
      class="overflow-hidden rounded-2xl border bg-background shadow-sm"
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
