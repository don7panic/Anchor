import dayjs from "dayjs";
import { isDateOnly, isFiniteNumber } from "./format";

export interface PricePoint {
  date: string;
  close: number;
}
export type PricePeriod = "1M" | "3M" | "1Y";
export const PRICE_PERIODS: readonly PricePeriod[] = ["1M", "3M", "1Y"];
const months: Record<PricePeriod, number> = { "1M": 1, "3M": 3, "1Y": 12 };

export function selectPriceWindow(
  points: readonly PricePoint[],
  period: PricePeriod,
  asOf?: string | null,
) {
  const byDate = new Map<string, PricePoint>();
  for (const point of points) {
    if (isDateOnly(point.date) && isFiniteNumber(point.close)) byDate.set(point.date, point);
  }
  const sorted = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  // A date-only market observation stays in its original calendar day.
  const date = asOf?.slice(0, 10);
  const end = date && isDateOnly(date) ? date : sorted.at(-1)?.date;
  if (!end) return { points: [], start: null, end: null, partial: true };
  const start = dayjs(end).subtract(months[period], "month").format("YYYY-MM-DD");
  const available = sorted.filter((point) => point.date <= end);
  const window = available.filter((point) => point.date >= start);
  // Observation dates alone cannot establish complete exchange-calendar coverage.
  return { points: window, start, end, partial: true };
}

/**
 * Format lightweight-charts X-axis tick labels by period and TickMarkType so
 * adjacent ticks in 1M/3M never collapse into duplicate "YY/MM" strings.
 * TickMarkType: 0 = Year, 1 = Month, 2 = DayOfMonth, 3 = Time, 4 = TimeWithSeconds.
 */
export function formatChartTickMark(
  time: unknown,
  _tickMarkType: number | undefined,
  period: PricePeriod,
): string {
  let year: number | undefined;
  let month: number | undefined;
  let day: number | undefined;
  if (typeof time === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(time);
    if (m) {
      year = Number(m[1]);
      month = Number(m[2]);
      day = Number(m[3]);
    }
  } else if (time && typeof time === "object" && "year" in time && "month" in time) {
    const t = time as { year: number; month: number; day?: number };
    year = t.year;
    month = t.month;
    day = t.day;
  }
  if (year === undefined || month === undefined) return "";
  const yy = String(year).slice(-2);
  const mm = String(month).padStart(2, "0");
  const dd = day !== undefined ? String(day).padStart(2, "0") : undefined;

  if (period === "1M" || period === "3M") {
    return dd !== undefined ? `${mm}/${dd}` : `${yy}/${mm}`;
  }
  // For 1Y: uniformly format all ticks (including the final tick) as YY/MM.
  return `${yy}/${mm}`;
}
