<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatFixed, formatPercent, pricePrecision } from "@/utils/format";
import { computeThesisPerformance } from "@/utils/thesis-metrics";
import type {
  MarketQuote,
  ResearchSession,
  ThesisAssumption,
  ThesisAssumptionStatus,
  ThesisRating,
  ThesisRecord,
  ThesisReviewOutcome,
  ThesisStatus,
  UpdateThesisRequest,
} from "@anchor/shared";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  BookOpen,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-vue-next";
import { computed, reactive, ref, watch } from "vue";

const MAX_REVIEW_NOTE_LENGTH = 2000;

const RATING_META: Record<ThesisRating, { label: string; badgeClass: string; dotClass: string }> = {
  buy: {
    label: "买入",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:text-emerald-300",
    dotClass: "bg-emerald-500",
  },
  hold: {
    label: "持有",
    badgeClass:
      "border-teal-500/30 bg-teal-500/10 text-teal-700 dark:border-teal-400/30 dark:text-teal-300",
    dotClass: "bg-teal-500",
  },
  neutral: {
    label: "中性",
    badgeClass: "border-border/80 bg-muted/70 text-muted-foreground",
    dotClass: "bg-slate-400",
  },
  avoid: {
    label: "回避",
    badgeClass:
      "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:text-rose-300",
    dotClass: "bg-rose-500",
  },
};

const ASSUMPTION_STATUS_OPTIONS: ReadonlyArray<{
  value: ThesisAssumptionStatus;
  label: string;
  dotClass: string;
  activeTextClass: string;
}> = [
  {
    value: "pending",
    label: "验证中",
    dotClass: "bg-slate-400",
    activeTextClass: "text-foreground",
  },
  {
    value: "confirmed",
    label: "已兑现",
    dotClass: "bg-emerald-500",
    activeTextClass: "text-emerald-700 dark:text-emerald-300",
  },
  {
    value: "challenged",
    label: "受挑战",
    dotClass: "bg-amber-500",
    activeTextClass: "text-amber-700 dark:text-amber-300",
  },
  {
    value: "invalidated",
    label: "已证伪",
    dotClass: "bg-rose-500",
    activeTextClass: "text-rose-700 dark:text-rose-300",
  },
];

const REVIEW_OUTCOME_OPTIONS: ReadonlyArray<{
  value: ThesisReviewOutcome;
  label: string;
  description: string;
  dotClass: string;
  selectedClass: string;
}> = [
  {
    value: "right_logic_profit",
    label: "逻辑对赚钱",
    description: "核心假设兑现，收益来自可复用的判断。",
    dotClass: "bg-emerald-500",
    selectedClass:
      "border-emerald-500/45 bg-emerald-500/[0.06] text-emerald-800 ring-1 ring-emerald-500/20 dark:border-emerald-400/40 dark:bg-emerald-400/[0.08] dark:text-emerald-200",
  },
  {
    value: "lucky_profit",
    label: "运气好赚钱",
    description: "结果盈利但驱动因素偏离原逻辑，需警惕幸存者偏差。",
    dotClass: "bg-amber-500",
    selectedClass:
      "border-amber-500/45 bg-amber-500/[0.06] text-amber-800 ring-1 ring-amber-500/20 dark:border-amber-400/40 dark:bg-amber-400/[0.08] dark:text-amber-200",
  },
  {
    value: "wrong_logic_loss",
    label: "逻辑错亏钱",
    description: "关键假设被证伪或估值误判，提炼后续排雷清单。",
    dotClass: "bg-rose-500",
    selectedClass:
      "border-rose-500/45 bg-rose-500/[0.06] text-rose-800 ring-1 ring-rose-500/20 dark:border-rose-400/40 dark:bg-rose-400/[0.08] dark:text-rose-200",
  },
  {
    value: "discipline_breach",
    label: "纪律未执行",
    description: "触及红线未及时应对或仓位管理失控，复盘执行纪律。",
    dotClass: "bg-destructive",
    selectedClass:
      "border-destructive/45 bg-destructive/[0.06] text-destructive ring-1 ring-destructive/20",
  },
];

const REVIEW_OUTCOME_MAP: Record<
  ThesisReviewOutcome,
  { label: string; badgeClass: string; dotClass: string }
> = {
  right_logic_profit: {
    label: "逻辑对赚钱",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:text-emerald-300",
    dotClass: "bg-emerald-500",
  },
  lucky_profit: {
    label: "运气好赚钱",
    badgeClass:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:text-amber-300",
    dotClass: "bg-amber-500",
  },
  wrong_logic_loss: {
    label: "逻辑错亏钱",
    badgeClass:
      "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:text-rose-300",
    dotClass: "bg-rose-500",
  },
  discipline_breach: {
    label: "纪律未执行",
    badgeClass: "border-destructive/30 bg-destructive/10 text-destructive",
    dotClass: "bg-destructive",
  },
};

