import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

export type ShimFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface StdioShimOptions {
  mcpUrl?: string | undefined;
  input?: Readable | undefined;
  output?: Writable | undefined;
  errorOutput?: Writable | undefined;
  fetchImpl?: ShimFetchLike | undefined;
}

interface JsonRpcErrorFrame {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: Record<string, unknown>;
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractRequestId(parsed: unknown): { hasId: boolean; id: string | number | null } {
  if (!isPlainRecord(parsed) || !Object.hasOwn(parsed, "id")) {
    return { hasId: false, id: null };
  }
  const raw = parsed.id;
  if (typeof raw === "string" || typeof raw === "number" || raw === null) {
    return { hasId: true, id: raw };
  }
  return { hasId: true, id: null };
}

export function validateAnchorMcpUrl(rawUrl: string | undefined): string {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new Error("ANCHOR_MCP_URL environment variable is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid ANCHOR_MCP_URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new Error("ANCHOR_MCP_URL must use http://127.0.0.1:<port>/...");
  }
  return parsed.toString();
}

function writeJsonLine(output: Writable, payload: unknown): void {
  if (output.destroyed || output.writableEnded) {
    return;
  }
  const line = typeof payload === "string" ? payload : JSON.stringify(payload);
  output.write(`${line}\n`);
}

function buildHttpErrorFrame(
  id: string | number | null,
  status: number,
  bodyText: string,
): JsonRpcErrorFrame {
  let detail = bodyText.trim();
  let parsedBody: unknown;
  if (detail.length > 0) {
    try {
      parsedBody = JSON.parse(detail) as unknown;
      if (isPlainRecord(parsedBody)) {
        if (isPlainRecord(parsedBody.error) && typeof parsedBody.error.message === "string") {
          detail = parsedBody.error.message;
        } else if (typeof parsedBody.error === "string") {
          detail = parsedBody.error;
        }
      }
    } catch {
      // Keep raw text detail
    }
  }

  const message =
    detail.length > 0 ? `MCP HTTP error ${status}: ${detail}` : `MCP HTTP error ${status}`;

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32000,
      message,
      data: {
        status,
        ...(parsedBody !== undefined
          ? { body: parsedBody }
          : detail.length > 0
            ? { body: detail }
            : {}),
      },
    },
  };
}

function extractSseJsonMessages(bodyText: string): string[] {
  const messages: string[] = [];
  const lines = bodyText.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as unknown;
      messages.push(JSON.stringify(parsed));
    } catch {
      // Ignore non-JSON SSE data frames
    }
  }
  return messages;
}

async function forwardJsonRpcLine(
  line: string,
  mcpUrl: string,
  output: Writable,
  fetchImpl: ShimFetchLike,
): Promise<void> {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    writeJsonLine(output, {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32700,
        message: "Parse error: Invalid JSON",
      },
    } satisfies JsonRpcErrorFrame);
    return;
  }

  const { hasId, id } = extractRequestId(parsed);

  let response: Response;
  try {
    response = await fetchImpl(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(parsed),
    });
  } catch (error) {
    if (hasId) {
      const message = error instanceof Error ? error.message : String(error);
      writeJsonLine(output, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: `MCP HTTP transport error: ${message}`,
        },
      } satisfies JsonRpcErrorFrame);
    }
    return;
  }

  if (response.status === 202) {
    return;
  }

  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch (error) {
    if (hasId) {
      const message = error instanceof Error ? error.message : String(error);
      writeJsonLine(output, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: `MCP HTTP error ${response.status}: failed to read response body (${message})`,
          data: { status: response.status },
        },
      } satisfies JsonRpcErrorFrame);
    }
    return;
  }

  if (response.status !== 200) {
    if (hasId) {
      writeJsonLine(output, buildHttpErrorFrame(id, response.status, bodyText));
    }
    return;
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const sseMessages = extractSseJsonMessages(bodyText);
    for (const msg of sseMessages) {
      writeJsonLine(output, msg);
    }
    return;
  }

  const trimmedBody = bodyText.trim();
  if (trimmedBody.length === 0) {
    return;
  }

  try {
    const responseJson = JSON.parse(trimmedBody) as unknown;
    writeJsonLine(output, responseJson);
  } catch {
    if (hasId) {
      writeJsonLine(output, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: "MCP HTTP error 200: upstream returned non-JSON response",
          data: { status: 200, body: trimmedBody },
        },
      } satisfies JsonRpcErrorFrame);
    }
  }
}

/**
 * Runs the thin NDJSON stdio-to-HTTP JSON-RPC forwarding shim.
 * Reads `ANCHOR_MCP_URL` from `options.mcpUrl` or `process.env.ANCHOR_MCP_URL`.
 */
export async function runStdioShim(options: StdioShimOptions = {}): Promise<void> {
  const mcpUrl = validateAnchorMcpUrl(options.mcpUrl ?? process.env.ANCHOR_MCP_URL);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let buffer = "";
  let queue: Promise<void> = Promise.resolve();

  const enqueueLine = (line: string): void => {
    queue = queue.then(() => forwardJsonRpcLine(line, mcpUrl, output, fetchImpl));
  };

  await new Promise<void>((resolve) => {
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      while (true) {
        const newlineIdx = buffer.indexOf("\n");
        if (newlineIdx === -1) break;
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        enqueueLine(line);
      }
    };

    const finish = (): void => {
      if (buffer.trim().length > 0) {
        const trailing = buffer;
        buffer = "";
        enqueueLine(trailing);
      }
      void queue.finally(() => resolve());
    };

    input.on("data", onData);
    input.once("end", finish);
    input.once("close", finish);
    input.once("error", finish);
  });
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const onSignal = (): void => {
    process.stdin.pause();
    process.exit(0);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  runStdioShim().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[anchor-stdio-shim] ${message}\n`);
    process.exit(1);
  });
}
