export const LONGPORT_HOSTED_URL = "https://mcp.longbridge.cn/mcp";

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
  "filings",
  "filing_detail",
  "news",
  "news_detail",
  "company_profile",
  "financial_report",
  "financial_report_latest",
  "financial_report_key_metrics",
  "valuations",
  "dividends",
  "fund_holdings",
  "shareholders",
  "executives",
  "corp_action",
  "earnings_calendar",
  "dividend_calendar",
  "ipo_calendar",
  "split_calendar",
  "macro_calendar",
  "analyst_rating",
  "index_components",
  "market_status",
  "trading_stats",
  "news_search",
  "stock_positions",
  "fund_positions",
  "account_balance",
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

export const FUYAO_DEFAULT_ENDPOINT_URL = "https://fuyao.aicubes.cn/mcp/a-share";
export const FUYAO_ALLOWED_HOST = "fuyao.aicubes.cn";
export const FUYAO_TOOL_PREFIX = "ths_fuyao_" as const;
export const MAX_FUYAO_TOOLS = 40;

const FUYAO_MAX_URL_LENGTH = 256;
const FUYAO_MAX_PATHNAME_LENGTH = 128;
const FUYAO_PATHNAME_RE = /^\/mcp\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const FUYAO_API_KEY_RE = /^[\x21-\x7e]{1,512}$/;
const FUYAO_TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const FUYAO_DENIED_SUBSTRINGS = [
  "order",
  "orders",
  "trade",
  "trading",
  "buy",
  "sell",
  "entrust",
  "weituo",
  "xiadan",
  "chedan",
  "liquidate",
  "redeem",
  "subscribe",
  "purchase",
  "borrow",
  "repay",
  "transfer",
  "withdraw",
  "deposit",
  "cancel",
  "delete",
  "remove",
  "modify",
  "update",
  "create",
  "place",
  "submit",
  "execute",
  "rebalance",
  "pay",
  "send",
  "write",
  "close_position",
  "open_position",
  "mutate",
  "revoke",
  "reset",
  "upsert",
  "swap",
  "sign",
] as const;

const FUYAO_DENIED_PREFIX_STEMS = ["set", "post", "put", "patch"] as const;

const FUYAO_DENIED_TOKEN_SET: ReadonlySet<string> = new Set([
  ...FUYAO_DENIED_SUBSTRINGS,
  ...FUYAO_DENIED_PREFIX_STEMS,
]);

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

/**
 * Strictly validates an optional THS Fuyao Streamable HTTP endpoint URL.
 * Enforces HTTPS, exact official host `fuyao.aicubes.cn` (no port, no trailing dot,
 * no embedded credentials, no query/hash), and a normalized `/mcp/...` pathname
 * with no traversal or encoded segments.
 */
export function validateFuyaoEndpointUrl(rawUrl: string): URL {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > FUYAO_MAX_URL_LENGTH ||
    hasControlOrWhitespace(rawUrl)
  ) {
    throw new Error("Invalid Fuyao endpoint URL");
  }

  if (
    rawUrl.includes("?") ||
    rawUrl.includes("#") ||
    rawUrl.includes("\\") ||
    rawUrl.includes("..") ||
    rawUrl.includes("%")
  ) {
    throw new Error("Invalid Fuyao endpoint URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid Fuyao endpoint URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Fuyao endpoint URL must use HTTPS");
  }
  if (parsed.hostname.toLowerCase() !== FUYAO_ALLOWED_HOST) {
    throw new Error(`Fuyao endpoint host must be ${FUYAO_ALLOWED_HOST}`);
  }
  if (
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("Fuyao endpoint URL must not contain port, credentials, query, or hash");
  }

  // Reject explicit default port (:443) or unnormalized dot segments such as `/mcp/./a`
  const afterScheme = rawUrl.slice("https://".length);
  const slashIndex = afterScheme.indexOf("/");
  if (slashIndex === -1) {
    throw new Error("Fuyao endpoint URL must include a /mcp/... path");
  }
  const rawAuthority = afterScheme.slice(0, slashIndex);
  const rawPath = afterScheme.slice(slashIndex);
  if (rawAuthority.toLowerCase() !== FUYAO_ALLOWED_HOST || rawPath !== parsed.pathname) {
    throw new Error("Invalid Fuyao endpoint URL");
  }

  if (
    parsed.pathname.length > FUYAO_MAX_PATHNAME_LENGTH ||
    !FUYAO_PATHNAME_RE.test(parsed.pathname)
  ) {
    throw new Error("Fuyao endpoint pathname must match /mcp/<segment>...");
  }

  return parsed;
}

/**
 * Validates a Fuyao API key for safe HTTP header transmission (printable ASCII only,
 * 1..512 chars, rejecting CR/LF, whitespace, control characters, and non-ASCII).
 */
export function validateFuyaoApiKey(rawKey: string): string {
  if (typeof rawKey !== "string" || !FUYAO_API_KEY_RE.test(rawKey)) {
    throw new Error("Invalid Fuyao API key: must be 1-512 printable ASCII characters");
  }
  return rawKey;
}

function splitToolNameTokens(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/)
    .filter((token) => token.length > 0);
}

/**
 * Defense-in-depth read-only filter for upstream THS Fuyao MCP tool names.
 * Enforces strict identifier characters/length and rejects write, trading,
 * funding, or mutation stems across both lowercase substrings and split tokens.
 */
export function isFuyaoToolAllowed(toolName: string): boolean {
  if (typeof toolName !== "string" || !FUYAO_TOOL_NAME_RE.test(toolName)) {
    return false;
  }

  const lower = toolName.toLowerCase();
  const tokens = splitToolNameTokens(toolName);
  const normalizedSnake = tokens.join("_");

  for (const token of tokens) {
    if (FUYAO_DENIED_TOKEN_SET.has(token)) {
      return false;
    }
  }

  for (const denied of FUYAO_DENIED_SUBSTRINGS) {
    if (lower.includes(denied) || normalizedSnake.includes(denied)) {
      return false;
    }
  }

  return true;
}
