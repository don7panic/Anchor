// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
//
// Ported from TauricResearch/TradingAgents (src/contracts/dates.ts)
// at commit 1d94c9c3a81567987d56b14b093f98fa995b71cd.
// Minimal extraction of pure UTC calendar date helpers (dayOf, isCalendarDate, daysBetween)
// for Anchor strict TypeScript and Biome formatting.

/** The UTC day of `instant`. */
export function dayOf(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

/** Whether `date` is a YYYY-MM-DD day on the calendar, not only shaped like one (2026-02-31 is not). */
export function isCalendarDate(date: string): boolean {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(ms) && dayOf(new Date(ms)) === date;
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}
