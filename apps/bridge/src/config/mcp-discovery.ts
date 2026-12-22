import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiscoveredMcpServer, McpDiscoveryResponse } from "@anchor/shared";

import { type StoredCredentials, credentialValues } from "./credentials.js";
import { LONGPORT_HOSTED_URL } from "./mcp-presets.js";

interface RawLongportCandidate {
  meta: DiscoveredMcpServer;
  credentials?: {
    appKey: string;
    appSecret: string;
    accessToken: string;
  };
}

interface AgentConfigSource {
  id: string;
  agent: string;
  relativePath: string;
  format: "json" | "toml";
}

const AGENT_CONFIG_SOURCES: readonly AgentConfigSource[] = [
  { id: "claude-code", agent: "Claude Code", relativePath: ".claude.json", format: "json" },
  {
    id: "claude-settings",
    agent: "Claude Code",
    relativePath: ".claude/settings.json",
    format: "json",
  },
  {
    id: "claude-desktop",
    agent: "Claude Desktop",
    relativePath: "Library/Application Support/Claude/claude_desktop_config.json",
    format: "json",
  },
  { id: "cursor", agent: "Cursor", relativePath: ".cursor/mcp.json", format: "json" },
  { id: "codex", agent: "Codex CLI", relativePath: ".codex/config.toml", format: "toml" },
  {
    id: "antigravity",
    agent: "Antigravity",
    relativePath: ".gemini/antigravity/mcp_config.json",
    format: "json",
  },
  { id: "gemini-cli", agent: "Gemini CLI", relativePath: ".gemini/settings.json", format: "json" },
  {
    id: "opencode",
    agent: "OpenCode",
    relativePath: ".config/opencode/opencode.json",
    format: "json",
  },
  {
    id: "windsurf",
    agent: "Windsurf",
    relativePath: ".codeium/windsurf/mcp_config.json",
    format: "json",
  },
];

