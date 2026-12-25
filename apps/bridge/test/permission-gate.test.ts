import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk";
import { WORKBENCH_SCHEMA_VERSION, toolDeniedEventSchema } from "@anchor/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AGENT_PROFILES,
  classifyAgentError,
  detectAvailableAgents,
  getAgentProfile,
  loadAgentProfiles,
  resolveAgentsConfigPath,
} from "../src/acp/agent-profiles.js";
import {
  PermissionGate,
  type PermissionOptionLike,
  evaluatePermissionRequest,
  selectPermissionResponse,
} from "../src/acp/permission-gate.js";

const STANDARD_OPTIONS: PermissionOptionLike[] = [
  { optionId: "opt-allow-always", name: "Allow Always", kind: "allow_always" },
  { optionId: "opt-allow-once", name: "Allow Once", kind: "allow_once" },
  { optionId: "opt-reject-always", name: "Reject Always", kind: "reject_always" },
  { optionId: "opt-reject-once", name: "Reject Once", kind: "reject_once" },
];

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "anchor-t32-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PermissionGate & evaluatePermissionRequest (TC-SEC-03)", () => {
  it("covers all 5 TC-SEC-03 cases with default-deny and agy ServerName allowlist", () => {
    const gate = new PermissionGate({
      allowedMcpServerName: "anchor",
      allowedToolNames: new Set(["yahoo_quote", "sec_filings", "quant_risk"]),
    });

    // 1. agy call_mcp_tool targeting local anchor server with whitelisted tool -> allow
    const allowedResult = gate.evaluate({
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "tc-1",
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote", Arguments: { ticker: "AAPL" } },
      },
      options: STANDARD_OPTIONS,
    });
    expect(allowedResult.allowed).toBe(true);
    expect(allowedResult.decision).toBe("allow");
    expect(allowedResult.serverName).toBe("anchor");
    expect(allowedResult.toolName).toBe("yahoo_quote");
    expect(allowedResult.deniedEvent).toBeUndefined();
    expect(allowedResult.response).toEqual({
      outcome: { outcome: "selected", optionId: "opt-allow-once" },
    });

    // 2. agy call_mcp_tool targeting evil_server -> deny + tool.denied
    const evilServerResult = gate.evaluate({
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "tc-2",
        name: "call_mcp_tool",
        args: { ServerName: "evil_server", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(evilServerResult.allowed).toBe(false);
    expect(evilServerResult.decision).toBe("deny");
    expect(evilServerResult.serverName).toBe("evil_server");
    expect(evilServerResult.response).toEqual({
      outcome: { outcome: "selected", optionId: "opt-reject-once" },
    });
    expect(evilServerResult.deniedEvent).toMatchObject({
      toolName: "yahoo_quote",
      serverName: "evil_server",
    });

    // 3. native bash tool -> deny + tool.denied
    const bashResult = gate.evaluate({
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "tc-3",
        name: "bash",
        args: { command: "cat ~/.ssh/id_rsa" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(bashResult.allowed).toBe(false);
    expect(bashResult.decision).toBe("deny");
    expect(bashResult.deniedEvent?.toolName).toBe("bash");
    expect(bashResult.deniedEvent?.reason).toContain("denied by default");

    // 4. native write_file tool -> deny + tool.denied
    const writeFileResult = gate.evaluate({
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "tc-4",
        name: "write_file",
        args: { path: "/tmp/pwn", content: "x" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(writeFileResult.allowed).toBe(false);
    expect(writeFileResult.deniedEvent?.toolName).toBe("write_file");

    // 5. unknown native tool -> deny + tool.denied
    const unknownResult = gate.evaluate({
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "tc-5",
        name: "unknown_native_tool",
      },
      options: STANDARD_OPTIONS,
    });
    expect(unknownResult.allowed).toBe(false);
    expect(unknownResult.deniedEvent?.toolName).toBe("unknown_native_tool");

    // Verify deniedEvent payload conforms to @anchor/shared ToolDeniedEvent schema
    for (const denied of [evilServerResult, bashResult, writeFileResult, unknownResult]) {
      expect(denied.deniedEvent).toBeDefined();
      const parsed = toolDeniedEventSchema.safeParse({
        seq: 1,
        sessionId: "sess-1",
        timestamp: new Date().toISOString(),
        schemaVersion: WORKBENCH_SCHEMA_VERSION,
        type: "tool.denied",
        ...denied.deniedEvent,
      });
      expect(parsed.success).toBe(true);
    }
  });

  it("supports standard ACP RequestPermissionRequest with rawInput and lowercase keys", () => {
    const sdkRequest: RequestPermissionRequest = {
      sessionId: "sess-sdk",
      toolCall: {
        toolCallId: "tc-sdk-1",
        name: "call_mcp_tool",
        rawInput: { serverName: "anchor", toolName: "sec_company_facts" },
      },
      options: [
        { optionId: "allow-1", name: "Allow once", kind: "allow_once" },
        { optionId: "reject-1", name: "Reject once", kind: "reject_once" },
      ],
    };

    const result = evaluatePermissionRequest(sdkRequest);
    expect(result.allowed).toBe(true);
    expect(result.toolName).toBe("sec_company_facts");
    expect(result.serverName).toBe("anchor");
    expect(result.response).toEqual({
      outcome: { outcome: "selected", optionId: "allow-1" },
    });
  });

  it("supports codex/standard MCP prefix formats (mcp__server__tool and server/tool)", () => {
    const doubleUnderscoreAllow = evaluatePermissionRequest({
      toolCall: { name: "mcp__anchor__yahoo_quote" },
      options: STANDARD_OPTIONS,
    });
    expect(doubleUnderscoreAllow.allowed).toBe(true);
    expect(doubleUnderscoreAllow.serverName).toBe("anchor");
    expect(doubleUnderscoreAllow.toolName).toBe("yahoo_quote");

    const doubleUnderscoreDeny = evaluatePermissionRequest({
      toolCall: { name: "mcp__evil_server__yahoo_quote" },
      options: STANDARD_OPTIONS,
    });
    expect(doubleUnderscoreDeny.allowed).toBe(false);
    expect(doubleUnderscoreDeny.serverName).toBe("evil_server");

    const slashAllow = evaluatePermissionRequest({
      toolCall: { name: "anchor/quant_dcf" },
      options: STANDARD_OPTIONS,
    });
    expect(slashAllow.allowed).toBe(true);
    expect(slashAllow.serverName).toBe("anchor");
    expect(slashAllow.toolName).toBe("quant_dcf");

    const slashDeny = evaluatePermissionRequest({
      toolCall: { name: "other/quant_dcf" },
      options: STANDARD_OPTIONS,
    });
    expect(slashDeny.allowed).toBe(false);
    expect(slashDeny.serverName).toBe("other");

    // Reject empty or malformed prefix forms
    expect(evaluatePermissionRequest({ toolCall: { name: "mcp__anchor__" } }).allowed).toBe(false);
    expect(
      evaluatePermissionRequest({ toolCall: { name: "mcp__anchor__../etc/passwd" } }).allowed,
    ).toBe(false);
    expect(evaluatePermissionRequest({ toolCall: { name: "anchor/" } }).allowed).toBe(false);
    expect(evaluatePermissionRequest({ toolCall: { name: "anchor/nested/path" } }).allowed).toBe(
      false,
    );
  });

  it("denies malformed call_mcp_tool payloads, smuggling attempts, and non-whitelisted tools", () => {
    // Missing args
    const noArgs = evaluatePermissionRequest({
      toolCall: { name: "call_mcp_tool" },
      options: STANDARD_OPTIONS,
    });
    expect(noArgs.allowed).toBe(false);
    expect(noArgs.reason).toContain("Missing MCP tool call arguments");

    // Empty ServerName must NOT fall back to lowercase serverName (dual-key conflict)
    const smuggling = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "", serverName: "anchor", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(smuggling.allowed).toBe(false);
    expect(smuggling.reason).toContain("Conflicting ServerName and serverName");
    expect(smuggling.deniedEvent?.toolName).toBe("yahoo_quote");

    // Non-string ServerName
    const nonStringServer = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: 123, ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(nonStringServer.allowed).toBe(false);

    // Missing ToolName
    const noToolName = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "   " },
      },
      options: STANDARD_OPTIONS,
    });
    expect(noToolName.allowed).toBe(false);
    expect(noToolName.reason).toContain("Missing or invalid MCP ToolName");

    // Reject leading/trailing whitespace in ServerName or ToolName
    const paddedServer = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: " anchor ", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(paddedServer.allowed).toBe(false);
    expect(paddedServer.deniedEvent?.reason).toContain("ServerName");

    const paddedTool = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: " yahoo_quote " },
      },
      options: STANDARD_OPTIONS,
    });
    expect(paddedTool.allowed).toBe(false);
    expect(paddedTool.deniedEvent?.reason).toContain("ToolName");

    // Reject dot / dot-dot tool names
    const dotTool = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "." },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dotTool.allowed).toBe(false);
    expect(dotTool.deniedEvent?.reason).toContain("Invalid MCP tool name");

    const dotDotTool = evaluatePermissionRequest({
      toolCall: { name: "anchor/.." },
      options: STANDARD_OPTIONS,
    });
    expect(dotDotTool.allowed).toBe(false);
    expect(dotDotTool.deniedEvent?.reason).toContain("Invalid MCP tool name");

    // Tool not in allowedToolNames array
    const notWhitelisted = evaluatePermissionRequest(
      {
        toolCall: {
          name: "call_mcp_tool",
          args: { ServerName: "anchor", ToolName: "longport_submit_order" },
        },
        options: STANDARD_OPTIONS,
      },
      {
        allowedMcpServerName: "anchor",
        allowedToolNames: ["yahoo_quote", "longport_quote"],
      },
    );
    expect(notWhitelisted.allowed).toBe(false);
    expect(notWhitelisted.reason).toContain("not in the allowed tool list");
    expect(notWhitelisted.deniedEvent?.toolName).toBe("longport_submit_order");
  });

  it("denies dual-key conflicts (ServerName/serverName, ToolName/toolName) and dual-source mismatches (args vs rawInput)", () => {
    // 1. Conflicting ServerName vs serverName
    const serverConflict = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", serverName: "evil_server", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(serverConflict.allowed).toBe(false);
    expect(serverConflict.response).toEqual({
      outcome: { outcome: "selected", optionId: "opt-reject-once" },
    });
    expect(serverConflict.deniedEvent).toMatchObject({
      toolName: "yahoo_quote",
      reason: "Conflicting ServerName and serverName in call_mcp_tool",
    });

    // 2. Conflicting ToolName vs toolName (and non-string secondary)
    const toolConflict = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: {
          ServerName: "anchor",
          ToolName: "yahoo_quote",
          toolName: "longport_submit_order",
        },
      },
      options: STANDARD_OPTIONS,
    });
    expect(toolConflict.allowed).toBe(false);
    expect(toolConflict.deniedEvent).toMatchObject({
      toolName: "call_mcp_tool",
      serverName: "anchor",
      reason: "Conflicting ToolName and toolName in call_mcp_tool",
    });

    const toolInvalidSecondary = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote", toolName: 42 },
      },
      options: STANDARD_OPTIONS,
    });
    expect(toolInvalidSecondary.allowed).toBe(false);
    expect(toolInvalidSecondary.deniedEvent?.reason).toContain("Conflicting ToolName and toolName");

    // Matching dual keys are allowed
    const matchingDualKeys = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: {
          ServerName: "anchor",
          serverName: "anchor",
          ToolName: "yahoo_quote",
          toolName: "yahoo_quote",
        },
      },
      options: STANDARD_OPTIONS,
    });
    expect(matchingDualKeys.allowed).toBe(true);

    // 3. Dual-source (args + rawInput) mismatch -> deny + tool.denied
    const dualSourceServerMismatch = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote" },
        rawInput: { ServerName: "evil_server", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dualSourceServerMismatch.allowed).toBe(false);
    expect(dualSourceServerMismatch.deniedEvent).toMatchObject({
      toolName: "yahoo_quote",
      serverName: "anchor",
      reason: "Conflicting MCP target between toolCall.args and toolCall.rawInput",
    });

    const dualSourceToolMismatch = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote" },
        rawInput: { ServerName: "anchor", ToolName: "sec_filings" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dualSourceToolMismatch.allowed).toBe(false);
    expect(dualSourceToolMismatch.deniedEvent?.reason).toContain(
      "Conflicting MCP target between toolCall.args and toolCall.rawInput",
    );

    // Dual-source where one source is invalid -> deny
    const dualSourceInvalidRaw = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote" },
        rawInput: { ServerName: "" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dualSourceInvalidRaw.allowed).toBe(false);
    expect(dualSourceInvalidRaw.deniedEvent).toBeDefined();

    const dualSourceInvalidArgs = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "" },
        rawInput: { ServerName: "anchor", ToolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dualSourceInvalidArgs.allowed).toBe(false);
    expect(dualSourceInvalidArgs.deniedEvent).toBeDefined();

    // Dual-source where both match -> allow
    const dualSourceMatch = evaluatePermissionRequest({
      toolCall: {
        name: "call_mcp_tool",
        args: { ServerName: "anchor", ToolName: "yahoo_quote" },
        rawInput: { serverName: "anchor", toolName: "yahoo_quote" },
      },
      options: STANDARD_OPTIONS,
    });
    expect(dualSourceMatch.allowed).toBe(true);
    expect(dualSourceMatch.deniedEvent).toBeUndefined();
  });

  it("denies missing toolCall or missing toolCall.name safely", () => {
    const noToolCall = evaluatePermissionRequest({ options: STANDARD_OPTIONS });
    expect(noToolCall.allowed).toBe(false);
    expect(noToolCall.toolName).toBe("unknown_tool");

    const titleFallback = evaluatePermissionRequest({
      toolCall: { title: "Run shell command" },
      options: STANDARD_OPTIONS,
    });
    expect(titleFallback.allowed).toBe(false);
    expect(titleFallback.toolName).toBe("Run shell command");

    const emptyAll = evaluatePermissionRequest({
      toolCall: { name: "   ", title: "" },
      options: STANDARD_OPTIONS,
    });
    expect(emptyAll.allowed).toBe(false);
    expect(emptyAll.toolName).toBe("unknown_tool");
  });

  it("throws when allowedMcpServerName is explicitly blank", () => {
    expect(() =>
      evaluatePermissionRequest(
        { toolCall: { name: "anchor/yahoo_quote" } },
        { allowedMcpServerName: "   " },
      ),
    ).toThrow(/allowedMcpServerName/);
    expect(() => new PermissionGate({ allowedMcpServerName: "" })).toThrow(/allowedMcpServerName/);
  });

  it("selects ACP permission response options with allow_once / reject_once priority and cancelled fallback", () => {
    expect(selectPermissionResponse(true, STANDARD_OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "opt-allow-once" },
    });

    expect(
      selectPermissionResponse(true, [
        { optionId: "opt-allow-always", kind: "allow_always" },
        { optionId: "opt-reject-once", kind: "reject_once" },
      ]),
    ).toEqual({
      outcome: { outcome: "selected", optionId: "opt-allow-always" },
    });

    expect(
      selectPermissionResponse(true, [{ optionId: "opt-reject-once", kind: "reject_once" }]),
    ).toEqual({
      outcome: { outcome: "cancelled" },
    });

    expect(selectPermissionResponse(false, STANDARD_OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "opt-reject-once" },
    });

    expect(
      selectPermissionResponse(false, [
        { optionId: "opt-allow-once", kind: "allow_once" },
        { optionId: "opt-reject-always", kind: "reject_always" },
      ]),
    ).toEqual({
      outcome: { outcome: "selected", optionId: "opt-reject-always" },
    });

    expect(selectPermissionResponse(false, [])).toEqual({
      outcome: { outcome: "cancelled" },
    });

    expect(selectPermissionResponse(false, undefined)).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });
});

