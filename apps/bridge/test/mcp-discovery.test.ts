import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverLocalMcpServers,
  extractDiscoveredLongportCredentials,
} from "../src/config/mcp-discovery.js";

describe("mcp-discovery", () => {
  const tempDirs: string[] = [];

  function makeHome(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "anchor-mcp-discover-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("discovers Longbridge MCP from Cursor JSON and Codex TOML without leaking secrets", () => {
    const home = makeHome();
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    writeFileSync(
      path.join(home, ".cursor/mcp.json"),
      JSON.stringify({
        mcpServers: {
          "longport-mcp": {
            command: "longport-mcp",
            env: {
              LONGPORT_APP_KEY: "secret-key-1",
              LONGPORT_APP_SECRET: "secret-sec-2",
              LONGPORT_ACCESS_TOKEN: "secret-tok-3",
            },
          },
        },
      }),
    );

    mkdirSync(path.join(home, ".codex"), { recursive: true });
    writeFileSync(
      path.join(home, ".codex/config.toml"),
      ["[mcp_servers.longbridge]", 'url = "https://mcp.longportapp.com"', ""].join("\n"),
    );

    const discovered = discoverLocalMcpServers(home, {});
    expect(discovered.scannedAgents).toEqual(["Cursor", "Codex CLI"]);
    expect(discovered.longportCandidates).toHaveLength(2);

    const serialized = JSON.stringify(discovered);
    expect(serialized).not.toContain("secret-key-1");
    expect(serialized).not.toContain("secret-sec-2");
    expect(serialized).not.toContain("secret-tok-3");

    const cursorCandidate = discovered.longportCandidates.find((c) => c.sourceAgent === "Cursor");
    expect(cursorCandidate).toMatchObject({
      id: "cursor:longport-mcp",
      transport: "stdio",
      hasCredentials: true,
      importable: true,
    });

    const codexCandidate = discovered.longportCandidates.find((c) => c.sourceAgent === "Codex CLI");
    expect(codexCandidate).toMatchObject({
      id: "codex:longbridge",
      transport: "http",
      hasCredentials: false,
      importable: false,
    });

    const creds = extractDiscoveredLongportCredentials("cursor:longport-mcp", home, {});
    expect(creds).toEqual({
      appKey: "secret-key-1",
      appSecret: "secret-sec-2",
      accessToken: "secret-tok-3",
    });
  });
});