const props = withDefaults(
  defineProps<{
    theses: readonly ThesisRecord[];
    selectedId?: string | null | undefined;
    quotesBySymbol?: ReadonlyMap<string, MarketQuote> | undefined;
    sessions?: readonly ResearchSession[] | undefined;
    loading?: boolean | undefined;
    refreshingQuote?: boolean | undefined;
    canReview?: boolean | undefined;
    reviewingId?: string | null | undefined;
    updatingId?: string | null | undefined;
    deletingId?: string | null | undefined;
  }>(),
  {
    selectedId: null,
    quotesBySymbol: undefined,
    sessions: undefined,
    loading: false,
    refreshingQuote: false,
    canReview: true,
    reviewingId: null,
    updatingId: null,
    deletingId: null,
  },
);

const emit = defineEmits<{
  select: [id: string | null];
  update: [id: string, patch: UpdateThesisRequest];
  delete: [id: string];
  review: [thesis: ThesisRecord];
  openSession: [sessionId: string];
  refreshQuote: [symbol: string];
}>();

const statusFilter = ref<ThesisStatus>("active");
const searchQuery = ref("");
const internalSelectedId = ref<string | null>(props.selectedId ?? null);
const mobileDetailOpen = ref(Boolean(props.selectedId));

// 归档复盘表单状态
const archivePanelOpen = ref(false);
const archiveOutcome = ref<ThesisReviewOutcome | null>(null);
const archiveNote = ref("");
const archiveValidationError = ref<string | null>(null);

// 删除二次确认状态
const confirmDeleteOpen = ref(false);

// 乐观假设状态覆盖（按 thesis.id 索引，当 props.theses 刷新或 updatingId 结束时自动清除）
const optimisticAssumptions = reactive<Record<string, ThesisAssumption[]>>({});

function clearOptimistic(id?: string): void {
  if (id) {
    delete optimisticAssumptions[id];
    return;
  }
  for (const key of Object.keys(optimisticAssumptions)) {
    delete optimisticAssumptions[key];
  }
}

watch(
  () => props.theses,
  () => {
    clearOptimistic();
  },
  { deep: true },
);

watch(
  () => props.updatingId,
  (nextId, prevId) => {
    if (prevId && prevId !== nextId) {
      clearOptimistic(prevId);
    }
  },
);

let lastSyncedDeepLinkId: string | null = null;

watch(
  [() => props.selectedId, () => props.theses],
  ([nextId, theses], [prevId]) => {
    if (nextId !== prevId) {
      lastSyncedDeepLinkId = null;
    }
    if (nextId) {
      internalSelectedId.value = nextId;
      mobileDetailOpen.value = true;
      if (lastSyncedDeepLinkId !== nextId) {
        const target = theses.find((item) => item.id === nextId);
        if (target) {
          if (target.status !== statusFilter.value) {
            statusFilter.value = target.status;
          }
          lastSyncedDeepLinkId = nextId;
        }
      }
    } else if (nextId === null) {
      internalSelectedId.value = null;
      lastSyncedDeepLinkId = null;
    }
  },
  { immediate: true },
);

const activeCount = computed(() => props.theses.filter((item) => item.status === "active").length);
const archivedCount = computed(
  () => props.theses.filter((item) => item.status === "archived").length,
);

const filteredTheses = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  return props.theses.filter((item) => {
    if (item.status !== statusFilter.value) return false;
    if (!query) return true;
    const inSymbol = item.symbol.toLowerCase().includes(query);
    const inName = item.name ? item.name.toLowerCase().includes(query) : false;
    const inClaim = item.coreClaim.toLowerCase().includes(query);
    return inSymbol || inName || inClaim;
  });
});

const selectedThesis = computed<ThesisRecord | null>(() => {
  const targetId = props.selectedId ?? internalSelectedId.value;
  if (targetId) {
    const exact = filteredTheses.value.find((item) => item.id === targetId);
    if (exact) return exact;
    const fromAll = props.theses.find((item) => item.id === targetId);
    if (fromAll && fromAll.status === statusFilter.value) return fromAll;
  }
  return filteredTheses.value[0] ?? null;
});

watch(
  () => selectedThesis.value?.id,
  () => {
    archivePanelOpen.value = false;
    archiveOutcome.value = null;
    archiveNote.value = "";
    archiveValidationError.value = null;
    confirmDeleteOpen.value = false;
  },
);

watch(
  () => selectedThesis.value?.status,
  (nextStatus) => {
    if (nextStatus === "archived") {
      archivePanelOpen.value = false;
      archiveValidationError.value = null;
    }
  },
);

function getQuoteForSymbol(symbol: string): MarketQuote | null {
  return props.quotesBySymbol?.get(symbol) ?? null;
}

const selectedQuote = computed<MarketQuote | null>(() =>
  selectedThesis.value ? getQuoteForSymbol(selectedThesis.value.symbol) : null,
);

const selectedPerformance = computed(() =>
  selectedThesis.value ? computeThesisPerformance(selectedThesis.value, selectedQuote.value) : null,
);

const selectedAssumptions = computed<readonly ThesisAssumption[]>(() => {
  const thesis = selectedThesis.value;
  if (!thesis) return [];
  return optimisticAssumptions[thesis.id] ?? thesis.assumptions;
});

const sourceSessionAvailable = computed<boolean>(() => {
  const thesis = selectedThesis.value;
  if (!thesis?.sourceSessionId) return false;
  if (!props.sessions) return true;
  return props.sessions.some((session) => session.id === thesis.sourceSessionId);
});

