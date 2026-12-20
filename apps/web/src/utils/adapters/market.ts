import type { MarketSnapshot, ReportBundle } from "@anchor/shared";

/** Frozen snapshots retain individual source IDs and as-of times. Never merge symbols or currencies. */
export function marketHistory(
  bundle: ReportBundle,
  ticker?: string | null,
): Extract<MarketSnapshot, { kind: "history" }>[] {
  if (!bundle.sessionId || bundle.audit.missingCitations.length) return [];
  const ids = new Set(bundle.audit.validCitations);
  const data = new Set(
    bundle.frozenEvidence
      .filter((record) => record.kind === "data" && record.sessionId === bundle.sessionId)
      .map((record) => record.evidenceId),
  );
  return (bundle.marketSnapshots ?? []).filter(
    (snapshot): snapshot is Extract<MarketSnapshot, { kind: "history" }> =>
      snapshot.kind === "history" &&
      ids.has(snapshot.evidenceId) &&
      data.has(snapshot.evidenceId) &&
      (!ticker || snapshot.symbol === ticker.trim().toUpperCase()),
  );
}
