import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DatasourceConfig, MaskedSecret, UpdateDatasourcesRequest } from "@anchor/shared";
import {
  FUYAO_DEFAULT_ENDPOINT_URL,
  LONGPORT_READONLY_ALLOWLIST,
  validateFuyaoApiKey,
  validateFuyaoEndpointUrl,
} from "./mcp-presets.js";

export const CREDENTIALS_ENV_PATH = "ANCHOR_CREDENTIALS_PATH";
export const MASKED_SECRET_VALUE = "****";

export interface LongportCredentials {
  enabled?: boolean;
  transport?: "hosted" | "stdio";
  oauthAccessToken?: string;
  oauthRefreshToken?: string;
  oauthExpiresAt?: number;
  appKey?: string;
  appSecret?: string;
  accessToken?: string;
}

export interface FuyaoCredentials {
  enabled?: boolean;
  endpointUrl?: string;
  apiKey?: string;
}

export interface SecCredentials {
  userAgent?: string;
}

export interface StoredCredentials {
  longport?: LongportCredentials;
  fuyao?: FuyaoCredentials;
  sec?: SecCredentials;
}

export interface SecCredentialsInput {
  userAgent?: string | undefined;
}

export interface FuyaoCredentialsInput {
  enabled?: boolean | undefined;
  endpointUrl?: string | undefined;
  apiKey?: string | undefined;
}

export interface LongportCredentialsInput {
  enabled?: boolean | undefined;
  transport?: "hosted" | "stdio" | undefined;
  oauthAccessToken?: string | undefined;
  oauthRefreshToken?: string | undefined;
  oauthExpiresAt?: number | undefined;
  appKey?: string | undefined;
  appSecret?: string | undefined;
  accessToken?: string | undefined;
}

export interface SaveCredentialsInput {
  longport?: LongportCredentialsInput | undefined;
  fuyao?: FuyaoCredentialsInput | undefined;
  sec?: SecCredentialsInput | undefined;
}

export function resolveCredentialsPath(explicitPath?: string): string {
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    return explicitPath;
  }
  const envPath = process.env[CREDENTIALS_ENV_PATH];
  if (envPath !== undefined && envPath.trim().length > 0) {
    return envPath.trim();
  }
  return join(homedir(), ".anchor", "credentials.json");
}

export function maskSecret(configured: boolean): MaskedSecret {
  return {
    configured,
    masked: configured ? MASKED_SECRET_VALUE : "",
  };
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
    throw new Error(`Invalid credentials field "${scope}.${field}": expected non-empty string`);
  }
  return value.trim();
}

