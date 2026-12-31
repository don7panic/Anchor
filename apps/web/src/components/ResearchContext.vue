<script setup lang="ts">
import type { MarketGroup } from "@/utils/adapters/research-report";
import { formatNumber, formatPercent } from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { Briefcase, ListTree, PanelRightClose, PanelRightOpen, Pin, PinOff } from "lucide-vue-next";
import { computed, ref } from "vue";

export interface TocItem {
  id: string;
  label: string;
  level: number;
  selector?: string;
}

export interface PositionHighlight {
  symbol: string;
  quantity: number;
  costPrice: number | null;
  marketValue: number | null;
  currency: string;
  pnlPct: number | null;
  weightPct: number | null;
}

defineProps<{
  toc?: readonly TocItem[] | undefined;
  activeTocId?: string | null | undefined;
  markets?: readonly MarketGroup[] | undefined;
  singleSymbol?: boolean | undefined;
  requestedTicker?: string | undefined;
  sources?: readonly CitationSource[] | undefined;
  position?: PositionHighlight | null | undefined;
  inline?: boolean | undefined;
  sheet?: boolean | undefined;
}>();

const emit = defineEmits<{
  jump: [item: TocItem];
  selectCitation: [source: CitationSource];
}>();

const hovered = ref(false);
const pinned = ref(false);
const inlineCollapsed = ref(false);
const isExpanded = computed(() => hovered.value || pinned.value);

function togglePinned(): void {
  pinned.value = !pinned.value;
  if (!pinned.value) {
    hovered.value = false;
  }
}

