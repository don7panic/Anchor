import type { SpecialistActivityState } from "@/composables/useBridgeClient";
import { type MetricView, metricView } from "@/utils/adapters/metric-context";
import { sanitizeDisplayText } from "@/utils/export-report";
import { isFiniteNumber } from "@/utils/format";
import { type PricePeriod, selectPriceWindow } from "@/utils/price-history";
import {
  type CitationAuditResult,
  type CitationSource,
  type MarketSnapshot,
  type ReportBundle,
  type ResearchOverview,
  type SpecialistRole,
  citationsOf,
} from "@anchor/shared";

export type Verdict = NonNullable<ResearchOverview["verdict"]>;
export type Analysis = NonNullable<ResearchOverview["analyses"]>[number];
export type Debate = NonNullable<ResearchOverview["debate"]>;
export type RiskExecution = NonNullable<ResearchOverview["riskExecution"]>;
type Claim = Debate["bullCase"][number];

export interface RiskCalculationView {
  evidenceId: string;
  title: string;
  priceHistory: History | undefined;
  priceBasis: "split_dividend_adjusted" | "unknown";
  provisional: boolean;
  metrics: MetricView[];
}
export type Quote = Extract<MarketSnapshot, { kind: "quote" }>;
export type History = Extract<MarketSnapshot, { kind: "history" }>;

const CONTROLLED_PRICE_HISTORY_SOURCES = new Set([
  "yahoo:price_history",
  "tencent:price_history",
  "eastmoney:price_history",
  "sina:price_history",
  "okx:price_history",
  "binance:price_history",
]);

export function isPriceHistorySource(source: string | undefined): boolean {
  return typeof source === "string" && CONTROLLED_PRICE_HISTORY_SOURCES.has(source);
}

export const DIMENSIONS = [
  { value: "fundamentals", label: "基本面" },
  { value: "technical", label: "技术面" },
  { value: "news", label: "新闻与事件" },
  { value: "sentiment", label: "市场情绪" },
] as const;
export const ROLE_LABELS: Record<SpecialistRole, string> = {
  equity: "基本面研究",
  macro: "宏观策略",
  quant: "量化分析",
  risk: "风险研究",
};
export interface MarketGroup {
  symbol: string;
  currency: string;
  quote?: Quote;
  histories: History[];
}
/** Pick a single source for the requested period. More observed days win, then
 * coverage span and recency. Each chart retains its own original as-of and citation. */
export function selectMarketHistory(
  histories: readonly History[],
  period: PricePeriod,
): History | undefined {
  const candidates = histories.map((history) => {
    const { points } = selectPriceWindow(
      history.series,
      period,
      history.marketDate ?? history.asOf,
    );
    const span =
      points.length > 1
        ? Date.parse(points.at(-1)?.date ?? "") - Date.parse(points[0]?.date ?? "")
        : 0;
    return { history, count: points.length, span };
  });
  return candidates.sort(
    (a, b) =>
      b.count - a.count ||
      b.span - a.span ||
      Date.parse(b.history.asOf) - Date.parse(a.history.asOf) ||
      a.history.evidenceId.localeCompare(b.history.evidenceId),
  )[0]?.history;
}
export interface AnalysisView {
  dimension: (typeof DIMENSIONS)[number]["value"];
  label: string;
  analysis: Analysis | undefined;
  metrics: MetricView[];
}

