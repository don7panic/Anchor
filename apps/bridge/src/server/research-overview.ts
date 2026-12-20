import {
  type EvidenceRecord,
  type ReportBundle,
  type ResearchOverview,
  citationsOf,
  citedIds,
  researchOverviewSchema,
} from "@anchor/shared";
import { INDICATORS } from "../mcp/compute/limits.js";
import { marketEvidenceSnapshot } from "./market-snapshot.js";

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Only the native RSI latest observation is eligible for public indicator projection. */
export function rsiObservations(record: EvidenceRecord) {
  if (record.kind !== "compute" || record.source !== "quant:indicators") return [];
  const results = object(record.rawPayload)?.results;
  if (!Array.isArray(results) || results.length > INDICATORS.perCall) return [];
  return results.flatMap((entry: unknown) => {
    const result = object(entry);
    const periods = result?.periods;
    if (
      result?.name !== "rsi" ||
      !Array.isArray(periods) ||
      periods.length !== 1 ||
      typeof periods[0] !== "number" ||
      !Number.isInteger(periods[0]) ||
      periods[0] < 1 ||
      periods[0] > INDICATORS.maxPeriod ||
      !Array.isArray(result.lines) ||
      result.lines.length !== 1
    )
      return [];
    const period = periods[0];
    const column = `rsi_${period}`;
    const line = object(result.lines[0]);
    const latest = object(line?.latest);
    if (
      line?.column !== column ||
      typeof latest?.value !== "number" ||
      !Number.isFinite(latest.value) ||
      latest.value < 0 ||
      latest.value > 100 ||
      typeof latest.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(latest.date)
    )
      return [];
    const date = new Date(latest.date);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== latest.date)
      return [];
    return [
      {
        name: "rsi" as const,
        periods: [period],
        lines: [{ column, latest: { value: latest.value, date: latest.date } }],
      },
    ];
  });
}

// Match observations to a known provider field, including units and time. Unsupported
// metrics remain available in the Markdown and citation drawer.
function matchesMetric(
  metric: NonNullable<NonNullable<ResearchOverview["analyses"]>[number]["metrics"]>[number],
  record: EvidenceRecord,
): boolean {
  if (!record.rawPayload || typeof record.rawPayload !== "object") return false;
  const payload = record.rawPayload as Record<string, unknown>;
  if (record.kind === "data" && record.source === "yahoo:quote") {
    const snapshot = marketEvidenceSnapshot(record);
    if (snapshot?.kind !== "quote") return false;
    const units: Record<string, string> = {
      price: snapshot.currency,
      changePercent: "%",
      marketCap: snapshot.currency,
      trailingPE: "x",
      fiftyTwoWeekLow: snapshot.currency,
      fiftyTwoWeekHigh: snapshot.currency,
    };
    const values: Record<string, unknown> = snapshot.quote;
    return (
      Object.hasOwn(units, metric.label) &&
      units[metric.label] === metric.unit &&
      values[metric.label] === metric.value &&
      snapshot.asOf === metric.asOf
    );
  }
  if (record.kind === "data" && record.source === "sec:company_facts") {
    const metrics = payload.metrics;
    if (!metrics || typeof metrics !== "object" || !Object.hasOwn(metrics, metric.label))
      return false;
    const fact = (metrics as Record<string, unknown>)[metric.label];
    if (!fact || typeof fact !== "object") return false;
    const observation = fact as Record<string, unknown>;
    return (
      ["revenue", "netIncome", "operatingCashFlow", "capex", "totalDebt", "cash"].includes(
        metric.label,
      ) &&
      observation.value === metric.value &&
      observation.unit === metric.unit &&
      observation.end === metric.asOf
    );
  }
  if (record.kind === "compute" && record.source.startsWith("quant:")) {
    if (record.asOf !== metric.asOf) return false;
    if (record.source === "quant:risk" && metric.label === "depth_pct") {
      return metric.unit === "%" && object(payload.max_drawdown)?.depth_pct === metric.value;
    }
    if (record.source === "quant:indicators" && metric.label.startsWith("rsi_")) {
      return (
        metric.unit === "pure" &&
        rsiObservations(record).some((result) =>
          result.lines.some(
            (line) => line.column === metric.label && line.latest.value === metric.value,
          ),
        )
      );
    }
    const percentMetrics = [
      "total_return_pct",
      "annualized_return_pct",
      "volatility_pct",
      "volatility_20d_pct",
      "var_95_1d_pct",
      "shortfall_95_1d_pct",
      "wacc_pct",
      "cost_of_equity_pct",
      "after_tax_cost_of_debt_pct",
      "terminal_share_pct",
      "vs_market_cap_pct",
    ];
    const unit = percentMetrics.includes(metric.label)
      ? "%"
      : ["sharpe", "correlation"].includes(metric.label)
        ? "pure"
        : undefined;
    return unit === metric.unit && payload[metric.label] === metric.value;
  }
  return false;
}

