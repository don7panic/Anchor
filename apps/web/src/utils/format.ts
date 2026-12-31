import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";

dayjs.extend(customParseFormat);
export const MISSING = "—";
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
export function formatNumber(value: number | null | undefined, digits = 2): string {
  return isFiniteNumber(value)
    ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }).format(value)
    : MISSING;
}
/** Preserve two significant digits for sub-cent prices, with a bounded display precision. */
export function pricePrecision(value: number): number {
  const absolute = Math.abs(value);
  if (!Number.isFinite(absolute) || absolute === 0 || absolute >= 1) return 2;
  return Math.min(12, Math.max(2, 1 - Math.floor(Math.log10(absolute))));
}
export function formatPrice(value: number | null | undefined, currency?: string | null): string {
  if (!isFiniteNumber(value)) return MISSING;
  const digits = pricePrecision(value);
  const trimmedCurrency = currency?.trim();
  if (!trimmedCurrency) return formatNumber(value, digits);
  const upperCurrency = trimmedCurrency.toUpperCase();
  if (upperCurrency === "USDT") {
    const sign = value < 0 ? "-" : "";
    const formatted = new Intl.NumberFormat("zh-CN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    }).format(Math.abs(value));
    return `${sign}USDT ${formatted}`;
  }
  try {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: upperCurrency,
      currencyDisplay: "code",
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return formatNumber(value, digits);
  }
}
export function formatCompact(value: number | null | undefined, unit = ""): string {
  if (!isFiniteNumber(value)) return MISSING;
  const absolute = Math.abs(value);
  const scale =
    absolute >= 1e12
      ? ([1e12, "万亿"] as const)
      : absolute >= 1e8
        ? ([1e8, "亿"] as const)
        : absolute >= 1e4
          ? ([1e4, "万"] as const)
          : ([1, ""] as const);
  return formatNumber(value / scale[0]) + scale[1] + (unit ? ` ${unit}` : "");
}
export function formatFixed(value: number | null | undefined, digits = 2): string {
  if (!isFiniteNumber(value)) return MISSING;
  const raw = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  const zero = digits > 0 ? `0.${"0".repeat(digits)}` : "0";
  return raw === `-${zero}` ? zero : raw;
}
export function formatPercent(value: number | null | undefined, signed = true): string {
  if (!isFiniteNumber(value)) return MISSING;
  if (!signed) return `${formatNumber(value)}%`;
  const formatted = formatFixed(value, 2);
  return `${value > 0 && formatted !== "0.00" ? "+" : ""}${formatted}%`;
}
export function formatMultiple(value: number | null | undefined): string {
  return isFiniteNumber(value) ? `${formatNumber(value)}×` : MISSING;
}
export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value, "YYYY-MM-DD", true).isValid();
}
export function formatDate(
  value: string | number | Date | null | undefined,
  pattern = "YYYY-MM-DD",
): string {
  if (value == null || value === "") return MISSING;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isDateOnly(value))
    return MISSING;
  const date = dayjs(value);
  return date.isValid() ? date.format(pattern) : MISSING;
}
export function formatDateTime(
  value: string | number | Date | null | undefined,
  pattern = "YYYY-MM-DD HH:mm:ss",
): string {
  if (typeof value === "string" && isDateOnly(value)) return value;
  return formatDate(value, pattern);
}
export function formatDuration(ms: number | null | undefined): string {
  if (!isFiniteNumber(ms) || ms < 0) return MISSING;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
