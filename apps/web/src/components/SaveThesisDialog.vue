<script setup lang="ts">
import Alert from "@/components/ui/Alert.vue";
import Button from "@/components/ui/Button.vue";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ThesisDraft } from "@/utils/thesis-extractor";
import {
  type CreateThesisRequest,
  type ThesisAssumptionStatus,
  type ThesisRating,
  createThesisRequestSchema,
} from "@anchor/shared";
import { BookmarkCheck, Plus, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

const MAX_NAME_LENGTH = 200;
const MAX_CORE_CLAIM_LENGTH = 1000;
const MAX_ITEM_TEXT_LENGTH = 300;
const MAX_LIST_ITEMS = 10;

const RATING_OPTIONS: ReadonlyArray<{
  value: ThesisRating;
  label: string;
  dotClass: string;
}> = [
  {
    value: "buy",
    label: "买入",
    dotClass: "bg-emerald-500",
  },
  {
    value: "hold",
    label: "持有",
    dotClass: "bg-teal-500",
  },
  {
    value: "neutral",
    label: "中性",
    dotClass: "bg-slate-400",
  },
  {
    value: "avoid",
    label: "回避",
    dotClass: "bg-rose-500",
  },
];

const CURRENCY_SUGGESTIONS = ["USD", "HKD", "CNY", "USDT", "EUR", "GBP", "JPY", "SGD"] as const;
const ITEM_COUNTER_THRESHOLD = 240;
const NAME_COUNTER_THRESHOLD = 160;

interface EditableAssumption {
  id: string;
  text: string;
  status: ThesisAssumptionStatus;
}

interface EditableKillCriterion {
  key: string;
  text: string;
}

const props = defineProps<{
  open: boolean;
  draft: ThesisDraft | null;
  alreadyInWatchlist: boolean;
  saving: boolean;
  error?: string | null | undefined;
}>();

const emit = defineEmits<{
  "update:open": [open: boolean];
  submit: [payload: CreateThesisRequest, addToWatchlist: boolean];
}>();

const symbol = ref("");
const name = ref("");
const rating = ref<ThesisRating>("neutral");
const coreClaim = ref("");
const assumptions = ref<EditableAssumption[]>([]);
const killCriteria = ref<EditableKillCriterion[]>([]);
const baselinePriceText = ref("");
const baselineCurrency = ref("");
const baselineAt = ref<string | null>(null);
const sourceSessionId = ref<string | null>(null);
const sourceTurnId = ref<string | null>(null);
const addToWatchlist = ref(true);
const validationError = ref<string | null>(null);

let killKeyCounter = 0;

function nextKillKey(): string {
  killKeyCounter += 1;
  return `k_${killKeyCounter}`;
}

function nextAssumptionId(): string {
  const existing = new Set(assumptions.value.map((item) => item.id));
  let index = assumptions.value.length + 1;
  while (existing.has(`a${index}`)) {
    index += 1;
  }
  return `a${index}`;
}

function hydrateFromDraft(draft: ThesisDraft | null): void {
  symbol.value = draft?.symbol ?? "";
  name.value = draft?.name ?? "";
  rating.value = draft?.rating ?? "neutral";
  coreClaim.value = draft?.coreClaim ?? "";
  assumptions.value = (draft?.assumptions ?? []).slice(0, MAX_LIST_ITEMS).map((item, idx) => ({
    id: item.id || `a${idx + 1}`,
    text: item.text,
    status: item.status,
  }));
  killCriteria.value = (draft?.killCriteria ?? []).slice(0, MAX_LIST_ITEMS).map((text) => ({
    key: nextKillKey(),
    text,
  }));
  baselinePriceText.value =
    draft?.baselinePrice != null && Number.isFinite(draft.baselinePrice)
      ? String(draft.baselinePrice)
      : "";
  baselineCurrency.value = draft?.baselineCurrency ?? "";
  baselineAt.value = draft?.baselineAt ?? null;
  sourceSessionId.value = draft?.sourceSessionId ?? null;
  sourceTurnId.value = draft?.sourceTurnId ?? null;
  addToWatchlist.value = !props.alreadyInWatchlist;
  validationError.value = null;
}

watch(
  [() => props.open, () => props.draft],
  ([isOpen, nextDraft]) => {
    if (isOpen) {
      hydrateFromDraft(nextDraft);
    }
  },
  { immediate: true },
);

watch(
  () => props.alreadyInWatchlist,
  (inWatchlist) => {
    if (inWatchlist) {
      addToWatchlist.value = false;
    }
  },
);

const baselinePairHint = computed<{ tone: "muted" | "warning"; text: string }>(() => {
  const rawPrice = baselinePriceText.value.trim();
  const rawCurrency = baselineCurrency.value.trim();
  if (!rawPrice && !rawCurrency) {
    return {
      tone: "muted",
      text: "未填写基准价与币种，将仅跟踪核心逻辑与假设。",
    };
  }
  if ((rawPrice && !rawCurrency) || (!rawPrice && rawCurrency)) {
    return {
      tone: "warning",
      text: "基准价与基准币种必须同时提供或同时留空。",
    };
  }
  const numeric = Number(rawPrice);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return {
      tone: "warning",
      text: "基准价必须是大于 0 的有效数字。",
    };
  }
  return {
    tone: "muted",
    text: "将作为「当时 vs 现在」同币种涨跌幅对照基准。",
  };
});

