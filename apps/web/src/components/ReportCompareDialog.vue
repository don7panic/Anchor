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
  priceNum?: number;
  currency?: string;
  changePct?: string;
  changePctNum?: number;
  pe?: string;
  peNum?: number;
  asOf?: string;
}

const loading = ref(false);
const cards = ref<CompareCard[]>([]);
const leftId = ref<string>("");
const rightId = ref<string>("");
const ratingsMap: Record<string, string> = {
  buy: "买入",
  hold: "持有",
  avoid: "回避",
  neutral: "中性",
};

const completedSessions = computed(() =>
  [...props.sessions]
    .filter((s) => s.status === "COMPLETED")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
);

watch(
  [() => props.open, completedSessions],
  ([isOpen, list]) => {
    if (!isOpen || list.length < 2) return;
    if (!list.some((s) => s.id === leftId.value)) {
      leftId.value = list[0]?.id ?? "";
    }
    if (!list.some((s) => s.id === rightId.value) || rightId.value === leftId.value) {
      rightId.value = list.find((s) => s.id !== leftId.value)?.id ?? list[1]?.id ?? "";
    }
  },
  { immediate: true },
);

const targetSessions = computed(() => {
  const list = completedSessions.value;
  if (list.length < 2) return [];
  const first = list.find((s) => s.id === leftId.value) ?? list[0];
  const second = list.find((s) => s.id === rightId.value && s.id !== first?.id) ?? list[1];
  return first && second ? [first, second] : [];
});

