<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import type { SkillGroup, SkillSummary } from "@anchor/shared";
import { Building2, Calculator, Globe, Search, ShieldAlert, Sparkles } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

interface Props {
  open: boolean;
  skills?: readonly SkillSummary[];
  query?: string;
}

const props = withDefaults(defineProps<Props>(), {
  skills: () => [],
  query: "",
});

const emit = defineEmits<{
  select: [skill: SkillSummary];
  close: [];
}>();

const FALLBACK_SKILLS: readonly SkillSummary[] = [
  {
    id: "company-snapshot",
    name: "Company Snapshot",
    group: "Companies",
    description:
      "A quick picture of one stock: what the company is, its price and recent move, valuation snapshot, core financial facts, and cited takeaways.",
    recommendedTools: ["yahoo_quote", "yahoo_price_history", "sec_company_facts", "quant_risk"],
  },
  {
    id: "earnings-preview",
    name: "Earnings Preview",
    group: "Companies",
    description:
      "Pre-earnings checklist for an upcoming report: recent quarterly financial trajectory, price/volatility setup into the print, and key operational metrics to watch.",
    recommendedTools: ["sec_company_facts", "sec_filings", "yahoo_quote", "quant_calc"],
  },
  {
    id: "earnings-review",
    name: "Earnings Review",
    group: "Companies",
    description:
      "Post-earnings analysis of a company's latest filed quarter: year-over-year revenue, margins, EPS, cash flow, and filing context.",
    recommendedTools: ["sec_company_facts", "sec_filings", "yahoo_quote", "quant_calc"],
  },
  {
    id: "filing-review",
    name: "Filing Review",
    group: "Companies",
    description:
      "Deep dive into a company's SEC filings (10-K / 10-Q / 8-K): filing metadata, year-over-year XBRL shifts, capital structure, and disclosed scope limits.",
    recommendedTools: ["sec_filings", "sec_company_facts", "quant_calc"],
  },
  {
    id: "full-analysis",
    name: "Full Analysis",
    group: "Companies",
    description:
      "Comprehensive multi-discipline company analysis combining Equity, Quant, Macro, and Risk specialists into a unified, cited research report.",
    recommendedTools: ["yahoo_quote", "sec_company_facts", "quant_dcf", "run_agent"],
  },
  {
    id: "dcf-valuation",
    name: "DCF Valuation",
    group: "Valuation",
    description:
      "Intrinsic value model using discounted cash flows (DCF) and CAPM WACC, with explicit assumptions, market-implied expectations, and a sensitivity grid.",
    recommendedTools: ["sec_company_facts", "yahoo_quote", "quant_dcf", "quant_calc"],
  },
  {
    id: "relative-valuation",
    name: "Relative Valuation",
    group: "Valuation",
    description:
      "Peer multiples comparison (P/E, forward P/E, price-to-sales, price-to-book, operating margins) and peer-median implied valuation.",
    recommendedTools: ["yahoo_quote", "sec_company_facts", "quant_screen", "quant_calc"],
  },
  {
    id: "scenario-analysis",
    name: "Scenario Analysis",
    group: "Valuation",
    description:
      "Bull, base, and bear case modeling with distinct fundamental drivers, implied valuation or price range, skew assessment, and observable signposts.",
    recommendedTools: ["sec_company_facts", "yahoo_quote", "quant_dcf", "quant_calc"],
  },
  {
    id: "macro-outlook",
    name: "Macro Outlook",
    group: "Markets",
    description:
      "Macroeconomic and rates backdrop using Treasury yield proxies, credit spreads, volatility, equity indices, commodities, and cross-asset correlations.",
    recommendedTools: ["yahoo_quote", "yahoo_price_history", "quant_series", "quant_correlation"],
  },
  {
    id: "market-brief",
    name: "Market Brief",
    group: "Markets",
    description:
      "Latest session market brief covering major equity indices, sector ETFs, rates/volatility/commodity moves, and recent multi-day context.",
    recommendedTools: ["yahoo_quote", "yahoo_price_history", "quant_series", "quant_risk"],
  },
  {
    id: "performance-comparison",
    name: "Performance Comparison",
    group: "Markets",
    description:
      "Side-by-side comparison of 2 to 5 instruments across aligned return windows, volatility, drawdowns, Sharpe/Sortino/Calmar, benchmark beta, and fundamentals.",
    recommendedTools: ["yahoo_price_history", "quant_series", "quant_risk", "quant_correlation"],
  },
  {
    id: "sector-review",
    name: "Sector Review",
    group: "Markets",
    description:
      "Analysis of one market sector over a window: ETF performance vs. market, trend/RSI positioning, peer rotation, and fundamental/valuation leadership.",
    recommendedTools: ["yahoo_quote", "yahoo_price_history", "quant_indicators", "quant_screen"],
  },
  {
    id: "technical-analysis",
    name: "Technical Analysis",
    group: "Markets",
    description:
      "Price trend, momentum, volatility bands, and support/resistance levels computed via technical indicators (RSI, MACD, SMA/EMA, Bollinger, ATR, ADX, Stochastic, ROC).",
    recommendedTools: ["yahoo_price_history", "quant_indicators", "quant_risk"],
  },
  {
    id: "portfolio-review",
    name: "Portfolio Review",
    group: "Risk",
    description:
      "Multi-holding portfolio analysis: weight concentration, correlation matrix, combined volatility/drawdown/VaR, variance share per holding, benchmark beta, and optimization benchmarks.",
    recommendedTools: [
      "yahoo_price_history",
      "quant_portfolio_risk",
      "quant_optimize_portfolio",
      "quant_correlation",
    ],
  },
  {
    id: "risk-assessment",
    name: "Risk Assessment",
    group: "Risk",
    description:
      "Comprehensive downside risk assessment for a single instrument: volatility, deepest drawdown, 1-day VaR/ES, beta, balance-sheet leverage, and filing/event risks.",
    recommendedTools: ["yahoo_price_history", "sec_company_facts", "quant_risk"],
  },
  {
    id: "thesis-review",
    name: "Thesis Review",
    group: "Risk",
    description:
      "Structured challenge to an investment thesis: devil's advocate counter-case, pre-mortem failure paths, variant perception check, and thesis-breaking risks.",
    recommendedTools: ["sec_filings", "yahoo_quote", "quant_calc"],
  },
];

