<script lang="ts">
import { sanitizeDisplayText } from "@/utils/export-report";

const SOURCE_LABELS: Record<string, string> = {
  yahoo: "Yahoo Finance",
  "yahoo:quote": "Yahoo 实时行情",
  "yahoo:price_history": "Yahoo 历史行情",
  "yahoo:summary": "Yahoo 财务与基本面",
  "yahoo:research": "Yahoo 研报与预期",
  "yahoo:comps": "Yahoo 同业估值",
  "yahoo:find_instrument": "Yahoo 证券检索",
  tencent: "腾讯行情",
  "tencent:quote": "腾讯实时行情",
  "tencent:price_history": "腾讯历史行情",
  eastmoney: "东方财富",
  "eastmoney:quote": "东方财富实时行情",
  "eastmoney:price_history": "东方财富历史行情",
  "eastmoney:fund_flow": "东方财富主力资金流",
  "eastmoney:fundamentals": "东方财富财务指标",
  "eastmoney:announcements": "东方财富公司公告",
  "eastmoney:find_instrument": "东方财富证券检索",
  ths_fuyao: "同花顺扶摇",
  sina: "新浪财经",
  "sina:price_history": "新浪美股日线行情",
  okx: "OKX 行情",
  "okx:quote": "OKX 实时行情",
  "okx:price_history": "OKX 历史行情",
  binance: "Binance 行情",
  "binance:quote": "Binance 实时行情",
  "binance:price_history": "Binance 历史行情",
  "longport:financial_report": "Longbridge 财务报表",
  "longport:statements": "Longbridge 财务报表",
  "longport:filings": "Longbridge 监管公告",
  longport: "Longbridge 数据源",
  sec: "SEC 监管数据",
  "sec:statements": "SEC 财务报表",
  "sec:filings": "SEC 监管公告",
  "sec:facts": "SEC 财务数据",
  "sec:submissions": "SEC 申报文件",
  edgar: "SEC EDGAR 监管数据",
  "edgar:filings": "SEC EDGAR 监管公告",
  "edgar:statements": "SEC EDGAR 财务报表",
  fred: "美联储经济数据 (FRED)",
  fmp: "FMP 财务数据",
  "quant:calc": "量化指标计算",
  "quant:wacc": "WACC 资本成本模型",
  "quant:dcf": "DCF 现金流估值模型",
  "quant:risk": "量化风险回撤模型",
  "quant:relative": "相对风险收益模型",
  "quant:series": "价格序列与收益率对齐",
  "quant:screen": "同业财务筛选模型",
  "quant:indicators": "技术趋势指标模型",
  "quant:correlation": "跨资产相关性矩阵",
  "quant:portfolio": "组合风险评估模型",
  "quant:portfolio_risk": "组合风险评估模型",
  "quant:optimize": "组合权重优化模型",
  "quant:optimize_portfolio": "组合权重优化模型",
  polymarket: "Polymarket 预测市场",
  BLS: "美国劳工统计局 (BLS)",
  Treasury: "美国财政部国债收益率",
  macro: "宏观经济数据",
};

const TOOL_LABELS: Record<string, string> = {
  longport_financial_report_latest: "Longbridge 财务报表",
  longport_financial_report: "Longbridge 财务报表",
  longport_financial_report_key_metrics: "Longbridge 财务报表",
  longport_filings: "Longbridge 监管公告",
  longport_filing_detail: "Longbridge 监管公告",
  longport_quote: "Longbridge 实时行情",
  longport_static_info: "Longbridge 公司概况",
  longport_candlesticks: "Longbridge K 线行情",
  longport_depth: "Longbridge 盘口深度",
  longport_trades: "Longbridge 逐笔成交",
  longport_capital_flow: "Longbridge 资金流向",
  longport_capital_distribution: "Longbridge 资金分布",
  longport_calc_indexes: "Longbridge 估值指标",
  yahoo_quote: "Yahoo 实时行情",
  yahoo_price_history: "Yahoo 历史行情",
  yahoo_profile: "Yahoo 公司概况",
  yahoo_estimates: "Yahoo 盈利预期",
  yahoo_comps: "Yahoo 同业估值",
  yahoo_find_instrument: "证券标的检索",
  yahoo_news: "Yahoo 财经新闻",
  yahoo_corporate_actions: "Yahoo 公司行动",
  eastmoney_fund_flow: "东方财富主力资金流",
  cn_hk_fundamentals: "东方财富财务指标",
  cn_hk_announcements: "东方财富公司公告",
};

const YAHOO_TITLE_LABELS: Record<string, string> = {
  Quote: "Yahoo 实时行情",
  Profile: "Yahoo 公司概况",
  "Price History": "Yahoo 历史行情",
  Estimates: "Yahoo 盈利预期",
  Comps: "Yahoo 同业估值",
  "Corporate Actions": "Yahoo 公司行动",
  Summary: "Yahoo 财务摘要",
  Fundamentals: "Yahoo 基本面数据",
  Research: "Yahoo 研报预期",
};

