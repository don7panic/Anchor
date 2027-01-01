<script setup lang="ts">
import Button from "@/components/ui/Button.vue";
import type { WatchlistItem } from "@/composables/useWatchlist";
import { formatDateTime, formatPercent, formatPrice } from "@/utils/format";
import { computeThesisPerformance } from "@/utils/thesis-metrics";
import type { ThesisRating, ThesisRecord } from "@anchor/shared";
import { ChevronDown, Plus, RefreshCw, Sparkles, X } from "lucide-vue-next";
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    items: readonly WatchlistItem[];
    testIdPrefix?: string;
    activeThesesBySymbol?: Record<string, ThesisRecord>;
  }>(),
  {
    testIdPrefix: "",
    activeThesesBySymbol: () => ({}),
  },
);
const emit = defineEmits<{
  add: [];
  remove: [symbol: string];
  research: [symbol: string];
  newResearch: [symbol: string];
  openThesis: [thesisId: string];
  refresh: [];
}>();

const RATING_SHORT_LABELS: Record<ThesisRating, string> = {
  buy: "买",
  hold: "持",
  neutral: "中",
  avoid: "避",
};

function ratingBadgeClass(rating: ThesisRating): string {
  switch (rating) {
    case "buy":
      return "text-bull";
    case "avoid":
      return "text-bear";
    case "hold":
      return "text-primary";
    default:
      return "text-muted-foreground";
  }
}

const COLLAPSED_LIMIT = 5;
const expanded = ref(false);
const visibleItems = computed(() =>
  expanded.value || props.items.length <= COLLAPSED_LIMIT
    ? props.items
    : props.items.slice(0, COLLAPSED_LIMIT),
);
const visibleRows = computed(() =>
  visibleItems.value.map((item) => {
    const thesis = props.activeThesesBySymbol[item.symbol] ?? null;
    return {
      item,
      thesis,
      performance: thesis ? computeThesisPerformance(thesis, item.quote) : null,
    };
  }),
);
const hiddenCount = computed(() => Math.max(0, props.items.length - visibleItems.value.length));
</script>

<template>
  <section class="border-b border-border/60 px-3 py-2.5" aria-label="自选股">
    <div class="mb-1 flex items-center justify-between px-1.5">
      <h2 class="text-[11px] font-semibold tracking-wide text-muted-foreground">自选观察</h2>
      <div class="flex items-center gap-0.5">
        <Button
          size="icon"
          variant="ghost"
          class="size-6 text-muted-foreground hover:text-foreground"
          :disabled="!items.length"
          aria-label="刷新自选行情"
          title="刷新自选行情"
          @click="emit('refresh')"
        >
          <RefreshCw class="size-3" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          class="size-6 text-muted-foreground hover:text-foreground"
          :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-add'"
          aria-label="添加自选标的"
          title="添加自选标的"
          @click="emit('add')"
        >
          <Plus class="size-3.5" />
        </Button>
      </div>
    </div>

    <p v-if="!items.length" class="px-1.5 py-1.5 text-[11px] text-muted-foreground">
      暂无自选标的，点击 + 添加关注股票。
    </p>

    <div v-else>
      <ul
        class="space-y-0.5"
        :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist'"
      >
        <li
          v-for="row in visibleRows"
          :key="row.item.symbol"
          class="flex flex-col rounded-xl"
        >
          <div class="group relative flex items-center overflow-hidden rounded-xl transition-colors hover:bg-accent/45">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-symbol-' + row.item.symbol"
              :title="
                row.item.quote
                  ? `${row.item.symbol} · ${row.item.source === 'frozen' ? '冻结报价' : '市场报价'} · 截止 ${formatDateTime(row.item.quote.asOf)}`
                  : '研究 ' + row.item.symbol
              "
              @click="emit('research', row.item.symbol)"
            >
              <div class="min-w-0 flex-1">
                <span class="block truncate font-mono text-xs font-semibold text-foreground">{{ row.item.symbol }}</span>
                <span v-if="row.item.quote" class="block truncate text-[10px] text-muted-foreground">
                  {{ row.item.source === 'frozen' ? '冻结报价' : '市场报价' }} · {{ formatDateTime(row.item.quote.asOf, 'MM/DD') }}
                </span>
              </div>
              <div v-if="row.item.quote" class="shrink-0 text-right tabular-nums">
                <span class="block text-xs font-medium text-foreground">{{ formatPrice(row.item.quote.price, row.item.quote.currency) }}</span>
                <span
                  title="当日涨跌幅"
                  class="block text-[10px] font-medium"
                  :class="(row.item.quote.changePercent ?? 0) > 0 ? 'text-bull' : (row.item.quote.changePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'"
                >
                  {{ formatPercent(row.item.quote.changePercent) }}
                </span>
              </div>
              <span v-else class="shrink-0 text-[11px] text-muted-foreground">
                {{ row.item.loading ? '查询中…' : '暂无报价' }}
              </span>
            </button>

            <div
              class="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-xl bg-gradient-to-l from-accent via-accent/95 to-transparent pl-7 pr-1.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
            >
              <Button
                size="icon"
                variant="ghost"
                class="size-6 bg-muted/90 text-muted-foreground hover:bg-background hover:text-primary"
                :aria-label="'新建 ' + row.item.symbol + ' 研究'"
                :title="'发起 ' + row.item.symbol + ' 新研究'"
                @click="emit('newResearch', row.item.symbol)"
              >
                <Sparkles class="size-3" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                class="size-6 bg-muted/90 text-muted-foreground hover:bg-background hover:text-destructive"
                :aria-label="'移除 ' + row.item.symbol + ' 自选'"
                :title="'移除 ' + row.item.symbol + ' 自选'"
                @click="emit('remove', row.item.symbol)"
              >
                <X class="size-3" />
              </Button>
            </div>
          </div>

          <button
            v-if="row.thesis"
            type="button"
            class="mx-2 mb-1.5 flex items-center justify-between gap-1.5 rounded-lg border border-border/60 bg-muted/35 px-2 py-0.5 text-left text-[10px] transition-colors hover:border-primary/30 hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-thesis-pill-' + row.item.symbol"
            :title="'查看 ' + row.item.symbol + ' 投研逻辑卡'"
            @click="emit('openThesis', row.thesis.id)"
          >
            <span class="flex min-w-0 items-center gap-1">
              <span
                class="inline-flex shrink-0 items-center rounded border border-border/70 bg-background/80 px-1 py-0 font-semibold leading-tight"
                :class="ratingBadgeClass(row.thesis.rating)"
              >
                {{ RATING_SHORT_LABELS[row.thesis.rating] }}
              </span>
              <span class="truncate text-muted-foreground">逻辑卡</span>
            </span>
            <span
              v-if="row.performance?.available"
              title="研判至今涨跌幅"
              class="shrink-0 font-medium tabular-nums"
              :class="(row.performance.returnPct ?? 0) > 0 ? 'text-bull' : (row.performance.returnPct ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'"
            >
              {{ formatPercent(row.performance.returnPct) }}
            </span>
          </button>
        </li>
      </ul>

      <button
        v-if="items.length > COLLAPSED_LIMIT"
        type="button"
        class="mt-1 flex w-full items-center justify-center gap-1 rounded-md py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        @click="expanded = !expanded"
      >
        <ChevronDown class="size-3 transition-transform" :class="expanded ? 'rotate-180' : ''" />
        <span>{{ expanded ? '收起自选列表' : `展开其余 ${hiddenCount} 只` }}</span>
      </button>
    </div>
  </section>
</template>
