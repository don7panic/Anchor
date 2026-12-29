import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import { type KeyValue, parquetWriteBuffer } from "hyparquet-writer";
import type { YahooPriceRange } from "./yahoo.js";

const DEFAULT_FRESHNESS_MS = 6 * 60 * 60 * 1000;
const WEEKEND_FRESHNESS_MS = 72 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_PROVIDER = "yahoo";
const PROVIDER_RE = /^[a-z0-9_-]{1,32}$/;

export interface ParquetPriceRow {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  adj_close: number | null;
  volume: number | null;
}

export interface ParquetPriceMetadata {
  provider?: string | null | undefined;
  priceBasis?: string | null | undefined;
  volumeUnit?: string | null | undefined;
  ticker?: string | null | undefined;
  currency?: string | null | undefined;
  exchangeTimezone?: string | null | undefined;
  instrumentType?: string | null | undefined;
  marketTimeKnown?: boolean | undefined;
  marketSymbolKnown?: boolean | undefined;
  asOf?: string | null | undefined;
  marketDate?: string | null | undefined;
  cutoffDate?: string | null | undefined;
  cutoffClosed?: boolean | undefined;
  sessionKnown?: boolean | undefined;
  maxCovered?: boolean | undefined;
}

export interface ReadParquetPriceHistoryResult {
  ticker: string;
  filePath: string;
  rows: ParquetPriceRow[];
  metadata: ParquetPriceMetadata;
  updatedAtMs: number;
}

export interface ParquetPriceStoreOptions {
  cacheDir?: string | null | undefined;
  freshnessMs?: number | undefined;
  provider?: string | undefined;
}

export interface UpsertParquetPriceOptions {
  metadata?: ParquetPriceMetadata | undefined;
  updatedAt?: Date | undefined;
}

export function resolveDefaultParquetCacheDir(): string | null {
  const envDir = process.env.ANCHOR_MARKET_DATA_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (process.env.NODE_ENV === "test") {
    return null;
  }
  return path.join(os.homedir(), ".anchor", "market-data", "prices");
}

export function resolveParquetCacheDir(cacheDir?: string | null): string | null {
  if (cacheDir === null) {
    return null;
  }
  if (typeof cacheDir === "string") {
    const trimmed = cacheDir.trim();
    return trimmed.length > 0 ? path.resolve(trimmed) : null;
  }
  return resolveDefaultParquetCacheDir();
}

export function sanitizeParquetProvider(provider: string): string {
  if (typeof provider !== "string" || !PROVIDER_RE.test(provider)) {
    throw new Error(`Invalid provider for Parquet cache: "${provider}"`);
  }
  return provider;
}

export function sanitizeParquetTicker(ticker: string): string {
  const normalized = ticker.trim().toUpperCase();
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    normalized.includes("\0") ||
    normalized.includes("..")
  ) {
    throw new Error(`Invalid ticker for Parquet cache: "${ticker}"`);
  }
  const sanitized = normalized.replace(/[^A-Z0-9^.=_-]/g, "_").replace(/^\.+/, "");
  if (sanitized.length === 0 || !/[A-Z0-9]/.test(sanitized)) {
    throw new Error(`Invalid ticker for Parquet cache: "${ticker}"`);
  }
  return sanitized;
}