function parseStoredCredentials(raw: unknown): StoredCredentials {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid credentials file: root must be a JSON object");
  }

  const parsed: StoredCredentials = {};

  const rawLongport = raw.longport;
  if (rawLongport !== undefined) {
    if (!isPlainObject(rawLongport)) {
      throw new Error('Invalid credentials field "credentials.longport": expected object');
    }

    const longport: LongportCredentials = {};
    if (rawLongport.enabled !== undefined) {
      if (typeof rawLongport.enabled !== "boolean") {
        throw new Error('Invalid credentials field "longport.enabled": expected boolean');
      }
      longport.enabled = rawLongport.enabled;
    }

    if (rawLongport.transport !== undefined) {
      if (rawLongport.transport !== "hosted" && rawLongport.transport !== "stdio") {
        throw new Error("Invalid Longbridge transport");
      }
      longport.transport = rawLongport.transport;
    }
    const oauthAccessToken = readOptionalNonEmptyString(
      rawLongport,
      "oauthAccessToken",
      "longport",
    );
    if (oauthAccessToken !== undefined) longport.oauthAccessToken = oauthAccessToken;
    const oauthRefreshToken = readOptionalNonEmptyString(
      rawLongport,
      "oauthRefreshToken",
      "longport",
    );
    if (oauthRefreshToken !== undefined) longport.oauthRefreshToken = oauthRefreshToken;
    if (rawLongport.oauthExpiresAt !== undefined) {
      if (
        typeof rawLongport.oauthExpiresAt !== "number" ||
        !Number.isFinite(rawLongport.oauthExpiresAt)
      ) {
        throw new Error('Invalid credentials field "longport.oauthExpiresAt": expected number');
      }
      longport.oauthExpiresAt = rawLongport.oauthExpiresAt;
    }

    const appKey = readOptionalNonEmptyString(rawLongport, "appKey", "longport");
    if (appKey !== undefined) {
      longport.appKey = appKey;
    }

    const appSecret = readOptionalNonEmptyString(rawLongport, "appSecret", "longport");
    if (appSecret !== undefined) {
      longport.appSecret = appSecret;
    }

    const accessToken = readOptionalNonEmptyString(rawLongport, "accessToken", "longport");
    if (accessToken !== undefined) {
      longport.accessToken = accessToken;
    }

    parsed.longport = longport;
  }

  const rawFuyao = raw.fuyao;
  if (rawFuyao !== undefined) {
    if (!isPlainObject(rawFuyao)) {
      throw new Error('Invalid credentials field "credentials.fuyao": expected object');
    }

    const fuyao: FuyaoCredentials = {};
    if (rawFuyao.enabled !== undefined) {
      if (typeof rawFuyao.enabled !== "boolean") {
        throw new Error('Invalid credentials field "fuyao.enabled": expected boolean');
      }
      fuyao.enabled = rawFuyao.enabled;
    }

    if (rawFuyao.endpointUrl !== undefined) {
      if (typeof rawFuyao.endpointUrl !== "string") {
        throw new Error('Invalid credentials field "fuyao.endpointUrl": expected string');
      }
      fuyao.endpointUrl = validateFuyaoEndpointUrl(rawFuyao.endpointUrl).href;
    }

    if (rawFuyao.apiKey !== undefined) {
      if (typeof rawFuyao.apiKey !== "string") {
        throw new Error('Invalid credentials field "fuyao.apiKey": expected string');
      }
      fuyao.apiKey = validateFuyaoApiKey(rawFuyao.apiKey);
    }

    parsed.fuyao = fuyao;
  }

  const rawSec = raw.sec;
  if (rawSec !== undefined) {
    if (!isPlainObject(rawSec)) {
      throw new Error('Invalid credentials field "credentials.sec": expected object');
    }
    const sec: SecCredentials = {};
    const userAgent = readOptionalNonEmptyString(rawSec, "userAgent", "sec");
    if (userAgent !== undefined) {
      sec.userAgent = userAgent;
    }
    parsed.sec = sec;
  }

  return parsed;
}

function normalizeRequiredInputString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function hasAllLongportKeys(longport: LongportCredentials | undefined): boolean {
  return Boolean(
    longport?.appKey &&
      longport.appKey.length > 0 &&
      longport.appSecret &&
      longport.appSecret.length > 0 &&
      longport.accessToken &&
      longport.accessToken.length > 0,
  );
}

export function longportTransport(lp: LongportCredentials | undefined): "hosted" | "stdio" {
  // Existing three-credential files were configured for the local preset.
  return lp?.transport ?? (lp?.appKey || lp?.appSecret || lp?.accessToken ? "stdio" : "hosted");
}

export function isLongportConfigured(lp: LongportCredentials | undefined): boolean {
  return longportTransport(lp) === "hosted"
    ? Boolean(lp?.oauthAccessToken)
    : hasAllLongportKeys(lp);
}

export function fuyaoEndpointUrl(fuyao: FuyaoCredentials | undefined): string {
  return fuyao?.endpointUrl ?? FUYAO_DEFAULT_ENDPOINT_URL;
}

export function isFuyaoConfigured(fuyao: FuyaoCredentials | undefined): boolean {
  return Boolean(fuyao?.apiKey && fuyao.apiKey.length > 0);
}

