import { formatDateTime, formatPercent, formatPrice } from "@/utils/format";
import { computeThesisPerformance } from "@/utils/thesis-metrics";
import {
  type MarketQuote,
  type ThesisAssumptionStatus,
  type ThesisRating,
  type ThesisRecord,
  sanitizeMultiLine,
  sanitizeSingleLine,
} from "@anchor/shared";

const RATING_LABELS: Record<ThesisRating, string> = {
  buy: "买入",
  hold: "持有",
  neutral: "中性",
  avoid: "回避",
};

const ASSUMPTION_STATUS_LABELS: Record<ThesisAssumptionStatus, string> = {
  pending: "验证中",
  confirmed: "已兑现",
  challenged: "受挑战",
  invalidated: "已证伪",
};

function formatDisplayPrice(value: number, currency: string): string {
  return formatPrice(value, currency).replace(/\u00a0/g, " ");
}

/**
 * 构造「按最新数据一键复核」的中文结构化投研复核指令。
 * 严格隔离跨币种涨跌幅，不暴露任何底层协议或存储术语。
 */
export function buildThesisReviewPrompt(
  thesis: ThesisRecord,
  currentQuote: MarketQuote | null,
): string {
  const symbol = sanitizeSingleLine(thesis.symbol);
  const name = thesis.name ? sanitizeSingleLine(thesis.name) : "";
  const targetLabel = name ? `${symbol}（${name}）` : symbol;
  const ratingLabel = RATING_LABELS[thesis.rating];
  const performance = computeThesisPerformance(thesis, currentQuote);

  const lines: string[] = [
    `请基于最新市场行情、财报披露与重要新闻，对我此前沉淀的 ${targetLabel} 投资逻辑卡进行一次结构化复核。`,
    "",
    "【原研判快照】",
    `- 标的：${targetLabel}`,
    `- 原评级：${ratingLabel}`,
  ];

  if (thesis.baselineAt) {
    lines.push(`- 原研判时点：${formatDateTime(thesis.baselineAt)}`);
  }

  if (thesis.baselinePrice !== null && thesis.baselineCurrency) {
    lines.push(`- 原基准价：${formatDisplayPrice(thesis.baselinePrice, thesis.baselineCurrency)}`);
  } else {
    lines.push("- 原基准价：无基准价");
  }

  if (performance.available && currentQuote) {
    lines.push(
      `- 最新参考价：${formatDisplayPrice(currentQuote.price, currentQuote.currency)}（截止 ${formatDateTime(currentQuote.asOf)}）`,
    );
    lines.push(`- 研判至今涨跌幅：${formatPercent(performance.returnPct, true)}`);
  } else if (performance.reason === "currency_mismatch" && currentQuote) {
    lines.push(
      `- 最新参考价：${formatDisplayPrice(currentQuote.price, currentQuote.currency)}（与基准币种不一致，不计算涨跌幅）`,
    );
  }

  lines.push("", "【原核心逻辑】", sanitizeMultiLine(thesis.coreClaim));

  lines.push("", "【关键假设与当前状态】");
  if (thesis.assumptions.length === 0) {
    lines.push("- （暂无记录的关键假设）");
  } else {
    thesis.assumptions.forEach((item, index) => {
      const statusLabel = ASSUMPTION_STATUS_LABELS[item.status];
      const text = sanitizeSingleLine(item.text);
      const note = item.note ? sanitizeSingleLine(item.note) : "";
      const noteSuffix = note ? `（备注：${note}）` : "";
      lines.push(`${index + 1}. [${statusLabel}] ${text}${noteSuffix}`);
    });
  }

  lines.push("", "【失效红线】");
  if (thesis.killCriteria.length === 0) {
    lines.push("- （暂无预设失效红线）");
  } else {
    thesis.killCriteria.forEach((criterion, index) => {
      lines.push(`${index + 1}. ${sanitizeSingleLine(criterion)}`);
    });
  }

  lines.push(
    "",
    "【本次复核任务】",
    "1. 拉取该标的最新行情、近期财报及关键新闻催化，核对关键数据变化；",
    "2. 逐条核验上述关键假设的最新进展，给出「验证中 / 已兑现 / 受挑战 / 已证伪」判断及证据依据；",
    "3. 明确检查是否已经触及或逼近任意一条预设失效红线；",
    "4. 综合判断并给出「维持 / 上调 / 下调」评级建议、核心依据与下一步跟踪重点。",
  );

  return lines.join("\n");
}
