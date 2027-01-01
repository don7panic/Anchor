import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import path from "node:path";
import {
  type ClarificationAnswer,
  type DatasourceConfig,
  type PreflightAgent,
  type ThesisStatus,
  type WorkbenchEvent,
  cancelSessionResponseSchema,
  catalogRequestSchema,
  clarificationAnswerRequestSchema,
  createSessionRequestSchema,
  createSessionResponseSchema,
  createThesisRequestSchema,
  createTurnRequestSchema,
  createTurnResponseSchema,
  datasourceConfigSchema,
  deleteSessionResponseSchema,
  deleteThesisResponseSchema,
  enginePolicySchema,
  importLongportRequestSchema,
  listSessionsResponseSchema,
  listSkillsResponseSchema,
  listThesesResponseSchema,
  marketSearchQuerySchema,
  marketSymbolSchema,
  mcpDiscoveryResponseSchema,
  portfolioSnapshotSchema,
  preflightResponseSchema,
  researchPreferenceSchema,
  resumeSessionRequestSchema,
  resumeSessionResponseSchema,
  sessionDetailResponseSchema,
  submitClarificationResponseSchema,
  thesisResponseSchema,
  thesisStatusSchema,
  thesisSymbolSchema,
  updateDatasourcesRequestSchema,
  updateThesisRequestSchema,
  wsClientFrameSchema,
  wsEventFrameSchema,
  wsPongFrameSchema,
} from "@anchor/shared";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import {
  type DetectedAgent,
  type LocalAgentProfile,
  detectAvailableAgents,
} from "../acp/agent-profiles.js";
import type { CredentialsStore } from "../config/credentials.js";
import {
  discoverLocalMcpServers,
  extractDiscoveredLongportCredentials,
} from "../config/mcp-discovery.js";
import type { AnchorRepository } from "../db/repository.js";
import type { FuyaoLifecycle } from "../mcp/fuyao-lifecycle.js";
import type { LongbridgeOAuth } from "../mcp/longbridge-oauth.js";
import type { LongportLifecycle } from "../mcp/longport-lifecycle.js";
import { syncLongbridgePortfolio } from "../mcp/portfolio-sync.js";
import { FREE_MARKET_SOURCE_DESCRIPTORS } from "../mcp/providers/market-router.js";
import type { AnchorMcpHttpServer } from "../mcp/server.js";
import type { RunManager } from "../orchestrator/run-manager.js";
import { listSkillSummaries } from "../skills/loader.js";
import { eventView, evidenceView, reportView } from "./evidence-view.js";
import {
  MarketTimeoutError,
  getMarketQuote,
  searchMarket,
  withMarketDeadline,
} from "./market-view.js";

export const DEFAULT_BRIDGE_PORT = 3847;
export const SESSION_COOKIE_NAME = "anchor_sid";
const MAX_JSON_BODY_BYTES = 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export interface AnchorHttpWsServerOptions {
  repository: AnchorRepository;
  credentialsStore: CredentialsStore;
  longport?: LongportLifecycle | undefined;
  fuyao?: FuyaoLifecycle | undefined;
  longbridgeOAuth?: LongbridgeOAuth | undefined;
  discoveryHomeDir?: string | undefined;
  mcpServer: AnchorMcpHttpServer;
  runManager: RunManager;
  webDistDir?: string | undefined;
  skillsDir?: string | undefined;
  agentProfiles?: readonly LocalAgentProfile[] | undefined;
  agentsConfigPath?: string | undefined;
  detectAgents?: (() => readonly (DetectedAgent | PreflightAgent)[]) | undefined;
  bootstrapToken?: string | undefined;
  sessionCookieValue?: string | undefined;
}

export interface ListenResult {
  host: "127.0.0.1";
  port: number;
  baseUrl: string;
  bootstrapUrl: string;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}

function parseCookies(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key.length > 0) {
      cookies.set(key, value);
    }
  }
  return cookies;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload, "utf8"),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

function sendHtml(res: ServerResponse, statusCode: number, body: string): void {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(`<!doctype html><meta charset="utf-8">${body}`);
}

function writeUpgradeError(socket: Socket, statusCode: number, statusText: string): void {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
    socket.destroy();
  }
}

async function readJsonBody(
  req: IncomingMessage,
  options?: { allowEmpty?: boolean },
): Promise<{ ok: true; value: unknown } | { ok: false; statusCode: number; message: string }> {
  const raw = await new Promise<
    { ok: true; text: string } | { ok: false; statusCode: number; message: string }
  >((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.length;
      if (total > MAX_JSON_BODY_BYTES) {
        settled = true;
        resolve({
          ok: false,
          statusCode: 413,
          message: `Request body exceeds ${MAX_JSON_BODY_BYTES} bytes`,
        });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    });

    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, statusCode: 400, message: error.message });
    });
  });

  if (!raw.ok) {
    return raw;
  }

  const trimmed = raw.text.trim();
  if (trimmed.length === 0) {
    if (options?.allowEmpty) {
      return { ok: true, value: {} };
    }
    return { ok: false, statusCode: 400, message: "Request body is required" };
  }

  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    return { ok: false, statusCode: 400, message: "Invalid JSON request body" };
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

function decodePathParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function formatThesisValidationError(
  issues: readonly { message: string }[],
  fallback: string,
): string {
  const first = issues[0]?.message;
  if (first && /[\u4e00-\u9fff]/.test(first)) {
    return first;
  }
  return fallback;
}

