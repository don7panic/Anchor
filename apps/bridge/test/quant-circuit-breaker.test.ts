import { describe, expect, it } from "vitest";
import { AnchorRepository } from "../src/db/repository.js";
import { executeQuantTool } from "../src/mcp/compute-tools.js";
import type { ReferenceSource } from "../src/mcp/references.js";
import { AnchorMcpHttpServer } from "../src/mcp/server.js";

async function rpc(server: AnchorMcpHttpServer, runId: string, method: string, params: object) {
  const response = await fetch(server.getEndpointUrl(runId), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as {
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
    error?: unknown;
  };
  const result = body.result ?? {};
  const text = result.content?.[0]?.text;
  return {
    status: response.status,
    result,
    error: body.error,
    payload: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  };
}

function makePricePayload(symbol: string, count = 40, base = 100, phase = 0) {
  const start = Date.parse("2026-01-02T00:00:00Z");
  const dates = Array.from({ length: count }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
  const closes = Array.from({ length: count }, (_, i) =>
    Number((base + i * 0.4 + Math.sin(i * 0.5 + phase) * 3).toFixed(4)),
  );
  return {
    ticker: symbol,
    currency: "USD",
    perYear: 252,
    dates,
    closes,
  };
}

describe("quant_* circuit breaker and parameter tolerance (TC-A1)", () => {
  it("opens circuit breaker on 3rd consecutive failure, short-circuits 4th, and isolates per tool", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Circuit", preferredAgent: "codex" }).id;
    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-26T00:00:00.000Z",
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-1" });

      // 1st failure: returns original error + single-line example, not CIRCUIT_OPEN
      const fail1 = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { values: [100] },
      });
      expect(fail1.result.isError).toBe(true);
      expect(fail1.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(typeof fail1.payload?.example).toBe("string");

      // 2nd failure: still original error + example
      const fail2 = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { values: [100] },
      });
      expect(fail2.result.isError).toBe(true);
      expect(fail2.payload?.code).toBe("INVALID_ARGUMENTS");
      expect(typeof fail2.payload?.example).toBe("string");

      // 3rd consecutive failure: trips circuit breaker immediately
      const fail3 = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: { values: [100] },
      });
      expect(fail3.result.isError).toBe(true);
      expect(fail3.payload?.code).toBe("CIRCUIT_OPEN");
      expect(fail3.payload?.toolName).toBe("quant_risk");
      expect(fail3.payload?.consecutiveFailures).toBe(3);
      expect(String(fail3.payload?.guidance ?? "")).toContain("Do NOT retry");

      // 4th call (even with valid arguments): short-circuited without executing
      const fail4 = await rpc(server, runId, "tools/call", {
        name: "quant_risk",
        arguments: {
          dates: ["2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"],
          values: [100, 102, 101, 105],
        },
      });
      expect(fail4.result.isError).toBe(true);
      expect(fail4.payload?.code).toBe("CIRCUIT_OPEN");
      expect(fail4.payload?.toolName).toBe("quant_risk");
      expect(fail4.payload?.consecutiveFailures).toBe(3);

      // Other quant tools in the same run remain unaffected
      const calcOk = await rpc(server, runId, "tools/call", {
        name: "quant_calc",
        arguments: { expression: "(a - b) / b", vars: { a: 120, b: 100 } },
      });
      expect(calcOk.result.isError).toBeUndefined();
      expect(calcOk.payload?.evidenceId).toMatch(/^ev_[0-9a-f]{8}$/);
    } finally {
      await server.close();
    }
  });

  it("resets consecutive failure counter after a successful call", async () => {
    const repository = new AnchorRepository(":memory:");
    const sessionId = repository.createSession({ title: "Reset", preferredAgent: "codex" }).id;
    const server = new AnchorMcpHttpServer({
      repository,
      now: () => "2026-12-26T00:00:00.000Z",
    });
    await server.listen();
    try {
      const runId = server.registerRun(sessionId, { turnId: "turn-1" });

      // 1st failure
      const f1 = await rpc(server, runId, "tools/call", {
        name: "quant_calc",
        arguments: { expression: "" },
      });
      expect(f1.payload?.code).toBe("INVALID_ARGUMENTS");

      // 2nd call succeeds -> counter resets to 0
      const ok = await rpc(server, runId, "tools/call", {
        name: "quant_calc",
        arguments: { expression: "1 + 2" },
      });
      expect(ok.result.isError).toBeUndefined();

      // Subsequent 2 failures must NOT open circuit breaker
      const f2 = await rpc(server, runId, "tools/call", {
        name: "quant_calc",
        arguments: { expression: "" },
      });
      expect(f2.payload?.code).toBe("INVALID_ARGUMENTS");

      const f3 = await rpc(server, runId, "tools/call", {
        name: "quant_calc",
        arguments: { expression: "" },
      });
      expect(f3.payload?.code).toBe("INVALID_ARGUMENTS");
    } finally {
      await server.close();
    }
  });

  it("normalizes evidenceIds array and { label, evidenceId } objects for quant_series and quant_risk", async () => {
    const ev1 = "ev_11111111";
    const ev2 = "ev_22222222";
    const payloads: Record<string, unknown> = {
      [ev1]: makePricePayload("AAPL", 80, 100, 0),
      [ev2]: makePricePayload("MSFT", 80, 200, 1.2),
    };
    const source: ReferenceSource = {
      payload: (id) =>
        payloads[id] ? { source: "manual:test", payload: payloads[id] } : undefined,
    };

    // quant_series with evidenceIds: ["ev_1", "ev_2"]
    const seriesByIds = await executeQuantTool(
      "quant_series",
      { operation: "align", evidenceIds: [ev1, ev2] },
      source,
    );
    expect(seriesByIds.ok).toBe(true);
    if (seriesByIds.ok) {
      expect(seriesByIds.inputEvidenceIds).toEqual(expect.arrayContaining([ev1, ev2]));
    }

    // quant_series with series: [{ label, evidenceId }]
    const seriesByObj = await executeQuantTool(
      "quant_series",
      {
        operation: "align",
        series: [
          { label: "AAPL", evidenceId: ev1 },
          { label: "MSFT", evidenceId: ev2 },
        ],
      },
      source,
    );
    expect(seriesByObj.ok).toBe(true);

    // quant_risk with asset: { evidenceId } & benchmark: { evidenceId }
    const riskByObj = await executeQuantTool(
      "quant_risk",
      {
        asset: { evidenceId: ev1 },
        benchmark: { evidenceId: ev2 },
      },
      source,
    );
    expect(riskByObj).toMatchObject({ ok: true });
    if (riskByObj.ok) {
      expect(riskByObj.inputEvidenceIds).toEqual(expect.arrayContaining([ev1, ev2]));
    }
  });
});