/** Only the final Markdown's audited, frozen, same-session references may support metadata. */
export function validatedOverview(
  value: unknown,
  bundle: ReportBundle,
): ResearchOverview | undefined {
  const parsed = researchOverviewSchema.safeParse(value);
  if (!parsed.success || !bundle.sessionId) return undefined;
  const audit = citationsOf(bundle.markdown, bundle.frozenEvidence);
  if (audit.missingCitations.length || bundle.audit.missingCitations.length) return undefined;
  const allowed = new Map(
    bundle.frozenEvidence
      .filter(
        (record) =>
          record.sessionId === bundle.sessionId &&
          audit.validCitations.includes(record.evidenceId) &&
          bundle.audit.validCitations.includes(record.evidenceId),
      )
      .map((record) => [record.evidenceId, record]),
  );
  if (![...allowed.values()].some((record) => record.kind === "data")) return undefined;
  const overview = parsed.data;
  if (citedIds(JSON.stringify(overview)).some((id) => !allowed.has(id))) return undefined;
  const validRefs = (ids: readonly string[]) => ids.every((id) => allowed.has(id));
  const support = (ids: readonly string[]) =>
    validRefs(ids) && ids.some((id) => allowed.get(id)?.kind !== "data_gap");
  const validClaims = (claims: readonly { evidenceIds: string[] }[] = []) =>
    claims.every((claim) => support(claim.evidenceIds));
  const { verdict, analyses, debate, riskExecution } = overview;
  if (
    verdict &&
    (!support(verdict.evidenceIds) ||
      !validClaims(verdict.theses) ||
      !validClaims(verdict.risks) ||
      !validClaims(verdict.thesisKillers))
  )
    return undefined;
  if (
    analyses?.some(
      (item) =>
        !support(item.evidenceIds) ||
        (item.specialistRole !== undefined &&
          !item.evidenceIds.some(
            (id) =>
              allowed.get(id)?.kind === "agent_report" &&
              allowed.get(id)?.source === `specialist:${item.specialistRole}`,
          )) ||
        item.metrics?.some((metric) => {
          const record = allowed.get(metric.evidenceId);
          return !record || !matchesMetric(metric, record);
        }),
    )
  )
    return undefined;
  if (
    debate &&
    (!validClaims(debate.bullCase) ||
      !validClaims(debate.bearCase) ||
      !validClaims(debate.contentionPoints) ||
      (debate.synthesis && !support(debate.synthesis.evidenceIds)))
  )
    return undefined;
  if (
    riskExecution &&
    (!riskExecution.scenarios.every((item) => support(item.evidenceIds)) ||
      !validClaims(riskExecution.rules) ||
      riskExecution.riskMetricRefs?.some(
        (id) => !["data", "compute"].includes(allowed.get(id)?.kind ?? ""),
      ))
  )
    return undefined;
  return overview;
}