function deriveSessionTitle(input: {
  title?: string | undefined;
  ticker?: string | undefined;
  prompt: string;
}): string {
  if (input.title && input.title.trim().length > 0) {
    return input.title.trim();
  }
  if (input.ticker && input.ticker.trim().length > 0) {
    return `${input.ticker.trim().toUpperCase()} 研究分析`;
  }
  const singleLine = input.prompt.replace(/\s+/g, " ").trim();
  const chars = Array.from(singleLine);
  return chars.length > 32 ? `${chars.slice(0, 31).join("")}…` : singleLine;
}

/**
 * Local loopback HTTP REST + WebSocket + Static SPA + embedded MCP server for Anchor Bridge.
 *
 * Security invariants:
 * - Strictly binds to `127.0.0.1` (never `0.0.0.0`).
 * - Same-origin POST /auth/session and legacy one-time bootstrap issue a port-scoped
 *   HttpOnly; SameSite=Strict; Path=/ session cookie.
 * - All `/api/*` and `/ws` endpoints require valid `Host === 127.0.0.1:<port>`,
 *   same-origin `Origin === http://127.0.0.1:<port>` (always on non-GET / WS or whenever `Origin`
 *   is present), and valid session cookie compared with `timingSafeEqual`.
 * - Embeds `AnchorMcpHttpServer.handleHttpRequest` for `/mcp/:runId` and `.well-known` probes.
 */
export class AnchorHttpWsServer {
  private readonly repository: AnchorRepository;
  private readonly credentialsStore: CredentialsStore;
  private readonly mcpServer: AnchorMcpHttpServer;
  private readonly runManager: RunManager;
  private readonly webDistDir: string | undefined;
  private readonly options: AnchorHttpWsServerOptions;

  private readonly bootstrapToken: string;
  private readonly sessionCookieValue: string;
  private bootstrapConsumed = false;

  private httpServer: HttpServer | undefined;
  private wsServer: WebSocketServer | undefined;
  private boundPort: number | undefined;
  private readonly wsSubscriptions = new Map<WebSocket, Set<string>>();

  constructor(options: AnchorHttpWsServerOptions) {
    this.options = options;
    this.repository = options.repository;
    this.credentialsStore = options.credentialsStore;
    this.mcpServer = options.mcpServer;
    this.runManager = options.runManager;
    this.webDistDir = options.webDistDir;
    this.bootstrapToken = options.bootstrapToken ?? randomBytes(32).toString("hex");
    this.sessionCookieValue = options.sessionCookieValue ?? randomBytes(32).toString("hex");
  }

  getBootstrapToken(): string {
    return this.bootstrapToken;
  }

  isBootstrapConsumed(): boolean {
    return this.bootstrapConsumed;
  }

  getPort(): number | undefined {
    return this.boundPort;
  }

  getBaseUrl(): string {
    if (this.boundPort === undefined) {
      throw new Error("AnchorHttpWsServer is not listening");
    }
    return `http://127.0.0.1:${this.boundPort}`;
  }

  getBootstrapUrl(): string {
    return `${this.getBaseUrl()}/auth/bootstrap?token=${this.bootstrapToken}`;
  }

  private publicEvent(event: WorkbenchEvent): WorkbenchEvent {
    return eventView(
      event,
      event.type === "evidence.recorded"
        ? this.repository.getEvidence(event.sessionId, event.evidenceId)
        : null,
    );
  }

