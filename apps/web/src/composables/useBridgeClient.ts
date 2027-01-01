import {
  type CancelSessionResponse,
  type ClarificationAnswer,
  type ClarificationAnswerRequest,
  type ClarificationSet,
  type CreateSessionRequest,
  type CreateThesisRequest,
  type CreateTurnRequest,
  type CreateTurnResponse,
  type DatasourceConfig,
  type DeleteSessionResponse,
  type DeleteThesisResponse,
  type EvidenceRecord,
  type MarketQuoteResponse,
  type MarketSearchResponse,
  type McpDiscoveryResponse,
  type ModelCatalog,
  type ModelSelection,
  type NormalizedErrorCode,
  type PortfolioSnapshot,
  type PreflightResponse,
  type ReportBundle,
  type ResearchPreference,
  type ResearchSession,
  type SessionDetailResponse,
  type SessionStatus,
  type SessionTurn,
  type SessionTurnStatus,
  type SkillSummary,
  type SpecialistRole,
  type SpecialistStatus,
  type SpecialistStatusEvent,
  type SubmitClarificationResponse,
  type ThesisRecord,
  type ThesisStatus,
  type ToolCalledEvent,
  type ToolDeniedEvent,
  type UpdateDatasourcesRequest,
  type UpdateThesisRequest,
  type WorkbenchEvent,
  type WsClientFrame,
  cancelSessionResponseSchema,
  catalogSchema,
  createSessionResponseSchema,
  createTurnResponseSchema,
  datasourceConfigSchema,
  deleteSessionResponseSchema,
  deleteThesisResponseSchema,
  listSessionsResponseSchema,
  listSkillsResponseSchema,
  listThesesResponseSchema,
  marketQuoteResponseSchema,
  marketSearchResponseSchema,
  mcpDiscoveryResponseSchema,
  portfolioSnapshotSchema,
  preflightResponseSchema,
  researchPreferenceSchema,
  resumeSessionResponseSchema,
  sessionDetailResponseSchema,
  submitClarificationResponseSchema,
  thesisResponseSchema,
  wsServerFrameSchema,
} from "@anchor/shared";
import {
  type ComputedRef,
  type Ref,
  type ShallowRef,
  computed,
  customRef,
  ref,
  shallowRef,
} from "vue";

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

export interface TurnClarificationState {
  set: ClarificationSet;
  answers: ClarificationAnswer[];
  status: "pending" | "answered";
}

export interface TurnStreamState {
  rawTrace: string;
  thoughtTrace: string;
  toolCalls: ToolCallProgressItem[];
  deniedTools: DeniedToolAlert[];
  specialistRuns: SpecialistActivityState[];
  clarification: TurnClarificationState | null;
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
  theses: Ref<ThesisRecord[]>;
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
  liveRawTraces: ShallowRef<Record<string, string>>;
  liveThoughtTraces: ShallowRef<Record<string, string>>;
  evidence: Ref<EvidenceRecord[]>;
  report: Ref<ReportBundle | null>;
  rawTrace: Ref<string>;
  thoughtTrace: Ref<string>;
  pendingClarification: Ref<ClarificationSet | null>;
  runError: Ref<RunErrorState | null>;
  datasources: Ref<DatasourceConfig | null>;
  mcpDiscovery: Ref<McpDiscoveryResponse | null>;
  portfolio: Ref<PortfolioSnapshot | null>;
  wsStatus: Ref<WsConnectionStatus>;
  isLoading: Ref<boolean>;
  apiError: Ref<string | null>;
  connectionError: Ref<string | null>;
  ensureSession(): Promise<void>;

  searchMarket(query: string, signal?: AbortSignal): Promise<MarketSearchResponse>;
  getMarketQuote(symbol: string, signal?: AbortSignal): Promise<MarketQuoteResponse>;
  fetchPreflight(): Promise<PreflightResponse>;
  fetchSkills(): Promise<SkillSummary[]>;
  listSessions(): Promise<ResearchSession[]>;
  listTheses(options?: {
    status?: ThesisStatus;
    symbol?: string;
    silent?: boolean;
  }): Promise<ThesisRecord[]>;
  createThesis(req: CreateThesisRequest): Promise<ThesisRecord>;
  updateThesis(id: string, req: UpdateThesisRequest): Promise<ThesisRecord>;
  deleteThesis(id: string): Promise<DeleteThesisResponse>;
  createSession(req: CreateSessionRequest): Promise<ResearchSession>;
  createTurn(sessionId: string, req: CreateTurnRequest): Promise<CreateTurnResponse>;
  submitClarification(
    sessionId: string,
    turnId: string,
    payload: ClarificationAnswerRequest,
  ): Promise<SubmitClarificationResponse>;
  getSession(id: string): Promise<SessionDetailResponse>;
  loadSession(id: string): Promise<SessionDetailResponse | null>;
  invalidateNavigation(): void;
  readSessionDetail(id: string, signal?: AbortSignal): Promise<SessionDetailResponse>;
  clearCurrentSession(): void;
  resumeSession(id: string, agentId?: string, selection?: ModelSelection): Promise<ResearchSession>;
  probeCatalog(
    modelId?: string,
    agentId?: "codex" | "agy",
    forceRefresh?: boolean,
  ): Promise<ModelCatalog>;
  setEngineEnabled(agentId: string, enabled: boolean): Promise<PreflightResponse>;
  setPreference(preference: ResearchPreference): Promise<ResearchPreference>;
  cancelSession(id: string): Promise<CancelSessionResponse>;
  deleteSession(id: string): Promise<DeleteSessionResponse>;
  getDatasources(): Promise<DatasourceConfig>;
  updateDatasources(req: UpdateDatasourcesRequest): Promise<DatasourceConfig>;
  startLongbridgeOAuth(): Promise<string>;
  discoverMcpServers(): Promise<McpDiscoveryResponse>;
  importLongportFromDiscovery(candidateId: string): Promise<DatasourceConfig>;
  getPortfolio(): Promise<PortfolioSnapshot>;
  syncPortfolio(): Promise<PortfolioSnapshot>;