function addCalendarDays(isoDate: string, deltaDays: number): string {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

export function computeRangeStartDate(range: YahooPriceRange, end: Date): string {
  const year = end.getUTCFullYear();
  const month = end.getUTCMonth();
  const day = end.getUTCDate();

  let start: Date;
  switch (range) {
    case "5d":
      start = new Date(Date.UTC(year, month, day - 5));
      break;
    case "1mo":
      start = new Date(Date.UTC(year, month - 1, day));
      break;
    case "3mo":
      start = new Date(Date.UTC(year, month - 3, day));
      break;
    case "6mo":
      start = new Date(Date.UTC(year, month - 6, day));
      break;
    case "1y":
      start = new Date(Date.UTC(year - 1, month, day));
      break;
    case "2y":
      start = new Date(Date.UTC(year - 2, month, day));
      break;
    case "5y":
      start = new Date(Date.UTC(year - 5, month, day));
      break;
    case "10y":
      start = new Date(Date.UTC(year - 10, month, day));
      break;
    case "ytd":
      start = new Date(Date.UTC(year, 0, 1));
      break;
    case "max":
      start = new Date(Date.UTC(1970, 0, 1));
      break;
  }
  return start.toISOString().slice(0, 10);
}

function normalizeIsoDate(value: unknown): string | null {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const prefix = trimmed.slice(0, 10);
    if (!ISO_DATE_RE.test(prefix)) return null;
    const parsed = new Date(`${prefix}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== prefix) {
      return null;
    }
    return prefix;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) > 100_000_000_000 ? value : value * 1000;
    const parsed = new Date(ms);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null;
  }
  return null;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    const converted = Number(value);
    return Number.isFinite(converted) ? converted : null;
  }
  return null;
}

function normalizeRowRecord(raw: Record<string, unknown>): ParquetPriceRow | null {
  let dateVal: unknown;
  let openVal: unknown;
  let highVal: unknown;
  let lowVal: unknown;
  let closeVal: unknown;
  let adjCloseVal: unknown;
  let volumeVal: unknown;

  for (const [key, value] of Object.entries(raw)) {
    const canonical = key
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "");
    switch (canonical) {
      case "date":
        dateVal = value;
        break;
      case "open":
        openVal = value;
        break;
      case "high":
        highVal = value;
        break;
      case "low":
        lowVal = value;
        break;
      case "close":
        closeVal = value;
        break;
      case "adjclose":
        adjCloseVal = value;
        break;
      case "volume":
        volumeVal = value;
        break;
    }
  }

  const date = normalizeIsoDate(dateVal);
  const close = toFiniteNumberOrNull(closeVal);
  if (!date || close === null || close <= 0) {
    return null;
  }

  const adjRaw = toFiniteNumberOrNull(adjCloseVal);
  return {
    date,
    open: toFiniteNumberOrNull(openVal),
    high: toFiniteNumberOrNull(highVal),
    low: toFiniteNumberOrNull(lowVal),
    close,
    adj_close: adjRaw !== null && adjRaw > 0 ? adjRaw : null,
    volume: toFiniteNumberOrNull(volumeVal),
  };
}

function normalizeAndMergeRows(
  existing: readonly ParquetPriceRow[],
  incoming: readonly ParquetPriceRow[],
): ParquetPriceRow[] {
  const byDate = new Map<string, ParquetPriceRow>();
  for (const row of existing) {
    if (ISO_DATE_RE.test(row.date) && Number.isFinite(row.close) && row.close > 0) {
      byDate.set(row.date, {
        date: row.date,
        open: toFiniteNumberOrNull(row.open),
        high: toFiniteNumberOrNull(row.high),
        low: toFiniteNumberOrNull(row.low),
        close: row.close,
        adj_close:
          row.adj_close !== null && Number.isFinite(row.adj_close) && row.adj_close > 0
            ? row.adj_close
            : null,
        volume: toFiniteNumberOrNull(row.volume),
      });
    }
  }
  for (const row of incoming) {
    if (ISO_DATE_RE.test(row.date) && Number.isFinite(row.close) && row.close > 0) {
      byDate.set(row.date, {
        date: row.date,
        open: toFiniteNumberOrNull(row.open),
        high: toFiniteNumberOrNull(row.high),
        low: toFiniteNumberOrNull(row.low),
        close: row.close,
        adj_close:
          row.adj_close !== null && Number.isFinite(row.adj_close) && row.adj_close > 0
            ? row.adj_close
            : null,
        volume: toFiniteNumberOrNull(row.volume),
      });
    }
  }
  return [...byDate.keys()]
    .sort()
    .map((date) => byDate.get(date))
    .filter((row): row is ParquetPriceRow => row !== undefined);
}

function parseKvMetadata(kvList: KeyValue[] | undefined): ParquetPriceMetadata {
  if (!kvList || kvList.length === 0) return {};
  const map = new Map<string, string>();
  for (const item of kvList) {
    if (typeof item.key === "string" && typeof item.value === "string") {
      map.set(item.key, item.value);
    }
  }
  const bool = (key: string): boolean | undefined => {
    const val = map.get(key);
    if (val === "true") return true;
    if (val === "false") return false;
    return undefined;
  };
  return {
    ...(map.has("anchor:provider") ? { provider: map.get("anchor:provider") || null } : {}),
    ...(map.has("anchor:priceBasis") ? { priceBasis: map.get("anchor:priceBasis") || null } : {}),
    ...(map.has("anchor:volumeUnit") ? { volumeUnit: map.get("anchor:volumeUnit") || null } : {}),
    ...(map.has("anchor:ticker") ? { ticker: map.get("anchor:ticker") } : {}),
    ...(map.has("anchor:currency") ? { currency: map.get("anchor:currency") || null } : {}),
    ...(map.has("anchor:exchangeTimezone")
      ? { exchangeTimezone: map.get("anchor:exchangeTimezone") || null }
      : {}),
    ...(map.has("anchor:instrumentType")
      ? { instrumentType: map.get("anchor:instrumentType") || null }
      : {}),
    ...(bool("anchor:marketTimeKnown") !== undefined
      ? { marketTimeKnown: bool("anchor:marketTimeKnown") }
      : {}),
    ...(bool("anchor:marketSymbolKnown") !== undefined
      ? { marketSymbolKnown: bool("anchor:marketSymbolKnown") }
      : {}),
    ...(map.has("anchor:asOf") ? { asOf: map.get("anchor:asOf") || null } : {}),
    ...(map.has("anchor:marketDate") ? { marketDate: map.get("anchor:marketDate") || null } : {}),
    ...(map.has("anchor:cutoffDate") ? { cutoffDate: map.get("anchor:cutoffDate") || null } : {}),
    ...(bool("anchor:cutoffClosed") !== undefined
      ? { cutoffClosed: bool("anchor:cutoffClosed") }
      : {}),
    ...(bool("anchor:sessionKnown") !== undefined
      ? { sessionKnown: bool("anchor:sessionKnown") }
      : {}),
    ...(bool("anchor:maxCovered") !== undefined ? { maxCovered: bool("anchor:maxCovered") } : {}),
  };
}

function serializeKvMetadata(metadata: ParquetPriceMetadata): KeyValue[] {
  const entries: KeyValue[] = [];
  const pushStr = (key: string, value: string | null | undefined) => {
    if (value !== undefined) {
      entries.push({ key, value: value ?? "" });
    }
  };
  const pushBool = (key: string, value: boolean | undefined) => {
    if (value !== undefined) {
      entries.push({ key, value: value ? "true" : "false" });
    }
  };
  pushStr("anchor:provider", metadata.provider);
  pushStr("anchor:priceBasis", metadata.priceBasis);
  pushStr("anchor:volumeUnit", metadata.volumeUnit);
  pushStr("anchor:ticker", metadata.ticker);
  pushStr("anchor:currency", metadata.currency);
  pushStr("anchor:exchangeTimezone", metadata.exchangeTimezone);
  pushStr("anchor:instrumentType", metadata.instrumentType);
  pushBool("anchor:marketTimeKnown", metadata.marketTimeKnown);
  pushBool("anchor:marketSymbolKnown", metadata.marketSymbolKnown);
  pushStr("anchor:asOf", metadata.asOf);
  pushStr("anchor:marketDate", metadata.marketDate);
  pushStr("anchor:cutoffDate", metadata.cutoffDate);
  pushBool("anchor:cutoffClosed", metadata.cutoffClosed);
  pushBool("anchor:sessionKnown", metadata.sessionKnown);
  pushBool("anchor:maxCovered", metadata.maxCovered);
  return entries;
}

export class ParquetPriceStore {
  readonly cacheDir: string | null;
  readonly freshnessMs: number | undefined;
  readonly provider: string;

  constructor(options: ParquetPriceStoreOptions = {}) {
    this.cacheDir = resolveParquetCacheDir(options.cacheDir);
    this.freshnessMs = options.freshnessMs;
    this.provider = sanitizeParquetProvider(options.provider ?? DEFAULT_PROVIDER);
  }

  isEnabled(): boolean {
    return this.cacheDir !== null;
  }

  resolveFilePath(ticker: string): string {
    if (this.cacheDir === null) {
      throw new Error("ParquetPriceStore is disabled (cacheDir is null)");
    }
    const safeTicker = sanitizeParquetTicker(ticker);
    const resolvedRoot = path.resolve(this.cacheDir);
    const providerDir = path.resolve(resolvedRoot, this.provider);
    if (path.dirname(providerDir) !== resolvedRoot) {
      throw new Error(`Resolved provider dir escaped cacheDir for provider "${this.provider}"`);
    }
    const filePath = path.resolve(providerDir, `${safeTicker}.parquet`);
    if (path.dirname(filePath) !== providerDir) {
      throw new Error(`Resolved parquet path escaped providerDir for ticker "${ticker}"`);
    }
    return filePath;
  }

  private resolveLegacyFilePath(ticker: string): string {
    if (this.cacheDir === null) {
      throw new Error("ParquetPriceStore is disabled (cacheDir is null)");
    }
    const safeTicker = sanitizeParquetTicker(ticker);
    const resolvedRoot = path.resolve(this.cacheDir);
    const filePath = path.resolve(resolvedRoot, `${safeTicker}.parquet`);
    if (path.dirname(filePath) !== resolvedRoot) {
      throw new Error(`Resolved legacy parquet path escaped cacheDir for ticker "${ticker}"`);
    }
    return filePath;
  }

  private async readAllRowsAndMetadata(
    filePath: string,
  ): Promise<{ rows: ParquetPriceRow[]; metadata: ParquetPriceMetadata; mtimeMs: number } | null> {
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await stat(filePath);
    } catch {
      return null;
    }
    if (!fileStat.isFile() || fileStat.size === 0) {
      return null;
    }

    try {
      const file = await asyncBufferFromFile(filePath);
      const [fileMeta, rawRows] = await Promise.all([
        parquetMetadataAsync(file),
        parquetReadObjects({ file }),
      ]);
      const normalized = rawRows
        .map((row) => normalizeRowRecord(row as Record<string, unknown>))
        .filter((row): row is ParquetPriceRow => row !== null);
      const rows = normalizeAndMergeRows([], normalized);
      if (rows.length === 0) {
        return null;
      }
      return {
        rows,
        metadata: parseKvMetadata(fileMeta.key_value_metadata),
        mtimeMs: fileStat.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  private isFresh(
    latestBarDate: string,
    mtimeMs: number,
    now: Date,
    instrumentType: string | null | undefined,
    cutoffClosed: boolean | undefined,
  ): boolean {
    const ageMs = now.getTime() - mtimeMs;
    if (ageMs < -MAX_CLOCK_SKEW_MS) {
      return false;
    }
    if (this.freshnessMs !== undefined) {
      return ageMs <= this.freshnessMs;
    }
    if (ageMs <= DEFAULT_FRESHNESS_MS) {
      return true;
    }
    // On weekends, equities/ETFs do not trade; Friday's close remains fresh until Monday
    // unless the cached Friday bar was explicitly recorded intraday (cutoffClosed === false).
    const day = now.getUTCDay();
    if ((day === 6 || day === 0) && instrumentType?.toUpperCase() !== "CRYPTOCURRENCY") {
      const todayIso = now.toISOString().slice(0, 10);
      const fridayIso = addCalendarDays(todayIso, day === 6 ? -1 : -2);
      if (latestBarDate >= fridayIso && ageMs <= WEEKEND_FRESHNESS_MS && cutoffClosed !== false) {
        return true;
      }
    }
    return false;
  }

  async readPriceHistory(
    ticker: string,
    range: YahooPriceRange,
    now: Date = new Date(),
  ): Promise<ReadParquetPriceHistoryResult | null> {
    if (this.cacheDir === null) {
      return null;
    }
    const safeTicker = sanitizeParquetTicker(ticker);
    let filePath = this.resolveFilePath(safeTicker);
    let loaded = await this.readAllRowsAndMetadata(filePath);
    if (!loaded && this.provider === DEFAULT_PROVIDER) {
      const hasPrimary = await stat(filePath).then(
        () => true,
        () => false,
      );
      if (!hasPrimary) {
        const legacyPath = this.resolveLegacyFilePath(safeTicker);
        const legacyLoaded = await this.readAllRowsAndMetadata(legacyPath);
        if (legacyLoaded) {
          filePath = legacyPath;
          loaded = legacyLoaded;
        }
      }
    }
    if (!loaded) {
      return null;
    }

    const { rows, metadata, mtimeMs } = loaded;
    if (
      metadata.provider !== undefined &&
      metadata.provider !== null &&
      metadata.provider !== this.provider
    ) {
      return null;
    }
    const period1Date = computeRangeStartDate(range, now);
    const period2Date = now.toISOString().slice(0, 10);

    const earliest = rows[0]?.date;
    if (!earliest) {
      return null;
    }
    if (range === "max") {
      if (!metadata.maxCovered && earliest > "1975-01-01") {
        return null;
      }
    } else {
      const startToleranceDays = range === "5d" ? 4 : 7;
      if (earliest > addCalendarDays(period1Date, startToleranceDays)) {
        return null;
      }
    }

    const rangeRows = rows.filter((row) => row.date >= period1Date && row.date <= period2Date);
    const latestRow = rangeRows.at(-1);
    if (!latestRow) {
      return null;
    }

    if (
      !this.isFresh(latestRow.date, mtimeMs, now, metadata.instrumentType, metadata.cutoffClosed)
    ) {
      return null;
    }

    return {
      ticker: metadata.ticker?.trim().toUpperCase() || safeTicker,
      filePath,
      rows: rangeRows,
      metadata,
      updatedAtMs: mtimeMs,
    };
  }

  async upsertPriceHistory(
    ticker: string,
    rows: readonly ParquetPriceRow[],
    options: UpsertParquetPriceOptions = {},
  ): Promise<string | null> {
    if (this.cacheDir === null) {
      return null;
    }
    const incomingProvider = options.metadata?.provider;
    if (
      incomingProvider !== undefined &&
      incomingProvider !== null &&
      incomingProvider !== this.provider
    ) {
      throw new Error(
        `Metadata provider "${incomingProvider}" does not match store provider "${this.provider}"`,
      );
    }

    const safeTicker = sanitizeParquetTicker(ticker);
    const filePath = this.resolveFilePath(safeTicker);
    const targetDir = path.dirname(filePath);
    await mkdir(targetDir, { recursive: true });

    const existing = await this.readAllRowsAndMetadata(filePath);
    const existingProvider = existing?.metadata.provider;
    const existingMatchesProvider =
      existingProvider === undefined ||
      existingProvider === null ||
      existingProvider === this.provider;
    const mergedRows = normalizeAndMergeRows(
      existingMatchesProvider ? (existing?.rows ?? []) : [],
      rows,
    );
    if (mergedRows.length === 0) {
      return null;
    }

    const mergedMetadata: ParquetPriceMetadata = {
      ...(existingMatchesProvider ? (existing?.metadata ?? {}) : {}),
      ...(options.metadata ?? {}),
      provider: this.provider,
      ticker:
        options.metadata?.ticker ??
        (existingMatchesProvider ? existing?.metadata.ticker : undefined) ??
        safeTicker,
      maxCovered: Boolean(
        (existingMatchesProvider && existing?.metadata.maxCovered) || options.metadata?.maxCovered,
      ),
    };

    const buffer = parquetWriteBuffer({
      columnData: [
        {
          name: "date",
          data: mergedRows.map((row) => row.date),
          type: "STRING",
          nullable: false,
        },
        {
          name: "open",
          data: mergedRows.map((row) => row.open),
          type: "DOUBLE",
          nullable: true,
        },
        {
          name: "high",
          data: mergedRows.map((row) => row.high),
          type: "DOUBLE",
          nullable: true,
        },
        {
          name: "low",
          data: mergedRows.map((row) => row.low),
          type: "DOUBLE",
          nullable: true,
        },
        {
          name: "close",
          data: mergedRows.map((row) => row.close),
          type: "DOUBLE",
          nullable: false,
        },
        {
          name: "adj_close",
          data: mergedRows.map((row) => row.adj_close),
          type: "DOUBLE",
          nullable: true,
        },
        {
          name: "volume",
          data: mergedRows.map((row) => row.volume),
          type: "DOUBLE",
          nullable: true,
        },
      ],
      kvMetadata: serializeKvMetadata(mergedMetadata),
      createdBy: "anchor-bridge",
    });

    const tmpPath = path.join(targetDir, `.${safeTicker}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(tmpPath, Buffer.from(buffer));
      if (options.updatedAt) {
        await utimes(tmpPath, options.updatedAt, options.updatedAt);
      }
      await rename(tmpPath, filePath);
      return filePath;
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