export function credentialValues(credentials: StoredCredentials): string[] {
  const lp = credentials.longport;
  const fuyao = credentials.fuyao;
  return [
    lp?.appKey,
    lp?.appSecret,
    lp?.accessToken,
    lp?.oauthAccessToken,
    lp?.oauthRefreshToken,
    fuyao?.apiKey,
  ].filter((value): value is string => Boolean(value));
}

export class CredentialsStore {
  readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = resolveCredentialsPath(filePath);
  }

  read(): StoredCredentials {
    if (!existsSync(this.filePath)) {
      return {};
    }

    const content = readFileSync(this.filePath, "utf8");
    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      throw new Error("Invalid credentials file: failed to parse JSON");
    }

    return parseStoredCredentials(raw);
  }

  save(input: SaveCredentialsInput): StoredCredentials {
    const existing = this.read();
    const next: StoredCredentials = {};

    if (input.longport !== undefined) {
      const merged: LongportCredentials = {};
      const transport = input.longport.transport ?? existing.longport?.transport;
      if (transport !== undefined) merged.transport = transport;
      const oauthAccessToken =
        input.longport.oauthAccessToken !== undefined
          ? normalizeRequiredInputString(
              input.longport.oauthAccessToken,
              "longport.oauthAccessToken",
            )
          : existing.longport?.oauthAccessToken;
      if (oauthAccessToken !== undefined) merged.oauthAccessToken = oauthAccessToken;
      const oauthRefreshToken =
        input.longport.oauthRefreshToken !== undefined
          ? normalizeRequiredInputString(
              input.longport.oauthRefreshToken,
              "longport.oauthRefreshToken",
            )
          : existing.longport?.oauthRefreshToken;
      if (oauthRefreshToken !== undefined) merged.oauthRefreshToken = oauthRefreshToken;
      const oauthExpiresAt = input.longport.oauthExpiresAt ?? existing.longport?.oauthExpiresAt;
      if (oauthExpiresAt !== undefined) merged.oauthExpiresAt = oauthExpiresAt;

      const appKey =
        input.longport.appKey !== undefined
          ? normalizeRequiredInputString(input.longport.appKey, "longport.appKey")
          : existing.longport?.appKey;
      if (appKey !== undefined) {
        merged.appKey = appKey;
      }

      const appSecret =
        input.longport.appSecret !== undefined
          ? normalizeRequiredInputString(input.longport.appSecret, "longport.appSecret")
          : existing.longport?.appSecret;
      if (appSecret !== undefined) {
        merged.appSecret = appSecret;
      }

      const accessToken =
        input.longport.accessToken !== undefined
          ? normalizeRequiredInputString(input.longport.accessToken, "longport.accessToken")
          : existing.longport?.accessToken;
      if (accessToken !== undefined) {
        merged.accessToken = accessToken;
      }

      const enabled = input.longport.enabled ?? existing.longport?.enabled ?? true;
      merged.enabled = enabled;

      next.longport = merged;
    } else if (existing.longport !== undefined) {
      next.longport = { ...existing.longport };
    }

    if (input.fuyao !== undefined) {
      const merged: FuyaoCredentials = {};
      const endpointUrl =
        input.fuyao.endpointUrl !== undefined
          ? validateFuyaoEndpointUrl(input.fuyao.endpointUrl).href
          : existing.fuyao?.endpointUrl;
      if (endpointUrl !== undefined) {
        merged.endpointUrl = endpointUrl;
      }

      const apiKey =
        input.fuyao.apiKey !== undefined
          ? validateFuyaoApiKey(input.fuyao.apiKey)
          : existing.fuyao?.apiKey;
      if (apiKey !== undefined) {
        merged.apiKey = apiKey;
      }

      const enabled = input.fuyao.enabled ?? existing.fuyao?.enabled ?? true;
      merged.enabled = enabled;

      next.fuyao = merged;
    } else if (existing.fuyao !== undefined) {
      next.fuyao = { ...existing.fuyao };
    }

    if (input.sec !== undefined) {
      const sec: SecCredentials = {};
      const userAgent =
        input.sec.userAgent !== undefined
          ? normalizeRequiredInputString(input.sec.userAgent, "sec.userAgent")
          : existing.sec?.userAgent;
      if (userAgent !== undefined) {
        sec.userAgent = userAgent;
      }
      next.sec = sec;
    } else if (existing.sec !== undefined) {
      next.sec = { ...existing.sec };
    }

    this.writeAtomic(next);
    return next;
  }

  updateFromRequest(request: UpdateDatasourcesRequest): StoredCredentials {
    const input: SaveCredentialsInput = {};
    if (request.longport !== undefined) {
      input.longport = {
        enabled: request.longport.enabled,
        transport: request.longport.transport,
        oauthAccessToken: request.longport.oauthAccessToken,
        oauthRefreshToken: request.longport.oauthRefreshToken,
        oauthExpiresAt: request.longport.oauthExpiresAt,
        appKey: request.longport.appKey,
        appSecret: request.longport.appSecret,
        accessToken: request.longport.accessToken,
      };
    }
    if (request.fuyao !== undefined) {
      input.fuyao = {
        enabled: request.fuyao.enabled,
        endpointUrl: request.fuyao.endpointUrl,
        apiKey: request.fuyao.apiKey,
      };
    }
    return this.save(input);
  }

  isLongportConfigured(): boolean {
    return isLongportConfigured(this.read().longport);
  }

  isFuyaoConfigured(): boolean {
    return isFuyaoConfigured(this.read().fuyao);
  }

  getSecUserAgent(): string | undefined {
    try {
      return this.read().sec?.userAgent;
    } catch {
      return undefined;
    }
  }

  getMaskedDatasourceConfig(): DatasourceConfig {
    const creds = this.read();
    const longportConfigured = isLongportConfigured(creds.longport);
    const longportMask = maskSecret(longportConfigured);
    const fuyaoConfigured = isFuyaoConfigured(creds.fuyao);
    const fuyaoMask = maskSecret(fuyaoConfigured);

    return {
      yahoo: {
        enabled: true,
      },
      longport: {
        enabled: creds.longport?.enabled ?? longportConfigured,
        configured: longportMask.configured,
        masked: longportMask.masked,
        readOnlyAllowlist: [...LONGPORT_READONLY_ALLOWLIST],
      },
      fuyao: {
        enabled: creds.fuyao?.enabled ?? fuyaoConfigured,
        configured: fuyaoMask.configured,
        masked: fuyaoMask.masked,
        endpointUrl: fuyaoEndpointUrl(creds.fuyao),
      },
    };
  }

  /**
   * Builds Longbridge OpenAPI environment variables exclusively for the
   * Bridge-managed `longport-mcp` child process. Never pass to ACP agents.
   */
  buildLongportEnv(): Record<string, string> {
    const creds = this.read();
    const lp = creds.longport;
    if (longportTransport(lp) !== "stdio" || !lp?.appKey || !lp.appSecret || !lp.accessToken) {
      return {};
    }
    return {
      LONGPORT_APP_KEY: lp.appKey,
      LONGPORT_APP_SECRET: lp.appSecret,
      LONGPORT_ACCESS_TOKEN: lp.accessToken,
    };
  }

  private writeAtomic(data: StoredCredentials): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    const tmpPath = `${this.filePath}.${randomBytes(6).toString("hex")}.tmp`;
    const serialized = `${JSON.stringify(data, null, 2)}\n`;

    try {
      writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
      chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, this.filePath);
      chmodSync(this.filePath, 0o600);
    } catch (error) {
      rmSync(tmpPath, { force: true });
      throw error;
    }
  }
}
