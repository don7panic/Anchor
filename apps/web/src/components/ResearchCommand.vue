<script setup lang="ts">
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { normalizeSymbol } from "@/composables/useWatchlist";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatDateTime } from "@/utils/format";
import { hasNonAscii, matchSymbolAliases } from "@/utils/symbol-aliases";
import {
  type MarketSearchResponse,
  type MarketSearchResult,
  type ResearchSession,
  marketSearchQuerySchema,
} from "@anchor/shared";
import { ChartNoAxesCombined, History, Plus, Search } from "lucide-vue-next";
import { ListboxFilter } from "reka-ui";
import { computed, ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  mode: "research" | "watchlist";
  sessions: readonly ResearchSession[];
  knownSymbols: readonly MarketSearchResult[];
  watched: readonly string[];
  searchMarket: (query: string, signal?: AbortSignal) => Promise<MarketSearchResponse>;
}>();
const emit = defineEmits<{
  "update:open": [open: boolean];
  selectSymbol: [symbol: string];
  selectSession: [id: string];
  addSymbol: [symbol: string];
}>();

const query = ref("");
const results = ref<MarketSearchResult[]>([]);
const status = ref<"idle" | "loading" | "ready" | "error">("idle");
const term = computed(() => query.value.trim().toLocaleLowerCase());
const symbolInput = computed(() => normalizeSymbol(query.value));
const localSymbols = computed(() => {
  const symbols = new Map(props.knownSymbols.map((item) => [item.symbol, item]));
  for (const session of props.sessions) {
    const symbol = normalizeSymbol(session.ticker ?? "");
    if (symbol && !symbols.has(symbol)) symbols.set(symbol, { symbol });
  }
  const filteredKnown = [...symbols.values()].filter((item) =>
    [item.symbol, item.name, item.exchange].join(" ").toLocaleLowerCase().includes(term.value),
  );
  if (!term.value) return filteredKnown;
  if (!hasNonAscii(query.value) && status.value === "loading") return filteredKnown;
  const merged = new Map(filteredKnown.map((item) => [item.symbol, item]));
  for (const alias of matchSymbolAliases(query.value)) {
    if (!merged.has(alias.symbol)) merged.set(alias.symbol, alias);
  }
  return [...merged.values()];
});
const displayedSymbols = computed(() => {
  const symbols = new Map(results.value.map((item) => [item.symbol, item]));
  for (const item of localSymbols.value)
    if (!symbols.has(item.symbol)) symbols.set(item.symbol, item);
  return [...symbols.values()].slice(0, 12);
});
const history = computed(() =>
  props.mode === "research"
    ? [...props.sessions]
        .filter((item) =>
          [item.title, item.ticker].join(" ").toLocaleLowerCase().includes(term.value),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 12)
    : [],
);
const manualSymbol = computed(() =>
  symbolInput.value && !displayedSymbols.value.some((item) => item.symbol === symbolInput.value)
    ? symbolInput.value
    : null,
);

watch(
  () => props.open,
  (open) => {
    if (!open) query.value = "";
  },
);
watch(
  [query, () => props.open],
  ([value, isOpen], _previous, onCleanup) => {
    results.value = [];
    status.value = "idle";
    const parsed = marketSearchQuerySchema.safeParse(value.trim());
    if (!isOpen || !parsed.success) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && props.open && query.value === value;
    status.value = "loading";
    const timer = setTimeout(async () => {
      try {
        const response = await props.searchMarket(parsed.data, controller.signal);
        if (isCurrent()) {
          results.value = response.results;
          status.value = "ready";
        }
      } catch {
        if (isCurrent()) status.value = "error";
      }
    }, 250);
    onCleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  },
  { flush: "sync" },
);

