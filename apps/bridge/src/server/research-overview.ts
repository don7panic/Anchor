import {
  type EvidenceRecord,
  type ReportBundle,
  type ResearchOverview,
  analysisSchema,
  citationsOf,
  citedIds,
  debateSchema,
  researchOverviewSchema,
  riskExecutionSchema,
  verdictSchema,
} from "@anchor/shared";
import { INDICATORS } from "../mcp/compute/limits.js";
import { CONTROLLED_QUOTE_SOURCES } from "../mcp/providers/market-router.js";
import { marketEvidenceSnapshot } from "./market-snapshot.js";

const TOP_LEVEL_OVERVIEW_KEYS = new Set([
  "version",
  "verdict",
  "analyses",
  "debate",
  "riskExecution",
]);

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const RATING_ALIASES: Record<string, "buy" | "hold" | "avoid" | "neutral"> = {
  buy: "buy",
  买入: "buy",
  增持: "buy",
  strong_buy: "buy",
  "strong buy": "buy",
  outperform: "buy",
  hold: "hold",
  持有: "hold",
  观望: "hold",
  avoid: "avoid",
  回避: "avoid",
  卖出: "avoid",
  减持: "avoid",
  sell: "avoid",
  underperform: "avoid",
  neutral: "neutral",
  中性: "neutral",
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function matchesAsOf(recordAsOf: string, metricAsOf: string): boolean {
  if (recordAsOf === metricAsOf) return true;
  if (ISO_DATE_ONLY_RE.test(metricAsOf) && recordAsOf.startsWith(`${metricAsOf}T`)) {
    return true;
  }
  return false;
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
      !ISO_DATE_ONLY_RE.test(latest.date)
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
  if (record.kind === "data" && CONTROLLED_QUOTE_SOURCES.has(record.source)) {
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
      matchesAsOf(snapshot.asOf, metric.asOf)
    );
  }
  if (record.kind === "compute" && record.source.startsWith("quant:")) {
    if (!matchesAsOf(record.asOf, metric.asOf)) return false;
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

function normalizeRating(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const normalized = RATING_ALIASES[raw.trim().toLowerCase()];
  return normalized ?? raw;
}

/**
 * Validates `<anchor-overview>` against audited, frozen, same-session references.
 * Performs module-level and item-level graceful pruning: invalid claims, metrics, or
 * modules are stripped without discarding sibling valid modules, while strictly
 * upholding AGENTS.md §1.6 citation and value audit invariants.
 */
export function validatedOverview(
  value: unknown,
  bundle: ReportBundle,
): ResearchOverview | undefined {
  const raw = object(value);
  if (!raw || !bundle.sessionId) return undefined;
  if (raw.version !== undefined && raw.version !== 1) return undefined;
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_OVERVIEW_KEYS.has(key)) return undefined;
  }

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

  const validRefs = (ids: readonly string[]) => ids.every((id) => allowed.has(id));
  const support = (ids: readonly string[]) =>
    validRefs(ids) && ids.some((id) => allowed.get(id)?.kind !== "data_gap");
  const hasDisallowedCitation = (candidate: unknown) =>
    citedIds(JSON.stringify(candidate)).some((id) => !allowed.has(id));

  const filterClaimArray = (
    rawList: unknown,
    maxLen = 20,
  ): { items: Array<{ text: string; evidenceIds: string[] }>; hadInput: boolean } | undefined => {
    if (!Array.isArray(rawList)) return undefined;
    const items: Array<{ text: string; evidenceIds: string[] }> = [];
    for (const entry of rawList) {
      if (items.length >= maxLen) break;
      const obj = object(entry);
      if (!obj || typeof obj.text !== "string" || !Array.isArray(obj.evidenceIds)) continue;
      const ids = obj.evidenceIds.filter((id): id is string => typeof id === "string");
      if (ids.length === 0 || ids.length !== obj.evidenceIds.length) continue;
      if (!support(ids) || hasDisallowedCitation(obj)) continue;
      items.push({ text: obj.text, evidenceIds: ids });
    }
    return { items, hadInput: rawList.length > 0 };
  };

  const result: ResearchOverview = { version: 1 };
  let requestedModules = 0;
  let keptModules = 0;

  // 1. Verdict module
  if (raw.verdict !== undefined) {
    requestedModules++;
    const rawVerdict = object(raw.verdict);
    if (rawVerdict) {
      const candidate: Record<string, unknown> = { ...rawVerdict };
      if (candidate.rating !== undefined) {
        candidate.rating = normalizeRating(candidate.rating);
      }
      if (rawVerdict.theses !== undefined) {
        const filtered = filterClaimArray(rawVerdict.theses, 3);
        candidate.theses =
          filtered && (filtered.items.length > 0 || !filtered.hadInput)
            ? filtered.items
            : undefined;
      }
      if (rawVerdict.risks !== undefined) {
        const filtered = filterClaimArray(rawVerdict.risks);
        candidate.risks =
          filtered && (filtered.items.length > 0 || !filtered.hadInput)
            ? filtered.items
            : undefined;
      }
      if (rawVerdict.thesisKillers !== undefined) {
        const filtered = filterClaimArray(rawVerdict.thesisKillers);
        candidate.thesisKillers =
          filtered && (filtered.items.length > 0 || !filtered.hadInput)
            ? filtered.items
            : undefined;
      }
      const parsedVerdict = verdictSchema.safeParse(candidate);
      if (
        parsedVerdict.success &&
        support(parsedVerdict.data.evidenceIds) &&
        !hasDisallowedCitation(parsedVerdict.data)
      ) {
        result.verdict = parsedVerdict.data;
        keptModules++;
      }
    }
  }

  // 2. Analyses module (item-level & metric-level pruning)
  if (raw.analyses !== undefined) {
    requestedModules++;
    if (Array.isArray(raw.analyses)) {
      const seenDimensions = new Set<string>();
      const validAnalyses: NonNullable<ResearchOverview["analyses"]> = [];
      for (const rawEntry of raw.analyses) {
        if (validAnalyses.length >= 4) break;
        const entry = object(rawEntry);
        if (!entry) continue;
        const candidate: Record<string, unknown> = { ...entry };
        if (Array.isArray(entry.metrics)) {
          const keptMetrics: NonNullable<
            NonNullable<ResearchOverview["analyses"]>[number]["metrics"]
          > = [];
          for (const rawMetric of entry.metrics) {
            const mObj = object(rawMetric);
            if (!mObj) continue;
            const probe = analysisSchema.shape.metrics.safeParse([mObj]);
            if (!probe.success || !probe.data || probe.data.length !== 1) continue;
            const metric = probe.data[0];
            if (!metric) continue;
            const record = allowed.get(metric.evidenceId);
            if (!record || !matchesMetric(metric, record)) continue;
            keptMetrics.push(metric);
          }
          candidate.metrics = keptMetrics.length > 0 ? keptMetrics : undefined;
        }
        const parsedItem = analysisSchema.safeParse(candidate);
        if (!parsedItem.success) continue;
        const item = parsedItem.data;
        if (seenDimensions.has(item.dimension)) continue;
        if (!support(item.evidenceIds) || hasDisallowedCitation(item)) continue;
        if (
          item.specialistRole !== undefined &&
          !item.evidenceIds.some(
            (id) =>
              allowed.get(id)?.kind === "agent_report" &&
              allowed.get(id)?.source === `specialist:${item.specialistRole}`,
          )
        ) {
          continue;
        }
        seenDimensions.add(item.dimension);
        validAnalyses.push(item);
      }
      if (validAnalyses.length > 0) {
        result.analyses = validAnalyses;
        keptModules++;
      }
    }
  }

  // 3. Debate module (default missing bullCase/bearCase to [] + claim-level pruning)
  if (raw.debate !== undefined) {
    requestedModules++;
    const rawDebate = object(raw.debate);
    if (rawDebate) {
      const bull = filterClaimArray(rawDebate.bullCase ?? []);
      const bear = filterClaimArray(rawDebate.bearCase ?? []);
      const contention =
        rawDebate.contentionPoints !== undefined
          ? filterClaimArray(rawDebate.contentionPoints)
          : undefined;
      let synthesis: { text: string; evidenceIds: string[] } | undefined;
      const hadSynthesis = rawDebate.synthesis !== undefined;
      if (hadSynthesis) {
        const filteredSynth = filterClaimArray([rawDebate.synthesis], 1);
        synthesis = filteredSynth?.items[0];
      }
      const bullItems = bull?.items ?? [];
      const bearItems = bear?.items ?? [];
      const hadAnyInput =
        Boolean(bull?.hadInput) ||
        Boolean(bear?.hadInput) ||
        Boolean(contention?.hadInput) ||
        hadSynthesis ||
        (rawDebate.bullCase !== undefined && bull === undefined) ||
        (rawDebate.bearCase !== undefined && bear === undefined);
      const hasAnyKept =
        bullItems.length > 0 ||
        bearItems.length > 0 ||
        Boolean(contention && contention.items.length > 0) ||
        synthesis !== undefined;

      const candidate: Record<string, unknown> = {
        ...rawDebate,
        bullCase: bullItems,
        bearCase: bearItems,
      };
      if (rawDebate.contentionPoints !== undefined) {
        candidate.contentionPoints =
          contention && (contention.items.length > 0 || !contention.hadInput)
            ? contention.items
            : undefined;
      }
      if (hadSynthesis) {
        candidate.synthesis = synthesis;
      }

      const parsedDebate = debateSchema.safeParse(candidate);
      if (
        parsedDebate.success &&
        !hasDisallowedCitation(parsedDebate.data) &&
        (!hadAnyInput || hasAnyKept)
      ) {
        result.debate = parsedDebate.data;
        keptModules++;
      }
    }
  }

  // 4. RiskExecution module (default missing scenarios to [] + item-level pruning)
  if (raw.riskExecution !== undefined) {
    requestedModules++;
    const rawRisk = object(raw.riskExecution);
    if (rawRisk) {
      const rawScenarios = Array.isArray(rawRisk.scenarios) ? rawRisk.scenarios : [];
      const keptScenarios: NonNullable<ResearchOverview["riskExecution"]>["scenarios"] = [];
      for (const rawScenario of rawScenarios) {
        if (keptScenarios.length >= 3) break;
        const probe = riskExecutionSchema.shape.scenarios.safeParse([rawScenario]);
        if (!probe.success || probe.data.length !== 1) continue;
        const scenario = probe.data[0];
        if (!scenario) continue;
        if (!support(scenario.evidenceIds) || hasDisallowedCitation(scenario)) continue;
        keptScenarios.push(scenario);
      }

      const rules = rawRisk.rules !== undefined ? filterClaimArray(rawRisk.rules) : undefined;
      const hadRefs = Array.isArray(rawRisk.riskMetricRefs);
      const keptRefs = hadRefs
        ? (rawRisk.riskMetricRefs as unknown[]).filter(
            (id): id is string =>
              typeof id === "string" && ["data", "compute"].includes(allowed.get(id)?.kind ?? ""),
          )
        : undefined;

      const hadAnyInput =
        rawScenarios.length > 0 ||
        Boolean(rules?.hadInput) ||
        (hadRefs && (rawRisk.riskMetricRefs as unknown[]).length > 0);
      const hasAnyKept =
        keptScenarios.length > 0 ||
        Boolean(rules && rules.items.length > 0) ||
        Boolean(keptRefs && keptRefs.length > 0);

      const candidate: Record<string, unknown> = {
        ...rawRisk,
        scenarios: keptScenarios,
      };
      if (rawRisk.rules !== undefined) {
        candidate.rules =
          rules && (rules.items.length > 0 || !rules.hadInput) ? rules.items : undefined;
      }
      if (hadRefs) {
        candidate.riskMetricRefs = keptRefs && keptRefs.length > 0 ? keptRefs : undefined;
      }

      const parsedRisk = riskExecutionSchema.safeParse(candidate);
      if (
        parsedRisk.success &&
        !hasDisallowedCitation(parsedRisk.data) &&
        (!hadAnyInput || hasAnyKept)
      ) {
        result.riskExecution = parsedRisk.data;
        keptModules++;
      }
    }
  }

  if (requestedModules > 0 && keptModules === 0) {
    return undefined;
  }

  const finalParsed = researchOverviewSchema.safeParse(result);
  return finalParsed.success ? finalParsed.data : undefined;
}
