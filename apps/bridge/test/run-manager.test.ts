import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceRecord, SessionTurn, WorkbenchEvent } from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAgentProfile } from "../src/acp/agent-profiles.js";
import { AUTO_OVERVIEW_REQUIREMENT } from "../src/acp/final-report.js";
import type { AcpRunResult, AcpSessionRunnerOptions } from "../src/acp/session-runner.js";
import { CredentialsStore } from "../src/config/credentials.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorMcpHttpServer, MAX_MCP_PREVIEW_BYTES } from "../src/mcp/server.js";
import {
  type AcpSessionRunnerLike,
  DEFAULT_MAX_TOOL_CALLS,
  DEFAULT_RUN_TIMEOUT_MS,
  DEFAULT_SPECIALIST_MAX_CONCURRENCY,
  DEFAULT_SPECIALIST_MAX_TOOL_CALLS,
  DEFAULT_SPECIALIST_TIMEOUT_MS,
  DELTA_BATCH_FLUSH_MS,
  DELTA_BATCH_MAX_BYTES,
  MAX_PRIOR_EVIDENCE_MANIFEST_BYTES,
  MAX_PRIOR_TURNS_CONTEXT_BYTES,
  MAX_SPECIALIST_BRIEF_CHARS,
  RunManager,
  buildPriorEvidenceManifest,
  buildPriorTurnsContext,
  sanitizeSpecialistReport,
  truncateSpecialistBrief,
} from "../src/orchestrator/run-manager.js";
import { evidenceView } from "../src/server/evidence-view.js";
import { AnchorHttpWsServer } from "../src/server/http-ws-server.js";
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

async function callMcpJsonRpc(
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(payload),
  });
  return (await response.json()) as Record<string, unknown>;
}

