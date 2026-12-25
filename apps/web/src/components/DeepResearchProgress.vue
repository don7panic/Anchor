<script setup lang="ts">
import SpecialistActivityCard from "@/components/SpecialistActivityCard.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Badge from "@/components/ui/Badge.vue";
import Collapsible from "@/components/ui/Collapsible.vue";
import {
  type SpecialistActivityState,
  type TurnStreamState,
  extractLiveStreamingMarkdown,
  isFinalizingOverview,
} from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { sanitizeDisplayText } from "@/utils/export-report";
import type { SessionTurn, WorkbenchEvent } from "@anchor/shared";
import {
  CheckCircle2,
  ChevronDown,
  HelpCircle,
  Loader2,
  PauseCircle,
  Users,
  XCircle,
} from "lucide-vue-next";
import { computed, onUnmounted, ref, watch } from "vue";

const props = defineProps<{
  turn: SessionTurn;
  stream?: TurnStreamState | undefined;
  events: readonly WorkbenchEvent[];
  sessionTurns: readonly SessionTurn[];
}>();
const emit = defineEmits<{
  selectEvidence: [evidenceId: string, specialist?: SpecialistActivityState];
}>();
const hasLiveStream = computed(
  () => extractLiveStreamingMarkdown(props.stream?.rawTrace).length > 0,
);
const finalizingOverview = computed(() => isFinalizingOverview(props.stream?.rawTrace));
const progress = computed(() => turnProgress(props.turn, props.events, props.sessionTurns));
const specialistRuns = computed(() =>
  progress.value.specialists.length
    ? progress.value.specialists
    : (props.stream?.specialistRuns ?? []),
);
const hasActiveSpecialist = computed(() =>
  specialistRuns.value.some((item) => item.status === "running" || item.status === "queued"),
);
const hasActiveTools = computed(
  () =>
    progress.value.tools.some((item) => item.status === "started") ||
    (props.stream?.toolCalls.some((item) => item.status === "started") ?? false),
);
const shouldAutoCollapse = computed(
  () =>
    props.turn.status === "RUNNING" &&
    !hasActiveSpecialist.value &&
    !hasActiveTools.value &&
    hasLiveStream.value,
);
const processOpen = ref(
  props.turn.status !== "COMPLETED" &&
    props.turn.status !== "AWAITING_CLARIFICATION" &&
    !shouldAutoCollapse.value,
);
const nowTick = ref(Date.now());
let elapsedTimer: ReturnType<typeof setInterval> | undefined;
function syncElapsedTimer(status: SessionTurn["status"]) {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }
  if (status === "RUNNING") {
    nowTick.value = Date.now();
    elapsedTimer = setInterval(() => {
      nowTick.value = Date.now();
    }, 1000);
  }
}
syncElapsedTimer(props.turn.status);
watch(
  () => props.turn.status,
  (next, previous) => {
    syncElapsedTimer(next);
    if (next === "COMPLETED" || next === "AWAITING_CLARIFICATION") processOpen.value = false;
    else if (next !== previous) processOpen.value = next !== "RUNNING" || !shouldAutoCollapse.value;
  },
);
watch(shouldAutoCollapse, (next, previous) => {
  if (next && !previous && props.turn.status === "RUNNING") {
    processOpen.value = false;
  }
});
onUnmounted(() => {
  if (elapsedTimer) clearInterval(elapsedTimer);
});
const elapsedLabel = computed(() => {
  if (props.turn.status !== "RUNNING") return "";
  const started = Date.parse(props.turn.createdAt);
  if (!Number.isFinite(started)) return "";
  const sec = Math.max(0, Math.floor((nowTick.value - started) / 1000));
  return sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`;
});
const processSummaryText = computed(() => progress.value.summary);
const headerStatusTitle = computed(() => {
  if (props.turn.status === "RUNNING") {
    if (hasLiveStream.value && !hasActiveSpecialist.value && !hasActiveTools.value) {
      return finalizingOverview.value ? "正在整理核心结论与核验" : "正在实时撰写研报";
    }
    return props.turn.mode === "plan" ? "计划制定中" : "研究进行中";
  }
  if (props.turn.status === "AWAITING_CLARIFICATION") return "等待您补充澄清";
  if (props.turn.status === "FAILED") return "研究失败";
  if (props.turn.status === "INTERRUPTED") return "研究已中断";
  if (props.turn.status === "PAUSED_QUOTA") return "研究已暂停";
  return props.turn.mode === "plan" ? "计划已完成" : "研究过程与专家协作";
});
function handleSpecialistViewEvidence(id: string, specialist: SpecialistActivityState) {
  emit("selectEvidence", id, specialist);
}
</script>

<template>
  <div
    data-testid="turn-process-panel"
    class="transition-colors"
    :class="
      processOpen
        ? 'rounded-xl border border-border/70 bg-muted/20 px-3.5 py-2.5'
        : 'py-0.5'
    "
  >
      <Collapsible v-model:open="processOpen">
        <template #trigger="{ open: triggerOpen }">
          <div
            data-testid="turn-process-toggle"
            class="group inline-flex max-w-full items-center gap-2 rounded-lg py-0.5 text-xs transition-colors"
            :class="triggerOpen ? 'flex w-full justify-between' : 'text-muted-foreground hover:text-foreground'"
          >
            <div class="flex min-w-0 items-center gap-1.5">
              <Loader2
                v-if="turn.status === 'RUNNING'"
                class="h-3.5 w-3.5 shrink-0 animate-spin text-primary"
              />
              <HelpCircle
                v-else-if="turn.status === 'AWAITING_CLARIFICATION'"
                class="h-3.5 w-3.5 shrink-0 text-primary"
              />
              <CheckCircle2
                v-else-if="turn.status === 'COMPLETED'"
                class="h-3.5 w-3.5 shrink-0 text-emerald-600/80"
              />
              <PauseCircle
                v-else-if="turn.status === 'PAUSED_QUOTA' || turn.status === 'INTERRUPTED'"
                class="h-3.5 w-3.5 shrink-0 text-amber-600"
              />
              <XCircle v-else class="h-3.5 w-3.5 shrink-0 text-destructive" />

              <span class="font-medium" :class="triggerOpen ? 'text-foreground' : 'text-foreground/80 group-hover:text-foreground'">
                {{ headerStatusTitle }}
              </span>
              <span class="min-w-0 truncate text-left text-muted-foreground">· {{ processSummaryText }}</span>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <span
                v-if="elapsedLabel"
                data-testid="turn-elapsed-timer"
                class="font-mono text-[11px] tabular-nums text-primary"
              >
                {{ elapsedLabel }}
              </span>
              <span class="sr-only">{{ sanitizeDisplayText(turn.agentId) }}</span>
              <ChevronDown
                class="h-3.5 w-3.5 text-muted-foreground/70 transition-transform duration-200 group-hover:text-foreground"
                :class="{ 'rotate-180': triggerOpen }"
              />
            </div>
          </div>
        </template>

        <div v-if="processOpen" data-testid="turn-process-body" class="space-y-4 pb-2 pt-3">
          <div
            v-if="specialistRuns.length > 0"
            data-testid="turn-specialists-grid"
            class="space-y-2"
          >
            <div class="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
              <span class="flex items-center gap-1.5">
                <Users class="h-3.5 w-3.5 text-primary" />
                <span>专家任务 ({{ specialistRuns.length }})</span>
              </span>
            </div>

            <div class="grid gap-2.5 sm:grid-cols-2">
              <SpecialistActivityCard
                v-for="item in specialistRuns"
                :key="item.subRunId"
                :specialist="item"
                @view-evidence="handleSpecialistViewEvidence"
              />
            </div>
          </div>

          <StageTimeline
            embedded
            :events="progress.events"
            :specialists="specialistRuns"
            :new-evidence-count="progress.newEvidence.length"
            :session-status="turn.status"
            :run-error="stream?.runError ?? null"
            :has-live-stream="hasLiveStream"
            :finalizing-overview="finalizingOverview"
            @select-evidence="id => emit('selectEvidence', id)"
          />

          <div
            v-if="turn.status === 'RUNNING' && !hasLiveStream"
            data-testid="turn-live-skeleton"
            class="space-y-2 rounded-xl border border-border/60 bg-card/60 p-3.5"
          >
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
              <span>正在实时核验数据并组织结构化研报，完成后将自动呈现…</span>
            </div>
            <div class="space-y-1.5 pt-1">
              <div class="h-2.5 w-3/4 animate-pulse rounded bg-muted" />
              <div class="h-2.5 w-11/12 animate-pulse rounded bg-muted/80" />
              <div class="h-2.5 w-2/3 animate-pulse rounded bg-muted/60" />
            </div>
          </div>
        </div>
      </Collapsible>
    </div>

</template>
