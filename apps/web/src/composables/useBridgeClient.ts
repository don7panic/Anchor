import {
  type CancelSessionResponse,
  type CreateSessionRequest,
  type CreateTurnRequest,
  type CreateTurnResponse,
  type DatasourceConfig,
  type EvidenceRecord,
  type NormalizedErrorCode,
  type PreflightResponse,
  type ReportBundle,
  type ResearchSession,
  type SessionDetailResponse,
  type SessionStatus,
  type SessionTurn,
  type SessionTurnStatus,
  type SkillSummary,
  type SpecialistRole,
  type SpecialistStatus,
  type SpecialistStatusEvent,
  type ToolCalledEvent,
  type ToolDeniedEvent,
  type UpdateDatasourcesRequest,
  type WorkbenchEvent,
  type WsClientFrame,
  cancelSessionResponseSchema,
  createSessionResponseSchema,
  createTurnResponseSchema,
  datasourceConfigSchema,
  listSessionsResponseSchema,
  listSkillsResponseSchema,
  preflightResponseSchema,
  resumeSessionResponseSchema,
  sessionDetailResponseSchema,
  wsServerFrameSchema,
} from "@anchor/shared";
import { type ComputedRef, type Ref, computed, ref } from "vue";

export const LEGACY_TURN_KEY = "__legacy__" as const;

export interface ToolCallProgressItem {
  seq: number;
  turnId?: string;
  toolName: string;
  callId?: string;
  source?: string;
  status: "started" | "succeeded" | "failed";
  durationMs?: number;
  evidenceId?: string;
  timestamp: string;
}

export interface DeniedToolAlert {
  seq: number;
  turnId?: string;
  toolName: string;
  reason: string;
  serverName?: string;
  timestamp: string;
}

export interface SpecialistActivityState {
  subRunId: string;
  agent: SpecialistRole;
  label: string;
  brief: string;
  status: SpecialistStatus;
  turnId?: string;
  evidenceId?: string;
  durationMs?: number;
  error?: string;
  seq: number;
  updatedAt: string;
}

export type SpecialistRunItem = SpecialistActivityState;

export interface TurnStreamState {
  rawTrace: string;
  thoughtTrace: string;
  toolCalls: ToolCallProgressItem[];
  deniedTools: DeniedToolAlert[];
  specialistRuns: SpecialistActivityState[];
  runError: RunErrorState | null;
}

export interface RunErrorState {
  errorCode: NormalizedErrorCode;
  message: string;
  guidance?: string;
  recoverable?: boolean;
  timestamp: string;
}

export type WsConnectionStatus = "disconnected" | "connecting" | "connected" | "reconnecting";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface BridgeWebSocket {
  readonly readyState?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener?: (
    type: "open" | "message" | "close" | "error",
    listener: (event: unknown) => void,
  ) => void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: { data: unknown }) => void) | null;
  onclose?: ((event: unknown) => void) | null;
  onerror?: ((event: unknown) => void) | null;
}

export type WebSocketConstructor = new (url: string) => BridgeWebSocket;

export interface BridgeClientOptions {
  fetchImpl?: FetchLike;
  WebSocketImpl?: WebSocketConstructor;
  baseUrl?: string;
  wsUrl?: string;
  autoReconnect?: boolean;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
}

export class BridgeApiError extends Error {
  readonly status: number;
  readonly errorCode?: NormalizedErrorCode;
  readonly guidance?: string;

  constructor(
    message: string,
    status: number,
    options?: { errorCode?: NormalizedErrorCode; guidance?: string },
  ) {
    super(message);
    this.name = "BridgeApiError";
    this.status = status;
    if (options?.errorCode !== undefined) {
      this.errorCode = options.errorCode;
    }
    if (options?.guidance !== undefined) {
      this.guidance = options.guidance;
    }
  }
}

