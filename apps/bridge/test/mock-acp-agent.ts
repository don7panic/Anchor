import { spawn } from "node:child_process";
import { appendFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import {
  type InitializeRequest,
  type McpServer,
  type NewSessionRequest,
  PROTOCOL_VERSION,
  RequestError,
  type RequestPermissionResponse,
  agent as createAcpAgent,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface MockAcpCapture {
  pid: number;
  cwd: string;
  cwdMode: number;
  cwdEntriesAtStart: string[];
  envKeys: string[];
  initializeParams?: InitializeRequest;
  newSessionParams?: NewSessionRequest;
  promptText?: string;
  permissionResponses: RequestPermissionResponse[];
  mcpToolResults: Array<{
    toolName: string;
    evidenceId?: string;
    isError?: boolean;
    text: string;
  }>;
  listedToolNames?: string[];
  grandchildPid?: number;
}

const EVIDENCE_ID_RE = /\bev_[0-9a-f]{8}\b/g;

function getCapturePath(): string | undefined {
  if (process.env.ANCHOR_SPECIALIST_ROLE) {
    return undefined;
  }
  const path = process.env.MOCK_ACP_CAPTURE_PATH;
  return path && path.length > 0 ? path : undefined;
}

function flushCapture(capture: MockAcpCapture): void {
  const path = getCapturePath();
  if (path !== undefined) {
    writeFileSync(path, JSON.stringify(capture, null, 2), "utf8");
  }
}

function extractTextFromPrompt(
  prompt: ReadonlyArray<{ type: string; text?: string | undefined }>,
): string {
  return prompt
    .filter(
      (block): block is { type: "text"; text: string } =>
        block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function extractEvidenceIds(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(EVIDENCE_ID_RE)) {
    seen.add(match[0]);
  }
  return Array.from(seen);
}

async function connectMcpClient(serverConfig: McpServer): Promise<McpClient> {
  const client = new McpClient({ name: "mock-acp-agent-mcp-client", version: "0.1.0" });

  if ("type" in serverConfig && serverConfig.type === "http") {
    const transport = new StreamableHTTPClientTransport(new URL(serverConfig.url));
    await client.connect(transport);
    return client;
  }

  if ("command" in serverConfig) {
    const childEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        childEnv[key] = value;
      }
    }
    for (const entry of serverConfig.env) {
      childEnv[entry.name] = entry.value;
    }
    const transport = new StdioClientTransport({
      command: serverConfig.command,
      args: [...serverConfig.args],
      env: childEnv,
    });
    await client.connect(transport);
    return client;
  }

  throw new Error("Unsupported MCP server transport in mock-acp-agent");
}

async function callMcpTool(
  mcpClient: McpClient,
  toolName: string,
  args: Record<string, unknown>,
  capture: MockAcpCapture,
): Promise<{ evidenceId?: string; isError: boolean; text: string }> {
  const result = await mcpClient.callTool({ name: toolName, arguments: args });
  const contentBlocks = Array.isArray(result.content) ? result.content : [];
  const text = contentBlocks
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        block.type === "text" &&
        "text" in block &&
        typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");

  const ids = extractEvidenceIds(text);
  const evidenceId = ids[0];
  const isError = result.isError === true;

  capture.mcpToolResults.push({
    toolName,
    ...(evidenceId !== undefined ? { evidenceId } : {}),
    isError,
    text,
  });
  flushCapture(capture);

  return {
    ...(evidenceId !== undefined ? { evidenceId } : {}),
    isError,
    text,
  };
}

function main(): void {
  const scenario = process.env.MOCK_ACP_SCENARIO ?? "complete";
  if (
    process.env.MOCK_EXPECT_CUSTOM_CODEX_PATH &&
    process.env.CODEX_PATH !== "custom-adapter-owned-value"
  ) {
    throw new Error("custom adapter CODEX_PATH was overwritten");
  }
  const cwd = process.cwd();
  const cwdMode = statSync(cwd).mode & 0o777;
  const cwdEntriesAtStart = readdirSync(cwd);

  const capture: MockAcpCapture = {
    pid: process.pid,
    cwd,
    cwdMode,
    cwdEntriesAtStart,
    envKeys: Object.keys(process.env).sort(),
    permissionResponses: [],
    mcpToolResults: [],
  };
  flushCapture(capture);

  let configuredMcpServers: McpServer[] = [];

  const acpAgent = createAcpAgent({ name: "mock-acp-agent" })
    .onRequest("initialize", ({ params }) => {
      capture.initializeParams = params;
      flushCapture(capture);
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          mcpCapabilities: {
            http: true,
            sse: false,
          },
        },
        agentInfo: {
          name: "mock-acp-agent",
          version: "0.1.0",
        },
      };
    })
    .onRequest("session/new", ({ params }) => {
      capture.newSessionParams = params;
      configuredMcpServers = [...params.mcpServers];
      flushCapture(capture);
      return {
        sessionId: `mock-acp-session-${process.pid}`,
      };
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      const promptText = extractTextFromPrompt(params.prompt);
      capture.promptText = promptText;
      flushCapture(capture);

      const sessionId = params.sessionId;
      const mcpServerConfig = configuredMcpServers[0];

      if (scenario === "hang") {
        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Waiting indefinitely to simulate timeout..." },
          },
        });
        await new Promise<void>(() => {
          // Intentionally never resolves; terminated by RunManager timeout or cancel.
        });
        return { stopReason: "end_turn" as const };
      }

      if (scenario === "spawn_grandchild_and_hang") {
        // Spawn a grandchild in the SAME process group (detached: false) that ignores SIGTERM
        // so SIGKILL after grace period is required to reap the entire process group.
        const grandchild = spawn(
          process.execPath,
          ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 10000);'],
          {
            detached: false,
            stdio: "ignore",
          },
        );
        if (grandchild.pid !== undefined) {
          capture.grandchildPid = grandchild.pid;
          const pidPath = process.env.MOCK_ACP_GRANDCHILD_PID_PATH;
          if (pidPath && pidPath.length > 0) {
            writeFileSync(
              pidPath,
              JSON.stringify({ parentPid: process.pid, grandchildPid: grandchild.pid }),
              "utf8",
            );
          }
          flushCapture(capture);
        }

        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Grandchild spawned and ready." },
          },
        });

        await new Promise<void>(() => {
          // Intentionally never resolves; terminated by cancelRun or timeout.
        });
        return { stopReason: "end_turn" as const };
      }

      if (scenario === "data_source_error") {
        process.stderr.write("DATA_SOURCE_ERROR: yahoo_quote upstream unavailable\n");
        throw RequestError.internalError("DATA_SOURCE_ERROR: yahoo_quote upstream unavailable");
      }

      if (scenario === "runtime_error") {
        process.stderr.write("fatal internal runtime crash\n");
        throw RequestError.internalError("fatal internal runtime crash");
      }

      if (scenario === "resume_complete") {
        const priorIds = Array.from(
          new Set(
            Array.from(promptText.matchAll(/^- \[(ev_[0-9a-f]{8})\]/gm), (m) => m[1] as string),
          ),
        );
        const citations = priorIds.map((id) => `[${id}]`).join(" ");
        const report = `# Resumed Research Report\n\nSynthesized from prior evidence ${citations}.`;

        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: {
              type: "text",
              text: `Resuming with ${priorIds.length} prior evidence records.`,
            },
          },
        });
        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `<anchor-final>${report}</anchor-final>` },
          },
        });
        return { stopReason: "end_turn" as const };
      }

      if (mcpServerConfig === undefined) {
        throw RequestError.internalError("No MCP server configured in session/new");
      }

      const mcpClient = await connectMcpClient(mcpServerConfig);

      try {
        const specialistRole = process.env.ANCHOR_SPECIALIST_ROLE;
        if (specialistRole && specialistRole.length > 0) {
          const specialistScenario =
            process.env.MOCK_ACP_SPECIALIST_SCENARIO ?? "specialist_complete";

          if (specialistScenario === "specialist_hang") {
            let grandchildPid: number | undefined;
            if (process.env.MOCK_ACP_SPECIALIST_SPAWN_GRANDCHILD === "1") {
              const grandchild = spawn(
                process.execPath,
                ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 10000);'],
                {
                  detached: false,
                  stdio: "ignore",
                },
              );
              grandchildPid = grandchild.pid;
            }
            const pidsPath = process.env.MOCK_ACP_SPECIALIST_PIDS_PATH;
            if (pidsPath && pidsPath.length > 0) {
              appendFileSync(
                pidsPath,
                `${JSON.stringify({
                  role: specialistRole,
                  subRunId: process.env.ANCHOR_SUB_RUN_ID ?? "",
                  pid: process.pid,
                  cwd,
                  cwdMode,
                  ...(grandchildPid !== undefined ? { grandchildPid } : {}),
                })}\n`,
                "utf8",
              );
            }
            await new Promise<void>(() => {
              // Intentionally never resolves; terminated by cascading cancelRun.
            });
            return { stopReason: "end_turn" as const };
          }

          if (specialistScenario === "specialist_fail") {
            throw RequestError.internalError(`Specialist ${specialistRole} simulated failure`);
          }

          if (specialistScenario === "specialist_exceed_tool_calls") {
            const totalCalls = Number(process.env.MOCK_ACP_SPECIALIST_TOOL_CALL_COUNT ?? "4");
            for (let i = 1; i <= totalCalls; i++) {
              const res = await callMcpTool(
                mcpClient,
                "yahoo_quote",
                { ticker: `SP${i}` },
                capture,
              );
              if (res.isError && res.text.includes("Tool call limit exceeded")) {
                await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
                break;
              }
            }
            return { stopReason: "end_turn" as const };
          }

          const delayMs = Number(process.env.MOCK_ACP_SPECIALIST_DELAY_MS ?? "0");
          if (delayMs > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
          }

          const listed = await mcpClient.listTools();
          const hasRunAgent = listed.tools.some((t) => t.name === "run_agent");
          if (hasRunAgent) {
            throw RequestError.internalError(
              "Security invariant violated: run_agent exposed to specialist",
            );
          }

          const tickerByRole: Record<string, string> = {
            equity: "AAPL",
            macro: "SPY",
            quant: "QQQ",
            risk: "TLT",
          };
          const ticker = tickerByRole[specialistRole] ?? "AAPL";
          const quote = await callMcpTool(mcpClient, "yahoo_quote", { ticker }, capture);
          const attachedIds = Array.from(
            new Set(
              Array.from(promptText.matchAll(/^- \[(ev_[0-9a-f]{8})\]/gm), (m) => m[1] as string),
            ),
          );
          const allCitations = [...(quote.evidenceId ? [quote.evidenceId] : []), ...attachedIds]
            .map((id) => `[${id}]`)
            .join(" ");

          const specialistReport = `# ${specialistRole.toUpperCase()} Specialist Findings\n\nAnalyzed ${ticker} with verified evidence ${allCitations}.`;
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `<anchor-final>${specialistReport}</anchor-final>` },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "delegate_concurrent") {
          const roles = ["equity", "macro", "quant", "risk"] as const;
          const count = Math.max(
            1,
            Math.min(roles.length, Number(process.env.MOCK_ACP_DELEGATE_COUNT ?? "4")),
          );
          const selectedRoles = roles.slice(0, count);
          const longBriefSuffix =
            " Detailed cross-check of financial metrics and disclosures.".repeat(6);

          const results = await Promise.all(
            selectedRoles.map((agent, idx) =>
              callMcpTool(
                mcpClient,
                "run_agent",
                {
                  agent,
                  brief:
                    idx === 0
                      ? `Analyze ${agent} fundamentals for AAPL.${longBriefSuffix}`
                      : `Analyze ${agent} perspective for AAPL.`,
                },
                capture,
              ),
            ),
          );

          const citations = results
            .map((r) => r.evidenceId)
            .filter((id): id is string => id !== undefined)
            .map((id) => `[${id}]`)
            .join(" ");

          const quote = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);
          const report = `# Multi-Specialist AAPL Report\n\nSynthesized findings from ${results.length} specialists ${citations} ${quote.evidenceId ? `[${quote.evidenceId}]` : ""}.`;
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `<anchor-final>${report}</anchor-final>` },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "delegate_and_wait") {
          const roles = ["equity", "macro", "quant"] as const;
          await Promise.all(
            roles.map((agent) =>
              callMcpTool(
                mcpClient,
                "run_agent",
                {
                  agent,
                  brief: `Run hanging ${agent} task for cancellation test.`,
                },
                capture,
              ),
            ),
          );
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "plan_mode") {
          const listed = await mcpClient.listTools();
          capture.listedToolNames = listed.tools.map((t) => t.name);
          flushCapture(capture);

          if (process.env.MOCK_ACP_TRY_FORBIDDEN_DELEGATION === "1") {
            await callMcpTool(
              mcpClient,
              "run_agent",
              { agent: "equity", brief: "Should be rejected in Plan mode" },
              capture,
            );
          }

          const planReport = [
            "# AAPL Research Plan",
            "",
            "1. Scope: AAPL valuation and 1Y risk profile.",
            "2. Planned Specialists: `equity`, `quant`, `risk`.",
            "3. Awaiting user confirmation to execute in Auto mode.",
          ].join("\n");
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `<anchor-final>${planReport}</anchor-final>` },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "portfolio_overview") {
          const short = await callMcpTool(
            mcpClient,
            "yahoo_price_history",
            { ticker: "AAPL", range: "1mo", interval: "1d" },
            capture,
          );
          const long = await callMcpTool(
            mcpClient,
            "yahoo_price_history",
            { ticker: "AAPL", range: "1y", interval: "1d" },
            capture,
          );
          const us = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);
          const hk = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "0700.HK" }, capture);
          const hkHistory = await callMcpTool(
            mcpClient,
            "yahoo_price_history",
            { ticker: "0700.HK", range: "1y", interval: "1d" },
            capture,
          );
          const msft = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "MSFT" }, capture);
          const aaplRisk = await callMcpTool(
            mcpClient,
            "quant_risk",
            {
              label: "AAPL",
              dates: { ref: long.evidenceId, path: "dates" },
              closes: { ref: long.evidenceId, path: "closes" },
            },
            capture,
          );
          const riskEnvelope = JSON.parse(aaplRisk.text) as {
            asOf: string;
            data: { volatility_pct: number };
          };
          const ids = [short, long, us, hk, hkHistory, msft, aaplRisk].map(
            (item) => item.evidenceId,
          );
          const report = `# 跨市场组合研报\n\n${ids.map((id) => `[${id}]`).join(" ")}`;
          const overview = JSON.stringify({
            version: 1,
            verdict: {
              summary: "组合持仓需要独立评估",
              evidenceIds: ids.slice(0, 5),
              rating: "neutral",
            },
            analyses: [
              {
                dimension: "fundamentals",
                summary: "跨标的估值与风险统计期间",
                evidenceIds: ids.slice(2),
                metrics: [
                  {
                    label: "price",
                    value: 228.9715,
                    unit: "USD",
                    asOf: "2026-12-19T12:00:00.000Z",
                    evidenceId: us.evidenceId,
                  },
                  {
                    label: "price",
                    value: 405.1234,
                    unit: "HKD",
                    asOf: "2026-12-19T12:00:00.000Z",
                    evidenceId: hk.evidenceId,
                  },
                  {
                    label: "trailingPE",
                    value: 32.1,
                    unit: "x",
                    asOf: "2026-12-19T12:00:00.000Z",
                    evidenceId: msft.evidenceId,
                  },
                  {
                    label: "volatility_pct",
                    value: riskEnvelope.data.volatility_pct,
                    unit: "%",
                    asOf: riskEnvelope.asOf,
                    evidenceId: aaplRisk.evidenceId,
                  },
                ],
              },
            ],
          });
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `<anchor-final>${report}</anchor-final><anchor-overview>${overview}</anchor-overview>`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "market_overview" || scenario === "research_overview_full") {
          const history = await callMcpTool(
            mcpClient,
            "yahoo_price_history",
            { ticker: "AAPL", range: "1y", interval: "1d" },
            capture,
          );
          const full = scenario === "research_overview_full";
          const quote = full
            ? await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture)
            : null;
          const risk = full
            ? await callMcpTool(
                mcpClient,
                "quant_risk",
                {
                  label: "AAPL",
                  dates: { ref: history.evidenceId, path: "dates" },
                  closes: { ref: history.evidenceId, path: "closes" },
                },
                capture,
              )
            : null;
          const unconfirmedRisk = full
            ? await callMcpTool(
                mcpClient,
                "quant_risk",
                {
                  label: "Scenario",
                  dates: { ref: history.evidenceId, path: "dates[-4:]" },
                  closes: [100, 90, 85, 95],
                },
                capture,
              )
            : null;
          const historyRef = [history.evidenceId];
          const quoteRef = quote ? [quote.evidenceId] : historyRef;
          const report = full
            ? `# AAPL 综合研报\n\n估值与历史走势 ${[quote?.evidenceId, history.evidenceId, risk?.evidenceId, unconfirmedRisk?.evidenceId].map((id) => `[${id}]`).join(" ")}`
            : `# AAPL 历史行情\n真实冻结来源 [${history.evidenceId}]`;
          const overview = JSON.stringify({
            version: 1,
            verdict: full
              ? {
                  rating: "hold",
                  summary: "估值仍需消化，保持观察并控制组合暴露。",
                  evidenceIds: quoteRef,
                  positionPct: 5,
                  confidence: 72,
                  theses: [
                    { text: "历史收盘价支持趋势观察", evidenceIds: historyRef },
                    { text: "当前估值需要持续跟踪", evidenceIds: quoteRef },
                  ],
                  risks: [{ text: "估值倍数回落可能压缩回报", evidenceIds: quoteRef }],
                  thesisKillers: [{ text: "估值假设发生重大变化", evidenceIds: quoteRef }],
                }
              : { rating: "neutral", summary: "历史行情", evidenceIds: historyRef },
            ...(full
              ? {
                  debate: {
                    bullCase: [{ text: "历史价格趋势提供看多依据。", evidenceIds: historyRef }],
                    bearCase: [{ text: "当前估值存在回落风险。", evidenceIds: quoteRef }],
                    contentionPoints: [
                      { text: "增长预期能否消化当前估值？", evidenceIds: quoteRef },
                    ],
                    synthesis: { text: "等待估值与趋势进一步验证。", evidenceIds: quoteRef },
                  },
                  riskExecution: {
                    scenarios: [
                      {
                        profile: "aggressive",
                        positionPct: 10,
                        stopPrice: 200,
                        stopPriceCurrency: "USD",
                        drawdownPct: 15,
                        assumptions: "趋势延续并容忍较大波动。",
                        evidenceIds: historyRef,
                      },
                      {
                        profile: "balanced",
                        positionPct: 5,
                        stopPrice: 210,
                        stopPriceCurrency: "USD",
                        drawdownPct: 8,
                        assumptions: "估值维持稳定。",
                        evidenceIds: quoteRef,
                      },
                      {
                        profile: "conservative",
                        positionPct: 0,
                        assumptions: "等待更明确的估值信号。",
                        evidenceIds: quoteRef,
                      },
                    ],
                    rules: [
                      { text: "收盘价<MA20 时减仓，收盘价>MA20 时复核。", evidenceIds: quoteRef },
                    ],
                    riskMetricRefs: [risk?.evidenceId, unconfirmedRisk?.evidenceId],
                  },
                  analyses: [
                    {
                      dimension: "fundamentals",
                      stance: "neutral",
                      summary: "当前市盈率与报价提供估值观察依据。",
                      evidenceIds: quoteRef,
                      metrics: [
                        {
                          label: "trailingPE",
                          value: 28.4,
                          unit: "x",
                          asOf: "2026-12-19T12:00:00.000Z",
                          evidenceId: quote?.evidenceId,
                        },
                      ],
                    },
                    {
                      dimension: "technical",
                      stance: "bullish",
                      summary: "历史收盘价呈现上行趋势，仍需关注未来变化。",
                      evidenceIds: historyRef,
                    },
                  ],
                }
              : {}),
          });
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `<anchor-final>${report}</anchor-final><anchor-overview>${overview}</anchor-overview>`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (["multi_turn_echo", "invalid_overview", "metadata_only_citation"].includes(scenario)) {
          const priorIds = Array.from(
            new Set(
              Array.from(promptText.matchAll(/^- \[(ev_[0-9a-f]{8})\]/gm), (m) => m[1] as string),
            ),
          );
          const hasPriorTurns = promptText.includes("## Prior Conversation Context");
          const citations = (scenario === "metadata_only_citation" ? [] : priorIds)
            .map((id) => `[${id}]`)
            .join(" ");
          const report = `# Follow-Up Synthesis\n\nPrior context loaded: ${String(hasPriorTurns)}. Reused evidence ${citations}.`;
          const overview = JSON.stringify({
            version: 1,
            verdict: {
              rating: "neutral",
              summary: "Reused evidence",
              evidenceIds: scenario === "invalid_overview" ? ["ev_deadbeef"] : priorIds,
            },
          });
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `<anchor-final>${report}</anchor-final><anchor-overview>${overview}</anchor-overview>`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "permission_check") {
          const allowResp = await client.request("session/request_permission", {
            sessionId,
            toolCall: {
              toolCallId: "perm-allow-1",
              title: "call_mcp_tool",
              name: "call_mcp_tool",
              rawInput: { ServerName: "anchor", ToolName: "yahoo_quote" },
            },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
            ],
          });
          capture.permissionResponses.push(allowResp);

          const denyResp = await client.request("session/request_permission", {
            sessionId,
            toolCall: {
              toolCallId: "perm-deny-1",
              title: "bash",
              name: "bash",
              rawInput: { command: "cat ~/.ssh/id_rsa" },
            },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
            ],
          });
          capture.permissionResponses.push(denyResp);
          flushCapture(capture);

          const quote = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);
          const citation = quote.evidenceId ? `[${quote.evidenceId}]` : "";
          const report = `# Security Checked Report\n\nAAPL quote verified ${citation}.`;
          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `<anchor-final>${report}</anchor-final>` },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "quota_after_two_evidence") {
          await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);
          await callMcpTool(mcpClient, "yahoo_quote", { ticker: "MSFT" }, capture);
          process.stderr.write("Error 429: rate limit exceeded (resource_exhausted)\n");
          throw RequestError.internalError("429 rate limit exceeded: resource_exhausted");
        }

        if (scenario === "exceed_tool_calls") {
          const totalCalls = Number(process.env.MOCK_ACP_TOOL_CALL_COUNT ?? "31");
          for (let i = 1; i <= totalCalls; i++) {
            const res = await callMcpTool(mcpClient, "yahoo_quote", { ticker: `SYM${i}` }, capture);
            if (res.isError && res.text.includes("Tool call limit exceeded")) {
              // Wait briefly for RunManager to abort and terminate us.
              await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
              break;
            }
          }
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "clarify-then-complete") {
          const isResumedAfterClarification = promptText.includes("## User Clarification Answers");
          const listed = await mcpClient.listTools();
          capture.listedToolNames = listed.tools.map((t) => t.name);
          flushCapture(capture);

          if (!isResumedAfterClarification) {
            await client.notify("session/update", {
              sessionId,
              update: {
                sessionUpdate: "agent_thought_chunk",
                content: {
                  type: "text",
                  text: "Clarifying research focus and horizon via ask_user...",
                },
              },
            });

            await callMcpTool(
              mcpClient,
              "ask_user",
              {
                questions: [
                  {
                    id: "focus",
                    prompt: "Which research angle should we prioritize for AAPL?",
                    options: [
                      { id: "valuation", label: "Valuation & Multiples" },
                      { id: "growth", label: "Revenue & Margin Growth" },
                    ],
                    allowCustom: false,
                  },
                  {
                    id: "horizon",
                    prompt: "What investment horizon or custom focus should apply?",
                    options: [
                      { id: "one_year", label: "12-Month Outlook" },
                      { id: "three_year", label: "3-Year Long-Term" },
                    ],
                    allowCustom: true,
                  },
                ],
              },
              capture,
            );

            return { stopReason: "end_turn" as const };
          }

          if (listed.tools.some((t) => t.name === "ask_user")) {
            throw RequestError.internalError(
              "Security invariant violated: ask_user exposed during clarification resume",
            );
          }

          const rawClarificationBlock =
            promptText.split("## User Clarification Answers")[1]?.split("\n\n")[0] ?? "";
          const answerSection = rawClarificationBlock
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("- Question") || line.startsWith("User Answer:"))
            .join(" | ");
          const quote = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);
          const citation = quote.evidenceId ? `[${quote.evidenceId}]` : "";
          const report = [
            "# Clarified AAPL Research Report",
            "",
            `User constraints applied: ${answerSection}`,
            "",
            `Verified market quote confirms AAPL trading data ${citation}.`,
          ].join("\n");
          const overview = JSON.stringify({
            version: 1,
            verdict: {
              rating: "hold",
              summary: "AAPL research completed with user clarification constraints.",
              evidenceIds: quote.evidenceId ? [quote.evidenceId] : [],
            },
          });

          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `<anchor-final>${report}</anchor-final><anchor-overview>${overview}</anchor-overview>`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        if (scenario === "free-market-sources") {
          const history = await callMcpTool(
            mcpClient,
            "yahoo_price_history",
            { ticker: "600519.SS", range: "1mo", interval: "1d", source: "tencent" },
            capture,
          );
          const fundFlow = await callMcpTool(
            mcpClient,
            "eastmoney_fund_flow",
            { ticker: "600519.SS", period: "daily", days: 5 },
            capture,
          );
          const cryptoQuote = await callMcpTool(
            mcpClient,
            "yahoo_quote",
            { ticker: "BTC-USD", source: "okx" },
            capture,
          );

          const hCite = history.evidenceId ? `[${history.evidenceId}]` : "";
          const fCite = fundFlow.evidenceId ? `[${fundFlow.evidenceId}]` : "";
          const cCite = cryptoQuote.evidenceId ? `[${cryptoQuote.evidenceId}]` : "";
          const report = [
            "# 多市场免费数据源研究报告",
            "",
            `贵州茅台（600519.SS）近期历史走势稳定 ${hCite}，主力资金呈现净流入 ${fCite}。`,
            `同期比特币现货行情参考 OKX USDT 报价 ${cCite}。`,
          ].join("\n");
          const overview = JSON.stringify({
            version: 1,
            verdict: {
              rating: "hold",
              summary: "多市场免费数据源取证完成，腾讯历史行情、东财主力资金流与 OKX 报价已核验。",
              evidenceIds: [history.evidenceId, fundFlow.evidenceId, cryptoQuote.evidenceId].filter(
                (id): id is string => Boolean(id),
              ),
            },
          });

          await client.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `<anchor-final>${report}</anchor-final><anchor-overview>${overview}</anchor-overview>`,
              },
            },
          });
          return { stopReason: "end_turn" as const };
        }

        // Default scenario: "complete"
        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Fetching market quote via Anchor MCP..." },
          },
        });
        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-1",
            title: "yahoo_quote",
            status: "in_progress",
          },
        });

        const quote = await callMcpTool(mcpClient, "yahoo_quote", { ticker: "AAPL" }, capture);

        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-1",
            title: "yahoo_quote",
            status: "completed",
          },
        });

        const citation = quote.evidenceId ? `[${quote.evidenceId}]` : "";
        const report = `# AAPL Research Report\n\nLatest market snapshot confirms AAPL trading data ${citation}.`;
        await client.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `<anchor-final>${report}</anchor-final>` },
          },
        });

        return { stopReason: "end_turn" as const };
      } finally {
        await mcpClient.close().catch(() => {});
      }
    });

  const stream = ndJsonStream(
    Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  );
  acpAgent.connect(stream);
}

main();
