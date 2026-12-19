import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type AnchorBridgeInstance,
  CredentialsStore,
  detectAvailableAgents,
  startAnchorBridge,
} from "../apps/bridge/src/index.js";
import { buildOfflineReportHtml } from "../apps/web/src/utils/export-report.js";
import type { WorkbenchEvent } from "../packages/shared/src/index.js";

export type ProbeAgentId = "agy" | "codex";
export type ProbeSkillId = "company-snapshot" | "equity-full-analysis";

export interface ProbeCliOptions {
  agent: ProbeAgentId;
  ticker: string;
  skill: ProbeSkillId;
  timeoutMs: number;
  out?: string;
  help: boolean;
}

const DEFAULT_AGENT: ProbeAgentId = "agy";
const DEFAULT_TICKER = "AAPL";
const DEFAULT_SKILL: ProbeSkillId = "company-snapshot";
const DEFAULT_TIMEOUT_MS = 180_000;
const FALLBACK_SEC_USER_AGENT = "AnchorRealCliProbe anchor-probe@example.com";

const KEY_EVENT_TYPES = new Set<WorkbenchEvent["type"]>([
  "session.state",
  "tool.called",
  "tool.denied",
  "evidence.recorded",
  "run.completed",
  "run.failed",
]);

function printUsage(): void {
  process.stdout.write(
    [
      "Usage: pnpm tsx scripts/probe-real-cli.ts [options]",
      "",
      "Runs a real local ACP CLI research smoke probe through the full Anchor Bridge",
      "(isolated temp SQLite ledger, temp credentials, random loopback port, MCP + PermissionGate)",
      "and verifies TC-PROBE-01 / TC-PROBE-02 acceptance assertions.",
      "",
      "Options:",
      `  --agent <agy|codex>                                 ACP agent profile (default: ${DEFAULT_AGENT})`,
      `  --ticker <symbol>                                   Target equity ticker (default: ${DEFAULT_TICKER})`,
      `  --skill <company-snapshot|equity-full-analysis>     Skill SOP to run (default: ${DEFAULT_SKILL})`,
      `  --timeout-ms <ms>                                   Run timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})`,
      "  --out <path>                                        Optional output path for offline HTML report",
      "  -h, --help                                          Show this help message and exit",
      "",
      "Examples:",
      "  pnpm tsx scripts/probe-real-cli.ts --agent agy --ticker AAPL",
      "  pnpm tsx scripts/probe-real-cli.ts --agent codex --ticker AAPL --out /tmp/aapl-report.html",
      "",
    ].join("\n"),
  );
}

function parseAgent(raw: string): ProbeAgentId {
  if (raw === "agy" || raw === "codex") {
    return raw;
  }
  throw new Error(`Invalid --agent value "${raw}": expected "agy" or "codex"`);
}

function parseTicker(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed.length === 0) {
    throw new Error('Invalid --ticker value: expected a non-empty ticker symbol (e.g. "AAPL")');
  }
  return trimmed;
}

function parseSkill(raw: string): ProbeSkillId {
  if (raw === "company-snapshot" || raw === "equity-full-analysis") {
    return raw;
  }
  throw new Error(
    `Invalid --skill value "${raw}": expected "company-snapshot" or "equity-full-analysis"`,
  );
}

function parseTimeoutMs(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --timeout-ms value "${raw}": expected a positive integer`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --timeout-ms value "${raw}": expected a positive integer`);
  }
  return parsed;
}

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index];
  if (next === undefined || next.trim().length === 0) {
    throw new Error(`Missing value for ${flag}`);
  }
  return next;
}