/** Keep the original audit numbering and use only frozen, same-session references. */
export function researchReportView(
  bundle: ReportBundle,
  options: {
    plan?: boolean;
    ticker?: string | null;
    portfolio?: boolean;
    specialists?: readonly SpecialistActivityState[];
  } = {},
  audit: CitationAuditResult = citationsOf(bundle.markdown, bundle.frozenEvidence),
) {
  const sources = audit.sources.filter(
    (source) =>
      bundle.sessionId &&
      bundle.audit.validCitations.includes(source.evidenceId) &&
      bundle.frozenEvidence.some(
        (record) =>
          record.evidenceId === source.evidenceId && record.sessionId === bundle.sessionId,
      ),
  );
  const valid =
    !options.plan &&
    !audit.missingCitations.length &&
    !bundle.audit.missingCitations.length &&
    sources.some((source) => source.kind === "data");
  const overview = valid ? bundle.researchOverview : undefined;
  const byId = new Map(sources.map((source) => [source.evidenceId, source]));
  const records = new Map(
    bundle.frozenEvidence
      .filter((record) => record.sessionId === bundle.sessionId && byId.has(record.evidenceId))
      .map((record) => [record.evidenceId, record]),
  );
  const requestedTicker = sanitizeDisplayText(options.ticker?.trim().toUpperCase() ?? "");
  const frozenDataById = new Map(
    bundle.frozenEvidence
      .filter((record) => record.sessionId === bundle.sessionId && record.kind === "data")
      .map((record) => [record.evidenceId, record]),
  );
  const derivedInputIds = new Set<string>();
  for (const record of records.values()) {
    const payload = record.rawPayload as Record<string, unknown> | null | undefined;
    if (Array.isArray(payload?.inputEvidenceIds)) {
      for (const id of payload.inputEvidenceIds) {
        if (typeof id === "string") derivedInputIds.add(id);
      }
    }
    if (typeof payload?.riskPriceHistoryEvidenceId === "string") {
      derivedInputIds.add(payload.riskPriceHistoryEvidenceId);
    }
  }
  const citedMarketSymbols = new Set<string>(
    (bundle.marketSnapshots ?? [])
      .filter((snapshot) => byId.get(snapshot.evidenceId)?.kind === "data")
      .map((snapshot) => snapshot.symbol),
  );
  if (requestedTicker) citedMarketSymbols.add(requestedTicker);

  const snapshots = valid
    ? (bundle.marketSnapshots ?? []).filter((snapshot) => {
        if (byId.get(snapshot.evidenceId)?.kind === "data") return true;
        // Allow same-session frozen controlled price history even if the report only cited derived quant metrics.
        if (snapshot.kind !== "history") return false;
        const frozenRecord = frozenDataById.get(snapshot.evidenceId);
        if (!frozenRecord || !isPriceHistorySource(frozenRecord.source)) return false;
        return citedMarketSymbols.has(snapshot.symbol) || derivedInputIds.has(snapshot.evidenceId);
      })
    : [];
  const supports = (ids: readonly string[]) =>
    ids.every((id) => byId.has(id)) && ids.some((id) => byId.get(id)?.kind !== "data_gap");
  const supportedClaims = (claims: readonly Claim[] = []) =>
    claims.filter((claim) => claim.text.trim() && supports(claim.evidenceIds));
  const debate = overview?.debate;
  const synthesis = debate?.synthesis;
  const risk = overview?.riskExecution;
  const riskMetricRefs = (risk?.riskMetricRefs ?? []).filter((id) =>
    ["data", "compute"].includes(byId.get(id)?.kind ?? ""),
  );
  const riskCalculations: RiskCalculationView[] = [];
  for (const id of new Set(riskMetricRefs)) {
    const record = records.get(id);
    if (record?.kind !== "compute" || record.source !== "quant:risk") continue;
    const payload = record.rawPayload as Record<string, unknown> | null | undefined;
    const drawdown = payload?.max_drawdown as { depth_pct?: unknown } | null | undefined;
    // Generic parameter references cannot establish where the consumed prices came from.
    const historyId = payload?.riskPriceHistoryEvidenceId;
    const input =
      Array.isArray(payload?.priceInputs) && payload.priceInputs.length === 1
        ? (payload.priceInputs[0] as {
            evidenceId?: unknown;
            priceBasis?: unknown;
            lastBarStatus?: unknown;
            observationCount?: unknown;
          })
        : undefined;
    const adjusted =
      input?.evidenceId === historyId && input?.priceBasis === "split_dividend_adjusted";
    const priceHistory =
      typeof historyId === "string" &&
      Array.isArray(payload?.inputEvidenceIds) &&
      payload.inputEvidenceIds.includes(historyId) &&
      isPriceHistorySource(records.get(historyId)?.source)
        ? snapshots.find(
            (snapshot): snapshot is History =>
              snapshot.kind === "history" &&
              snapshot.evidenceId === historyId &&
              (adjusted ? snapshot.adjustedSeries : snapshot.series)?.some(
                (point) => point.date === payload.from && point.close !== null,
              ) === true &&
              (adjusted ? snapshot.adjustedSeries : snapshot.series)?.some(
                (point) => point.date === payload.to && point.close !== null,
              ) === true &&
              (!adjusted ||
                snapshot.adjustedSeries?.filter(
                  (point) =>
                    point.date >= String(payload.from) &&
                    point.date <= String(payload.to) &&
                    point.close !== null,
                ).length === input?.observationCount),
          )
        : undefined;
    const values = [
      ["最大回撤", drawdown?.depth_pct],
      ["年化波动率", payload?.volatility_pct],
      ["单日 VaR (95%)", payload?.var_95_1d_pct],
      ["单日预期损失 (95%)", payload?.shortfall_95_1d_pct],
    ] as const;
    const metrics = values.flatMap(([label, value]) =>
      isFiniteNumber(value)
        ? [
            metricView(
              {
                label: priceHistory ? "历史".concat(label) : label,
                value,
                unit: "%",
                asOf: record.asOf,
                evidenceId: id,
              },
              records,
              snapshots,
            ),
          ]
        : [],
    );
    if (metrics.length) {
      riskCalculations.push({
        evidenceId: id,
        title: record.title,
        priceHistory,
        priceBasis: adjusted && priceHistory ? "split_dividend_adjusted" : "unknown",
        provisional: adjusted && input?.lastBarStatus === "provisional",
        metrics,
      });
    }
  }
  const verdict = overview?.verdict;
  const verifiedVerdict =
    verdict &&
    supports(verdict.evidenceIds) &&
    [verdict.theses, verdict.risks, verdict.thesisKillers].every(
      (claims) => claims?.every((claim) => supports(claim.evidenceIds)) ?? true,
    ) &&
    (sanitizeDisplayText(verdict.summary) ||
      verdict.rating != null ||
      verdict.positionPct != null ||
      verdict.confidence != null ||
      [verdict.theses, verdict.risks, verdict.thesisKillers].some((claims) =>
        claims?.some((claim) => sanitizeDisplayText(claim.text)),
      ))
      ? verdict
      : undefined;
  const dimensions: AnalysisView[] = DIMENSIONS.map(({ value, label }) => {
    const analysis = overview?.analyses?.find(
      (item) =>
        item.dimension === value &&
        supports(item.evidenceIds) &&
        (sanitizeDisplayText(item.summary) || item.stance != null || item.metrics?.length) &&
        (item.metrics?.every((metric) =>
          ["data", "compute"].includes(byId.get(metric.evidenceId)?.kind ?? ""),
        ) ??
          true) &&
        (!item.specialistRole ||
          item.evidenceIds.some(
            (id) =>
              byId.get(id)?.kind === "agent_report" &&
              byId.get(id)?.source === `specialist:${item.specialistRole}`,
          )),
    );
    return {
      dimension: value,
      label,
      analysis,
      metrics: (analysis?.metrics ?? []).map((metric) => metricView(metric, records, snapshots)),
    };
  });
  const grouped = new Map<string, MarketGroup>();
  if (valid) {
    for (const snapshot of snapshots) {
      const key = `${snapshot.symbol}:${snapshot.currency}`;
      const group = grouped.get(key) ?? {
        symbol: snapshot.symbol,
        currency: snapshot.currency,
        histories: [],
      };
      if (snapshot.kind === "history") group.histories.push(snapshot);
      else if (!group.quote || Date.parse(snapshot.asOf) > Date.parse(group.quote.asOf))
        group.quote = snapshot;
      grouped.set(key, group);
    }
  }
  const markets = [...grouped.values()].sort(
    (a, b) => Number(b.symbol === requestedTicker) - Number(a.symbol === requestedTicker),
  );
  const verifiedDebate = debate && {
    bullCase: supportedClaims(debate.bullCase),
    bearCase: supportedClaims(debate.bearCase),
    contentionPoints: supportedClaims(debate.contentionPoints),
    ...(synthesis?.text.trim() && supports(synthesis.evidenceIds) ? { synthesis } : {}),
  };
  const verifiedRisk = risk && {
    scenarios: risk.scenarios.filter(
      (scenario) => scenario.assumptions.trim() && supports(scenario.evidenceIds),
    ),
    rules: supportedClaims(risk.rules),
    riskMetricRefs,
  };
  const hasVerdict = Boolean(verifiedVerdict);
  const hasAnalysts = dimensions.some((item) => item.analysis !== undefined);
  const hasDebate = !!(
    verifiedDebate &&
    (verifiedDebate.bullCase.length ||
      verifiedDebate.bearCase.length ||
      verifiedDebate.contentionPoints.length ||
      verifiedDebate.synthesis)
  );
  const hasRisk = !!(
    verifiedRisk &&
    (verifiedRisk.scenarios.some(
      (scenario) =>
        verifiedRisk.scenarios.filter((item) => item.profile === scenario.profile).length === 1,
    ) ||
      verifiedRisk.rules.length ||
      riskCalculations.length)
  );
  const structured = hasVerdict || hasAnalysts || hasDebate || hasRisk;
  return {
    // A version-only overview or one with no usable modules must leave the Markdown visible.
    valid,
    structured,
    hasVerdict,
    hasAnalysts,
    hasDebate,
    hasRisk,
    verdict: verifiedVerdict,
    debate: hasDebate ? verifiedDebate : undefined,
    riskExecution: hasRisk ? verifiedRisk : undefined,
    riskCalculations,
    dimensions,
    markets,
    sources: valid ? sources : [],
    specialists: options.specialists ?? [],
    requestedTicker: options.portfolio ? "" : requestedTicker,
    singleSymbol:
      !options.portfolio && markets.length === 1 && markets[0]?.symbol === requestedTicker,
  };
}
