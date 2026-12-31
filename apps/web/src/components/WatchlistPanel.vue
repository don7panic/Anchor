<script setup lang="ts">
import Button from "@/components/ui/Button.vue";
import type { WatchlistItem } from "@/composables/useWatchlist";
import { formatDateTime, formatPercent, formatPrice } from "@/utils/format";
import { ChevronDown, Plus, RefreshCw, Sparkles, X } from "lucide-vue-next";
import { computed, ref } from "vue";

const props = defineProps<{ items: readonly WatchlistItem[]; testIdPrefix?: string }>();
const emit = defineEmits<{
  add: [];
  remove: [symbol: string];
  research: [symbol: string];
  newResearch: [symbol: string];
  refresh: [];
}>();

const COLLAPSED_LIMIT = 5;
const expanded = ref(false);
const visibleItems = computed(() =>
  expanded.value || props.items.length <= COLLAPSED_LIMIT
    ? props.items
    : props.items.slice(0, COLLAPSED_LIMIT),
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
          v-for="item in visibleItems"
          :key="item.symbol"
          class="group relative flex items-center overflow-hidden rounded-xl transition-colors hover:bg-accent/45"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-symbol-' + item.symbol"
            :title="
              item.quote
                ? `${item.symbol} · ${item.source === 'frozen' ? '冻结报价' : '市场报价'} · 截止 ${formatDateTime(item.quote.asOf)}`
                : '研究 ' + item.symbol
            "
            @click="emit('research', item.symbol)"
          >
            <div class="min-w-0 flex-1">
              <span class="block truncate font-mono text-xs font-semibold text-foreground">{{ item.symbol }}</span>
              <span v-if="item.quote" class="block truncate text-[10px] text-muted-foreground">
                {{ item.source === 'frozen' ? '冻结报价' : '市场报价' }} · {{ formatDateTime(item.quote.asOf, 'MM/DD') }}
              </span>
            </div>
            <div v-if="item.quote" class="shrink-0 text-right tabular-nums">
              <span class="block text-xs font-medium text-foreground">{{ formatPrice(item.quote.price, item.quote.currency) }}</span>
              <span
                title="当日涨跌幅"
                class="block text-[10px] font-medium"
                :class="(item.quote.changePercent ?? 0) > 0 ? 'text-bull' : (item.quote.changePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'"
              >
                {{ formatPercent(item.quote.changePercent) }}
              </span>
            </div>
            <span v-else class="shrink-0 text-[11px] text-muted-foreground">
              {{ item.loading ? '查询中…' : '暂无报价' }}
            </span>
          </button>

          <div
            class="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-xl bg-gradient-to-l from-accent via-accent/95 to-transparent pl-7 pr-1.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
          >
            <Button
              size="icon"
              variant="ghost"
              class="size-6 bg-muted/90 text-muted-foreground hover:bg-background hover:text-primary"
              :aria-label="'新建 ' + item.symbol + ' 研究'"
              :title="'发起 ' + item.symbol + ' 新研究'"
              @click="emit('newResearch', item.symbol)"
            >
              <Sparkles class="size-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              class="size-6 bg-muted/90 text-muted-foreground hover:bg-background hover:text-destructive"
              :aria-label="'移除 ' + item.symbol + ' 自选'"
              :title="'移除 ' + item.symbol + ' 自选'"
              @click="emit('remove', item.symbol)"
            >
              <X class="size-3" />
            </Button>
          </div>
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
