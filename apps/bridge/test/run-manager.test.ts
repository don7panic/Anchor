import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceRecord, WorkbenchEvent } from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LocalAgentProfile } from "../src/acp/agent-profiles.js";
import type { AcpRunResult, AcpSessionRunnerOptions } from "../src/acp/session-runner.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorMcpHttpServer } from "../src/mcp/server.js";
import {
  type AcpSessionRunnerLike,
  DEFAULT_MAX_TOOL_CALLS,
  DEFAULT_RUN_TIMEOUT_MS,
  MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
  RunManager,
  buildPriorEvidenceManifest,
} from "../src/orchestrator/run-manager.js";
import type { MockAcpCapture } from "./mock-acp-agent.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_AGENT_PATH = path.resolve(__dirname, "./mock-acp-agent.ts");
const TSX_BIN_PATH = path.resolve(__dirname, "../../../node_modules/.bin/tsx");
const SHIM_SCRIPT_PATH = path.resolve(__dirname, "../src/mcp/stdio-shim.ts");

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function createMockProfiles(
  overrides?: Partial<Record<"agy" | "codex", Partial<LocalAgentProfile>>>,
): LocalAgentProfile[] {
  return [
    {
      id: "agy",
      name: "Mock Antigravity",
      command: TSX_BIN_PATH,
      args: [MOCK_AGENT_PATH],
      mcpTransport: "http",
      quotaErrorPatterns: ["rate\\s*limit", "quota", "resource_exhausted", "\\b429\\b"],
      ...overrides?.agy,
    },
    {
      id: "codex",
      name: "Mock Codex",
      command: TSX_BIN_PATH,
      args: [MOCK_AGENT_PATH],
      mcpTransport: "stdio",
      quotaErrorPatterns: ["rate\\s*limit", "quota", "usage\\s*limit", "\\b429\\b"],
      ...overrides?.codex,
    },
  ];
}

function makeEvidenceRecord(index: number, summary: string): EvidenceRecord {
  const hex = index.toString(16).padStart(8, "0");
  return {
    evidenceId: `ev_${hex}`,
    sessionId: "sess-manifest",
    kind: "market_data",
    source: "yahoo_finance",
    title: `Quote ${index}`,
    asOf: "2026-12-19T12:00:00.000Z",
    summary,
    rawPayload: { index },
  };
}

describe("buildPriorEvidenceManifest", () => {
  it("returns empty string for empty records or non-positive byte limit", () => {
    expect(buildPriorEvidenceManifest([])).toBe("");
    expect(buildPriorEvidenceManifest([makeEvidenceRecord(1, "AAPL $200")], 0)).toBe("");
    expect(buildPriorEvidenceManifest([makeEvidenceRecord(1, "AAPL $200")], -10)).toBe("");
  });

  it("formats single-line summaries and keeps manifest within 4 KB budget", () => {
    const longSummary = "Revenue\n  grew   sharply ".repeat(20);
    const records = [
      makeEvidenceRecord(1, longSummary),
      makeEvidenceRecord(2, "MSFT quote $420.50"),
    ];

    const manifest = buildPriorEvidenceManifest(records);
    expect(Buffer.byteLength(manifest, "utf8")).toBeLessThanOrEqual(
      MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
    );
    expect(manifest).toContain("- [ev_00000001] yahoo_finance | 2026-12-19T12:00:00.000Z |");
    expect(manifest).toContain("...");
    expect(manifest).toContain(
      "- [ev_00000002] yahoo_finance | 2026-12-19T12:00:00.000Z | MSFT quote $420.50",
    );
    expect(manifest.split("\n")).toHaveLength(2);
  });

  it("truncates large record sets strictly <= 4096 bytes with omission footer", () => {
    const records = Array.from({ length: 120 }, (_, i) =>
      makeEvidenceRecord(
        i + 1,
        `Company ${i + 1} quarterly earnings summary with metrics and valuation multiples`,
      ),
    );

    const manifest = buildPriorEvidenceManifest(records, MAX_PRIOR_EVIDENCE_MANIFEST_BYTES);
    expect(Buffer.byteLength(manifest, "utf8")).toBeLessThanOrEqual(
      MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
    );
    expect(manifest).toContain("omitted");
    expect(manifest).toContain("call list_evidence for full list");
  });

  it("handles tiny byte limits safely including multi-byte UTF-8 characters", () => {
    const records = [makeEvidenceRecord(1, "苹果公司财报数据摘要")];
    const tiny = buildPriorEvidenceManifest(records, 20);
    expect(Buffer.byteLength(tiny, "utf8")).toBeLessThanOrEqual(20);
    expect(tiny.length).toBeGreaterThan(0);

    // Trigger UTF-8 boundary check with non-ASCII text
    const small = buildPriorEvidenceManifest(
      [makeEvidenceRecord(1, "中文摘要".repeat(40)), makeEvidenceRecord(2, "中文摘要".repeat(40))],
      10,
    );
    expect(Buffer.byteLength(small, "utf8")).toBeLessThanOrEqual(10);
  });
});