function parseToolResult(rpcResponse: Record<string, unknown>): {
  isError: boolean;
  parsed: Record<string, unknown>;
} {
  const result = (rpcResponse.result ?? {}) as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  return {
    isError: Boolean(result.isError),
    parsed: JSON.parse(result.content?.[0]?.text ?? "{}") as Record<string, unknown>,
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
    const manyTurns = Array.from({ length: 40 }, (_, i) =>
      makeTurnRecord(
        i + 1,
        "COMPLETED",
        `Question number ${i + 1} about AAPL financials and peers`,
        `Detailed answer for turn ${i + 1}: `.repeat(40),
      ),
    );
    const bounded = buildPriorTurnsContext(manyTurns, MAX_PRIOR_TURNS_CONTEXT_BYTES);
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(MAX_PRIOR_TURNS_CONTEXT_BYTES);
    expect(bounded).toContain("omitted");
    expect(bounded).toContain("### Turn 40 (auto)");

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

  it("rejects approved plans from other sessions, non-Plan turns, stale plans, failed plans, and oversized UTF-8 markdown", () => {
    const createTurnWithReport = (input: {
      id: string;
      sessionId: string;
      mode?: "auto" | "plan";
      status?: SessionTurn["status"];
      markdown?: string;
    }) => {
      const turn = repository.createTurn({
        id: input.id,
        sessionId: input.sessionId,
        prompt: "Draft or execute a research plan",
        mode: input.mode ?? "plan",
        agentId: "agy",
        status: input.status ?? "COMPLETED",
      });
      const snapshot = repository.saveReportSnapshot(input.sessionId, {
        schemaVersion: 1,
        sessionId: input.sessionId,
        title: input.id,
        markdown: input.markdown ?? "# Approved plan\\n\\n1. Collect evidence.",
        frozenEvidence: [],
        audit: { validCitations: [], missingCitations: [], unusedEvidenceIds: [] },
        generatedAt: "2026-12-19T12:00:00.000Z",
      });
      repository.updateTurnStatus(turn.id, input.status ?? "COMPLETED", {
        reportSnapshotId: snapshot.id,
        completedAt: "2026-12-19T12:01:00.000Z",
      });
      return turn.id;
    };

    const session = repository.createSession({
      title: "Approved plan guards",
      preferredAgent: "agy",
    });
    const otherSession = repository.createSession({
      title: "Other session",
      preferredAgent: "agy",
    });
    const stalePlanId = createTurnWithReport({ id: "plan-stale", sessionId: session.id });
    const latestPlanId = createTurnWithReport({ id: "plan-latest", sessionId: session.id });
    const otherSessionPlanId = createTurnWithReport({
      id: "plan-other-session",
      sessionId: otherSession.id,
    });
    const autoTurnId = createTurnWithReport({
      id: "turn-auto",
      sessionId: session.id,
      mode: "auto",
    });
    const failedPlanId = createTurnWithReport({
      id: "plan-failed",
      sessionId: session.id,
      status: "FAILED",
    });
    const oversizedPlanId = createTurnWithReport({
      id: "plan-oversized",
      sessionId: session.id,
      markdown: "计划".repeat(20_000),
    });

    expect(() =>
      runManager.startTurn(session.id, {
        prompt: "Execute",
        approvedPlanTurnId: otherSessionPlanId,
      }),
    ).toThrow("must belong to the requested session");
    expect(() =>
      runManager.startTurn(session.id, { prompt: "Execute", approvedPlanTurnId: autoTurnId }),
    ).toThrow("must reference a Plan turn");
    expect(() =>
      runManager.startTurn(session.id, { prompt: "Execute", approvedPlanTurnId: stalePlanId }),
    ).toThrow("must reference the latest Plan turn");
    expect(() =>
      runManager.startTurn(session.id, { prompt: "Execute", approvedPlanTurnId: failedPlanId }),
    ).toThrow("must reference a completed Plan turn");
    expect(() =>
      runManager.startTurn(session.id, {
        prompt: "Execute",
        approvedPlanTurnId: oversizedPlanId,
      }),
    ).toThrow("exceeds the 32KB UTF-8 limit");
    expect(repository.listTurns(session.id)).toHaveLength(5);
    expect(repository.getTurn(latestPlanId)?.status).toBe("COMPLETED");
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

  it("passes each specialist role through the run-manager MCP allowlist", async () => {
    const roles = ["equity", "macro", "quant", "risk"] as const;
    const checks: Array<{ role: string; listed: boolean; called: boolean }> = [];
    let finishMain!: (result: AcpRunResult) => void;
    const session = repository.createSession({
      title: "Specialist allowlist",
      preferredAgent: "agy",
    });
    const evidence = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "Specialist allowlist fixture",
      asOf: "2026-12-19T12:00:00.000Z",
      summary: "Specialist allowlist fixture",
      rawPayload: { fixture: true },
    });

    runManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: (options) => {
        const role = options.extraEnv?.ANCHOR_SPECIALIST_ROLE;
        if (role === undefined) {
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                finishMain = resolve;
              }),
            terminate: async () => {},
          };
        }

        return {
          run: async () => {
            const listed = await callMcpJsonRpc(options.mcpUrl, {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/list",
              params: {},
            });
            const tools = ((listed.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(
              (tool) => tool.name,
            );
            expect(tools).toContain("yahoo_quote");
            expect(tools).not.toContain("run_agent");
            expect(tools).not.toContain("use_skill");

            const called = parseToolResult(
              await callMcpJsonRpc(options.mcpUrl, {
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "yahoo_quote", arguments: { ticker: "AAPL" } },
              }),
            );
            expect(called.isError).toBe(false);
            checks.push({ role, listed: tools.includes("yahoo_quote"), called: true });

            return {
              acpSessionId: `specialist-${role}`,
              stopReason: "end_turn",
              finalMessage: `# ${role} report [${evidence.evidenceId}]`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: `specialist-${role}` },
            };
          },
          terminate: async () => {},
        };
      },
    });

    const main = runManager.startRun(session.id, { prompt: "Run specialists", mode: "auto" });

    try {
      for (const role of roles) {
        await runManager.runSpecialist({
          runId: main.runId,
          sessionId: session.id,
          agent: role,
          brief: `Check ${role}`,
          task: `Check ${role}`,
          evidenceIds: [evidence.evidenceId],
        });
      }
      expect(checks).toEqual(roles.map((role) => ({ role, listed: true, called: true })));
    } finally {
      finishMain({
        acpSessionId: "main",
        stopReason: "end_turn",
        finalMessage: `# Main report [${evidence.evidenceId}]`,
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "main" },
      });
      await main.done;
    }
  });

  it("creates launchTurn shared budgets with a four-read evidence reserve", async () => {
    const registered: Array<{
      sessionId: string;
      options?: Parameters<AnchorMcpHttpServer["registerRun"]>[1];
    }> = [];
    const originalRegisterRun = mcpServer.registerRun.bind(mcpServer);
    const registerSpy = vi
      .spyOn(mcpServer, "registerRun")
      .mockImplementation((sessionId, options) => {
        registered.push({ sessionId, options });
        return originalRegisterRun(sessionId, options);
      });

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: () => ({
        run: async () => {
          const evidence = repository.listEvidence(registered.at(-1)?.sessionId ?? "")[0];
          if (evidence === undefined) throw new Error("Missing budget probe evidence");
          return {
            acpSessionId: "budget-probe",
            stopReason: "end_turn",
            finalMessage: `# Budget probe report\n\nEvidence remains available [${evidence.evidenceId}].`,
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "budget-probe" },
          };
        },
        terminate: async () => {},
      }),
    });

    const runProbe = async (maxToolCalls: number | undefined) => {
      const session = repository.createSession({
        title: "Shared budget probe",
        preferredAgent: "agy",
      });
      repository.recordEvidence({
        sessionId: session.id,
        kind: "data",
        source: "fixture",
        title: "Budget probe evidence",
        asOf: "2026-12-19",
        summary: "Budget probe evidence",
        rawPayload: { probe: true },
        createdAt: "2026-12-19T00:00:00.000Z",
      });
      const handle = manager.startTurn(session.id, {
        prompt: "Probe shared budget limits",
        ...(maxToolCalls !== undefined ? { maxToolCalls } : {}),
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");
    };

    try {
      await runProbe(undefined);
      await runProbe(3);

      expect(registered[0]?.options?.sharedBudget).toEqual({
        used: 0,
        limit: DEFAULT_MAX_TOOL_CALLS,
        softLimit: 41,
      });
      expect(registered[1]?.options?.sharedBudget).toEqual({
        used: 0,
        limit: 3,
        softLimit: 0,
      });
    } finally {
      registerSpy.mockRestore();
      await manager.shutdown();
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
        LONGPORT_ACCESS_TOKEN: "secret-access-token",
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
    expect(capture.envKeys).not.toContain("LONGPORT_ACCESS_TOKEN");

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
    expect(DEFAULT_MAX_TOOL_CALLS).toBe(45);
    expect(DEFAULT_SPECIALIST_MAX_TOOL_CALLS).toBe(25);
    expect(DEFAULT_SPECIALIST_MAX_CONCURRENCY).toBe(4);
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

  it("claims cancellation terminal state only once", async () => {
    let finishRunner!: (result: AcpRunResult) => void;
    let terminateCalls = 0;
    const session = repository.createSession({
      title: "Single terminal claim",
      preferredAgent: "agy",
    });

    runManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: () => ({
        run: async () =>
          new Promise<AcpRunResult>((resolve) => {
            finishRunner = resolve;
          }),
        terminate: async () => {
          terminateCalls += 1;
          finishRunner({
            acpSessionId: "single-terminal-claim",
            stopReason: "end_turn",
            finalMessage: "# Interrupted",
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "single-terminal-claim" },
          });
        },
      }),
    });

    const handle = runManager.startRun(session.id, { prompt: "Wait" });
    const firstCancel = runManager.cancelRun(session.id);
    const secondCancel = await runManager.cancelRun(session.id);

    expect(secondCancel).toBe(false);
    expect(await firstCancel).toBe(true);
    expect((await handle.done).status).toBe("INTERRUPTED");
    expect(terminateCalls).toBe(1);
  });

  it("terminates timeout and tool-budget runs only once across abort and finally", async () => {
    type RunnerRecord = {
      terminateCount: number;
      resolve: (result: AcpRunResult) => void;
    };
    const runners: RunnerRecord[] = [];
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: () => {
        const record = {
          terminateCount: 0,
          resolve: undefined as RunnerRecord["resolve"] | undefined,
        };
        const runner: AcpSessionRunnerLike = {
          run: async () =>
            new Promise<AcpRunResult>((resolve) => {
              record.resolve = resolve;
            }),
          terminate: async () => {
            record.terminateCount += 1;
            record.resolve?.({
              acpSessionId: "aborted-run",
              stopReason: "cancelled",
              finalMessage: "",
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "aborted-run" },
            });
          },
        };
        runners.push(record as RunnerRecord);
        return runner;
      },
    });

    const timeoutSession = repository.createSession({
      title: "Timeout termination",
      preferredAgent: "agy",
    });
    const timeoutHandle = manager.startRun(timeoutSession.id, {
      prompt: "timeout",
      runTimeoutMs: 10,
    });
    expect((await timeoutHandle.done).status).toBe("FAILED");
    expect(runners[0]?.terminateCount).toBe(1);

    const budgetSession = repository.createSession({
      title: "Budget termination",
      preferredAgent: "agy",
    });
    const budgetHandle = manager.startRun(budgetSession.id, { prompt: "budget" });
    manager.handleToolCalled({
      runId: budgetHandle.runId,
      sessionId: budgetSession.id,
      turnId: budgetHandle.turnId,
      toolName: "yahoo_quote",
      callCount: 31,
      callId: "budget-termination",
      status: "failed",
      errorCode: "TOOL_BUDGET_EXCEEDED",
    });
    expect((await budgetHandle.done).status).toBe("FAILED");
    expect(runners[1]?.terminateCount).toBe(1);
    expect(manager.getActiveRunCount()).toBe(0);
  });

  it("RP-04B recovers a soft-limited run in one read-only terminal generation", async () => {
    const session = repository.createSession({
      title: "Terminal recovery",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "Terminal seed",
      asOf: "2026-12-19T12:00:00.000Z",
      summary: "Existing terminal evidence",
      rawPayload: { value: 42 },
    });
    const registrations: Array<{
      runId: string;
      options?: Parameters<AnchorMcpHttpServer["registerRun"]>[1];
    }> = [];
    const originalRegisterRun = mcpServer.registerRun.bind(mcpServer);
    const registerSpy = vi
      .spyOn(mcpServer, "registerRun")
      .mockImplementation((sessionId, options) => {
        const runId = originalRegisterRun(sessionId, options);
        registrations.push({ runId, options });
        return runId;
      });
    let resolvePrimaryRun!: (result: AcpRunResult) => void;
    let primaryTerminatedBeforeRunReady = false;
    let primaryTerminationCount = 0;
    let runnerCount = 0;
    let terminalRunCalls = 0;
    let quoteCalls = 0;

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => events.push(event),
      createRunner: (options) => {
        runnerCount += 1;
        if (runnerCount === 1) {
          return {
            run: async () => {
              const listed = await callMcpJsonRpc(options.mcpUrl, {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/list",
                params: {},
              });
              const tools = (
                (listed.result as { tools?: Array<{ name: string }> })?.tools ?? []
              ).map((tool) => tool.name);
              expect(tools).toContain("yahoo_quote");
              expect(tools).not.toContain("run_agent");

              const firstQuote = await callMcpJsonRpc(options.mcpUrl, {
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "yahoo_quote", arguments: { ticker: "AAPL" } },
              });
              expect(parseToolResult(firstQuote).isError).toBe(false);
              quoteCalls += 1;

              const softRejected = await callMcpJsonRpc(options.mcpUrl, {
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: { name: "yahoo_quote", arguments: { ticker: "AAPL" } },
              });
              expect(parseToolResult(softRejected).parsed.errorCode).toBe("TOOL_BUDGET_SOFT_LIMIT");

              return await new Promise<AcpRunResult>((resolve) => {
                resolvePrimaryRun = resolve;
                if (primaryTerminatedBeforeRunReady) {
                  resolvePrimaryRun({
                    acpSessionId: "primary-terminal",
                    stopReason: "cancelled",
                    finalMessage: "",
                    stderr: "",
                    initializeResponse: { protocolVersion: 1 },
                    newSessionResponse: { sessionId: "primary-terminal" },
                  });
                }
              });
            },
            terminate: async () => {
              primaryTerminationCount += 1;
              if (resolvePrimaryRun === undefined) {
                primaryTerminatedBeforeRunReady = true;
                return;
              }
              resolvePrimaryRun({
                acpSessionId: "primary-terminal",
                stopReason: "cancelled",
                finalMessage: "",
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "primary-terminal" },
              });
            },
          };
        }

        return {
          run: async () => {
            terminalRunCalls += 1;
            const listed = await callMcpJsonRpc(options.mcpUrl, {
              jsonrpc: "2.0",
              id: 4,
              method: "tools/list",
              params: {},
            });
            const tools = ((listed.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(
              (tool) => tool.name,
            );
            expect(tools).toEqual(["get_evidence", "list_evidence"]);

            const listedEvidence = await callMcpJsonRpc(options.mcpUrl, {
              jsonrpc: "2.0",
              id: 5,
              method: "tools/call",
              params: { name: "list_evidence", arguments: {} },
            });
            expect(parseToolResult(listedEvidence).parsed.count).toBe(2);
            return {
              acpSessionId: "terminal-only",
              stopReason: "end_turn",
              finalMessage: `# Terminal report [${seed.evidenceId}]`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "terminal-only" },
            };
          },
          terminate: async () => {},
        };
      },
    });
    runManager = manager;

    try {
      const handle = manager.startRun(session.id, {
        prompt: "Complete the report from collected evidence",
        mode: "plan",
        maxToolCalls: 5,
        runTimeoutMs: 2_000,
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");
      expect(primaryTerminationCount).toBe(1);
      expect(runnerCount).toBe(2);
      expect(terminalRunCalls).toBe(1);
      expect(quoteCalls).toBe(1);
      expect(registrations).toHaveLength(2);
      expect(registrations[1]?.options?.terminalReadOnly).toBe(true);
      expect(registrations[1]?.options?.allowDelegation).toBe(false);
      expect(registrations[1]?.options?.turnId).toBe(registrations[0]?.options?.turnId);
      expect(registrations[1]?.options?.generation).toBe(registrations[0]?.options?.generation);
      expect(registrations[1]?.options?.sharedBudget).toBe(registrations[0]?.options?.sharedBudget);
      expect(registrations[0]?.options?.sharedBudget?.used).toBe(1);
      expect(mcpServer.getSessionIdForRun(registrations[0]?.runId ?? "")).toBe(session.id);
      expect(result.reportId).toBeTruthy();
      expect(events.filter((event) => event.type === "run.completed")).toHaveLength(1);
    } finally {
      registerSpy.mockRestore();
      await manager.shutdown();
    }
  });

  it("RP-04B starts terminal recovery from the absolute deadline reserve", async () => {
    const session = repository.createSession({
      title: "Deadline reserve",
      preferredAgent: "agy",
    });
    let runnerCount = 0;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: () => {
        runnerCount += 1;
        if (runnerCount === 1) {
          let resolvePrimaryRun!: (result: AcpRunResult) => void;
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                resolvePrimaryRun = resolve;
              }),
            terminate: async () => {
              resolvePrimaryRun({
                acpSessionId: "deadline-primary",
                stopReason: "cancelled",
                finalMessage: "",
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "deadline-primary" },
              });
            },
          };
        }
        return {
          run: async () => ({
            acpSessionId: "deadline-terminal",
            stopReason: "end_turn",
            finalMessage: "# Deadline terminal",
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "deadline-terminal" },
          }),
          terminate: async () => {},
        };
      },
    });

    const handle = manager.startRun(session.id, {
      prompt: "Finish from existing evidence",
      mode: "plan",
      runTimeoutMs: 80,
    });
    const result = await handle.done;
    expect(result.status).toBe("COMPLETED");
    expect(runnerCount).toBe(2);
  });

  it("preserves successful and cancelled run results through terminal cleanup", async () => {
    const createResult = (sessionId: string): AcpRunResult => ({
      acpSessionId: sessionId,
      stopReason: "end_turn",
      finalMessage: "# Result",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId },
    });
    let resolveCancelled!: (result: AcpRunResult) => void;
    let runCount = 0;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: () => {
        runCount += 1;
        if (runCount === 1) {
          return {
            run: async () => createResult("successful-result"),
            terminate: async () => {},
          };
        }
        return {
          run: async () =>
            new Promise<AcpRunResult>((resolve) => {
              resolveCancelled = resolve;
            }),
          terminate: async () => {
            resolveCancelled(createResult("cancelled-result"));
          },
        };
      },
    });

    const successfulSession = repository.createSession({
      title: "Successful result",
      preferredAgent: "agy",
    });
    const successful = await manager.startRun(successfulSession.id, {
      prompt: "Complete",
      mode: "plan",
    }).done;
    expect(successful.status).toBe("COMPLETED");
    expect(successful.sessionId).toBe(successfulSession.id);

    const cancelledSession = repository.createSession({
      title: "Cancelled result",
      preferredAgent: "agy",
    });
    const cancelledHandle = manager.startRun(cancelledSession.id, {
      prompt: "Cancel",
      mode: "plan",
    });
    await manager.cancelRun(cancelledSession.id);
    const cancelled = await cancelledHandle.done;
    expect(cancelled.status).toBe("INTERRUPTED");
    expect(cancelled.sessionId).toBe(cancelledSession.id);
    await manager.shutdown();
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
      specialistMaxConcurrency: 2,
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
    runManager.handleToolCalled({
      runId: "run-1",
      sessionId: s1.id,
      toolName: "yahoo_quote",
      callCount: 1,
      callId: "call-budget",
      status: "failed",
      error: "localized budget message",
      errorCode: "TOOL_BUDGET_EXCEEDED",
    });
    const propagatedBudgetEvent = events.find(
      (event) => event.type === "tool.called" && event.callId === "call-budget",
    );
    expect(propagatedBudgetEvent?.type).toBe("tool.called");
    if (propagatedBudgetEvent?.type === "tool.called") {
      expect(propagatedBudgetEvent.errorCode).toBe("TOOL_BUDGET_EXCEEDED");
    }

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
            throw new Error("DATA_SOURCE_ERROR: longport_filings rate limited");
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
    customManager.handleToolCalled({
      runId: activeHandle.runId,
      sessionId: s2.id,
      toolName: "yahoo_quote",
      callCount: 31,
      callId: "shared-budget-limit",
      status: "failed",
      error: "localized shared budget message",
      errorCode: "TOOL_BUDGET_EXCEEDED",
    });
    const abortedResolved = await activeHandle.done;
    expect(abortedResolved.status).toBe("FAILED");
    expect(abortedResolved.errorCode).toBe("LOCAL_RUNTIME_ERROR");

    // 4. shutdown() cancels all active runs
    runnerMode = "hang_for_shutdown";
    const shutdownHandle = customManager.startRun(s2.id, { prompt: "shutdown test" });
    await customManager.shutdown();
    const shutdownResult = await shutdownHandle.done;
    expect(shutdownResult.status).toBe("INTERRUPTED");
  });

  it("TC-P2-MCP-AGENT-03: enforces explicit specialist concurrency cap (2), queues excess requests, and persists agent_report in shared EvidenceStore", async () => {
    const session = repository.createSession({
      title: "AAPL Multi-Specialist Deep Dive",
      ticker: "AAPL",
      preferredAgent: "agy",
    });

    const cappedManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      specialistMaxConcurrency: 2,
      shutdownGraceMs: 250,
      stdioShimCommand: TSX_BIN_PATH,
      stdioShimArgs: [SHIM_SCRIPT_PATH],
      onEvent: (event) => {
        events.push(event);
      },
      now: () => "2026-12-19T12:30:00.000Z",
    });
    runManager = cappedManager;
    mcpServer.setOnRunAgent((request) => cappedManager.runSpecialist(request));

    const handle = cappedManager.startTurn(session.id, {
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

  it("rejects a late specialist report after parent cancellation without affecting a new turn", async () => {
    const session = repository.createSession({
      title: "Late specialist isolation",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    let parentCount = 0;
    let resolveParent!: (result: AcpRunResult) => void;
    let resolveSpecialist!: (result: AcpRunResult) => void;
    let specialistStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      specialistStarted = resolve;
    });

    runManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: (options): AcpSessionRunnerLike => {
        if (options.extraEnv?.ANCHOR_SPECIALIST_ROLE !== undefined) {
          specialistStarted();
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                resolveSpecialist = resolve;
              }),
            terminate: async () => {},
          };
        }
        parentCount += 1;
        return {
          run: async () =>
            new Promise<AcpRunResult>((resolve) => {
              resolveParent = resolve;
            }),
          terminate: async () => {},
        };
      },
    });
    mcpServer.setOnRunAgent((request) => runManager.runSpecialist(request));

    const first = runManager.startTurn(session.id, { prompt: "first", mode: "auto" });
    const late = runManager.runSpecialist({
      runId: first.runId,
      sessionId: session.id,
      turnId: first.turnId,
      agent: "quant",
      brief: "delayed report",
      task: "delayed report",
      evidenceIds: [],
    });
    await started;
    await runManager.cancelRun(session.id);
    resolveParent({
      acpSessionId: "parent-1",
      stopReason: "cancelled",
      finalMessage: "",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: "parent-1" },
    });
    expect((await first.done).status).toBe("INTERRUPTED");

    const second = runManager.startTurn(session.id, { prompt: "second", mode: "plan" });
    resolveSpecialist({
      acpSessionId: "specialist-1",
      stopReason: "end_turn",
      finalMessage: "# Late report",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: "specialist-1" },
    });
    await expect(late).rejects.toThrow(/^RUN_EXPIRED:/);
    expect(repository.listEvidence(session.id).filter((e) => e.kind === "agent_report")).toEqual(
      [],
    );
    expect(
      events.some(
        (event) =>
          event.type === "specialist.status" &&
          event.status === "completed" &&
          event.turnId === first.turnId,
      ),
    ).toBe(false);

    resolveParent({
      acpSessionId: `parent-${parentCount}`,
      stopReason: "end_turn",
      finalMessage: "# Second report",
      stderr: "",
      initializeResponse: { protocolVersion: 1 },
      newSessionResponse: { sessionId: `parent-${parentCount}` },
    });
    expect((await second.done).status).toBe("COMPLETED");
  });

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
      specialistMaxConcurrency: 2,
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

  it("P3-T1.1: caches probeCatalog in memory and SQLite, deduplicates in-flight probes, and bypasses cache on forceRefresh", async () => {
    let nowIso = "2026-12-22T10:00:00.000Z";
    let probeCalls = 0;
    let releaseFirstProbe!: () => void;
    const firstProbeGate = new Promise<void>((resolve) => {
      releaseFirstProbe = resolve;
    });
    const catalogV1 = {
      model: {
        id: "model",
        category: "model",
        currentValue: "agy-pro",
        options: [{ value: "agy-pro", name: "Antigravity Pro" }],
      },
    };
    const catalogV2 = {
      model: {
        id: "model",
        category: "model",
        currentValue: "agy-ultra",
        options: [
          { value: "agy-pro", name: "Antigravity Pro" },
          { value: "agy-ultra", name: "Antigravity Ultra" },
        ],
      },
    };

    const makeManager = (gateFirst = false) =>
      new RunManager({
        repository,
        mcpServer,
        agentProfiles: createMockProfiles(),
        catalogCacheTtlMs: 60_000,
        now: () => nowIso,
        createRunner: () => {
          probeCalls += 1;
          const callIndex = probeCalls;
          return {
            run: async () => {
              throw new Error("unexpected run");
            },
            terminate: async () => {},
            probe: async () => {
              if (gateFirst && callIndex === 1) {
                await firstProbeGate;
              }
              return callIndex === 1 ? catalogV1 : catalogV2;
            },
          };
        },
      });

    const manager1 = makeManager(true);
    try {
      // 1. Concurrent probes for same key deduplicate into a single runner creation,
      //    while a different modelId on the same agent queues behind the active runner.
      const p1 = manager1.probeCatalog("agy-pro", undefined, "agy");
      const p2 = manager1.probeCatalog("agy-pro", undefined, "agy");
      const p3 = manager1.probeCatalog(undefined, undefined, "agy");
      releaseFirstProbe();
      const [res1, res2, res3] = await Promise.all([p1, p2, p3]);
      expect(res1).toEqual(catalogV1);
      expect(res2).toEqual(catalogV1);
      expect(res3).toEqual(catalogV2);
      expect(probeCalls).toBe(2);

      // 2. Subsequent call hits memory cache without creating runner
      const memHit = await manager1.probeCatalog("agy-pro", undefined, "agy");
      expect(memHit).toEqual(catalogV1);
      expect(probeCalls).toBe(2);

      // 3. Fresh RunManager sharing the same SQLite DB hits SQLite cache without creating runner
      const manager2 = makeManager(false);
      const dbHit = await manager2.probeCatalog("agy-pro", undefined, "agy");
      expect(dbHit).toEqual(catalogV1);
      expect(probeCalls).toBe(2);

      // 4. forceRefresh: true bypasses cache and updates both memory and SQLite
      const refreshed = await manager2.probeCatalog("agy-pro", undefined, "agy", true);
      expect(refreshed).toEqual(catalogV2);
      expect(probeCalls).toBe(3);

      // 5. Third RunManager sees the refreshed SQLite cache
      const manager3 = makeManager(false);
      expect(await manager3.probeCatalog("agy-pro", undefined, "agy")).toEqual(catalogV2);
      expect(probeCalls).toBe(3);

      // 6. Expired TTL triggers a fresh probe
      nowIso = "2026-12-22T10:05:00.000Z";
      expect(await manager3.probeCatalog("agy-pro", undefined, "agy")).toEqual(catalogV2);
      expect(probeCalls).toBe(4);

      // 7. Corrupted JSON and invalid schema in SQLite cache safely fall back to probing
      repository.db
        .prepare("UPDATE product_settings SET value = ? WHERE key = ?")
        .run("{corrupt-json", "catalog_cache:agy:agy-pro");
      const manager4 = makeManager(false);
      expect(await manager4.probeCatalog("agy-pro", undefined, "agy")).toEqual(catalogV2);
      expect(probeCalls).toBe(5);

      repository.db
        .prepare("UPDATE product_settings SET value = ? WHERE key = ?")
        .run(
          JSON.stringify({ catalog: { invalid: true }, cachedAt: Date.parse(nowIso) }),
          "catalog_cache:agy:agy-pro",
        );
      const manager5 = makeManager(false);
      expect(await manager5.probeCatalog("agy-pro", undefined, "agy")).toEqual(catalogV2);
      expect(probeCalls).toBe(6);

      // 8. Runner without probe() rejects cleanly with normalized message
      const noProbeManager = new RunManager({
        repository,
        mcpServer,
        agentProfiles: createMockProfiles(),
        createRunner: () => ({
          run: async () => {
            throw new Error("unexpected");
          },
          terminate: async () => {},
        }),
      });
      await expect(noProbeManager.probeCatalog("agy-pro", undefined, "agy", true)).rejects.toThrow(
        "catalog unavailable",
      );
    } finally {
      await manager1.shutdown();
    }
  });

  it("P3-T1.1: excludes list_evidence and get_evidence from specialist tool budget and soft limit", async () => {
    const session = repository.createSession({
      title: "Meta tool budget exemption",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "Seed Quote",
      asOf: "2026-12-22T10:00:00.000Z",
      summary: "AAPL $225.75",
      rawPayload: { ticker: "AAPL", price: 225.75 },
    });

    let finishMain!: (result: AcpRunResult) => void;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      specialistMaxToolCalls: 6, // softLimit = 2; 6+ meta reads + 2 data calls must NOT trigger soft limit or kill specialist
      createRunner: (options) => {
        const role = options.extraEnv?.ANCHOR_SPECIALIST_ROLE;
        if (role === undefined) {
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                finishMain = resolve;
              }),
            terminate: async () => {},
          };
        }
        return {
          run: async () => {
            // Perform 6 read-only meta calls first (exceeds softLimit=2 and limit=6 if counted!)
            for (let i = 0; i < 4; i++) {
              const listRes = parseToolResult(
                await callMcpJsonRpc(options.mcpUrl, {
                  jsonrpc: "2.0",
                  id: i + 1,
                  method: "tools/call",
                  params: { name: "list_evidence", arguments: {} },
                }),
              );
              expect(listRes.isError).toBe(false);
            }
            for (let i = 0; i < 4; i++) {
              const getRes = parseToolResult(
                await callMcpJsonRpc(options.mcpUrl, {
                  jsonrpc: "2.0",
                  id: 10 + i,
                  method: "tools/call",
                  params: { name: "get_evidence", arguments: { evidenceId: seed.evidenceId } },
                }),
              );
              expect(getRes.isError).toBe(false);
            }
            // Now perform 2 real data calls — both must succeed because meta reads consumed 0 budget
            for (let i = 0; i < 2; i++) {
              const quoteRes = parseToolResult(
                await callMcpJsonRpc(options.mcpUrl, {
                  jsonrpc: "2.0",
                  id: 20 + i,
                  method: "tools/call",
                  params: { name: "yahoo_quote", arguments: { ticker: "AAPL" } },
                }),
              );
              expect(quoteRes.isError).toBe(false);
            }
            return {
              acpSessionId: "spec-meta-ok",
              stopReason: "end_turn",
              finalMessage: `# Equity Summary [${seed.evidenceId}]`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "spec-meta-ok" },
            };
          },
          terminate: async () => {},
        };
      },
    });
    runManager = manager;
    mcpServer.setOnRunAgent((request) => manager.runSpecialist(request));

    const main = manager.startRun(session.id, {
      prompt: "Check meta tool exemption",
      mode: "auto",
    });
    try {
      const specResult = await manager.runSpecialist({
        runId: main.runId,
        sessionId: session.id,
        agent: "equity",
        brief: "Read existing evidence and fetch quote",
        task: "Read existing evidence and fetch quote",
        evidenceIds: [seed.evidenceId],
      });
      expect(specResult.agent).toBe("equity");
      expect(specResult.report).toContain(seed.evidenceId);
    } finally {
      finishMain({
        acpSessionId: "main-meta-ok",
        stopReason: "end_turn",
        finalMessage: `# Done [${seed.evidenceId}]`,
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "main-meta-ok" },
      });
      await main.done;
    }
  });

  it("P3-T1.1: runs up to 4 specialists concurrently by default without queuing", async () => {
    expect(DEFAULT_SPECIALIST_MAX_CONCURRENCY).toBe(4);
    const session = repository.createSession({
      title: "Default 4-way specialist concurrency",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "Seed",
      asOf: "2026-12-22T10:00:00.000Z",
      summary: "AAPL $225.75",
      rawPayload: { price: 225.75 },
    });

    let finishMain!: (result: AcpRunResult) => void;
    let activeNow = 0;
    let peakConcurrent = 0;
    let releaseBarrier!: () => void;
    const allFourStarted = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const localEvents: WorkbenchEvent[] = [];

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => localEvents.push(event),
      createRunner: (options) => {
        const role = options.extraEnv?.ANCHOR_SPECIALIST_ROLE;
        if (role === undefined) {
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                finishMain = resolve;
              }),
            terminate: async () => {},
          };
        }
        return {
          run: async () => {
            activeNow += 1;
            peakConcurrent = Math.max(peakConcurrent, activeNow);
            if (activeNow === 4) {
              releaseBarrier();
            }
            await allFourStarted;
            activeNow -= 1;
            return {
              acpSessionId: `spec-${role}`,
              stopReason: "end_turn",
              finalMessage: `# ${role} [${seed.evidenceId}]`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: `spec-${role}` },
            };
          },
          terminate: async () => {},
        };
      },
    });
    runManager = manager;
    mcpServer.setOnRunAgent((request) => manager.runSpecialist(request));

    const main = manager.startRun(session.id, { prompt: "4-way parallel", mode: "auto" });
    try {
      const roles = ["equity", "macro", "quant", "risk"] as const;
      await Promise.all(
        roles.map((role) =>
          manager.runSpecialist({
            runId: main.runId,
            sessionId: session.id,
            agent: role,
            brief: `Analyze ${role}`,
            task: `Analyze ${role}`,
            evidenceIds: [seed.evidenceId],
          }),
        ),
      );
      expect(peakConcurrent).toBe(4);
      expect(
        localEvents.filter((e) => e.type === "specialist.status" && e.status === "queued"),
      ).toHaveLength(0);
    } finally {
      finishMain({
        acpSessionId: "main-4way",
        stopReason: "end_turn",
        finalMessage: `# All 4 done [${seed.evidenceId}]`,
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "main-4way" },
      });
      await main.done;
    }
  });

  it("P3-T1.1: salvages streamed draft report snapshot on timeout while preserving FAILED/LOCAL_RUNTIME_ERROR semantics", async () => {
    const session = repository.createSession({
      title: "Timeout Draft Salvage",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "AAPL Quote",
      asOf: "2026-12-22T10:00:00.000Z",
      summary: "AAPL $225.75",
      rawPayload: { price: 225.75 },
    });

    const repeatedParagraph =
      "本段为已经流式输出的长篇分析草稿，包含估值拆解、风险提示与关键财务假设，长度远超过二百字符以确保超时前已生成的分析内容不会被白白丢弃。".repeat(
        3,
      );
    const longDraftBody = `# AAPL 深度研究报告\n\n核心结论：苹果当前股价为 $225.75 [${seed.evidenceId}]，服务业务毛利率持续提升，现金流稳健。${repeatedParagraph}`;

    let resolveRun!: (result: AcpRunResult) => void;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => events.push(event),
      createRunner: (options) => ({
        run: async () => {
          options.callbacks?.onAgentDelta?.({
            stream: "thought",
            text: "internal reasoning should not be salvaged",
          });
          options.callbacks?.onAgentDelta?.({
            stream: "message",
            text: `<anchor-final>${longDraftBody}</anchor-final><anchor-overview>{"version":1`,
          });
          return await new Promise<AcpRunResult>((resolve) => {
            resolveRun = resolve;
          });
        },
        terminate: async () => {
          resolveRun?.({
            acpSessionId: "salvage-timeout",
            stopReason: "cancelled",
            finalMessage: "",
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "salvage-timeout" },
          });
        },
      }),
    });
    runManager = manager;

    const handle = manager.startRun(session.id, {
      prompt: "Analyze AAPL deeply",
      runTimeoutMs: 60,
    });
    const result = await handle.done;

    expect(result.status).toBe("FAILED");
    expect(result.errorCode).toBe("LOCAL_RUNTIME_ERROR");
    expect(result.reportId).toBeDefined();
    expect(result.bundle).toBeDefined();
    expect(result.bundle?.markdown).toContain(
      "> ⚠️ 本轮研究在收尾前达到运行上限，以下为已生成的分析内容",
    );
    expect(result.bundle?.markdown).toContain("AAPL 深度研究报告");
    expect(result.bundle?.markdown).not.toContain("<anchor-final>");
    expect(result.bundle?.markdown).not.toContain("<anchor-overview>");
    expect(result.bundle?.markdown).not.toContain("internal reasoning");
    expect(result.bundle?.audit.validCitations).toContain(seed.evidenceId);

    const persistedTurn = repository.getTurn(handle.turnId);
    expect(persistedTurn?.status).toBe("FAILED");
    expect(persistedTurn?.report?.markdown).toBe(result.bundle?.markdown);

    // Short (< 200 chars) streamed draft should NOT create a salvaged snapshot
    const shortSession = repository.createSession({
      title: "Short Draft Timeout",
      preferredAgent: "agy",
    });
    let resolveShortRun!: (result: AcpRunResult) => void;
    const shortManager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: (options) => ({
        run: async () => {
          options.callbacks?.onAgentDelta?.({ stream: "message", text: "short partial" });
          return await new Promise<AcpRunResult>((resolve) => {
            resolveShortRun = resolve;
          });
        },
        terminate: async () => {
          resolveShortRun?.({
            acpSessionId: "short-timeout",
            stopReason: "cancelled",
            finalMessage: "",
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "short-timeout" },
          });
        },
      }),
    });
    const shortResult = await shortManager.startRun(shortSession.id, {
      prompt: "Short timeout",
      runTimeoutMs: 50,
    }).done;
    expect(shortResult.status).toBe("FAILED");
    expect(shortResult.reportId).toBeUndefined();
    expect(shortResult.bundle).toBeUndefined();
  });

  it("P3-T1.1 R1: forceRefresh waits for same-key in-flight probe and starts a brand-new probe", async () => {
    const timeline: string[] = [];
    let probeCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const catalogOld = {
      model: {
        id: "model",
        category: "model",
        currentValue: "agy-old",
        options: [{ value: "agy-old", name: "Old" }],
      },
    };
    const catalogFresh = {
      model: {
        id: "model",
        category: "model",
        currentValue: "agy-fresh",
        options: [{ value: "agy-fresh", name: "Fresh" }],
      },
    };

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      catalogCacheTtlMs: 60_000,
      now: () => "2026-12-22T12:00:00.000Z",
      createRunner: () => {
        probeCalls += 1;
        const callIndex = probeCalls;
        timeline.push(`start:${callIndex}`);
        return {
          run: async () => {
            throw new Error("unexpected run");
          },
          terminate: async () => {},
          probe: async () => {
            if (callIndex === 1) {
              await firstGate;
              timeline.push("end:1");
              return catalogOld;
            }
            timeline.push(`end:${callIndex}`);
            return catalogFresh;
          },
        };
      },
    });

    try {
      const inFlight = manager.probeCatalog("agy-old", undefined, "agy", false);
      const forced = manager.probeCatalog("agy-old", undefined, "agy", true);
      const cachedWaiter = manager.probeCatalog("agy-old", undefined, "agy", false);

      // Give microtasks a chance to settle; only the first probe should be running
      await Promise.resolve();
      expect(probeCalls).toBe(1);

      releaseFirst();
      const [inFlightRes, forcedRes, cachedWaiterRes] = await Promise.all([
        inFlight,
        forced,
        cachedWaiter,
      ]);

      expect(inFlightRes).toEqual(catalogOld);
      expect(cachedWaiterRes).toEqual(catalogOld);
      expect(forcedRes).toEqual(catalogFresh);
      expect(probeCalls).toBe(2);
      expect(timeline).toEqual(["start:1", "end:1", "start:2", "end:2"]);
      // Subsequent non-forced call reads the newly refreshed cache
      expect(await manager.probeCatalog("agy-old", undefined, "agy", false)).toEqual(catalogFresh);
      expect(probeCalls).toBe(2);
    } finally {
      await manager.shutdown();
    }
  });

  it("P3-T1.1 R1: preserves Turn 1 COMPLETED session report when Turn 2 times out or Turn 3 hits max_tool_calls with salvaged draft", async () => {
    const session = repository.createSession({
      title: "Multi-turn Salvage Guard",
      ticker: "AAPL",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "fixture",
      title: "AAPL Quote",
      asOf: "2026-12-22T12:00:00.000Z",
      summary: "AAPL $225.75",
      rawPayload: { price: 225.75 },
    });
    const draftPadding =
      "本段用于验证多轮研究超时或达到工具上限时，已流式输出的阶段性分析草稿会绑定到当前失败轮次，而不会覆盖前序已完成轮次的会话顶层正式报告快照。".repeat(
        4,
      );
    const turn1Markdown = `# Turn 1 正式研究报告\n\n基准结论 [${seed.evidenceId}]：已完成完整核验。`;
    const turn2Draft = `# Turn 2 超时草稿\n\n核心观察 [${seed.evidenceId}]。${draftPadding}`;
    const staleDraft = `# 过期残留草稿\n\n这段旧内容不应被拼接进来 [${seed.evidenceId}]。${draftPadding}`;
    const turn3LatestDraft = `# Turn 3 工具上限草稿\n\n最新内容 [${seed.evidenceId}]。${draftPadding}`;

    let scenario: "complete" | "timeout_draft" | "max_tool_calls_draft" = "complete";
    let resolveHanging!: (result: AcpRunResult) => void;
    let resolveTurn3DraftReady!: () => void;
    const turn3DraftReady = new Promise<void>((resolve) => {
      resolveTurn3DraftReady = resolve;
    });
    let activeManager!: RunManager;
    const localMcp = new AnchorMcpHttpServer({
      repository,
      providers: {
        yahooQuote: async (ticker) => ({
          ticker,
          marketTimeKnown: true,
          marketSymbolKnown: true,
          price: 225.75,
          currency: "USD",
          asOf: "2026-12-22T12:00:00.000Z",
          sourceUrl: `https://finance.yahoo.com/quote/${ticker}`,
        }),
      },
      onEvidenceRecorded: (record) => activeManager.handleEvidenceRecorded(record),
      onToolCalled: (event) => activeManager.handleToolCalled(event),
      onDataSourceError: (event) => activeManager.handleDataSourceError(event),
    });
    await localMcp.listen(0);

    activeManager = new RunManager({
      repository,
      mcpServer: localMcp,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => events.push(event),
      createRunner: (options) => ({
        run: async () => {
          if (scenario === "complete") {
            return {
              acpSessionId: "turn-1-ok",
              stopReason: "end_turn",
              finalMessage: turn1Markdown,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "turn-1-ok" },
            };
          }
          if (scenario === "timeout_draft") {
            options.callbacks?.onAgentDelta?.({
              stream: "message",
              text: `<anchor-final>${turn2Draft}</anchor-final>`,
            });
            return await new Promise<AcpRunResult>((resolve) => {
              resolveHanging = resolve;
            });
          }
          // Emit two <anchor-final> blocks to verify extractSalvagedDraft uses lastIndexOf
          options.callbacks?.onAgentDelta?.({
            stream: "message",
            text: `<anchor-final>${staleDraft}</anchor-final><anchor-final>${turn3LatestDraft}`,
          });
          resolveTurn3DraftReady();
          return await new Promise<AcpRunResult>((resolve) => {
            resolveHanging = resolve;
          });
        },
        terminate: async () => {
          resolveHanging?.({
            acpSessionId: "aborted",
            stopReason: "cancelled",
            finalMessage: "",
            stderr: "",
            initializeResponse: { protocolVersion: 1 },
            newSessionResponse: { sessionId: "aborted" },
          });
        },
      }),
    });

    const httpServer = new AnchorHttpWsServer({
      repository,
      credentialsStore: new CredentialsStore(path.join(tempDir, "credentials.json")),
      mcpServer: localMcp,
      runManager: activeManager,
    });
    await httpServer.listen(0);

    try {
      const fetchSessionDetail = async (id: string) => {
        const authRes = await fetch(`${httpServer.getBaseUrl()}/auth/session`, {
          method: "POST",
          headers: { Origin: httpServer.getBaseUrl() },
        });
        expect(authRes.status).toBe(204);
        const cookie = authRes.headers.get("set-cookie")?.split(";")[0] ?? "";
        const detailRes = await fetch(`${httpServer.getBaseUrl()}/api/sessions/${id}`, {
          headers: { Cookie: cookie },
        });
        expect(detailRes.status).toBe(200);
        return (await detailRes.json()) as {
          report: { markdown: string } | null;
          turns: Array<{ id: string; status: string; report: { markdown: string } | null }>;
        };
      };

      // Turn 1: COMPLETED
      scenario = "complete";
      const t1 = await activeManager.startRun(session.id, { prompt: "Turn 1", mode: "plan" }).done;
      expect(t1.status).toBe("COMPLETED");

      // Turn 2: timeout with salvaged draft
      scenario = "timeout_draft";
      const t2Handle = activeManager.startTurn(session.id, {
        prompt: "Turn 2 timeout",
        mode: "plan",
        runTimeoutMs: 60,
      });
      const t2 = await t2Handle.done;
      expect(t2.status).toBe("FAILED");
      expect(t2.bundle?.markdown).toContain("Turn 2 超时草稿");

      const afterT2 = await fetchSessionDetail(session.id);
      expect(afterT2.report?.markdown).toBe(turn1Markdown);
      const t2Persisted = afterT2.turns.find((t) => t.id === t2Handle.turnId);
      expect(t2Persisted?.status).toBe("FAILED");
      expect(t2Persisted?.report?.markdown).toContain("Turn 2 超时草稿");

      // Turn 3: max_tool_calls abort with salvaged draft (and duplicate <anchor-final>)
      scenario = "max_tool_calls_draft";
      const t3Handle = activeManager.startTurn(session.id, {
        prompt: "Turn 3 max tool calls",
        mode: "plan",
        maxToolCalls: 1,
        runTimeoutMs: 5_000,
      });
      await turn3DraftReady;
      activeManager.handleToolCalled({
        runId: t3Handle.runId,
        sessionId: session.id,
        turnId: t3Handle.turnId,
        toolName: "yahoo_quote",
        callId: "call-limit-hit",
        status: "failed",
        errorCode: "TOOL_BUDGET_EXCEEDED",
        error: "Tool call limit exceeded",
      });
      const t3 = await t3Handle.done;
      expect(t3.status).toBe("FAILED");
      expect(t3.errorCode).toBe("LOCAL_RUNTIME_ERROR");
      expect(t3.bundle?.markdown).toContain("Turn 3 工具上限草稿");
      expect(t3.bundle?.markdown).not.toContain("过期残留草稿");

      const afterT3 = await fetchSessionDetail(session.id);
      expect(afterT3.report?.markdown).toBe(turn1Markdown);
      const t3Persisted = afterT3.turns.find((t) => t.id === t3Handle.turnId);
      expect(t3Persisted?.status).toBe("FAILED");
      expect(t3Persisted?.report?.markdown).toContain("Turn 3 工具上限草稿");
      expect(t3Persisted?.report?.markdown).not.toContain("过期残留草稿");

      // Separate session with NO completed turn falls back to the salvaged draft snapshot
      const noCompleteSession = repository.createSession({
        title: "No Completed Turn Fallback",
        preferredAgent: "agy",
      });
      scenario = "timeout_draft";
      const onlyTurn = await activeManager.startRun(noCompleteSession.id, {
        prompt: "Only turn times out",
        mode: "plan",
        runTimeoutMs: 60,
      }).done;
      expect(onlyTurn.status).toBe("FAILED");
      const fallbackDetail = await fetchSessionDetail(noCompleteSession.id);
      expect(fallbackDetail.report?.markdown).toContain("Turn 2 超时草稿");
    } finally {
      await httpServer.close();
      await activeManager.shutdown();
      await localMcp.close();
    }
  });

  it("P4-T1.1: batches high-frequency agent.delta chunks by window and byte threshold with exact text fidelity", async () => {
    const session = repository.createSession({
      title: "Delta Batching Aggregation",
      preferredAgent: "agy",
    });
    const batchEvents: WorkbenchEvent[] = [];
    const chunks = Array.from({ length: 10 }, (_, i) => `chunk-${i + 1} `);
    const oversizedChunk = "x".repeat(DELTA_BATCH_MAX_BYTES);

    let finishRun!: (result: AcpRunResult) => void;
    let emitDelta!: (delta: { stream: "message" | "thought"; text: string }) => void;

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      deltaBatchFlushMs: DELTA_BATCH_FLUSH_MS,
      onEvent: (event) => batchEvents.push(event),
      createRunner: (options) => ({
        run: async () => {
          emitDelta = (delta) => options.callbacks?.onAgentDelta?.(delta);
          return await new Promise<AcpRunResult>((resolve) => {
            finishRun = resolve;
          });
        },
        terminate: async () => {},
      }),
    });

    try {
      const handle = manager.startRun(session.id, { prompt: "Batch deltas", mode: "plan" });

      // Empty text delta should be ignored without scheduling or emitting
      emitDelta({ stream: "message", text: "" });
      expect(batchEvents.filter((e) => e.type === "agent.delta")).toHaveLength(0);

      // Push 10 rapid chunks on the same stream — buffered until 40ms timer fires
      for (const chunk of chunks) {
        emitDelta({ stream: "message", text: chunk });
      }
      expect(batchEvents.filter((e) => e.type === "agent.delta")).toHaveLength(0);

      // Wait for the 40ms batch window to flush
      await new Promise((resolve) => setTimeout(resolve, DELTA_BATCH_FLUSH_MS + 30));

      const afterWindow = batchEvents.filter((e) => e.type === "agent.delta");
      expect(afterWindow).toHaveLength(1);
      expect(afterWindow[0]?.type === "agent.delta" ? afterWindow[0].text : "").toBe(
        chunks.join(""),
      );

      // Exceeding 2048 bytes flushes synchronously without waiting for the timer
      emitDelta({ stream: "message", text: oversizedChunk });
      const afterOversized = batchEvents.filter((e) => e.type === "agent.delta");
      expect(afterOversized).toHaveLength(2);
      expect(afterOversized[1]?.type === "agent.delta" ? afterOversized[1].text : "").toBe(
        oversizedChunk,
      );

      // Finalize run with a trailing buffered delta that must flush before run.completed
      emitDelta({ stream: "message", text: "tail-segment" });
      finishRun({
        acpSessionId: "batch-ok",
        stopReason: "end_turn",
        finalMessage: "# Batched Plan\n\nAll chunks delivered.",
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "batch-ok" },
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");

      const allDeltas = batchEvents.filter(
        (e): e is Extract<WorkbenchEvent, { type: "agent.delta" }> => e.type === "agent.delta",
      );
      expect(allDeltas).toHaveLength(3);
      expect(allDeltas.map((d) => d.text).join("")).toBe(
        `${chunks.join("")}${oversizedChunk}tail-segment`,
      );

      // Verify persisted SQLite event log matches emitted batches 1:1
      const persistedDeltas = repository
        .listEventsAfter(session.id)
        .filter((e) => e.type === "agent.delta");
      expect(persistedDeltas).toEqual(allDeltas);

      // Wait past another flush window to ensure no dangling timers fire after completion
      const countAtDone = batchEvents.length;
      await new Promise((resolve) => setTimeout(resolve, DELTA_BATCH_FLUSH_MS + 30));
      expect(batchEvents.length).toBe(countAtDone);
    } finally {
      await manager.shutdown();
    }
  });

  it("P4-T1.1: flushes pending delta synchronously on stream switch, non-delta events, and immediate-mode (0ms)", async () => {
    const session = repository.createSession({
      title: "Delta Ordering Guard",
      preferredAgent: "agy",
    });
    const orderedEvents: WorkbenchEvent[] = [];
    let finishRun!: (result: AcpRunResult) => void;
    let emitDelta!: (delta: { stream: "message" | "thought"; text: string }) => void;

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      deltaBatchFlushMs: 5_000,
      onEvent: (event) => orderedEvents.push(event),
      createRunner: (options) => ({
        run: async () => {
          emitDelta = (delta) => options.callbacks?.onAgentDelta?.(delta);
          return await new Promise<AcpRunResult>((resolve) => {
            finishRun = resolve;
          });
        },
        terminate: async () => {},
      }),
    });

    try {
      const handle = manager.startRun(session.id, { prompt: "Check ordering", mode: "plan" });

      // 1. Buffer thought chunks, then switch to message -> thought must flush immediately
      emitDelta({ stream: "thought", text: "step-1 " });
      emitDelta({ stream: "thought", text: "step-2" });
      expect(orderedEvents.filter((e) => e.type === "agent.delta")).toHaveLength(0);

      emitDelta({ stream: "message", text: "draft-part-1" });
      const afterSwitch = orderedEvents.filter(
        (e): e is Extract<WorkbenchEvent, { type: "agent.delta" }> => e.type === "agent.delta",
      );
      expect(afterSwitch).toHaveLength(1);
      expect(afterSwitch[0]?.stream).toBe("thought");
      expect(afterSwitch[0]?.text).toBe("step-1 step-2");

      // 2. Emit tool.called -> pending message delta must flush strictly BEFORE tool.called
      manager.handleToolCalled({
        runId: handle.runId,
        sessionId: session.id,
        turnId: handle.turnId,
        toolName: "yahoo_quote",
        callId: "call-order-1",
        status: "started",
      });

      const relevant = orderedEvents.filter(
        (e) => e.type === "agent.delta" || e.type === "tool.called",
      );
      expect(relevant.map((e) => e.type)).toEqual(["agent.delta", "agent.delta", "tool.called"]);
      expect(relevant[1]?.type === "agent.delta" ? relevant[1].text : "").toBe("draft-part-1");

      // 3. Buffer another message delta and finish -> must flush strictly BEFORE session.state(COMPLETED) & run.completed
      emitDelta({ stream: "message", text: "draft-part-2" });
      finishRun({
        acpSessionId: "order-ok",
        stopReason: "end_turn",
        finalMessage: "# Ordered Plan\n\nComplete.",
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "order-ok" },
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");

      const tailTypes = orderedEvents.slice(-3).map((e) => e.type);
      expect(tailTypes).toEqual(["agent.delta", "session.state", "run.completed"]);
      const lastDelta = orderedEvents.at(-3);
      expect(lastDelta?.type === "agent.delta" ? lastDelta.text : "").toBe("draft-part-2");

      // Verify deltaBatchFlushMs: 0 flushes synchronously on every chunk
      const immediateEvents: WorkbenchEvent[] = [];
      const immediateManager = new RunManager({
        repository,
        mcpServer,
        agentProfiles: createMockProfiles(),
        deltaBatchFlushMs: 0,
        onEvent: (event) => immediateEvents.push(event),
        createRunner: (options) => ({
          run: async () => {
            options.callbacks?.onAgentDelta?.({ stream: "message", text: "a" });
            options.callbacks?.onAgentDelta?.({ stream: "message", text: "b" });
            return {
              acpSessionId: "imm-ok",
              stopReason: "end_turn",
              finalMessage: "# Immediate Plan\n\nDone.",
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "imm-ok" },
            };
          },
          terminate: async () => {},
        }),
      });
      try {
        const immSession = repository.createSession({
          title: "Immediate Delta Flush",
          preferredAgent: "agy",
        });
        const immRes = await immediateManager.startRun(immSession.id, {
          prompt: "Immediate",
          mode: "plan",
        }).done;
        expect(immRes.status).toBe("COMPLETED");
        const immDeltas = immediateEvents.filter(
          (e): e is Extract<WorkbenchEvent, { type: "agent.delta" }> => e.type === "agent.delta",
        );
        expect(immDeltas.map((d) => d.text)).toEqual(["a", "b"]);
      } finally {
        await immediateManager.shutdown();
      }
    } finally {
      await manager.shutdown();
    }
  });

  it("P5-T1.1: hands off smoothly to terminalRunner when oldRunner.terminate() rejects primaryResult and terminates lingering specialists", async () => {
    const session = repository.createSession({
      title: "Terminal Recovery Reject Handoff",
      ticker: "TSLA",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo:quote",
      title: "TSLA quote",
      asOf: "2026-12-23T12:00:00.000Z",
      summary: "TSLA $420.00",
      rawPayload: { price: 420 },
    });

    let runnerCount = 0;
    let specialistTerminated = false;
    let specialistTerminatedBeforeTerminalStart = false;
    let rejectPrimaryRun!: (error: Error) => void;
    let rejectSpecialistRun!: (error: Error) => void;
    let specialistStarted!: () => void;
    const specialistStartedPromise = new Promise<void>((resolve) => {
      specialistStarted = resolve;
    });

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => events.push(event),
      createRunner: (options) => {
        const isSpecialist = Boolean(options.extraEnv?.ANCHOR_SPECIALIST_ROLE);
        if (isSpecialist) {
          return {
            run: async () => {
              specialistStarted();
              return await new Promise<AcpRunResult>((_resolve, reject) => {
                rejectSpecialistRun = reject;
              });
            },
            terminate: async () => {
              specialistTerminated = true;
              rejectSpecialistRun?.(new Error("Specialist killed by SIGTERM"));
            },
          };
        }

        runnerCount += 1;
        if (runnerCount === 1) {
          return {
            run: async () => {
              void callMcpJsonRpc(options.mcpUrl, {
                jsonrpc: "2.0",
                id: 10,
                method: "tools/call",
                params: {
                  name: "run_agent",
                  arguments: { agent: "equity", brief: "Slow specialist task" },
                },
              });
              await specialistStartedPromise;
              return await new Promise<AcpRunResult>((_resolve, reject) => {
                rejectPrimaryRun = reject;
              });
            },
            terminate: async () => {
              rejectPrimaryRun(new Error("ACP process exited unexpectedly (signal SIGTERM)"));
            },
          };
        }

        return {
          run: async () => {
            specialistTerminatedBeforeTerminalStart = specialistTerminated;
            return {
              acpSessionId: "terminal-handoff-ok",
              stopReason: "end_turn",
              finalMessage: `# TSLA 终稿报告\n\n基于实时报价 [${seed.evidenceId}] 完成最终分析。`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "terminal-handoff-ok" },
            };
          },
          terminate: async () => {},
        };
      },
    });
    mcpServer.setOnRunAgent((req) => manager.runSpecialist(req));

    try {
      const handle = manager.startRun(session.id, {
        prompt: "Analyze TSLA",
        mode: "auto",
        runTimeoutMs: 400,
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");
      expect(result.errorCode).toBeUndefined();
      expect(result.reportId).toBeTruthy();
      expect(result.bundle?.markdown).toContain(seed.evidenceId);
      expect(runnerCount).toBe(2);
      expect(specialistTerminated).toBe(true);
      expect(specialistTerminatedBeforeTerminalStart).toBe(true);
      expect(events.some((event) => event.type === "run.failed")).toBe(false);
    } finally {
      await manager.shutdown();
    }
  });

  it("P5-T1.1: run_agents executes specialists in parallel, tolerates partial failure, and is hidden/rejected when allowDelegation is false", async () => {
    const session = repository.createSession({
      title: "Batch Parallel Specialists",
      ticker: "NVDA",
      preferredAgent: "agy",
    });
    const seed = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo:quote",
      title: "NVDA quote",
      asOf: "2026-12-23T12:00:00.000Z",
      summary: "NVDA $140.00",
      rawPayload: { price: 140 },
    });

    const disabledRunId = mcpServer.registerRun(session.id, { allowDelegation: false });
    const disabledUrl = mcpServer.getEndpointUrl(disabledRunId);
    const disabledList = await callMcpJsonRpc(disabledUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    const disabledTools = (
      (disabledList.result as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((t) => t.name);
    expect(disabledTools).not.toContain("run_agents");
    expect(disabledTools).not.toContain("run_agent");

    const disabledCall = await callMcpJsonRpc(disabledUrl, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "run_agents",
        arguments: { tasks: [{ agent: "equity", brief: "Should be blocked" }] },
      },
    });
    const disabledParsed = parseToolResult(disabledCall);
    expect(disabledParsed.isError).toBe(true);
    expect(disabledParsed.parsed.code).toBe("DELEGATION_DISABLED");
    mcpServer.unregisterRun(disabledRunId);

    let currentInFlight = 0;
    let peakInFlight = 0;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      createRunner: (options) => {
        const role = options.extraEnv?.ANCHOR_SPECIALIST_ROLE;
        if (role) {
          return {
            run: async () => {
              currentInFlight += 1;
              peakInFlight = Math.max(peakInFlight, currentInFlight);
              await new Promise((resolve) => setTimeout(resolve, 60));
              currentInFlight -= 1;
              if (role === "risk") {
                throw new Error("Simulated risk specialist failure");
              }
              return {
                acpSessionId: `sub-${role}`,
                stopReason: "end_turn",
                finalMessage: `# ${role.toUpperCase()} Report\n\nFinding citing [${seed.evidenceId}].`,
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: `sub-${role}` },
              };
            },
            terminate: async () => {},
          };
        }

        return {
          run: async () => {
            const listed = await callMcpJsonRpc(options.mcpUrl, {
              jsonrpc: "2.0",
              id: 3,
              method: "tools/list",
              params: {},
            });
            const toolNames = (
              (listed.result as { tools?: Array<{ name: string }> })?.tools ?? []
            ).map((t) => t.name);
            expect(toolNames).toContain("run_agents");
            expect(toolNames).toContain("run_agent");

            const batchRpc = await callMcpJsonRpc(options.mcpUrl, {
              jsonrpc: "2.0",
              id: 4,
              method: "tools/call",
              params: {
                name: "run_agents",
                arguments: {
                  tasks: [
                    {
                      agent: "equity",
                      brief: "Analyze NVDA fundamentals",
                      evidence: [seed.evidenceId],
                    },
                    {
                      agent: "quant",
                      brief: "Analyze NVDA technicals",
                      evidence: [seed.evidenceId],
                    },
                    {
                      agent: "risk",
                      brief: "Analyze NVDA tail risks",
                      evidence: [seed.evidenceId],
                    },
                  ],
                },
              },
            });
            const batchParsed = parseToolResult(batchRpc);
            expect(batchParsed.isError).toBe(false);
            expect(batchParsed.parsed.totalCount).toBe(3);
            expect(batchParsed.parsed.succeededCount).toBe(2);
            expect(batchParsed.parsed.failedCount).toBe(1);

            const items = batchParsed.parsed.results as Array<{
              agent: string;
              status: string;
              evidenceId?: string;
              report?: string;
              error?: string;
            }>;
            expect(items).toHaveLength(3);
            expect(items[0]?.agent).toBe("equity");
            expect(items[0]?.status).toBe("succeeded");
            expect(items[0]?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
            expect(items[1]?.agent).toBe("quant");
            expect(items[1]?.status).toBe("succeeded");
            expect(items[1]?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
            expect(items[2]?.agent).toBe("risk");
            expect(items[2]?.status).toBe("failed");
            expect(items[2]?.error).toContain("Simulated risk specialist failure");

            return {
              acpSessionId: "main-batch-ok",
              stopReason: "end_turn",
              finalMessage: `# NVDA Batch Report\n\nQuote [${seed.evidenceId}], Equity [${items[0]?.evidenceId}], Quant [${items[1]?.evidenceId}].`,
              stderr: "",
              initializeResponse: { protocolVersion: 1 },
              newSessionResponse: { sessionId: "main-batch-ok" },
            };
          },
          terminate: async () => {},
        };
      },
    });
    mcpServer.setOnRunAgent((req) => manager.runSpecialist(req));

    try {
      const handle = manager.startRun(session.id, {
        prompt: "Full analysis of NVDA",
        mode: "auto",
      });
      const result = await handle.done;
      expect(result.status).toBe("COMPLETED");
      expect(peakInFlight).toBeGreaterThanOrEqual(2);
    } finally {
      await manager.shutdown();
    }
  });

  it("P5-T1.1: evidenceView safely projects agent_report markdown as rawPayload.report (capped at 64 KB) and strips private fields", () => {
    const markdown = "# TSLA 权益基本面专项报告\n\n## 一、核心结论\n\n营收增长稳健 [ev_11223344]。";
    const record: EvidenceRecord = {
      evidenceId: "ev_aabbccdd",
      sessionId: "sess-view",
      kind: "agent_report",
      source: "specialist:equity",
      title: "权益基本面研究 专项报告",
      asOf: "2026-12-23T12:00:00.000Z",
      summary: "# TSLA 权益基本面专项报告...",
      rawPayload: {
        agent: "equity",
        label: "权益基本面研究",
        brief: "Analyze TSLA fundamentals",
        markdown,
        inputEvidenceIds: ["ev_11223344"],
        durationMs: 12345,
        privateField: "must-not-leak",
      },
    };

    const projected = evidenceView(record);
    expect(projected.rawPayload).toEqual({
      report: markdown,
      agent: "equity",
      brief: "Analyze TSLA fundamentals",
    });

    const hugeReport = "A".repeat(70 * 1024);
    const hugeProjected = evidenceView({
      ...record,
      rawPayload: { report: hugeReport, agent: "quant", brief: "Huge report" },
    });
    const projectedReport = (hugeProjected.rawPayload as { report: string }).report;
    expect(Buffer.byteLength(projectedReport, "utf8")).toBe(64 * 1024);

    expect(evidenceView({ ...record, rawPayload: null }).rawPayload).toBeNull();
    expect(evidenceView({ ...record, rawPayload: { agent: "equity" } }).rawPayload).toBeNull();
  });

  it("P5-T1.1 R1: run_agents validates arguments, returns isError when all tasks fail, and bounds oversized reports to <= MAX_MCP_PREVIEW_BYTES", async () => {
    const session = repository.createSession({
      title: "run_agents edge branches",
      ticker: "MSFT",
      preferredAgent: "agy",
    });

    const runId = mcpServer.registerRun(session.id, { allowDelegation: true });
    const url = mcpServer.getEndpointUrl(runId);

    try {
      // 1. Validation failures: empty tasks, >4 tasks, invalid agent, empty brief, invalid evidenceId
      const validationCases: Array<{
        args: Record<string, unknown>;
        expectedCode: string;
      }> = [
        { args: { tasks: [] }, expectedCode: "INVALID_ARGUMENTS" },
        {
          args: {
            tasks: [
              { agent: "equity", brief: "1" },
              { agent: "macro", brief: "2" },
              { agent: "quant", brief: "3" },
              { agent: "risk", brief: "4" },
              { agent: "equity", brief: "5" },
            ],
          },
          expectedCode: "INVALID_ARGUMENTS",
        },
        {
          args: { tasks: [{ agent: "invalid_role", brief: "bad role" }] },
          expectedCode: "INVALID_ARGUMENTS",
        },
        {
          args: { tasks: [{ agent: "equity", brief: "   " }] },
          expectedCode: "INVALID_ARGUMENTS",
        },
        {
          args: {
            tasks: [{ agent: "equity", brief: "valid brief", evidence: ["not_an_ev_id"] }],
          },
          expectedCode: "INVALID_EVIDENCE_ID",
        },
      ];

      for (const [i, testCase] of validationCases.entries()) {
        const rpc = await callMcpJsonRpc(url, {
          jsonrpc: "2.0",
          id: 100 + i,
          method: "tools/call",
          params: { name: "run_agents", arguments: testCase.args },
        });
        const parsed = parseToolResult(rpc);
        expect(parsed.isError).toBe(true);
        expect(parsed.parsed.code).toBe(testCase.expectedCode);
      }

      // 2. All tasks failing -> isError: true and failedCount === totalCount
      mcpServer.setOnRunAgent(async (req) => {
        throw new Error(`Specialist ${req.agent} crashed`);
      });
      const allFailRpc = await callMcpJsonRpc(url, {
        jsonrpc: "2.0",
        id: 200,
        method: "tools/call",
        params: {
          name: "run_agents",
          arguments: {
            tasks: [
              { agent: "equity", brief: "Task 1" },
              { agent: "quant", brief: "Task 2" },
            ],
          },
        },
      });
      const allFail = parseToolResult(allFailRpc);
      expect(allFail.isError).toBe(true);
      expect(allFail.parsed.totalCount).toBe(2);
      expect(allFail.parsed.succeededCount).toBe(0);
      expect(allFail.parsed.failedCount).toBe(2);

      // 3. Oversized reports (> 12 KB) -> bounded <= MAX_MCP_PREVIEW_BYTES, truncated: true, hint present, all evidenceIds intact
      mcpServer.setOnRunAgent(async (req) => ({
        evidenceId: req.agent === "equity" ? "ev_11111111" : "ev_22222222",
        agent: req.agent,
        label: req.agent,
        report: `# ${req.agent}\n${"详".repeat(4000)}`,
        summary: `${req.agent} summary`,
      }));
      const bigRpc = await callMcpJsonRpc(url, {
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: {
          name: "run_agents",
          arguments: {
            tasks: [
              { agent: "equity", brief: "Large equity report" },
              { agent: "quant", brief: "Large quant report" },
            ],
          },
        },
      });
      const rawText =
        (bigRpc.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
      expect(Buffer.byteLength(rawText, "utf8")).toBeLessThanOrEqual(MAX_MCP_PREVIEW_BYTES);
      const bigParsed = parseToolResult(bigRpc);
      expect(bigParsed.isError).toBe(false);
      expect(bigParsed.parsed.truncated).toBe(true);
      expect(typeof bigParsed.parsed.hint).toBe("string");
      expect((bigParsed.parsed.hint as string).length).toBeGreaterThan(0);
      const bigItems = bigParsed.parsed.results as Array<{
        agent: string;
        status: string;
        evidenceId?: string;
      }>;
      expect(bigItems.map((item) => item.evidenceId)).toEqual(["ev_11111111", "ev_22222222"]);
    } finally {
      mcpServer.unregisterRun(runId);
    }
  });

  it("P6-T1.1: sanitizeSpecialistReport filters unverified IDs when valid citations exist and rejects empty or zero-citation reports", () => {
    expect(DEFAULT_SPECIALIST_TIMEOUT_MS).toBe(4 * 60 * 1000);
    const validRecord = makeEvidenceRecord(1, "NVDA Q4 revenue $39.3B");
    const validId = validRecord.evidenceId;

    expect(() => sanitizeSpecialistReport("   ", [validRecord])).toThrow("报告未完成");
    expect(() =>
      sanitizeSpecialistReport("No valid citations here [ev_deadbeef].", [validRecord]),
    ).toThrow("证据不足");

    const clean = sanitizeSpecialistReport(`Revenue grew strongly [${validId}].`, [validRecord]);
    expect(clean).toBe(`Revenue grew strongly [${validId}].`);

    const filtered = sanitizeSpecialistReport(
      `Revenue grew strongly [${validId}, ev_deadbeef]. Margin expanded [ev_deadbeef].`,
      [validRecord],
    );
    expect(filtered).toContain(`[${validId}]`);
    expect(filtered).not.toContain("ev_deadbeef");
    expect(filtered).toContain("Margin expanded.");
    expect(filtered).toContain("> 注：已自动过滤未核验引用标记。");
  });

  it("P6-T1.1: runSpecialist tolerates typo citation IDs, rejects 0-citation reports, and salvages >=200-char timeout drafts while failing empty/uncited timeouts", async () => {
    const session = repository.createSession({
      title: "P6-T1.1 Specialist Reliability",
      ticker: "NVDA",
      preferredAgent: "agy",
    });
    const seeded = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo_quote",
      title: "NVDA Quote",
      asOf: "2026-12-23T12:00:00.000Z",
      summary: "NVDA $140.00",
      rawPayload: { ticker: "NVDA", price: 140 },
    });

    let finishMain!: (res: AcpRunResult) => void;
    type SpecialistMode =
      | "typo_citation"
      | "zero_citation"
      | "non_end_turn"
      | "timeout_salvage"
      | "timeout_uncited"
      | "timeout_empty";
    let mode: SpecialistMode = "typo_citation";
    const localEvents: WorkbenchEvent[] = [];

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      specialistTimeoutMs: 80,
      shutdownGraceMs: 100,
      onEvent: (event) => {
        localEvents.push(event);
      },
      createRunner: (opts: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
        if (opts.extraEnv?.ANCHOR_SPECIALIST_ROLE === undefined) {
          return {
            run: async () =>
              new Promise<AcpRunResult>((resolve) => {
                finishMain = resolve;
              }),
            terminate: async () => {},
          };
        }

        let rejectRun: ((error: Error) => void) | undefined;
        return {
          run: async () => {
            if (mode === "typo_citation") {
              return {
                acpSessionId: "sp-typo",
                stopReason: "end_turn",
                finalMessage: `# 权益要点\n\n- 现价 $140 [${seeded.evidenceId}, ev_deadbeef]\n- 补充结论 [ev_deadbeef]`,
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "sp-typo" },
              };
            }
            if (mode === "zero_citation") {
              return {
                acpSessionId: "sp-zero",
                stopReason: "end_turn",
                finalMessage: "# 无有效引用报告\n\n仅有拼错引用 [ev_deadbeef]。",
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "sp-zero" },
              };
            }
            if (mode === "non_end_turn") {
              return {
                acpSessionId: "sp-non-end",
                stopReason: "max_tokens",
                finalMessage: `# 未正常结束 [${seeded.evidenceId}]`,
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "sp-non-end" },
              };
            }
            if (mode === "timeout_salvage") {
              opts.callbacks?.onAgentDelta?.({
                stream: "thought",
                text: "thinking only should not be included",
              });
              opts.callbacks?.onAgentDelta?.({
                stream: "message",
                text: `<anchor-final># 阶段性权益要点\n\n- 核心报价与估值 [${seeded.evidenceId}, ev_deadbeef]：${"分析内容覆盖营收增速、利润率、现金流与估值敏感性。".repeat(12)}`,
              });
            } else if (mode === "timeout_uncited") {
              opts.callbacks?.onAgentDelta?.({
                stream: "message",
                text: `无引用长草稿：${"分析内容覆盖营收增速、利润率、现金流与估值敏感性。".repeat(14)}`,
              });
            }
            return new Promise<AcpRunResult>((_resolve, reject) => {
              rejectRun = reject;
            });
          },
          terminate: async () => {
            rejectRun?.(new Error("terminated on timeout"));
          },
        };
      },
    });

    const main = manager.startRun(session.id, { prompt: "Analyze NVDA", mode: "auto" });

    try {
      // 1. Valid citation + 1 typo ev_deadbeef -> filtered and persisted as agent_report
      mode = "typo_citation";
      const typoResult = await manager.runSpecialist({
        runId: main.runId,
        sessionId: session.id,
        agent: "equity",
        brief: "Check NVDA fundamentals",
        task: "Check NVDA fundamentals",
        evidenceIds: [seeded.evidenceId],
      });
      expect(typoResult.report).toContain(`[${seeded.evidenceId}]`);
      expect(typoResult.report).not.toContain("ev_deadbeef");
      expect(typoResult.report).toContain("> 注：已自动过滤未核验引用标记。");
      const savedTypo = repository.getEvidence(session.id, typoResult.evidenceId);
      expect(savedTypo?.kind).toBe("agent_report");

      // 2. Zero valid citations -> rejected
      mode = "zero_citation";
      await expect(
        manager.runSpecialist({
          runId: main.runId,
          sessionId: session.id,
          agent: "macro",
          brief: "Check macro",
          task: "Check macro",
          evidenceIds: [],
        }),
      ).rejects.toThrow("证据不足");

      // 3. Non-end_turn stopReason -> rejected
      mode = "non_end_turn";
      await expect(
        manager.runSpecialist({
          runId: main.runId,
          sessionId: session.id,
          agent: "quant",
          brief: "Check quant",
          task: "Check quant",
          evidenceIds: [],
        }),
      ).rejects.toThrow("报告未完成");

      // 4. Timeout with >=200-char streamed draft + valid citation -> salvaged and completed
      mode = "timeout_salvage";
      const salvagedResult = await manager.runSpecialist({
        runId: main.runId,
        sessionId: session.id,
        agent: "risk",
        brief: "Check NVDA risk",
        task: "Check NVDA risk",
        evidenceIds: [seeded.evidenceId],
      });
      expect(salvagedResult.report).toContain(
        "> ⚠️ 子专家达到运行时间上限，以下为已完成的阶段性分析要点。",
      );
      expect(salvagedResult.report).toContain(`[${seeded.evidenceId}]`);
      expect(salvagedResult.report).not.toContain("ev_deadbeef");
      expect(salvagedResult.report).not.toContain("thinking only");
      const savedSalvaged = repository.getEvidence(session.id, salvagedResult.evidenceId);
      expect(savedSalvaged?.kind).toBe("agent_report");
      expect(
        localEvents.some(
          (e) =>
            e.type === "specialist.status" &&
            e.agent === "risk" &&
            e.status === "completed" &&
            e.evidenceId === salvagedResult.evidenceId,
        ),
      ).toBe(true);

      // 5. Timeout with >=200-char streamed draft but 0 valid citations -> failed
      mode = "timeout_uncited";
      await expect(
        manager.runSpecialist({
          runId: main.runId,
          sessionId: session.id,
          agent: "equity",
          brief: "Uncited timeout",
          task: "Uncited timeout",
          evidenceIds: [],
        }),
      ).rejects.toThrow("超时");

      // 6. Timeout with empty output -> failed
      mode = "timeout_empty";
      await expect(
        manager.runSpecialist({
          runId: main.runId,
          sessionId: session.id,
          agent: "macro",
          brief: "Empty timeout",
          task: "Empty timeout",
          evidenceIds: [],
        }),
      ).rejects.toThrow("超时");
    } finally {
      finishMain({
        acpSessionId: "main-p6",
        stopReason: "end_turn",
        finalMessage: `# NVDA Summary [${seeded.evidenceId}]`,
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "main-p6" },
      });
      await main.done;
      await manager.shutdown();
    }
  });

  it("TC-CAL-04: injects UTC calendarContext matching injected now() into both main and specialist prompts", async () => {
    const frozenNow = "2026-12-24T16:30:00.000Z";
    const capturedPrompts: { main?: string; specialist?: string } = {};

    const session = repository.createSession({
      title: "Calendar Context Check",
      preferredAgent: "codex",
    });
    const seeded = repository.recordEvidence({
      sessionId: session.id,
      kind: "data",
      source: "yahoo:quote",
      title: "NVDA quote",
      asOf: frozenNow,
      summary: "NVDA $140",
      rawPayload: { symbol: "NVDA", price: 140 },
    });

    let resolveMain!: (res: AcpRunResult) => void;
    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      now: () => frozenNow,
      createRunner: (runnerOptions) => {
        const isSpecialist = Boolean(runnerOptions.extraEnv?.ANCHOR_SPECIALIST_ROLE);
        return {
          async run(prompt: string): Promise<AcpRunResult> {
            if (isSpecialist) {
              capturedPrompts.specialist = prompt;
              return {
                acpSessionId: "spec-cal",
                stopReason: "end_turn",
                finalMessage: `Specialist conclusion [${seeded.evidenceId}].`,
                stderr: "",
                initializeResponse: { protocolVersion: 1 },
                newSessionResponse: { sessionId: "spec-cal" },
              };
            }
            capturedPrompts.main = prompt;
            return new Promise<AcpRunResult>((resolve) => {
              resolveMain = resolve;
            });
          },
          async terminate(): Promise<void> {},
        };
      },
    });

    const handle = manager.startRun(session.id, {
      prompt: "Check UTC calendar injection",
      agentId: "codex",
      mode: "auto",
    });

    try {
      await manager.runSpecialist({
        runId: handle.runId,
        sessionId: session.id,
        agent: "macro",
        brief: "Check macro calendar",
        task: "Check macro calendar",
        evidenceIds: [seeded.evidenceId],
      });

      expect(capturedPrompts.main).toContain("## Session Calendar Context");
      expect(capturedPrompts.main).toContain("Calendar (UTC): today is 2026-12-24 (Thursday).");
      expect(capturedPrompts.main).toContain("2026-12-17 (Thursday)");

      expect(capturedPrompts.specialist).toContain("## Session Calendar Context");
      expect(capturedPrompts.specialist).toContain(
        "Calendar (UTC): today is 2026-12-24 (Thursday).",
      );
      expect(capturedPrompts.specialist).toContain("2026-12-17 (Thursday)");
    } finally {
      resolveMain({
        acpSessionId: "main-cal",
        stopReason: "end_turn",
        finalMessage: `# Done [${seeded.evidenceId}]`,
        stderr: "",
        initializeResponse: { protocolVersion: 1 },
        newSessionResponse: { sessionId: "main-cal" },
      });
      await handle.done;
      await manager.shutdown();
    }
  });

  it("handleClarificationAsked terminates hanging runner after grace window and emits question.asked only after activeRuns cleanup", async () => {
    const events: WorkbenchEvent[] = [];
    const session = repository.createSession({
      title: "Clarification Grace Terminate",
      preferredAgent: "codex",
    });

    let rejectRun!: (err: Error) => void;
    let terminated = false;
    let activeDuringQuestionAsked: boolean | undefined;
    let dbStatusDuringQuestionAsked: string | undefined;

    const manager = new RunManager({
      repository,
      mcpServer,
      agentProfiles: createMockProfiles(),
      onEvent: (event) => {
        events.push(event);
        if (event.type === "question.asked") {
          activeDuringQuestionAsked = manager.isRunning(session.id);
          dbStatusDuringQuestionAsked = repository.getSession(session.id)?.status;
        }
      },
      createRunner: () => ({
        async run(): Promise<AcpRunResult> {
          return new Promise<AcpRunResult>((_resolve, reject) => {
            rejectRun = reject;
          });
        },
        async terminate(): Promise<void> {
          terminated = true;
          rejectRun(new Error("terminated for clarification"));
        },
      }),
    });

    const handle = manager.startRun(session.id, {
      prompt: "Clarify me",
      agentId: "codex",
      mode: "auto",
    });

    const set = repository.createClarificationSet({
      sessionId: session.id,
      turnId: handle.turnId,
      questions: [
        {
          id: "q1",
          prompt: "Choose?",
          options: [
            { id: "a", label: "A", custom: false },
            { id: "b", label: "B", custom: false },
          ],
          allowCustom: false,
        },
      ],
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    });

    // Trigger clarification hook while runner is still hanging
    manager.handleClarificationAsked(set);
    // Immediately after sync hook: MCP run must NOT be unregistered yet and question.asked must NOT be emitted yet
    expect(events.some((e) => e.type === "question.asked")).toBe(false);

    const result = await handle.done;
    expect(terminated).toBe(true);
    expect(result.status).toBe("AWAITING_CLARIFICATION");
    expect(activeDuringQuestionAsked).toBe(false);
    expect(dbStatusDuringQuestionAsked).toBe("AWAITING_CLARIFICATION");
    expect(events.some((e) => e.type === "run.failed")).toBe(false);
    expect(events.some((e) => e.type === "question.asked")).toBe(true);
    expect(
      events.some((e) => e.type === "session.state" && e.status === "AWAITING_CLARIFICATION"),
    ).toBe(true);

    await manager.shutdown();
  });
});
