import {
  type SpecialistActivityState,
  type ToolCallProgressItem,
  upsertSpecialistRunInList,
  upsertToolCallInList,
} from "@/composables/useBridgeClient";
import type { EvidenceRecordedEvent, SessionTurn, WorkbenchEvent } from "@anchor/shared";

export function researchProgress(events: readonly WorkbenchEvent[]) {
  const unique = [...new Map(events.map((event) => [event.seq, event])).values()].sort(
    (a, b) => a.seq - b.seq,
  );
  let tools: ToolCallProgressItem[] = [];
  let specialists: SpecialistActivityState[] = [];
  const evidence = new Map<string, EvidenceRecordedEvent>();
  for (const event of unique) {
    if (event.type === "tool.called") tools = upsertToolCallInList(tools, event);
    else if (event.type === "specialist.status")
      specialists = upsertSpecialistRunInList(specialists, event);
    else if (event.type === "evidence.recorded") evidence.set(event.evidenceId, event);
  }
  return {
    events: unique,
    tools,
    specialists,
    evidence: [...evidence.values()],
    legacy: tools.some((item) => item.callId === undefined),
  };
}

/** The first evidence event in the session identifies a newly recorded ID. An idempotent
 * re-fetch in a later turn still appears in that turn's activity, but adds no ledger row.
 * Earlier persisted reports cover legacy sessions whose first evidence event is absent.
 */
export function turnProgress(
  turn: SessionTurn,
  events: readonly WorkbenchEvent[],
  sessionTurns: readonly SessionTurn[] = [],
) {
  const sessionEvents = events.filter((event) => event.sessionId === turn.sessionId);
  const belongsToTurn = (event: WorkbenchEvent) =>
    event.turnId === turn.id || (event.turnId === undefined && turn.turnIndex === 1);
  const progress = researchProgress(sessionEvents.filter(belongsToTurn));
  const firstById = new Map<string, EvidenceRecordedEvent>();
  for (const event of sessionEvents) {
    if (event.type !== "evidence.recorded") continue;
    const first = firstById.get(event.evidenceId);
    if (!first || event.seq < first.seq) firstById.set(event.evidenceId, event);
  }
  const priorIds = new Set(
    sessionTurns
      .filter(
        (previous) => previous.sessionId === turn.sessionId && previous.turnIndex < turn.turnIndex,
      )
      .flatMap(
        (previous) => previous.report?.frozenEvidence.map((record) => record.evidenceId) ?? [],
      ),
  );
  const newEvidence = progress.evidence.filter((event) => {
    const first = firstById.get(event.evidenceId);
    return first && belongsToTurn(first) && !priorIds.has(event.evidenceId);
  });
  const complete =
    progress.events.some(
      (event) =>
        event.turnId === turn.id && event.type === "session.state" && event.status === "RUNNING",
    ) &&
    progress.events.some((event) => event.turnId === turn.id && event.type === "run.completed");
  const evidenceIds = new Set(newEvidence.map((event) => event.evidenceId));
  const reused = turn.report?.audit.validCitations.filter((id) => !evidenceIds.has(id)).length ?? 0;
  const parts: string[] = [];
  if (progress.legacy) parts.push("含历史工具事件，调用次数无法精确统计");
  else if (progress.tools.length || complete) parts.push(`已调用 ${progress.tools.length} 次工具`);
  if (progress.specialists.length) parts.push(`${progress.specialists.length} 项专家任务`);
  if (progress.evidence.length || complete) parts.push(`本轮新增 ${newEvidence.length} 条证据`);
  if (turn.turnIndex > 1 && complete && reused) parts.push(`复用 ${reused} 条引用证据`);
  return {
    ...progress,
    newEvidence,
    summary:
      parts.join(" · ") ||
      (turn.status === "RUNNING" ? "正在启动本地 AI 研究引擎..." : "研究过程与事件明细"),
  };
}
