import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AcpSessionRunner } from "../src/acp/session-runner.js";
import { AnchorRepository } from "../src/db/repository.js";
import { startAnchorBridge } from "../src/index.js";

// ACP fixture: setting model replaces effort choices and resets effort to high.
const fixture = `
const rl=require('node:readline').createInterface({input:process.stdin});
let model='old', effort='high';
const options=()=>[
 {type:'select',id:'model',category:'model',name:'Model',currentValue:model,options:[{group:'g',name:'Group',options:[{value:'old',name:'Old'},{value:'target',name:'Target'}]}]},
 {type:'select',id:'reasoning_effort',category:'thought_level',name:'Effort',currentValue:effort,options:[{value:'high',name:'High'},...(model==='target'?[{value:'medium',name:'Medium'}]:[])]}
];
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
rl.on('line',line=>{const {id,method,params}=JSON.parse(line); let result;
 if(method==='initialize')result={protocolVersion:params.protocolVersion};
 if(method==='session/new'){
   if(process.env.HANG==='1')return;
   result={sessionId:'s',configOptions:options()};
 }
 if(method==='session/set_config_option'){
   if(process.env.REJECT==='1')return send({jsonrpc:'2.0',id,error:{code:-32602,message:'selection rejected'}});
   if(params.configId==='model'){model=params.value;effort='high'}
   else if(model==='target' && process.env.FAKE!=='1') {
     effort=params.value;
     if(process.env.CHANGE_MODEL==='1'){model='old';effort='high'}
   }
   result={configOptions:options()};
   if(params.configId==='reasoning_effort' && process.env.PRE_PROMPT_DRIFT){
     const response=JSON.stringify({jsonrpc:'2.0',id,result});
     if(process.env.PRE_PROMPT_DRIFT==='model')model='old';
     effort='high';
     process.stdout.write(response+'\\n'+JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'config_option_update',configOptions:options()}}})+'\\n');
     return;
   }
 }
 if(method==='session/prompt'){
   if(process.env.PRE_PROMPT_DRIFT)process.stderr.write('UNEXPECTED_PROMPT');
   if(process.env.PROBE==='1'||model!=='target'||effort!=='medium')process.exit(2);
   if(process.env.DRIFT==='1'){
     effort='high';
     send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'config_option_update',configOptions:options()}}});
   }
   result={stopReason:'end_turn'};
 }
 send({jsonrpc:'2.0',id,result});
});`;
const runner = (
  selection: { modelId?: string; effortId?: string },
  extraEnv: Record<string, string> = {},
) =>
  new AcpSessionRunner({
    command: process.execPath,
    args: ["-e", fixture],
    mcpTransport: "http",
    mcpUrl: "http://127.0.0.1:1/mcp/test",
    selection,
    extraEnv,
    ...(extraEnv.HANG ? { catalogTimeoutMs: 100 } : {}),
  });

describe("research engine and ACP configuration", () => {
  it("persists policy, preference and requested vs actual across restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "anchor-policy-"));
    try {
      const db = join(dir, "db");
      const repo = new AnchorRepository(db);
      expect(repo.isEngineEnabled("codex")).toBe(true);
      expect(repo.isEngineEnabled("agy")).toBe(false);
      repo.setEngineEnabled("agy", true);
      repo.setPreference({ agentId: "codex", modelId: "target", effortId: "medium" });
      const session = repo.createSession({ title: "test", preferredAgent: "codex" });
      const turn = repo.createTurn({ sessionId: session.id, prompt: "test", agentId: "codex" });
      expect(repo.getTurn(turn.id)?.actualConfig).toBeUndefined();
      repo.setTurnConfig(turn.id, { modelId: "target", effortId: "medium" });
      repo.confirmTurnConfig(turn.id, { modelId: "target", effortId: "medium" });
      repo.close();
      const reopened = new AnchorRepository(db);
      try {
        expect(reopened.isEngineEnabled("agy")).toBe(true);
        expect(reopened.getPreference().effortId).toBe("medium");
        expect(reopened.getTurn(turn.id)?.actualConfig?.modelId).toBe("target");
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("probes grouped model and refreshed effort without prompt or leaked cwd", async () => {
    const r = runner({ modelId: "target" }, { PROBE: "1" });
    const result = await r.probe();
    expect(result.model.currentValue).toBe("target");
    expect(result.model.options[0]).toMatchObject({ name: "Group" });
    expect(result.effort?.options).toContainEqual({ value: "medium", name: "Medium" });
    expect(r.currentWorkDir).toBeUndefined();
  });
  it("cleans up a timed out catalog probe", async () => {
    const r = runner({}, { HANG: "1" });
    await expect(r.probe()).rejects.toThrow();
    expect(r.currentWorkDir).toBeUndefined();
  });
  it("applies model before effort and rejects false confirmation or unsupported choice", async () => {
    expect((await runner({ modelId: "target", effortId: "medium" }).run("test")).stopReason).toBe(
      "end_turn",
    );
    await expect(
      runner({ modelId: "target", effortId: "medium" }, { FAKE: "1" }).run("test"),
    ).rejects.toThrow("not confirmed");
    await expect(runner({ modelId: "old", effortId: "medium" }).run("test")).rejects.toThrow(
      "Unsupported",
    );
  });
  it.each([
    ["REJECT", "selection rejected"],
    ["CHANGE_MODEL", "not confirmed"],
    ["DRIFT", "drift"],
  ])("fails closed on %s", async (flag, message) => {
    const r = runner({ modelId: "target", effortId: "medium" }, { [flag]: "1" });
    await expect(r.run("test")).rejects.toThrow(message);
    expect(r.currentWorkDir).toBeUndefined();
  });
  it.each(["model", "effort"])("rejects queued %s drift before prompt", async (field) => {
    const r = runner({ modelId: "target", effortId: "medium" }, { PRE_PROMPT_DRIFT: field });
    await expect(r.run("test")).rejects.toThrow("not confirmed");
    expect(r.collectedStderr).not.toContain("UNEXPECTED_PROMPT");
  });
  it("blocks disabled engine at run, turn and resume boundaries without turn records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anchor-guard-"));
    const b = await startAnchorBridge({
      port: 0,
      dbPath: join(dir, "db"),
      credentialsPath: join(dir, "credentials.json"),
    });
    try {
      const s = b.repository.createSession({ title: "old", preferredAgent: "agy" });
      expect(() => b.runManager.startRun(s.id, { prompt: "test" })).toThrow("ENGINE_DISABLED");
      expect(() => b.runManager.startTurn(s.id, { prompt: "test" })).toThrow("ENGINE_DISABLED");
      expect(() => b.runManager.resumeRun(s.id)).toThrow("ENGINE_DISABLED");
      expect(b.repository.listTurns(s.id)).toEqual([]);
      expect(b.runManager.getActiveRunCount()).toBe(0);
      b.runManager.setEngineEnabled("codex", false);
      await expect(b.runManager.probeCatalog()).rejects.toThrow("ENGINE_DISABLED");
    } finally {
      await b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
