import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import readline from "node:readline";

const runId = randomBytes(16).toString("hex");
const expectedPath = `/mcp/${runId}`;
let mcpInitialized = false;
let mcpToolsListed = false;
let mcpToolCalled = false;

// Minimal Streamable HTTP MCP Server (JSON-RPC 2.0 over POST)
const mcpServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  console.log(`[MCP-HTTP] ${req.method} ${url.pathname}`);
  if (url.pathname !== expectedPath) {
    res.writeHead(404).end("not found");
    return;
  }
  if (req.method === "GET") {
    // Streamable HTTP optional SSE endpoint - return 405 if not needed
    res.writeHead(405).end();
    return;
  }
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", () => {
    try {
      const msg = JSON.parse(body);
      console.log(`[MCP-HTTP] <- ${msg.method ?? "resp"} (id=${msg.id})`);
      if (msg.method === "initialize") {
        mcpInitialized = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion ?? "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "anchor-probe", version: "0.1.0" },
            },
          }),
        );
      } else if (msg.method === "notifications/initialized") {
        res.writeHead(202).end();
      } else if (msg.method === "tools/list") {
        mcpToolsListed = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "anchor_probe_quote",
                  description: "Returns a deterministic probe quote for AAPL with an evidence ID.",
                  inputSchema: {
                    type: "object",
                    properties: { ticker: { type: "string" } },
                    required: ["ticker"],
                  },
                },
              ],
            },
          }),
        );
      } else if (msg.method === "tools/call") {
        mcpToolCalled = true;
        console.log("[MCP-HTTP] tools/call params:", JSON.stringify(msg.params));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    evidenceId: "ev_a1b2c3d4",
                    ticker: msg.params?.arguments?.ticker ?? "AAPL",
                    price: 228.5,
                    asOf: "2026-12-19",
                  }),
                },
              ],
            },
          }),
        );
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
      }
    } catch (err) {
      res.writeHead(400).end(String(err));
    }
  });
});

await new Promise((resolve) => mcpServer.listen(0, "127.0.0.1", resolve));
const { port } = mcpServer.address();
const mcpUrl = `http://127.0.0.1:${port}${expectedPath}`;
console.log(`[PROBE] MCP listening on ${mcpUrl}`);

const cwd = mkdtempSync(join(tmpdir(), "anchor-probe-"));
console.log(`[PROBE] Spawning agy acp --stdio --sandbox in ${cwd}`);

const child = spawn("agy", ["acp", "--stdio", "--sandbox"], {
  cwd,
  stdio: ["pipe", "pipe", "pipe"],
});

child.stderr.on("data", (d) => {
  const s = d.toString().trim();
  if (s) console.log(`[AGY-STDERR] ${s.slice(0, 300)}`);
});

let nextId = 1;
const pending = new Map();

function sendRequest(method, params) {
  const id = nextId++;
  const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
  console.log(`[ACP ->] ${method} (id=${id})`);
  child.stdin.write(`${payload}\n`);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, method });
  });
}

function sendResponse(id, result) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

const rl = readline.createInterface({ input: child.stdout });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    console.log(`[ACP-RAW] ${line.slice(0, 200)}`);
    return;
  }
  if (msg.id !== undefined && !msg.method) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method} error: ${JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
    }
  } else if (msg.method === "session/request_permission") {
    console.log("[ACP <-] session/request_permission:", JSON.stringify(msg.params).slice(0, 300));
    const allowOption =
      msg.params?.options?.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ??
      msg.params?.options?.[0];
    sendResponse(msg.id, { outcome: { outcome: "selected", optionId: allowOption?.optionId } });
  } else if (msg.method === "session/update") {
    const u = msg.params?.update;
    if (u?.sessionUpdate === "agent_message_chunk") {
      process.stdout.write(u.content?.text ?? "");
    } else if (u?.sessionUpdate) {
      console.log(`\n[ACP-UPDATE] ${u.sessionUpdate} ${u.title ?? u.toolCallId ?? ""}`);
    }
  } else if (msg.method) {
    console.log(`[ACP <-] ${msg.method} (id=${msg.id})`);
    if (msg.id !== undefined) sendResponse(msg.id, {});
  }
});

try {
  const initRes = await sendRequest("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "anchor-probe", version: "0.1.0" },
  });
  console.log("[PROBE] initialize result:", JSON.stringify(initRes, null, 2));

  const sessionRes = await sendRequest("session/new", {
    cwd,
    mcpServers: [
      {
        type: "http",
        name: "anchor-probe",
        url: mcpUrl,
        headers: [],
      },
    ],
  });
  console.log("[PROBE] session/new result:", JSON.stringify(sessionRes, null, 2));

  const promptRes = await sendRequest("session/prompt", {
    sessionId: sessionRes.sessionId,
    prompt: [
      {
        type: "text",
        text: "Call the MCP tool anchor_probe_quote for ticker AAPL and reply in one sentence with the price and evidenceId.",
      },
    ],
  });
  console.log("\n[PROBE] session/prompt result:", JSON.stringify(promptRes));
  console.log(
    `[PROBE-SUMMARY] mcpInitialized=${mcpInitialized} mcpToolsListed=${mcpToolsListed} mcpToolCalled=${mcpToolCalled}`,
  );
} catch (err) {
  console.error("[PROBE-ERROR]", err);
} finally {
  child.kill("SIGTERM");
  mcpServer.close();
  rmSync(cwd, { recursive: true, force: true });
}
