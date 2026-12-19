import type { PermissionOptionKind, RequestPermissionResponse } from "@agentclientprotocol/sdk";

export const DEFAULT_ALLOWED_MCP_SERVER_NAME = "anchor";

const VALID_MCP_TOOL_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const MCP_DOUBLE_UNDERSCORE_RE = /^mcp__(.+?)__(.+)$/;

export interface PermissionOptionLike {
  optionId: string;
  name?: string | undefined;
  kind: PermissionOptionKind | string;
}

export interface PermissionToolCallLike {
  toolCallId?: string | undefined;
  name?: string | null | undefined;
  title?: string | null | undefined;
  kind?: string | null | undefined;
  args?: unknown;
  rawInput?: unknown;
}

export interface PermissionRequestLike {
  sessionId?: string | undefined;
  toolCall?: PermissionToolCallLike | null | undefined;
  options?: readonly PermissionOptionLike[] | null | undefined;
}

export interface PermissionGateOptions {
  allowedMcpServerName?: string;
  allowedToolNames?: ReadonlySet<string> | readonly string[];
}

export interface ToolDeniedPayload {
  toolName: string;
  reason: string;
  serverName?: string;
}

export interface PermissionEvaluationResult {
  allowed: boolean;
  decision: "allow" | "deny";
  toolName: string;
  serverName?: string;
  reason: string;
  response: RequestPermissionResponse;
  deniedEvent?: ToolDeniedPayload;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeAllowedServerName(raw?: string): string {
  if (raw === undefined) {
    return DEFAULT_ALLOWED_MCP_SERVER_NAME;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("allowedMcpServerName must be a non-empty string");
  }
  return trimmed;
}

function toAllowedToolSet(
  allowedToolNames?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> | undefined {
  if (allowedToolNames === undefined) {
    return undefined;
  }
  return allowedToolNames instanceof Set ? allowedToolNames : new Set(allowedToolNames);
}

export function selectPermissionResponse(
  allowed: boolean,
  options?: readonly PermissionOptionLike[] | null,
): RequestPermissionResponse {
  const list = options ?? [];
  const preferredKinds: readonly PermissionOptionKind[] = allowed
    ? ["allow_once", "allow_always"]
    : ["reject_once", "reject_always"];

  for (const kind of preferredKinds) {
    const matched = list.find((option) => option.kind === kind && option.optionId.length > 0);
    if (matched !== undefined) {
      return {
        outcome: {
          outcome: "selected",
          optionId: matched.optionId,
        },
      };
    }
  }

  return {
    outcome: {
      outcome: "cancelled",
    },
  };
}

function buildDenyResult(
  options: readonly PermissionOptionLike[] | null | undefined,
  toolName: string,
  reason: string,
  serverName?: string,
): PermissionEvaluationResult {
  const deniedEvent: ToolDeniedPayload =
    serverName !== undefined ? { toolName, reason, serverName } : { toolName, reason };
  const result: PermissionEvaluationResult = {
    allowed: false,
    decision: "deny",
    toolName,
    reason,
    response: selectPermissionResponse(false, options),
    deniedEvent,
  };
  if (serverName !== undefined) {
    result.serverName = serverName;
  }
  return result;
}

function buildAllowResult(
  options: readonly PermissionOptionLike[] | null | undefined,
  toolName: string,
  serverName: string,
): PermissionEvaluationResult {
  return {
    allowed: true,
    decision: "allow",
    toolName,
    serverName,
    reason: `Allowed Anchor MCP tool "${toolName}" on server "${serverName}"`,
    response: selectPermissionResponse(true, options),
  };
}

function readStrictNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    return undefined;
  }
  return value;
}

type DualKeyResult =
  | { status: "missing" }
  | { status: "ok"; value: string }
  | { status: "invalid" }
  | { status: "conflict" };

function readStrictDualKey(
  obj: Record<string, unknown>,
  primaryKey: string,
  secondaryKey: string,
): DualKeyResult {
  const hasPrimary = obj[primaryKey] !== undefined;
  const hasSecondary = obj[secondaryKey] !== undefined;

  if (!hasPrimary && !hasSecondary) {
    return { status: "missing" };
  }

  const primary = hasPrimary ? readStrictNonEmptyString(obj[primaryKey]) : undefined;
  const secondary = hasSecondary ? readStrictNonEmptyString(obj[secondaryKey]) : undefined;

  if (hasPrimary && hasSecondary) {
    if (primary === undefined || secondary === undefined || primary !== secondary) {
      return { status: "conflict" };
    }
    return { status: "ok", value: primary };
  }

  const value = hasPrimary ? primary : secondary;
  return value !== undefined ? { status: "ok", value } : { status: "invalid" };
}

type ParsedMcpArgsResult =
  | { ok: true; serverName: string; toolName: string }
  | { ok: false; toolName: string; reason: string; serverName?: string };

function parseCallMcpArgsObject(args: Record<string, unknown>): ParsedMcpArgsResult {
  const serverResult = readStrictDualKey(args, "ServerName", "serverName");
  const toolResult = readStrictDualKey(args, "ToolName", "toolName");
  const fallbackToolName = toolResult.status === "ok" ? toolResult.value : "call_mcp_tool";

  if (serverResult.status === "conflict") {
    return {
      ok: false,
      toolName: fallbackToolName,
      reason: "Conflicting ServerName and serverName in call_mcp_tool",
    };
  }
  if (serverResult.status !== "ok") {
    return {
      ok: false,
      toolName: fallbackToolName,
      reason: "Missing or invalid MCP ServerName in call_mcp_tool",
    };
  }

  if (toolResult.status === "conflict") {
    return {
      ok: false,
      toolName: "call_mcp_tool",
      serverName: serverResult.value,
      reason: "Conflicting ToolName and toolName in call_mcp_tool",
    };
  }
  if (toolResult.status !== "ok") {
    return {
      ok: false,
      toolName: "call_mcp_tool",
      serverName: serverResult.value,
      reason: "Missing or invalid MCP ToolName in call_mcp_tool",
    };
  }

  return {
    ok: true,
    serverName: serverResult.value,
    toolName: toolResult.value,
  };
}

