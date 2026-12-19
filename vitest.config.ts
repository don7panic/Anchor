import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/test/**/*.test.ts", "apps/**/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: [
        "packages/shared/src/citations.ts",
        "apps/bridge/src/db/repository.ts",
        "apps/bridge/src/mcp/passthrough-proxy.ts",
        "apps/bridge/src/mcp/references.ts",
        "apps/bridge/src/acp/permission-gate.ts",
        "apps/bridge/src/orchestrator/run-manager.ts",
      ],
      thresholds: {
        branches: 85,
      },
    },
  },
});
