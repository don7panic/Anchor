<script setup lang="ts">
import WatchlistPanel from "@/components/WatchlistPanel.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { WatchlistItem } from "@/composables/useWatchlist";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatDateTime } from "@/utils/format";
import type { ResearchSession, SessionStatus } from "@anchor/shared";
import dayjs from "dayjs";
import { Anchor, Cpu, Plus, RefreshCw, Search, Settings2 } from "lucide-vue-next";
import { computed } from "vue";

interface EnvStatusSummary {
  tone: "ok" | "warn" | "error";
  label: string;
}

interface Props {
  sessions: readonly ResearchSession[];
  activeSessionId: string | null;
  activeTurnCount?: number | null;
  envStatus: EnvStatusSummary;
  testIdPrefix?: string;
  watchlist?: readonly WatchlistItem[];
  historyGrouping?: "time" | "symbol";
}

const props = withDefaults(defineProps<Props>(), {
  activeTurnCount: null,
  testIdPrefix: "",
  watchlist: () => [],
  historyGrouping: "time",
});

const emit = defineEmits<{
  newResearch: [];
  openCommand: [];
  addSymbol: [];
  removeSymbol: [symbol: string];
  researchSymbol: [symbol: string];
  refreshQuotes: [];
  updateHistoryGrouping: [grouping: "time" | "symbol"];
  selectSession: [id: string];
  refreshSessions: [];
  openOnboarding: [];
  openDatasourceSettings: [];
}>();

const grouped = computed(() => {
  const groups = new Map<string, ResearchSession[]>();
  const now = dayjs();
  for (const item of [...props.sessions].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  )) {
    const date = dayjs(item.updatedAt);
    const label =
      props.historyGrouping === "symbol"
        ? item.ticker?.trim().toUpperCase() || "主题 / 组合研究"
        : date.isSame(now, "day")
          ? "今天"
          : date.isSame(now.subtract(1, "day"), "day")
            ? "昨天"
            : date.isAfter(now.subtract(7, "day").endOf("day"))
              ? "最近 7 天"
              : date.isValid()
                ? date.format("YYYY 年 MM 月")
                : "时间未知";
    const group = groups.get(label) ?? [];
    group.push(item);
    groups.set(label, group);
  }
  return [...groups].map(([label, items]) => ({ label, items }));
});

function testId(name: string): string | undefined {
  return props.testIdPrefix ? `${props.testIdPrefix}-${name}` : name;
}

