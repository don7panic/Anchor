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
    recommendedTools: [
      "yahoo_quote",
      "yahoo_price_history",
      "longport_financial_report_key_metrics",
      "quant_risk",
    ],
  },
  {
    id: "earnings-preview",
    name: "Earnings Preview",
    group: "Companies",
    description:
      "Pre-earnings checklist for an upcoming report: recent quarterly financial trajectory, price/volatility setup into the print, and key operational metrics to watch.",
    recommendedTools: [
      "longport_financial_report_key_metrics",
      "longport_filings",
      "yahoo_quote",
      "quant_calc",
    ],
  },
  {
    id: "earnings-review",
    name: "Earnings Review",
    group: "Companies",
    description:
      "Post-earnings analysis of a company's latest filed quarter: year-over-year revenue, margins, EPS, cash flow, and filing context.",
    recommendedTools: [
      "longport_financial_report_key_metrics",
      "longport_filings",
      "yahoo_quote",
      "quant_calc",
    ],
  },
  {
    id: "filing-review",
    name: "Filing Review",
    group: "Companies",
    description:
      "Deep dive into a company's Longbridge announcements and financial reports (10-K / 10-Q / 8-K): filing metadata, year-over-year XBRL shifts, capital structure, and disclosed scope limits.",
    recommendedTools: ["longport_filings", "longport_financial_report_key_metrics", "quant_calc"],
  },
  {
    id: "full-analysis",
    name: "Full Analysis",
    group: "Companies",
    description:
      "Comprehensive multi-discipline company analysis combining Equity, Quant, Macro, and Risk specialists into a unified, cited research report.",
    recommendedTools: [
      "yahoo_quote",
      "longport_financial_report_key_metrics",
      "quant_dcf",
      "run_agent",
    ],
  },
  {
    id: "dcf-valuation",
    name: "DCF Valuation",
    group: "Valuation",
    description:
      "Intrinsic value model using discounted cash flows (DCF) and CAPM WACC, with explicit assumptions, market-implied expectations, and a sensitivity grid.",
    recommendedTools: [
      "longport_financial_report_key_metrics",
      "yahoo_quote",
      "quant_dcf",
      "quant_calc",
    ],
  },
  {
    id: "relative-valuation",
    name: "Relative Valuation",
    group: "Valuation",
    description:
      "Peer multiples comparison (P/E, forward P/E, price-to-sales, price-to-book, operating margins) and peer-median implied valuation.",
    recommendedTools: [
      "yahoo_quote",
      "longport_financial_report_key_metrics",
      "quant_screen",
      "quant_calc",
    ],
  },
  {
    id: "scenario-analysis",
    name: "Scenario Analysis",
    group: "Valuation",
    description:
      "Bull, base, and bear case modeling with distinct fundamental drivers, implied valuation or price range, skew assessment, and observable signposts.",
    recommendedTools: [
      "longport_financial_report_key_metrics",
      "yahoo_quote",
      "quant_dcf",
      "quant_calc",
    ],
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
    recommendedTools: [
      "yahoo_price_history",
      "longport_financial_report_key_metrics",
      "quant_risk",
    ],
  },
  {
    id: "thesis-review",
    name: "Thesis Review",
    group: "Risk",
    description:
      "Structured challenge to an investment thesis: devil's advocate counter-case, pre-mortem failure paths, variant perception check, and thesis-breaking risks.",
    recommendedTools: ["longport_filings", "yahoo_quote", "quant_calc"],
  },
];

const GROUP_ORDER: readonly SkillGroup[] = ["Companies", "Valuation", "Markets", "Risk"];

