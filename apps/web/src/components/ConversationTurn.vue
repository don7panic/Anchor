<script setup lang="ts">
import RawTraceDrawer from "@/components/RawTraceDrawer.vue";
import ReportReader from "@/components/ReportReader.vue";
import SpecialistActivityCard from "@/components/SpecialistActivityCard.vue";
import StageTimeline from "@/components/StageTimeline.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Collapsible from "@/components/ui/Collapsible.vue";
import type { SpecialistActivityState, TurnStreamState } from "@/composables/useBridgeClient";
import { sanitizeDisplayText, sanitizeMarkdownHtml } from "@/utils/export-report";
import type { CitationSource, EvidenceRecord, SessionTurn, WorkbenchEvent } from "@anchor/shared";
import {
  CheckCircle2,
  ChevronDown,
  ListChecks,
  Loader2,
  PauseCircle,
  Play,
  Sparkles,
  User,
  Users,
  XCircle,
  Zap,
} from "lucide-vue-next";
import { computed, ref, watch } from "vue";

interface Props {
  turn: SessionTurn;
  stream?: TurnStreamState | undefined;
  events?: readonly WorkbenchEvent[];
  ticker?: string | null;
  processEvidenceCount?: number | null;
  isLatestTurn?: boolean;
  isSessionRunning?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  stream: undefined,
  events: () => [],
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

const processOpen = ref(props.turn.status !== "COMPLETED");

watch(
  () => props.turn.status,
  (nextStatus, prevStatus) => {
    if (nextStatus === "COMPLETED" && prevStatus !== "COMPLETED") {
      processOpen.value = false;
    } else if (nextStatus !== "COMPLETED" && prevStatus === "COMPLETED") {
      processOpen.value = true;
    }
  },
);

const specialistRuns = computed<SpecialistActivityState[]>(
  () => props.stream?.specialistRuns ?? [],
);

const toolCallCount = computed(() => {
  if (props.stream) {
    return props.stream.toolCalls.length;
  }
  return props.events.filter((ev) => ev.type === "tool.called").length;
});

const turnEvidenceCount = computed(() => {
  const ids = new Set<string>();
  for (const ev of props.events) {
    if (ev.type === "evidence.recorded") {
      ids.add(ev.evidenceId);
    } else if (ev.type === "tool.called" && ev.evidenceId) {
      ids.add(ev.evidenceId);
    } else if (ev.type === "specialist.status" && ev.evidenceId) {
      ids.add(ev.evidenceId);
    }
  }
  if (props.turn.report) {
    for (const item of props.turn.report.frozenEvidence) {
      ids.add(item.evidenceId);
    }
  }
  if (ids.size === 0 && props.processEvidenceCount !== null) {
    return props.processEvidenceCount;
  }
  return ids.size;
});

const processSummaryText = computed(() => {
  const parts: string[] = [];
  if (toolCallCount.value > 0) {
    parts.push(`已调用 ${toolCallCount.value} 次工具`);
  }
  if (specialistRuns.value.length > 0) {
    parts.push(`${specialistRuns.value.length} 位专家协作`);
  }
  if (turnEvidenceCount.value > 0) {
    parts.push(`${turnEvidenceCount.value} 条证据`);
  }
  if (parts.length === 0) {
    return props.turn.status === "RUNNING" ? "正在启动本地 AI 研究引擎..." : "研究过程与事件明细";
  }
  return parts.join(" · ");
});

const safePrompt = computed(() => sanitizeDisplayText(props.turn.prompt));

const rawTraceText = computed(() => props.stream?.rawTrace ?? "");
const thoughtTraceText = computed(() => props.stream?.thoughtTrace ?? "");

const sanitizedFallbackHtml = computed(() => {
  const raw = rawTraceText.value.trim();
  if (!raw) {
    return "";
  }
  return sanitizeMarkdownHtml(raw);
});

const showExecutePlanBar = computed(
  () => props.turn.mode === "plan" && props.turn.status === "COMPLETED" && props.isLatestTurn,
);

function handleSpecialistViewEvidence(
  evidenceId: string,
  specialist: SpecialistActivityState,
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
                {{ turn.status === "RUNNING" ? "研究进行中" : "研究过程与专家协作" }}
              </span>
              <span class="truncate text-muted-foreground">{{ processSummaryText }}</span>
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
                <span>多专家并行协作 ({{ specialistRuns.length }})</span>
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
            :events="events"
            :session-status="turn.status"
            :run-error="stream?.runError ?? null"
            @select-evidence="id => emit('selectEvidence', id)"
          />

          <section
            v-if="turn.status === 'RUNNING' && rawTraceText.trim().length > 0"
            data-testid="live-stream-preview"
            class="space-y-2 rounded-xl border bg-muted/15 p-3.5"
          >
            <p class="text-xs font-medium text-muted-foreground">AI 实时研究草稿</p>
            <div class="max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
              {{ rawTraceText }}
            </div>
          </section>

          <RawTraceDrawer
            :raw-trace="rawTraceText"
            :thought-trace="thoughtTraceText"
            :events="events"
            :default-open="false"
          />
        </div>
      </Collapsible>
    </div>

    <div
      v-if="turn.report"
      data-testid="turn-report-container"
      class="overflow-hidden rounded-2xl border bg-background shadow-sm"
    >
      <ReportReader
        :bundle="turn.report"
        :ticker="ticker"
        :agent-id="turn.agentId"
        :process-evidence-count="turnEvidenceCount"
        :denied-count="stream?.deniedTools.length ?? 0"
        @select-citation="emit('selectCitation', $event)"
        @select-unused-evidence="emit('selectUnusedEvidence', $event)"
        @open-process="emit('openProcess', turn.id)"
      />
    </div>

    <div
      v-else-if="turn.status === 'COMPLETED' && sanitizedFallbackHtml"
      data-testid="turn-fallback-markdown"
      class="space-y-4 rounded-2xl border bg-background p-5 shadow-sm"
    >
      <article
        class="prose prose-sm max-w-none text-sm leading-relaxed text-foreground/95"
        v-html="sanitizedFallbackHtml"
      />
      <div class="flex justify-end border-t pt-3">
        <Button
          variant="outline"
          size="sm"
          data-testid="open-process-drawer-btn"
          @click="emit('openProcess', turn.id)"
        >
          研究过程与证据 ({{ turnEvidenceCount }})
        </Button>
      </div>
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
        研究过程与证据 ({{ turnEvidenceCount }})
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
