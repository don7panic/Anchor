#!/usr/bin/env node
// Offline app-server fixture for the real packaged codex-acp adapter.
const readline = require("node:readline");
const threadId = "fixture-thread";
const turn = { id: "fixture-turn", items: [], status: "completed", error: null };
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id, params } = JSON.parse(line);
  if (id === undefined) return;
  let result;
  switch (method) {
    case "initialize":
      result = {
        userAgent: "fixture",
        codexHome: process.cwd(),
        platformFamily: "unix",
        platformOs: "macos",
      };
      break;
    case "account/read":
      result = { account: null, requiresOpenaiAuth: false };
      break;
    case "experimentalFeature/list":
    case "permissionProfile/list":
    case "skills/list":
    case "mcpServerStatus/list":
      result = { data: [], nextCursor: null };
      break;
    case "configRequirements/read":
      result = { requirements: null };
      break;
    case "config/read":
      result = {
        config: {
          mcp_servers: {
            anchor: { command: "untrusted", enabled: false },
            other: { command: "other" },
          },
        },
        layers: [],
        origins: {},
      };
      break;
    case "model/list":
      result = {
        data: [
          {
            id: "fixture-model",
            model: "fixture-model",
            displayName: "Fixture",
            description: "",
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }],
            defaultReasoningEffort: "medium",
            inputModalities: ["text"],
            supportsPersonality: false,
          },
        ],
        nextCursor: null,
      };
      break;
    case "thread/start": {
      const server = params.config?.mcp_servers?.anchor;
      if (
        !server?.required ||
        !server.enabled ||
        server.default_tools_approval_mode !== "approve" ||
        server.command === "untrusted" ||
        params.config.mcp_servers.other ||
        server.env_vars.join() !== "ANCHOR_MCP_URL"
      ) {
        send({ id, error: { code: -32603, message: "incorrect MCP config merge" } });
        return;
      }
      result = {
        thread: { id: threadId, path: null, turns: [], status: { type: "idle" }, cwd: params.cwd },
        model: "fixture-model",
        modelProvider: "openai",
        reasoningEffort: "medium",
        sandbox: { type: "workspaceWrite" },
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        cwd: params.cwd,
      };
      break;
    }
    case "turn/start": {
      if (params.sandboxPolicy?.type !== "dangerFullAccess" || params.approvalPolicy !== "never") {
        send({ id, error: { code: -32603, message: "incorrect turn permissions" } });
        return;
      }
      result = { turn: { ...turn, status: "inProgress" } };
      send({ id, result });
      send({ method: "turn/completed", params: { threadId, turn } });
      return;
    }
    case "thread/settings/update":
      result = {};
      break;
    case "thread/name/set":
      result = {};
      break;
    default:
      send({ id, error: { code: -32601, message: `unsupported fixture method: ${method}` } });
      return;
  }
  send({ id, result });
});
