import { DataSourceError } from "./data-source-error.js";
import {
  type HostThrottleKey,
  type PerHostRateLimiter,
  defaultRateLimiter,
} from "./rate-limiter.js";

export const DEFAULT_SAFE_FETCH_TIMEOUT_MS = 8_000;
export const DEFAULT_SAFE_FETCH_MAX_BYTES = 4 * 1024 * 1024;

export const HOST_TO_THROTTLE_KEY: ReadonlyMap<string, HostThrottleKey> = new Map<
  string,
  HostThrottleKey
>([
  ["qt.gtimg.cn", "tencent"],
  ["web.ifzq.gtimg.cn", "tencent"],
  ["push2.eastmoney.com", "eastmoney"],
  ["push2his.eastmoney.com", "eastmoney"],
  ["searchapi.eastmoney.com", "eastmoney"],
  ["datacenter-web.eastmoney.com", "eastmoney"],
  ["np-anotice-stock.eastmoney.com", "eastmoney"],
  ["stock.finance.sina.com.cn", "sina"],
  ["www.okx.com", "okx"],
  ["api.binance.com", "binance"],
]);

export const ALLOWED_MARKET_HOSTS: ReadonlySet<string> = new Set(HOST_TO_THROTTLE_KEY.keys());

export type SafeFetchEncoding = "utf-8" | "gb18030";

export interface SafeFetchOptions {
  source: string;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  encoding?: SafeFetchEncoding | undefined;
  headers?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  rateLimiter?: PerHostRateLimiter | undefined;
  skipRateLimit?: boolean | undefined;
  minIntervalMs?: number | undefined;
}

export interface ValidatedMarketUrl {
  url: URL;
  hostKey: HostThrottleKey;
}

export function validateSafeMarketUrl(rawUrl: string, source: string): ValidatedMarketUrl {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new DataSourceError({
      source,
      message: `Invalid market data URL: "${rawUrl}".`,
      guidance: "请求地址格式无效，请检查数据源配置。",
      cause,
    });
  }

  if (parsed.protocol !== "https:") {
    throw new DataSourceError({
      source,
      message: `Blocked non-HTTPS market data URL protocol "${parsed.protocol}".`,
      guidance: "免费市场数据源仅允许通过受控 HTTPS 官方端点访问。",
    });
  }

  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") {
    throw new DataSourceError({
      source,
      message: `Blocked market data URL with embedded credentials or explicit port: "${parsed.origin}".`,
      guidance: "免费市场数据源仅允许使用默认端口且不含认证信息的官方 HTTPS 端点。",
    });
  }

  const hostname = parsed.hostname.toLowerCase();
  const hostKey = HOST_TO_THROTTLE_KEY.get(hostname);
  if (!ALLOWED_MARKET_HOSTS.has(hostname) || hostKey === undefined) {
    throw new DataSourceError({
      source,
      message: `Blocked non-whitelisted market data host "${parsed.hostname}".`,
      guidance: "目标域名不在允许的官方市场数据源白名单内，请求已被安全拦截。",
    });
  }

  return { url: parsed, hostKey };
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  source: string,
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (response.body) {
        await response.body.cancel().catch(() => {});
      }
      throw new DataSourceError({
        source,
        message: `Market data response exceeds ${maxBytes} byte safety limit (Content-Length: ${declared}).`,
        guidance: "上游响应体积超过安全上限，请缩小查询范围或稍后重试。",
      });
    }
  }

  if (!response.body) {
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (cause) {
      throw new DataSourceError({
        source,
        message: `Failed reading market data response body: ${cause instanceof Error ? cause.message : String(cause)}`,
        guidance: "读取市场数据源响应失败或超时，请稍后重试。",
        cause,
      });
    }
    if (buffer.byteLength > maxBytes) {
      throw new DataSourceError({
        source,
        message: `Market data response exceeds ${maxBytes} byte safety limit.`,
        guidance: "上游响应体积超过安全上限，请缩小查询范围或稍后重试。",
      });
    }
    return new Uint8Array(buffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new DataSourceError({
          source,
          message: `Market data response exceeds ${maxBytes} byte safety limit.`,
          guidance: "上游响应体积超过安全上限，请缩小查询范围或稍后重试。",
        });
      }
      chunks.push(value);
    }
  } catch (cause) {
    if (cause instanceof DataSourceError) {
      throw cause;
    }
    await reader.cancel().catch(() => {});
    throw new DataSourceError({
      source,
      message: `Market data stream aborted or failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      guidance: "读取市场数据源响应中断或超时，请稍后重试。",
      cause,
    });
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function safeFetchText(rawUrl: string, options: SafeFetchOptions): Promise<string> {
  const { source } = options;
  const { url, hostKey } = validateSafeMarketUrl(rawUrl, source);

  const timeoutMs = options.timeoutMs ?? DEFAULT_SAFE_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_SAFE_FETCH_MAX_BYTES;
  const encoding = options.encoding ?? "utf-8";
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rateLimiter = options.rateLimiter ?? defaultRateLimiter;

  if (options.signal?.aborted) {
    throw new DataSourceError({
      source,
      message: "Market data request was cancelled before execution.",
      guidance: "请求已取消，请重新发起查询。",
      cause: options.signal.reason,
    });
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal =
    options.signal !== undefined ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  if (!options.skipRateLimit) {
    try {
      await rateLimiter.acquire(hostKey, combinedSignal, options.minIntervalMs);
    } catch (cause) {
      throw new DataSourceError({
        source,
        message: `Market data request cancelled or timed out while waiting for rate limiter (${hostKey}).`,
        guidance: "数据源请求排队超时或已取消，请稍后重试。",
        cause,
      });
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
      redirect: "error",
      signal: combinedSignal,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new DataSourceError({
      source,
      message: `Market data request failed for ${url.hostname}: ${detail}`,
      guidance: "市场数据源网络请求失败、超时或触发重定向拦截，请稍后重试或切换数据源。",
      cause,
    });
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {});
    throw new DataSourceError({
      source,
      status: response.status,
      message: `Blocked redirect response (HTTP ${response.status}) from ${url.hostname}.`,
      guidance: "为保障安全，系统已拦截市场数据源的重定向响应。",
    });
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new DataSourceError({
      source,
      status: response.status,
      message: `Market data endpoint ${url.hostname} returned HTTP ${response.status}.`,
      guidance: "上游市场数据源返回异常状态码，请稍后重试或切换其他数据源。",
    });
  }

  const bytes = await readBoundedBytes(response, maxBytes, source);
  return new TextDecoder(encoding).decode(bytes);
}

export async function safeFetchJson<T = unknown>(
  rawUrl: string,
  options: SafeFetchOptions,
): Promise<T> {
  const text = await safeFetchText(rawUrl, options);
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw new DataSourceError({
      source: options.source,
      message: `Market data endpoint returned invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      guidance: "市场数据源返回内容格式异常（可能触发上游风控），请稍后重试。",
      cause,
    });
  }
}