const GROUP_ORDER: readonly SkillGroup[] = ["Companies", "Valuation", "Markets", "Risk"];

const GROUP_LABELS: Record<SkillGroup, string> = {
  Companies: "Companies · 公司研究",
  Valuation: "Valuation · 估值定价",
  Markets: "Markets · 市场与宏观",
  Risk: "Risk · 风险与组合",
};

const activeSkills = computed<readonly SkillSummary[]>(() =>
  props.skills.length > 0 ? props.skills : FALLBACK_SKILLS,
);

const normalizedQuery = computed(() => props.query.trim().toLowerCase());

const filteredSkills = computed<SkillSummary[]>(() => {
  const q = normalizedQuery.value;
  if (!q) {
    return [...activeSkills.value];
  }
  return activeSkills.value.filter(
    (skill) =>
      skill.id.toLowerCase().includes(q) ||
      skill.name.toLowerCase().includes(q) ||
      skill.description.toLowerCase().includes(q) ||
      skill.group.toLowerCase().includes(q),
  );
});

const groupedSections = computed(() => {
  const sections: Array<{ group: SkillGroup; label: string; items: SkillSummary[] }> = [];
  for (const group of GROUP_ORDER) {
    const items = filteredSkills.value.filter((skill) => skill.group === group);
    if (items.length > 0) {
      sections.push({
        group,
        label: GROUP_LABELS[group],
        items,
      });
    }
  }
  return sections;
});

const flatOrderedSkills = computed<SkillSummary[]>(() =>
  groupedSections.value.flatMap((section) => section.items),
);

