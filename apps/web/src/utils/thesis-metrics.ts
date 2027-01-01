import type { MarketQuote, ThesisRecord } from "@anchor/shared";

export interface ThesisPerformance {
  available: boolean;
  returnPct: number | null;
  reason?: "no_baseline" | "no_quote" | "currency_mismatch";
}

/**
 * 严格同币种计算逻辑卡「研判至今涨跌幅」（百分比数值，如 15 表示 +15%）。
 * 跨币种（如 USDT 与 USD、HKD 与 USD）或基准价/现价无效时严禁计算。
 */
export function computeThesisPerformance(
  thesis: Pick<ThesisRecord, "baselinePrice" | "baselineCurrency">,
  currentQuote: Pick<MarketQuote, "price" | "currency"> | null,
): ThesisPerformance {
  if (
    thesis.baselinePrice === null ||
    !Number.isFinite(thesis.baselinePrice) ||
    thesis.baselinePrice <= 0 ||
    !thesis.baselineCurrency
  ) {
    return { available: false, returnPct: null, reason: "no_baseline" };
  }

  if (!currentQuote || !Number.isFinite(currentQuote.price) || currentQuote.price <= 0) {
    return { available: false, returnPct: null, reason: "no_quote" };
  }

  if (thesis.baselineCurrency !== currentQuote.currency) {
    return { available: false, returnPct: null, reason: "currency_mismatch" };
  }

  return {
    available: true,
    returnPct: ((currentQuote.price - thesis.baselinePrice) / thesis.baselinePrice) * 100,
  };
}