const MARKET_PROVIDER_TITLE_LABELS: Record<string, Record<string, string>> = {
  "tencent finance": {
    Quote: "腾讯实时行情",
    "Price History": "腾讯历史行情",
  },
  eastmoney: {
    Quote: "东方财富实时行情",
    "Price History": "东方财富历史行情",
    "Fund Flow": "东方财富主力资金流",
    Fundamentals: "东方财富财务指标",
    Announcements: "东方财富公司公告",
  },
  "sina finance": {
    "Price History": "新浪美股日线行情",
  },
  okx: {
    Quote: "OKX 实时行情",
    "Price History": "OKX 历史行情",
  },
  binance: {
    Quote: "Binance 实时行情",
    "Price History": "Binance 历史行情",
  },
};

export function localizeSourceName(source: string): string {
  const clean = sanitizeDisplayText(source).trim();
  if (!clean) return "参考数据源";
  if (SOURCE_LABELS[clean]) return SOURCE_LABELS[clean];
  if (TOOL_LABELS[clean]) return TOOL_LABELS[clean];
  if (clean.startsWith("longport:") || clean.startsWith("longport_")) {
    return "Longbridge 数据源";
  }
  if (clean.startsWith("sec:") || clean.startsWith("sec_")) {
    return "SEC 监管数据";
  }
  if (clean.startsWith("edgar:") || clean.startsWith("edgar_")) {
    return "SEC EDGAR 监管数据";
  }
  if (clean.startsWith("fred:") || clean.startsWith("fred_")) {
    return "美联储经济数据 (FRED)";
  }
  if (clean.startsWith("fmp:") || clean.startsWith("fmp_")) {
    return "FMP 财务数据";
  }
  if (clean.startsWith("web:") || clean.startsWith("web_") || clean.startsWith("search:")) {
    return "公开网络检索";
  }
  if (clean.startsWith("yahoo:") || clean.startsWith("yahoo_")) {
    return "Yahoo Finance";
  }
  if (clean.startsWith("tencent:") || clean.startsWith("tencent_")) {
    return "腾讯行情";
  }
  if (clean.startsWith("eastmoney:") || clean.startsWith("eastmoney_")) {
    return "东方财富";
  }
  if (clean.startsWith("ths_fuyao:") || clean.startsWith("ths_fuyao_")) {
    return "同花顺扶摇";
  }
  if (clean.startsWith("sina:") || clean.startsWith("sina_")) {
    return "新浪财经";
  }
  if (clean.startsWith("okx:") || clean.startsWith("okx_")) {
    return "OKX 行情";
  }
  if (clean.startsWith("binance:") || clean.startsWith("binance_")) {
    return "Binance 行情";
  }
  if (clean.startsWith("quant:") || clean.startsWith("quant_")) {
    return "量化计算模型";
  }
  if (clean.startsWith("polymarket:")) return "Polymarket 预测市场";
  if (clean.startsWith("macro:")) return "宏观经济数据";
  if (clean.startsWith("specialist:")) return "专项深度分析";
  if (/^[a-z0-9-]+[:_][a-z0-9_:-]+$/i.test(clean)) return "外部数据源";
  return clean;
}