const LONGPORT_RE = /longport|longbridge/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isBinaryOnPath(binary: string): boolean {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    execFileSync(cmd, [binary], { stdio: "ignore", timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function extractEnvCreds(
  env: Record<string, unknown> | undefined,
): RawLongportCandidate["credentials"] | undefined {
  if (!env) return undefined;
  const appKey = readString(env.LONGPORT_APP_KEY);
  const appSecret = readString(env.LONGPORT_APP_SECRET);
  const accessToken = readString(env.LONGPORT_ACCESS_TOKEN);
  if (appKey && appSecret && accessToken) {
    return { appKey, appSecret, accessToken };
  }
  return undefined;
}

function parseJsonMcpServers(source: AgentConfigSource, fullPath: string): RawLongportCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const rawServers = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : isRecord(parsed.mcp)
      ? parsed.mcp
      : isRecord(parsed.mcp_servers)
        ? parsed.mcp_servers
        : null;
  if (!rawServers) return [];

  const results: RawLongportCandidate[] = [];
  for (const [serverName, entry] of Object.entries(rawServers)) {
    if (!isRecord(entry)) continue;
    const command = readString(entry.command);
    const url = readString(entry.url) ?? readString(entry.serverUrl) ?? readString(entry.baseUrl);
    const argsText = Array.isArray(entry.args) ? entry.args.join(" ") : "";
    if (
      !LONGPORT_RE.test(serverName) &&
      !LONGPORT_RE.test(command ?? "") &&
      !LONGPORT_RE.test(argsText) &&
      !LONGPORT_RE.test(url ?? "")
    ) {
      continue;
    }

    const env = isRecord(entry.env) ? entry.env : undefined;
    const credentials = extractEnvCreds(env);
    const transport: "stdio" | "http" | "sse" = url
      ? url.includes("sse") || readString(entry.type) === "sse"
        ? "sse"
        : "http"
      : "stdio";

    results.push({
      meta: {
        id: `${source.id}:${serverName}`,
        sourceAgent: source.agent,
        sourcePath: `~/${source.relativePath}`,
        serverName,
        transport,
        ...(command ? { command } : {}),
        ...(url ? { url } : {}),
        hasCredentials: Boolean(credentials),
        importable:
          Boolean(credentials) && transport === "stdio" && command === "longport-mcp" && !argsText,
      },
      ...(credentials ? { credentials } : {}),
    });
  }
  return results;
}

function parseCodexTomlMcpServers(
  source: AgentConfigSource,
  fullPath: string,
): RawLongportCandidate[] {
  let content: string;
  try {
    content = readFileSync(fullPath, "utf8");
  } catch {
    return [];
  }

  const servers = new Map<
    string,
    { command?: string; url?: string; customArgs?: boolean; env: Record<string, string> }
  >();
  let currentServer: string | null = null;
  let inEnv = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const sectionMatch = /^\[mcp_servers\.([^\].]+)(?:\.(env))?\]$/.exec(line);
    if (sectionMatch) {
      currentServer = (sectionMatch[1] as string).replace(/^["']|["']$/g, "");
      inEnv = sectionMatch[2] === "env";
      if (!servers.has(currentServer)) {
        servers.set(currentServer, { env: {} });
      }
      continue;
    }
    if (line.startsWith("[")) {
      currentServer = null;
      inEnv = false;
      continue;
    }
    if (!currentServer) continue;

    if (!inEnv && /^args\s*=/.test(line)) {
      const entry = servers.get(currentServer);
      if (entry) entry.customArgs = !/^args\s*=\s*\[\s*\]\s*(?:#.*)?$/.test(line);
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/.exec(line);
    if (!kvMatch) continue;
    const key = kvMatch[1] as string;
    const val = kvMatch[2] as string;
    const entry = servers.get(currentServer);
    if (!entry) continue;

    if (inEnv) {
      entry.env[key] = val;
    } else if (key === "command") {
      entry.command = val;
    } else if (key === "url") {
      entry.url = val;
    }
  }

  const results: RawLongportCandidate[] = [];
  for (const [serverName, entry] of servers.entries()) {
    if (
      !LONGPORT_RE.test(serverName) &&
      !LONGPORT_RE.test(entry.command ?? "") &&
      !LONGPORT_RE.test(entry.url ?? "")
    ) {
      continue;
    }
    const credentials = extractEnvCreds(entry.env);
    const transport: "stdio" | "http" | "sse" = entry.url ? "http" : "stdio";
    results.push({
      meta: {
        id: `${source.id}:${serverName}`,
        sourceAgent: source.agent,
        sourcePath: `~/${source.relativePath}`,
        serverName,
        transport,
        ...(entry.command ? { command: entry.command } : {}),
        ...(entry.url ? { url: entry.url } : {}),
        hasCredentials: Boolean(credentials),
        importable:
          Boolean(credentials) &&
          transport === "stdio" &&
          entry.command === "longport-mcp" &&
          !entry.customArgs,
      },
      ...(credentials ? { credentials } : {}),
    });
  }
  return results;
}

function scanCandidates(
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): {
  scannedAgents: string[];
  candidates: RawLongportCandidate[];
} {
  const scannedSet = new Set<string>();
  const candidates: RawLongportCandidate[] = [];

  for (const source of AGENT_CONFIG_SOURCES) {
    const fullPath = path.join(homeDir, source.relativePath);
    if (!existsSync(fullPath)) continue;
    scannedSet.add(source.agent);
    const found =
      source.format === "toml"
        ? parseCodexTomlMcpServers(source, fullPath)
        : parseJsonMcpServers(source, fullPath);
    candidates.push(...found);
  }

  const envCreds = extractEnvCreds(env);
  if (envCreds) {
    scannedSet.add("Shell Env");
    candidates.push({
      meta: {
        id: "env:longport",
        sourceAgent: "本机环境变量",
        sourcePath: "LONGPORT_*",
        serverName: "longport-mcp",
        transport: "stdio",
        command: "longport-mcp",
        hasCredentials: true,
        importable: true,
      },
      credentials: envCreds,
    });
  }

  return {
    scannedAgents: [...scannedSet],
    candidates,
  };
}

function safeCandidate(
  candidate: RawLongportCandidate,
  secrets: readonly string[],
): DiscoveredMcpServer {
  const meta = candidate.meta;
  // Configuration strings are untrusted and can contain credentials even in a path or server name.
  const knownName =
    ["longport", "longport-mcp", "longbridge"].includes(meta.serverName) &&
    !secrets.some((secret) => meta.id.includes(secret));
  const id = knownName
    ? meta.id
    : `candidate:${createHash("sha256").update(meta.id).digest("hex")}`;
  return {
    id,
    sourceAgent: meta.sourceAgent,
    sourcePath: meta.sourcePath,
    serverName: knownName ? meta.serverName : "Longbridge",
    transport: meta.transport,
    ...(meta.command === "longport-mcp" ? { command: "longport-mcp" } : {}),
    ...(meta.url === LONGPORT_HOSTED_URL || meta.url === "https://mcp.longportapp.com"
      ? { url: LONGPORT_HOSTED_URL }
      : {}),
    hasCredentials: meta.hasCredentials,
    importable: meta.importable,
  };
}

function safeCandidates(homeDir: string, env: NodeJS.ProcessEnv, credentials: StoredCredentials) {
  const { scannedAgents, candidates } = scanCandidates(homeDir, env);
  const secrets = [
    ...credentialValues(credentials),
    ...candidates.flatMap((candidate) => Object.values(candidate.credentials ?? {})),
  ];
  return {
    scannedAgents,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      meta: safeCandidate(candidate, secrets),
    })),
  };
}

export function discoverLocalMcpServers(
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  credentials: StoredCredentials = {},
): McpDiscoveryResponse {
  const { scannedAgents, candidates } = safeCandidates(homeDir, env, credentials);
  return {
    longportBinaryFound: isBinaryOnPath("longport-mcp"),
    scannedAgents,
    longportCandidates: candidates.map((c) => c.meta),
  };
}

export function extractDiscoveredLongportCredentials(
  candidateId: string,
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  credentials: StoredCredentials = {},
): { appKey: string; appSecret: string; accessToken: string } | null {
  const { candidates } = safeCandidates(homeDir, env, credentials);
  const match = candidates.find((c) => c.meta.id === candidateId && c.meta.importable);
  return match?.credentials ?? null;
}