  connect(sessionId: string): Promise<void>;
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

export function upsertToolCallInList(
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

export function upsertSpecialistRunInList(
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
    clarification: null,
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
    case "question.asked": {
      state.clarification = {
        set: event.payload,
        answers: [],
        status: "pending",
      };
      break;
    }
    case "question.answered": {
      if (state.clarification) {
        const existingIdx = state.clarification.answers.findIndex(
          (item) => item.questionId === event.payload.questionId,
        );
        const nextAnswers = [...state.clarification.answers];
        if (existingIdx >= 0) {
          nextAnswers[existingIdx] = event.payload;
        } else {
          nextAnswers.push(event.payload);
        }
        state.clarification = {
          ...state.clarification,
          answers: nextAnswers,
          status: "answered",
        };
      }
      break;
    }
    case "session.state": {
      if (
        event.status !== "AWAITING_CLARIFICATION" &&
        event.status !== "RUNNING" &&
        event.status !== "IDLE" &&
        state.clarification?.status === "pending"
      ) {
        state.clarification = null;
      }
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
      event.status === "PAUSED_QUOTA" ||
      event.status === "AWAITING_CLARIFICATION"
    );
  }
  return false;
}

export function applyTurnConfigEvents(
  initial: SessionTurn,
  events: readonly WorkbenchEvent[],
): SessionTurn {
  let turn = initial;
  for (const event of events) {
    if (event.sessionId !== turn.sessionId || event.turnId !== turn.id) continue;
    if (event.type === "session.state" && event.status === "RUNNING") {
      const { actualConfig: _previous, ...rest } = turn;
      turn = rest;
    } else if (event.type === "config.confirmed" && !event.subRunId) {
      turn = {
        ...turn,
        actualConfig: { modelId: event.modelId, effortId: event.effortId, mode: event.mode },
      };
    }
  }
  return turn;
}

export function isFinalizingOverview(rawTrace: string | undefined): boolean {
  if (!rawTrace) {
    return false;
  }
  return rawTrace.includes("</anchor-final>") || rawTrace.includes("<anchor-overview>");
}

const ENGLISH_NARRATION_RE =
  /^(?:I['’]?(?:ll|m|ve|d)\b|I\s+(?:will|am|have|need|should|can|found|retrieved|fetched|got|now)\b|Let\s+me\b|Now\s+(?:I|let['’]?s)\b|First,\s+I\b|Next,\s+I\b|Okay,\s+|Retrying\b|Fetching\b|Calling\b|Checking\b|Pulling\b|Running\b|Waiting\b)/i;

function stripLeadingEnglishNarration(text: string): string {
  const blocks = text.split(/\n{2,}/);
  let startIdx = 0;
  while (startIdx < blocks.length) {
    const block = (blocks[startIdx] ?? "").trim();
    if (!block) {
      startIdx++;
      continue;
    }
    const hasCjk = /[\u4e00-\u9fff]/.test(block);
    const hasHeading = /^#{1,6}\s/.test(block);
    if (!hasCjk && !hasHeading && ENGLISH_NARRATION_RE.test(block)) {
      startIdx++;
      continue;
    }
    break;
  }
  return blocks.slice(startIdx).join("\n\n");
}

