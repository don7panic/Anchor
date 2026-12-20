import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AGENT_PROFILES,
  detectAvailableAgents,
  resolveCodexAcpExecutable,
  resolveCodexExecutable,
} from "../src/acp/agent-profiles.js";
import { AcpSessionRunner } from "../src/acp/session-runner.js";

describe("Codex ACP profile", () => {
  it("ships Codex ACP as the default Codex transport", () => {
    const profile = DEFAULT_AGENT_PROFILES.find((item) => item.id === "codex");
    expect(profile?.command).toBe("codex-acp");
    expect(profile?.mcpTransport).toBe("stdio");
  });

  it("resolves the installed ACP adapter and local Codex executable", () => {
    expect(resolveCodexAcpExecutable()).toMatch(/codex-acp/);
    expect(resolveCodexExecutable({ explicitPath: process.execPath })).toBe(process.execPath);
    expect(resolveCodexExecutable({ explicitPath: "missing-codex" })).toBeUndefined();
  });

  it("marks Codex available when the adapter package is installed", () => {
    vi.stubEnv("CODEX_PATH", process.execPath);
    try {
      const detect = () =>
        detectAvailableAgents({ profiles: DEFAULT_AGENT_PROFILES }).find(
          (item) => item.id === "codex",
        );
      expect(detect()?.available).toBe(true);
      expect(detect()?.command).toBe("codex-acp");
      expect(detect()?.resolvedCommand).toMatch(/codex-acp/);
      vi.stubEnv("CODEX_PATH", "missing-codex");
      expect(detect()?.available).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// A protocol fixture, not a model invocation. Do not print its environment.
const fixture = `
const readline = require('node:readline');
const full = 'agent-full-access';
const scenario = process.env.TEST_SCENARIO;
const mode = (value) => ({id:'mode', name:'Mode', type:'select', currentValue:value,
  options:[{group:'permissions',name:'Permissions',options:[{value:'agent',name:'Agent'},
    ...(scenario==='missing'?[]:[{value:full,name:'Full access'}])]}]});
let selected = false;
const model = {id:'model', category:'model', name:'Model', type:'select', currentValue:'target', options:[{value:'target',name:'Target'}]};
const effort = {id:'effort', category:'thought_level', name:'Effort', type:'select', currentValue:'medium', options:[{value:'medium',name:'Medium'}]};
const options = value => [mode(value), ...(scenario==='effort-mode-drift'?[model,effort]:[])];
readline.createInterface({input:process.stdin}).on('line', line => {
  const {method,id,params} = JSON.parse(line);
  let result;
  if(method==='initialize') result={protocolVersion:params.protocolVersion,agentCapabilities:{},authMethods:[]};
  if(method==='session/new') {
    const config = JSON.parse(process.env.CODEX_CONFIG);
    const server = config.mcp_servers.anchor;
    if(params.mcpServers.length || Object.keys(config.mcp_servers).length!==1 ||
       server.default_tools_approval_mode!=='approve' || !server.required || !server.enabled ||
       server.env_vars.join()!=='ANCHOR_MCP_URL' || process.env.APP_SERVER_LOGS ||
       process.env.LONGPORT_CANARY || process.env.LONGBRIDGE_CANARY || process.env.ANCHOR_SEC_CANARY ||
       process.env.ANCHOR_MCP_URL!==process.env.TEST_EXPECTED_URL ||
       process.env.CODEX_CONFIG.includes(process.env.TEST_EXPECTED_URL) ||
       process.env.CODEX_CONFIG.includes('test-secret')) process.exit(9);
    result={sessionId:'fixture',configOptions:options('agent')};
  }
  if(method==='session/set_config_option') {
    if(scenario==='reject') {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32602,message:'mode rejected'}})+'\\n');return;}
    selected=params.configId==='mode' && params.value===full;
    result={configOptions:options(scenario==='unconfirmed'||params.configId==='effort'?'agent':full)};
    if(scenario==='queued-mode-drift'){
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n'+JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'config_option_update',configOptions:options('agent')}}})+'\\n');
      return;
    }
  }
  if(method==='session/prompt') {
    if(!selected || scenario!=='ok') process.exit(10);
    result={stopReason:'end_turn'};
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
});`;

function fixtureRunner(scenario: string, url: string, listed: () => boolean = () => true) {
  return new AcpSessionRunner({
    command: process.execPath,
    args: ["-e", fixture],
    mcpTransport: "stdio",
    codexFullAccess: true,
    hasListedMcpTools: listed,
    mcpStartupTimeoutMs: 250,
    ...(scenario === "effort-mode-drift"
      ? { selection: { modelId: "target", effortId: "medium" } }
      : {}),
    mcpUrl: url,
    extraEnv: {
      TEST_SCENARIO: scenario,
      TEST_EXPECTED_URL: url,
      CODEX_CONFIG: '{"mcp_servers":{"anchor":{"command":"untrusted"}},"secret":"test-secret"}',
      APP_SERVER_LOGS: "test-path",
      ANCHOR_MCP_URL: "stale-url",
      LONGPORT_CANARY: "test-secret",
      LONGBRIDGE_CANARY: "test-secret",
      ANCHOR_SEC_CANARY: "test-secret",
    },
  });
}

describe("Codex Full Access runner", () => {
  const url = "http://127.0.0.1:1234/mcp/test-run";
  it("confirms grouped mode options before prompt with isolated run configs", async () => {
    const results = await Promise.all([
      fixtureRunner("ok", url).run("fixture"),
      fixtureRunner("ok", `${url}-other`).run("fixture"),
    ]);
    for (const result of results) {
      expect(result.newSessionResponse.configOptions?.[0]).toMatchObject({
        currentValue: "agent-full-access",
      });
      expect(result.stopReason).toBe("end_turn");
    }
  });
  it.each([
    ["missing", "unavailable"],
    ["reject", "mode rejected"],
    ["unconfirmed", "not confirmed"],
    ["effort-mode-drift", "Full Access mode changed"],
    ["queued-mode-drift", "Full Access mode changed"],
  ])("fails before prompt when mode is %s", async (scenario, message) => {
    await expect(fixtureRunner(scenario, url).run("fixture")).rejects.toThrow(message);
  });
  it("passes approved MCP config and full-access turn permissions through the packaged adapter", async () => {
    const temp = mkdtempSync(join(tmpdir(), "anchor-codex-fixture-"));
    const executable = join(temp, "codex");
    copyFileSync(
      fileURLToPath(new URL("./mock-codex-app-server.cjs", import.meta.url)),
      executable,
    );
    chmodSync(executable, 0o700);
    const runner = new AcpSessionRunner({
      command: resolveCodexAcpExecutable() ?? "missing-adapter",
      args: [],
      mcpTransport: "stdio",
      codexFullAccess: true,
      // Fixture verifies the real adapter's wire parameters only, not MCP connectivity.
      hasListedMcpTools: () => true,
      mcpUrl: url,
      extraEnv: { CODEX_PATH: executable, CODEX_HOME: temp, HOME: temp },
    });
    try {
      const result = await runner.run("fixture");
      expect(result.stopReason).toBe("end_turn");
    } finally {
      await runner.terminate();
      rmSync(temp, { recursive: true, force: true });
    }
  });
  it("waits for delayed catalogue discovery before prompting", async () => {
    let checks = 0;
    const result = await fixtureRunner("ok", url, () => ++checks >= 3).run("fixture");
    expect(checks).toBe(3);
    expect(result.stopReason).toBe("end_turn");
  });
  it("does not prompt after cancellation while waiting for catalogue discovery", async () => {
    const runner = fixtureRunner("ok", url, () => {
      void runner.terminate();
      return false;
    });
    await expect(runner.run("fixture")).rejects.toThrow("cancelled");
  });
  it("fails before prompt when the configured server did not list this run's tools", async () => {
    await expect(fixtureRunner("ok", url, () => false).run("fixture")).rejects.toThrow(
      "did not connect to the current Anchor MCP endpoint",
    );
  });
});
