export const LONGPORT_TOOL_PREFIX = "longport_" as const;

export const LONGPORT_READONLY_ALLOWLIST = [
  "quote",
  "static_info",
  "candlesticks",
  "intraday",
  "depth",
  "brokers",
  "trades",
  "option_chain_expiry_date_list",
  "option_chain_info_by_date",
  "capital_flow",
  "capital_distribution",
  "market_temperature",
  "trading_session",
  "trading_days",
] as const;

export type LongportReadonlyToolName = (typeof LONGPORT_READONLY_ALLOWLIST)[number];

const LONGPORT_READONLY_ALLOWLIST_SET: ReadonlySet<string> = new Set(LONGPORT_READONLY_ALLOWLIST);

/**
 * Default-deny allowlist check for upstream `longport-mcp` tools.
 * Any tool not explicitly listed in `LONGPORT_READONLY_ALLOWLIST` (including
 * order placement, cancellation, replacement, or fund transfer tools) is rejected.
 */
export function isLongportToolAllowed(toolName: string): boolean {
  return LONGPORT_READONLY_ALLOWLIST_SET.has(toolName);
}

export interface McpServerPreset {
  readonly id: string;
  readonly name: string;
  readonly transport: "stdio";
  readonly command: string;
  readonly args: readonly string[];
  readonly toolPrefix: string;
  readonly allowlist: readonly string[];
  readonly requiredEnvVars: readonly string[];
}

export const longportMcpPreset: McpServerPreset = {
  id: "longport",
  name: "Longbridge OpenAPI (Read-Only)",
  transport: "stdio",
  command: "longport-mcp",
  args: [],
  toolPrefix: LONGPORT_TOOL_PREFIX,
  allowlist: LONGPORT_READONLY_ALLOWLIST,
  requiredEnvVars: ["LONGPORT_APP_KEY", "LONGPORT_APP_SECRET", "LONGPORT_ACCESS_TOKEN"],
};
