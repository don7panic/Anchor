<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { researchReportView } from "@/utils/adapters/research-report";
import { sanitizeDisplayText } from "@/utils/export-report";
import { formatDateTime, formatMultiple, formatPercent, formatPrice } from "@/utils/format";
import { extractQuickSummary } from "@/utils/report-helpers";
import type { ReportBundle, ResearchSession, SessionDetailResponse } from "@anchor/shared";
import { computed, ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  symbol: string;
  sessions: readonly ResearchSession[];
  readSessionDetail: (id: string, signal?: AbortSignal) => Promise<SessionDetailResponse>;
}>();

const emit = defineEmits<{
  "update:open": [open: boolean];
  selectSession: [id: string];
}>();

interface CompareCard {
  session: ResearchSession;
  bundle: ReportBundle | null;
  rating?: string;
  summary: string;
  bullets: string[];
  price?: string;
  changePct?: string;
  pe?: string;
  asOf?: string;
}

const loading = ref(false);
const cards = ref<CompareCard[]>([]);
const ratingsMap: Record<string, string> = {
  buy: "买入",
  hold: "持有",
  avoid: "回避",
  neutral: "中性",
};

const targetSessions = computed(() =>
  [...props.sessions]
    .filter((s) => s.status === "COMPLETED")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 2),
);

function latestBundleOf(detail: SessionDetailResponse): ReportBundle | null {
  const turns = detail.turns ?? [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.report) return turn.report;
  }
  return detail.report ?? null;
}

watch(
  [() => props.open, targetSessions],
  async ([isOpen, list], _, onCleanup) => {
    if (!isOpen || list.length < 2) {
      cards.value = [];
      return;
    }
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    loading.value = true;
    try {
      const details = await Promise.all(
        list.map((s) => props.readSessionDetail(s.id, controller.signal).catch(() => null)),
      );
      if (controller.signal.aborted) return;
      cards.value = list.map((session, idx) => {
        const detail = details[idx];
        const bundle = detail ? latestBundleOf(detail) : null;
        if (!bundle) {
          return {
            session,
            bundle: null,
            summary: "暂无研报快照。",
            bullets: [],
          };
        }
        const view = researchReportView(bundle, { ticker: props.symbol });
        const market = view.markets[0];
        const quote = market?.quote;
        const quick = extractQuickSummary(bundle.markdown);
        const rating = view.verdict?.rating ? ratingsMap[view.verdict.rating] : undefined;
        return {
          session,
          bundle,
          ...(rating ? { rating } : {}),
          summary: sanitizeDisplayText(
            view.verdict?.summary ?? quick?.headline ?? "点击打开完整研报查看正文。",
          ),
          bullets:
            view.verdict?.theses?.slice(0, 3).map((t) => sanitizeDisplayText(t.text)) ??
            quick?.bullets ??
            [],
          ...(quote
            ? {
                price: formatPrice(quote.quote.price, quote.currency),
                changePct: formatPercent(quote.quote.changePercent),
                pe: formatMultiple(quote.quote.trailingPE),
                asOf: formatDateTime(quote.asOf),
              }
            : {}),
        };
      });
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  },
  { immediate: true },
);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      data-testid="report-compare-dialog"
      class="max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-4xl overflow-y-auto rounded-xl p-5"
    >
      <DialogTitle class="text-base font-semibold">
        {{ symbol }} 历史研报对比（最近两期）
      </DialogTitle>
      <DialogDescription class="text-xs text-muted-foreground">
        横向对比同一标的不同日期的冻结行情快照、评级变化与核心结论。
      </DialogDescription>

      <p v-if="loading" class="py-8 text-center text-sm text-muted-foreground">
        正在加载历史研报快照…
      </p>

      <div v-else-if="cards.length >= 2" class="mt-3 grid gap-4 md:grid-cols-2">
        <article
          v-for="(card, idx) in cards"
          :key="card.session.id"
          :data-testid="'compare-card-' + idx"
          class="flex flex-col justify-between space-y-3 rounded-xl border bg-card p-4"
        >
          <div class="space-y-3">
            <div class="flex items-start justify-between gap-2 border-b pb-2.5">
              <div class="min-w-0">
                <Badge :variant="idx === 0 ? 'default' : 'secondary'" class="mb-1 text-[10px]">
                  {{ idx === 0 ? "最新一期" : "上一期" }}
                </Badge>
                <p class="truncate text-sm font-semibold">
                  {{ sanitizeDisplayText(card.session.title) }}
                </p>
                <p class="text-[11px] text-muted-foreground">
                  生成时间：{{ formatDateTime(card.bundle?.generatedAt ?? card.session.updatedAt) }}
                </p>
              </div>
              <Badge v-if="card.rating" variant="outline" class="shrink-0 font-semibold">
                {{ card.rating }}
              </Badge>
            </div>

            <dl v-if="card.price" class="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-2.5 text-xs">
              <div>
                <dt class="text-[10px] text-muted-foreground">冻结价格</dt>
                <dd class="mt-0.5 font-semibold tabular-nums">{{ card.price }}</dd>
              </div>
              <div>
                <dt class="text-[10px] text-muted-foreground">当日涨跌</dt>
                <dd class="mt-0.5 font-semibold tabular-nums">{{ card.changePct }}</dd>
              </div>
              <div>
                <dt class="text-[10px] text-muted-foreground">市盈率</dt>
                <dd class="mt-0.5 font-semibold tabular-nums">{{ card.pe }}</dd>
              </div>
            </dl>

            <div class="space-y-1.5">
              <p class="text-xs font-medium text-muted-foreground">核心结论</p>
              <p class="text-xs leading-relaxed text-foreground">{{ card.summary }}</p>
            </div>

            <ul v-if="card.bullets.length" class="space-y-1.5 border-t pt-2.5 text-xs leading-relaxed text-foreground/90">
              <li v-for="(bullet, bIdx) in card.bullets" :key="bIdx" class="flex items-start gap-1.5">
                <span class="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <span>{{ bullet }}</span>
              </li>
            </ul>
          </div>

          <button
            type="button"
            class="w-full rounded-md border px-3 py-1.5 text-xs font-medium text-primary hover:bg-muted"
            @click="emit('update:open', false); emit('selectSession', card.session.id)"
          >
            打开完整研报
          </button>
        </article>
      </div>
    </DialogContent>
  </Dialog>
</template>