const SKILL_ZH: Record<string, { name: string; description: string }> = {
  "company-snapshot": {
    name: "公司速览",
    description: "5 分钟看懂一家公司：主营业务、最新股价与估值、核心财务事实与主要看点。",
  },
  "earnings-preview": {
    name: "财报前瞻",
    description: "财报发布前必看清单：近几季业绩趋势、股价波动预期与本季最关键的观察指标。",
  },
  "earnings-review": {
    name: "财报复盘",
    description: "解读最新季报/年报：营收增速、利润率、现金流变化及超预期/不及预期原因。",
  },
  "filing-review": {
    name: "官方财报深读",
    description: "深度拆解上市公司公告与财务报告，核查关键财务变化、负债结构与风险披露。",
  },
  "full-analysis": {
    name: "多专家全面深度研究",
    description: "联合基本面、量化、宏观与风控视角，输出带多空论证与投资评级的完整深度研报。",
  },
  "dcf-valuation": {
    name: "现金流折现估值 (DCF)",
    description: "测算公司内在合理价值区间，明示增长与折现率假设并提供敏感性分析表。",
  },
  "relative-valuation": {
    name: "同行相对估值对比",
    description: "横向对比同行业公司的市盈率、市销率与利润率，判断当前估值贵不贵。",
  },
  "scenario-analysis": {
    name: "乐观 / 中性 / 悲观情景测算",
    description: "按三种业务情景推演合理股价区间与盈亏比，列出需要盯紧的验证信号。",
  },
  "macro-outlook": {
    name: "宏观利率与跨资产展望",
    description: "梳理美债收益率、信用利差、大宗商品与股指联动，判断当前大盘所处宏观周期。",
  },
  "market-brief": {
    name: "最新市场简报",
    description: "快速复盘主要指数、行业 ETF、利率与商品的近期异动与资金主线。",
  },
  "performance-comparison": {
    name: "多标的收益与风险对比",
    description: "把 2~5 只股票或 ETF 放一起比收益、最大回撤、波动率与风险调整后性价比。",
  },
  "sector-review": {
    name: "行业板块轮动分析",
    description: "评估单个行业的景气度、ETF 强弱趋势、龙头估值与资金轮动位置。",
  },
  "technical-analysis": {
    name: "技术面趋势与支撑阻力",
    description: "通过均线、RSI、MACD 与布林带等量化指标判断趋势强弱与关键支撑/压力位。",
  },
  "portfolio-review": {
    name: "持仓组合诊断与权重优化",
    description: "诊断多标的组合的集中度、相关性与整体回撤风险，给出更均衡的仓位配比。",
  },
  "risk-assessment": {
    name: "单标的下行风险体检",
    description: "聚焦最坏情况：历史最大回撤、单日极端跌幅、资产负债表杠杆与潜在雷区。",
  },
  "thesis-review": {
    name: "投资逻辑反向挑刺",
    description: "扮演唱空对手盘挑战你的买入理由，提前推演可能看错的路径与止损触发点。",
  },
};

const GROUP_LABELS: Record<SkillGroup, string> = {
  Companies: "公司研究",
  Valuation: "估值定价",
  Markets: "市场与宏观",
  Risk: "风险与组合",
};

function displaySkillName(skill: SkillSummary): string {
  return SKILL_ZH[skill.id]?.name ?? skill.name;
}

function displaySkillDesc(skill: SkillSummary): string {
  return SKILL_ZH[skill.id]?.description ?? skill.description;
}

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
      displaySkillName(skill).toLowerCase().includes(q) ||
      displaySkillDesc(skill).toLowerCase().includes(q) ||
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
    class="z-50 overflow-hidden rounded-xl border border-border/80 bg-popover/95 text-popover-foreground shadow-[var(--shadow-mercury-popover)] backdrop-blur-md transition-mercury"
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

    <div v-else class="max-h-[min(300px,40vh)] space-y-2 overflow-y-auto p-2">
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
              <span class="text-xs font-semibold text-foreground">{{ displaySkillName(skill) }}</span>
              <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-primary">
                /{{ skill.id }}
              </code>
            </div>
            <p class="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
              {{ displaySkillDesc(skill) }}
            </p>
          </div>
        </button>
      </div>
    </div>
  </div>
</template>