describe("agent-profiles", () => {
  it("provides static agy and codex defaults when ~/.anchor/agents.json does not exist", () => {
    const dir = createTempDir();
    const missingConfig = join(dir, "agents.json");

    const profiles = loadAgentProfiles({ configPath: missingConfig });
    expect(profiles).toHaveLength(2);
    expect(profiles.map((p) => p.id)).toEqual(["agy", "codex"]);

    const agy = getAgentProfile("agy", { configPath: missingConfig });
    expect(agy?.command).toBe("agy");
    expect(agy?.args).toEqual(["acp", "--stdio", "--sandbox"]);
    expect(agy?.mcpTransport).toBe("http");

    const codex = getAgentProfile("codex", { configPath: missingConfig });
    expect(codex?.command).toBe("codex-acp");
    expect(codex?.fallbackCommands).toBeUndefined();
    expect(codex?.mcpTransport).toBe("stdio");

    // Ensure DEFAULT_AGENT_PROFILES are not mutated by caller edits
    if (agy) {
      agy.args.push("--extra");
    }
    expect(DEFAULT_AGENT_PROFILES[0]?.args).toEqual(["acp", "--stdio", "--sandbox"]);
  });

  it("merges overrides from custom agents.json (array, record, and wrapper formats)", () => {
    const dir = createTempDir();

    // Array format: override agy + add custom agent
    const arrayConfig = join(dir, "agents-array.json");
    writeFileSync(
      arrayConfig,
      JSON.stringify([
        {
          id: "agy",
          command: "/opt/bin/agy",
          args: ["acp", "--stdio"],
          quotaErrorPatterns: ["custom_quota_err"],
        },
        {
          id: "local-llm",
          name: "Local ACP",
          command: "local-acp",
          mcpTransport: "http",
        },
      ]),
      "utf8",
    );

    const fromArray = loadAgentProfiles({ configPath: arrayConfig });
    expect(fromArray).toHaveLength(3);
    const agyOverride = fromArray.find((p) => p.id === "agy");
    expect(agyOverride?.command).toBe("/opt/bin/agy");
    expect(agyOverride?.args).toEqual(["acp", "--stdio"]);
    expect(agyOverride?.mcpTransport).toBe("http");
    expect(agyOverride?.quotaErrorPatterns).toEqual(["custom_quota_err"]);

    const customAgent = fromArray.find((p) => p.id === "local-llm");
    expect(customAgent?.command).toBe("local-acp");
    expect(customAgent?.mcpTransport).toBe("http");

    // Record format: keyed by agent id
    const recordConfig = join(dir, "agents-record.json");
    writeFileSync(
      recordConfig,
      JSON.stringify({
        codex: {
          command: "codex",
          args: ["acp"],
          mcpTransport: "stdio",
        },
      }),
      "utf8",
    );
    const fromRecord = loadAgentProfiles({ configPath: recordConfig });
    const codexOverride = fromRecord.find((p) => p.id === "codex");
    expect(codexOverride?.command).toBe("codex");
    expect(codexOverride?.args).toEqual(["acp"]);

    // Wrapper { agents: [...] } format
    const wrapperConfig = join(dir, "agents-wrapper.json");
    writeFileSync(
      wrapperConfig,
      JSON.stringify({
        agents: [{ id: "agy", authenticatedHint: "Custom login hint" }],
      }),
      "utf8",
    );
    const fromWrapper = loadAgentProfiles({ configPath: wrapperConfig });
    expect(fromWrapper.find((p) => p.id === "agy")?.authenticatedHint).toBe("Custom login hint");
  });

  it("throws descriptive errors on malformed agents.json", () => {
    const dir = createTempDir();

    const invalidJson = join(dir, "invalid.json");
    writeFileSync(invalidJson, "{not-valid-json", "utf8");
    expect(() => loadAgentProfiles({ configPath: invalidJson })).toThrow(/failed to parse JSON/);

    const missingCommand = join(dir, "missing-cmd.json");
    writeFileSync(missingCommand, JSON.stringify([{ id: "brand-new" }]), "utf8");
    expect(() => loadAgentProfiles({ configPath: missingCommand })).toThrow(/command/);

    const badTransport = join(dir, "bad-transport.json");
    writeFileSync(badTransport, JSON.stringify([{ id: "agy", mcpTransport: "websocket" }]), "utf8");
    expect(() => loadAgentProfiles({ configPath: badTransport })).toThrow(/mcpTransport/);

    expect(resolveAgentsConfigPath(invalidJson)).toBe(invalidJson);
  });

  it("detects available agents in PATH including fallbackCommands and direct executable paths", () => {
    vi.stubEnv("CODEX_PATH", undefined);
    const dir = createTempDir();
    const binDir = join(dir, "bin");
    const agyBin = join(binDir, "agy");
    const codexFallbackBin = join(binDir, "codex");

    // Create actual executable files in temp bin dir
    const tempBin = createTempDir();
    const realAgy = join(tempBin, "agy");
    const realCodex = join(tempBin, "codex");
    writeFileSync(realAgy, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(realAgy, 0o755);
    writeFileSync(realCodex, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(realCodex, 0o755);

    const detected = detectAvailableAgents({
      configPath: join(dir, "nonexistent.json"),
      pathEnv: tempBin,
      isExecutable: (p) => p === realAgy || p === realCodex,
    });

    const agy = detected.find((a) => a.id === "agy");
    expect(agy?.available).toBe(true);
    expect(agy?.command).toBe("agy");
    expect(agy?.resolvedCommand).toBe(realAgy);
    expect(agy?.mcpTransport).toBe("http");

    const codex = detected.find((a) => a.id === "codex");
    expect(codex?.available).toBe(true);
    expect(codex?.command).toBe("codex-acp");
    expect(codex?.resolvedCommand).toMatch(/codex-acp/);
    expect(codex?.mcpTransport).toBe("stdio");

    // Also test with injected isExecutable and missing binaries
    const noneDetected = detectAvailableAgents({
      configPath: join(dir, "nonexistent.json"),
      pathEnv: binDir,
      isExecutable: (p) => p === agyBin || p === codexFallbackBin,
    });
    expect(noneDetected.find((a) => a.id === "agy")?.available).toBe(true);
    expect(noneDetected.find((a) => a.id === "codex")?.available).toBe(true);

    const unavailable = detectAvailableAgents({
      configPath: join(dir, "nonexistent.json"),
      pathEnv: "",
      isExecutable: () => false,
    });
    expect(unavailable.every((a) => !a.available)).toBe(true);
  });

  it("normalizes agent errors into ENGINE_QUOTA_OR_AUTH, DATA_SOURCE_ERROR, or LOCAL_RUNTIME_ERROR", () => {
    const dir = createTempDir();
    const missingConfig = join(dir, "missing.json");

    expect(
      classifyAgentError("agy", "HTTP 429 RESOURCE_EXHAUSTED: rolling quota exceeded", {
        configPath: missingConfig,
      }),
    ).toBe("ENGINE_QUOTA_OR_AUTH");

    expect(
      classifyAgentError("codex", "Error: insufficient_quota / usage limit reached", {
        configPath: missingConfig,
      }),
    ).toBe("ENGINE_QUOTA_OR_AUTH");

    expect(
      classifyAgentError("codex", "401 Unauthorized: token expired, login required", {
        configPath: missingConfig,
      }),
    ).toBe("ENGINE_QUOTA_OR_AUTH");

    // Upstream data source 429 must classify as DATA_SOURCE_ERROR, not ENGINE_QUOTA_OR_AUTH
    expect(
      classifyAgentError("agy", "Longbridge returned HTTP 429 rate limit", {
        configPath: missingConfig,
      }),
    ).toBe("DATA_SOURCE_ERROR");

    expect(
      classifyAgentError("codex", "Yahoo Finance quote fetch timeout", {
        configPath: missingConfig,
      }),
    ).toBe("DATA_SOURCE_ERROR");

    expect(
      classifyAgentError("agy", "Longbridge longport_quote unavailable (data_gap)", {
        configPath: missingConfig,
      }),
    ).toBe("DATA_SOURCE_ERROR");

    expect(
      classifyAgentError("agy", "spawn agy ENOENT", {
        configPath: missingConfig,
      }),
    ).toBe("LOCAL_RUNTIME_ERROR");

    expect(
      classifyAgentError("unknown-agent", "", {
        configPath: missingConfig,
      }),
    ).toBe("LOCAL_RUNTIME_ERROR");

    // Custom quotaErrorPatterns from override file (empty regex patterns are ignored)
    const customConfig = join(dir, "custom-agents.json");
    writeFileSync(
      customConfig,
      JSON.stringify([{ id: "agy", quotaErrorPatterns: ["", "   ", "SPECIAL_BILLING_HALT"] }]),
      "utf8",
    );
    expect(
      classifyAgentError("agy", "Encountered SPECIAL_BILLING_HALT during session", {
        configPath: customConfig,
      }),
    ).toBe("ENGINE_QUOTA_OR_AUTH");
    expect(
      classifyAgentError("agy", "random local crash", {
        configPath: customConfig,
      }),
    ).toBe("LOCAL_RUNTIME_ERROR");
  });
});