const selectedPriceDelta = computed<string | null>(() => {
  const thesis = selectedThesis.value;
  const quote = selectedQuote.value;
  const perf = selectedPerformance.value;
  if (!thesis || !quote || !perf?.available || thesis.baselinePrice === null) return null;
  const diff = quote.price - thesis.baselinePrice;
  const precision = Math.max(pricePrecision(thesis.baselinePrice), pricePrecision(quote.price));
  const formatted = formatFixed(diff, precision);
  const sign = diff > 0 && !formatted.startsWith("-") && formatted !== "0.00" ? "+" : "";
  return `${sign}${formatted} ${quote.currency}`;
});

function formatCurrencyPrice(price: number, currency: string): string {
  return `${currency} ${formatFixed(price, pricePrecision(price))}`;
}

function returnToneClass(returnPct: number | null): string {
  if (returnPct === null || returnPct === 0) return "text-muted-foreground";
  return returnPct > 0 ? "text-bull" : "text-bear";
}

function assumptionProgressText(thesis: ThesisRecord): string {
  const items = optimisticAssumptions[thesis.id] ?? thesis.assumptions;
  if (items.length === 0) return "暂无假设";
  const confirmed = items.filter((item) => item.status === "confirmed").length;
  const invalidated = items.filter((item) => item.status === "invalidated").length;
  if (invalidated > 0) {
    return `${confirmed}/${items.length} 已兑现 · ${invalidated} 已证伪`;
  }
  return `${confirmed}/${items.length} 已兑现`;
}

function selectThesis(thesis: ThesisRecord): void {
  internalSelectedId.value = thesis.id;
  mobileDetailOpen.value = true;
  emit("select", thesis.id);
}

function handleMobileBack(): void {
  mobileDetailOpen.value = false;
  emit("select", null);
}

function switchStatusFilter(next: ThesisStatus): void {
  statusFilter.value = next;
  const currentId = props.selectedId ?? internalSelectedId.value;
  const stillVisible = filteredTheses.value.some((item) => item.id === currentId);
  if (!stillVisible) {
    const first = filteredTheses.value[0] ?? null;
    internalSelectedId.value = first?.id ?? null;
    mobileDetailOpen.value = false;
    emit("select", first?.id ?? null);
  }
}

function handleAssumptionStatusChange(
  thesis: ThesisRecord,
  assumptionId: string,
  nextStatus: ThesisAssumptionStatus,
): void {
  if (props.updatingId === thesis.id) return;
  const currentList = optimisticAssumptions[thesis.id] ?? thesis.assumptions;
  const target = currentList.find((item) => item.id === assumptionId);
  if (!target || target.status === nextStatus) return;

  const updated: ThesisAssumption[] = currentList.map((item) =>
    item.id === assumptionId
      ? {
          id: item.id,
          text: item.text,
          status: nextStatus,
          ...(item.note !== undefined ? { note: item.note } : {}),
        }
      : {
          id: item.id,
          text: item.text,
          status: item.status,
          ...(item.note !== undefined ? { note: item.note } : {}),
        },
  );

  optimisticAssumptions[thesis.id] = updated;
  emit("update", thesis.id, { assumptions: updated });
}

function openArchivePanel(thesis: ThesisRecord): void {
  archiveOutcome.value = thesis.reviewOutcome ?? null;
  archiveNote.value = thesis.reviewNote ?? "";
  archiveValidationError.value = null;
  archivePanelOpen.value = true;
}

function submitArchive(thesis: ThesisRecord): void {
  if (!archiveOutcome.value) {
    archiveValidationError.value = "请先选择本次复盘的归因分类";
    return;
  }
  archiveValidationError.value = null;
  const trimmedNote = archiveNote.value.trim();
  emit("update", thesis.id, {
    status: "archived",
    reviewOutcome: archiveOutcome.value,
    reviewNote: trimmedNote.length > 0 ? trimmedNote : null,
  });
}

function handleReactivate(thesis: ThesisRecord): void {
  emit("update", thesis.id, { status: "active" });
}

function handleConfirmDelete(thesis: ThesisRecord): void {
  confirmDeleteOpen.value = false;
  emit("delete", thesis.id);
}

defineExpose({ clearOptimistic });
</script>