const displayedError = computed(() => validationError.value ?? props.error ?? null);

function addAssumption(): void {
  if (assumptions.value.length >= MAX_LIST_ITEMS) return;
  assumptions.value.push({
    id: nextAssumptionId(),
    text: "",
    status: "pending",
  });
}

function removeAssumption(index: number): void {
  assumptions.value.splice(index, 1);
}

function addKillCriterion(): void {
  if (killCriteria.value.length >= MAX_LIST_ITEMS) return;
  killCriteria.value.push({
    key: nextKillKey(),
    text: "",
  });
}

function removeKillCriterion(index: number): void {
  killCriteria.value.splice(index, 1);
}

function handleOpenChange(nextOpen: boolean): void {
  if (!nextOpen && props.saving) return;
  emit("update:open", nextOpen);
}

function handleSubmit(): void {
  validationError.value = null;

  const rawPrice = baselinePriceText.value.trim();
  const rawCurrency = baselineCurrency.value.trim().toUpperCase();

  let parsedPrice: number | null = null;
  if (rawPrice.length > 0) {
    const num = Number(rawPrice);
    if (!Number.isFinite(num) || num <= 0) {
      validationError.value = "基准价必须是大于 0 的有效数字";
      return;
    }
    parsedPrice = num;
  }

  const parsedCurrency = rawCurrency.length > 0 ? rawCurrency : null;
  const cleanedAssumptions = assumptions.value
    .map((item) => ({
      id: item.id,
      text: item.text.trim(),
      status: item.status,
    }))
    .filter((item) => item.text.length > 0);

  const cleanedKillCriteria = killCriteria.value
    .map((item) => item.text.trim())
    .filter((text) => text.length > 0);

  const candidate = {
    symbol: symbol.value,
    name: name.value.trim().length > 0 ? name.value : null,
    rating: rating.value,
    coreClaim: coreClaim.value,
    assumptions: cleanedAssumptions,
    killCriteria: cleanedKillCriteria,
    baselinePrice: parsedPrice,
    baselineCurrency: parsedCurrency,
    baselineAt: parsedPrice !== null && parsedCurrency !== null ? baselineAt.value : null,
    sourceSessionId: sourceSessionId.value,
    sourceTurnId: sourceSessionId.value ? sourceTurnId.value : null,
  };

  const result = createThesisRequestSchema.safeParse(candidate);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    if (firstIssue?.path[0] === "symbol") {
      validationError.value = "请输入有效的标的代码（如 AAPL、0700.HK、600519.SH）";
    } else if (firstIssue?.path[0] === "coreClaim") {
      validationError.value = "核心逻辑不能为空，且不超过 1000 字";
    } else if (firstIssue?.path[0] === "baselineCurrency") {
      validationError.value =
        firstIssue.code === "custom"
          ? firstIssue.message
          : "请输入有效的 3-6 位大写币种代码（如 USD）";
    } else {
      validationError.value = firstIssue?.message ?? "请检查表单填写内容是否完整有效";
    }
    return;
  }

  emit("submit", result.data, !props.alreadyInWatchlist && addToWatchlist.value);
}
</script>

