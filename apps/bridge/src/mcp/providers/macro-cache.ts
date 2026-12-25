import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type MacroSource = "BLS" | "Treasury" | "FRED";
export type MacroFrequency = "daily" | "weekly" | "monthly" | "quarterly";

export interface MacroPeriodObservation {
  period: string;
  date: string;
  value: number | null;
  observationAt: string;
  releaseAt: string | null;
}

export interface MacroCacheEntry {
  version: 1;
  seriesId: string;
  title: string;
  source: MacroSource;
  frequency: MacroFrequency;
  unit: string;
  sourceUrl: string;
  fetchedAtMs: number;
  asOf: string;
  fullPeriods: MacroPeriodObservation[];
  missingPeriods: string[];
}

export interface MacroCacheOptions {
  cacheDir?: string | null | undefined;
  cacheTtlMs?: number | undefined;
  nowMs?: number | undefined;
}

const SERIES_ID_FILENAME_RE = /^[A-Z0-9_]{1,32}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VALID_SOURCES = new Set<string>(["BLS", "Treasury", "FRED"]);
const VALID_FREQUENCIES = new Set<string>(["daily", "weekly", "monthly", "quarterly"]);

export const MACRO_CACHE_TTL_MS: Record<MacroFrequency, number> = {
  daily: 6 * 60 * 60 * 1000,
  weekly: 24 * 60 * 60 * 1000,
  monthly: 72 * 60 * 60 * 1000,
  quarterly: 72 * 60 * 60 * 1000,
};

export function resolveMacroCacheDir(cacheDir?: string | null): string | null {
  if (cacheDir === null) {
    return null;
  }
  if (typeof cacheDir === "string") {
    const trimmed = cacheDir.trim();
    return trimmed.length > 0 ? path.resolve(trimmed) : null;
  }
  const envDir = process.env.ANCHOR_MARKET_DATA_DIR?.trim();
  if (envDir) {
    return path.join(path.resolve(envDir), "macro");
  }
  if (process.env.NODE_ENV === "test") {
    return null;
  }
  return path.join(os.homedir(), ".anchor", "market-data", "macro");
}

export function resolveMacroCacheTtlMs(frequency: MacroFrequency, overrideMs?: number): number {
  if (overrideMs !== undefined && Number.isFinite(overrideMs)) {
    return Math.max(0, overrideMs);
  }
  return MACRO_CACHE_TTL_MS[frequency];
}

export function getMacroCacheFilePath(cacheDir: string, seriesId: string): string {
  if (!SERIES_ID_FILENAME_RE.test(seriesId)) {
    throw new Error(`Invalid macro series id for cache filename: "${seriesId}"`);
  }
  return path.join(cacheDir, `${seriesId}.json`);
}

function isValidObservation(item: unknown): item is MacroPeriodObservation {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  const record = item as Record<string, unknown>;
  return (
    typeof record.period === "string" &&
    record.period.length > 0 &&
    typeof record.date === "string" &&
    ISO_DATE_RE.test(record.date) &&
    (record.value === null ||
      (typeof record.value === "number" && Number.isFinite(record.value))) &&
    typeof record.observationAt === "string" &&
    Number.isFinite(Date.parse(record.observationAt)) &&
    (record.releaseAt === null || typeof record.releaseAt === "string")
  );
}

function isValidMacroCacheEntry(raw: unknown, expectedSeriesId: string): raw is MacroCacheEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const record = raw as Record<string, unknown>;
  if (
    record.version !== 1 ||
    record.seriesId !== expectedSeriesId ||
    typeof record.title !== "string" ||
    record.title.length === 0 ||
    typeof record.source !== "string" ||
    !VALID_SOURCES.has(record.source) ||
    typeof record.frequency !== "string" ||
    !VALID_FREQUENCIES.has(record.frequency) ||
    typeof record.unit !== "string" ||
    record.unit.length === 0 ||
    typeof record.sourceUrl !== "string" ||
    record.sourceUrl.length === 0 ||
    typeof record.fetchedAtMs !== "number" ||
    !Number.isFinite(record.fetchedAtMs) ||
    typeof record.asOf !== "string" ||
    !Number.isFinite(Date.parse(record.asOf)) ||
    !Array.isArray(record.fullPeriods) ||
    !Array.isArray(record.missingPeriods)
  ) {
    return false;
  }
  if (!record.fullPeriods.every(isValidObservation)) {
    return false;
  }
  if (!record.missingPeriods.every((item) => typeof item === "string" && ISO_DATE_RE.test(item))) {
    return false;
  }
  return true;
}

export async function readMacroCache(
  seriesId: string,
  options: MacroCacheOptions = {},
): Promise<MacroCacheEntry | null> {
  const cacheDir = resolveMacroCacheDir(options.cacheDir);
  if (!cacheDir || !SERIES_ID_FILENAME_RE.test(seriesId)) {
    return null;
  }
  const filePath = getMacroCacheFilePath(cacheDir, seriesId);
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!isValidMacroCacheEntry(parsed, seriesId)) {
    return null;
  }
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = resolveMacroCacheTtlMs(parsed.frequency, options.cacheTtlMs);
  if (ttlMs <= 0 || nowMs - parsed.fetchedAtMs >= ttlMs) {
    return null;
  }
  return parsed;
}

export async function writeMacroCache(
  entry: MacroCacheEntry,
  options: Pick<MacroCacheOptions, "cacheDir"> = {},
): Promise<boolean> {
  const cacheDir = resolveMacroCacheDir(options.cacheDir);
  if (!cacheDir || !SERIES_ID_FILENAME_RE.test(entry.seriesId)) {
    return false;
  }
  const filePath = getMacroCacheFilePath(cacheDir, entry.seriesId);
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(tmpPath, JSON.stringify(entry), "utf8");
    await rename(tmpPath, filePath);
    return true;
  } catch {
    await rm(tmpPath, { force: true }).catch(() => {});
    return false;
  }
}
