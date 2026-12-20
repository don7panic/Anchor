<script setup lang="ts">
import SpecialistActivityCard from "@/components/SpecialistActivityCard.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Badge from "@/components/ui/Badge.vue";
import Collapsible from "@/components/ui/Collapsible.vue";
import type { SpecialistActivityState, TurnStreamState } from "@/composables/useBridgeClient";
import { turnProgress } from "@/utils/adapters/research-progress";
import { sanitizeDisplayText } from "@/utils/export-report";
import type { SessionTurn, WorkbenchEvent } from "@anchor/shared";
import { CheckCircle2, ChevronDown, Loader2, PauseCircle, Users, XCircle } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

const props = defineProps<{
  turn: SessionTurn;
  stream?: TurnStreamState | undefined;
  events: readonly WorkbenchEvent[];
  sessionTurns: readonly SessionTurn[];
}>();
const emit = defineEmits<{
  selectEvidence: [evidenceId: string, specialist?: SpecialistActivityState];
}>();
const processOpen = ref(props.turn.status !== "COMPLETED");
watch(
  () => props.turn.status,
  (next, previous) => {
    if (next === "COMPLETED") processOpen.value = false;
    else if (next !== previous) processOpen.value = true;
  },
);
const progress = computed(() => turnProgress(props.turn, props.events, props.sessionTurns));
const specialistRuns = computed(() => progress.value.specialists);
const processSummaryText = computed(() => progress.value.summary);
function handleSpecialistViewEvidence(id: string, specialist: SpecialistActivityState) {
  emit("selectEvidence", id, specialist);
}
</script>

<template>
  <div
      data-testid="turn-process-panel"
      class="rounded-2xl border bg-card/60 px-4 py-2.5 shadow-sm"
    >
      <Collapsible v-model:open="processOpen">
        <template #trigger="{ open: triggerOpen }">
          <div
            data-testid="turn-process-toggle"
            class="flex w-full items-center justify-between gap-2 py-0.5 text-xs"
          >
            <div class="flex min-w-0 items-center gap-2">
              <Loader2
                v-if="turn.status === 'RUNNING'"
                class="h-3.5 w-3.5 shrink-0 animate-spin text-primary"
              />
              <CheckCircle2
                v-else-if="turn.status === 'COMPLETED'"
                class="h-3.5 w-3.5 shrink-0 text-emerald-600"
              />
              <PauseCircle
                v-else-if="turn.status === 'PAUSED_QUOTA' || turn.status === 'INTERRUPTED'"
                class="h-3.5 w-3.5 shrink-0 text-amber-600"
              />
              <XCircle v-else class="h-3.5 w-3.5 shrink-0 text-destructive" />

              <span class="font-medium text-foreground">
                {{ turn.status === "RUNNING" ? (turn.mode === "plan" ? "计划制定中" : "研究进行中") : turn.status === "FAILED" ? "研究失败" : turn.status === "INTERRUPTED" ? "研究已中断" : turn.status === "PAUSED_QUOTA" ? "研究已暂停" : turn.mode === "plan" ? "计划已完成" : "研究过程与专家协作" }}
              </span>
              <span class="min-w-0 text-left text-muted-foreground">{{ processSummaryText }}</span>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <Badge variant="outline" class="px-1.5 py-0 text-[10px] font-normal">
                {{ sanitizeDisplayText(turn.agentId) }}
              </Badge>
              <ChevronDown
                class="h-3.5 w-3.5 text-muted-foreground transition-transform duration-200"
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
            :events="progress.events"
            :new-evidence-count="progress.newEvidence.length"
            :session-status="turn.status"
            :run-error="stream?.runError ?? null"
            @select-evidence="id => emit('selectEvidence', id)"
          />
        </div>
      </Collapsible>
    </div>

</template>
