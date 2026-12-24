import { describe, expect, it, vi } from "vitest";
import type { ClarificationSet } from "@anchor/shared";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorMcpHttpServer } from "../src/mcp/server.js";

async function rpc(server: AnchorMcpHttpServer, runId: string, method: string, params: object) {
  const id = 1;
  const response = await fetch(server.getEndpointUrl(runId), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body = (await response.json()) as { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: unknown };
  const result = body.result ?? {};
  const text = result.content?.[0]?.text;
  return { status: response.status, result, error: body.error, payload: text ? JSON.parse(text) as Record<string, unknown> : undefined };
}

async function toolNames(server: AnchorMcpHttpServer, runId: string): Promise<string[]> {
  const response = await rpc(server, runId, "tools/list", {});
  const result = response.result as { tools?: Array<{ name?: string }> };
  return (result.tools ?? []).flatMap((tool) => (tool.name ? [tool.name] : []));
}

function question() {
  return { id: "scope", prompt: "Choose scope", options: [{ id: "us", label: "US" }, { id: "hk", label: "HK" }] };
}

function createServer(repository: AnchorRepository, onClarificationAsked?: (set: ClarificationSet) => void | Promise<void>) {
  return new AnchorMcpHttpServer({
    repository,
    now: () => "2026-12-21T20:00:00.000Z",
    onClarificationAsked,
  });
}

describe("ask_user MCP tool", () => {
  it("lists only on a main turn and persists a bounded clarification set", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Ask", preferredAgent: "agy" }).id;
    const observed: ClarificationSet[] = [];
    const server = createServer(repository, (set) => observed.push(set));
    await server.listen();
    try {
      const mainRun = server.registerRun(sessionId, { turnId: "turn-1" });
      const specialistRun = server.registerRun(sessionId, { turnId: "turn-2", specialistRole: "equity" });
      const terminalRun = server.registerRun(sessionId, { turnId: "turn-3", terminalNoTools: true });
      const catalogRun = server.registerRun(sessionId, { catalogOnly: true });
      expect(await toolNames(server, mainRun)).toContain("ask_user");
      expect(await toolNames(server, specialistRun)).not.toContain("ask_user");
      expect(await toolNames(server, terminalRun)).not.toContain("ask_user");
      expect(await toolNames(server, catalogRun)).not.toContain("ask_user");

      const success = await rpc(server, mainRun, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(success.result.isError).toBeUndefined();
      expect(success.payload).toEqual({ status: "CLARIFICATION_REQUIRED", turnId: "turn-1", questionCount: 1 });
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({ sessionId, turnId: "turn-1", createdAt: "2026-12-21T20:00:00.000Z", expiresAt: "2026-12-21T20:30:00.000Z" });
      expect(repository.getClarificationSet(sessionId, "turn-1")?.questions).toMatchObject([question()]);

      const duplicate = await rpc(server, mainRun, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(duplicate.result.isError).toBe(true);
      expect(duplicate.payload?.code).toBe("CLARIFICATION_ALREADY_ASKED");

      const specialist = await rpc(server, specialistRun, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(specialist.result.isError).toBe(true);
      expect(specialist.payload?.code).toBe("TOOL_NOT_ALLOWED");
      const terminal = await rpc(server, terminalRun, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(terminal.result.isError).toBe(true);
      expect(terminal.payload?.code).toBe("TOOL_NOT_ALLOWED");
      const catalog = await rpc(server, catalogRun, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(catalog.result.isError).toBe(true);
      expect(catalog.payload?.code).toBe("TOOL_NOT_ALLOWED");
    } finally {
      await server.close();
      repository.close();
    }
  });

  it("rejects malformed questions and rolls back the guard when persistence or callback fails", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Ask", preferredAgent: "agy" }).id;
    const callback = vi.fn().mockRejectedValue(new Error("broadcast failed"));
    const server = createServer(repository, callback);
    await server.listen();
    try {
      const run = server.registerRun(sessionId, { turnId: "turn-1" });
      const invalid = await rpc(server, run, "tools/call", { name: "ask_user", arguments: { questions: [{ id: "scope", prompt: "x", options: [{ id: "only", label: "Only" }] }] } });
      expect(invalid.result.isError).toBe(true);
      expect(invalid.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(repository.getClarificationSet(sessionId, "turn-1")).toBeNull();

      const failed = await rpc(server, run, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(failed.result.isError).toBe(true);
      expect(failed.payload?.code).toBe("CLARIFICATION_PERSISTENCE_FAILED");
      expect(callback).toHaveBeenCalledTimes(1);
      expect(repository.getClarificationSet(sessionId, "turn-1")).not.toBeNull();

      callback.mockResolvedValue(undefined);
      const retry = await rpc(server, run, "tools/call", { name: "ask_user", arguments: { questions: [question()] } });
      expect(retry.result.isError).toBeUndefined();
      expect(retry.payload?.status).toBe("CLARIFICATION_REQUIRED");
    } finally {
      await server.close();
      repository.close();
    }
  });
});