export function parseProbeArgs(argv: readonly string[]): ProbeCliOptions {
  const options: ProbeCliOptions = {
    agent: DEFAULT_AGENT,
    ticker: DEFAULT_TICKER,
    skill: DEFAULT_SKILL,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg === "--agent") {
      i += 1;
      options.agent = parseAgent(readFlagValue(argv, i, "--agent"));
      continue;
    }
    if (arg.startsWith("--agent=")) {
      options.agent = parseAgent(arg.slice("--agent=".length));
      continue;
    }

    if (arg === "--ticker") {
      i += 1;
      options.ticker = parseTicker(readFlagValue(argv, i, "--ticker"));
      continue;
    }
    if (arg.startsWith("--ticker=")) {
      options.ticker = parseTicker(arg.slice("--ticker=".length));
      continue;
    }

    if (arg === "--skill") {
      i += 1;
      options.skill = parseSkill(readFlagValue(argv, i, "--skill"));
      continue;
    }
    if (arg.startsWith("--skill=")) {
      options.skill = parseSkill(arg.slice("--skill=".length));
      continue;
    }

    if (arg === "--timeout-ms") {
      i += 1;
      options.timeoutMs = parseTimeoutMs(readFlagValue(argv, i, "--timeout-ms"));
      continue;
    }
    if (arg.startsWith("--timeout-ms=")) {
      options.timeoutMs = parseTimeoutMs(arg.slice("--timeout-ms=".length));
      continue;
    }

    if (arg === "--out") {
      i += 1;
      options.out = readFlagValue(argv, i, "--out").trim();
      continue;
    }
    if (arg.startsWith("--out=")) {
      const value = arg.slice("--out=".length).trim();
      if (value.length === 0) {
        throw new Error("Missing value for --out");
      }
      options.out = value;
      continue;
    }

    throw new Error(`Unknown CLI argument: "${arg}"`);
  }

  return options;
}

function formatKeyEvent(event: WorkbenchEvent): string | null {
  if (!KEY_EVENT_TYPES.has(event.type)) {
    return null;
  }

  switch (event.type) {
    case "session.state":
      return `[EVENT #${event.seq}] session.state status=${event.status} agent=${event.agentId ?? "-"}${
        event.reason ? ` reason=${JSON.stringify(event.reason)}` : ""
      }`;
    case "tool.called":
      return `[EVENT #${event.seq}] tool.called tool=${event.toolName} status=${event.status ?? "-"}${
        event.evidenceId ? ` evidenceId=${event.evidenceId}` : ""
      }${event.durationMs !== undefined ? ` durationMs=${event.durationMs}` : ""}`;
    case "tool.denied":
      return `[EVENT #${event.seq}] tool.denied tool=${event.toolName} server=${
        event.serverName ?? "-"
      } reason=${JSON.stringify(event.reason)}`;
    case "evidence.recorded":
      return `[EVENT #${event.seq}] evidence.recorded id=${event.evidenceId} kind=${event.kind} source=${event.source} asOf=${event.asOf} title=${JSON.stringify(event.title)}`;
    case "run.completed":
      return `[EVENT #${event.seq}] run.completed reportId=${event.reportId ?? "-"} evidenceCount=${
        event.evidenceCount ?? "-"
      }`;
    case "run.failed":
      return `[EVENT #${event.seq}] run.failed errorCode=${event.errorCode} message=${JSON.stringify(
        event.message,
      )}${event.guidance ? ` guidance=${JSON.stringify(event.guidance)}` : ""}`;
    default:
      return null;
  }
}

function resolveProbeSecUserAgent(): string {
  const fromEnv = process.env.ANCHOR_SEC_USER_AGENT?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }

  try {
    const defaultStore = new CredentialsStore();
    const existing = defaultStore.getSecUserAgent()?.trim();
    if (existing && existing.length > 0) {
      return existing;
    }
  } catch {
    // Ignore malformed user-level credentials; fall back to probe User-Agent.
  }

  return FALLBACK_SEC_USER_AGENT;
}

function buildResearchPrompt(ticker: string, skill: ProbeSkillId): string {
  if (skill === "equity-full-analysis") {
    return `Produce a complete cited equity research analysis for ${ticker} using Anchor MCP financial data, SEC filings/facts, and quant tools.`;
  }
  return `Produce a concise cited company snapshot for ${ticker} using Anchor MCP financial data and quant tools.`;
}

