import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceRecord, SessionTurn, WorkbenchEvent } from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LocalAgentProfile } from "../src/acp/agent-profiles.js";
import { AUTO_OVERVIEW_REQUIREMENT } from "../src/acp/final-report.js";
import type { AcpRunResult, AcpSessionRunnerOptions } from "../src/acp/session-runner.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorMcpHttpServer } from "../src/mcp/server.js";
import {
  type AcpSessionRunnerLike,
  DEFAULT_MAX_TOOL_CALLS,
  DEFAULT_RUN_TIMEOUT_MS,
  MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
  MAX_PRIOR_TURNS_CONTEXT_BYTES,
  MAX_SPECIALIST_BRIEF_CHARS,
  RunManager,
  buildPriorEvidenceManifest,
  buildPriorTurnsContext,
  truncateSpecialistBrief,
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

function makeTurnRecord(
  turnIndex: number,
  status: SessionTurn["status"],
  prompt: string,
  markdown?: string,
): SessionTurn {
  return {
    id: `turn-${turnIndex}`,
    sessionId: "sess-turns",
    turnIndex,
    prompt,
    mode: turnIndex === 1 ? "plan" : "auto",
    agentId: "agy",
    skillId: null,
    status,
    report:
      markdown !== undefined
        ? {
            schemaVersion: 1,
            sessionId: "sess-turns",
            title: `Turn ${turnIndex}`,
            markdown,
            frozenEvidence: [],
            audit: {
              validCitations: [],
              missingCitations: [],
              unusedEvidenceIds: [],
            },
            generatedAt: "2026-12-19T12:00:00.000Z",
          }
        : null,
    createdAt: "2026-12-19T12:00:00.000Z",
    completedAt: status === "RUNNING" ? null : "2026-12-19T12:01:00.000Z",
  };
}

describe("buildPriorTurnsContext & truncateSpecialistBrief", () => {
  it("returns empty string for empty, non-positive budget, or non-completed turns", () => {
    expect(buildPriorTurnsContext([])).toBe("");
    expect(buildPriorTurnsContext([makeTurnRecord(1, "COMPLETED", "Hi", "Done")], 0)).toBe("");
    expect(buildPriorTurnsContext([makeTurnRecord(1, "RUNNING", "In progress")])).toBe("");
    expect(buildPriorTurnsContext([makeTurnRecord(1, "FAILED", "Failed turn")])).toBe("");
  });

  it("formats completed turns and keeps most recent turns within byte budget", () => {
    const turns = [
      makeTurnRecord(1, "COMPLETED", "Plan AAPL valuation", "# Plan\n1. DCF\n2. Risk"),
      makeTurnRecord(2, "COMPLETED", "Run full analysis"),
    ];
    const full = buildPriorTurnsContext(turns, MAX_PRIOR_TURNS_CONTEXT_BYTES);
    expect(full).toContain("### Turn 1 (plan)");
    expect(full).toContain("Plan AAPL valuation");
    expect(full).toContain("### Turn 2 (auto)");
    expect(full).toContain("(no report snapshot)");
    expect(Buffer.byteLength(full, "utf8")).toBeLessThanOrEqual(MAX_PRIOR_TURNS_CONTEXT_BYTES);

    // Many turns exceeding 2 KB budget should omit earlier turns and keep the latest
    const manyTurns = Array.from({ length: 20 }, (_, i) =>
      makeTurnRecord(
        i + 1,
        "COMPLETED",
        `Question number ${i + 1} about AAPL financials and peers`,
        `Detailed answer for turn ${i + 1}: `.repeat(10),
      ),
    );
    const bounded = buildPriorTurnsContext(manyTurns, MAX_PRIOR_TURNS_CONTEXT_BYTES);
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(MAX_PRIOR_TURNS_CONTEXT_BYTES);
    expect(bounded).toContain("omitted");
    expect(bounded).toContain("### Turn 20 (auto)");

    // Tiny budget truncates latest turn safely
    const tiny = buildPriorTurnsContext(manyTurns, 24);
    expect(Buffer.byteLength(tiny, "utf8")).toBeLessThanOrEqual(24);
    expect(tiny.length).toBeGreaterThan(0);
  });

  it("truncates specialist brief strictly <= 240 chars", () => {
    const longBrief = "Analyze AAPL margin expansion and competitive moat. ".repeat(10);
    const truncated = truncateSpecialistBrief(longBrief);
    expect(truncated.length).toBeLessThanOrEqual(MAX_SPECIALIST_BRIEF_CHARS);
    expect(truncated.endsWith("...")).toBe(true);
    expect(truncateSpecialistBrief("  short   brief  ")).toBe("short brief");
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
    repository.setEngineEnabled("agy", true);
    events = [];

    mcpServer = new AnchorMcpHttpServer({
      repository,
      providers: {
        yahooQuote: async (ticker) => ({
          ticker,
          marketTimeKnown: true,
          marketSymbolKnown: true,
          price: ticker === "MSFT" ? 420.5 : 225.75,
          currency: "USD",
          asOf: "2026-12-19T12:00:00.000Z",
          sourceUrl: `https://finance.yahoo.com/quote/${ticker}`,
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
    mcpServer.setOnRunAgent((request) => runManager.runSpecialist(request));
  });

  afterEach(async () => {
    await runManager.shutdown();
    await mcpServer.close();
    repository.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("sets Full Access only for resolved Codex ACP main, specialist and retry runners", async () => {
    const launches: AcpSessionRunnerOptions[] = [];
    let finishMain!: (result: AcpRunResult) => void;
    const result: AcpRunResult = {
      acpSessionId: "fixture",
      stopReason: "end_turn",
      finalMessage: "# Fixture report",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: "fixture" },
    };
    runManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles({ codex: { command: "codex-acp", args: [] } }),
      createRunner: (opts) => {
        launches.push(opts);
        return {
          run: async () =>
            opts.extraEnv?.ANCHOR_SPECIALIST_ROLE
              ? result
              : new Promise((resolve) => {
                  finishMain = resolve;
                }),
          terminate: async () => {},
        };
      },
    });
    const session = repository.createSession({ title: "Fixture", preferredAgent: "codex" });
    const record = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo:quote",
      title: "fixture",
      asOf: "2026-01-01",
      summary: "fixture",
      rawPayload: { price: 100 },
      createdAt: "2026-01-01",
    });
    result.finalMessage += ` [${record.evidenceId}]`;
    const main = runManager.startRun(session.id, {
      prompt: "fixture",
      mode: "auto",
      extraEnv: { CODEX_PATH: process.execPath },
    });
    try {
      expect(() => runManager.setEngineEnabled("codex", false)).toThrow("ENGINE_ACTIVE");
      launches[0]?.onConfigConfirmed?.({
        modelId: "confirmed-model",
        effortId: "high",
        mode: "full-access",
      });
      await runManager.runSpecialist({
        runId: main.runId,
        sessionId: session.id,
        agent: "quant",
        brief: "fixture",
        task: "fixture",
        evidenceIds: [],
      });
      expect(launches).toHaveLength(2);
      for (const launch of launches) {
        expect(launch.codexFullAccess).toBe(true);
        expect(launch.command).toMatch(/codex-acp/);
        expect(launch.hasListedMcpTools?.()).toBe(false);
        expect(launch.extraEnv?.CODEX_PATH).toBe(process.execPath);
      }
      expect(launches[0]?.mcpUrl === launches[1]?.mcpUrl).toBe(false);
      expect(launches[1]?.selection).toEqual({ modelId: "confirmed-model", effortId: "high" });
      finishMain(result);
      await main.done;
      const retry = runManager.startRun(session.id, {
        prompt: "fixture",
        mode: "auto",
        extraEnv: { CODEX_PATH: process.execPath },
      });
      expect(launches[2]?.codexFullAccess).toBe(true);
      expect(launches[2]?.mcpUrl === launches[0]?.mcpUrl).toBe(false);
      finishMain(result);
      await retry.done;
      const agy = runManager.startRun(session.id, { prompt: "fixture", agentId: "agy" });
      expect(launches[3]?.codexFullAccess).toBeUndefined();
      finishMain(result);
      await agy.done;
    } finally {
      finishMain(result);
      await runManager.shutdown();
    }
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
    expect(capture.promptText?.split("## User Request\n")[0]).toContain(AUTO_OVERVIEW_REQUIREMENT);
    expect(capture.promptText?.split("## User Request\n")[1]).toBe(
      `Analyze AAPL valuation and recent price action.\n- **Target Ticker**: AAPL\n\n## Required Final Output\n${AUTO_OVERVIEW_REQUIREMENT}`,
    );
    expect(result.bundle?.researchOverview).toBeUndefined();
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
    const calls = events.filter((e) => e.type === "tool.called");
    expect(calls.map((e) => e.status)).toEqual(["started", "succeeded"]);
    expect(calls[0]?.callId).toBeTruthy();
    expect(calls[1]?.callId).toBe(calls[0]?.callId);
    expect(repository.listEventsAfter(session.id).filter((e) => e.type === "tool.called")).toEqual(
      calls,
    );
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
        CODEX_PATH: "custom-adapter-owned-value",
        MOCK_EXPECT_CUSTOM_CODEX_PATH: "1",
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
    expect(codexPrompt.endsWith(`## Required Final Output\n${AUTO_OVERVIEW_REQUIREMENT}`)).toBe(
      true,
    );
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

    expect(() => manager.setEngineEnabled("agy", false)).toThrow("ENGINE_ACTIVE");
    const cancelled = await manager.cancelRun(session.id);
    expect(cancelled).toBe(true);

    const result = await handle.done;
    expect(result.status).toBe("INTERRUPTED");
    manager.setEngineEnabled("agy", false);
    expect(repository.isEngineEnabled("agy")).toBe(false);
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
      callId: "call-1",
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
          id: "agy",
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
      agentId: "agy",
    }).done;
    expect(dsResult.status).toBe("FAILED");
    expect(dsResult.errorCode).toBe("DATA_SOURCE_ERROR");

    // 2. LOCAL_RUNTIME_ERROR normalization via non-Error throw + resumeRun without prior savedConfig
    const s2 = repository.createSession({
      title: "Resume Without Saved Config",
      preferredAgent: "agy",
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

  it("TC-P2-MCP-AGENT-03: enforces specialist concurrency cap (2), queues excess requests, and persists agent_report in shared EvidenceStore", async () => {
    const session = repository.createSession({
      title: "AAPL Multi-Specialist Deep Dive",
      ticker: "AAPL",
      preferredAgent: "agy",
    });

    const handle = runManager.startTurn(session.id, {
      prompt: "Run a comprehensive multi-specialist analysis of AAPL.",
      mode: "auto",
      extraEnv: {
        MOCK_ACP_SCENARIO: "delegate_concurrent",
        MOCK_ACP_DELEGATE_COUNT: "4",
        MOCK_ACP_SPECIALIST_DELAY_MS: "180",
      },
    });

    const result = await handle.done;
    expect(result.status).toBe("COMPLETED");
    expect(result.turnId).toBe(handle.turnId);
    expect(result.mode).toBe("auto");
    expect(result.bundle).toBeDefined();
    expect(result.bundle?.audit.missingCitations).toEqual([]);
    expect(result.bundle?.audit.validCitations).toHaveLength(5);

    // Inspect specialist.status events for concurrency cap <= 2 and queued -> running -> completed lifecycle
    const specialistEvents = events.filter((e) => e.type === "specialist.status");
    const queuedEvents = specialistEvents.filter((e) => e.status === "queued");
    const runningEvents = specialistEvents.filter((e) => e.status === "running");
    const completedEvents = specialistEvents.filter((e) => e.status === "completed");

    expect(queuedEvents.length).toBeGreaterThanOrEqual(2);
    expect(runningEvents).toHaveLength(4);
    expect(completedEvents).toHaveLength(4);

    let concurrent = 0;
    let maxConcurrent = 0;
    for (const ev of specialistEvents) {
      expect(ev.turnId).toBe(handle.turnId);
      expect(ev.brief.length).toBeLessThanOrEqual(MAX_SPECIALIST_BRIEF_CHARS);
      if (ev.status === "running") {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
      } else if (ev.status === "completed" || ev.status === "failed") {
        concurrent = Math.max(0, concurrent - 1);
      }
    }
    expect(maxConcurrent).toBeLessThanOrEqual(2);
    expect(maxConcurrent).toBe(2);

    const calls = events.filter((e) => e.type === "tool.called");
    const starts = calls.filter((e) => e.status === "started");
    expect(starts.length).toBeGreaterThanOrEqual(8);
    expect(starts.every((e) => e.callId && e.turnId === handle.turnId)).toBe(true);
    expect(new Set(starts.map((e) => e.callId)).size).toBe(starts.length);
    for (const start of starts) {
      expect(calls.filter((e) => e.callId === start.callId).map((e) => e.status)).toEqual([
        "started",
        "succeeded",
      ]);
    }
    expect(repository.listEventsAfter(session.id).filter((e) => e.type === "tool.called")).toEqual(
      calls,
    );

    // All 4 specialist reports persisted as kind === "agent_report" in the same session EvidenceStore
    const allEvidence = repository.listEvidence(session.id);
    const agentReports = allEvidence.filter((e) => e.kind === "agent_report");
    const marketData = allEvidence.filter((e) => e.kind === "data");
    expect(agentReports).toHaveLength(4);
    expect(marketData).toHaveLength(4);
    expect(agentReports.map((r) => r.source).sort()).toEqual([
      "specialist:equity",
      "specialist:macro",
      "specialist:quant",
      "specialist:risk",
    ]);

    for (const completed of completedEvents) {
      expect(completed.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
      expect(completed.durationMs).toBeGreaterThanOrEqual(0);
    }

    // Turn status updated to COMPLETED with report linked
    const persistedTurn = repository.getTurn(handle.turnId);
    expect(persistedTurn?.status).toBe("COMPLETED");
    expect(persistedTurn?.report).not.toBeNull();
  }, 15_000);

  it("TC-P2-MCP-AGENT-04: cancelRun cascades kill(-pid) to all running specialists, grandchildren, queued tasks, and cleans 0700 dirs", async () => {
    const session = repository.createSession({
      title: "Specialist Cascade Cancel Test",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const specialistPidsPath = path.join(tempDir, "specialist-pids.jsonl");

    let runningCount = 0;
    let queuedCount = 0;
    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const cancelEvents: WorkbenchEvent[] = [];
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      shutdownGraceMs: 200,
      onEvent: (event) => {
        cancelEvents.push(event);
        if (event.type === "specialist.status") {
          if (event.status === "running") runningCount += 1;
          if (event.status === "queued") queuedCount += 1;
          if (runningCount >= 2 && queuedCount >= 1) {
            resolveReady();
          }
        }
      },
    });
    mcpServer.setOnRunAgent((request) => manager.runSpecialist(request));

    const handle = manager.startTurn(session.id, {
      prompt: "Delegate 3 hanging specialists",
      mode: "auto",
      extraEnv: {
        MOCK_ACP_SCENARIO: "delegate_and_wait",
        MOCK_ACP_SPECIALIST_SCENARIO: "specialist_hang",
        MOCK_ACP_SPECIALIST_SPAWN_GRANDCHILD: "1",
        MOCK_ACP_SPECIALIST_PIDS_PATH: specialistPidsPath,
      },
    });

    await readyPromise;

    // Wait briefly until both running specialist processes have written their PID & cwd records
    const deadline = Date.now() + 5_000;
    let childRecords: Array<{
      role: string;
      pid: number;
      cwd: string;
      cwdMode: number;
      grandchildPid?: number;
    }> = [];
    while (Date.now() < deadline) {
      if (existsSync(specialistPidsPath)) {
        const lines = readFileSync(specialistPidsPath, "utf8")
          .split("\n")
          .filter((l) => l.trim().length > 0);
        if (lines.length >= 2) {
          childRecords = lines.map(
            (l) =>
              JSON.parse(l) as {
                role: string;
                pid: number;
                cwd: string;
                cwdMode: number;
                grandchildPid?: number;
              },
          );
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(childRecords).toHaveLength(2);
    for (const child of childRecords) {
      expect(isPidAlive(child.pid)).toBe(true);
      expect(child.grandchildPid).toBeDefined();
      expect(isPidAlive(child.grandchildPid as number)).toBe(true);
      expect(existsSync(child.cwd)).toBe(true);
      expect(child.cwdMode).toBe(0o700);
    }

    const cancelled = await manager.cancelRun(session.id);
    expect(cancelled).toBe(true);

    const result = await handle.done;
    expect(result.status).toBe("INTERRUPTED");
    expect(repository.getSession(session.id)?.status).toBe("INTERRUPTED");
    expect(repository.getTurn(handle.turnId)?.status).toBe("INTERRUPTED");

    // Zero orphan specialist or grandchild processes, all 0700 dirs removed
    for (const child of childRecords) {
      expect(isPidAlive(child.pid)).toBe(false);
      expect(isPidAlive(child.grandchildPid as number)).toBe(false);
      expect(existsSync(child.cwd)).toBe(false);
    }

    const failedSpecialists = cancelEvents.filter(
      (e) => e.type === "specialist.status" && e.status === "failed",
    );
    expect(failedSpecialists.length).toBeGreaterThanOrEqual(3);
  }, 15_000);

  it("TC-P2-TURN-01: Plan mode hides and rejects run_agent, then Turn 2 Auto mode injects Turn 1 plan and delegates", async () => {
    const session = repository.createSession({
      title: "AAPL Plan to Auto Workflow",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const planCapturePath = path.join(tempDir, "capture-plan.json");
    const autoCapturePath = path.join(tempDir, "capture-auto.json");

    // Turn 1: Plan mode with explicit skillId
    const planHandle = runManager.startTurn(session.id, {
      prompt: "Create a structured DCF research plan for AAPL.",
      mode: "plan",
      skillId: "dcf-valuation",
      extraEnv: {
        MOCK_ACP_SCENARIO: "plan_mode",
        MOCK_ACP_TRY_FORBIDDEN_DELEGATION: "1",
        MOCK_ACP_CAPTURE_PATH: planCapturePath,
      },
    });

    const planResult = await planHandle.done;
    expect(planResult.status).toBe("COMPLETED");
    expect(planResult.mode).toBe("plan");
    expect(planResult.bundle?.markdown).toContain("AAPL Research Plan");

    const planCapture = JSON.parse(readFileSync(planCapturePath, "utf8")) as MockAcpCapture;
    expect(planCapture.listedToolNames).toBeDefined();
    expect(planCapture.listedToolNames).not.toContain("run_agent");
    // Forced run_agent call in Plan mode was rejected by MCP Server
    const forcedCall = planCapture.mcpToolResults.find((r) => r.toolName === "run_agent");
    expect(forcedCall?.isError).toBe(true);
    // Prompt included Plan mode guidance and dcf-valuation skill SOP
    expect(planCapture.promptText).toContain("Plan Mode");
    expect(planCapture.promptText).toContain("dcf-valuation");
    expect(planCapture.promptText).not.toContain("<anchor-overview>");
    expect(planCapture.promptText).not.toContain("## Required Final Output");
    expect(planResult.bundle?.researchOverview).toBeUndefined();

    // Turn 2: Auto mode executing the confirmed plan
    const autoHandle = runManager.startTurn(session.id, {
      prompt: "Please execute the approved research plan.",
      mode: "auto",
      extraEnv: {
        MOCK_ACP_SCENARIO: "delegate_concurrent",
        MOCK_ACP_DELEGATE_COUNT: "2",
        MOCK_ACP_CAPTURE_PATH: autoCapturePath,
      },
    });

    const autoResult = await autoHandle.done;
    expect(autoResult.status).toBe("COMPLETED");
    expect(autoResult.mode).toBe("auto");

    const autoCapture = JSON.parse(readFileSync(autoCapturePath, "utf8")) as MockAcpCapture;
    expect(autoCapture.promptText).toContain("## Prior Conversation Context");
    expect(autoCapture.promptText).toContain("Create a structured DCF research plan for AAPL.");
    expect(autoCapture.promptText).toContain("AAPL Research Plan");
    expect(autoCapture.promptText?.split("## User Request\n")[1]).toBe(
      `Please execute the approved research plan.\n- **Target Ticker**: AAPL\n\n## Required Final Output\n${AUTO_OVERVIEW_REQUIREMENT}`,
    );

    const turns = repository.listTurns(session.id);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.turnIndex).toBe(1);
    expect(turns[0]?.mode).toBe("plan");
    expect(turns[0]?.skillId).toBe("dcf-valuation");
    expect(turns[0]?.status).toBe("COMPLETED");
    expect(turns[1]?.turnIndex).toBe(2);
    expect(turns[1]?.mode).toBe("auto");
    expect(turns[1]?.status).toBe("COMPLETED");
    expect(turns[1]?.report?.title).toBe("研究续问 1");
  }, 15_000);

  it("TC-P2-TURN-02: rejects concurrent second turn and carries prior turns + evidence manifest into follow-up turn", async () => {
    const session = repository.createSession({
      title: "AAPL Multi-Turn Follow-up",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const turn2CapturePath = path.join(tempDir, "capture-turn2.json");

    // Turn 1 collects AAPL quote evidence
    const turn1Handle = runManager.startTurn(session.id, {
      prompt: "Fetch AAPL latest quote and summarize.",
      mode: "auto",
      agentProfileId: "agy",
      extraEnv: {
        MOCK_ACP_SCENARIO: "complete",
      },
    });

    // Attempting a concurrent second turn while Turn 1 is active must fail cleanly without creating a turn
    expect(() =>
      runManager.startTurn(session.id, {
        prompt: "Concurrent follow-up should be rejected",
        mode: "auto",
      }),
    ).toThrow("already has an active run");
    expect(repository.listTurns(session.id)).toHaveLength(1);

    const turn1Result = await turn1Handle.done;
    expect(turn1Result.status).toBe("COMPLETED");
    const turn1Evidence = repository.listEvidence(session.id);
    expect(turn1Evidence).toHaveLength(1);

    // Turn 2 follow-up receives Turn 1 summary + Turn 1 evidence manifest
    const turn2Handle = runManager.startTurn(session.id, {
      prompt: "Now compare with prior valuation assumptions.",
      mode: "auto",
      extraEnv: {
        MOCK_ACP_SCENARIO: "multi_turn_echo",
        MOCK_ACP_CAPTURE_PATH: turn2CapturePath,
      },
    });

    const turn2Result = await turn2Handle.done;
    expect(turn2Result.status).toBe("COMPLETED");
    expect(turn2Result.bundle?.markdown).toContain("Prior context loaded: true");
    expect(turn2Result.bundle?.audit.validCitations).toContain(turn1Evidence[0]?.evidenceId);
    expect(turn2Result.bundle?.researchOverview?.verdict?.evidenceIds).toEqual([
      turn1Evidence[0]?.evidenceId,
    ]);
    expect(turn2Result.bundle?.marketSnapshots).toEqual(turn1Result.bundle?.marketSnapshots);
    expect(turn2Result.bundle?.marketSnapshots).toHaveLength(1);
    expect(repository.listTurns(session.id)[1]?.report?.researchOverview).toEqual(
      turn2Result.bundle?.researchOverview,
    );
    expect(repository.getLatestReportSnapshot(session.id)?.bundle.marketSnapshots).toEqual(
      turn2Result.bundle?.marketSnapshots,
    );

    const turn2Capture = JSON.parse(readFileSync(turn2CapturePath, "utf8")) as MockAcpCapture;
    expect(turn2Capture.promptText).toContain("Fetch AAPL latest quote and summarize.");
    expect(turn2Capture.promptText).toContain(turn1Evidence[0]?.evidenceId as string);
    expect(turn2Capture.promptText?.split("## User Request\n")[1]).toBe(
      `Now compare with prior valuation assumptions.\n- **Target Ticker**: AAPL\n\n## Required Final Output\n${AUTO_OVERVIEW_REQUIREMENT}`,
    );
    expect(repository.listTurns(session.id)).toHaveLength(2);
    const invalid = await runManager.startTurn(session.id, {
      prompt: "Invalid metadata fallback",
      extraEnv: { MOCK_ACP_SCENARIO: "invalid_overview" },
    }).done;
    expect(invalid.status).toBe("COMPLETED");
    expect(invalid.bundle?.researchOverview).toBeUndefined();
    expect(invalid.bundle?.markdown).toContain("Reused evidence");
    const previousSnapshot = repository.getLatestReportSnapshot(session.id)?.id;
    const failed = await runManager.startTurn(session.id, {
      prompt: "Metadata-only citation",
      extraEnv: { MOCK_ACP_SCENARIO: "metadata_only_citation" },
    }).done;
    expect(failed.status).toBe("FAILED");
    expect(repository.getLatestReportSnapshot(session.id)?.id).toBe(previousSnapshot);
  }, 15_000);

  it("covers specialist error, tool-limit, timeout, guard clauses, and explicit turnId binding", async () => {
    expect(() => runManager.startTurn("missing-session", { prompt: "hi" })).toThrow("not found");

    // 1. runSpecialist guard clauses: unknown runId, mismatched sessionId, and Plan mode parent
    await expect(
      runManager.runSpecialist({
        runId: "unknown-run-id",
        sessionId: "any",
        agent: "equity",
        brief: "Check",
        task: "Check",
        evidenceIds: [],
      }),
    ).rejects.toThrow("no longer active");

    const session = repository.createSession({
      title: "Specialist Edge Cases",
      ticker: "AAPL",
      preferredAgent: "agy",
    });

    // Seed an existing evidence record to test attachedEvidence forwarding
    const seededEv = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo_quote",
      title: "AAPL Quote",
      asOf: "2026-12-19T12:00:00.000Z",
      summary: "AAPL trading at $225.75",
      rawPayload: { ticker: "AAPL", price: 225.75 },
    });

    let resolveParent!: (res: AcpRunResult) => void;
    let specialistRunBehavior: "fail" | "timeout" = "fail";

    const edgeManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      specialistTimeoutMs: 120,
      specialistMaxToolCalls: 2,
      shutdownGraceMs: 150,
      onEvent: (event) => {
        events.push(event);
      },
      createRunner: (opts: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
        const isSpecialist = opts.extraEnv?.ANCHOR_SPECIALIST_ROLE !== undefined;
        if (!isSpecialist) {
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                resolveParent = resolve;
              }),
            terminate: async () => {},
          };
        }
        return {
          run: async () => {
            if (specialistRunBehavior === "fail") {
              throw new Error("Simulated specialist crash");
            }
            return new Promise<AcpRunResult>(() => {
              // Hang until specialistTimeoutMs fires
            });
          },
          terminate: async () => {
            if (specialistRunBehavior === "timeout") {
              // Let runSpecialist's catch handle the timeout
            }
          },
        };
      },
    });

    // Plan mode parent rejects direct runSpecialist call
    const planHandle = edgeManager.startRun(session.id, {
      prompt: "Plan mode guard test",
      mode: "plan",
      turnId: "custom-plan-turn-id",
    });
    expect(planHandle.turnId).toBe("custom-plan-turn-id");

    await expect(
      edgeManager.runSpecialist({
        runId: planHandle.runId,
        sessionId: session.id,
        agent: "equity",
        brief: "Should fail in plan mode",
        task: "Should fail in plan mode",
        evidenceIds: [],
      }),
    ).rejects.toThrow("Plan mode");

    resolveParent({
      acpSessionId: "s-plan",
      stopReason: "end_turn",
      finalMessage: "# Plan Complete",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: "s-plan" },
    });
    await planHandle.done;

    // Auto mode parent: test specialist failure + specialist tool-call limit via real mock agent
    const autoHandle = edgeManager.startRun(session.id, {
      prompt: "Auto specialist failure test",
      mode: "auto",
      turnId: "custom-plan-turn-id", // Reuse existing turnId
    });

    specialistRunBehavior = "fail";
    await expect(
      edgeManager.runSpecialist({
        runId: autoHandle.runId,
        sessionId: session.id,
        agent: "quant",
        brief: "Failing quant brief",
        task: "Failing quant brief",
        evidenceIds: [seededEv.evidenceId],
      }),
    ).rejects.toThrow("Simulated specialist crash");

    resolveParent({
      acpSessionId: "s-auto",
      stopReason: "end_turn",
      finalMessage: "# Auto Complete",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: "s-auto" },
    });
    await autoHandle.done;

    // Specialist tool-call limit & timeout with dedicated MCP server wired to limitManager
    const limitEvents: WorkbenchEvent[] = [];
    let limitManager!: RunManager;
    const limitMcpServer = new AnchorMcpHttpServer({
      repository,
      providers: {
        yahooQuote: async (ticker) => ({
          ticker,
          price: 225.75,
          currency: "USD",
          asOf: "2026-12-19T12:00:00.000Z",
          url: `https://finance.yahoo.com/quote/${ticker}`,
        }),
      },
      onEvidenceRecorded: (record) => limitManager.handleEvidenceRecorded(record),
      onToolCalled: (event) => limitManager.handleToolCalled(event),
      onDataSourceError: (event) => limitManager.handleDataSourceError(event),
    });
    await limitMcpServer.listen(0);

    try {
      limitManager = new RunManager({
        repository,
        mcpServer: limitMcpServer,
        agentProfiles: createMockProfiles(),
        specialistMaxToolCalls: 2,
        specialistTimeoutMs: 400,
        shutdownGraceMs: 200,
        onEvent: (event) => {
          limitEvents.push(event);
        },
      });
      limitMcpServer.setOnRunAgent((request) => limitManager.runSpecialist(request));

      const limitHandle = limitManager.startTurn(session.id, {
        prompt: "Delegate specialist that exceeds tool limit",
        mode: "auto",
        extraEnv: {
          MOCK_ACP_SCENARIO: "delegate_concurrent",
          MOCK_ACP_DELEGATE_COUNT: "1",
          MOCK_ACP_SPECIALIST_SCENARIO: "specialist_exceed_tool_calls",
          MOCK_ACP_SPECIALIST_TOOL_CALL_COUNT: "3",
        },
      });
      const limitResult = await limitHandle.done;
      expect(limitResult.status).toBe("COMPLETED");
      expect(
        limitEvents.some(
          (e) =>
            e.type === "specialist.status" &&
            e.status === "failed" &&
            (e.error?.includes("上限") ?? false),
        ),
      ).toBe(true);

      // Specialist timeout path
      const timeoutHandle = limitManager.startTurn(session.id, {
        prompt: "Delegate specialist that times out",
        mode: "auto",
        extraEnv: {
          MOCK_ACP_SCENARIO: "delegate_concurrent",
          MOCK_ACP_DELEGATE_COUNT: "1",
          MOCK_ACP_SPECIALIST_SCENARIO: "specialist_hang",
        },
      });
      const timeoutResult = await timeoutHandle.done;
      expect(timeoutResult.status).toBe("COMPLETED");
      expect(
        limitEvents.some(
          (e) =>
            e.type === "specialist.status" &&
            e.status === "failed" &&
            (e.error?.includes("超时") ?? false),
        ),
      ).toBe(true);
    } finally {
      await limitManager.shutdown();
      await limitMcpServer.close();
    }
  }, 15_000);
});
