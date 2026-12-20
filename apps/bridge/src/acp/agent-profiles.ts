import { constants, accessSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { NormalizedErrorCode, PreflightAgent } from "@anchor/shared";

export const AGENTS_CONFIG_ENV_PATH = "ANCHOR_AGENTS_PATH";

export type AgentMcpTransport = "http" | "stdio";

export interface LocalAgentProfile {
  id: string;
  name: string;
  command: string;
  args: string[];
  fallbackCommands?: string[];
  mcpTransport: AgentMcpTransport;
  quotaErrorPatterns: string[];
  authenticatedHint?: string;
}

export interface DetectedAgent extends PreflightAgent {
  mcpTransport: AgentMcpTransport;
  resolvedCommand: string;
  args: string[];
}

export interface LoadAgentProfilesOptions {
  configPath?: string;
}

export interface DetectAvailableAgentsOptions {
  configPath?: string;
  profiles?: readonly LocalAgentProfile[];
  pathEnv?: string;
  isExecutable?: (filePath: string) => boolean;
}

export interface ClassifyAgentErrorOptions {
  configPath?: string;
  profiles?: readonly LocalAgentProfile[];
}

const DEFAULT_QUOTA_OR_AUTH_PATTERNS: readonly string[] = [
  "rate\\s*limit",
  "quota",
  "usage\\s*limit",
  "insufficient_quota",
  "resource_exhausted",
  "\\b429\\b",
  "too\\s+many\\s+requests",
  "unauthenticated",
  "unauthorized",
  "\\b401\\b",
  "login\\s+required",
  "not\\s+logged\\s+in",
  "token\\s+expired",
  "auth(?:entication)?\\s*(?:error|failed|expired|required)",
];

const DATA_SOURCE_ERROR_PATTERNS: readonly RegExp[] = [
  /\bDATA_SOURCE_ERROR\b/i,
  /\bdata_gap\b/i,
  /\bsec[\s_-]*edgar\b/i,
  /\bsec\.gov\b/i,
  /\bsec_(?:company_facts|filings)\b/i,
  /\byahoo[\s_-]*(?:finance|quote|price_history)\b/i,
  /\blongport\b/i,
  /\blongbridge\b/i,
  /\b(?:upstream|external)\s+(?:data\s*source|provider|market\s*data|mcp)\b/i,
  /\bdata\s*source\s+(?:error|failed|unavailable|timeout|rate\s*limit)\b/i,
];

export const DEFAULT_AGENT_PROFILES: readonly LocalAgentProfile[] = [
  {
    id: "agy",
    name: "Antigravity (agy)",
    command: "agy",
    args: ["acp", "--stdio", "--sandbox"],
    mcpTransport: "http",
    quotaErrorPatterns: [
      "rate\\s*limit",
      "quota",
      "resource_exhausted",
      "\\b429\\b",
      "too\\s+many\\s+requests",
      "unauthenticated",
      "unauthorized",
      "\\b401\\b",
      "\\b403\\b",
      "login\\s+required",
      "not\\s+logged\\s+in",
      "auth(?:entication)?\\s*(?:error|failed|expired|required)",
    ],
    authenticatedHint: "请确认已在本机登录 agy 并持有有效订阅额度",
  },
  {
    id: "codex",
    name: "Codex CLI",
    command: "codex-acp",
    args: [],
    mcpTransport: "stdio",
    quotaErrorPatterns: [
      "rate\\s*limit",
      "quota",
      "usage\\s*limit",
      "insufficient_quota",
      "\\b429\\b",
      "too\\s+many\\s+requests",
      "unauthenticated",
      "unauthorized",
      "\\b401\\b",
      "login\\s+required",
      "not\\s+logged\\s+in",
      "token\\s+expired",
      "auth(?:entication)?\\s*(?:error|failed|expired|required)",
    ],
    authenticatedHint: "请确认已在本机登录 codex 并持有有效订阅额度",
  },
];

function cloneProfile(profile: LocalAgentProfile): LocalAgentProfile {
  const cloned: LocalAgentProfile = {
    id: profile.id,
    name: profile.name,
    command: profile.command,
    args: [...profile.args],
    mcpTransport: profile.mcpTransport,
    quotaErrorPatterns: [...profile.quotaErrorPatterns],
  };
  if (profile.fallbackCommands !== undefined) {
    cloned.fallbackCommands = [...profile.fallbackCommands];
  }
  if (profile.authenticatedHint !== undefined) {
    cloned.authenticatedHint = profile.authenticatedHint;
  }
  return cloned;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalNonEmptyString(
  obj: Record<string, unknown>,
  field: string,
  scope: string,
): string | undefined {
  const value = obj[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid agent profile field "${scope}.${field}": expected non-empty string`);
  }
  return value.trim();
}

function readOptionalStringArray(
  obj: Record<string, unknown>,
  field: string,
  scope: string,
): string[] | undefined {
  const value = obj[field];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`Invalid agent profile field "${scope}.${field}": expected string array`);
  }
  return [...value];
}

function readOptionalTransport(
  obj: Record<string, unknown>,
  scope: string,
): AgentMcpTransport | undefined {
  const value = obj.mcpTransport;
  if (value === undefined) {
    return undefined;
  }
  if (value !== "http" && value !== "stdio") {
    throw new Error(
      `Invalid agent profile field "${scope}.mcpTransport": expected "http" or "stdio"`,
    );
  }
  return value;
}

interface ParsedOverrideEntry {
  id: string;
  name?: string;
  command?: string;
  args?: string[];
  fallbackCommands?: string[];
  mcpTransport?: AgentMcpTransport;
  quotaErrorPatterns?: string[];
  authenticatedHint?: string;
}

function parseOverrideObject(
  raw: Record<string, unknown>,
  fallbackId?: string,
): ParsedOverrideEntry {
  const idFromField = readOptionalNonEmptyString(raw, "id", fallbackId ?? "agent");
  const id = idFromField ?? fallbackId;
  if (id === undefined || id.trim().length === 0) {
    throw new Error('Invalid agent profile entry: missing non-empty "id"');
  }

  const scope = `agents.${id}`;
  const entry: ParsedOverrideEntry = { id };

  const name = readOptionalNonEmptyString(raw, "name", scope);
  if (name !== undefined) {
    entry.name = name;
  }

  const command = readOptionalNonEmptyString(raw, "command", scope);
  if (command !== undefined) {
    entry.command = command;
  }

  const args = readOptionalStringArray(raw, "args", scope);
  if (args !== undefined) {
    entry.args = args;
  }

  const fallbackCommands = readOptionalStringArray(raw, "fallbackCommands", scope);
  if (fallbackCommands !== undefined) {
    entry.fallbackCommands = fallbackCommands;
  }

  const mcpTransport = readOptionalTransport(raw, scope);
  if (mcpTransport !== undefined) {
    entry.mcpTransport = mcpTransport;
  }

  const quotaErrorPatterns = readOptionalStringArray(raw, "quotaErrorPatterns", scope);
  if (quotaErrorPatterns !== undefined) {
    entry.quotaErrorPatterns = quotaErrorPatterns;
  }

  const authenticatedHint = readOptionalNonEmptyString(raw, "authenticatedHint", scope);
  if (authenticatedHint !== undefined) {
    entry.authenticatedHint = authenticatedHint;
  }

  return entry;
}

function parseOverridesDocument(raw: unknown): ParsedOverrideEntry[] {
  if (Array.isArray(raw)) {
    return raw.map((item, idx) => {
      if (!isPlainObject(item)) {
        throw new Error(`Invalid agents config entry at index ${idx}: expected object`);
      }
      return parseOverrideObject(item);
    });
  }

  if (isPlainObject(raw)) {
    if (Array.isArray(raw.agents)) {
      return raw.agents.map((item, idx) => {
        if (!isPlainObject(item)) {
          throw new Error(`Invalid agents config entry at agents[${idx}]: expected object`);
        }
        return parseOverrideObject(item);
      });
    }

    const entries: ParsedOverrideEntry[] = [];
    for (const [key, value] of Object.entries(raw)) {
      if (!isPlainObject(value)) {
        throw new Error(`Invalid agents config entry "${key}": expected object`);
      }
      entries.push(parseOverrideObject(value, key));
    }
    return entries;
  }

  throw new Error("Invalid agents config file: root must be an array or object");
}

function mergeProfile(
  existing: LocalAgentProfile | undefined,
  override: ParsedOverrideEntry,
): LocalAgentProfile {
  if (existing !== undefined) {
    const merged = cloneProfile(existing);
    if (override.name !== undefined) {
      merged.name = override.name;
    }
    if (override.command !== undefined) {
      merged.command = override.command;
    }
    if (override.args !== undefined) {
      merged.args = [...override.args];
    }
    if (override.fallbackCommands !== undefined) {
      merged.fallbackCommands = [...override.fallbackCommands];
    }
    if (override.mcpTransport !== undefined) {
      merged.mcpTransport = override.mcpTransport;
    }
    if (override.quotaErrorPatterns !== undefined) {
      merged.quotaErrorPatterns = [...override.quotaErrorPatterns];
    }
    if (override.authenticatedHint !== undefined) {
      merged.authenticatedHint = override.authenticatedHint;
    }
    return merged;
  }

  if (override.command === undefined) {
    throw new Error(`Custom agent profile "${override.id}" must specify a non-empty "command"`);
  }

  const created: LocalAgentProfile = {
    id: override.id,
    name: override.name ?? override.id,
    command: override.command,
    args: override.args ? [...override.args] : [],
    mcpTransport: override.mcpTransport ?? "stdio",
    quotaErrorPatterns: override.quotaErrorPatterns
      ? [...override.quotaErrorPatterns]
      : [...DEFAULT_QUOTA_OR_AUTH_PATTERNS],
  };
  if (override.fallbackCommands !== undefined) {
    created.fallbackCommands = [...override.fallbackCommands];
  }
  if (override.authenticatedHint !== undefined) {
    created.authenticatedHint = override.authenticatedHint;
  }
  return created;
}

export function resolveAgentsConfigPath(explicitPath?: string): string {
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    return explicitPath.trim();
  }
  const envPath = process.env[AGENTS_CONFIG_ENV_PATH];
  if (envPath !== undefined && envPath.trim().length > 0) {
    return envPath.trim();
  }
  return join(homedir(), ".anchor", "agents.json");
}

export function loadAgentProfiles(options?: LoadAgentProfilesOptions): LocalAgentProfile[] {
  const byId = new Map<string, LocalAgentProfile>();
  for (const profile of DEFAULT_AGENT_PROFILES) {
    byId.set(profile.id, cloneProfile(profile));
  }

  const configPath = resolveAgentsConfigPath(options?.configPath);
  if (!existsSync(configPath)) {
    return Array.from(byId.values());
  }

  const content = readFileSync(configPath, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error(`Invalid agents config file "${configPath}": failed to parse JSON`);
  }

  const overrides = parseOverridesDocument(raw);
  for (const override of overrides) {
    const merged = mergeProfile(byId.get(override.id), override);
    byId.set(merged.id, merged);
  }

  return Array.from(byId.values());
}

export function getAgentProfile(
  agentId: string,
  options?: LoadAgentProfilesOptions,
): LocalAgentProfile | undefined {
  return loadAgentProfiles(options).find((profile) => profile.id === agentId);
}

function defaultIsExecutable(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) {
      return false;
    }
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolvePathCommand(
  command: string,
  pathEnv: string,
  isExecutable = defaultIsExecutable,
): string | undefined {
  const pathDirs = pathEnv
    .split(delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  return resolveExecutableCommand(command, pathDirs, isExecutable);
}

/**
 * Finds the real Codex executable for the ACP adapter without reading any auth
 * material. ChatGPT Desktop currently ships one outside PATH, while npm
 * installs may expose a generated hidden shim instead of a `codex` symlink.
 */
export function resolveCodexAcpExecutable(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    const entry = require.resolve("@agentclientprotocol/codex-acp");
    return defaultIsExecutable(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

export function resolveCodexExecutable(options?: {
  pathEnv?: string;
  explicitPath?: string;
  isExecutable?: (filePath: string) => boolean;
}): string | undefined {
  const isExecutable = options?.isExecutable ?? defaultIsExecutable;
  const explicit = options?.explicitPath ?? process.env.CODEX_PATH;
  if (explicit !== undefined) {
    return isExecutable(explicit) ? explicit : undefined;
  }

  const pathEnv = options?.pathEnv ?? process.env.PATH ?? "";
  const fromPath = resolvePathCommand("codex", pathEnv, isExecutable);
  if (fromPath !== undefined) {
    return fromPath;
  }

  const pathDirs = pathEnv
    .split(delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  for (const directory of pathDirs) {
    try {
      const generatedShim = readdirSync(directory)
        .filter((name) => /^\\.codex-[A-Za-z0-9]+$/.test(name))
        .map((name) => join(directory, name))
        .find(isExecutable);
      if (generatedShim !== undefined) {
        return generatedShim;
      }
    } catch {
      // Ignore inaccessible PATH entries.
    }
  }

  const bundledCandidates = [
    join(
      homedir(),
      "Applications",
      "ChatGPT.app",
      "Contents",
      "Resources",
      "codex-cli",
      "bin",
      "codex",
    ),
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
  ];
  return bundledCandidates.find(isExecutable);
}

function resolveExecutableCommand(
  command: string,
  pathDirs: readonly string[],
  isExecutable: (filePath: string) => boolean,
): string | undefined {
  if (command.includes("/") || command.includes("\\")) {
    return isExecutable(command) ? command : undefined;
  }

  for (const dir of pathDirs) {
    const candidate = join(dir, command);
    if (isExecutable(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

export function detectAvailableAgents(options?: DetectAvailableAgentsOptions): DetectedAgent[] {
  const profiles =
    options?.profiles ??
    loadAgentProfiles(
      options?.configPath !== undefined ? { configPath: options.configPath } : undefined,
    );
  const pathEnv = options?.pathEnv ?? process.env.PATH ?? "";
  const pathDirs = pathEnv
    .split(delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const isExecutable = options?.isExecutable ?? defaultIsExecutable;

  return profiles.map((profile) => {
    const builtinCodex = profile.id === "codex" && profile.command === "codex-acp";
    const specialCodexAdapter = builtinCodex ? resolveCodexAcpExecutable() : undefined;
    const codexAvailable =
      builtinCodex && resolveCodexExecutable({ pathEnv, isExecutable }) !== undefined;
    // The runner never falls back to a PATH adapter for this profile.
    const candidates = builtinCodex ? [] : [profile.command, ...(profile.fallbackCommands ?? [])];
    let matchedCommand: string | undefined;
    let resolvedPath: string | undefined;

    if (specialCodexAdapter !== undefined) {
      matchedCommand = profile.command;
      resolvedPath = specialCodexAdapter;
    }

    for (const candidate of candidates) {
      if (resolvedPath !== undefined) break;
      const found = resolveExecutableCommand(candidate, pathDirs, isExecutable);
      if (found !== undefined) {
        matchedCommand = candidate;
        resolvedPath = found;
        break;
      }
    }

    const detected: DetectedAgent = {
      id: profile.id,
      name: profile.name,
      available: resolvedPath !== undefined && (!builtinCodex || codexAvailable),
      command: matchedCommand ?? profile.command,
      resolvedCommand: resolvedPath ?? profile.command,
      args: [...profile.args],
      mcpTransport: profile.mcpTransport,
    };

    if (profile.authenticatedHint !== undefined) {
      detected.authenticatedHint = profile.authenticatedHint;
    }

    return detected;
  });
}

function matchesAnyPattern(text: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    if (pattern.trim().length === 0) {
      continue;
    }
    try {
      if (new RegExp(pattern, "i").test(text)) {
        return true;
      }
    } catch {
      // Ignore malformed custom regex pattern and continue checking remaining patterns.
    }
  }
  return false;
}

export function classifyAgentError(
  agentId: string,
  errorText: string,
  options?: ClassifyAgentErrorOptions,
): NormalizedErrorCode {
  const normalized = errorText.trim();
  if (normalized.length === 0) {
    return "LOCAL_RUNTIME_ERROR";
  }

  for (const dataSourcePattern of DATA_SOURCE_ERROR_PATTERNS) {
    if (dataSourcePattern.test(normalized)) {
      return "DATA_SOURCE_ERROR";
    }
  }

  const profiles =
    options?.profiles ??
    loadAgentProfiles(
      options?.configPath !== undefined ? { configPath: options.configPath } : undefined,
    );
  const profile = profiles.find((item) => item.id === agentId);
  const quotaPatterns = profile?.quotaErrorPatterns ?? DEFAULT_QUOTA_OR_AUTH_PATTERNS;

  if (matchesAnyPattern(normalized, quotaPatterns)) {
    return "ENGINE_QUOTA_OR_AUTH";
  }

  return "LOCAL_RUNTIME_ERROR";
}