function cleanCompareText(raw: string): string {
  return sanitizeDisplayText(raw)
    .replace(/\s+([，。、；：！？）》】])/g, "$1")
    .replace(/([（《【])\s+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isMetadataLine(line: string): boolean {
  return /^(?:研究日期|报告日期|生成时间|数据截止|标的|日期|时间)\s*[：:]/i.test(line.trim());
}

function pickCleanSummary(
  verdictSummary: string | undefined,
  quickHeadline: string | undefined,
  quickBullets: readonly string[] | undefined,
): string {
  const candidates = [verdictSummary, quickHeadline, ...(quickBullets ?? [])];
  for (const item of candidates) {
    if (!item) continue;
    const cleaned = cleanCompareText(item);
    if (cleaned.length >= 6 && !isMetadataLine(cleaned)) {
      return cleaned;
    }
  }
  return "点击打开完整研报查看正文。";
}

function latestBundleOf(detail: SessionDetailResponse): ReportBundle | null {
  const turns = detail.turns ?? [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.report) return turn.report;
  }
  return detail.report ?? null;
}

const deltaSummary = computed(() => {
  const [latest, prev] = cards.value;
  if (!latest || !prev) return null;
  let priceDeltaPct: number | null = null;
  if (
    typeof latest.priceNum === "number" &&
    typeof prev.priceNum === "number" &&
    prev.priceNum !== 0 &&
    latest.currency === prev.currency
  ) {
    priceDeltaPct = ((latest.priceNum - prev.priceNum) / Math.abs(prev.priceNum)) * 100;
  }
  let peDelta: number | null = null;
  if (typeof latest.peNum === "number" && typeof prev.peNum === "number") {
    peDelta = latest.peNum - prev.peNum;
  }
  const ratingChanged =
    latest.rating && prev.rating
      ? `${prev.rating} → ${latest.rating}`
      : (latest.rating ?? prev.rating ?? null);
  if (priceDeltaPct === null && peDelta === null && !ratingChanged) return null;
  return { priceDeltaPct, peDelta, ratingChanged };
});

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
        const rawBullets =
          view.verdict?.theses?.slice(0, 3).map((t) => cleanCompareText(t.text)) ??
          (quick?.bullets ?? []).map((b) => cleanCompareText(b));
        const bullets = rawBullets.filter((b) => b.length > 0 && !isMetadataLine(b));
        const priceNum = typeof quote?.quote.price === "number" ? quote.quote.price : undefined;
        const changePctNum =
          typeof quote?.quote.changePercent === "number" ? quote.quote.changePercent : undefined;
        const peNum =
          typeof quote?.quote.trailingPE === "number" ? quote.quote.trailingPE : undefined;
        return {
          session,
          bundle,
          ...(rating ? { rating } : {}),
          summary: pickCleanSummary(view.verdict?.summary, quick?.headline, bullets),
          bullets,
          ...(quote
            ? {
                price: formatPrice(quote.quote.price, quote.currency),
                ...(priceNum !== undefined ? { priceNum } : {}),
                currency: quote.currency,
                changePct:
                  changePctNum !== undefined
                    ? `${changePctNum > 0 ? "+" : ""}${changePctNum.toFixed(2)}%`
                    : formatPercent(quote.quote.changePercent),
                ...(changePctNum !== undefined ? { changePctNum } : {}),
                pe:
                  peNum !== undefined
                    ? `${peNum.toFixed(2)}×`
                    : formatMultiple(quote.quote.trailingPE),
                ...(peNum !== undefined ? { peNum } : {}),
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
      class="flex max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-4xl flex-col overflow-hidden rounded-2xl p-5"
    >
      <div class="shrink-0 space-y-2 border-b border-border/60 pb-3">
        <div class="flex flex-wrap items-center justify-between gap-2 pr-6">
          <div>
            <DialogTitle class="text-base font-semibold">
              {{ symbol }} 历史研报对比
            </DialogTitle>
            <DialogDescription class="mt-0.5 text-xs text-muted-foreground">
              横向对比同一标的不同日期的冻结行情快照、估值变动与核心结论。
            </DialogDescription>
          </div>
          <div v-if="completedSessions.length > 2" class="flex flex-wrap items-center gap-1.5 text-xs">
            <select
              v-model="leftId"
              aria-label="选择左侧研报期次"
              class="h-7 max-w-[160px] rounded-md border bg-background px-2 text-[11px]"
            >
              <option v-for="s in completedSessions" :key="s.id" :value="s.id">
                {{ formatDateTime(s.updatedAt) }} · {{ sanitizeDisplayText(s.title).slice(0, 10) }}
              </option>
            </select>
            <span class="text-muted-foreground">vs</span>
            <select
              v-model="rightId"
              aria-label="选择右侧研报期次"
              class="h-7 max-w-[160px] rounded-md border bg-background px-2 text-[11px]"
            >
              <option v-for="s in completedSessions" :key="s.id" :value="s.id">
                {{ formatDateTime(s.updatedAt) }} · {{ sanitizeDisplayText(s.title).slice(0, 10) }}
              </option>
            </select>
          </div>
        </div>

        <div
          v-if="!loading && deltaSummary"
          data-testid="compare-delta-summary"
          class="flex flex-wrap items-center gap-3 rounded-lg bg-muted/45 px-3 py-2 text-xs"
        >
          <span class="font-medium text-muted-foreground">两期变化</span>
          <span v-if="deltaSummary.priceDeltaPct !== null" class="inline-flex items-center gap-1 tabular-nums">
            <span class="text-muted-foreground">价格</span>
            <strong
              :class="
                deltaSummary.priceDeltaPct > 0
                  ? 'text-bull'
                  : deltaSummary.priceDeltaPct < 0
                    ? 'text-bear'
                    : 'text-foreground'
              "
            >
              {{ deltaSummary.priceDeltaPct > 0 ? "+" : "" }}{{ deltaSummary.priceDeltaPct.toFixed(2) }}%
            </strong>
          </span>
          <span v-if="deltaSummary.peDelta !== null" class="inline-flex items-center gap-1 tabular-nums">
            <span class="text-muted-foreground">PE</span>
            <strong class="text-foreground">
              {{ deltaSummary.peDelta > 0 ? "+" : "" }}{{ deltaSummary.peDelta.toFixed(2) }}×
            </strong>
          </span>
          <span v-if="deltaSummary.ratingChanged" class="inline-flex items-center gap-1">
            <span class="text-muted-foreground">评级</span>
            <strong class="text-foreground">{{ deltaSummary.ratingChanged }}</strong>
          </span>
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto pt-3 pr-1">
        <div v-if="loading" class="grid gap-4 md:grid-cols-2" aria-busy="true">
          <div v-for="n in 2" :key="n" class="space-y-3 rounded-xl border bg-card p-4">
            <div class="h-4 w-16 animate-pulse rounded bg-muted" />
            <div class="h-5 w-2/3 animate-pulse rounded bg-muted" />
            <div class="grid grid-cols-3 gap-2 rounded-lg bg-muted/30 p-3">
              <div class="h-8 animate-pulse rounded bg-muted" />
              <div class="h-8 animate-pulse rounded bg-muted" />
              <div class="h-8 animate-pulse rounded bg-muted" />
            </div>
            <div class="space-y-2 pt-1">
              <div class="h-3 w-full animate-pulse rounded bg-muted" />
              <div class="h-3 w-5/6 animate-pulse rounded bg-muted" />
              <div class="h-3 w-4/6 animate-pulse rounded bg-muted" />
            </div>
          </div>
        </div>

        <div v-else-if="cards.length >= 2" class="grid gap-4 md:grid-cols-2">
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
                    {{ idx === 0 ? "较新一期" : "对比基准期" }}
                  </Badge>
                  <p class="truncate text-sm font-semibold">
                    {{ sanitizeDisplayText(card.session.title) }}
                  </p>
                  <p class="text-[11px] text-muted-foreground tabular-nums">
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
                  <dd
                    class="mt-0.5 font-semibold tabular-nums"
                    :class="
                      card.changePctNum !== undefined
                        ? card.changePctNum > 0
                          ? 'text-bull'
                          : card.changePctNum < 0
                            ? 'text-bear'
                            : ''
                        : ''
                    "
                  >
                    {{ card.changePct }}
                  </dd>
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
                  <span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                  <span>{{ bullet }}</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              class="w-full rounded-md border px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-muted"
              @click="emit('update:open', false); emit('selectSession', card.session.id)"
            >
              打开完整研报
            </button>
          </article>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
