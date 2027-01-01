<script setup lang="ts">
import WatchlistPanel from "@/components/WatchlistPanel.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { WatchlistItem } from "@/composables/useWatchlist";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatDateTime } from "@/utils/format";
import { stripLegacyPlainLanguageNote } from "@/utils/report-helpers";
import type { ResearchSession, SessionStatus, ThesisRecord } from "@anchor/shared";
import dayjs from "dayjs";
import {
  Anchor,
  BookMarked,
  ChevronRight,
  GitCompareArrows,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
} from "lucide-vue-next";
import { computed, ref } from "vue";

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
  activeThesisCount?: number;
  isThesesActive?: boolean;
  activeThesesBySymbol?: Record<string, ThesisRecord>;
  historyGrouping?: "time" | "symbol";
  collapsible?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  activeTurnCount: null,
  testIdPrefix: "",
  watchlist: () => [],
  activeThesisCount: 0,
  isThesesActive: false,
  activeThesesBySymbol: () => ({}),
  historyGrouping: "time",
  collapsible: false,
});

const emit = defineEmits<{
  toggleCollapse: [];
  newResearch: [];
  openCommand: [];
  openTheses: [];
  openThesis: [thesisId: string];
  addSymbol: [];
  removeSymbol: [symbol: string];
  researchSymbol: [symbol: string];
  newResearchSymbol: [symbol: string];
  compareSymbol: [symbol: string];
  refreshQuotes: [];
  updateHistoryGrouping: [grouping: "time" | "symbol"];
  selectSession: [id: string];
  deleteSession: [id: string];
  refreshSessions: [];
  openOnboarding: [];
  openDatasourceSettings: [];
}>();

const confirmingDeleteId = ref<string | null>(null);
const historyQuery = ref("");

function requestDelete(id: string): void {
  if (confirmingDeleteId.value === id) {
    confirmingDeleteId.value = null;
    emit("deleteSession", id);
    return;
  }
  confirmingDeleteId.value = id;
}

const filteredSessions = computed(() => {
  const q = historyQuery.value.trim().toLowerCase();
  if (!q) return props.sessions;
  return props.sessions.filter(
    (s) => s.title.toLowerCase().includes(q) || (s.ticker?.toLowerCase().includes(q) ?? false),
  );
});

