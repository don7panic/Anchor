import { describe, expect, it } from "vitest";
import { parseCliArgs, runCli } from "../src/cli.js";

describe("Bridge-only bootstrap URL", () => {
  it.each([
    ["--web-url", "http://127.0.0.1:5173"],
    ["--web-url=http://127.0.0.1:5173"],
    ["--web-url=http://127.0.0.1:3848"],
    ["--web-url=https://evil.example"],
  ])("rejects removed frontend override %s before starting Bridge", async (...args) => {
    expect(() => parseCliArgs(args)).toThrow("Unknown CLI argument");
    await expect(runCli([...args, "--no-open"])).rejects.toThrow("Unknown CLI argument");
  });

  it("preserves original Bridge launch options", () => {
    expect(
      parseCliArgs(["--port=0", "--db", ":memory:", "--web-dist", "dist", "--no-open"]),
    ).toEqual({
      port: 0,
      dbPath: ":memory:",
      webDistDir: "dist",
      noOpen: true,
      help: false,
    });
  });
});