export interface BridgeClient {
  preflight: Ref<PreflightResponse | null>;
  sessions: Ref<ResearchSession[]>;
  activeSession: Ref<ResearchSession | null>;
  sessionStatus: Ref<SessionStatus>;
  turns: Ref<SessionTurn[]>;
  skills: Ref<SkillSummary[]>;
  events: Ref<WorkbenchEvent[]>;
  lastSeq: Ref<number>;
  toolCalls: Ref<ToolCallProgressItem[]>;
  deniedTools: Ref<DeniedToolAlert[]>;
  specialistRuns: Ref<SpecialistActivityState[]>;
  eventsByTurn: ComputedRef<Record<string, WorkbenchEvent[]>>;
  turnStreams: ComputedRef<Record<string, TurnStreamState>>;
  evidence: Ref<EvidenceRecord[]>;
  report: Ref<ReportBundle | null>;
  rawTrace: Ref<string>;
  thoughtTrace: Ref<string>;
  runError: Ref<RunErrorState | null>;
  datasources: Ref<DatasourceConfig | null>;
  wsStatus: Ref<WsConnectionStatus>;
  isLoading: Ref<boolean>;
  apiError: Ref<string | null>;
  authRequired: Ref<boolean>;

  fetchPreflight(): Promise<PreflightResponse>;
  fetchSkills(): Promise<SkillSummary[]>;
  listSessions(): Promise<ResearchSession[]>;
  createSession(req: CreateSessionRequest): Promise<ResearchSession>;
  createTurn(sessionId: string, req: CreateTurnRequest): Promise<CreateTurnResponse>;
  getSession(id: string): Promise<SessionDetailResponse>;
  resumeSession(id: string, agentId?: string): Promise<ResearchSession>;
  cancelSession(id: string): Promise<CancelSessionResponse>;
  getDatasources(): Promise<DatasourceConfig>;
  updateDatasources(req: UpdateDatasourcesRequest): Promise<DatasourceConfig>;

  connect(sessionId: string): void;
  disconnect(): void;
  sendPing(): void;
  ingestEvents(incoming: readonly WorkbenchEvent[]): void;
  resetSessionState(): void;
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function toWsUrlFromBase(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, "");
  if (normalized.startsWith("https://")) {
    return `wss://${normalized.slice("https://".length)}/ws`;
  }
  if (normalized.startsWith("http://")) {
    return `ws://${normalized.slice("http://".length)}/ws`;
  }
  return `${normalized}/ws`;
}

