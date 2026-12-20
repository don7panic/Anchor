<script setup lang="ts">
import Button from "@/components/ui/Button.vue";
import type { WatchlistItem } from "@/composables/useWatchlist";
import { formatDateTime, formatPercent, formatPrice } from "@/utils/format";
import { Plus, RefreshCw, X } from "lucide-vue-next";

defineProps<{ items: readonly WatchlistItem[]; testIdPrefix?: string }>();
const emit = defineEmits<{
  add: [];
  remove: [symbol: string];
  research: [symbol: string];
  refresh: [];
}>();
</script>

<template>
  <section class="border-b px-3 py-3" aria-label="自选股">
    <div class="mb-1 flex items-center justify-between px-1.5">
      <h2 class="text-xs font-semibold text-muted-foreground">自选股</h2>
      <div class="flex items-center gap-0.5">
        <Button size="icon" variant="ghost" class="size-7" :disabled="!items.length" aria-label="刷新自选行情" title="刷新自选行情" @click="emit('refresh')"><RefreshCw class="size-3.5" /></Button>
        <Button size="icon" variant="ghost" class="size-7" :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-add'" aria-label="添加自选标的" title="添加自选标的" @click="emit('add')"><Plus class="size-4" /></Button>
      </div>
    </div>
    <p v-if="!items.length" class="px-2 py-2 text-xs leading-relaxed text-muted-foreground">暂无自选标的。添加关注的股票或指数。</p>
    <ul v-else class="max-h-56 space-y-1 overflow-y-auto" :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist'">
      <li v-for="item in items" :key="item.symbol" class="group flex items-start gap-1 rounded-md hover:bg-accent/70">
        <button type="button" class="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" :data-testid="(testIdPrefix ? testIdPrefix + '-' : '') + 'watchlist-symbol-' + item.symbol" :title="'研究 ' + item.symbol" @click="emit('research', item.symbol)">
          <div class="flex items-baseline justify-between gap-1.5">
            <span class="truncate text-xs font-semibold">{{ item.symbol }}</span>
            <span v-if="item.quote" class="shrink-0 text-xs font-medium tabular-nums">{{ formatPrice(item.quote.price, item.quote.currency) }}</span>
            <span v-else class="shrink-0 text-xs text-muted-foreground">{{ item.loading ? '查询中…' : '暂无报价' }}</span>
          </div>
          <div v-if="item.quote" class="mt-0.5 text-[10px] text-muted-foreground">
            <div class="flex justify-between gap-1"><span :title="item.frozenSource ? '历史研究 ' + item.frozenSource.sessionId + ' · ' + item.frozenSource.evidenceId : undefined">{{ item.source === 'frozen' ? '冻结报价' : '市场报价' }}</span><span class="shrink-0 tabular-nums" :class="(item.quote.changePercent ?? 0) > 0 ? 'text-bull' : (item.quote.changePercent ?? 0) < 0 ? 'text-bear' : 'text-muted-foreground'">{{ formatPercent(item.quote.changePercent) }}</span></div>
            <span class="block" :title="'报价截止 ' + formatDateTime(item.quote.asOf)">截止 {{ formatDateTime(item.quote.asOf, 'YY/MM/DD HH:mm') }}</span>
          </div>
          <span v-else class="mt-0.5 block text-[10px] text-muted-foreground">— · —</span>
        </button>
        <Button size="icon" variant="ghost" class="mt-1 size-6 shrink-0 text-muted-foreground hover:text-destructive" :aria-label="'移除 ' + item.symbol + ' 自选'" :title="'移除 ' + item.symbol + ' 自选'" @click="emit('remove', item.symbol)"><X class="size-3" /></Button>
      </li>
    </ul>
  </section>
</template>
