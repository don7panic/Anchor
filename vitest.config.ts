import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["packages/**/test/**/*.test.ts", "apps/bridge/test/**/*.test.ts"],
        },
      },
      "apps/web/vitest.config.ts",
    ],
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
