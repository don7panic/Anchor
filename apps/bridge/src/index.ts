import { homedir } from "node:os";
import path from "node:path";
import { type PreflightAgent, WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import {
  type DetectedAgent,
  type LocalAgentProfile,
  detectAvailableAgents,
  loadAgentProfiles,
} from "./acp/agent-profiles.js";
import type { AcpSessionRunnerOptions } from "./acp/session-runner.js";
import { CredentialsStore } from "./config/credentials.js";
import { AnchorRepository } from "./db/repository.js";
import { FuyaoLifecycle } from "./mcp/fuyao-lifecycle.js";
import { LongbridgeOAuth } from "./mcp/longbridge-oauth.js";
import { LongportLifecycle } from "./mcp/longport-lifecycle.js";
import type { PassthroughMcpProxy } from "./mcp/passthrough-proxy.js";
import {
  AnchorMcpHttpServer,
  type AnchorMcpHttpServerOptions,
  type BuiltinDataProviders,
} from "./mcp/server.js";
import {
  type AcpSessionRunnerLike,
  RunManager,
  type RunManagerOptions,
} from "./orchestrator/run-manager.js";
import {
  AnchorHttpWsServer,
  type AnchorHttpWsServerOptions,
  DEFAULT_BRIDGE_PORT,
  SESSION_COOKIE_NAME,
} from "./server/http-ws-server.js";

export {
  AnchorHttpWsServer,
  type AnchorHttpWsServerOptions,
  DEFAULT_BRIDGE_PORT,
  SESSION_COOKIE_NAME,
  AnchorRepository,
  CredentialsStore,
  AnchorMcpHttpServer,
  RunManager,
  detectAvailableAgents,
  loadAgentProfiles,
};

export function bridgeInfo() {
  return { name: "anchor-bridge", schemaVersion: WORKBENCH_SCHEMA_VERSION };
}

export function resolveDefaultDbPath(): string {
  return path.join(homedir(), ".anchor", "anchor.db");
}

export interface StartAnchorBridgeOptions {
  port?: number | undefined;
  dbPath?: string | undefined;
  credentialsPath?: string | undefined;
  webDistDir?: string | undefined;
  agentProfiles?: readonly LocalAgentProfile[] | undefined;
  agentsConfigPath?: string | undefined;
  skillsDir?: string | undefined;
  defaultSkillId?: string | undefined;
  runTimeoutMs?: number | undefined;
  maxToolCalls?: number | undefined;
  shutdownGraceMs?: number | undefined;
  stdioShimCommand?: string | undefined;
  stdioShimArgs?: readonly string[] | undefined;
  providers?: BuiltinDataProviders | undefined;
  passthroughProxies?: readonly PassthroughMcpProxy[] | undefined;
  longportFetch?: typeof fetch | undefined;
  fuyaoFetch?: typeof fetch | undefined;
  discoveryHomeDir?: string | undefined;
  detectAgents?: (() => readonly (DetectedAgent | PreflightAgent)[]) | undefined;
  createRunner?: ((options: AcpSessionRunnerOptions) => AcpSessionRunnerLike) | undefined;
  bootstrapToken?: string | undefined;
  sessionCookieValue?: string | undefined;
  now?: (() => string) | undefined;
}

export interface AnchorBridgeInstance {
  host: "127.0.0.1";
  port: number;
  baseUrl: string;
  bootstrapUrl: string;
  bootstrapToken: string;
  reconciledCount: number;
  repository: AnchorRepository;
  credentialsStore: CredentialsStore;
  mcpServer: AnchorMcpHttpServer;
  runManager: RunManager;
  server: AnchorHttpWsServer;
  close: () => Promise<void>;
}

/**
 * Unified startup factory for Anchor Bridge (shared by CLI, Playwright E2E, and Real CLI Probe).
 *
 * Initializes SQLite (reconciling any interrupted `RUNNING` sessions), `CredentialsStore`,
 * `AnchorMcpHttpServer`, `RunManager`, and `AnchorHttpWsServer` bound strictly to `127.0.0.1`.
 */
export async function startAnchorBridge(
  options: StartAnchorBridgeOptions = {},
): Promise<AnchorBridgeInstance> {
  const dbPath = options.dbPath ?? resolveDefaultDbPath();
  const repository = new AnchorRepository(dbPath);
  const reconciledCount = repository.reconcileInterruptedSessions();
  const credentialsStore = new CredentialsStore(options.credentialsPath);
  const longport = new LongportLifecycle(credentialsStore, repository, options.longportFetch);
  const fuyao = new FuyaoLifecycle(credentialsStore, repository, options.fuyaoFetch);
  const longbridgeOAuth = new LongbridgeOAuth(credentialsStore, options.longportFetch ?? fetch);

  const refs: { runManager?: RunManager; server?: AnchorHttpWsServer } = {};

  const requestedPort = options.port ?? DEFAULT_BRIDGE_PORT;
  const mcpOptions: AnchorMcpHttpServerOptions = {
    repository,
    longport,
    fuyao,
    ...(requestedPort > 0 ? { expectedPort: requestedPort } : {}),
    ...(options.maxToolCalls !== undefined ? { maxToolCalls: options.maxToolCalls } : {}),
    ...(options.skillsDir !== undefined ? { skillsDir: options.skillsDir } : {}),
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
    ...(options.passthroughProxies !== undefined
      ? { passthroughProxies: options.passthroughProxies }
      : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    onEvidenceRecorded: (record) => {
      refs.runManager?.handleEvidenceRecorded(record);
    },
    onToolCalled: (event) => {
      refs.runManager?.handleToolCalled(event);
    },
    onDataSourceError: (event) => {
      refs.runManager?.handleDataSourceError(event);
    },
    onClarificationAsked: (set) => {
      refs.runManager?.handleClarificationAsked(set);
    },
  };
  const mcpServer = new AnchorMcpHttpServer(mcpOptions);

  const runManagerOptions: RunManagerOptions = {
    repository,
    mcpServer,
    ...(options.agentProfiles !== undefined ? { agentProfiles: options.agentProfiles } : {}),
    ...(options.agentsConfigPath !== undefined
      ? { agentsConfigPath: options.agentsConfigPath }
      : {}),
    ...(options.skillsDir !== undefined ? { skillsDir: options.skillsDir } : {}),
    ...(options.defaultSkillId !== undefined ? { defaultSkillId: options.defaultSkillId } : {}),
    ...(options.runTimeoutMs !== undefined ? { runTimeoutMs: options.runTimeoutMs } : {}),
    ...(options.maxToolCalls !== undefined ? { maxToolCalls: options.maxToolCalls } : {}),
    ...(options.shutdownGraceMs !== undefined ? { shutdownGraceMs: options.shutdownGraceMs } : {}),
    ...(options.stdioShimCommand !== undefined
      ? { stdioShimCommand: options.stdioShimCommand }
      : {}),
    ...(options.stdioShimArgs !== undefined ? { stdioShimArgs: options.stdioShimArgs } : {}),
    ...(options.createRunner !== undefined ? { createRunner: options.createRunner } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    onEvent: (event) => {
      refs.server?.broadcastEvent(event);
    },
  };
  const runManager = new RunManager(runManagerOptions);
  refs.runManager = runManager;
  mcpServer.setOnRunAgent((request) => runManager.runSpecialist(request));

  const serverOptions: AnchorHttpWsServerOptions = {
    repository,
    credentialsStore,
    longport,
    fuyao,
    longbridgeOAuth,
    discoveryHomeDir: options.discoveryHomeDir,
    mcpServer,
    runManager,
    ...(options.webDistDir !== undefined ? { webDistDir: options.webDistDir } : {}),
    ...(options.skillsDir !== undefined ? { skillsDir: options.skillsDir } : {}),
    ...(options.agentProfiles !== undefined ? { agentProfiles: options.agentProfiles } : {}),
    ...(options.agentsConfigPath !== undefined
      ? { agentsConfigPath: options.agentsConfigPath }
      : {}),
    ...(options.detectAgents !== undefined ? { detectAgents: options.detectAgents } : {}),
    ...(options.bootstrapToken !== undefined ? { bootstrapToken: options.bootstrapToken } : {}),
    ...(options.sessionCookieValue !== undefined
      ? { sessionCookieValue: options.sessionCookieValue }
      : {}),
  };
  const server = new AnchorHttpWsServer(serverOptions);
  refs.server = server;

  let listenInfo: Awaited<ReturnType<AnchorHttpWsServer["listen"]>>;
  try {
    listenInfo = await server.listen(requestedPort);
  } catch (error) {
    repository.close();
    throw error;
  }

  // Synchronize actual bound port (important when port === 0) into embedded MCP server options
  mcpOptions.expectedPort = listenInfo.port;
  void longport.refresh();
  void fuyao.refresh();

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    try {
      await longport.close();
      await fuyao.close();
      await runManager.shutdown();
      await server.close();
      await mcpServer.close();
    } finally {
      repository.close();
    }
  };

  return {
    host: listenInfo.host,
    port: listenInfo.port,
    baseUrl: listenInfo.baseUrl,
    bootstrapUrl: listenInfo.bootstrapUrl,
    bootstrapToken: server.getBootstrapToken(),
    reconciledCount,
    repository,
    credentialsStore,
    mcpServer,
    runManager,
    server,
    close,
  };
}