function selectSymbol(symbol: string) {
  emit("update:open", false);
  if (props.mode === "watchlist") emit("addSymbol", symbol);
  else emit("selectSymbol", symbol);
}
function selectSession(id: string) {
  emit("update:open", false);
  emit("selectSession", id);
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="w-[calc(100%-1.5rem)] max-w-xl gap-0 overflow-hidden rounded-xl p-0 shadow-xl">
      <DialogTitle class="px-5 pb-2 pt-5 text-base">{{ mode === 'watchlist' ? '添加自选标的' : '搜索标的与历史研究' }}</DialogTitle>
      <DialogDescription class="sr-only">输入标的代码、名称或历史研究标题，使用方向键选择。</DialogDescription>
      <Command>
        <div class="flex items-center gap-2 border-b px-5">
          <Search class="size-4 text-muted-foreground" />
          <ListboxFilter
            v-model="query" auto-focus data-testid="command-search-input"
            aria-label="搜索标的或历史研究" :placeholder="mode === 'watchlist' ? '搜索公司名称或标的代码' : '搜索代码、公司名称或研究主题'"
            class="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <CommandList class="max-h-[min(55dvh,420px)] p-2" data-testid="command-results">
          <CommandGroup v-if="displayedSymbols.length || manualSymbol" :heading="term ? '标的' : '已知标的'">
            <CommandItem v-for="item in displayedSymbols" :key="item.symbol" :value="'symbol:' + item.symbol"
              :disabled="mode === 'watchlist' && watched.includes(item.symbol)" :data-testid="'command-symbol-' + item.symbol"
              class="cursor-pointer gap-3 px-3 py-2.5" @select="selectSymbol(item.symbol)">
              <ChartNoAxesCombined class="size-4 text-muted-foreground" />
              <div class="min-w-0 flex-1"><p class="truncate font-semibold">{{ item.symbol }}</p><p v-if="item.name || item.exchange" class="truncate text-xs text-muted-foreground">{{ sanitizeDisplayText([item.name, item.exchange].filter(Boolean).join(' · ')) }}</p></div>
              <span v-if="mode === 'watchlist' && watched.includes(item.symbol)" class="shrink-0 text-xs text-muted-foreground">已添加</span>
              <span v-else class="shrink-0 text-xs text-muted-foreground">{{ mode === 'watchlist' ? '添加' : '研究' }}</span>
            </CommandItem>
            <CommandItem v-if="manualSymbol" :value="'manual:' + manualSymbol" :data-testid="'command-manual-' + manualSymbol" class="cursor-pointer gap-3 px-3 py-2.5" @select="selectSymbol(manualSymbol)">
              <Plus class="size-4 text-muted-foreground" /><div class="min-w-0 flex-1"><p class="truncate">使用代码 {{ manualSymbol }}</p><p class="truncate text-xs text-muted-foreground">尚未核实报价</p></div>
            </CommandItem>
          </CommandGroup>
          <p v-if="status === 'loading'" role="status" class="px-3 py-2 text-xs text-muted-foreground">正在查询标的…</p>
          <p v-else-if="status === 'error' && !displayedSymbols.length" role="status" class="px-3 py-2 text-xs text-muted-foreground">标的搜索暂不可用，可使用已知标的或输入代码。</p>
          <p v-else-if="status === 'ready' && !results.length && !displayedSymbols.length" class="px-3 py-2 text-xs text-muted-foreground">{{ hasNonAscii(query) ? '未找到匹配的中文简称，可直接输入美港股代码（如 NVDA、0700.HK）。' : '未找到匹配的市场标的。' }}</p>
          <CommandGroup v-if="history.length" heading="历史研究">
            <CommandItem v-for="item in history" :key="item.id" :value="'history:' + item.id" :data-testid="'command-session-' + item.id" class="cursor-pointer gap-3 px-3 py-2.5" @select="selectSession(item.id)">
              <History class="size-4 text-muted-foreground" /><div class="min-w-0 flex-1"><p class="truncate font-medium">{{ sanitizeDisplayText(item.title) }}</p><p class="truncate text-xs text-muted-foreground">{{ item.ticker ? sanitizeDisplayText(item.ticker) + ' · ' : '' }}{{ formatDateTime(item.updatedAt, 'MM/DD HH:mm') }}</p></div>
            </CommandItem>
          </CommandGroup>
          <p v-if="!displayedSymbols.length && !manualSymbol && !history.length && status === 'idle'" class="px-4 py-6 text-center text-sm text-muted-foreground">输入标的代码或名称{{ mode === 'research' ? '，也可搜索历史研究' : '' }}。</p>
        </CommandList>
        <div class="flex gap-3 border-t px-5 py-2.5 text-xs text-muted-foreground"><span>↑ ↓ 选择</span><span>↵ 确认</span><span class="ml-auto">Esc 关闭</span></div>
      </Command>
    </DialogContent>
  </Dialog>
</template>
