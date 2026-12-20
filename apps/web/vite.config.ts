import { URL, fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { type ProxyOptions, defineConfig } from "vite";

const DEV_HOST = "127.0.0.1:5173";

export function createBridgeProxy(port = process.env.ANCHOR_BRIDGE_PORT ?? "3847") {
  if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("ANCHOR_BRIDGE_PORT must be an integer between 1 and 65535");
  }
  const target = `http://127.0.0.1:${Number(port)}`;
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    configure(proxyServer) {
      proxyServer.on("error", (_error, _req, res) => {
        // Only proxy transport failures get this marker, never Bridge business errors.
        if ("req" in res && !res.headersSent && !res.writableEnded) {
          res
            .writeHead(502, {
              "X-Anchor-Connection": "upstream-unavailable",
              "Cache-Control": "no-store",
            })
            .end();
        }
      });
    },
    bypass(req, res) {
      const origin = req.headers.origin;
      const requireOrigin = !res || (req.method !== "GET" && req.method !== "HEAD");
      if (
        req.headers.host !== DEV_HOST ||
        (origin === undefined ? requireOrigin : origin !== `http://${DEV_HOST}`)
      ) {
        return false;
      }
      if (origin !== undefined) req.headers.origin = target;
    },
  };
  return {
    "/api": proxy,
    "/auth": proxy,
    "/ws": { ...proxy, ws: true },
  };
}

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: createBridgeProxy(),
  },
});