<template>
  <section
    data-testid="thesis-library-view"
    class="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background lg:flex-row"
  >
    <!-- 左栏：筛选与逻辑卡列表 -->
    <aside
      data-testid="thesis-list-pane"
      class="min-h-0 w-full flex-col border-border/60 bg-muted/15 lg:w-[340px] lg:shrink-0 lg:border-r xl:w-[372px]"
      :class="selectedThesis && mobileDetailOpen ? 'hidden lg:flex' : 'flex flex-1 lg:flex-none'"
    >
      <div class="space-y-3 border-b border-border/60 px-4 py-4">
        <div class="flex items-start justify-between gap-2">
          <div>
            <h1 class="text-[15px] font-semibold tracking-tight text-foreground">投研逻辑库</h1>
            <p class="mt-0.5 text-xs text-muted-foreground">
              沉淀核心论点、追踪假设兑现与复盘归因
            </p>
          </div>
          <Badge
            variant="secondary"
            class="rounded-[6px] border border-border/60 bg-muted/70 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground"
          >
            共 {{ theses.length }} 条
          </Badge>
        </div>

        <!-- 状态切换 Tabs（Segmented Control） -->
        <div
          class="grid grid-cols-2 gap-1 rounded-[8px] border border-border/50 bg-muted/60 p-1"
          role="tablist"
          aria-label="逻辑卡状态筛选"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="statusFilter === 'active'"
            data-testid="thesis-tab-active"
            class="rounded-[6px] px-2.5 py-1.5 text-xs font-medium tabular-nums transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="
              statusFilter === 'active'
                ? 'bg-background text-foreground shadow-sm ring-1 ring-border/70'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="switchStatusFilter('active')"
          >
            活跃中 ({{ activeCount }})
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="statusFilter === 'archived'"
            data-testid="thesis-tab-archived"
            class="rounded-[6px] px-2.5 py-1.5 text-xs font-medium tabular-nums transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="
              statusFilter === 'archived'
                ? 'bg-background text-foreground shadow-sm ring-1 ring-border/70'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="switchStatusFilter('archived')"
          >
            已归档 ({{ archivedCount }})
          </button>
        </div>

        <!-- 搜索框 -->
        <div class="relative">
          <Search
            class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/75"
          />
          <Input
            v-model="searchQuery"
            data-testid="thesis-search-input"
            placeholder="搜索标的、名称或核心逻辑..."
            class="h-8 rounded-[8px] border-border/80 bg-background/85 pl-8 text-xs shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
          />
        </div>
      </div>

      <!-- 列表主体 -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2.5">
        <div
          v-if="loading && theses.length === 0"
          class="px-3 py-8 text-center text-xs text-muted-foreground"
        >
          正在加载逻辑库...
        </div>

        <div
          v-else-if="theses.length === 0"
          data-testid="thesis-empty-state"
          class="flex flex-col items-center justify-center rounded-[10px] border border-dashed border-border/70 bg-background/50 px-4 py-10 text-center"
        >
          <BookOpen class="mb-2.5 size-7 text-muted-foreground/60" />
          <p class="text-sm font-medium text-foreground">尚未沉淀投资逻辑卡</p>
          <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
            在任意已完成的研究报告顶部点击「沉淀逻辑卡」，即可将核心逻辑与关键假设纳入持续跟踪。
          </p>
        </div>

        <div
          v-else-if="filteredTheses.length === 0"
          data-testid="thesis-filtered-empty"
          class="rounded-[10px] border border-dashed border-border/70 bg-background/50 px-4 py-8 text-center text-xs text-muted-foreground"
        >
          {{
            searchQuery.trim()
              ? "未找到匹配的逻辑卡，请调整搜索关键词。"
              : statusFilter === "active"
                ? "当前没有活跃中的逻辑卡。"
                : "当前没有已归档的逻辑卡。"
          }}
        </div>

        <ul v-else class="space-y-1.5" data-testid="thesis-list">
          <li v-for="item in filteredTheses" :key="item.id">
            <button
              type="button"
              :data-testid="`thesis-list-item-${item.id}`"
              class="w-full rounded-[10px] border px-3 py-2.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :class="
                selectedThesis?.id === item.id
                  ? 'border-border/90 bg-background shadow-sm ring-1 ring-primary/20'
                  : 'border-transparent bg-transparent hover:border-border/60 hover:bg-background/70'
              "
              @click="selectThesis(item)"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex min-w-0 items-baseline gap-1.5">
                  <span class="font-mono text-[13.5px] font-semibold tracking-tight text-foreground">
                    {{ item.symbol }}
                  </span>
                  <span
                    v-if="item.name"
                    class="truncate text-[11.5px] text-muted-foreground"
                  >
                    {{ item.name }}
                  </span>
                </div>
                <span
                  class="inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-1.5 py-0.5 text-[11px] font-medium"
                  :class="RATING_META[item.rating].badgeClass"
                >
                  <span
                    class="size-1.5 rounded-full"
                    :class="RATING_META[item.rating].dotClass"
                    aria-hidden="true"
                  />
                  {{ RATING_META[item.rating].label }}
                </span>
              </div>

              <p class="mt-1.5 truncate text-xs leading-relaxed text-foreground/80">
                {{ item.coreClaim }}
              </p>

              <div class="mt-2 flex items-center justify-between gap-2 text-[11px]">
                <span class="tabular-nums text-muted-foreground">
                  {{ assumptionProgressText(item) }}
                </span>

                <template v-if="computeThesisPerformance(item, getQuoteForSymbol(item.symbol)).available">
                  <span
                    class="font-mono font-semibold tabular-nums"
                    :class="
                      returnToneClass(
                        computeThesisPerformance(item, getQuoteForSymbol(item.symbol)).returnPct,
                      )
                    "
                  >
                    {{
                      formatPercent(
                        computeThesisPerformance(item, getQuoteForSymbol(item.symbol)).returnPct,
                        true,
                      )
                    }}
                  </span>
                </template>
                <span
                  v-else-if="
                    computeThesisPerformance(item, getQuoteForSymbol(item.symbol)).reason ===
                    'currency_mismatch'
                  "
                  class="text-muted-foreground"
                >
                  币种不同
                </span>
              </div>
            </button>
          </li>
        </ul>
      </div>
    </aside>

    <!-- 右栏：逻辑卡详情 -->
    <main
      data-testid="thesis-detail-pane"
      class="min-h-0 flex-1 flex-col overflow-y-auto bg-background"
      :class="selectedThesis && mobileDetailOpen ? 'flex' : 'hidden lg:flex'"
    >
      <div
        v-if="!selectedThesis"
        data-testid="thesis-detail-empty"
        class="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center"
      >
        <BookOpen class="mb-3 size-8 text-muted-foreground/55" />
        <p class="text-sm font-medium text-foreground">请选择一条逻辑卡查看详情</p>
        <p class="mt-1 text-xs text-muted-foreground">
          查看「当时 vs 现在」表现对照、逐条更新假设状态或发起一键 AI 复核。
        </p>
      </div>

      <div v-else class="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 sm:px-6 lg:px-8">
        <!-- 移动端返回按钮 -->
        <div class="lg:hidden">
          <Button
            variant="ghost"
            size="sm"
            data-testid="thesis-mobile-back-btn"
            class="-ml-2 h-8 rounded-[6px] px-2 text-xs text-muted-foreground"
            @click="handleMobileBack"
          >
            <ArrowLeft class="size-3.5" />
            返回列表
          </Button>
        </div>

        <!-- 顶部元信息栏 -->
        <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 pb-4">
          <div class="min-w-0 space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <h2
                data-testid="thesis-detail-symbol"
                class="font-mono text-xl font-semibold tracking-tight text-foreground"
              >
                {{ selectedThesis.symbol }}
              </h2>
              <span
                v-if="selectedThesis.name"
                class="text-sm text-muted-foreground"
              >
                {{ selectedThesis.name }}
              </span>
              <span
                data-testid="thesis-detail-rating"
                class="inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 text-xs font-medium"
                :class="RATING_META[selectedThesis.rating].badgeClass"
              >
                <span
                  class="size-1.5 rounded-full"
                  :class="RATING_META[selectedThesis.rating].dotClass"
                  aria-hidden="true"
                />
                {{ RATING_META[selectedThesis.rating].label }}
              </span>
              <Badge
                :variant="selectedThesis.status === 'active' ? 'secondary' : 'outline'"
                data-testid="thesis-detail-status"
                class="rounded-[6px] px-2 py-0.5 text-[11px] font-medium"
              >
                {{ selectedThesis.status === "active" ? "活跃中" : "已归档" }}
              </Badge>
            </div>
            <p class="text-xs tabular-nums text-muted-foreground">
              创建于 {{ formatDateTime(selectedThesis.createdAt) }} · 最近更新
              {{ formatDateTime(selectedThesis.updatedAt) }}
            </p>
          </div>

          <div class="flex items-center gap-2">
            <Button
              v-if="sourceSessionAvailable && selectedThesis.sourceSessionId"
              variant="outline"
              size="sm"
              class="h-8 rounded-[8px] border-border/80 px-3 text-xs font-medium"
              data-testid="thesis-source-session-btn"
              @click="emit('openSession', selectedThesis.sourceSessionId)"
            >
              <ExternalLink class="size-3.5" />
              查看来源研报
            </Button>
            <span
              v-else
              data-testid="thesis-source-session-missing"
              class="rounded-[6px] border border-dashed border-border/80 px-2.5 py-1 text-xs text-muted-foreground"
            >
              原研报已移除
            </span>
          </div>
        </header>

        <!-- 1. 「当时 vs 现在」价格与涨跌幅对照卡 -->
        <section
          data-testid="thesis-performance-card"
          class="rounded-[10px] border border-border/70 bg-card p-4 shadow-sm sm:p-5"
        >
          <div class="mb-3.5 flex items-center justify-between gap-2">
            <h3 class="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
              当时 vs 现在
            </h3>
            <Button
              variant="ghost"
              size="sm"
              class="h-7 gap-1.5 rounded-[6px] px-2 text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground"
              data-testid="thesis-refresh-quote-btn"
              :disabled="refreshingQuote"
              @click="emit('refreshQuote', selectedThesis.symbol)"
            >
              <RefreshCw class="size-3" :class="refreshingQuote ? 'animate-spin' : ''" />
              {{ refreshingQuote ? "刷新中..." : "刷新报价" }}
            </Button>
          </div>

          <div
            class="grid gap-px overflow-hidden rounded-[8px] border border-border/60 bg-border/60 sm:grid-cols-3"
          >
            <!-- 当时 -->
            <div class="bg-muted/20 p-3.5 sm:p-4">
              <p class="text-[11px] font-medium text-muted-foreground">当时 · 研判基准</p>
              <template
                v-if="
                  selectedThesis.baselinePrice !== null &&
                  selectedThesis.baselineCurrency !== null
                "
              >
                <p
                  data-testid="thesis-baseline-price"
                  class="mt-1.5 font-mono text-lg font-semibold tracking-tight tabular-nums text-foreground"
                >
                  {{
                    formatCurrencyPrice(
                      selectedThesis.baselinePrice,
                      selectedThesis.baselineCurrency,
                    )
                  }}
                </p>
                <p class="mt-1 text-[11px] tabular-nums text-muted-foreground/85">
                  基准时点 {{
                    formatDateTime(selectedThesis.baselineAt ?? selectedThesis.createdAt)
                  }}
                </p>
              </template>
              <template v-else>
                <p class="mt-1.5 text-sm font-medium text-muted-foreground">无基准价</p>
                <p class="mt-1 text-[11px] text-muted-foreground/85">仅跟踪核心逻辑与假设</p>
              </template>
            </div>

            <!-- 现在 -->
            <div class="bg-muted/20 p-3.5 sm:p-4">
              <p class="text-[11px] font-medium text-muted-foreground">现在 · 最新参考价</p>
              <template v-if="selectedQuote">
                <p
                  data-testid="thesis-current-price"
                  class="mt-1.5 font-mono text-lg font-semibold tracking-tight tabular-nums text-foreground"
                >
                  {{ formatCurrencyPrice(selectedQuote.price, selectedQuote.currency) }}
                </p>
                <p class="mt-1 text-[11px] tabular-nums text-muted-foreground/85">
                  截止 {{ formatDateTime(selectedQuote.asOf) }}
                </p>
              </template>
              <template v-else>
                <p class="mt-1.5 text-sm font-medium text-muted-foreground">暂无最新报价</p>
                <p class="mt-1 text-[11px] text-muted-foreground/85">可点击右上角刷新报价</p>
              </template>
            </div>

            <!-- 研判至今涨跌幅 -->
            <div class="bg-card p-3.5 sm:p-4">
              <p class="text-[11px] font-medium text-muted-foreground">研判至今涨跌幅</p>
              <template v-if="selectedPerformance?.available">
                <p
                  data-testid="thesis-return-pct"
                  class="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums"
                  :class="returnToneClass(selectedPerformance.returnPct)"
                >
                  {{ formatPercent(selectedPerformance.returnPct, true) }}
                </p>
                <p
                  v-if="selectedPriceDelta"
                  class="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground/85"
                >
                  价差 {{ selectedPriceDelta }}
                </p>
              </template>
              <template v-else-if="selectedPerformance?.reason === 'currency_mismatch'">
                <p
                  data-testid="thesis-return-unavailable"
                  class="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-300"
                >
                  币种不一致，不计算涨跌幅
                </p>
                <p class="mt-1 text-[11px] text-muted-foreground/85">
                  基准 {{ selectedThesis.baselineCurrency }} vs 现价 {{ selectedQuote?.currency }}
                </p>
              </template>
              <template v-else-if="selectedPerformance?.reason === 'no_baseline'">
                <p
                  data-testid="thesis-return-unavailable"
                  class="mt-1.5 text-xs font-medium text-muted-foreground"
                >
                  无基准价，不计算涨跌幅
                </p>
                <p class="mt-1 text-[11px] text-muted-foreground/85">
                  当前仅追踪核心逻辑与假设兑现
                </p>
              </template>
              <template v-else>
                <p
                  data-testid="thesis-return-unavailable"
                  class="mt-1.5 text-xs font-medium text-muted-foreground"
                >
                  等待最新报价
                </p>
                <p class="mt-1 text-[11px] text-muted-foreground/85">获取同币种报价后自动计算</p>
              </template>
            </div>
          </div>
        </section>

        <!-- 2. 核心逻辑 -->
        <section
          data-testid="thesis-core-claim-section"
          class="rounded-[10px] border border-border/70 bg-card p-4 shadow-sm sm:p-5"
        >
          <h3 class="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            核心逻辑
          </h3>
          <p
            data-testid="thesis-core-claim"
            class="whitespace-pre-wrap break-words text-[14px] leading-[1.7] text-foreground/95"
          >
            {{ selectedThesis.coreClaim }}
          </p>
        </section>

        <!-- 3. 支撑假设与状态切换 -->
        <section
          data-testid="thesis-assumptions-section"
          class="rounded-[10px] border border-border/70 bg-card p-4 shadow-sm sm:p-5"
        >
          <div class="mb-3.5 flex items-center justify-between gap-2">
            <h3 class="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
              支撑假设
            </h3>
            <span class="font-mono text-[11px] tabular-nums text-muted-foreground">
              {{ assumptionProgressText(selectedThesis) }}
            </span>
          </div>

          <p
            v-if="selectedAssumptions.length === 0"
            class="rounded-[8px] border border-dashed border-border/60 bg-muted/15 px-3.5 py-2.5 text-xs text-muted-foreground"
          >
            暂无记录的支撑假设。
          </p>

          <ol v-else class="space-y-2.5">
            <li
              v-for="(assumption, index) in selectedAssumptions"
              :key="assumption.id"
              :data-testid="`thesis-assumption-row-${assumption.id}`"
              class="rounded-[8px] border border-border/60 bg-background/70 p-3.5 transition-colors hover:border-border/90"
            >
              <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div class="flex min-w-0 flex-1 items-start gap-2.5">
                  <span
                    class="mt-0.5 w-5 shrink-0 font-mono text-[11px] font-medium tabular-nums text-muted-foreground/70"
                  >
                    {{ String(index + 1).padStart(2, "0") }}
                  </span>
                  <div class="min-w-0 flex-1">
                    <p class="break-words text-[13.5px] leading-relaxed text-foreground">
                      {{ assumption.text }}
                    </p>
                    <p
                      v-if="assumption.note"
                      class="mt-1 text-xs text-muted-foreground"
                    >
                      备注：{{ assumption.note }}
                    </p>
                  </div>
                </div>

                <!-- 4 态 Segmented Control -->
                <div
                  class="inline-grid shrink-0 grid-cols-4 gap-0.5 rounded-[8px] border border-border/50 bg-muted/60 p-0.5"
                  role="group"
                  :aria-label="`假设 ${index + 1} 验证状态`"
                >
                  <button
                    v-for="opt in ASSUMPTION_STATUS_OPTIONS"
                    :key="opt.value"
                    type="button"
                    :data-testid="`assumption-status-${assumption.id}-${opt.value}`"
                    :aria-pressed="assumption.status === opt.value"
                    :disabled="updatingId === selectedThesis.id"
                    class="inline-flex items-center justify-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
                    :class="
                      assumption.status === opt.value
                        ? `bg-background shadow-sm ring-1 ring-border/70 ${opt.activeTextClass}`
                        : 'text-muted-foreground hover:text-foreground'
                    "
                    @click="
                      handleAssumptionStatusChange(selectedThesis, assumption.id, opt.value)
                    "
                  >
                    <span
                      class="size-1.5 shrink-0 rounded-full transition-opacity"
                      :class="[
                        opt.dotClass,
                        assumption.status === opt.value ? 'opacity-100' : 'opacity-40',
                      ]"
                      aria-hidden="true"
                    />
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </li>
          </ol>
        </section>

        <!-- 4. 失效红线 -->
        <section
          data-testid="thesis-kill-criteria-section"
          class="rounded-[10px] border border-rose-500/20 bg-rose-500/[0.04] p-4 sm:p-5 dark:border-rose-400/20 dark:bg-rose-400/[0.05]"
        >
          <div class="mb-3 flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
            <AlertTriangle class="size-3.5" />
            <h3 class="text-[11px] font-semibold uppercase tracking-[0.06em]">失效红线</h3>
          </div>

          <p
            v-if="selectedThesis.killCriteria.length === 0"
            class="text-xs text-muted-foreground"
          >
            暂无预设失效红线。
          </p>

          <ul v-else class="space-y-2">
            <li
              v-for="(criterion, index) in selectedThesis.killCriteria"
              :key="index"
              class="flex items-start gap-2.5 text-[13.5px] leading-relaxed text-foreground"
            >
              <span
                class="mt-0.5 w-5 shrink-0 font-mono text-[11px] font-medium tabular-nums text-rose-600/80 dark:text-rose-400/80"
              >
                {{ String(index + 1).padStart(2, "0") }}
              </span>
              <span class="min-w-0 break-words">{{ criterion }}</span>
            </li>
          </ul>
        </section>

        <!-- 5. 行动与归档复盘区 -->
        <section
          data-testid="thesis-actions-section"
          class="space-y-4 rounded-[10px] border border-border/70 bg-card p-4 shadow-sm sm:p-5"
        >
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                class="h-8 rounded-[8px] px-3.5 text-xs font-medium shadow-sm"
                data-testid="thesis-review-btn"
                :disabled="!canReview || reviewingId === selectedThesis.id"
                @click="emit('review', selectedThesis)"
              >
                <Sparkles class="size-3.5" />
                {{
                  reviewingId === selectedThesis.id
                    ? "正在发起复核..."
                    : "按最新数据一键复核"
                }}
              </Button>

              <Button
                v-if="selectedThesis.status === 'active' && !archivePanelOpen"
                variant="outline"
                size="sm"
                class="h-8 rounded-[8px] border-border/80 px-3 text-xs font-medium"
                data-testid="thesis-open-archive-btn"
                :disabled="updatingId === selectedThesis.id"
                @click="openArchivePanel(selectedThesis)"
              >
                <Archive class="size-3.5" />
                归档并复盘
              </Button>

              <Button
                v-if="selectedThesis.status === 'archived'"
                variant="outline"
                size="sm"
                class="h-8 rounded-[8px] border-border/80 px-3 text-xs font-medium"
                data-testid="thesis-reactivate-btn"
                :disabled="updatingId === selectedThesis.id"
                @click="handleReactivate(selectedThesis)"
              >
                <RotateCcw class="size-3.5" />
                重新激活为活跃
              </Button>
            </div>

            <!-- 删除逻辑卡（两步内联确认） -->
            <div class="flex items-center gap-1.5">
              <template v-if="confirmDeleteOpen">
                <span class="text-xs text-destructive">确认永久删除该逻辑卡？</span>
                <Button
                  variant="destructive"
                  size="sm"
                  class="h-8 rounded-[8px] px-2.5 text-xs"
                  data-testid="thesis-confirm-delete-btn"
                  :disabled="deletingId === selectedThesis.id"
                  @click="handleConfirmDelete(selectedThesis)"
                >
                  {{ deletingId === selectedThesis.id ? "删除中..." : "确认删除" }}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-8 rounded-[6px] px-2 text-xs"
                  data-testid="thesis-cancel-delete-btn"
                  :disabled="deletingId === selectedThesis.id"
                  @click="confirmDeleteOpen = false"
                >
                  取消
                </Button>
              </template>
              <Button
                v-else
                variant="ghost"
                size="sm"
                class="h-8 rounded-[6px] px-2.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                data-testid="thesis-delete-btn"
                :disabled="deletingId === selectedThesis.id"
                @click="confirmDeleteOpen = true"
              >
                <Trash2 class="size-3.5" />
                删除逻辑卡
              </Button>
            </div>
          </div>

          <p
            v-if="!canReview"
            data-testid="thesis-review-disabled-hint"
            class="text-xs text-muted-foreground"
          >
            当前研究引擎暂不可用，待连接就绪后即可一键复核。
          </p>

          <!-- 活跃态：展开归档复盘面板 -->
          <div
            v-if="selectedThesis.status === 'active' && archivePanelOpen"
            data-testid="thesis-archive-panel"
            class="space-y-4 rounded-[8px] border border-border/70 bg-muted/20 p-4"
          >
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <h4 class="text-xs font-semibold text-foreground">归档并复盘</h4>
              <span class="text-[11px] text-muted-foreground">请选择本次投资结果的归因分类</span>
            </div>

            <div
              class="grid gap-2.5 sm:grid-cols-2"
              role="radiogroup"
              aria-label="复盘归因分类"
            >
              <button
                v-for="option in REVIEW_OUTCOME_OPTIONS"
                :key="option.value"
                type="button"
                role="radio"
                :aria-checked="archiveOutcome === option.value"
                :data-testid="`archive-outcome-${option.value}`"
                class="rounded-[8px] border p-3 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :class="
                  archiveOutcome === option.value
                    ? option.selectedClass
                    : 'border-border/70 bg-background/85 text-foreground hover:border-border hover:bg-background'
                "
                @click="archiveOutcome = option.value"
              >
                <div class="flex items-center gap-1.5">
                  <span
                    class="size-1.5 shrink-0 rounded-full"
                    :class="option.dotClass"
                    aria-hidden="true"
                  />
                  <p class="text-xs font-semibold">{{ option.label }}</p>
                </div>
                <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  {{ option.description }}
                </p>
              </button>
            </div>

            <div class="space-y-1.5">
              <div class="flex h-5 items-center justify-between">
                <label
                  for="thesis-review-note"
                  class="text-xs font-medium text-foreground"
                >
                  复盘教训（选填）
                </label>
                <span class="text-[11px] tabular-nums text-muted-foreground/80">
                  {{ archiveNote.length }} / {{ MAX_REVIEW_NOTE_LENGTH }}
                </span>
              </div>
              <Textarea
                id="thesis-review-note"
                v-model="archiveNote"
                data-testid="thesis-review-note-input"
                :maxlength="MAX_REVIEW_NOTE_LENGTH"
                rows="3"
                placeholder="记录本次投资的核心教训、执行偏差或可复用的判断经验..."
                class="min-h-[84px] resize-y rounded-[8px] border-border/80 bg-background px-3 py-2 text-[13px] leading-relaxed shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
              />
            </div>

            <p
              v-if="archiveValidationError"
              data-testid="thesis-archive-error"
              class="text-xs font-medium text-destructive"
            >
              {{ archiveValidationError }}
            </p>

            <div class="flex items-center justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                class="h-8 rounded-[8px] px-3 text-xs"
                data-testid="thesis-cancel-archive-btn"
                @click="archivePanelOpen = false"
              >
                取消
              </Button>
              <Button
                size="sm"
                class="h-8 rounded-[8px] px-3.5 text-xs font-medium shadow-sm"
                data-testid="thesis-confirm-archive-btn"
                :disabled="!archiveOutcome || updatingId === selectedThesis.id"
                @click="submitArchive(selectedThesis)"
              >
                {{ updatingId === selectedThesis.id ? "归档中..." : "确认归档" }}
              </Button>
            </div>
          </div>

          <!-- 已归档态：只读复盘结论展示 -->
          <div
            v-if="selectedThesis.status === 'archived'"
            data-testid="thesis-archived-summary"
            class="space-y-2.5 rounded-[8px] border border-border/60 bg-muted/25 p-4"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-xs font-semibold text-foreground">归档复盘记录</span>
                <span
                  v-if="selectedThesis.reviewOutcome"
                  data-testid="thesis-archived-outcome"
                  class="inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium"
                  :class="REVIEW_OUTCOME_MAP[selectedThesis.reviewOutcome].badgeClass"
                >
                  <span
                    class="size-1.5 rounded-full"
                    :class="REVIEW_OUTCOME_MAP[selectedThesis.reviewOutcome].dotClass"
                    aria-hidden="true"
                  />
                  {{ REVIEW_OUTCOME_MAP[selectedThesis.reviewOutcome].label }}
                </span>
              </div>
              <span
                v-if="selectedThesis.archivedAt"
                class="text-[11px] tabular-nums text-muted-foreground"
              >
                归档于 {{ formatDateTime(selectedThesis.archivedAt) }}
              </span>
            </div>
            <p
              v-if="selectedThesis.reviewNote"
              data-testid="thesis-archived-note"
              class="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground/90"
            >
              {{ selectedThesis.reviewNote }}
            </p>
            <p v-else class="text-xs text-muted-foreground">未填写复盘教训。</p>
          </div>
        </section>
      </div>
    </main>
  </section>
</template>