describe("RunManager & AcpSessionRunner integration", () => {
  let tempDir: string;
  let repository: AnchorRepository;
  let mcpServer: AnchorMcpHttpServer;
  let runManager: RunManager;
  let events: WorkbenchEvent[];

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-run-manager-test-"));
    const dbPath = path.join(tempDir, "anchor.db");
    repository = new AnchorRepository(dbPath);
    events = [];

    mcpServer = new AnchorMcpHttpServer({
      repository,
      providers: {
        yahooQuote: async (ticker) => ({
          ticker,
          price: ticker === "MSFT" ? 420.5 : 225.75,
          currency: "USD",
          asOf: "2026-12-19T12:00:00.000Z",
          url: `https://finance.yahoo.com/quote/${ticker}`,
        }),
      },
      onEvidenceRecorded: (record) => {
        runManager.handleEvidenceRecorded(record);
      },
      onToolCalled: (event) => {
        runManager.handleToolCalled(event);
      },
      onDataSourceError: (event) => {
        runManager.handleDataSourceError(event);
      },
    });
    await mcpServer.listen(0);

    runManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      shutdownGraceMs: 250,
      stdioShimCommand: TSX_BIN_PATH,
      stdioShimArgs: [SHIM_SCRIPT_PATH],
      onEvent: (event) => {
        events.push(event);
      },
      now: () => "2026-12-19T12:30:00.000Z",
    });
  });

  afterEach(async () => {
    await runManager.shutdown();
    await mcpServer.close();
    repository.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("TC-ACP-01: initializes ACP with zero fs/terminal capabilities, single local MCP endpoint, 0700 empty cwd, and strips datasource secrets", async () => {
    const session = repository.createSession({
      title: "AAPL Fundamental Analysis",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const capturePath = path.join(tempDir, "capture-acp-01.json");

    const handle = runManager.startRun(session.id, {
      prompt: "Analyze AAPL valuation and recent price action.",
      extraEnv: {
        MOCK_ACP_SCENARIO: "complete",
        MOCK_ACP_CAPTURE_PATH: capturePath,
        // Attempt to pass sensitive datasource keys — must be stripped by buildSafeAgentEnv
        LONGPORT_APP_KEY: "secret-app-key",
        LONGPORT_APP_SECRET: "secret-app-secret",
        ANCHOR_SEC_USER_AGENT: "Anchor/1.0 secret@example.com",
      },
    });

    expect(runManager.isRunning(session.id)).toBe(true);
    expect(runManager.getActiveRunCount()).toBe(1);

    const result = await handle.done;

    expect(result.status).toBe("COMPLETED");
    expect(result.reportId).toBeDefined();
    expect(result.bundle).toBeDefined();
    expect(result.bundle?.frozenEvidence.length).toBe(1);
    expect(result.bundle?.audit.validCitations.length).toBe(1);
    expect(result.bundle?.audit.missingCitations).toEqual([]);
    expect(runManager.isRunning(session.id)).toBe(false);
    expect(runManager.getActiveRunCount()).toBe(0);

    const capture = JSON.parse(readFileSync(capturePath, "utf8")) as MockAcpCapture;
    // Zero fs / terminal capabilities
    expect(capture.initializeParams?.clientCapabilities?.fs?.readTextFile).toBeFalsy();
    expect(capture.initializeParams?.clientCapabilities?.fs?.writeTextFile).toBeFalsy();
    expect(capture.initializeParams?.clientCapabilities?.terminal).toBeFalsy();

    // Single MCP server pointing to local /mcp/<128bit-runId>
    const mcpServers = capture.newSessionParams?.mcpServers ?? [];
    expect(mcpServers).toHaveLength(1);
    const firstServer = mcpServers[0];
    expect(firstServer).toBeDefined();
    expect("type" in (firstServer ?? {}) && (firstServer as { type: string }).type).toBe("http");
    expect((firstServer as { url: string }).url).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{32}$/,
    );

    // 0700 empty temp directory at startup, cleaned up after completion
    expect(capture.cwdMode).toBe(0o700);
    expect(capture.cwdEntriesAtStart).toEqual([]);
    expect(existsSync(capture.cwd)).toBe(false);

    // Zero leaked datasource credentials in ACP child env
    expect(capture.envKeys).not.toContain("LONGPORT_APP_KEY");
    expect(capture.envKeys).not.toContain("LONGPORT_APP_SECRET");
    expect(capture.envKeys).not.toContain("ANCHOR_SEC_USER_AGENT");

    // Structured WorkbenchEvents persisted
    expect(events.some((e) => e.type === "session.state" && e.status === "RUNNING")).toBe(true);
    expect(events.some((e) => e.type === "evidence.recorded")).toBe(true);
    expect(events.some((e) => e.type === "tool.called" && e.status === "succeeded")).toBe(true);
    expect(events.some((e) => e.type === "agent.delta" && e.stream === "thought")).toBe(true);
    expect(events.some((e) => e.type === "agent.delta" && e.stream === "message")).toBe(true);
    expect(events.some((e) => e.type === "run.completed")).toBe(true);
  });

  it("enforces PermissionGate in ACP session and persists tool.denied event for native bash", async () => {
    const session = repository.createSession({
      title: "Permission Check Session",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const capturePath = path.join(tempDir, "capture-perm.json");

    const handle = runManager.startRun(session.id, {
      prompt: "Check AAPL with permission gate",
      extraEnv: {
        MOCK_ACP_SCENARIO: "permission_check",
        MOCK_ACP_CAPTURE_PATH: capturePath,
      },
    });

    const result = await handle.done;
    expect(result.status).toBe("COMPLETED");

    const capture = JSON.parse(readFileSync(capturePath, "utf8")) as MockAcpCapture;
    expect(capture.permissionResponses).toHaveLength(2);
    expect(capture.permissionResponses[0]?.outcome).toEqual({
      outcome: "selected",
      optionId: "allow_once",
    });
    expect(capture.permissionResponses[1]?.outcome).toEqual({
      outcome: "selected",
      optionId: "reject_once",
    });

    const deniedEvent = events.find((e) => e.type === "tool.denied");
    expect(deniedEvent).toBeDefined();
    if (deniedEvent?.type === "tool.denied") {
      expect(deniedEvent.toolName).toBe("bash");
    }
  });

  it("TC-ACP-02: normalizes quota error to PAUSED_QUOTA and resumes on codex with <= 4 KB priorEvidenceManifest", async () => {
    const session = repository.createSession({
      title: "AAPL vs MSFT Comparison",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const agyCapturePath = path.join(tempDir, "capture-agy.json");
    const codexCapturePath = path.join(tempDir, "capture-codex.json");

    // Step 1: agy fetches 2 evidence records then hits 429 rate limit
    const firstHandle = runManager.startRun(session.id, {
      prompt: "Compare AAPL and MSFT valuations.",
      agentId: "agy",
      extraEnv: {
        MOCK_ACP_SCENARIO: "quota_after_two_evidence",
        MOCK_ACP_CAPTURE_PATH: agyCapturePath,
      },
    });

    const firstResult = await firstHandle.done;
    expect(firstResult.status).toBe("PAUSED_QUOTA");
    expect(firstResult.errorCode).toBe("ENGINE_QUOTA_OR_AUTH");

    const pausedSession = repository.getSession(session.id);
    expect(pausedSession?.status).toBe("PAUSED_QUOTA");

    const savedEvidence = repository.listEvidence(session.id);
    expect(savedEvidence).toHaveLength(2);

    const failedEvent = events.find((e) => e.type === "run.failed");
    expect(failedEvent).toBeDefined();
    if (failedEvent?.type === "run.failed") {
      expect(failedEvent.errorCode).toBe("ENGINE_QUOTA_OR_AUTH");
      expect(failedEvent.recoverable).toBe(true);
    }

    // Step 2: resume on codex (same sessionId, retains both evidence records, injects priorEvidenceManifest <= 4096 bytes)
    const resumeHandle = runManager.resumeRun(session.id, {
      agentId: "codex",
      extraEnv: {
        MOCK_ACP_SCENARIO: "resume_complete",
        MOCK_ACP_CAPTURE_PATH: codexCapturePath,
      },
    });

    expect(resumeHandle.sessionId).toBe(session.id);
    expect(resumeHandle.agentId).toBe("codex");

    const resumeResult = await resumeHandle.done;
    expect(resumeResult.status).toBe("COMPLETED");
    expect(resumeResult.bundle).toBeDefined();
    expect(resumeResult.bundle?.frozenEvidence).toHaveLength(2);
    expect(resumeResult.bundle?.audit.missingCitations).toEqual([]);
    expect(resumeResult.bundle?.audit.validCitations.sort()).toEqual(
      savedEvidence.map((e) => e.evidenceId).sort(),
    );

    const codexCapture = JSON.parse(readFileSync(codexCapturePath, "utf8")) as MockAcpCapture;
    // Verify stdio-shim config was passed to codex
    expect(codexCapture.newSessionParams?.mcpServers).toHaveLength(1);
    const codexPrompt = codexCapture.promptText ?? "";
    for (const ev of savedEvidence) {
      expect(codexPrompt).toContain(ev.evidenceId);
    }

    const expectedManifest = buildPriorEvidenceManifest(
      savedEvidence,
      MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
    );
    expect(Buffer.byteLength(expectedManifest, "utf8")).toBeLessThanOrEqual(4096);
    expect(codexPrompt).toContain(expectedManifest);
    // Codex did not re-fetch already-collected tools
    expect(codexCapture.mcpToolResults).toHaveLength(0);

    expect(events.some((e) => e.type === "run.completed")).toBe(true);
  });

  it("TC-ACP-03 (tool limit): aborts run with LOCAL_RUNTIME_ERROR when MCP tool call limit is exceeded", async () => {
    expect(DEFAULT_MAX_TOOL_CALLS).toBe(30);
    expect(DEFAULT_RUN_TIMEOUT_MS).toBe(10 * 60 * 1000);

    const session = repository.createSession({
      title: "Tool Limit Test",
      ticker: "AAPL",
      preferredAgent: "agy",
    });

    const handle = runManager.startRun(session.id, {
      prompt: "Fetch too many quotes",
      maxToolCalls: 3,
      extraEnv: {
        MOCK_ACP_SCENARIO: "exceed_tool_calls",
        MOCK_ACP_TOOL_CALL_COUNT: "4",
      },
    });

    const result = await handle.done;
    expect(result.status).toBe("FAILED");
    expect(result.errorCode).toBe("LOCAL_RUNTIME_ERROR");
    expect(result.errorMessage).toContain("3");

    const failedEvent = events.find((e) => e.type === "run.failed");
    expect(failedEvent).toBeDefined();
    if (failedEvent?.type === "run.failed") {
      expect(failedEvent.errorCode).toBe("LOCAL_RUNTIME_ERROR");
    }
    expect(repository.getSession(session.id)?.status).toBe("FAILED");
  });

  it("TC-ACP-03 (timeout): aborts hanging run on runTimeoutMs and emits LOCAL_RUNTIME_ERROR", async () => {
    const session = repository.createSession({
      title: "Timeout Test",
      ticker: "AAPL",
      preferredAgent: "agy",
    });

    const handle = runManager.startRun(session.id, {
      prompt: "Hang indefinitely",
      runTimeoutMs: 600,
      extraEnv: {
        MOCK_ACP_SCENARIO: "hang",
      },
    });

    const result = await handle.done;
    expect(result.status).toBe("FAILED");
    expect(result.errorCode).toBe("LOCAL_RUNTIME_ERROR");

    const failedEvent = events.find((e) => e.type === "run.failed");
    expect(failedEvent).toBeDefined();
    if (failedEvent?.type === "run.failed") {
      expect(failedEvent.errorCode).toBe("LOCAL_RUNTIME_ERROR");
    }
    expect(repository.getSession(session.id)?.status).toBe("FAILED");
  });

  it("TC-SEC-07: kills detached process group (including SIGTERM-ignoring grandchild) on cancelRun and cleans 0700 workdir", async () => {
    const session = repository.createSession({
      title: "Grandchild Cleanup Test",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const capturePath = path.join(tempDir, "capture-sec-07.json");
    const pidPath = path.join(tempDir, "grandchild-pid.json");

    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      shutdownGraceMs: 200,
      onEvent: (event) => {
        events.push(event);
        if (event.type === "agent.delta" && event.text.includes("Grandchild spawned")) {
          resolveReady();
        }
      },
    });

    const handle = manager.startRun(session.id, {
      prompt: "Spawn grandchild and hang",
      extraEnv: {
        MOCK_ACP_SCENARIO: "spawn_grandchild_and_hang",
        MOCK_ACP_CAPTURE_PATH: capturePath,
        MOCK_ACP_GRANDCHILD_PID_PATH: pidPath,
      },
    });

    await readyPromise;

    const pidInfo = JSON.parse(readFileSync(pidPath, "utf8")) as {
      parentPid: number;
      grandchildPid: number;
    };
    const captureBefore = JSON.parse(readFileSync(capturePath, "utf8")) as MockAcpCapture;

    expect(isPidAlive(pidInfo.parentPid)).toBe(true);
    expect(isPidAlive(pidInfo.grandchildPid)).toBe(true);
    expect(existsSync(captureBefore.cwd)).toBe(true);
    expect(captureBefore.cwdMode).toBe(0o700);

    const cancelled = await manager.cancelRun(session.id);
    expect(cancelled).toBe(true);

    const result = await handle.done;
    expect(result.status).toBe("INTERRUPTED");
    expect(repository.getSession(session.id)?.status).toBe("INTERRUPTED");

    // Both parent and SIGTERM-ignoring grandchild must be reaped (ESRCH)
    expect(isPidAlive(pidInfo.parentPid)).toBe(false);
    expect(isPidAlive(pidInfo.grandchildPid)).toBe(false);
    // 0700 temp directory must be removed
    expect(existsSync(captureBefore.cwd)).toBe(false);
  });

  it("covers validation errors, error normalization variants, shutdown, and custom runner edge cases", async () => {
    // Non-existent session errors
    expect(() => runManager.startRun("missing-session", { prompt: "hi" })).toThrow("not found");
    expect(() => runManager.resumeRun("missing-session")).toThrow("not found");
    expect(await runManager.cancelRun("missing-session")).toBe(false);

    // Unknown profile error
    const s1 = repository.createSession({
      title: "Edge Case Session",
      preferredAgent: "unknown-engine",
    });
    expect(() => runManager.startRun(s1.id, { prompt: "test" })).toThrow("Unknown AI engine");

    // handleDataSourceError hook is a safe no-op
    runManager.handleDataSourceError({
      runId: "run-1",
      sessionId: s1.id,
      toolName: "yahoo_quote",
      evidenceId: "ev_12345678",
      errorCode: "DATA_SOURCE_ERROR",
      message: "upstream 429",
      guidance: "retry",
    });

    // handleEvidenceRecorded without url + handleToolCalled without optional fields
    runManager.handleEvidenceRecorded({
      evidenceId: "ev_abcdef01",
      sessionId: s1.id,
      kind: "compute",
      source: "quant_risk",
      title: "Risk Metrics",
      asOf: "2026-12-19T12:00:00.000Z",
      summary: "Vol 20%",
      rawPayload: { vol: 0.2 },
    });
    runManager.handleToolCalled({
      runId: "run-1",
      sessionId: s1.id,
      toolName: "quant_risk",
      callCount: 1,
      status: "started",
    });

    // Test DATA_SOURCE_ERROR, non-Error throw, active-run conflict, shutdown, and aborted-but-resolved runner
    let resolvePending!: (value: AcpRunResult) => void;
    let runnerMode: "data_source" | "non_error" | "resolve_after_abort" | "hang_for_shutdown" =
      "data_source";

    const agentsConfigPath = path.join(tempDir, "agents.json");
    writeFileSync(
      agentsConfigPath,
      JSON.stringify([
        {
          id: "custom-agent",
          name: "Custom",
          command: TSX_BIN_PATH,
          args: [MOCK_AGENT_PATH],
          mcpTransport: "http",
        },
      ]),
      "utf8",
    );

    const customManager = new RunManager({
      repository,
      mcpServer,
      agentsConfigPath,
      createRunner: (_opts: AcpSessionRunnerOptions): AcpSessionRunnerLike => ({
        run: async () => {
          if (runnerMode === "data_source") {
            throw new Error("DATA_SOURCE_ERROR: sec_filings rate limited");
          }
          if (runnerMode === "non_error") {
            throw "plain string runtime failure";
          }
          return new Promise<AcpRunResult>((resolve) => {
            resolvePending = resolve;
          });
        },
        terminate: async () => {
          if (runnerMode === "resolve_after_abort") {
            resolvePending({
              acpSessionId: "s-aborted",
              stopReason: "cancelled",
              finalMessage: "",
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "s-aborted" },
            });
          } else if (runnerMode === "hang_for_shutdown") {
            resolvePending({
              acpSessionId: "s-shutdown",
              stopReason: "cancelled",
              finalMessage: "",
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "s-shutdown" },
            });
          }
        },
      }),
    });

    // 1. DATA_SOURCE_ERROR normalization via Error
    const dsResult = await customManager.startRun(s1.id, {
      prompt: "test ds",
      agentId: "custom-agent",
    }).done;
    expect(dsResult.status).toBe("FAILED");
    expect(dsResult.errorCode).toBe("DATA_SOURCE_ERROR");

    // 2. LOCAL_RUNTIME_ERROR normalization via non-Error throw + resumeRun without prior savedConfig
    const s2 = repository.createSession({
      title: "Resume Without Saved Config",
      preferredAgent: "custom-agent",
    });
    runnerMode = "non_error";
    const nonErrResult = await customManager.resumeRun(s2.id).done;
    expect(nonErrResult.status).toBe("FAILED");
    expect(nonErrResult.errorCode).toBe("LOCAL_RUNTIME_ERROR");

    // 3. Active run duplicate check + aborted run resolving in try block
    runnerMode = "resolve_after_abort";
    const activeHandle = customManager.startRun(s2.id, { prompt: "active run" });
    expect(() => customManager.startRun(s2.id, { prompt: "duplicate" })).toThrow(
      "already has an active run",
    );
    await customManager.cancelRun(s2.id);
    const abortedResolved = await activeHandle.done;
    expect(abortedResolved.status).toBe("INTERRUPTED");

    // 4. shutdown() cancels all active runs
    runnerMode = "hang_for_shutdown";
    const shutdownHandle = customManager.startRun(s2.id, { prompt: "shutdown test" });
    await customManager.shutdown();
    const shutdownResult = await shutdownHandle.done;
    expect(shutdownResult.status).toBe("INTERRUPTED");
  });
});