const grouped = computed(() => {
  const groups = new Map<string, ResearchSession[]>();
  const now = dayjs();
  for (const item of [...filteredSessions.value].sort(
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
      return "bg-muted-foreground/45";
    case "RUNNING":
      return "animate-pulse bg-primary";
    case "AWAITING_CLARIFICATION":
      return "bg-amber-500";
    case "PAUSED_QUOTA":
    case "INTERRUPTED":
      return "bg-amber-500/80";
    case "FAILED":
      return "bg-amber-700 dark:bg-amber-400";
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
    case "AWAITING_CLARIFICATION":
      return "等待澄清";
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
      return "bg-primary";
    case "warn":
      return "bg-amber-500";
    default:
      return "bg-amber-700 dark:bg-amber-400";
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
      <div class="flex min-w-0 items-center gap-2.5 px-1">
        <div
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm"
        >
          <Anchor class="h-3.5 w-3.5" />
        </div>
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold leading-tight tracking-tight text-foreground">Anchor</p>
          <p class="truncate text-[9px] font-medium tracking-wider text-muted-foreground">FINANCE RESEARCH</p>
        </div>
      </div>

      <Button
        v-if="collapsible"
        variant="ghost"
        size="icon"
        class="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
        data-testid="sidebar-collapse"
        aria-label="收起导航"
        title="收起导航"
        @click="emit('toggleCollapse')"
      >
        <PanelLeftClose class="h-4 w-4" />
      </Button>
    </div>

    <div class="shrink-0 space-y-1.5 border-b border-border/60 px-3 py-2.5">
      <Button
        variant="outline"
        size="sm"
        class="h-9 w-full justify-start gap-2 rounded-xl border-border/75 bg-card text-xs font-medium text-foreground shadow-[var(--shadow-mercury-card)] transition-all transition-mercury-fast hover:border-primary/35 hover:bg-accent/40"
        :data-testid="testId('new-research-btn')"
        @click="emit('newResearch')"
      >
        <Plus class="h-3.5 w-3.5 text-primary" />
        <span>新建研究</span>
      </Button>
      <Button
        variant="outline"
        class="h-8 w-full justify-start gap-2 rounded-xl border-border/65 bg-background/80 text-xs text-muted-foreground hover:border-border hover:text-foreground"
        :data-testid="testId('command-open')"
        @click="emit('openCommand')"
      >
        <Search class="size-3.5" />
        <span>搜索标的与研报</span>
        <kbd class="ml-auto rounded border border-border/80 bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/70">⌘K</kbd>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        class="h-8 w-full justify-start gap-2 rounded-xl px-2.5 text-xs font-medium transition-colors"
        :class="
          isThesesActive
            ? 'bg-accent/80 text-primary ring-1 ring-primary/15 hover:bg-accent/80 hover:text-primary'
            : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
        "
        :data-testid="testId('sidebar-theses-btn')"
        :aria-current="isThesesActive ? 'page' : undefined"
        @click="emit('openTheses')"
      >
        <BookMarked class="size-3.5 shrink-0" />
        <span class="truncate">投研逻辑库</span>
        <Badge
          v-if="activeThesisCount > 0"
          variant="secondary"
          class="ml-auto shrink-0 px-1.5 py-0 font-mono text-[10px] font-semibold tabular-nums"
        >
          {{ activeThesisCount }}
        </Badge>
      </Button>
    </div>

    <div class="sidebar-scroll fade-mask-bottom min-h-0 flex-1 overflow-y-auto pb-6">
      <WatchlistPanel
        :items="watchlist"
        :active-theses-by-symbol="activeThesesBySymbol"
        :test-id-prefix="testIdPrefix"
        @add="emit('addSymbol')"
        @remove="emit('removeSymbol', $event)"
        @research="emit('researchSymbol', $event)"
        @new-research="emit('newResearchSymbol', $event)"
        @open-thesis="emit('openThesis', $event)"
        @refresh="emit('refreshQuotes')"
      />

      <div class="px-3 py-2.5">
        <div class="mb-2 flex items-center justify-between px-1.5">
          <span class="text-[11px] font-semibold tracking-wide text-muted-foreground">研究记录</span>
          <div class="flex items-center gap-1">
            <div role="group" aria-label="历史分组方式" class="inline-flex rounded-md border border-border/70 bg-background p-0.5">
              <button
                v-for="group in (['time', 'symbol'] as const)"
                :key="group"
                type="button"
                class="rounded px-1.5 py-0.5 text-[10px] transition-colors"
                :class="historyGrouping === group ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'"
                :aria-pressed="historyGrouping === group"
                :data-testid="testId('history-group-' + group)"
                @click="emit('updateHistoryGrouping', group)"
              >
                {{ group === 'time' ? '按时间' : '按标的' }}
              </button>
            </div>
            <button
              type="button"
              :data-testid="testId('refresh-sessions-btn')"
              title="刷新历史研究列表"
              class="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              @click="emit('refreshSessions')"
            >
              <RefreshCw class="h-3 w-3" />
            </button>
          </div>
        </div>

        <div v-if="sessions.length > 0" class="mb-2 px-0.5">
          <input
            v-model="historyQuery"
            type="search"
            :data-testid="testId('history-filter-input')"
            aria-label="筛选历史研究记录"
            placeholder="筛选标题或标的…"
            class="h-7 w-full rounded-md border border-border/70 bg-background px-2 text-[11px] text-foreground placeholder:text-muted-foreground/80 focus:border-primary/50 focus:outline-none"
          />
        </div>

        <div :data-testid="testId('session-list')" class="space-y-2.5">
          <p
            v-if="filteredSessions.length === 0"
            :data-testid="testId('session-list-empty')"
            class="px-2 py-4 text-xs text-muted-foreground"
          >
            暂无历史研究会话
          </p>

          <section v-for="group in grouped" :key="group.label" class="space-y-0.5">
            <div class="flex items-center justify-between gap-1 px-1.5 py-0.5">
              <h3 class="truncate text-[10px] font-medium text-muted-foreground">
                {{ sanitizeDisplayText(group.label) }}
              </h3>
              <button
                v-if="historyGrouping === 'symbol' && group.label !== '主题 / 组合研究' && group.items.filter(s => s.status === 'COMPLETED').length >= 2"
                type="button"
                :data-testid="'compare-symbol-' + group.label"
                class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10"
                @click="emit('compareSymbol', group.label)"
              >
                <GitCompareArrows class="h-3 w-3" />
                <span>对比</span>
              </button>
            </div>

            <div
              v-for="item in group.items"
              :key="item.id"
              class="group relative flex items-center rounded-xl transition-colors"
              :class="
                activeSessionId === item.id
                  ? 'bg-accent/70 text-accent-foreground ring-1 ring-primary/15'
                  : 'text-foreground/80 hover:bg-muted/70 hover:text-foreground'
              "
            >
              <button
                type="button"
                :data-testid="testId(`session-item-${item.id}`)"
                class="flex min-w-0 flex-1 items-start gap-2 rounded-xl px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="confirmingDeleteId = null; emit('selectSession', item.id)"
              >
                <span
                  class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                  :class="statusDotClass(item.status)"
                />
                <div class="min-w-0 flex-1 space-y-0.5">
                  <div class="flex items-center justify-between gap-1.5">
                    <span
                      class="truncate text-xs font-medium leading-snug"
                      :class="activeSessionId === item.id ? 'text-primary' : ''"
                    >
                      {{ stripLegacyPlainLanguageNote(sanitizeDisplayText(item.title)) || item.id }}
                    </span>
                    <Badge
                      v-if="item.ticker && historyGrouping !== 'symbol'"
                      variant="secondary"
                      class="shrink-0 px-1 py-0 font-mono text-[9px] font-semibold"
                    >
                      {{ sanitizeDisplayText(item.ticker) }}
                    </Badge>
                  </div>
                  <div class="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                    <span class="truncate">
                      {{ statusShortLabel(item.status) }}
                    </span>
                    <span class="shrink-0 font-mono">
                      <template v-if="activeSessionId === item.id && activeTurnCount !== null && activeTurnCount > 0">
                        {{ activeTurnCount }} 轮 ·
                      </template>
                      {{ formatDateTime(item.updatedAt, "MM/DD HH:mm") }}
                    </span>
                  </div>
                </div>
              </button>

              <div
                class="flex shrink-0 items-center pr-1.5"
                :class="confirmingDeleteId === item.id ? 'opacity-100' : 'opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100'"
              >
                <button
                  v-if="confirmingDeleteId === item.id"
                  type="button"
                  :data-testid="testId(`confirm-delete-session-${item.id}`)"
                  class="rounded bg-destructive px-1.5 py-0.5 text-[10px] font-medium text-destructive-foreground hover:bg-destructive/90"
                  @click.stop="requestDelete(item.id)"
                  @blur="confirmingDeleteId = null"
                >
                  确认删除
                </button>
                <button
                  v-else
                  type="button"
                  :data-testid="testId(`delete-session-${item.id}`)"
                  :aria-label="'删除研究 ' + sanitizeDisplayText(item.title)"
                  title="删除会话"
                  class="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  @click.stop="requestDelete(item.id)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>

    <div class="shrink-0 border-t border-border/40 px-2.5 py-2">
      <div
        :data-testid="testId('env-status-pill')"
        class="flex items-center"
      >
        <button
          type="button"
          :data-testid="testId('open-onboarding-btn')"
          title="打开工作台设置"
          class="group flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
          @click="emit('openOnboarding')"
        >
          <Settings class="h-3.5 w-3.5 shrink-0 opacity-75 transition-opacity group-hover:opacity-100" />
          <span class="truncate font-medium">工作台设置</span>
          <span
            v-if="envStatus.tone !== 'ok'"
            class="ml-auto flex shrink-0 items-center gap-1.5 text-[10px] text-amber-600 dark:text-amber-400"
          >
            <span class="h-1.5 w-1.5 rounded-full" :class="envDotClass(envStatus.tone)" />
            <span class="max-w-[84px] truncate">{{ envStatus.label }}</span>
          </span>
          <ChevronRight
            v-else
            class="ml-auto h-3.5 w-3.5 shrink-0 opacity-35 transition-all group-hover:translate-x-0.5 group-hover:opacity-70"
          />
        </button>

        <button
          type="button"
          :data-testid="testId('open-datasource-settings-btn')"
          aria-label="行情数据源"
          title="行情数据源"
          class="sr-only"
          @click="emit('openDatasourceSettings')"
        >
          行情数据源
        </button>
      </div>
    </div>
  </div>
</template>
