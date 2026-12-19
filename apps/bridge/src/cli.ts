#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_BRIDGE_PORT, startAnchorBridge } from "./index.js";

export interface CliOptions {
  port: number;
  dbPath?: string | undefined;
  noOpen: boolean;
  webDistDir?: string | undefined;
  help: boolean;
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 0 and 65535`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid --port value "${raw}": expected an integer between 0 and 65535`);
  }
  return parsed;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    port: DEFAULT_BRIDGE_PORT,
    noOpen: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg === "--no-open") {
      options.noOpen = true;
      continue;
    }

    if (arg === "--port") {
      const next = argv[++i];
      if (next === undefined) {
        throw new Error("Missing value for --port");
      }
      options.port = parsePort(next);
      continue;
    }

    if (arg.startsWith("--port=")) {
      options.port = parsePort(arg.slice("--port=".length));
      continue;
    }

    if (arg === "--db") {
      const next = argv[++i];
      if (next === undefined || next.trim().length === 0) {
        throw new Error("Missing value for --db");
      }
      options.dbPath = next;
      continue;
    }

    if (arg.startsWith("--db=")) {
      const value = arg.slice("--db=".length);
      if (value.trim().length === 0) {
        throw new Error("Missing value for --db");
      }
      options.dbPath = value;
      continue;
    }

    if (arg === "--web-dist") {
      const next = argv[++i];
      if (next === undefined || next.trim().length === 0) {
        throw new Error("Missing value for --web-dist");
      }
      options.webDistDir = next;
      continue;
    }

    if (arg.startsWith("--web-dist=")) {
      const value = arg.slice("--web-dist=".length);
      if (value.trim().length === 0) {
        throw new Error("Missing value for --web-dist");
      }
      options.webDistDir = value;
      continue;
    }

    throw new Error(`Unknown CLI argument: "${arg}"`);
  }

  return options;
}

function resolveDefaultWebDistDir(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(currentDir, "../../web/dist");
  return existsSync(candidate) ? candidate : undefined;
}

function openBrowserUrl(url: string): void {
  let command: string;
  let args: string[];

  if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // Ignore browser launch errors in headless environments.
    });
    child.unref();
  } catch {
    // Ignore browser launch errors in headless environments.
  }
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: anchor-bridge [options]",
      "",
      "Options:",
      `  --port <port>       Loopback port on 127.0.0.1 (default: ${DEFAULT_BRIDGE_PORT}, 0 for random)`,
      "  --db <path>         SQLite database file path (default: ~/.anchor/anchor.db)",
      "  --web-dist <path>   Static frontend dist directory (default: apps/web/dist if present)",
      "  --no-open           Do not open the Bootstrap URL in the default browser",
      "  -h, --help          Show this help message",
      "",
    ].join("\n"),
  );
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = parseCliArgs(argv);
  if (options.help) {
    printHelp();
    return;
  }

  const webDistDir = options.webDistDir ?? resolveDefaultWebDistDir();
  const bridge = await startAnchorBridge({
    port: options.port,
    ...(options.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
    ...(webDistDir !== undefined ? { webDistDir } : {}),
  });

  process.stdout.write(`Anchor Bridge listening on ${bridge.baseUrl}\n`);
  process.stdout.write(`One-time Bootstrap URL: ${bridge.bootstrapUrl}\n`);
  if (bridge.reconciledCount > 0) {
    process.stdout.write(
      `Reconciled ${bridge.reconciledCount} interrupted session(s) from previous run.\n`,
    );
  }

  if (!options.noOpen) {
    openBrowserUrl(bridge.bootstrapUrl);
  }

  let shuttingDown = false;
  const handleShutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(`\nReceived ${signal}, shutting down Anchor Bridge...\n`);
    void bridge
      .close()
      .then(() => {
        process.exit(0);
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`Error during shutdown: ${message}\n`);
        process.exit(1);
      });
  };

  process.once("SIGINT", handleShutdown);
  process.once("SIGTERM", handleShutdown);
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  void runCli().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Anchor Bridge failed to start: ${message}\n`);
    process.exit(1);
  });
}