const activeIndex = ref(0);

watch(
  () => [props.open, normalizedQuery.value, flatOrderedSkills.value.length] as const,
  () => {
    activeIndex.value = 0;
  },
);

function isSkillActive(skillId: string): boolean {
  const active = flatOrderedSkills.value[activeIndex.value];
  return active?.id === skillId;
}

function setActiveById(skillId: string): void {
  const idx = flatOrderedSkills.value.findIndex((item) => item.id === skillId);
  if (idx >= 0) {
    activeIndex.value = idx;
  }
}

function moveSelection(delta: number): void {
  const total = flatOrderedSkills.value.length;
  if (total === 0) {
    return;
  }
  activeIndex.value = (activeIndex.value + delta + total) % total;
}

function selectActive(): boolean {
  const selected = flatOrderedSkills.value[activeIndex.value];
  if (!selected) {
    return false;
  }
  emit("select", selected);
  return true;
}

function handleKeydown(event: KeyboardEvent): void {
  if (!props.open) {
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveSelection(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveSelection(-1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    selectActive();
  } else if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
}

defineExpose({
  moveSelection,
  selectActive,
});
</script>

<template>
  <div
    v-if="open"
    data-testid="skill-slash-popover"
    role="listbox"
    aria-label="选择金融研究技能模板"
    tabindex="-1"
    class="z-30 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
    @keydown="handleKeydown"
  >
    <div class="flex items-center justify-between border-b bg-muted/30 px-3 py-2 text-xs">
      <div class="flex items-center gap-1.5 font-medium text-foreground">
        <Sparkles class="h-3.5 w-3.5 text-primary" />
        <span>金融研究技能模板</span>
        <Badge variant="secondary" class="px-1.5 py-0 text-[10px]">
          {{ filteredSkills.length }} / {{ activeSkills.length }}
        </Badge>
      </div>
      <div class="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span v-if="normalizedQuery" class="inline-flex items-center gap-1 font-mono text-primary">
          <Search class="h-3 w-3" />
          /{{ normalizedQuery }}
        </span>
        <span>↑↓ 选择 · Enter 确认 · Esc 关闭</span>
      </div>
    </div>

    <div
      v-if="groupedSections.length === 0"
      data-testid="skill-slash-empty"
      class="px-4 py-6 text-center text-xs text-muted-foreground"
    >
      未找到匹配 <code class="rounded bg-muted px-1 py-0.5 font-mono">/{{ normalizedQuery }}</code> 的研究技能。
    </div>

    <div v-else class="max-h-72 space-y-2 overflow-y-auto p-2">
      <div
        v-for="section in groupedSections"
        :key="section.group"
        :data-testid="`skill-group-${section.group}`"
        class="space-y-1"
      >
        <div
          class="flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
        >
          <Building2 v-if="section.group === 'Companies'" class="h-3 w-3" />
          <Calculator v-else-if="section.group === 'Valuation'" class="h-3 w-3" />
          <Globe v-else-if="section.group === 'Markets'" class="h-3 w-3" />
          <ShieldAlert v-else class="h-3 w-3" />
          <span>{{ section.label }}</span>
        </div>

        <button
          v-for="skill in section.items"
          :key="skill.id"
          type="button"
          role="option"
          :aria-selected="isSkillActive(skill.id)"
          :data-testid="`skill-option-${skill.id}`"
          class="flex w-full items-start justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors"
          :class="
            isSkillActive(skill.id)
              ? 'bg-primary/10 text-foreground ring-1 ring-primary/30'
              : 'hover:bg-muted/70'
          "
          @mouseenter="setActiveById(skill.id)"
          @mousedown.prevent="emit('select', skill)"
        >
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
                /{{ skill.id }}
              </code>
              <span class="text-xs font-medium text-foreground">{{ skill.name }}</span>
            </div>
            <p class="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
              {{ skill.description }}
            </p>
          </div>
        </button>
      </div>
    </div>
  </div>
</template>
