import { sanitizeDisplayText } from "@/utils/export-report";
import { formatFixed, formatNumber, formatPercent, isFiniteNumber } from "@/utils/format";
import type { PortfolioPosition, PortfolioSnapshot } from "@anchor/shared";

function cleanText(value: string): string {
  const stripped = sanitizeDisplayText(value);
  let out = "";
  for (let i = 0; i < stripped.length; i += 1) {
    const code = stripped.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : stripped[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

function formatPositionLine(pos: PortfolioPosition, fallbackCurrency: string): string {
  const symbol = cleanText(pos.symbol);
  const name = pos.name ? cleanText(pos.name) : "";
  const header = name ? `${symbol}（${name}）` : symbol;
  const currency = cleanText(pos.currency || fallbackCurrency);
  const currencySuffix = currency ? ` ${currency}` : "";

  const details: string[] = [];
  if (isFiniteNumber(pos.quantity)) {
    details.push(`${formatNumber(pos.quantity, 4)} 股`);
  }
  if (isFiniteNumber(pos.lastPrice)) {
    details.push(`现价 ${formatFixed(pos.lastPrice, 2)}${currencySuffix}`);
  }
  if (isFiniteNumber(pos.costPrice)) {
    details.push(`成本价 ${formatFixed(pos.costPrice, 2)}${currencySuffix}`);
  }
  if (isFiniteNumber(pos.marketValue)) {
    details.push(`市值 ${formatFixed(pos.marketValue, 2)}${currencySuffix}`);
  }
  if (isFiniteNumber(pos.weightPct)) {
    details.push(`权重 ${formatNumber(pos.weightPct, 2)}%`);
  }
  if (isFiniteNumber(pos.pnlPct)) {
    details.push(`累计盈亏 ${formatPercent(pos.pnlPct, true)}`);
  }

  return details.length > 0 ? `- ${header}：${details.join("，")}` : `- ${header}`;
}

/**
 * 构建首页「一键组合体检」提示词，包含当前全部持仓明细与资产汇总。
 * 空持仓时返回空字符串。
 */
export function buildPortfolioCheckupPrompt(portfolio: PortfolioSnapshot): string {
  if (!portfolio.positions.length) {
    return "";
  }

  const snapshotCurrency = portfolio.currency ? cleanText(portfolio.currency) : "";
  const currencySuffix = snapshotCurrency ? ` ${snapshotCurrency}` : "";
  const lines: string[] = ["请结合 /portfolio-review 框架，对我的当前投资组合进行全面体检。"];

  const summaryParts: string[] = [];
  if (isFiniteNumber(portfolio.totalMarketValue)) {
    summaryParts.push(`总市值 ${formatFixed(portfolio.totalMarketValue, 2)}${currencySuffix}`);
  }
  if (isFiniteNumber(portfolio.cashBalance)) {
    summaryParts.push(`现金余额 ${formatFixed(portfolio.cashBalance, 2)}${currencySuffix}`);
  }
  if (summaryParts.length > 0) {
    lines.push("", `组合概览：${summaryParts.join("，")}。`);
  }

  lines.push("", `持仓明细（共 ${portfolio.positions.length} 只）：`);
  for (const pos of portfolio.positions) {
    lines.push(formatPositionLine(pos, snapshotCurrency));
  }

  lines.push(
    "",
    "请重点从以下四个维度完成诊断并给出可执行建议：",
    "1. 仓位集中度与相关性风险；",
    "2. 单标的波动与风险贡献占比；",
    "3. 历史最大回撤与尾部风险；",
    "4. 具体调仓与风控建议。",
  );

  return lines.join("\n");
}