export function extractLiveStreamingMarkdown(rawTrace: string | undefined): string {
  if (!rawTrace) {
    return "";
  }
  let text = rawTrace;
  const finalOpenIdx = text.indexOf("<anchor-final>");
  if (finalOpenIdx !== -1) {
    text = text.slice(finalOpenIdx + "<anchor-final>".length);
  }
  const overviewIdx = text.indexOf("<anchor-overview>");
  if (overviewIdx !== -1) {
    text = text.slice(0, overviewIdx);
  }
  text = text.replace(/<\/?anchor-final>/g, "");
  text = text.replace(/<\/?anchor-(?:final|overview)?[a-z-]*$/i, "");
  const lower = text.toLowerCase();
  const lastFenceIdx = lower.lastIndexOf("```json");
  if (lastFenceIdx !== -1) {
    const afterLang = text.slice(lastFenceIdx + "```json".length);
    if (/^(?:$|\s)/.test(afterLang) && !afterLang.includes("```")) {
      text = text.slice(0, lastFenceIdx);
    }
  }
  // Strip incomplete trailing [ev_...] citation brackets so raw hashes never flicker mid-stream.
  text = text.replace(
    /\[\s*(?:ev|ev_[0-9a-f]{0,8}(?:\s*[,;]\s*(?:e(?:v(?:_[0-9a-f]{0,8})?)?)?)*)\s*$/,
    "",
  );
  text = stripLeadingEnglishNarration(text);
  return text.trim();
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
  const theses = ref<ThesisRecord[]>([]);
  const activeSession = ref<ResearchSession | null>(null);
  const sessionStatus = ref<SessionStatus>("IDLE");
  const turns = ref<SessionTurn[]>([]);
  const skills = ref<SkillSummary[]>([]);
  let rawEventsList: WorkbenchEvent[] = [];
  let eventsTrigger: (() => void) | null = null;
  const events = customRef<WorkbenchEvent[]>((track, trigger) => {
    eventsTrigger = trigger;
    return {
      get() {
        track();
        return rawEventsList;
      },
      set(next) {
        rawEventsList = next;
        trigger();
      },
    };
  });
  const lastSeq = ref(0);
  const toolCalls = ref<ToolCallProgressItem[]>([]);
  const deniedTools = ref<DeniedToolAlert[]>([]);
  const specialistRuns = ref<SpecialistActivityState[]>([]);
  const evidence = ref<EvidenceRecord[]>([]);
  const report = ref<ReportBundle | null>(null);
  let rawTraceBuffer = "";
  let rawTraceTrigger: (() => void) | null = null;
  const rawTrace = customRef<string>((track, trigger) => {
    rawTraceTrigger = trigger;
    return {
      get() {
        track();
        return rawTraceBuffer;
      },
      set(next) {
        rawTraceBuffer = next;
        trigger();
      },
    };
  });
  let thoughtTraceBuffer = "";
  let thoughtTraceTrigger: (() => void) | null = null;
  const thoughtTrace = customRef<string>((track, trigger) => {
    thoughtTraceTrigger = trigger;
    return {
      get() {
        track();
        return thoughtTraceBuffer;
      },
      set(next) {
        thoughtTraceBuffer = next;
        trigger();
      },
    };
  });
  const pendingClarification = ref<ClarificationSet | null>(null);
  const runError = ref<RunErrorState | null>(null);
  const datasources = ref<DatasourceConfig | null>(null);
  const mcpDiscovery = ref<McpDiscoveryResponse | null>(null);
  const portfolio = ref<PortfolioSnapshot | null>(null);
  const wsStatus = ref<WsConnectionStatus>("disconnected");
  const isLoading = ref(false);
  const apiError = ref<string | null>(null);
  const connectionError = ref<string | null>(null);

  let eventsByTurnMap: Record<string, WorkbenchEvent[]> = {};
  let turnStreamsMap: Record<string, TurnStreamState> = {};
  let liveRawBuffer: Record<string, string> = {};
  let liveThoughtBuffer: Record<string, string> = {};
  const liveRawTraces = shallowRef<Record<string, string>>({});
  const liveThoughtTraces = shallowRef<Record<string, string>>({});
  const dirtyLiveTurnKeys = new Set<string>();
  let pendingRafId: number | null = null;
  let pendingMicrotaskFlush = false;
  let liveFlushGeneration = 0;

  const eventsByTurnVersion = ref(0);
  const turnStreamsVersion = ref(0);

  const eventsByTurn = computed<Record<string, WorkbenchEvent[]>>(() => {
    void eventsByTurnVersion.value;
    return eventsByTurnMap;
  });

  const turnStreams = computed<Record<string, TurnStreamState>>(() => {
    void turnStreamsVersion.value;
    return turnStreamsMap;
  });

  const seenSeqs = new Set<number>();
  let subscribedSessionId: string | null = null;
  let activeSocket: BridgeWebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let manualDisconnect = false;
  let refreshAbortController: AbortController | null = null;
  let navigationGeneration = 0;
  let navigationController: AbortController | null = null;
  let pendingRequests = 0;
  let sessionReady = false;
  let sessionVersion = 0;
  let sessionFlight: Promise<void> | null = null;
  let socketAttempt = 0;
  const offlineMessage = "无法连接本地服务，请确认 Anchor 正在运行后重试。";

  function isUpstreamFailure(response: Response): boolean {
    return (
      response.status >= 500 &&
      response.headers.get("X-Anchor-Connection") === "upstream-unavailable"
    );
  }

  function ensureSession(force = false): Promise<void> {
    if (sessionFlight) return sessionFlight;
    if (sessionReady && !force) return Promise.resolve();
    sessionReady = false;
    sessionFlight = (async () => {
      try {
        const response = await fetchImpl(`${baseUrl}/auth/session`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
        });
        if (response.status !== 204) {
          throw new BridgeApiError(
            response.status >= 500 ? offlineMessage : "无法建立本地连接，请确认服务地址后重试。",
            response.status,
          );
        }
        sessionReady = true;
        sessionVersion += 1;
        connectionError.value = null;
      } catch (error) {
        connectionError.value = error instanceof BridgeApiError ? error.message : offlineMessage;
        throw error;
      }
    })().finally(() => {
      sessionFlight = null;
    });
    return sessionFlight;
  }

  function isSessionRejection(response: Response): boolean {
    return response.status === 401 && response.headers.get("X-Anchor-Auth") === "session-required";
  }

  async function authenticatedFetch(path: string, init: RequestInit): Promise<Response> {
    await ensureSession();
    const version = sessionVersion;
    const send = async () => {
      init.signal?.throwIfAborted();
      try {
        const response = await fetchImpl(baseUrl + path, { ...init, credentials: "same-origin" });
        if (isUpstreamFailure(response)) throw new BridgeApiError(offlineMessage, response.status);
        return response;
      } catch (error) {
        if (!init.signal?.aborted) {
          sessionReady = false;
          connectionError.value = offlineMessage;
        }
        throw error;
      }
    };
    let response = await send();
    init.signal?.throwIfAborted();
    if (isSessionRejection(response)) {
      // Only the pre-handler authentication rejection proves a write was never executed.
      await ensureSession(version === sessionVersion);
      response = await send();
      init.signal?.throwIfAborted();
      if (isSessionRejection(response)) {
        sessionReady = false;
        connectionError.value = "无法建立本地连接，请重试。";
        return response;
      }
    }
    if (!init.signal?.aborted) connectionError.value = null;
    return response;
  }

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

  function compareThesisDesc(a: ThesisRecord, b: ThesisRecord): number {
    const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (timeDiff !== 0 && Number.isFinite(timeDiff)) {
      return timeDiff;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  }

  function upsertThesisInList(thesis: ThesisRecord): void {
    const idx = theses.value.findIndex((item) => item.id === thesis.id);
    const next =
      idx >= 0
        ? theses.value.map((item, i) => (i === idx ? thesis : item))
        : [thesis, ...theses.value];
    theses.value = next.sort(compareThesisDesc);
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

  function flushLiveBuffers(): void {
    if (dirtyLiveTurnKeys.size === 0) {
      return;
    }
    liveRawTraces.value = { ...liveRawBuffer };
    liveThoughtTraces.value = { ...liveThoughtBuffer };
    for (const key of dirtyLiveTurnKeys) {
      const current = turnStreamsMap[key];
      if (current) {
        turnStreamsMap[key] = { ...current };
      }
    }
    turnStreamsMap = { ...turnStreamsMap };
    dirtyLiveTurnKeys.clear();
    turnStreamsVersion.value += 1;
    rawTraceTrigger?.();
    thoughtTraceTrigger?.();
  }

  function scheduleLiveFlush(): void {
    if (pendingRafId !== null || pendingMicrotaskFlush) {
      return;
    }
    const gen = liveFlushGeneration;
    if (typeof globalThis.requestAnimationFrame === "function") {
      pendingRafId = globalThis.requestAnimationFrame(() => {
        pendingRafId = null;
        if (gen === liveFlushGeneration) {
          flushLiveBuffers();
        }
      });
    } else {
      pendingMicrotaskFlush = true;
      queueMicrotask(() => {
        pendingMicrotaskFlush = false;
        if (gen === liveFlushGeneration) {
          flushLiveBuffers();
        }
      });
    }
  }

  function cancelScheduledLiveFlush(): void {
    liveFlushGeneration += 1;
    if (pendingRafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(pendingRafId);
    }
    pendingRafId = null;
    pendingMicrotaskFlush = false;
    dirtyLiveTurnKeys.clear();
  }

  function appendEventToTurnCaches(event: WorkbenchEvent, cloneState: boolean): void {
    const key = resolveTurnBucketKey(event.turnId, turns.value);
    let bucket = eventsByTurnMap[key];
    if (bucket) {
      bucket.push(event);
    } else {
      bucket = [event];
      eventsByTurnMap[key] = bucket;
    }

    let streamState = turnStreamsMap[key];
    if (!streamState) {
      streamState = createEmptyTurnStreamState();
      turnStreamsMap[key] = streamState;
    } else if (cloneState) {
      streamState = { ...streamState };
      turnStreamsMap[key] = streamState;
    }
    applyEventToTurnStream(streamState, event);

    if (event.type === "agent.delta") {
      if (event.stream === "thought") {
        liveThoughtBuffer[key] = (liveThoughtBuffer[key] ?? "") + event.text;
      } else {
        liveRawBuffer[key] = (liveRawBuffer[key] ?? "") + event.text;
      }
    }
  }

  function rebuildTurnCachesFromRawEvents(): void {
    const grouped: Record<string, WorkbenchEvent[]> = {};
    const streams: Record<string, TurnStreamState> = {};
    const nextLiveRaw: Record<string, string> = {};
    const nextLiveThought: Record<string, string> = {};
    for (const event of rawEventsList) {
      const key = resolveTurnBucketKey(event.turnId, turns.value);
      const bucket = grouped[key];
      if (bucket) {
        bucket.push(event);
      } else {
        grouped[key] = [event];
      }
      let streamState = streams[key];
      if (!streamState) {
        streamState = createEmptyTurnStreamState();
        streams[key] = streamState;
      }
      applyEventToTurnStream(streamState, event);
      if (event.type === "agent.delta") {
        if (event.stream === "thought") {
          nextLiveThought[key] = (nextLiveThought[key] ?? "") + event.text;
        } else {
          nextLiveRaw[key] = (nextLiveRaw[key] ?? "") + event.text;
        }
      }
    }
    eventsByTurnMap = grouped;
    turnStreamsMap = streams;
    liveRawBuffer = nextLiveRaw;
    liveThoughtBuffer = nextLiveThought;
    liveRawTraces.value = { ...nextLiveRaw };
    liveThoughtTraces.value = { ...nextLiveThought };
    dirtyLiveTurnKeys.clear();
    eventsByTurnVersion.value += 1;
    turnStreamsVersion.value += 1;
  }

  function ingestLiveAgentDelta(event: WorkbenchEvent & { type: "agent.delta" }): void {
    if (seenSeqs.has(event.seq)) {
      return;
    }
    seenSeqs.add(event.seq);
    if (event.seq > lastSeq.value) {
      lastSeq.value = event.seq;
    }
    rawEventsList.push(event);
    if (event.stream === "thought") {
      thoughtTraceBuffer += event.text;
    } else {
      rawTraceBuffer += event.text;
    }
    appendEventToTurnCaches(event, false);
    const key = resolveTurnBucketKey(event.turnId, turns.value);
    dirtyLiveTurnKeys.add(key);
    scheduleLiveFlush();
  }

  function upsertTurn(initial: SessionTurn, afterSeq = 0): void {
    // WS can confirm a turn before its HTTP creation/resume response arrives.
    const turn = applyTurnConfigEvents(
      initial,
      rawEventsList.filter((event) => event.seq > afterSeq),
    );
    const idx = turns.value.findIndex((item) => item.id === turn.id);
    if (idx >= 0) {
      const next = [...turns.value];
      next[idx] = turn;
      turns.value = next.sort((a, b) => a.turnIndex - b.turnIndex);
    } else {
      turns.value = [...turns.value, turn].sort((a, b) => a.turnIndex - b.turnIndex);
    }
    if (rawEventsList.some((event) => event.turnId === undefined)) {
      rebuildTurnCachesFromRawEvents();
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
      ...(isTerminal
        ? { completedAt: existing.completedAt ?? timestamp }
        : status === "AWAITING_CLARIFICATION"
          ? { completedAt: null }
          : {}),
    };
    turns.value = next;
  }

  function clearDerivedEventState(): void {
    toolCalls.value = [];
    deniedTools.value = [];
    specialistRuns.value = [];
    rawTraceBuffer = "";
    thoughtTraceBuffer = "";
    rawTraceTrigger?.();
    thoughtTraceTrigger?.();
    pendingClarification.value = null;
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
    cancelScheduledLiveFlush();
    socketAttempt += 1;
    subscribedSessionId = null;
    seenSeqs.clear();
    rawEventsList = [];
    eventsTrigger?.();
    eventsByTurnMap = {};
    turnStreamsMap = {};
    liveRawBuffer = {};
    liveThoughtBuffer = {};
    liveRawTraces.value = {};
    liveThoughtTraces.value = {};
    eventsByTurnVersion.value += 1;
    turnStreamsVersion.value += 1;
    turns.value = [];
    lastSeq.value = 0;
    evidence.value = [];
    report.value = null;
    sessionStatus.value = "IDLE";
    clearDerivedEventState();
  }

  function applySingleEvent(event: WorkbenchEvent): void {
    switch (event.type) {
      case "config.confirmed": {
        if (!event.subRunId)
          turns.value = turns.value.map((turn) => applyTurnConfigEvents(turn, [event]));
        break;
      }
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
        if (
          event.status === "COMPLETED" ||
          event.status === "FAILED" ||
          event.status === "INTERRUPTED" ||
          event.status === "PAUSED_QUOTA"
        ) {
          if (
            pendingClarification.value &&
            (event.turnId === undefined || pendingClarification.value.turnId === event.turnId)
          ) {
            pendingClarification.value = null;
          }
          if (event.turnId === undefined) {
            let cleared = false;
            const nextStreams = { ...turnStreamsMap };
            for (const [key, stream] of Object.entries(nextStreams)) {
              if (stream.clarification?.status === "pending") {
                nextStreams[key] = { ...stream, clarification: null };
                cleared = true;
              }
            }
            if (cleared) {
              turnStreamsMap = nextStreams;
              turnStreamsVersion.value += 1;
            }
          }
        }
        if (event.turnId !== undefined && event.status !== "IDLE") {
          updateTurnFromEvent(event.turnId, event.status, event.timestamp);
          // RUNNING marks a new execution attempt, including retries during replay.
          if (event.status === "RUNNING") {
            turns.value = turns.value.map((turn) => {
              if (turn.id !== event.turnId) return turn;
              const { actualConfig: _previous, ...rest } = turn;
              return { ...rest, completedAt: null };
            });
          }
        }
        break;
      }
      case "question.asked": {
        pendingClarification.value = event.payload;
        break;
      }
      case "question.answered": {
        if (pendingClarification.value?.turnId === event.payload.answerToTurnId) {
          pendingClarification.value = null;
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
          rawPayload: event.rawPayload ?? null,
          contentHash: "",
          createdAt: event.timestamp,
          ...(event.url !== undefined ? { url: event.url } : {}),
        };
        upsertEvidenceRecord(record);
        break;
      }
      case "agent.delta": {
        if (event.stream === "thought") {
          thoughtTraceBuffer += event.text;
          thoughtTraceTrigger?.();
        } else {
          rawTraceBuffer += event.text;
          rawTraceTrigger?.();
        }
        break;
      }
      case "run.completed": {
        sessionStatus.value = "COMPLETED";
        pendingClarification.value = null;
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
    rebuildTurnCachesFromRawEvents();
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
    const currentLast = rawEventsList[rawEventsList.length - 1]?.seq ?? -1;
    const firstFresh = fresh[0];

    if (firstFresh && firstFresh.seq > currentLast) {
      rawEventsList = [...rawEventsList, ...fresh];
      for (const item of fresh) {
        applySingleEvent(item);
        appendEventToTurnCaches(item, true);
      }
      eventsByTurnMap = { ...eventsByTurnMap };
      turnStreamsMap = { ...turnStreamsMap };
      liveRawTraces.value = { ...liveRawBuffer };
      liveThoughtTraces.value = { ...liveThoughtBuffer };
      dirtyLiveTurnKeys.clear();
      eventsTrigger?.();
      eventsByTurnVersion.value += 1;
      turnStreamsVersion.value += 1;
      const tail = fresh[fresh.length - 1];
      if (tail && tail.seq > lastSeq.value) {
        lastSeq.value = tail.seq;
      }
      return;
    }

    const merged = [...rawEventsList, ...fresh].sort((a, b) => a.seq - b.seq);
    rawEventsList = merged;
    eventsTrigger?.();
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
    isCurrent = () => true,
    silent = false,
  ): Promise<T> {
    const trackUi = !silent;
    if (trackUi) {
      pendingRequests += 1;
      isLoading.value = true;
      if (isCurrent()) apiError.value = null;
    }
    try {
      const response = await authenticatedFetch(path, init);

      const rawText = await response.text();
      init.signal?.throwIfAborted();
      let jsonBody: unknown = undefined;
      if (rawText.length > 0) {
        try {
          jsonBody = JSON.parse(rawText);
        } catch {
          jsonBody = rawText;
        }
      }

      if (!response.ok) {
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
        if (trackUi && isCurrent()) apiError.value = message;
        throw new BridgeApiError(message, response.status, {
          ...(errorCode !== undefined ? { errorCode } : {}),
          ...(guidance !== undefined ? { guidance } : {}),
        });
      }

      return parser.parse(jsonBody);
    } catch (err) {
      if (err instanceof BridgeApiError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : "Network request failed";
      if (trackUi && isCurrent() && !init.signal?.aborted) apiError.value = message;
      throw err;
    } finally {
      if (trackUi) {
        pendingRequests -= 1;
        isLoading.value = pendingRequests > 0;
      }
    }
  }

  // Background market reads share authentication and have independent UI error/loading state.
  async function requestMarket<T>(
    path: string,
    parser: { parse: (data: unknown) => T },
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await authenticatedFetch(path, {
      method: "GET",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new BridgeApiError("行情查询失败，请稍后重试。", response.status, {
        errorCode: "DATA_SOURCE_ERROR",
      });
    }
    return parser.parse(await response.json());
  }

  function searchMarket(query: string, signal?: AbortSignal): Promise<MarketSearchResponse> {
    return requestMarket(
      `/api/market/search?q=${encodeURIComponent(query.trim())}`,
      marketSearchResponseSchema,
      signal,
    );
  }

  async function getMarketQuote(
    symbol: string,
    signal?: AbortSignal,
  ): Promise<MarketQuoteResponse> {
    const normalized = symbol.trim().toUpperCase();
    const result = await requestMarket(
      `/api/market/quote?symbol=${encodeURIComponent(normalized)}`,
      marketQuoteResponseSchema,
      signal,
    );
    if (result.symbol !== normalized) throw new Error("行情标的与查询不一致。");
    return result;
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

  async function listTheses(options?: {
    status?: ThesisStatus;
    symbol?: string;
    silent?: boolean;
  }): Promise<ThesisRecord[]> {
    const params = new URLSearchParams();
    if (options?.status) {
      params.set("status", options.status);
    }
    const normalizedSymbol = options?.symbol?.trim().toUpperCase();
    if (normalizedSymbol) {
      params.set("symbol", normalizedSymbol);
    }
    const query = params.toString();
    const data = await requestJson(
      query.length > 0 ? `/api/theses?${query}` : "/api/theses",
      { method: "GET" },
      listThesesResponseSchema,
      () => true,
      options?.silent === true,
    );
    const sorted = [...data.theses].sort(compareThesisDesc);
    theses.value = sorted;
    return sorted;
  }

  async function createThesis(req: CreateThesisRequest): Promise<ThesisRecord> {
    const data = await requestJson(
      "/api/theses",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      thesisResponseSchema,
    );
    upsertThesisInList(data.thesis);
    return data.thesis;
  }

  async function updateThesis(id: string, req: UpdateThesisRequest): Promise<ThesisRecord> {
    const data = await requestJson(
      `/api/theses/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      thesisResponseSchema,
    );
    upsertThesisInList(data.thesis);
    return data.thesis;
  }

  async function deleteThesis(id: string): Promise<DeleteThesisResponse> {
    const data = await requestJson(
      `/api/theses/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      deleteThesisResponseSchema,
    );
    if (data.deleted) {
      theses.value = theses.value.filter((item) => item.id !== id);
    }
    return data;
  }

  async function createSession(req: CreateSessionRequest): Promise<ResearchSession> {
    const generation = beginNavigation();
    const data = await requestJson(
      "/api/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      createSessionResponseSchema,
      () => generation === navigationGeneration,
    );
    upsertSessionInList(data.session);
    if (generation !== navigationGeneration) return data.session;
    disconnectSocket();
    resetSessionState();
    subscribedSessionId = data.session.id;
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    if (data.turn) upsertTurn(data.turn);
    return data.session;
  }

  function applySessionDetail(id: string, data: SessionDetailResponse): void {
    if (subscribedSessionId !== id) {
      disconnectSocket();
      resetSessionState();
      subscribedSessionId = id;
    }
    for (const item of data.evidence) {
      upsertEvidenceRecord(item);
    }
    if (data.events && data.events.length > 0) {
      ingestEvents(data.events);
    }
    // The persisted snapshot is authoritative even if startup reconciliation did not emit an event.
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    turns.value = [...(data.turns ?? [])].sort((a, b) => a.turnIndex - b.turnIndex);
    if (rawEventsList.some((event) => event.turnId === undefined)) {
      rebuildTurnCachesFromRawEvents();
    }
    report.value = data.report;
    if (data.pendingClarification !== undefined) {
      pendingClarification.value = data.pendingClarification;
    } else if (data.session.status !== "AWAITING_CLARIFICATION") {
      pendingClarification.value = null;
    }
    upsertSessionInList(data.session);
    // Already-seen WS events may be newer than the detail snapshot.
    const snapshotSeq = data.events?.at(-1)?.seq ?? 0;
    const newerEvents = events.value.filter((event) => event.seq > snapshotSeq);
    for (const event of newerEvents) {
      if (
        event.type === "session.state" ||
        event.type === "config.confirmed" ||
        event.type === "question.asked" ||
        event.type === "question.answered" ||
        event.type === "run.completed" ||
        event.type === "run.failed"
      ) {
        applySingleEvent(event);
      }
    }
  }

  async function submitClarification(
    sessionId: string,
    turnId: string,
    payload: ClarificationAnswerRequest,
  ): Promise<SubmitClarificationResponse> {
    const generation = navigationGeneration;
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/clarifications/${encodeURIComponent(turnId)}/answer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      submitClarificationResponseSchema,
      () => generation === navigationGeneration,
    );
    if (data.session) {
      upsertSessionInList(data.session);
    }
    if (generation !== navigationGeneration) return data;
    if (pendingClarification.value?.turnId === turnId) {
      pendingClarification.value = null;
    }
    const submittedAnswers: ClarificationAnswer[] =
      data.answers ?? (data.answer ? [data.answer] : []);
    const existingStream = turnStreamsMap[turnId];
    if (existingStream?.clarification) {
      turnStreamsMap = {
        ...turnStreamsMap,
        [turnId]: {
          ...existingStream,
          clarification: {
            ...existingStream.clarification,
            answers:
              submittedAnswers.length > 0 ? submittedAnswers : existingStream.clarification.answers,
            status: "answered",
          },
        },
      };
      turnStreamsVersion.value += 1;
    } else if (submittedAnswers.length > 0) {
      const baseStream = existingStream ?? createEmptyTurnStreamState();
      turnStreamsMap = {
        ...turnStreamsMap,
        [turnId]: {
          ...baseStream,
          clarification: {
            set: data.set,
            answers: submittedAnswers,
            status: "answered",
          },
        },
      };
      turnStreamsVersion.value += 1;
    }
    if (subscribedSessionId === null) {
      subscribedSessionId = sessionId;
    }
    if (data.session) {
      activeSession.value = data.session;
      sessionStatus.value = data.session.status;
    }
    if (data.turn) {
      upsertTurn(data.turn);
    }
    if (
      (data.resumed || data.session?.status === "RUNNING") &&
      subscribedSessionId === sessionId &&
      (!activeSocket || wsStatus.value === "disconnected")
    ) {
      await connect(sessionId);
    }
    return data;
  }

  async function createTurn(
    sessionId: string,
    req: CreateTurnRequest,
  ): Promise<CreateTurnResponse> {
    const generation = navigationGeneration;
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/turns`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      createTurnResponseSchema,
      () => generation === navigationGeneration,
    );
    upsertSessionInList(data.session);
    if (generation !== navigationGeneration) return data;
    const switchedSession = subscribedSessionId !== sessionId;
    if (switchedSession) {
      resetSessionState();
      subscribedSessionId = sessionId;
    }
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    runError.value = null;
    upsertTurn(data.turn);
    if (switchedSession || !activeSocket || wsStatus.value === "disconnected") {
      await connect(sessionId);
    }
    return data;
  }

  function beginNavigation(): number {
    invalidateNavigation();
    return navigationGeneration;
  }

  function invalidateNavigation(): void {
    navigationGeneration += 1;
    navigationController?.abort();
    navigationController = null;
  }

  async function fetchSessionDetail(
    id: string,
    generation: number,
  ): Promise<SessionDetailResponse> {
    const controller = new AbortController();
    navigationController = controller;
    try {
      const data = await requestJson(
        `/api/sessions/${encodeURIComponent(id)}`,
        { method: "GET", signal: controller.signal },
        sessionDetailResponseSchema,
        () => generation === navigationGeneration,
      );
      controller.signal.throwIfAborted();
      if (generation !== navigationGeneration)
        throw new DOMException("Navigation superseded", "AbortError");
      if (data.session.id !== id) throw new Error("研究会话与请求不一致。");
      abortBackgroundRefresh();
      applySessionDetail(id, data);
      return data;
    } finally {
      if (navigationController === controller) navigationController = null;
    }
  }

  function getSession(id: string): Promise<SessionDetailResponse> {
    return fetchSessionDetail(id, beginNavigation());
  }

  async function readSessionDetail(
    id: string,
    signal?: AbortSignal,
  ): Promise<SessionDetailResponse> {
    const response = await authenticatedFetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "GET",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw new BridgeApiError("加载历史研究失败。", response.status);
    const data = sessionDetailResponseSchema.parse(await response.json());
    signal?.throwIfAborted();
    if (data.session.id !== id) throw new Error("研究会话与请求不一致。");
    return data;
  }

  async function loadSession(id: string): Promise<SessionDetailResponse | null> {
    const generation = beginNavigation();
    try {
      const data = await fetchSessionDetail(id, generation);
      if (generation !== navigationGeneration) return null;
      await connect(id);
      return generation === navigationGeneration ? data : null;
    } catch (error) {
      if (generation !== navigationGeneration) return null;
      throw error;
    }
  }

  function clearCurrentSession(): void {
    disconnect();
    resetSessionState();
    activeSession.value = null;
    apiError.value = null;
  }

  async function refreshSessionDetailQuietly(sessionId: string): Promise<void> {
    if (subscribedSessionId !== sessionId) {
      return;
    }
    abortBackgroundRefresh();
    const controller = new AbortController();
    refreshAbortController = controller;
    try {
      const response = await authenticatedFetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "GET",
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

  async function probeCatalog(
    modelId?: string,
    agentId: "codex" | "agy" = "codex",
    forceRefresh?: boolean,
  ): Promise<ModelCatalog> {
    const response = await authenticatedFetch("/api/model-catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agentId,
        ...(modelId ? { modelId } : {}),
        ...(forceRefresh === true ? { forceRefresh: true } : {}),
      }),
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
      const message =
        isRecord(jsonBody) && typeof jsonBody.message === "string"
          ? jsonBody.message
          : isRecord(jsonBody) && typeof jsonBody.error === "string"
            ? jsonBody.error
            : `Request failed (${response.status})`;
      throw new BridgeApiError(message, response.status);
    }
    return catalogSchema.parse(jsonBody);
  }
  async function setEngineEnabled(agentId: string, enabled: boolean): Promise<PreflightResponse> {
    const result = await requestJson(
      "/api/engine-policy",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, enabled }),
      },
      preflightResponseSchema,
    );
    preflight.value = result;
    return result;
  }
  function setPreference(preference: ResearchPreference): Promise<ResearchPreference> {
    return requestJson(
      "/api/research-preference",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(preference),
      },
      researchPreferenceSchema,
    );
  }
  async function resumeSession(
    id: string,
    agentId?: string,
    selection?: ModelSelection,
  ): Promise<ResearchSession> {
    const generation = navigationGeneration;
    abortBackgroundRefresh();
    const beforeResumeSeq = lastSeq.value;
    const body = { agentId, ...selection };
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}/resume`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      resumeSessionResponseSchema,
      () => generation === navigationGeneration,
    );
    upsertSessionInList(data.session);
    if (generation !== navigationGeneration) return data.session;
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    runError.value = null;
    if (data.turn) upsertTurn(data.turn, beforeResumeSeq);
    return data.session;
  }

  async function cancelSession(id: string): Promise<CancelSessionResponse> {
    const generation = navigationGeneration;
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}/cancel`,
      { method: "POST" },
      cancelSessionResponseSchema,
      () => generation === navigationGeneration,
    );
    upsertSessionInList(data.session);
    if (generation !== navigationGeneration) return data;
    activeSession.value = data.session;
    sessionStatus.value = data.session.status;
    return data;
  }

  async function deleteSession(id: string): Promise<DeleteSessionResponse> {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      deleteSessionResponseSchema,
    );
    sessions.value = sessions.value.filter((item) => item.id !== id);
    if (activeSession.value?.id === id) {
      clearCurrentSession();
    }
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

  async function startLongbridgeOAuth(): Promise<string> {
    const data = await requestJson<{ authorizationUrl: string }>(
      "/api/datasources/longbridge/oauth/start",
      { method: "POST" },
      { parse: (value: unknown) => value as { authorizationUrl: string } },
    );
    return data.authorizationUrl;
  }

  async function discoverMcpServers(): Promise<McpDiscoveryResponse> {
    const data = await requestJson(
      "/api/mcp/discover",
      { method: "GET" },
      mcpDiscoveryResponseSchema,
    );
    mcpDiscovery.value = data;
    return data;
  }

  async function importLongportFromDiscovery(candidateId: string): Promise<DatasourceConfig> {
    const data = await requestJson(
      "/api/datasources/import-longport",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId }),
      },
      datasourceConfigSchema,
    );
    datasources.value = data;
    return data;
  }

  async function getPortfolio(): Promise<PortfolioSnapshot> {
    const data = await requestJson("/api/portfolio", { method: "GET" }, portfolioSnapshotSchema);
    portfolio.value = data;
    return data;
  }

  async function syncPortfolio(): Promise<PortfolioSnapshot> {
    const data = await requestJson(
      "/api/portfolio/sync",
      { method: "POST" },
      portfolioSnapshotSchema,
    );
    portfolio.value = data;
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

  function scheduleReconnect(sessionId: string): void {
    if (manualDisconnect || !autoReconnect || subscribedSessionId !== sessionId) {
      wsStatus.value = "disconnected";
      return;
    }
    wsStatus.value = "reconnecting";
    const delay = Math.min(reconnectBaseDelayMs * 2 ** reconnectAttempts, reconnectMaxDelayMs);
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void openSocket(sessionId);
    }, delay);
  }

  async function openSocket(sessionId: string): Promise<void> {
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
    const attempt = ++socketAttempt;
    let socket: BridgeWebSocket;
    try {
      await ensureSession(true);
      if (attempt !== socketAttempt || manualDisconnect || subscribedSessionId !== sessionId)
        return;
      socket = new WebSocketImpl(wsUrl);
    } catch {
      if (attempt === socketAttempt) scheduleReconnect(sessionId);
      return;
    }
    activeSocket = socket;

    const handleOpen = (): void => {
      if (activeSocket !== socket || manualDisconnect) {
        return;
      }
      const reconnecting = reconnectAttempts > 0;
      reconnectAttempts = 0;
      wsStatus.value = "connected";
      connectionError.value = null;
      sendFrame({
        type: "subscribe",
        sessionId,
        lastSeq: lastSeq.value,
      });
      // Restart reconciliation can change persisted status without appending a WS event.
      if (reconnecting) void refreshSessionDetailQuietly(sessionId);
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
        const incomingEvent = parsed.data.event;
        if (seenSeqs.has(incomingEvent.seq)) {
          return;
        }
        const currentLast = rawEventsList[rawEventsList.length - 1]?.seq ?? -1;
        if (incomingEvent.type === "agent.delta" && incomingEvent.seq > currentLast) {
          ingestLiveAgentDelta(incomingEvent);
          return;
        }
        if (dirtyLiveTurnKeys.size > 0) {
          flushLiveBuffers();
        }
        ingestEvents([incomingEvent]);
        if (isTerminalRefreshEvent(incomingEvent)) {
          void refreshSessionDetailQuietly(incomingEvent.sessionId);
        }
      }
    };

    const handleClose = (): void => {
      if (activeSocket !== socket) {
        return;
      }
      activeSocket = null;
      scheduleReconnect(sessionId);
    };

    if (typeof socket.addEventListener === "function") {
      socket.addEventListener("open", handleOpen);
      socket.addEventListener("message", handleMessage);
      socket.addEventListener("close", handleClose);
    } else {
      socket.onopen = handleOpen;
      socket.onmessage = handleMessage;
      socket.onclose = handleClose;
    }
  }

  function connect(sessionId: string): Promise<void> {
    if (subscribedSessionId !== sessionId) {
      resetSessionState();
      subscribedSessionId = sessionId;
    }
    manualDisconnect = false;
    reconnectAttempts = 0;
    return openSocket(sessionId);
  }

  function disconnect(): void {
    invalidateNavigation();
    disconnectSocket();
  }

  function disconnectSocket(): void {
    manualDisconnect = true;
    socketAttempt += 1;
    abortBackgroundRefresh();
    clearReconnectTimer();
    cancelScheduledLiveFlush();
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
    theses,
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
    liveRawTraces,
    liveThoughtTraces,
    evidence,
    report,
    rawTrace,
    thoughtTrace,
    pendingClarification,
    runError,
    datasources,
    mcpDiscovery,
    portfolio,
    wsStatus,
    isLoading,
    apiError,
    connectionError,
    ensureSession,
    searchMarket,
    getMarketQuote,
    fetchPreflight,
    fetchSkills,
    listSessions,
    listTheses,
    createThesis,
    updateThesis,
    deleteThesis,
    createSession,
    createTurn,
    submitClarification,
    getSession,
    loadSession,
    invalidateNavigation,
    readSessionDetail,
    clearCurrentSession,
    resumeSession,
    probeCatalog,
    setEngineEnabled,
    setPreference,
    cancelSession,
    deleteSession,
    getDatasources,
    updateDatasources,
    startLongbridgeOAuth,
    discoverMcpServers,
    importLongportFromDiscovery,
    getPortfolio,
    syncPortfolio,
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
