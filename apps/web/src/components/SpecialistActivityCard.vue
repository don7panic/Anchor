<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { SpecialistActivityState } from "@/composables/useBridgeClient";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatDuration } from "@/utils/format";
import type { SpecialistRole, SpecialistStatus } from "@anchor/shared";
import {
  BarChart3,
  Building2,
  Clock,
  FileText,
  Globe,
  Loader2,
  ShieldAlert,
  XCircle,
} from "lucide-vue-next";
import { computed } from "vue";

interface Props {
  specialist: SpecialistActivityState;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  viewEvidence: [evidenceId: string, specialist: SpecialistActivityState];
}>();

const ROLE_META: Record<SpecialistRole, { tag: string; badgeClass: string }> = {
  equity: {
    tag: "权益基本面",
    badgeClass: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  },
  macro: {
    tag: "宏观策略",
    badgeClass: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  },
  quant: {
    tag: "量化技术",
    badgeClass: "border-cyan-500/30 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
  },
  risk: {
    tag: "风险评估",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
};

const roleMeta = computed(() => ROLE_META[props.specialist.agent]);

const statusLabel = computed<string>(() => {
  const status: SpecialistStatus = props.specialist.status;
  switch (status) {
    case "queued":
      return "排队中";
    case "running":
      return "分析中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
  }
});

const statusVariant = computed(() => {
  switch (props.specialist.status) {
    case "completed":
      return "outline" as const;
    case "failed":
      return "destructive" as const;
    case "running":
      return "default" as const;
    default:
      return "secondary" as const;
  }
});

const MAX_ERROR_LENGTH = 160;
const FALLBACK_ERROR = "专家任务未完成，详情见 Trace。";

function scrubProtocolJargon(text: string): string {
  return text
    .replace(/\bACP\s*Agent\b/gi, "AI 引擎")
    .replace(/\bMCP\s*Server\b/gi, "数据源服务")
    .replace(/\bACP\b/gi, "AI 引擎")
    .replace(/\bMCP\b/gi, "数据源")
    .replace(/\b(?:JSON-RPC|Streamable\s+HTTP|stdio)\b/gi, "本地通道")
    .replace(/\s+/g, " ")
    .trim();
}

const formattedError = computed<string>(() => {
  const raw = props.specialist.error;
  if (!raw) {
    return FALLBACK_ERROR;
  }
  const cleaned = scrubProtocolJargon(sanitizeDisplayText(raw));
  if (!cleaned) {
    return FALLBACK_ERROR;
  }
  if (/Trace/i.test(cleaned)) {
    return cleaned.length > MAX_ERROR_LENGTH
      ? `${cleaned.slice(0, MAX_ERROR_LENGTH - 1)}…`
      : cleaned;
  }
  const suffix = cleaned.endsWith("。") ? "详情见 Trace。" : "，详情见 Trace。";
  const maxBodyLength = MAX_ERROR_LENGTH - suffix.length;
  if (cleaned.length <= maxBodyLength) {
    return `${cleaned}${suffix}`;
  }
  return `${cleaned.slice(0, maxBodyLength - 1)}…${suffix}`;
});

const formattedDuration = computed<string | null>(() => {
  const ms = props.specialist.durationMs;
  if (ms === undefined) {
    return null;
  }
  return formatDuration(ms);
});
</script>

<template>
  <article
    :data-testid="`specialist-card-${specialist.subRunId}`"
    :data-specialist-status="specialist.status"
    :data-specialist-agent="specialist.agent"
    class="flex flex-col justify-between gap-2.5 rounded-xl border bg-card p-3 text-xs shadow-sm transition-colors"
  >
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <div class="flex min-w-0 items-center gap-1.5">
          <span
            class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium"
            :class="roleMeta.badgeClass"
          >
            <Building2 v-if="specialist.agent === 'equity'" class="h-3 w-3" />
            <Globe v-else-if="specialist.agent === 'macro'" class="h-3 w-3" />
            <BarChart3 v-else-if="specialist.agent === 'quant'" class="h-3 w-3" />
            <ShieldAlert v-else class="h-3 w-3" />
            <span>{{ roleMeta.tag }}</span>
          </span>
        </div>

        <span
          v-if="specialist.status === 'completed'"
          data-testid="specialist-status-badge"
          class="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>{{ statusLabel }}</span>
        </span>
        <Badge
          v-else
          :variant="statusVariant"
          data-testid="specialist-status-badge"
          class="gap-1 px-1.5 py-0 text-[10px]"
        >
          <Clock v-if="specialist.status === 'queued'" class="h-2.5 w-2.5" />
          <Loader2 v-else-if="specialist.status === 'running'" class="h-2.5 w-2.5 animate-spin" />
          <XCircle v-else class="h-2.5 w-2.5" />
          <span>{{ statusLabel }}</span>
        </Badge>
      </div>

      <p
        v-if="specialist.status === 'failed'"
        data-testid="specialist-error"
        class="rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
      >
        {{ formattedError }}
      </p>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
      <span class="font-mono text-[10px] text-muted-foreground tabular-nums">
        {{
          formattedDuration
            ? `耗时 ${formattedDuration}`
            : specialist.status === "running"
              ? "正在采集与分析…"
              : specialist.status === "queued"
                ? "等待调度…"
                : statusLabel
        }}
      </span>

      <Button
        v-if="specialist.status === 'completed' && specialist.evidenceId"
        size="sm"
        variant="outline"
        data-testid="view-specialist-report-btn"
        class="h-6 gap-1 px-2 text-[11px]"
        @click="emit('viewEvidence', specialist.evidenceId, specialist)"
      >
        <FileText class="h-3 w-3 text-primary" />
        <span>查看专家报告</span>
      </Button>
    </div>
  </article>
</template>