function verifyOfflineHtml(html: string): string[] {
  const issues: string[] = [];
  if (!html.includes("<!DOCTYPE html>") || !html.includes("</html>")) {
    issues.push("HTML output is missing expected <!DOCTYPE html> ... </html> structure");
  }
  if (/127\.0\.0\.1/.test(html)) {
    issues.push('Offline HTML contains forbidden "127.0.0.1" reference');
  }
  if (/<script\b/i.test(html)) {
    issues.push("Offline HTML contains forbidden <script> tag");
  }
  if (/<link\b[^>]*href\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Offline HTML contains external <link> stylesheet dependency");
  }
  return issues;
}

async function runProbe(options: ProbeCliOptions): Promise<number> {
  const detectedAgents = detectAvailableAgents();
  const targetAgent = detectedAgents.find((item) => item.id === options.agent);
  if (!targetAgent) {
    console.error(`[PROBE-FAIL] Agent profile "${options.agent}" was not found.`);
    return 1;
  }
  if (!targetAgent.available) {
    console.error(
      `[PROBE-FAIL] Local CLI "${targetAgent.command}" for agent "${options.agent}" is not installed or not executable in PATH.`,
    );
    if (targetAgent.authenticatedHint) {
      console.error(`[PROBE-HINT] ${targetAgent.authenticatedHint}`);
    }
    return 1;
  }

  const tempDir = mkdtempSync(path.join(tmpdir(), "anchor-probe-cli-"));
  const dbPath = path.join(tempDir, "anchor.db");
  const credentialsPath = path.join(tempDir, "credentials.json");
  const htmlOutputPath = options.out
    ? path.resolve(options.out)
    : path.join(tempDir, `${options.ticker.toLowerCase()}-report.html`);

  let bridge: AnchorBridgeInstance | undefined;
  let activeSessionId: string | undefined;

  const onSignal = (signal: NodeJS.Signals) => {
    console.error(`\n[PROBE] Received ${signal}, cancelling active run and shutting down...`);
    if (bridge && activeSessionId) {
      void bridge.runManager.cancelRun(activeSessionId);
    }
  };

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    console.log(
      `[PROBE] Starting Anchor Bridge (agent=${options.agent}, ticker=${options.ticker}, skill=${options.skill}, timeoutMs=${options.timeoutMs})`,
    );
    console.log(`[PROBE] Temp directory: ${tempDir}`);

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      runTimeoutMs: options.timeoutMs,
    });

    const secUserAgent = resolveProbeSecUserAgent();
    bridge.credentialsStore.save({ secUserAgent });
    console.log(`[PROBE] Bridge listening on ${bridge.baseUrl} (port=${bridge.port})`);

    const originalBroadcast = bridge.server.broadcastEvent.bind(bridge.server);
    bridge.server.broadcastEvent = (event: WorkbenchEvent): void => {
      const line = formatKeyEvent(event);
      if (line !== null) {
        console.log(line);
      }
      originalBroadcast(event);
    };

    const session = bridge.repository.createSession({
      title: `${options.ticker} ${options.skill} probe`,
      ticker: options.ticker,
      preferredAgent: options.agent,
      status: "IDLE",
    });
    activeSessionId = session.id;
    console.log(`[PROBE] Created session ${session.id}`);

    const handle = bridge.runManager.startRun(session.id, {
      prompt: buildResearchPrompt(options.ticker, options.skill),
      agentId: options.agent,
      skillId: options.skill,
      runTimeoutMs: options.timeoutMs,
    });

    const runResult = await handle.done;

    const finalSession = bridge.repository.getSession(session.id);
    const evidenceRecords = bridge.repository.listEvidence(session.id);
    const snapshot = bridge.repository.getLatestReportSnapshot(session.id);

    const failures: string[] = [];

    // Assertion 1: Session status is COMPLETED
    if (runResult.status !== "COMPLETED" || finalSession?.status !== "COMPLETED") {
      failures.push(
        `Expected session status COMPLETED, got runResult.status=${runResult.status}, db.status=${
          finalSession?.status ?? "null"
        }${runResult.errorCode ? ` (errorCode=${runResult.errorCode})` : ""}${
          runResult.errorMessage ? `: ${runResult.errorMessage}` : ""
        }`,
      );
    } else {
      console.log("[PASS] 1. Session status is COMPLETED");
    }

    // Assertion 2: SQLite evidence_records count >= 2
    if (evidenceRecords.length < 2) {
      failures.push(
        `Expected SQLite evidence_records >= 2, got ${evidenceRecords.length} (${
          evidenceRecords.map((item) => item.evidenceId).join(", ") || "none"
        })`,
      );
    } else {
      console.log(
        `[PASS] 2. SQLite evidence_records count = ${evidenceRecords.length} (${evidenceRecords
          .map((item) => `${item.evidenceId}:${item.source}`)
          .join(", ")})`,
      );
    }

    // Assertion 3: Frozen ReportBundle exists and audit.missingCitations.length === 0
    if (snapshot === null) {
      failures.push("Expected frozen ReportBundle in report_snapshots, found none");
    } else if (snapshot.bundle.markdown.trim().length === 0) {
      failures.push("Frozen ReportBundle markdown body is empty");
    } else if (snapshot.bundle.audit.missingCitations.length > 0) {
      failures.push(
        `Expected audit.missingCitations.length === 0, got ${
          snapshot.bundle.audit.missingCitations.length
        }: [${snapshot.bundle.audit.missingCitations.join(", ")}]`,
      );
    } else {
      console.log(
        `[PASS] 3. Frozen ReportBundle exists (reportId=${snapshot.id}, validCitations=${snapshot.bundle.audit.validCitations.length}, missingCitations=0, unusedEvidence=${snapshot.bundle.audit.unusedEvidenceIds.length})`,
      );
    }

    // Assertion 4: Generate and write self-contained offline HTML (no 127.0.0.1 or external <script>)
    if (snapshot === null) {
      failures.push("Cannot generate offline HTML because no frozen ReportBundle was saved");
    } else {
      const html = buildOfflineReportHtml(snapshot.bundle, {
        title: snapshot.bundle.title ?? finalSession?.title ?? `${options.ticker} Research Report`,
        ticker: options.ticker,
        sessionId: session.id,
        agentId: options.agent,
        ...(snapshot.bundle.generatedAt !== undefined
          ? { generatedAt: snapshot.bundle.generatedAt }
          : {}),
      });

      const htmlIssues = verifyOfflineHtml(html);
      if (htmlIssues.length > 0) {
        failures.push(...htmlIssues);
      } else {
        mkdirSync(path.dirname(htmlOutputPath), { recursive: true });
        writeFileSync(htmlOutputPath, html, "utf8");
        const writtenSize = existsSync(htmlOutputPath)
          ? Buffer.byteLength(readFileSync(htmlOutputPath, "utf8"), "utf8")
          : 0;
        if (writtenSize === 0) {
          failures.push(`Failed to write non-empty offline HTML to ${htmlOutputPath}`);
        } else {
          console.log(
            `[PASS] 4. Offline HTML exported (${writtenSize} bytes, zero 127.0.0.1 or <script> tags) -> ${htmlOutputPath}`,
          );
        }
      }
    }

    if (failures.length > 0) {
      console.error("\n[PROBE-FAIL] Verification failed with the following diagnostics:");
      for (const failure of failures) {
        console.error(`  - ${failure}`);
      }
      return 1;
    }

    console.log("\n[PROBE-OK] All TC-PROBE assertions passed.");
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);

    if (bridge) {
      try {
        await bridge.close();
      } catch (closeError) {
        const message = closeError instanceof Error ? closeError.message : String(closeError);
        console.error(`[PROBE-WARN] Error while closing Anchor Bridge: ${message}`);
      }
    }

    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch (cleanupError) {
      const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      console.error(`[PROBE-WARN] Failed to remove temp directory ${tempDir}: ${message}`);
    }
  }
}

async function main(): Promise<void> {
  let options: ProbeCliOptions;
  try {
    options = parseProbeArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[PROBE-ERROR] ${message}\n`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    printUsage();
    process.exitCode = 0;
    return;
  }

  try {
    process.exitCode = await runProbe(options);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`[PROBE-ERROR] Unexpected failure: ${message}`);
    process.exitCode = 1;
  }
}

void main();