export function localizeEvidenceTitle(title: string, source?: string): string {
  const clean = sanitizeDisplayText(title).trim();
  if (!clean) return source ? localizeSourceName(source) : "参考来源";

  const toolSuffixMatch = clean.match(/^([a-z][a-z0-9_]+)\s+(data gap|data|error)$/i);
  if (toolSuffixMatch) {
    const rawTool = (toolSuffixMatch[1] ?? "").toLowerCase();
    const suffixKind = (toolSuffixMatch[2] ?? "").toLowerCase();
    const baseLabel = TOOL_LABELS[rawTool] ?? localizeSourceName(rawTool);
    return suffixKind === "data gap" || suffixKind === "error"
      ? `${baseLabel}（数据缺口）`
      : baseLabel;
  }

  const lowerClean = clean.toLowerCase();
  if (TOOL_LABELS[lowerClean]) {
    return TOOL_LABELS[lowerClean];
  }
  if (lowerClean.startsWith("ths_fuyao_") || lowerClean.startsWith("ths_fuyao:")) {
    return "同花顺扶摇";
  }

  const yahooTickerMatch = clean.match(/^Yahoo Finance\s+([^:]+):\s*(.+)$/i);
  if (yahooTickerMatch) {
    const rawKind = (yahooTickerMatch[1] ?? "").trim();
    const symbol = (yahooTickerMatch[2] ?? "").trim();
    const mappedKind = YAHOO_TITLE_LABELS[rawKind] ?? `Yahoo ${rawKind}`;
    return symbol ? `${mappedKind} · ${symbol}` : mappedKind;
  }

  const marketTickerMatch = clean.match(
    /^(Tencent Finance|Eastmoney|Sina Finance|OKX|Binance)\s+([^:]+):\s*(.+)$/i,
  );
  if (marketTickerMatch) {
    const rawProvider = (marketTickerMatch[1] ?? "").trim().toLowerCase();
    const rawKind = (marketTickerMatch[2] ?? "").trim();
    const symbol = (marketTickerMatch[3] ?? "").trim();
    const mappedKind =
      MARKET_PROVIDER_TITLE_LABELS[rawProvider]?.[rawKind] ??
      `${localizeSourceName(rawProvider.split(" ")[0] ?? rawProvider)} ${rawKind}`;
    return symbol ? `${mappedKind} · ${symbol}` : mappedKind;
  }

  if (clean === "Yahoo Finance News Metadata") return "Yahoo 财经新闻资讯";
  if (clean === "Yahoo Finance Instrument Search") return "Yahoo 证券标的检索";
  if (clean === "Eastmoney Instrument Search") return "东方财富证券标的检索";
  if (clean === "Yahoo Finance Market View") return "Yahoo 市场概览";

  const riskMatch = clean.match(/^Risk Metrics(?:\s*\((.+)\))?$/i);
  if (riskMatch) {
    const detail = riskMatch[1]?.trim();
    return detail ? `量化风险回撤模型 · ${detail}` : "量化风险回撤模型";
  }
  const techMatch = clean.match(/^Technical Indicators(?:\s*\((.+)\))?$/i);
  if (techMatch) {
    const detail = techMatch[1]?.trim();
    return detail ? `技术趋势指标模型 · ${detail}` : "技术趋势指标模型";
  }
  const relMatch = clean.match(/^Relative Risk(?:\s*\((.+)\))?$/i);
  if (relMatch) {
    const detail = relMatch[1]?.trim();
    return detail ? `相对风险收益模型 · ${detail}` : "相对风险收益模型";
  }
  const corrMatch = clean.match(/^Correlation Matrix(?:\s*\((.+)\))?$/i);
  if (corrMatch) {
    const detail = corrMatch[1]?.trim();
    return detail ? `跨资产相关性矩阵 · ${detail}` : "跨资产相关性矩阵";
  }
  if (/^Portfolio Optimization(?:\s*\((.+)\))?$/i.test(clean)) return "组合权重优化模型";
  if (/^Portfolio Risk Analysis$/i.test(clean)) return "组合风险评估模型";
  if (/^DCF Valuation$/i.test(clean)) return "DCF 现金流估值模型";
  if (/^WACC Calculation$/i.test(clean)) return "WACC 资本成本测算";
  if (/^Expression Calculation$/i.test(clean)) return "财务指标精确计算";
  if (/^Sector Financial Screen$/i.test(clean)) return "同业财务筛选对比";
  if (/^(?:Aligned Series(?: & Returns)?|Simple Returns)$/i.test(clean)) {
    return "价格序列与收益率对齐";
  }

  return clean;
}
</script>

<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDateTime } from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { computed } from "vue";

const props = defineProps<{ source: CitationSource; testId: string }>();
const emit = defineEmits<{ select: [source: CitationSource] }>();

const localizedTitle = computed(() =>
  localizeEvidenceTitle(props.source.title, props.source.source),
);
const localizedSource = computed(() => localizeSourceName(props.source.source));
const formattedDate = computed(
  () => formatDateTime(props.source.asOf, "YYYY-MM-DD") || sanitizeDisplayText(props.source.asOf),
);
</script>

<template>
  <TooltipProvider :delay-duration="150" :ignore-non-keyboard-focus="true">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          type="button"
          :data-testid="testId"
          :data-citation-n="source.n"
          :data-evidence-id="source.evidenceId"
          :aria-label="'查看证据 ' + source.n + ' ' + localizedTitle"
          class="ml-0.5 mr-px inline-flex -translate-y-0.5 items-center rounded border border-primary/20 bg-primary/[0.06] px-1 py-0 text-[10px] font-medium leading-[1.3] text-primary tabular-nums transition-colors hover:border-primary/45 hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="emit('select', source)"
        >[{{ source.n }}]</button>
      </TooltipTrigger>
      <TooltipContent
        :side-offset="6"
        class="w-72 max-w-[calc(100vw-2rem)] space-y-1.5 break-words rounded-xl border border-border/80 bg-popover p-3 text-popover-foreground shadow-md"
        :data-testid="'citation-preview-' + source.n"
      >
        <p class="text-xs font-semibold leading-snug text-foreground">
          [{{ source.n }}] {{ localizedTitle }}
        </p>
        <p class="text-[11px] text-muted-foreground tabular-nums">
          {{ localizedSource }} · {{ formattedDate }}
        </p>
        <p class="line-clamp-3 text-xs leading-relaxed text-foreground/85">
          {{ sanitizeDisplayText(source.summary) || '暂无摘要' }}
        </p>
        <p class="text-[11px] font-medium text-primary/90">点击查看完整数据</p>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
