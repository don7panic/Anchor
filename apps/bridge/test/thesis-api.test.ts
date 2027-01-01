import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  deleteThesisResponseSchema,
  listThesesResponseSchema,
  thesisResponseSchema,
} from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AnchorBridgeInstance, startAnchorBridge } from "../src/index.js";

interface RawHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawHttpRequest(options: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method ?? "GET",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!first) {
    throw new Error("Missing Set-Cookie header");
  }
  return first.split(";")[0] as string;
}

describe("Thesis HTTP API & security (TC-API-01..05)", () => {
  let tempDir: string;
  let dbPath: string;
  let credentialsPath: string;
  let bridge: AnchorBridgeInstance | undefined;
  let validHost: string;
  let validOrigin: string;
  let cookieHeader: string;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-thesis-api-test-"));
    dbPath = path.join(tempDir, "anchor.db");
    credentialsPath = path.join(tempDir, "credentials.json");

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
    });

    validHost = `127.0.0.1:${bridge.port}`;
    validOrigin = `http://${validHost}`;

    const sessionRes = await rawHttpRequest({
      port: bridge.port,
      method: "POST",
      path: "/auth/session",
      headers: {
        Host: validHost,
        Origin: validOrigin,
      },
    });
    expect(sessionRes.statusCode).toBe(204);
    cookieHeader = extractCookiePair(sessionRes.headers["set-cookie"]);
  });

  afterEach(async () => {
    if (bridge) {
      await bridge.close();
      bridge = undefined;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("TC-API-01: rejects unauthenticated requests across all /api/theses routes with 401 and no-store", async () => {
    const port = (bridge as AnchorBridgeInstance).port;

    const cases: Array<{ method: string; path: string; body?: string }> = [
      { method: "GET", path: "/api/theses" },
      {
        method: "POST",
        path: "/api/theses",
        body: JSON.stringify({ symbol: "AAPL", rating: "buy", coreClaim: "Strong cash flow" }),
      },
      {
        method: "PATCH",
        path: "/api/theses/thesis_1234567890ab",
        body: JSON.stringify({ rating: "hold" }),
      },
      { method: "DELETE", path: "/api/theses/thesis_1234567890ab" },
    ];

    for (const item of cases) {
      const res = await rawHttpRequest({
        port,
        method: item.method,
        path: item.path,
        headers: {
          Host: validHost,
          Origin: validOrigin,
          ...(item.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(item.body ? { body: item.body } : {}),
      });

      expect(res.statusCode).toBe(401);
      expect(res.headers["x-anchor-auth"]).toBe("session-required");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });

  it("TC-API-02: blocks cross-site or missing Origin on mutating /api/theses requests with 403", async () => {
    const port = (bridge as AnchorBridgeInstance).port;

    const mutatingRequests: Array<{ method: string; path: string; body?: string }> = [
      {
        method: "POST",
        path: "/api/theses",
        body: JSON.stringify({ symbol: "AAPL", rating: "buy", coreClaim: "Strong cash flow" }),
      },
      {
        method: "PATCH",
        path: "/api/theses/thesis_1234567890ab",
        body: JSON.stringify({ rating: "hold" }),
      },
      { method: "DELETE", path: "/api/theses/thesis_1234567890ab" },
    ];

    for (const item of mutatingRequests) {
      for (const originHeader of ["https://evil.example", undefined]) {
        const res = await rawHttpRequest({
          port,
          method: item.method,
          path: item.path,
          headers: {
            Host: validHost,
            Cookie: cookieHeader,
            ...(originHeader ? { Origin: originHeader } : {}),
            ...(item.body ? { "Content-Type": "application/json" } : {}),
          },
          ...(item.body ? { body: item.body } : {}),
        });

        expect(res.statusCode).toBe(403);
        expect(res.headers["cache-control"]).toBe("no-store");
      }
    }

    // Malicious Origin on GET is also rejected
    const evilGet = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: "https://evil.example",
        Cookie: cookieHeader,
      },
    });
    expect(evilGet.statusCode).toBe(403);
    expect(evilGet.headers["cache-control"]).toBe("no-store");
  });

  it("TC-API-03: supports full POST -> GET -> PATCH -> DELETE lifecycle with filtering", async () => {
    const port = (bridge as AnchorBridgeInstance).port;

    // 1. Create thesis (201)
    const createRes = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        symbol: " aapl ",
        name: "Apple Inc.",
        rating: "buy",
        coreClaim: "服务收入增速与自由现金流持续稳健",
        assumptions: [
          { id: "a1", text: "服务业务同比增速维持双位数", status: "pending" },
          { id: "a2", text: "毛利率稳定在 45% 以上", status: "pending" },
        ],
        killCriteria: ["核心硬件销量连续两季双位数下滑"],
        baselinePrice: 228.5,
        baselineCurrency: "USD",
        baselineAt: "2026-12-19",
      }),
    });

    expect(createRes.statusCode).toBe(201);
    expect(createRes.headers["cache-control"]).toBe("no-store");
    const created = thesisResponseSchema.parse(JSON.parse(createRes.body)).thesis;
    expect(created.symbol).toBe("AAPL");
    expect(created.status).toBe("active");
    expect(created.archivedAt).toBeNull();

    // 2. List with status & symbol filters (200)
    const listActiveRes = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses?status=active&symbol=aapl",
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
      },
    });
    expect(listActiveRes.statusCode).toBe(200);
    expect(listActiveRes.headers["cache-control"]).toBe("no-store");
    const listedActive = listThesesResponseSchema.parse(JSON.parse(listActiveRes.body));
    expect(listedActive.theses).toHaveLength(1);
    expect(listedActive.theses[0]?.id).toBe(created.id);

    // 3. Patch assumption status & archive with review outcome (200)
    const patchRes = await rawHttpRequest({
      port,
      method: "PATCH",
      path: `/api/theses/${created.id}`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assumptions: [
          {
            id: "a1",
            text: "服务业务同比增速维持双位数",
            status: "confirmed",
            note: "Q4 财报兑现",
          },
          { id: "a2", text: "毛利率稳定在 45% 以上", status: "pending" },
        ],
        status: "archived",
        reviewOutcome: "right_logic_profit",
        reviewNote: "关键假设兑现后按纪律止盈归档。",
      }),
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.headers["cache-control"]).toBe("no-store");
    const patched = thesisResponseSchema.parse(JSON.parse(patchRes.body)).thesis;
    expect(patched.status).toBe("archived");
    expect(patched.archivedAt).not.toBeNull();
    expect(patched.reviewOutcome).toBe("right_logic_profit");
    expect(patched.assumptions[0]?.status).toBe("confirmed");

    // Verify status filter reflects archive transition
    const listArchivedRes = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses?status=archived",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(listArchivedRes.statusCode).toBe(200);
    expect(listThesesResponseSchema.parse(JSON.parse(listArchivedRes.body)).theses).toHaveLength(1);

    const listStillActiveRes = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses?status=active",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(listStillActiveRes.statusCode).toBe(200);
    expect(listThesesResponseSchema.parse(JSON.parse(listStillActiveRes.body)).theses).toHaveLength(
      0,
    );

    // 4. Delete thesis (200)
    const deleteRes = await rawHttpRequest({
      port,
      method: "DELETE",
      path: `/api/theses/${created.id}`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.headers["cache-control"]).toBe("no-store");
    expect(deleteThesisResponseSchema.parse(JSON.parse(deleteRes.body))).toEqual({
      id: created.id,
      deleted: true,
    });

    const listAfterDeleteRes = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses",
      headers: { Host: validHost, Cookie: cookieHeader },
    });
    expect(listAfterDeleteRes.statusCode).toBe(200);
    expect(listThesesResponseSchema.parse(JSON.parse(listAfterDeleteRes.body)).theses).toHaveLength(
      0,
    );
  });

  it("TC-API-04: enforces 400 validation, 404 missing ID, and 405 with standard Allow headers", async () => {
    const port = (bridge as AnchorBridgeInstance).port;

    // Invalid query params -> 400
    for (const badQueryPath of [
      "/api/theses?status=unknown",
      "/api/theses?status=",
      "/api/theses?symbol=bad%20symbol!",
      "/api/theses?symbol=",
    ]) {
      const res = await rawHttpRequest({
        port,
        method: "GET",
        path: badQueryPath,
        headers: { Host: validHost, Cookie: cookieHeader },
      });
      expect(res.statusCode).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
    }

    // Invalid JSON on POST -> 400
    const badJsonPost = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: "{not-json",
    });
    expect(badJsonPost.statusCode).toBe(400);
    expect(badJsonPost.headers["cache-control"]).toBe("no-store");

    // Zod validation failures on POST: baselinePrice missing currency & coreClaim > 1000 chars
    const invalidPostPayloads = [
      {
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "有基准价但无币种",
        baselinePrice: 180,
      },
      {
        symbol: "AAPL",
        rating: "buy",
        coreClaim: "长".repeat(1001),
      },
    ];

    for (const payload of invalidPostPayloads) {
      const res = await rawHttpRequest({
        port,
        method: "POST",
        path: "/api/theses",
        headers: {
          Host: validHost,
          Origin: validOrigin,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      expect(res.statusCode).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      const parsed = JSON.parse(res.body) as { error: string };
      expect(typeof parsed.error).toBe("string");
      expect(parsed.error.length).toBeGreaterThan(0);
      expect(res.body).not.toContain("ZodError");
      expect(res.body).not.toContain("at ");
    }

    // Create a valid thesis to test PATCH validation errors
    const seedRes = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        symbol: "MSFT",
        rating: "hold",
        coreClaim: "云业务稳健增长",
      }),
    });
    expect(seedRes.statusCode).toBe(201);
    const seedId = thesisResponseSchema.parse(JSON.parse(seedRes.body)).thesis.id;

    // Empty update object & overly long reviewNote -> 400
    for (const badPatch of [{}, { reviewNote: "复".repeat(2001) }]) {
      const res = await rawHttpRequest({
        port,
        method: "PATCH",
        path: `/api/theses/${seedId}`,
        headers: {
          Host: validHost,
          Origin: validOrigin,
          Cookie: cookieHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(badPatch),
      });
      expect(res.statusCode).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).not.toContain("ZodError");
    }

    // Malformed percent-encoding in :id -> 400
    const badPathParam = await rawHttpRequest({
      port,
      method: "DELETE",
      path: "/api/theses/%E0%A4%A",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(badPathParam.statusCode).toBe(400);
    expect(badPathParam.headers["cache-control"]).toBe("no-store");

    // Non-existent ID on PATCH and DELETE -> 404
    const patchMissing = await rawHttpRequest({
      port,
      method: "PATCH",
      path: "/api/theses/thesis_does_not_exist",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ rating: "avoid" }),
    });
    expect(patchMissing.statusCode).toBe(404);
    expect(patchMissing.headers["cache-control"]).toBe("no-store");

    const deleteMissing = await rawHttpRequest({
      port,
      method: "DELETE",
      path: "/api/theses/thesis_does_not_exist",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(deleteMissing.statusCode).toBe(404);
    expect(deleteMissing.headers["cache-control"]).toBe("no-store");

    // Unsupported methods -> 405 with standard Allow headers
    const putCollection = await rawHttpRequest({
      port,
      method: "PUT",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(putCollection.statusCode).toBe(405);
    expect(putCollection.headers.allow).toBe("GET, POST");
    expect(putCollection.headers["cache-control"]).toBe("no-store");

    const getItem = await rawHttpRequest({
      port,
      method: "GET",
      path: `/api/theses/${seedId}`,
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
      },
    });
    expect(getItem.statusCode).toBe(405);
    expect(getItem.headers.allow).toBe("PATCH, DELETE");
    expect(getItem.headers["cache-control"]).toBe("no-store");

    const postItem = await rawHttpRequest({
      port,
      method: "POST",
      path: `/api/theses/${seedId}`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(postItem.statusCode).toBe(405);
    expect(postItem.headers.allow).toBe("PATCH, DELETE");
    expect(postItem.headers["cache-control"]).toBe("no-store");
  });

  it("TC-API-05: stores XSS payload safely as JSON and preserves thesis after deleting source session", async () => {
    const instance = bridge as AnchorBridgeInstance;
    const port = instance.port;

    const session = instance.repository.createSession({
      title: "AAPL Research",
      ticker: "AAPL",
      preferredAgent: "agy",
      status: "COMPLETED",
    });
    const turn = instance.repository.createTurn({
      sessionId: session.id,
      prompt: "Analyze AAPL",
      agentId: "agy",
      status: "COMPLETED",
    });

    const xssClaim = '<script>alert(1)</script> 核心逻辑包含特殊字符 & "quotes"';
    const createRes = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        symbol: "AAPL",
        rating: "neutral",
        coreClaim: xssClaim,
        sourceSessionId: session.id,
        sourceTurnId: turn.id,
      }),
    });

    expect(createRes.statusCode).toBe(201);
    expect(createRes.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(createRes.headers["cache-control"]).toBe("no-store");
    const created = thesisResponseSchema.parse(JSON.parse(createRes.body)).thesis;
    expect(created.coreClaim).toBe(xssClaim);
    expect(created.sourceSessionId).toBe(session.id);
    expect(created.sourceTurnId).toBe(turn.id);

    // Delete source session via API -> thesis must survive with nulled source references
    const deleteSessionRes = await rawHttpRequest({
      port,
      method: "DELETE",
      path: `/api/sessions/${session.id}`,
      headers: {
        Host: validHost,
        Origin: validOrigin,
        Cookie: cookieHeader,
      },
    });
    expect(deleteSessionRes.statusCode).toBe(200);

    const listRes = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/theses",
      headers: {
        Host: validHost,
        Cookie: cookieHeader,
      },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(listRes.headers["cache-control"]).toBe("no-store");
    const listed = listThesesResponseSchema.parse(JSON.parse(listRes.body)).theses;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(created.id);
    expect(listed[0]?.coreClaim).toBe(xssClaim);
    expect(listed[0]?.sourceSessionId).toBeNull();
    expect(listed[0]?.sourceTurnId).toBeNull();
  });
});