function parseCallMcpToolCall(toolCall: PermissionToolCallLike): ParsedMcpArgsResult {
  const argsObj = isPlainObject(toolCall.args) ? toolCall.args : undefined;
  const rawInputObj = isPlainObject(toolCall.rawInput) ? toolCall.rawInput : undefined;

  if (argsObj === undefined) {
    if (rawInputObj === undefined) {
      return {
        ok: false,
        toolName: "call_mcp_tool",
        reason: "Missing MCP tool call arguments",
      };
    }
    return parseCallMcpArgsObject(rawInputObj);
  }

  if (rawInputObj === undefined) {
    return parseCallMcpArgsObject(argsObj);
  }

  const parsedArgs = parseCallMcpArgsObject(argsObj);
  if (!parsedArgs.ok) {
    return parsedArgs;
  }
  const parsedRawInput = parseCallMcpArgsObject(rawInputObj);
  if (!parsedRawInput.ok) {
    return parsedRawInput;
  }
  if (
    parsedArgs.serverName !== parsedRawInput.serverName ||
    parsedArgs.toolName !== parsedRawInput.toolName
  ) {
    return {
      ok: false,
      toolName: parsedArgs.toolName,
      serverName: parsedArgs.serverName,
      reason: "Conflicting MCP target between toolCall.args and toolCall.rawInput",
    };
  }
  return parsedArgs;
}

function evaluateMcpTarget(
  requestOptions: readonly PermissionOptionLike[] | null | undefined,
  serverName: string,
  toolName: string,
  allowedServerName: string,
  allowedTools: ReadonlySet<string> | undefined,
): PermissionEvaluationResult {
  if (serverName !== allowedServerName) {
    return buildDenyResult(
      requestOptions,
      toolName,
      `MCP server "${serverName}" is not allowed (expected "${allowedServerName}")`,
      serverName,
    );
  }

  if (toolName === "." || toolName === ".." || !VALID_MCP_TOOL_NAME_RE.test(toolName)) {
    return buildDenyResult(
      requestOptions,
      toolName,
      `Invalid MCP tool name "${toolName}"`,
      serverName,
    );
  }

  if (allowedTools !== undefined && !allowedTools.has(toolName)) {
    return buildDenyResult(
      requestOptions,
      toolName,
      `MCP tool "${toolName}" is not in the allowed tool list`,
      serverName,
    );
  }

  return buildAllowResult(requestOptions, toolName, serverName);
}

export function evaluatePermissionRequest(
  request: PermissionRequestLike,
  gateOptions?: PermissionGateOptions,
): PermissionEvaluationResult {
  const allowedServerName = normalizeAllowedServerName(gateOptions?.allowedMcpServerName);
  const allowedTools = toAllowedToolSet(gateOptions?.allowedToolNames);
  const toolCall = request.toolCall;
  const requestOptions = request.options;

  if (toolCall === undefined || toolCall === null) {
    return buildDenyResult(
      requestOptions,
      "unknown_tool",
      "Missing toolCall in permission request",
    );
  }

  const rawName = readNonEmptyString(toolCall.name);
  if (rawName === undefined) {
    const fallbackName = readNonEmptyString(toolCall.title) ?? "unknown_tool";
    return buildDenyResult(
      requestOptions,
      fallbackName,
      `Missing toolCall.name for "${fallbackName}"; denied by default`,
    );
  }

  if (rawName === "call_mcp_tool") {
    const parsed = parseCallMcpToolCall(toolCall);
    if (!parsed.ok) {
      return buildDenyResult(requestOptions, parsed.toolName, parsed.reason, parsed.serverName);
    }

    return evaluateMcpTarget(
      requestOptions,
      parsed.serverName,
      parsed.toolName,
      allowedServerName,
      allowedTools,
    );
  }

  const mcpPrefixMatch = MCP_DOUBLE_UNDERSCORE_RE.exec(rawName);
  if (mcpPrefixMatch !== null) {
    const serverName = mcpPrefixMatch[1];
    const toolName = mcpPrefixMatch[2];
    if (serverName !== undefined && toolName !== undefined) {
      return evaluateMcpTarget(
        requestOptions,
        serverName,
        toolName,
        allowedServerName,
        allowedTools,
      );
    }
  }

  const slashIdx = rawName.indexOf("/");
  if (slashIdx > 0) {
    const serverName = rawName.slice(0, slashIdx);
    const toolName = rawName.slice(slashIdx + 1);
    if (toolName.length > 0 && !toolName.includes("/")) {
      return evaluateMcpTarget(
        requestOptions,
        serverName,
        toolName,
        allowedServerName,
        allowedTools,
      );
    }
  }

  return buildDenyResult(
    requestOptions,
    rawName,
    `Native or non-Anchor tool "${rawName}" is denied by default`,
  );
}

export class PermissionGate {
  private readonly options: PermissionGateOptions;

  constructor(options: PermissionGateOptions = {}) {
    normalizeAllowedServerName(options.allowedMcpServerName);
    this.options = options;
  }

  evaluate(request: PermissionRequestLike): PermissionEvaluationResult {
    return evaluatePermissionRequest(request, this.options);
  }
}