function resolveDefaultWsUrl(baseUrl: string): string {
  if (baseUrl) {
    return toWsUrlFromBase(baseUrl);
  }
  if (typeof window !== "undefined" && window.location?.host) {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/ws`;
  }
  return "ws://127.0.0.1:3847/ws";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractMessageData(rawEvent: unknown): unknown {
  if (isRecord(rawEvent) && "data" in rawEvent) {
    return rawEvent.data;
  }
  return rawEvent;
}

function resolveTurnBucketKey(
  turnId: string | undefined,
  turnList: readonly SessionTurn[],
): string {
  if (turnId !== undefined) {
    return turnId;
  }
  const latest = turnList[turnList.length - 1];
  return latest ? latest.id : LEGACY_TURN_KEY;
}

function upsertToolCallInList(
  list: readonly ToolCallProgressItem[],
  event: ToolCalledEvent,
): ToolCallProgressItem[] {
  const nextStatus = event.status ?? "started";
  const nextItem: ToolCallProgressItem = {
    seq: event.seq,
    toolName: event.toolName,
    status: nextStatus,
    timestamp: event.timestamp,
    ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
    ...(event.callId !== undefined ? { callId: event.callId } : {}),
    ...(event.source !== undefined ? { source: event.source } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.evidenceId !== undefined ? { evidenceId: event.evidenceId } : {}),
  };
  if (event.callId !== undefined) {
    const existingIdx = list.findIndex((item) => item.callId === event.callId);
    if (existingIdx >= 0) {
      const existing = list[existingIdx];
      const next = [...list];
      next[existingIdx] = {
        ...(existing?.turnId !== undefined && nextItem.turnId === undefined
          ? { turnId: existing.turnId }
          : {}),
        ...(existing?.source !== undefined && nextItem.source === undefined
          ? { source: existing.source }
          : {}),
        ...(existing?.durationMs !== undefined && nextItem.durationMs === undefined
          ? { durationMs: existing.durationMs }
          : {}),
        ...(existing?.evidenceId !== undefined && nextItem.evidenceId === undefined
          ? { evidenceId: existing.evidenceId }
          : {}),
        ...nextItem,
      };
      return next;
    }
  }
  return [...list, nextItem];
}

function buildDeniedToolAlert(event: ToolDeniedEvent): DeniedToolAlert {
  return {
    seq: event.seq,
    toolName: event.toolName,
    reason: event.reason,
    timestamp: event.timestamp,
    ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
    ...(event.serverName !== undefined ? { serverName: event.serverName } : {}),
  };
}

function upsertSpecialistRunInList(
  list: readonly SpecialistActivityState[],
  event: SpecialistStatusEvent,
): SpecialistActivityState[] {
  const existingIdx = list.findIndex((item) => item.subRunId === event.subRunId);
  const existing = existingIdx >= 0 ? list[existingIdx] : undefined;

  const turnId = event.turnId ?? existing?.turnId;
  const evidenceId = event.evidenceId ?? existing?.evidenceId;
  const durationMs = event.durationMs ?? existing?.durationMs;
  const error =
    event.error !== undefined
      ? event.error
      : event.status === "failed"
        ? existing?.error
        : undefined;
  const brief = event.brief.length > 0 ? event.brief : (existing?.brief ?? "");

  const nextItem: SpecialistActivityState = {
    subRunId: event.subRunId,
    agent: event.agent,
    label: event.label,
    brief,
    status: event.status,
    seq: event.seq,
    updatedAt: event.timestamp,
    ...(turnId !== undefined ? { turnId } : {}),
    ...(evidenceId !== undefined ? { evidenceId } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(error !== undefined ? { error } : {}),
  };

  if (existingIdx >= 0) {
    const next = [...list];
    next[existingIdx] = nextItem;
    return next;
  }
  return [...list, nextItem];
}

function createEmptyTurnStreamState(): TurnStreamState {
  return {
    rawTrace: "",
    thoughtTrace: "",
    toolCalls: [],
    deniedTools: [],
    specialistRuns: [],
    runError: null,
  };
}

function applyEventToTurnStream(state: TurnStreamState, event: WorkbenchEvent): void {
  switch (event.type) {
    case "tool.called": {
      state.toolCalls = upsertToolCallInList(state.toolCalls, event);
      break;
    }
    case "tool.denied": {
      state.deniedTools.push(buildDeniedToolAlert(event));
      break;
    }
    case "specialist.status": {
      state.specialistRuns = upsertSpecialistRunInList(state.specialistRuns, event);
      break;
    }
    case "agent.delta": {
      if (event.stream === "thought") {
        state.thoughtTrace += event.text;
      } else {
        state.rawTrace += event.text;
      }
      break;
    }
    case "run.completed": {
      state.runError = null;
      break;
    }
    case "run.failed": {
      state.runError = {
        errorCode: event.errorCode,
        message: event.message,
        timestamp: event.timestamp,
        ...(event.guidance !== undefined ? { guidance: event.guidance } : {}),
        ...(event.recoverable !== undefined ? { recoverable: event.recoverable } : {}),
      };
      break;
    }
  }
}

function isTerminalRefreshEvent(event: WorkbenchEvent): boolean {
  if (event.type === "run.completed") {
    return true;
  }
  if (event.type === "run.failed") {
    return event.recoverable !== true;
  }
  if (event.type === "session.state") {
    return (
      event.status === "COMPLETED" ||
      event.status === "FAILED" ||
      event.status === "INTERRUPTED" ||
      event.status === "PAUSED_QUOTA"
    );
  }
  return false;
}

export function createBridgeClient(options: BridgeClientOptions = {}): BridgeClient {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const WebSocketImpl =
    options.WebSocketImpl ?? (globalThis.WebSocket as unknown as WebSocketConstructor);
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const wsUrl = options.wsUrl ?? resolveDefaultWsUrl(baseUrl);
  const autoReconnect = options.autoReconnect ?? true;
  const reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 500;
  const reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 10_000;

  const preflight = ref<PreflightResponse | null>(null);
  const sessions = ref<ResearchSession[]>([]);
  const activeSession = ref<ResearchSession | null>(null);
  const sessionStatus = ref<SessionStatus>("IDLE");
  const turns = ref<SessionTurn[]>([]);
  const skills = ref<SkillSummary[]>([]);
  const events = ref<WorkbenchEvent[]>([]);
  const lastSeq = ref(0);
  const toolCalls = ref<ToolCallProgressItem[]>([]);
  const deniedTools = ref<DeniedToolAlert[]>([]);
  const specialistRuns = ref<SpecialistActivityState[]>([]);
  const evidence = ref<EvidenceRecord[]>([]);
  const report = ref<ReportBundle | null>(null);
  const rawTrace = ref("");
  const thoughtTrace = ref("");
  const runError = ref<RunErrorState | null>(null);
  const datasources = ref<DatasourceConfig | null>(null);
  const wsStatus = ref<WsConnectionStatus>("disconnected");
  const isLoading = ref(false);
  const apiError = ref<string | null>(null);
  const authRequired = ref(false);

  const eventsByTurn = computed<Record<string, WorkbenchEvent[]>>(() => {
    const grouped: Record<string, WorkbenchEvent[]> = {};
    for (const event of events.value) {
      const key = resolveTurnBucketKey(event.turnId, turns.value);
      const bucket = grouped[key];
      if (bucket) {
        bucket.push(event);
      } else {
        grouped[key] = [event];
      }
    }
    return grouped;
  });

  const turnStreams = computed<Record<string, TurnStreamState>>(() => {
    const grouped = eventsByTurn.value;
    const result: Record<string, TurnStreamState> = {};
    for (const [key, turnEvents] of Object.entries(grouped)) {
      const streamState = createEmptyTurnStreamState();
      for (const event of turnEvents) {
        applyEventToTurnStream(streamState, event);
      }
      result[key] = streamState;
    }
    return result;
  });

  const seenSeqs = new Set<number>();
  let subscribedSessionId: string | null = null;
  let activeSocket: BridgeWebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let manualDisconnect = false;
  let refreshAbortController: AbortController | null = null;

  function upsertSessionInList(session: ResearchSession): void {
    const idx = sessions.value.findIndex((item) => item.id === session.id);
    if (idx >= 0) {
      const next = [...sessions.value];
      next[idx] = session;
      sessions.value = next;
    } else {
      sessions.value = [session, ...sessions.value];
    }
  }

  function upsertEvidenceRecord(record: EvidenceRecord): void {
    const idx = evidence.value.findIndex((item) => item.evidenceId === record.evidenceId);
    if (idx >= 0) {
      const existing = evidence.value[idx];
      if (!existing) {
        return;
      }
      const next = [...evidence.value];
      next[idx] = {
        ...existing,
        ...record,
        rawPayload: record.rawPayload !== null ? record.rawPayload : existing.rawPayload,
        contentHash: record.contentHash || existing.contentHash,
      };
      evidence.value = next;
    } else {
      evidence.value = [...evidence.value, record];
    }
  }

  function upsertTurn(turn: SessionTurn): void {
    const idx = turns.value.findIndex((item) => item.id === turn.id);
    if (idx >= 0) {
      const next = [...turns.value];
      next[idx] = turn;
      turns.value = next.sort((a, b) => a.turnIndex - b.turnIndex);
    } else {
      turns.value = [...turns.value, turn].sort((a, b) => a.turnIndex - b.turnIndex);
    }
  }

  function updateTurnFromEvent(
    turnId: string,
    status: SessionTurnStatus,
    timestamp: string,
    turnReport?: ReportBundle,
  ): void {
    const idx = turns.value.findIndex((item) => item.id === turnId);
    if (idx < 0) {
      return;
    }
    const existing = turns.value[idx];
    if (!existing) {
      return;
    }
    const isTerminal = status === "COMPLETED" || status === "FAILED" || status === "INTERRUPTED";
    const next = [...turns.value];
    next[idx] = {
      ...existing,
      status,
      ...(turnReport !== undefined ? { report: turnReport } : {}),
      ...(isTerminal ? { completedAt: existing.completedAt ?? timestamp } : {}),
    };
    turns.value = next;
  }

  function clearDerivedEventState(): void {
    toolCalls.value = [];
    deniedTools.value = [];
    specialistRuns.value = [];
    rawTrace.value = "";
    thoughtTrace.value = "";
    runError.value = null;
  }

  function abortBackgroundRefresh(): void {
    if (refreshAbortController) {
      refreshAbortController.abort();
      refreshAbortController = null;
    }
  }

  function resetSessionState(): void {
    abortBackgroundRefresh();
    subscribedSessionId = null;
    seenSeqs.clear();
    events.value = [];
    turns.value = [];
    lastSeq.value = 0;
    evidence.value = [];
    report.value = null;
    sessionStatus.value = "IDLE";
    clearDerivedEventState();
  }

  function applySingleEvent(event: WorkbenchEvent): void {
    switch (event.type) {
      case "session.state": {
        sessionStatus.value = event.status;
        if (activeSession.value && activeSession.value.id === event.sessionId) {
          const updated: ResearchSession = {
            ...activeSession.value,
            status: event.status,
            updatedAt: event.timestamp,
            ...(event.agentId !== undefined ? { preferredAgent: event.agentId } : {}),
          };
          activeSession.value = updated;
          upsertSessionInList(updated);
        }
        if (event.turnId !== undefined && event.status !== "IDLE") {
          updateTurnFromEvent(event.turnId, event.status, event.timestamp);
        }
        break;
      }
      case "tool.called": {
        toolCalls.value = upsertToolCallInList(toolCalls.value, event);
        break;
      }
      case "tool.denied": {
        deniedTools.value = [...deniedTools.value, buildDeniedToolAlert(event)];
        break;
      }
      case "specialist.status": {
        specialistRuns.value = upsertSpecialistRunInList(specialistRuns.value, event);
        break;
      }
      case "evidence.recorded": {
        const record: EvidenceRecord = {
          evidenceId: event.evidenceId,
          sessionId: event.sessionId,
          kind: event.kind,
          source: event.source,
          title: event.title,
          asOf: event.asOf,
          summary: event.summary,
          rawPayload: null,
          contentHash: "",
          createdAt: event.timestamp,
          ...(event.url !== undefined ? { url: event.url } : {}),
        };
        upsertEvidenceRecord(record);
        break;
      }
      case "agent.delta": {
        if (event.stream === "thought") {
          thoughtTrace.value += event.text;
        } else {
          rawTrace.value += event.text;
        }
        break;
      }
      case "run.completed": {
        sessionStatus.value = "COMPLETED";
        runError.value = null;
        if (event.bundle !== undefined) {
          report.value = event.bundle;
          for (const item of event.bundle.frozenEvidence) {
            upsertEvidenceRecord(item);
          }
        }
        if (activeSession.value && activeSession.value.id === event.sessionId) {
          const updated: ResearchSession = {
            ...activeSession.value,
            status: "COMPLETED",
            updatedAt: event.timestamp,
          };
          activeSession.value = updated;
          upsertSessionInList(updated);
        }
        if (event.turnId !== undefined) {
          updateTurnFromEvent(event.turnId, "COMPLETED", event.timestamp, event.bundle);
        }
        break;
      }
      case "run.failed": {
        runError.value = {
          errorCode: event.errorCode,
          message: event.message,
          timestamp: event.timestamp,
          ...(event.guidance !== undefined ? { guidance: event.guidance } : {}),
          ...(event.recoverable !== undefined ? { recoverable: event.recoverable } : {}),
        };
        if (sessionStatus.value === "RUNNING" && event.recoverable !== true) {
          sessionStatus.value = "FAILED";
        }
        if (event.turnId !== undefined && event.recoverable !== true) {
          updateTurnFromEvent(event.turnId, "FAILED", event.timestamp);
        }
        break;
      }
    }
  }

  function rebuildDerivedFromSortedEvents(sorted: readonly WorkbenchEvent[]): void {
    clearDerivedEventState();
    for (const item of sorted) {
      applySingleEvent(item);
    }
  }

  function ingestEvents(incoming: readonly WorkbenchEvent[]): void {
    if (incoming.length === 0) {
      return;
    }

    const fresh: WorkbenchEvent[] = [];
    for (const item of incoming) {
      if (seenSeqs.has(item.seq)) {
        continue;
      }
      seenSeqs.add(item.seq);
      fresh.push(item);
    }

    if (fresh.length === 0) {
      return;
    }

    fresh.sort((a, b) => a.seq - b.seq);
    const currentLast = events.value[events.value.length - 1]?.seq ?? -1;
    const firstFresh = fresh[0];

    if (firstFresh && firstFresh.seq > currentLast) {
      events.value = [...events.value, ...fresh];
      for (const item of fresh) {
        applySingleEvent(item);
      }
      const tail = fresh[fresh.length - 1];
      if (tail && tail.seq > lastSeq.value) {
        lastSeq.value = tail.seq;
      }
      return;
    }

    const merged = [...events.value, ...fresh].sort((a, b) => a.seq - b.seq);
    events.value = merged;
    const highest = merged[merged.length - 1];
    if (highest && highest.seq > lastSeq.value) {
      lastSeq.value = highest.seq;
    }
    rebuildDerivedFromSortedEvents(merged);
  }

  async function requestJson<T>(
    path: string,
    init: RequestInit,
    parser: { parse: (data: unknown) => T },
  ): Promise<T> {
    isLoading.value = true;
    apiError.value = null;
    try {
      const url = `${baseUrl}${path}`;
      const response = await fetchImpl(url, {
        ...init,
        credentials: "same-origin",
      });

      const rawText = await response.text();
      let jsonBody: unknown = undefined;
      if (rawText.length > 0) {
        try {
          jsonBody = JSON.parse(rawText);
        } catch {
          jsonBody = rawText;
        }
      }

      if (!response.ok) {
        if (response.status === 401) {
          authRequired.value = true;
        }
        const message =
          isRecord(jsonBody) && typeof jsonBody.message === "string"
            ? jsonBody.message
            : isRecord(jsonBody) && typeof jsonBody.error === "string"
              ? jsonBody.error
              : `Request failed (${response.status})`;
        const errorCode =
          isRecord(jsonBody) &&
          (jsonBody.errorCode === "ENGINE_QUOTA_OR_AUTH" ||
            jsonBody.errorCode === "DATA_SOURCE_ERROR" ||
            jsonBody.errorCode === "LOCAL_RUNTIME_ERROR")
            ? jsonBody.errorCode
            : undefined;
        const guidance =
          isRecord(jsonBody) && typeof jsonBody.guidance === "string"
            ? jsonBody.guidance
            : undefined;
        apiError.value = message;
        throw new BridgeApiError(message, response.status, {
          ...(errorCode !== undefined ? { errorCode } : {}),
          ...(guidance !== undefined ? { guidance } : {}),
        });
      }

      authRequired.value = false;
      return parser.parse(jsonBody);
    } catch (err) {
      if (err instanceof BridgeApiError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : "Network request failed";
      apiError.value = message;
      throw err;
    } finally {
      isLoading.value = false;
    }
  }

  async function fetchPreflight(): Promise<PreflightResponse> {
    const data = await requestJson("/api/preflight", { method: "GET" }, preflightResponseSchema);
    preflight.value = data;
    return data;
  }

  async function fetchSkills(): Promise<SkillSummary[]> {
    const data = await requestJson("/api/skills", { method: "GET" }, listSkillsResponseSchema);
    skills.value = data.skills;
    return data.skills;
  }

  async function listSessions(): Promise<ResearchSession[]> {
    const data = await requestJson("/api/sessions", { method: "GET" }, listSessionsResponseSchema);
    sessions.value = data.sessions;
    return data.sessions;
  }

  async function createSession(req: CreateSessionRequest): Promise<ResearchSession> {
    const data = await requestJson(
      "/api/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      createSessionResponseSchema,
    );
    resetSessionState();
    subscribedSessionId = data.session.id;
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    upsertSessionInList(data.session);
    return data.session;
  }

  function applySessionDetail(id: string, data: SessionDetailResponse): void {
    if (subscribedSessionId !== id) {
      resetSessionState();
      subscribedSessionId = id;
    }
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    turns.value = [...(data.turns ?? [])].sort((a, b) => a.turnIndex - b.turnIndex);
    report.value = data.report;
    for (const item of data.evidence) {
      upsertEvidenceRecord(item);
    }
    upsertSessionInList(data.session);
    if (data.events && data.events.length > 0) {
      ingestEvents(data.events);
    }
  }

  async function createTurn(
    sessionId: string,
    req: CreateTurnRequest,
  ): Promise<CreateTurnResponse> {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/turns`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      createTurnResponseSchema,
    );
    const switchedSession = subscribedSessionId !== sessionId;
    if (switchedSession) {
      resetSessionState();
      subscribedSessionId = sessionId;
    }
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    runError.value = null;
    upsertSessionInList(data.session);
    upsertTurn(data.turn);
    if (switchedSession || !activeSocket || wsStatus.value === "disconnected") {
      connect(sessionId);
    }
    return data;
  }

  async function getSession(id: string): Promise<SessionDetailResponse> {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}`,
      { method: "GET" },
      sessionDetailResponseSchema,
    );
    applySessionDetail(id, data);
    return data;
  }

  async function refreshSessionDetailQuietly(sessionId: string): Promise<void> {
    if (subscribedSessionId !== sessionId) {
      return;
    }
    abortBackgroundRefresh();
    const controller = new AbortController();
    refreshAbortController = controller;
    try {
      const response = await fetchImpl(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "GET",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!response.ok || subscribedSessionId !== sessionId || controller.signal.aborted) {
        return;
      }
      const rawText = await response.text();
      if (rawText.length === 0 || controller.signal.aborted) {
        return;
      }
      const parsed = sessionDetailResponseSchema.safeParse(JSON.parse(rawText));
      if (!parsed.success || subscribedSessionId !== sessionId) {
        return;
      }
      applySessionDetail(sessionId, parsed.data);
    } catch {
      // Ignore background refresh errors so live WS state remains undisturbed
    } finally {
      if (refreshAbortController === controller) {
        refreshAbortController = null;
      }
    }
  }

  async function resumeSession(id: string, agentId?: string): Promise<ResearchSession> {
    const body = agentId !== undefined ? { agentId } : {};
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}/resume`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      resumeSessionResponseSchema,
    );
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    runError.value = null;
    upsertSessionInList(data.session);
    return data.session;
  }

  async function cancelSession(id: string): Promise<CancelSessionResponse> {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}/cancel`,
      { method: "POST" },
      cancelSessionResponseSchema,
    );
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    upsertSessionInList(data.session);
    return data;
  }

  async function getDatasources(): Promise<DatasourceConfig> {
    const data = await requestJson("/api/datasources", { method: "GET" }, datasourceConfigSchema);
    datasources.value = data;
    return data;
  }

  async function updateDatasources(req: UpdateDatasourcesRequest): Promise<DatasourceConfig> {
    const data = await requestJson(
      "/api/datasources",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      datasourceConfigSchema,
    );
    datasources.value = data;
    return data;
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function detachAndCloseSocket(socket: BridgeWebSocket | null): void {
    if (!socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Ignore close errors during teardown
    }
  }

  function sendFrame(frame: WsClientFrame): void {
    if (!activeSocket) {
      return;
    }
    if (activeSocket.readyState !== undefined && activeSocket.readyState !== 1) {
      return;
    }
    activeSocket.send(JSON.stringify(frame));
  }

  function openSocket(sessionId: string): void {
    if (manualDisconnect || subscribedSessionId !== sessionId) {
      return;
    }

    clearReconnectTimer();
    if (activeSocket) {
      const previous = activeSocket;
      activeSocket = null;
      detachAndCloseSocket(previous);
    }

    wsStatus.value = reconnectAttempts > 0 ? "reconnecting" : "connecting";
    const socket = new WebSocketImpl(wsUrl);
    activeSocket = socket;

    const handleOpen = (): void => {
      if (activeSocket !== socket || manualDisconnect) {
        return;
      }
      reconnectAttempts = 0;
      wsStatus.value = "connected";
      sendFrame({
        type: "subscribe",
        sessionId,
        lastSeq: lastSeq.value,
      });
    };

    const handleMessage = (rawEvent: unknown): void => {
      if (activeSocket !== socket) {
        return;
      }
      const data = extractMessageData(rawEvent);
      if (typeof data !== "string") {
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      const parsed = wsServerFrameSchema.safeParse(json);
      if (!parsed.success) {
        return;
      }
      if (parsed.data.type === "event") {
        if (parsed.data.event.sessionId !== subscribedSessionId) {
          return;
        }
        const isNewEvent = !seenSeqs.has(parsed.data.event.seq);
        ingestEvents([parsed.data.event]);
        if (isNewEvent && isTerminalRefreshEvent(parsed.data.event)) {
          void refreshSessionDetailQuietly(parsed.data.event.sessionId);
        }
      }
    };

    const handleClose = (): void => {
      if (activeSocket !== socket) {
        return;
      }
      activeSocket = null;
      if (manualDisconnect || !autoReconnect || subscribedSessionId !== sessionId) {
        wsStatus.value = "disconnected";
        return;
      }
      wsStatus.value = "reconnecting";
      const delay = Math.min(reconnectBaseDelayMs * 2 ** reconnectAttempts, reconnectMaxDelayMs);
      reconnectAttempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        openSocket(sessionId);
      }, delay);
    };

    const handleError = (): void => {
      if (activeSocket !== socket) {
        return;
      }
      apiError.value = "Connection interrupted, attempting to reconnect.";
    };

    if (typeof socket.addEventListener === "function") {
      socket.addEventListener("open", handleOpen);
      socket.addEventListener("message", handleMessage);
      socket.addEventListener("close", handleClose);
      socket.addEventListener("error", handleError);
    } else {
      socket.onopen = handleOpen;
      socket.onmessage = handleMessage;
      socket.onclose = handleClose;
      socket.onerror = handleError;
    }
  }

  function connect(sessionId: string): void {
    if (subscribedSessionId !== sessionId) {
      resetSessionState();
      subscribedSessionId = sessionId;
    }
    manualDisconnect = false;
    reconnectAttempts = 0;
    openSocket(sessionId);
  }

  function disconnect(): void {
    manualDisconnect = true;
    abortBackgroundRefresh();
    clearReconnectTimer();
    const previous = activeSocket;
    activeSocket = null;
    detachAndCloseSocket(previous);
    wsStatus.value = "disconnected";
  }

  function sendPing(): void {
    sendFrame({ type: "ping" });
  }

  return {
    preflight,
    sessions,
    activeSession,
    sessionStatus,
    turns,
    skills,
    events,
    lastSeq,
    toolCalls,
    deniedTools,
    specialistRuns,
    eventsByTurn,
    turnStreams,
    evidence,
    report,
    rawTrace,
    thoughtTrace,
    runError,
    datasources,
    wsStatus,
    isLoading,
    apiError,
    authRequired,
    fetchPreflight,
    fetchSkills,
    listSessions,
    createSession,
    createTurn,
    getSession,
    resumeSession,
    cancelSession,
    getDatasources,
    updateDatasources,
    connect,
    disconnect,
    sendPing,
    ingestEvents,
    resetSessionState,
  };
}

let singletonClient: BridgeClient | null = null;

export function useBridgeClient(options?: BridgeClientOptions): BridgeClient {
  if (options !== undefined) {
    singletonClient?.disconnect();
    singletonClient = createBridgeClient(options);
    return singletonClient;
  }
  if (!singletonClient) {
    singletonClient = createBridgeClient();
  }
  return singletonClient;
}

export function resetBridgeClient(): void {
  singletonClient?.disconnect();
  singletonClient = null;
}
