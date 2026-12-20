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