function handleJump(item: TocItem): void {
  emit("jump", item);
  if (!pinned.value) {
    hovered.value = false;
  }
}
</script>
<template>
  <!-- Wide-screen (>= 1280px) in-flow push column: never overlaps content, citations, or toolbar -->
  <aside
    v-if="inline && ((toc && toc.length > 0) || position)"
    data-testid="research-context-inline"
    class="hidden shrink-0 flex-col border-l border-border/55 bg-background/70 transition-[width] transition-mercury xl:flex print:hidden"
    :class="inlineCollapsed ? 'w-11 items-center py-3' : 'w-60'"
  >
    <template v-if="inlineCollapsed">
      <button
        type="button"
        data-testid="inline-toc-expand"
        aria-label="展开目录大纲"
        title="展开目录大纲"
        class="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        @click="inlineCollapsed = false"
      >
        <PanelRightOpen class="h-4 w-4" />
      </button>
    </template>

    <template v-else>
      <div class="flex h-11 shrink-0 items-center justify-between border-b border-border/50 px-3.5">
        <span class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <ListTree class="h-3.5 w-3.5 text-primary/80" />
          <span>目录大纲</span>
        </span>
        <button
          type="button"
          data-testid="inline-toc-collapse"
          aria-label="收起目录大纲"
          title="收起目录大纲"
          class="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="inlineCollapsed = true"
        >
          <PanelRightClose class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <section
          v-if="position"
          data-testid="rail-position-card"
          class="rounded-lg border border-primary/20 bg-primary/[0.04] p-2.5 text-xs"
        >
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-primary">
              <Briefcase class="h-3 w-3" />
              我的持仓
            </span>
            <span v-if="position.weightPct !== null" class="font-mono text-[10px] text-muted-foreground tabular-nums">
              {{ position.weightPct.toFixed(1) }}%
            </span>
          </div>
          <div class="mt-1.5 flex items-baseline justify-between font-mono text-[11px] tabular-nums">
            <span class="font-semibold text-foreground">{{ formatNumber(position.quantity, 4) }} 股</span>
            <span
              v-if="position.pnlPct !== null"
              title="持仓累计盈亏率"
              class="font-semibold"
              :class="position.pnlPct > 0 ? 'text-bull' : position.pnlPct < 0 ? 'text-bear' : 'text-muted-foreground'"
            >
              持仓盈亏 {{ formatPercent(position.pnlPct) }}
            </span>
          </div>
        </section>

        <nav v-if="toc && toc.length > 0" data-testid="report-toc-inline" aria-label="研报目录大纲">
          <ul class="space-y-0.5 text-xs">
            <li v-for="(item, idx) in toc" :key="item.id">
              <button
                type="button"
                :data-testid="'inline-toc-item-' + item.id"
                :title="item.label"
                class="block w-full rounded-md px-2 py-1.5 text-left leading-snug transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                :class="[
                  item.level >= 3 ? 'pl-4 text-[11px]' : '',
                  (activeTocId ? item.id === activeTocId : idx === 0)
                    ? 'bg-primary/10 font-semibold text-primary'
                    : 'font-medium text-muted-foreground hover:bg-muted/80 hover:text-foreground',
                ]"
                @click="emit('jump', item)"
              >
                <span class="line-clamp-2">{{ item.label }}</span>
              </button>
            </li>
          </ul>
        </nav>
      </div>
    </template>
  </aside>

  <!-- Mobile (< 768px) Bottom Sheet content -->
  <div
    v-else-if="sheet && ((toc && toc.length > 0) || position)"
    data-testid="research-context-sheet"
    class="space-y-3"
  >
    <section
      v-if="position"
      data-testid="sheet-position-card"
      class="rounded-lg border border-primary/20 bg-primary/[0.04] p-2.5 text-xs"
    >
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-primary">
          <Briefcase class="h-3 w-3" />
          我的持仓
        </span>
        <span v-if="position.weightPct !== null" class="font-mono text-[10px] text-muted-foreground tabular-nums">
          {{ position.weightPct.toFixed(1) }}%
        </span>
      </div>
      <div class="mt-1.5 flex items-baseline justify-between font-mono text-[11px] tabular-nums">
        <span class="font-semibold text-foreground">{{ formatNumber(position.quantity, 4) }} 股</span>
        <span
          v-if="position.pnlPct !== null"
          title="持仓累计盈亏率"
          class="font-semibold"
          :class="position.pnlPct > 0 ? 'text-bull' : position.pnlPct < 0 ? 'text-bear' : 'text-muted-foreground'"
        >
          持仓盈亏 {{ formatPercent(position.pnlPct) }}
        </span>
      </div>
    </section>

    <nav v-if="toc && toc.length > 0" data-testid="report-toc-mobile" aria-label="研报目录大纲">
      <ul class="space-y-0.5 text-xs">
        <li v-for="(item, idx) in toc" :key="item.id">
          <button
            type="button"
            :data-testid="'mobile-toc-item-' + item.id"
            :title="item.label"
            class="block w-full rounded-md px-2.5 py-2 text-left leading-snug transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            :class="[
              item.level >= 3 ? 'pl-5 text-[11px]' : '',
              (activeTocId ? item.id === activeTocId : idx === 0)
                ? 'bg-primary/10 font-semibold text-primary'
                : 'font-medium text-muted-foreground hover:bg-muted/80 hover:text-foreground',
            ]"
            @click="emit('jump', item)"
          >
            <span class="line-clamp-2">{{ item.label }}</span>
          </button>
        </li>
      </ul>
    </nav>
  </div>

  <!-- Medium-screen (md..lg) floating tick-bar rail -->
  <aside
    v-else-if="!inline && !sheet && ((toc && toc.length > 0) || position)"
    data-testid="research-context"
    class="fixed right-3 top-1/2 z-40 hidden -translate-y-1/2 md:flex md:items-center md:gap-2 xl:hidden print:hidden"
    @mouseleave="hovered = false"
  >
    <!-- Expanded Floating Outline Popover -->
    <div
      v-if="isExpanded"
      data-testid="outline-popover"
      class="flex max-h-[70vh] w-60 flex-col overflow-hidden rounded-xl border border-border/80 bg-popover/95 text-popover-foreground shadow-[var(--shadow-mercury-popover)] backdrop-blur-md transition-mercury"
      @mouseenter="hovered = true"
    >
      <div class="flex items-center justify-between border-b border-border/60 px-3.5 py-2.5">
        <span class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <ListTree class="h-3.5 w-3.5 text-primary/80" />
          <span>目录大纲</span>
        </span>
        <button
          type="button"
          data-testid="outline-pin-toggle"
          :aria-label="pinned ? '取消固定目录' : '固定目录'"
          :title="pinned ? '取消固定目录' : '固定目录'"
          class="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="togglePinned"
        >
          <PinOff v-if="pinned" class="h-3 w-3 text-primary" />
          <Pin v-else class="h-3 w-3" />
        </button>
      </div>

      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <!-- Personal Position Context Card (when connected & holding) -->
        <section
          v-if="position"
          data-testid="rail-position-card"
          class="rounded-lg border border-primary/20 bg-primary/[0.04] p-2.5 text-xs"
        >
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-primary">
              <Briefcase class="h-3 w-3" />
              我的持仓
            </span>
            <span v-if="position.weightPct !== null" class="font-mono text-[10px] text-muted-foreground tabular-nums">
              {{ position.weightPct.toFixed(1) }}%
            </span>
          </div>
          <div class="mt-1.5 flex items-baseline justify-between font-mono text-[11px] tabular-nums">
            <span class="font-semibold text-foreground">{{ formatNumber(position.quantity, 4) }} 股</span>
            <span
              v-if="position.pnlPct !== null"
              title="持仓累计盈亏率"
              class="font-semibold"
              :class="position.pnlPct > 0 ? 'text-bull' : position.pnlPct < 0 ? 'text-bear' : 'text-muted-foreground'"
            >
              持仓盈亏 {{ formatPercent(position.pnlPct) }}
            </span>
          </div>
        </section>

        <nav v-if="toc && toc.length > 0" data-testid="report-toc" aria-label="研报目录大纲">
          <ul class="space-y-0.5 text-xs">
            <li v-for="(item, idx) in toc" :key="item.id">
              <button
                type="button"
                :data-testid="'toc-item-' + item.id"
                :title="item.label"
                class="block w-full rounded-md px-2 py-1.5 text-left leading-snug transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                :class="[
                  item.level >= 3 ? 'pl-4 text-[11px]' : '',
                  (activeTocId ? item.id === activeTocId : idx === 0)
                    ? 'bg-primary/10 font-semibold text-primary'
                    : 'font-medium text-muted-foreground hover:bg-muted/80 hover:text-foreground',
                ]"
                @click="handleJump(item)"
              >
                <span class="line-clamp-2">{{ item.label }}</span>
              </button>
            </li>
          </ul>
        </nav>
      </div>
    </div>

    <!-- Always-mounted Notion-style vertical tick-bar rail (click toggles pinned cleanly) -->
    <button
      type="button"
      data-testid="outline-collapsed-trigger"
      :aria-label="pinned ? '收起目录大纲' : '展开目录大纲'"
      :title="pinned ? '收起目录大纲' : '展开目录大纲'"
      :aria-expanded="isExpanded"
      class="flex flex-col items-end gap-1.5 rounded-full border border-border/60 bg-background/90 px-2 py-3 shadow-sm backdrop-blur transition-all hover:border-primary/40 hover:bg-card"
      :class="pinned ? 'border-primary/50 bg-card' : ''"
      @mouseenter="hovered = true"
      @click="togglePinned"
    >
      <span
        v-for="(item, idx) in (toc ?? []).slice(0, 14)"
        :key="item.id"
        class="block h-[2px] rounded-full transition-all duration-150"
        :class="[
          (activeTocId ? item.id === activeTocId : idx === 0)
            ? 'w-4 bg-primary'
            : item.level >= 3
              ? 'w-2 bg-muted-foreground/35'
              : 'w-2.5 bg-muted-foreground/50',
        ]"
      />
    </button>
  </aside>
</template>