function statusDotClass(status: SessionStatus): string {
  switch (status) {
    case "COMPLETED":
      return "bg-emerald-500";
    case "RUNNING":
      return "animate-pulse bg-primary";
    case "PAUSED_QUOTA":
    case "INTERRUPTED":
      return "bg-amber-500";
    case "FAILED":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

function statusShortLabel(status: SessionStatus): string {
  switch (status) {
    case "COMPLETED":
      return "已完成";
    case "RUNNING":
      return "研究中";
    case "PAUSED_QUOTA":
      return "限流暂停";
    case "INTERRUPTED":
      return "已中断";
    case "FAILED":
      return "失败";
    default:
      return "待命";
  }
}

function envDotClass(tone: EnvStatusSummary["tone"]): string {
  switch (tone) {
    case "ok":
      return "bg-emerald-500";
    case "warn":
      return "bg-amber-500";
    default:
      return "bg-destructive";
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="shrink-0 space-y-2 border-b px-3 pb-3 pt-2">
      <div class="flex items-center gap-2.5">
        <div
          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
        >
          <Anchor class="h-4 w-4" />
        </div>
        <div class="min-w-0">
          <p class="text-xl font-semibold tracking-tight text-foreground">Anchor</p>
          <p class="truncate text-[11px] text-muted-foreground">金融研究工作台</p>
        </div>
      </div>

      <Button
        size="sm"
        class="h-10 w-full justify-start gap-2"
        :data-testid="testId('new-research-btn')"
        @click="emit('newResearch')"
      >
        <Plus class="h-4 w-4" />
        <span>新建研究</span>
      </Button>
      <Button variant="outline" class="h-9 w-full justify-start gap-2 text-xs" :data-testid="testId('command-open')" @click="emit('openCommand')">
        <Search class="size-4 text-muted-foreground" /><span>搜索研究</span><kbd class="ml-auto rounded border px-1 text-[10px] text-muted-foreground">⌘ / Ctrl K</kbd>
      </Button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
    <WatchlistPanel :items="watchlist" :test-id-prefix="testIdPrefix" @add="emit('addSymbol')" @remove="emit('removeSymbol', $event)" @research="emit('researchSymbol', $event)" @refresh="emit('refreshQuotes')" />
    <div class="px-3 py-3">
      <div class="mb-2 flex items-center justify-between px-1.5">
        <span class="text-xs font-semibold tracking-wide text-muted-foreground">历史研究</span>
        <button
          type="button"
          :data-testid="testId('refresh-sessions-btn')"
          title="刷新历史研究列表"
          class="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="emit('refreshSessions')"
        >
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
      </div>

      <div role="group" aria-label="历史分组方式" class="mb-2 flex gap-1 rounded-md border bg-background p-0.5">
        <button v-for="group in (['time', 'symbol'] as const)" :key="group" type="button" class="flex-1 rounded px-1 py-1 text-[11px]" :class="historyGrouping === group ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'" :aria-pressed="historyGrouping === group" :data-testid="testId('history-group-' + group)" @click="emit('updateHistoryGrouping', group)">{{ group === 'time' ? '按时间' : '按标的' }}</button>
      </div>
      <div
        :data-testid="testId('session-list')"
        class="space-y-2 pr-0.5"
      >
        <p
          v-if="sessions.length === 0"
          :data-testid="testId('session-list-empty')"
          class="px-2 py-4 text-xs text-muted-foreground/80"
        >
          暂无历史研究会话
        </p>

        <section v-for="group in grouped" :key="group.label" class="space-y-0.5">
        <h3 class="truncate px-2 py-1 text-[10px] font-medium text-muted-foreground">{{ sanitizeDisplayText(group.label) }}</h3>
        <button
          v-for="item in group.items"
          :key="item.id"
          type="button"
          :data-testid="testId(`session-item-${item.id}`)"
          class="group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors"
          :class="
            activeSessionId === item.id
              ? 'bg-card text-primary ring-1 ring-border'
              : 'text-foreground/80 hover:bg-background/70 hover:text-foreground'
          "
          @click="emit('selectSession', item.id)"
        >
          <span
            class="mt-1.5 h-2 w-2 shrink-0 rounded-full"
            :class="statusDotClass(item.status)"
          />
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="flex items-center justify-between gap-1.5">
              <span class="truncate text-xs font-medium leading-snug">
                {{ sanitizeDisplayText(item.title) || item.id }}
              </span>
              <Badge
                v-if="item.ticker"
                variant="secondary"
                class="shrink-0 px-1 py-0 font-mono text-[10px] font-semibold"
              >
                {{ sanitizeDisplayText(item.ticker) }}
              </Badge>
            </div>
            <div class="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span class="truncate">
                {{ statusShortLabel(item.status) }} · {{ sanitizeDisplayText(item.preferredAgent) }}
              </span>
              <span class="shrink-0 font-mono text-[10px]">
                <template v-if="activeSessionId === item.id && activeTurnCount !== null && activeTurnCount > 0">
                  {{ activeTurnCount }} 轮 ·
                </template>
                {{ formatDateTime(item.updatedAt, "MM/DD HH:mm") }}
              </span>
            </div>
          </div>
        </button>
        </section>
      </div>
    </div>
    </div>

    <div class="shrink-0 space-y-1.5 border-t p-3">
      <div
        :data-testid="testId('env-status-pill')"
        class="flex items-center justify-between gap-1.5 rounded-md border bg-card px-2.5 py-2"
      >
        <button
          type="button"
          :data-testid="testId('open-onboarding-btn')"
          title="本地引擎检测"
          class="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-muted/60"
          @click="emit('openOnboarding')"
        >
          <span
            class="h-2 w-2 shrink-0 rounded-full"
            :class="envDotClass(envStatus.tone)"
          />
          <Cpu class="h-3 w-3 shrink-0 text-muted-foreground" />
          <span class="truncate text-xs font-medium text-foreground">
            {{ envStatus.label }}
          </span>
        </button>

        <button
          type="button"
          :data-testid="testId('open-datasource-settings-btn')"
          title="数据源设置"
          class="inline-flex shrink-0 items-center gap-1 rounded-md border border-transparent px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground"
          @click="emit('openDatasourceSettings')"
        >
          <Settings2 class="h-3.5 w-3.5" />
          <span>数据源设置</span>
        </button>
      </div>
    </div>
  </div>
</template>