  /** Broadcasts a persisted `WorkbenchEvent` to all WebSocket clients subscribed to its session. */
  broadcastEvent(event: WorkbenchEvent): void {
    const frame = wsEventFrameSchema.parse({ type: "event", event: this.publicEvent(event) });
    const serialized = JSON.stringify(frame);

    for (const [socket, sessionIds] of this.wsSubscriptions.entries()) {
      if (socket.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (sessionIds.has(event.sessionId)) {
        socket.send(serialized);
      }
    }
  }

  /** Starts the HTTP/WS server strictly bound to `127.0.0.1`. */
  async listen(port = DEFAULT_BRIDGE_PORT): Promise<ListenResult> {
    if (this.httpServer && this.boundPort !== undefined) {
      return {
        host: "127.0.0.1",
        port: this.boundPort,
        baseUrl: this.getBaseUrl(),
        bootstrapUrl: this.getBootstrapUrl(),
      };
    }

    const wsServer = new WebSocketServer({ noServer: true });
    wsServer.on("connection", (ws) => {
      this.handleWsConnection(ws);
    });

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res).catch((error) => {
        if (!res.writableEnded) {
          const message = error instanceof Error ? error.message : "Internal server error";
          sendJson(res, 500, { error: message });
        }
      });
    });

    server.on("upgrade", (req, socket, head) => {
      this.handleWsUpgrade(req, socket as Socket, head, wsServer);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    this.httpServer = server;
    this.wsServer = wsServer;
    this.boundPort = address.port;

    return {
      host: "127.0.0.1",
      port: address.port,
      baseUrl: this.getBaseUrl(),
      bootstrapUrl: this.getBootstrapUrl(),
    };
  }

  /** Gracefully closes all WebSocket connections and stops the HTTP server. */
  async close(): Promise<void> {
    const wsServer = this.wsServer;
    const server = this.httpServer;
    this.wsServer = undefined;
    this.httpServer = undefined;
    this.boundPort = undefined;

    for (const ws of this.wsSubscriptions.keys()) {
      try {
        ws.terminate();
      } catch {
        // Ignore socket teardown errors during shutdown.
      }
    }
    this.wsSubscriptions.clear();

    if (wsServer) {
      await new Promise<void>((resolve) => {
        wsServer.close(() => resolve());
      });
    }

    if (server) {
      server.closeIdleConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  }

  private getExpectedHost(req: IncomingMessage): string | undefined {
    const port = this.boundPort ?? req.socket?.localPort;
    if (port === undefined || port <= 0) {
      return undefined;
    }
    return `127.0.0.1:${port}`;
  }

  private isValidHost(req: IncomingMessage): boolean {
    const expectedHost = this.getExpectedHost(req);
    if (expectedHost === undefined) {
      return false;
    }
    return req.headers.host === expectedHost;
  }

  private isValidOrigin(req: IncomingMessage, requireOrigin: boolean): boolean {
    const expectedHost = this.getExpectedHost(req);
    if (expectedHost === undefined) {
      return false;
    }
    const expectedOrigin = `http://${expectedHost}`;
    const originHeader = req.headers.origin;

    if (originHeader === undefined) {
      return !requireOrigin;
    }
    return originHeader === expectedOrigin;
  }

  private getSessionCookieName(): string {
    return `${SESSION_COOKIE_NAME}_${this.boundPort}`;
  }

  private sessionCookieHeader(): string {
    return `${this.getSessionCookieName()}=${this.sessionCookieValue}; HttpOnly; SameSite=Strict; Path=/`;
  }

  private hasValidSessionCookie(req: IncomingMessage): boolean {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies.get(this.getSessionCookieName());
    if (sid === undefined) {
      return false;
    }
    return safeEqual(sid, this.sessionCookieValue);
  }

  private handleWsUpgrade(
    req: IncomingMessage,
    socket: Socket,
    head: Buffer,
    wsServer: WebSocketServer,
  ): void {
    const rawUrl = req.url ?? "/";
    let pathname: string;
    try {
      pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
    } catch {
      writeUpgradeError(socket, 400, "Bad Request");
      return;
    }

    if (pathname !== "/ws") {
      writeUpgradeError(socket, 404, "Not Found");
      return;
    }

    if (!this.isValidHost(req)) {
      writeUpgradeError(socket, 403, "Forbidden");
      return;
    }

    if (!this.isValidOrigin(req, true)) {
      writeUpgradeError(socket, 403, "Forbidden");
      return;
    }

    if (!this.hasValidSessionCookie(req)) {
      writeUpgradeError(socket, 401, "Unauthorized");
      return;
    }

    wsServer.handleUpgrade(req, socket, head, (ws) => {
      wsServer.emit("connection", ws, req);
    });
  }

  private handleWsConnection(ws: WebSocket): void {
    const subscribedSessions = new Set<string>();
    this.wsSubscriptions.set(ws, subscribedSessions);

    ws.on("message", (data) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawDataToString(data));
      } catch {
        return;
      }

      const parsed = wsClientFrameSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return;
      }

      const frame = parsed.data;
      if (frame.type === "ping") {
        if (ws.readyState === WebSocket.OPEN) {
          const pong = wsPongFrameSchema.parse({ type: "pong" });
          ws.send(JSON.stringify(pong));
        }
        return;
      }

      // Replay missed events synchronously before subscribing to live broadcasts
      const missedEvents = this.repository.listEventsAfter(frame.sessionId, frame.lastSeq);
      for (const event of missedEvents) {
        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }
        const eventFrame = wsEventFrameSchema.parse({
          type: "event",
          event: this.publicEvent(event),
        });
        ws.send(JSON.stringify(eventFrame));
      }
      subscribedSessions.add(frame.sessionId);
    });

    ws.on("close", () => {
      this.wsSubscriptions.delete(ws);
    });

    ws.on("error", () => {
      this.wsSubscriptions.delete(ws);
    });
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 1. Embedded MCP Streamable HTTP + .well-known discovery probes
    const handledByMcp = await this.mcpServer.handleHttpRequest(req, res);
    if (handledByMcp) {
      return;
    }

    const rawUrl = req.url ?? "/";
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Invalid request URL" });
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const pathname = parsedUrl.pathname;

    // 2. Host validation (DNS rebinding protection across all routes)
    if (!this.isValidHost(req)) {
      sendJson(res, 403, { error: "Forbidden: invalid Host header" });
      return;
    }

    // 3. Local session and legacy one-time Bootstrap Cookie exchange
    if (pathname === "/auth/session") {
      this.handleLocalSession(req, res, method);
      return;
    }
    if (pathname === "/auth/bootstrap") {
      this.handleBootstrap(method, parsedUrl, res);
      return;
    }

    // 4. Protected REST API
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      await this.handleApiRequest(req, res, method, parsedUrl);
      return;
    }

    // 5. Same-origin static SPA assets
    this.handleStaticRequest(res, method, rawUrl, pathname);
  }

  private handleLocalSession(req: IncomingMessage, res: ServerResponse, method: string): void {
    if (method !== "POST") {
      res.setHeader("Allow", "POST");
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }
    const site = req.headers["sec-fetch-site"];
    const mode = req.headers["sec-fetch-mode"];
    const dest = req.headers["sec-fetch-dest"];
    if (
      !this.isValidOrigin(req, true) ||
      (site !== undefined && site !== "same-origin") ||
      (mode !== undefined && mode !== "cors" && mode !== "same-origin") ||
      (dest !== undefined && dest !== "empty") ||
      req.headers["sec-fetch-user"] !== undefined
    ) {
      sendJson(res, 403, { error: "Forbidden: invalid session request origin or context" });
      return;
    }
    res.writeHead(204, {
      "Set-Cookie": this.sessionCookieHeader(),
      "Cache-Control": "no-store",
    });
    res.end();
  }

  private handleBootstrap(method: string, parsedUrl: URL, res: ServerResponse): void {
    if (method !== "GET") {
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    const token = parsedUrl.searchParams.get("token");
    if (this.bootstrapConsumed || token === null || !safeEqual(token, this.bootstrapToken)) {
      sendJson(res, 401, { error: "Unauthorized: invalid or already consumed bootstrap token" });
      return;
    }

    this.bootstrapConsumed = true;
    res.writeHead(302, {
      Location: "/",
      "Set-Cookie": this.sessionCookieHeader(),
      "Cache-Control": "no-store",
    });
    res.end();
  }

  private async handleApiRequest(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    url: URL,
  ): Promise<void> {
    const pathname = url.pathname;

    // OAuth providers redirect through a fresh browser tab, which does not carry
    // Anchor's localhost session cookie. Handle this callback before the normal
    // API session gate, then authenticate the authorization state internally.
    if (pathname === "/api/datasources/longbridge/oauth/callback") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const error = url.searchParams.get("error");
      if (error) {
        sendHtml(res, 400, `<h1>Longbridge 授权失败</h1><p>${escapeHtml(error)}</p>`);
        return;
      }
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (!code || !state || !this.options.longbridgeOAuth) {
        sendHtml(res, 400, "<h1>Longbridge 授权回调无效</h1>");
        return;
      }
      try {
        await this.options.longbridgeOAuth.complete(code, state);
        this.options.fuyao?.rememberCredentials(this.credentialsStore.read());
        await this.options.longport?.refresh();
        sendHtml(
          res,
          200,
          "<h1>Longbridge 已连接</h1><p>可以返回 Anchor 继续使用。</p><script>window.close()</script>",
        );
      } catch (e) {
        sendHtml(
          res,
          502,
          `<h1>Longbridge 授权失败</h1><p>${escapeHtml(e instanceof Error ? e.message : "token exchange failed")}</p>`,
        );
      }
      return;
    }

    const requireOrigin = method !== "GET" && method !== "HEAD";
    if (!this.isValidOrigin(req, requireOrigin)) {
      sendJson(res, 403, { error: "Forbidden: invalid Origin header" });
      return;
    }

    if (!this.hasValidSessionCookie(req)) {
      res.setHeader("X-Anchor-Auth", "session-required");
      res.setHeader("Cache-Control", "no-store");
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (pathname === "/api/market/search" || pathname === "/api/market/quote") {
      if (method !== "GET") {
        res.setHeader("Allow", "GET");
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const search = pathname === "/api/market/search";
      const key = search ? "q" : "symbol";
      const params = url.searchParams;
      const input = (search ? marketSearchQuerySchema : marketSymbolSchema).safeParse(
        params.get(key),
      );
      if (!input.success || [...params].length !== 1) {
        sendJson(res, 400, { error: "请输入有效的标的检索词或代码。" });
        return;
      }
      try {
        const body = await withMarketDeadline(async (signal) =>
          search ? searchMarket(input.data, signal) : getMarketQuote(input.data, signal),
        );
        sendJson(res, 200, body);
      } catch (error) {
        sendJson(res, error instanceof MarketTimeoutError ? 504 : 502, {
          error: "行情数据源查询失败，请稍后重试。",
          errorCode: "DATA_SOURCE_ERROR",
          guidance: "请确认网络连接或稍后重试。",
        });
      }
      return;
    }

    // GET /api/preflight
    if (pathname === "/api/preflight" && method === "GET") {
      this.handlePreflight(res);
      return;
    }

    if (
      method === "POST" &&
      ["/api/engine-policy", "/api/model-catalog", "/api/research-preference"].includes(pathname)
    ) {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.statusCode, { error: body.message });
        return;
      }
      try {
        if (pathname === "/api/engine-policy") {
          const input = enginePolicySchema.parse(body.value);
          this.runManager.setEngineEnabled(input.agentId, input.enabled);
          this.handlePreflight(res);
        } else if (pathname === "/api/model-catalog") {
          const input = catalogRequestSchema.parse(body.value);
          sendJson(
            res,
            200,
            await this.runManager.probeCatalog(
              input.modelId,
              undefined,
              input.agentId,
              input.forceRefresh,
            ),
          );
        } else {
          const input = researchPreferenceSchema.strict().parse(body.value);
          this.runManager.assertEngineEnabled(input.agentId);
          this.repository.setPreference(input);
          sendJson(res, 200, input);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Request failed";
        sendJson(res, message.startsWith("ENGINE_ACTIVE") ? 409 : 400, { error: message });
      }
      return;
    }

    // GET /api/skills
    if (pathname === "/api/skills") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const skills = listSkillSummaries(this.options.skillsDir);
      const body = listSkillsResponseSchema.parse({ skills });
      sendJson(res, 200, body);
      return;
    }

    // GET /api/mcp/discover
    if (pathname === "/api/mcp/discover") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const discovered = mcpDiscoveryResponseSchema.parse(
        discoverLocalMcpServers(
          this.options.discoveryHomeDir,
          process.env,
          this.credentialsStore.read(),
        ),
      );
      sendJson(res, 200, discovered);
      return;
    }

    // GET /api/portfolio | POST /api/portfolio/sync
    if (pathname === "/api/portfolio" || pathname === "/api/portfolio/sync") {
      if (
        (pathname === "/api/portfolio" && method !== "GET") ||
        (pathname === "/api/portfolio/sync" && method !== "POST")
      ) {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const snapshot = portfolioSnapshotSchema.parse(
        await syncLongbridgePortfolio(this.options.longport),
      );
      sendJson(res, 200, snapshot);
      return;
    }

    // POST /api/datasources/import-longport
    if (pathname === "/api/datasources/import-longport") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.statusCode, { error: body.message });
        return;
      }
      const parsed = importLongportRequestSchema.safeParse(body.value);
      if (!parsed.success) {
        sendJson(res, 400, { error: "Invalid candidateId" });
        return;
      }
      const creds = extractDiscoveredLongportCredentials(
        parsed.data.candidateId,
        this.options.discoveryHomeDir,
        process.env,
        this.credentialsStore.read(),
      );
      if (!creds) {
        sendJson(res, 404, {
          error:
            "未在所选本机 Agent 配置中找到完整的 Longbridge 三项凭证（LONGPORT_APP_KEY / SECRET / ACCESS_TOKEN）。",
        });
        return;
      }
      const updated = this.credentialsStore.updateFromRequest({
        longport: {
          enabled: true,
          transport: "stdio",
          appKey: creds.appKey,
          appSecret: creds.appSecret,
          accessToken: creds.accessToken,
        },
      });
      this.options.longport?.rememberCredentials(updated);
      this.options.fuyao?.rememberCredentials(updated);
      await this.options.longport?.refresh();
      const masked = datasourceConfigSchema.parse(this.datasourceConfig());
      sendJson(res, 200, masked);
      return;
    }

    if (pathname === "/api/datasources/longbridge/oauth/start") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      if (!this.options.longbridgeOAuth) {
        sendJson(res, 503, { error: "Longbridge OAuth unavailable" });
        return;
      }
      const redirectUri = `http://${req.headers.host ?? "127.0.0.1:3847"}/api/datasources/longbridge/oauth/callback`;
      try {
        sendJson(res, 200, await this.options.longbridgeOAuth.start(redirectUri));
      } catch (error) {
        sendJson(res, 502, {
          error: error instanceof Error ? error.message : "Longbridge OAuth start failed",
        });
      }
      return;
    }

    // GET /api/datasources | PUT /api/datasources
    if (pathname === "/api/datasources") {
      if (method === "GET") {
        const masked = datasourceConfigSchema.parse(this.datasourceConfig());
        sendJson(res, 200, masked);
        return;
      }
      if (method === "PUT") {
        await this.handleUpdateDatasources(req, res);
        return;
      }
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    // GET /api/theses | POST /api/theses
    if (pathname === "/api/theses") {
      if (method === "GET") {
        this.handleListTheses(res, url);
        return;
      }
      if (method === "POST") {
        await this.handleCreateThesis(req, res);
        return;
      }
      res.setHeader("Allow", "GET, POST");
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    // PATCH /api/theses/:id | DELETE /api/theses/:id
    const thesisMatch = /^\/api\/theses\/([^/]+)$/.exec(pathname);
    if (thesisMatch) {
      if (method !== "PATCH" && method !== "DELETE") {
        res.setHeader("Allow", "PATCH, DELETE");
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const thesisId = decodePathParam(thesisMatch[1] as string);
      if (thesisId === null || thesisId.trim().length === 0) {
        sendJson(res, 400, { error: "逻辑卡 ID 无效。" });
        return;
      }
      if (method === "PATCH") {
        await this.handleUpdateThesis(req, res, thesisId);
        return;
      }
      this.handleDeleteThesis(res, thesisId);
      return;
    }

    // GET /api/sessions | POST /api/sessions
    if (pathname === "/api/sessions") {
      if (method === "GET") {
        const sessions = this.repository.listSessions();
        const body = listSessionsResponseSchema.parse({ sessions });
        sendJson(res, 200, body);
        return;
      }
      if (method === "POST") {
        await this.handleCreateSession(req, res);
        return;
      }
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    // GET /api/sessions/:id/clarifications/:turnId
    const clarificationMatch = /^\/api\/sessions\/([^/]+)\/clarifications\/([^/]+)$/.exec(pathname);
    if (clarificationMatch) {
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }

      const sessionId = decodePathParam(clarificationMatch[1] as string);
      const turnId = decodePathParam(clarificationMatch[2] as string);
      if (sessionId === null || turnId === null) {
        sendJson(res, 400, { error: "Malformed clarification path" });
        return;
      }

      const clarificationSet = this.repository.getClarificationSet(sessionId, turnId);
      if (clarificationSet === null) {
        sendJson(res, 404, { error: "Clarification set not found" });
        return;
      }

      sendJson(res, 200, clarificationSet);
      return;
    }

    // POST /api/sessions/:id/clarifications/:turnId/answer
    const clarificationAnswerMatch =
      /^\/api\/sessions\/([^/]+)\/clarifications\/([^/]+)\/answer$/.exec(pathname);
    if (clarificationAnswerMatch) {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }

      const sessionId = decodePathParam(clarificationAnswerMatch[1] as string);
      const turnId = decodePathParam(clarificationAnswerMatch[2] as string);
      if (sessionId === null || turnId === null) {
        sendJson(res, 400, { error: "Malformed clarification path" });
        return;
      }

      if (this.repository.getSession(sessionId) === null) {
        sendJson(res, 404, { error: "Session not found" });
        return;
      }

      const bodyResult = await readJsonBody(req);
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
        return;
      }

      try {
        this.runManager.reconcileExpiredClarification(sessionId);
        const parsedRequest = clarificationAnswerRequestSchema.parse(bodyResult.value);
        if (parsedRequest.answerToTurnId !== turnId) {
          sendJson(res, 400, { error: "answerToTurnId does not match turnId" });
          return;
        }

        const existingSet = this.repository.getClarificationSet(sessionId, turnId);
        if (existingSet !== null && existingSet.status !== "pending") {
          sendJson(res, 400, { error: "Clarification set is not pending" });
          return;
        }

        const turn = this.repository.getTurn(turnId);
        if (this.runManager.isRunning(sessionId) || turn?.status === "RUNNING") {
          sendJson(res, 409, { error: "Session already has an active run" });
          return;
        }
        const shouldResume =
          turn !== null && turn.sessionId === sessionId && turn.status === "AWAITING_CLARIFICATION";

        if (shouldResume) {
          this.runManager.assertCanResumeAfterClarification(sessionId, turnId);
        }

        const nowMs = this.runManager.getCurrentTimeMs();
        if ("answers" in parsedRequest) {
          const batchResult = this.repository.answerClarificationBatch(
            sessionId,
            parsedRequest,
            nowMs,
          );
          for (const answer of batchResult.answers) {
            const event = this.repository.appendEvent({
              type: "question.answered",
              sessionId,
              turnId,
              payload: answer,
            });
            this.broadcastEvent(event);
          }

          if (!shouldResume) {
            const payload = submitClarificationResponseSchema.parse({
              set: batchResult.set,
              answers: batchResult.answers,
            });
            sendJson(res, 200, payload);
            return;
          }

          const handle = this.runManager.resumeAfterClarification(
            sessionId,
            turnId,
            batchResult.set,
            batchResult.answers,
          );
          void handle.done.catch(() => {});
          const updatedSession = this.repository.getSession(sessionId);
          const payload = submitClarificationResponseSchema.parse({
            set: batchResult.set,
            answers: batchResult.answers,
            resumed: true,
            ...(updatedSession !== null ? { session: updatedSession } : {}),
            turn: handle.turn,
          });
          sendJson(res, 200, payload);
          return;
        }

        const singleResult = this.repository.answerClarification(sessionId, parsedRequest, nowMs);
        const event = this.repository.appendEvent({
          type: "question.answered",
          sessionId,
          turnId,
          payload: singleResult.answer,
        });
        this.broadcastEvent(event);

        if (!shouldResume) {
          sendJson(res, 200, singleResult);
          return;
        }

        const answersList: ClarificationAnswer[] = [singleResult.answer];
        const handle = this.runManager.resumeAfterClarification(
          sessionId,
          turnId,
          singleResult.set,
          answersList,
        );
        void handle.done.catch(() => {});
        const updatedSession = this.repository.getSession(sessionId);
        const payload = submitClarificationResponseSchema.parse({
          set: singleResult.set,
          answer: singleResult.answer,
          resumed: true,
          ...(updatedSession !== null ? { session: updatedSession } : {}),
          turn: handle.turn,
        });
        sendJson(res, 200, payload);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid clarification answer";
        const statusCode =
          message === "Clarification set not found"
            ? 404
            : message.includes("already has an active run")
              ? 409
              : 400;
        sendJson(res, statusCode, { error: message });
      }
      return;
    }

    // POST /api/sessions/:id/turns
    const turnsMatch = /^\/api\/sessions\/([^/]+)\/turns$/.exec(pathname);
    if (turnsMatch) {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const sessionId = decodePathParam(turnsMatch[1] as string);
      if (sessionId === null) {
        sendJson(res, 400, { error: "Malformed session ID" });
        return;
      }
      await this.handleCreateTurn(req, res, sessionId);
      return;
    }

    // POST /api/sessions/:id/resume
    const resumeMatch = /^\/api\/sessions\/([^/]+)\/resume$/.exec(pathname);
    if (resumeMatch) {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const sessionId = decodePathParam(resumeMatch[1] as string);
      if (sessionId === null) {
        sendJson(res, 400, { error: "Malformed session ID" });
        return;
      }
      await this.handleResumeSession(req, res, sessionId);
      return;
    }

    // POST /api/sessions/:id/cancel
    const cancelMatch = /^\/api\/sessions\/([^/]+)\/cancel$/.exec(pathname);
    if (cancelMatch) {
      if (method !== "POST") {
        sendJson(res, 405, { error: "Method Not Allowed" });
        return;
      }
      const sessionId = decodePathParam(cancelMatch[1] as string);
      if (sessionId === null) {
        sendJson(res, 400, { error: "Malformed session ID" });
        return;
      }
      await this.handleCancelSession(res, sessionId);
      return;
    }

    // GET /api/sessions/:id | DELETE /api/sessions/:id
    const detailMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
    if (detailMatch) {
      const sessionId = decodePathParam(detailMatch[1] as string);
      if (sessionId === null) {
        sendJson(res, 400, { error: "Malformed session ID" });
        return;
      }
      if (method === "GET") {
        this.handleGetSessionDetail(res, sessionId);
        return;
      }
      if (method === "DELETE") {
        await this.handleDeleteSession(res, sessionId);
        return;
      }
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }

  private handlePreflight(res: ServerResponse): void {
    const detected = this.options.detectAgents
      ? this.options.detectAgents()
      : detectAvailableAgents({
          ...(this.options.agentProfiles !== undefined
            ? { profiles: this.options.agentProfiles }
            : {}),
          ...(this.options.agentsConfigPath !== undefined
            ? { configPath: this.options.agentsConfigPath }
            : {}),
        });

    const agents: PreflightAgent[] = detected.map((agent) => ({
      id: agent.id,
      ...(agent.name !== undefined ? { name: agent.name } : {}),
      available: agent.available,
      enabled: this.repository.isEngineEnabled(agent.id),
      command: agent.command,
      ...(agent.authenticatedHint !== undefined
        ? { authenticatedHint: agent.authenticatedHint }
        : {}),
    }));

    const ds = this.datasourceConfig();
    const payload = preflightResponseSchema.parse({
      agents,
      preference: this.repository.getPreference(),
      datasources: {
        yahoo: ds.yahoo.enabled,
        longport: ds.longport,
      },
    });

    sendJson(res, 200, payload);
  }

  private datasourceConfig(): DatasourceConfig {
    const config = this.credentialsStore.getMaskedDatasourceConfig();
    if (this.options.longport) {
      config.longport.transport = this.options.longport.transport;
      config.longport.runtime = this.options.longport.status;
    }
    if (this.options.fuyao && config.fuyao) {
      config.fuyao.runtime = this.options.fuyao.status;
    }
    return {
      ...config,
      freeMarketSources: [...FREE_MARKET_SOURCE_DESCRIPTORS],
    };
  }

  private async handleUpdateDatasources(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = updateDatasourcesRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: "Invalid datasource update payload",
      });
      return;
    }

    try {
      const updated = this.credentialsStore.updateFromRequest(parsed.data);
      this.options.longport?.rememberCredentials(updated);
      this.options.fuyao?.rememberCredentials(updated);
      if (parsed.data.longport) await this.options.longport?.refresh();
      if (parsed.data.fuyao) await this.options.fuyao?.refresh();
    } catch {
      sendJson(res, 400, { error: "无法保存数据源配置，请检查配置值及本地凭证文件权限。" });
      return;
    }

    const masked = datasourceConfigSchema.parse(this.datasourceConfig());
    sendJson(res, 200, masked);
  }

  private async handleCreateSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = createSessionRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: "Invalid create session payload",
        issues: parsed.error.issues,
      });
      return;
    }

    const input = parsed.data;
    const title = deriveSessionTitle({
      title: input.title,
      ticker: input.ticker,
      prompt: input.prompt,
    });

    const created = this.repository.createSession({
      title,
      ticker: input.ticker ?? null,
      preferredAgent: input.agentId,
      status: "IDLE",
    });

    let handle: ReturnType<RunManager["startRun"]>;
    try {
      handle = this.runManager.startRun(created.id, {
        modelId: input.modelId,
        effortId: input.effortId,
        prompt: input.prompt,
        agentId: input.agentId,
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.plainLanguage !== undefined ? { plainLanguage: input.plainLanguage } : {}),
        ...(input.skillId !== undefined ? { skillId: input.skillId } : {}),
      });
      void handle.done.catch(() => {});
    } catch (error) {
      this.repository.deleteSession(created.id);
      const message = error instanceof Error ? error.message : "Failed to start research session";
      sendJson(res, 400, { error: message });
      return;
    }

    const session = this.repository.getSession(created.id) ?? created;
    const payload = createSessionResponseSchema.parse({ session, turn: handle.turn });
    sendJson(res, 201, payload);
  }

  private handleGetSessionDetail(res: ServerResponse, sessionId: string): void {
    this.runManager.reconcileExpiredClarification(sessionId);
    const session = this.repository.getSession(sessionId);
    if (session === null) {
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    const latestSnapshot = this.repository.getLatestReportSnapshot(sessionId);
    const turns = this.repository.listTurns(sessionId);
    const latestCompletedReport = [...turns]
      .reverse()
      .find((turn) => turn.status === "COMPLETED" && turn.report !== null)?.report;
    const sessionReport = latestCompletedReport ?? latestSnapshot?.bundle ?? null;
    const evidence = this.repository.listEvidence(sessionId);
    const events = this.repository.listEventsAfter(sessionId, 0);
    const pendingClarification =
      session.status === "RUNNING" || this.runManager.isRunning(sessionId)
        ? null
        : this.runManager.getPendingClarification(sessionId);

    const payload = sessionDetailResponseSchema.parse({
      session,
      turns: turns.map((turn) => ({
        ...turn,
        report: turn.report ? reportView(turn.report) : null,
      })),
      report: sessionReport ? reportView(sessionReport) : null,
      evidence: evidence.map(evidenceView),
      events: events.map((event) => this.publicEvent(event)),
      pendingClarification,
    });
    sendJson(res, 200, payload);
  }

  private async handleCreateTurn(
    req: IncomingMessage,
    res: ServerResponse,
    sessionId: string,
  ): Promise<void> {
    const existing = this.repository.getSession(sessionId);
    if (existing === null) {
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = createTurnRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: "Invalid create turn payload",
        issues: parsed.error.issues,
      });
      return;
    }

    const input = parsed.data;
    let handle: ReturnType<RunManager["startTurn"]>;
    try {
      handle = this.runManager.startTurn(sessionId, {
        modelId: input.modelId,
        effortId: input.effortId,
        prompt: input.prompt,
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.plainLanguage !== undefined ? { plainLanguage: input.plainLanguage } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.skillId !== undefined ? { skillId: input.skillId } : {}),
        ...(input.approvedPlanTurnId !== undefined
          ? { approvedPlanTurnId: input.approvedPlanTurnId }
          : {}),
      });
      void handle.done.catch(() => {});
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to start research turn";
      const statusCode =
        message.includes("already has an active run") || message.startsWith("CLARIFICATION_PENDING")
          ? 409
          : 400;
      sendJson(res, statusCode, { error: message });
      return;
    }

    const updated = this.repository.getSession(sessionId) ?? existing;
    const payload = createTurnResponseSchema.parse({
      session: updated,
      turn: handle.turn,
    });
    sendJson(res, 202, payload);
  }

  private async handleResumeSession(
    req: IncomingMessage,
    res: ServerResponse,
    sessionId: string,
  ): Promise<void> {
    const existing = this.repository.getSession(sessionId);
    if (existing === null) {
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    const bodyResult = await readJsonBody(req, { allowEmpty: true });
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = resumeSessionRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: "Invalid resume session payload",
        issues: parsed.error.issues,
      });
      return;
    }

    let handle: ReturnType<RunManager["resumeRun"]>;
    try {
      handle = this.runManager.resumeRun(sessionId, {
        modelId: parsed.data.modelId,
        effortId: parsed.data.effortId,
        ...(parsed.data.agentId !== undefined ? { agentId: parsed.data.agentId } : {}),
      });
      void handle.done.catch(() => {});
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to resume session";
      const statusCode =
        message.includes("already has an active run") || message.startsWith("CLARIFICATION_PENDING")
          ? 409
          : 400;
      sendJson(res, statusCode, { error: message });
      return;
    }

    const updated = this.repository.getSession(sessionId) ?? existing;
    const payload = resumeSessionResponseSchema.parse({ session: updated, turn: handle.turn });
    sendJson(res, 200, payload);
  }

  private async handleCancelSession(res: ServerResponse, sessionId: string): Promise<void> {
    const existing = this.repository.getSession(sessionId);
    if (existing === null) {
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    const cancelled = await this.runManager.cancelRun(sessionId);
    const updated = this.repository.getSession(sessionId) ?? existing;
    const payload = cancelSessionResponseSchema.parse({
      session: updated,
      cancelled,
    });
    sendJson(res, 200, payload);
  }

  private async handleDeleteSession(res: ServerResponse, sessionId: string): Promise<void> {
    const existing = this.repository.getSession(sessionId);
    if (existing === null) {
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    if (existing.status === "RUNNING" || existing.status === "AWAITING_CLARIFICATION") {
      await this.runManager.cancelRun(sessionId);
    }

    for (const subscribed of this.wsSubscriptions.values()) {
      subscribed.delete(sessionId);
    }

    const deleted = this.repository.deleteSession(sessionId);
    const payload = deleteSessionResponseSchema.parse({
      id: sessionId,
      deleted,
    });
    sendJson(res, 200, payload);
  }

  private handleListTheses(res: ServerResponse, url: URL): void {
    const filters: { status?: ThesisStatus; symbol?: string } = {};

    const rawStatus = url.searchParams.get("status");
    if (rawStatus !== null) {
      const parsedStatus = thesisStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        sendJson(res, 400, { error: "无效的状态筛选参数，仅支持 active 或 archived。" });
        return;
      }
      filters.status = parsedStatus.data;
    }

    const rawSymbol = url.searchParams.get("symbol");
    if (rawSymbol !== null) {
      const parsedSymbol = thesisSymbolSchema.safeParse(rawSymbol);
      if (!parsedSymbol.success) {
        sendJson(res, 400, { error: "无效的标的代码参数。" });
        return;
      }
      filters.symbol = parsedSymbol.data;
    }

    const theses = this.repository.listTheses(filters);
    const payload = listThesesResponseSchema.parse({ theses });
    sendJson(res, 200, payload);
  }

  private async handleCreateThesis(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = createThesisRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: formatThesisValidationError(
          parsed.error.issues,
          "逻辑卡参数校验失败，请检查必填项与字数限制。",
        ),
      });
      return;
    }

    const created = this.repository.createThesis(parsed.data);
    const payload = thesisResponseSchema.parse({ thesis: created });
    sendJson(res, 201, payload);
  }

  private async handleUpdateThesis(
    req: IncomingMessage,
    res: ServerResponse,
    thesisId: string,
  ): Promise<void> {
    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.statusCode, { error: bodyResult.message });
      return;
    }

    const parsed = updateThesisRequestSchema.safeParse(bodyResult.value);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: formatThesisValidationError(
          parsed.error.issues,
          "逻辑卡更新参数校验失败，请检查字段格式与字数限制。",
        ),
      });
      return;
    }

    const updated = this.repository.updateThesis(thesisId, parsed.data);
    if (updated === null) {
      sendJson(res, 404, { error: "逻辑卡不存在。" });
      return;
    }

    const payload = thesisResponseSchema.parse({ thesis: updated });
    sendJson(res, 200, payload);
  }

  private handleDeleteThesis(res: ServerResponse, thesisId: string): void {
    const deleted = this.repository.deleteThesis(thesisId);
    if (!deleted) {
      sendJson(res, 404, { error: "逻辑卡不存在。" });
      return;
    }

    const payload = deleteThesisResponseSchema.parse({
      id: thesisId,
      deleted: true,
    });
    sendJson(res, 200, payload);
  }

  private handleStaticRequest(
    res: ServerResponse,
    method: string,
    rawUrl: string,
    pathname: string,
  ): void {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method Not Allowed" });
      return;
    }

    if (!this.webDistDir || !existsSync(this.webDistDir)) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const rawPathOnly = rawUrl.split(/[?#]/, 1)[0] ?? pathname;
    let decodedRawPath: string;
    let decodedPath: string;
    try {
      decodedRawPath = decodeURIComponent(rawPathOnly);
      decodedPath = decodeURIComponent(pathname);
    } catch {
      sendJson(res, 400, { error: "Malformed URL path" });
      return;
    }

    // Reject path traversal and null bytes before URL dot-segment normalization or resolving
    const rawSegments = decodedRawPath.split(/[\\/]+/);
    const normalizedSegments = decodedPath.split(/[\\/]+/);
    if (
      decodedRawPath.includes("\0") ||
      decodedPath.includes("\0") ||
      rawSegments.includes("..") ||
      normalizedSegments.includes("..")
    ) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    const resolvedRoot = path.resolve(this.webDistDir);
    const relativePath = decodedPath.replace(/^\/+/, "");
    const candidatePath = path.resolve(resolvedRoot, relativePath);

    if (candidatePath !== resolvedRoot && !candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    let targetFile: string | undefined;
    if (relativePath.length > 0 && existsSync(candidatePath) && statSync(candidatePath).isFile()) {
      targetFile = candidatePath;
    } else {
      const indexFile = path.join(resolvedRoot, "index.html");
      if (existsSync(indexFile) && statSync(indexFile).isFile()) {
        targetFile = indexFile;
      }
    }

    if (!targetFile) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const content = readFileSync(targetFile);

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": content.length,
    });
    if (method === "HEAD") {
      res.end();
    } else {
      res.end(content);
    }
  }
}
