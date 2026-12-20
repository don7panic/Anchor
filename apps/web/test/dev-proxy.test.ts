import { type IncomingHttpHeaders, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createViteServer } from "vite";
import { describe, expect, it } from "vitest";
import { createBridgeProxy } from "../vite.config.js";

describe("development proxy origin boundary", () => {
  it("only forwards trusted HTTP and WebSocket origins, preserving absent GET origin", async () => {
    const seen: (string | undefined)[] = [];
    const upstream = createServer((req, res) => {
      seen.push(req.headers.origin);
      if (req.url === "/api/business-failure") res.statusCode = 500;
      res.end("ok");
    });
    upstream.on("upgrade", (req, socket) => {
      seen.push(req.headers.origin);
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const proxies = createBridgeProxy(String((upstream.address() as AddressInfo).port));
    const vite = await createViteServer({
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: {
        host: "127.0.0.1",
        port: 0,
        hmr: false,
        proxy: proxies,
      },
    });
    try {
      await vite.listen();
      const port = (vite.httpServer?.address() as AddressInfo).port;
      let responseHeaders: IncomingHttpHeaders = {};
      const send = (
        path: string,
        method: string,
        origin?: string,
        ws = false,
        host = "127.0.0.1:5173",
      ) =>
        new Promise<number>((resolve, reject) => {
          const req = request(
            {
              hostname: "127.0.0.1",
              port,
              path,
              method,
              headers: {
                Host: host,
                ...(origin === undefined ? {} : { Origin: origin }),
                ...(ws
                  ? {
                      Connection: "Upgrade",
                      Upgrade: "websocket",
                      "Sec-WebSocket-Version": "13",
                      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
                    }
                  : {}),
              },
            },
            (res) => {
              responseHeaders = res.headers;
              res.resume();
              resolve(res.statusCode ?? 0);
            },
          );
          req.on("error", reject);
          req.end();
        });
      expect(await send("/api/test", "GET")).toBe(200);
      expect(await send("/api/test", "POST", "http://127.0.0.1:5173")).toBe(200);
      expect(await send("/auth/session", "POST", "http://127.0.0.1:5173")).toBe(200);
      expect(await send("/auth/session", "POST", target)).toBe(404);
      expect(await send("/auth/session", "POST")).toBe(404);
      expect(await send("/auth/bootstrap", "GET", "https://evil.example")).toBe(404);
      expect(await send("/api/test", "POST", "null")).toBe(404);
      expect(await send("/api/test", "POST")).toBe(404);
      expect(
        await send("/api/test", "GET", undefined, false, "evil.example"),
      ).toBeGreaterThanOrEqual(400);
      expect(await send("/ws", "GET", "https://evil.example", true)).toBe(404);
      expect(await send("/ws", "GET", undefined, true)).toBe(404);
      expect(await send("/ws", "GET", "http://127.0.0.1:5173", true)).toBe(403);
      expect(seen).toEqual([undefined, target, target, target]);
      expect(await send("/api/business-failure", "GET")).toBe(500);
      expect(responseHeaders["x-anchor-connection"]).toBeUndefined();

      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      expect(await send("/api/test", "GET")).toBe(502);
      expect(responseHeaders["x-anchor-connection"]).toBe("upstream-unavailable");
      expect(responseHeaders["cache-control"]).toBe("no-store");
      expect(await send("/auth/session", "POST", "http://127.0.0.1:5173")).toBe(502);
      expect(responseHeaders["x-anchor-connection"]).toBe("upstream-unavailable");
      expect(await send("/auth/session", "POST", "https://evil.example")).toBe(404);
      expect(responseHeaders["x-anchor-connection"]).toBeUndefined();
    } finally {
      await vite.close();
      if (upstream.listening) await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
});