<template>
  <Dialog :open="open" @update:open="handleOpenChange">
    <DialogContent
      data-testid="save-thesis-dialog"
      class="flex max-h-[88vh] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden rounded-[12px] border border-border/70 bg-background p-0 shadow-2xl sm:max-w-[660px] sm:rounded-[12px]"
    >
      <DialogHeader class="space-y-1 border-b border-border/50 px-6 pb-4 pt-5">
        <DialogTitle class="text-[15px] font-semibold tracking-tight text-foreground">
          沉淀投资逻辑卡
        </DialogTitle>
        <DialogDescription class="text-xs leading-relaxed text-muted-foreground">
          保存当前研判的核心逻辑、关键假设与失效红线，便于后续持续跟踪与复盘。
        </DialogDescription>
      </DialogHeader>

      <form
        class="flex min-h-0 flex-1 flex-col"
        @submit.prevent="handleSubmit"
      >
        <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <Alert
            v-if="displayedError"
            variant="destructive"
            data-testid="save-thesis-error"
            :description="displayedError"
            class="rounded-[8px] py-3"
          />

          <!-- 标的元数据与基准价（单层紧凑 12 列网格，像素级对齐） -->
          <div class="space-y-2">
            <div class="grid grid-cols-12 gap-x-3 gap-y-3">
              <div class="col-span-5 space-y-1.5 sm:col-span-3">
                <div class="flex h-5 items-center justify-between">
                  <label
                    for="thesis-symbol"
                    class="text-[11px] font-medium text-muted-foreground"
                  >
                    标的代码 <span class="text-destructive">*</span>
                  </label>
                </div>
                <Input
                  id="thesis-symbol"
                  v-model="symbol"
                  data-testid="save-thesis-symbol-input"
                  placeholder="AAPL / 0700.HK"
                  autocomplete="off"
                  class="h-9 rounded-[8px] border-border/80 bg-background/80 px-3 font-mono text-[13px] font-medium uppercase shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
                  :disabled="saving"
                />
              </div>

              <div class="col-span-7 space-y-1.5 sm:col-span-4">
                <div class="flex h-5 items-center justify-between gap-2">
                  <label
                    for="thesis-name"
                    class="truncate text-[11px] font-medium text-muted-foreground"
                  >
                    标的名称
                  </label>
                  <span
                    v-if="name.length >= NAME_COUNTER_THRESHOLD"
                    class="shrink-0 text-[10px] tabular-nums text-muted-foreground/80"
                  >
                    {{ name.length }}/{{ MAX_NAME_LENGTH }}
                  </span>
                </div>
                <Input
                  id="thesis-name"
                  v-model="name"
                  data-testid="save-thesis-name-input"
                  placeholder="Apple Inc."
                  :maxlength="MAX_NAME_LENGTH"
                  class="h-9 rounded-[8px] border-border/80 bg-background/80 px-3 text-[13px] shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
                  :disabled="saving"
                />
              </div>

              <div class="col-span-7 space-y-1.5 sm:col-span-3">
                <div class="flex h-5 items-center justify-between">
                  <label
                    for="thesis-baseline-price"
                    class="text-[11px] font-medium text-muted-foreground"
                  >
                    研判基准价
                  </label>
                </div>
                <Input
                  id="thesis-baseline-price"
                  v-model="baselinePriceText"
                  data-testid="save-thesis-baseline-price-input"
                  type="text"
                  inputmode="decimal"
                  placeholder="185.50"
                  class="h-9 rounded-[8px] border-border/80 bg-background/80 px-3 font-mono text-[13px] tabular-nums shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
                  :disabled="saving"
                />
              </div>

              <div class="col-span-5 space-y-1.5 sm:col-span-2">
                <div class="flex h-5 items-center justify-between">
                  <label
                    for="thesis-baseline-currency"
                    class="text-[11px] font-medium text-muted-foreground"
                  >
                    基准币种
                  </label>
                </div>
                <Input
                  id="thesis-baseline-currency"
                  v-model="baselineCurrency"
                  data-testid="save-thesis-baseline-currency-input"
                  list="thesis-currency-list"
                  placeholder="USD"
                  class="h-9 rounded-[8px] border-border/80 bg-background/80 px-2.5 font-mono text-[13px] uppercase shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
                  :disabled="saving"
                />
                <datalist id="thesis-currency-list">
                  <option
                    v-for="currency in CURRENCY_SUGGESTIONS"
                    :key="currency"
                    :value="currency"
                  />
                </datalist>
              </div>
            </div>

            <p
              data-testid="save-thesis-baseline-hint"
              class="text-[11px] leading-snug"
              :class="
                baselinePairHint.tone === 'warning'
                  ? 'font-medium text-destructive'
                  : 'text-muted-foreground/80'
              "
            >
              {{ baselinePairHint.text }}
            </p>
          </div>

          <!-- 投资评级（Segmented Control） -->
          <div class="space-y-1.5">
            <div class="flex h-5 items-center">
              <span class="text-[11px] font-medium text-muted-foreground">投资评级</span>
            </div>
            <div
              class="grid grid-cols-4 gap-1 rounded-[8px] border border-border/50 bg-muted/60 p-1"
              role="radiogroup"
              aria-label="投资评级"
            >
              <button
                v-for="option in RATING_OPTIONS"
                :key="option.value"
                type="button"
                role="radio"
                :aria-checked="rating === option.value"
                :data-testid="`save-thesis-rating-${option.value}`"
                :disabled="saving"
                class="inline-flex items-center justify-center gap-1.5 rounded-[6px] py-1.5 text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                :class="
                  rating === option.value
                    ? 'bg-background text-foreground shadow-sm ring-1 ring-border/70'
                    : 'text-muted-foreground hover:text-foreground'
                "
                @click="rating = option.value"
              >
                <span
                  class="size-1.5 shrink-0 rounded-full transition-opacity"
                  :class="[
                    option.dotClass,
                    rating === option.value ? 'opacity-100' : 'opacity-45',
                  ]"
                  aria-hidden="true"
                />
                {{ option.label }}
              </button>
            </div>
          </div>

          <!-- 核心逻辑 -->
          <div class="space-y-1.5 border-t border-border/50 pt-5">
            <div class="flex h-5 items-center justify-between">
              <label for="thesis-core-claim" class="text-xs font-medium text-foreground">
                核心逻辑 <span class="text-destructive">*</span>
              </label>
              <span
                data-testid="save-thesis-core-claim-count"
                class="text-[11px] tabular-nums"
                :class="
                  coreClaim.length > MAX_CORE_CLAIM_LENGTH
                    ? 'font-medium text-destructive'
                    : 'text-muted-foreground/80'
                "
              >
                {{ coreClaim.length }} / {{ MAX_CORE_CLAIM_LENGTH }}
              </span>
            </div>
            <Textarea
              id="thesis-core-claim"
              v-model="coreClaim"
              data-testid="save-thesis-core-claim-input"
              :maxlength="MAX_CORE_CLAIM_LENGTH"
              rows="4"
              placeholder="概括本次研判最核心的投资论点与驱动因素..."
              class="min-h-[108px] resize-y rounded-[8px] border-border/80 bg-background/80 px-3.5 py-2.5 text-[13.5px] leading-relaxed shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
              :disabled="saving"
            />
          </div>

          <!-- 支撑假设 -->
          <div class="space-y-2.5 border-t border-border/50 pt-5">
            <div class="flex items-center justify-between">
              <div class="flex items-baseline gap-1.5">
                <span class="text-xs font-medium text-foreground">支撑假设</span>
                <span class="font-mono text-[11px] tabular-nums text-muted-foreground/80">
                  {{ assumptions.length }}/{{ MAX_LIST_ITEMS }}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-7 gap-1 rounded-[6px] px-2 text-xs font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                data-testid="save-thesis-add-assumption-btn"
                :disabled="saving || assumptions.length >= MAX_LIST_ITEMS"
                @click="addAssumption"
              >
                <Plus class="size-3.5" />
                添加假设
              </Button>
            </div>

            <p
              v-if="assumptions.length === 0"
              class="rounded-[8px] border border-dashed border-border/60 bg-muted/15 px-3.5 py-2.5 text-xs text-muted-foreground"
            >
              暂无支撑假设，可点击「添加假设」补充需要持续跟踪的关键前提。
            </p>

            <div v-else class="space-y-2">
              <div
                v-for="(item, index) in assumptions"
                :key="item.id"
                class="group flex items-start gap-2.5"
              >
                <span
                  class="mt-2.5 w-5 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-muted-foreground/65"
                >
                  {{ String(index + 1).padStart(2, "0") }}
                </span>
                <div class="relative min-w-0 flex-1">
                  <Textarea
                    v-model="item.text"
                    rows="2"
                    :data-testid="`save-thesis-assumption-input-${index}`"
                    :maxlength="MAX_ITEM_TEXT_LENGTH"
                    placeholder="输入可验证的关键假设（最多 300 字）"
                    class="min-h-[54px] resize-none rounded-[8px] border-border/80 bg-background/80 px-3 py-2 text-[13px] leading-relaxed shadow-none placeholder:text-muted-foreground/55 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0"
                    :disabled="saving"
                  />
                  <span
                    v-if="item.text.length >= ITEM_COUNTER_THRESHOLD"
                    class="pointer-events-none absolute bottom-1.5 right-2.5 rounded bg-background/90 px-1 text-[10px] tabular-nums text-muted-foreground"
                  >
                    {{ item.text.length }}/{{ MAX_ITEM_TEXT_LENGTH }}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="mt-1 size-7 shrink-0 rounded-[6px] text-muted-foreground opacity-35 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                  :data-testid="`save-thesis-remove-assumption-${index}`"
                  :aria-label="`删除第 ${index + 1} 条假设`"
                  :disabled="saving"
                  @click="removeAssumption(index)"
                >
                  <Trash2 class="size-3.5" />
                </Button>
              </div>
            </div>
          </div>

          <!-- 失效红线 -->
          <div class="space-y-2.5 border-t border-border/50 pt-5">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-1.5">
                <span class="size-1.5 rounded-full bg-rose-500/80" aria-hidden="true" />
                <span class="text-xs font-medium text-foreground">失效红线</span>
                <span class="font-mono text-[11px] tabular-nums text-muted-foreground/80">
                  {{ killCriteria.length }}/{{ MAX_LIST_ITEMS }}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-7 gap-1 rounded-[6px] px-2 text-xs font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                data-testid="save-thesis-add-kill-btn"
                :disabled="saving || killCriteria.length >= MAX_LIST_ITEMS"
                @click="addKillCriterion"
              >
                <Plus class="size-3.5" />
                添加红线
              </Button>
            </div>

            <p
              v-if="killCriteria.length === 0"
              class="rounded-[8px] border border-dashed border-border/60 bg-muted/15 px-3.5 py-2.5 text-xs text-muted-foreground"
            >
              暂无失效红线，建议明确触发止损或推翻逻辑的客观条件。
            </p>

            <div v-else class="space-y-2">
              <div
                v-for="(item, index) in killCriteria"
                :key="item.key"
                class="group flex items-start gap-2.5"
              >
                <span
                  class="mt-2.5 w-5 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-rose-500/75"
                >
                  {{ String(index + 1).padStart(2, "0") }}
                </span>
                <div class="relative min-w-0 flex-1">
                  <Textarea
                    v-model="item.text"
                    rows="2"
                    :data-testid="`save-thesis-kill-input-${index}`"
                    :maxlength="MAX_ITEM_TEXT_LENGTH"
                    placeholder="例如：核心业务营收连续两季同比下滑（最多 300 字）"
                    class="min-h-[54px] resize-none rounded-[8px] border-border/80 border-l-2 border-l-rose-500/40 bg-background/80 px-3 py-2 text-[13px] leading-relaxed shadow-none placeholder:text-muted-foreground/55 focus-visible:border-rose-500/50 focus-visible:ring-2 focus-visible:ring-rose-500/15 focus-visible:ring-offset-0"
                    :disabled="saving"
                  />
                  <span
                    v-if="item.text.length >= ITEM_COUNTER_THRESHOLD"
                    class="pointer-events-none absolute bottom-1.5 right-2.5 rounded bg-background/90 px-1 text-[10px] tabular-nums text-muted-foreground"
                  >
                    {{ item.text.length }}/{{ MAX_ITEM_TEXT_LENGTH }}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="mt-1 size-7 shrink-0 rounded-[6px] text-muted-foreground opacity-35 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                  :data-testid="`save-thesis-remove-kill-${index}`"
                  :aria-label="`删除第 ${index + 1} 条失效红线`"
                  :disabled="saving"
                  @click="removeKillCriterion(index)"
                >
                  <Trash2 class="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter
          class="flex flex-col gap-3 border-t border-border/60 bg-muted/20 px-6 py-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div class="flex items-center">
            <span
              v-if="alreadyInWatchlist"
              data-testid="save-thesis-already-in-watchlist"
              class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <BookmarkCheck class="size-3.5 text-primary" />
              已在自选观察中
            </span>
            <label
              v-else
              class="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-foreground"
            >
              <input
                v-model="addToWatchlist"
                type="checkbox"
                data-testid="save-thesis-watchlist-checkbox"
                class="size-3.5 rounded-[4px] border-input accent-primary"
                :disabled="saving"
              />
              同步加入自选观察
            </label>
          </div>

          <div class="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-8 rounded-[8px] border-border/80 px-3.5 text-xs font-medium"
              data-testid="save-thesis-cancel-btn"
              :disabled="saving"
              @click="handleOpenChange(false)"
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              class="h-8 rounded-[8px] px-4 text-xs font-medium shadow-sm"
              data-testid="save-thesis-submit-btn"
              :disabled="saving"
            >
              {{ saving ? "保存中..." : "保存逻辑卡" }}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
