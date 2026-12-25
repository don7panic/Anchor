// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
//
// Ported from TauricResearch/TradingAgents (src/engine/calendar.ts)
// at commit 1d94c9c3a81567987d56b14b093f98fa995b71cd.
// Modifications for Anchor:
// - Inlined UTC `withWeekday` formatter without external contract dependency.

const DAYS_BEFORE = 7;
const UTC_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function withWeekday(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  const weekday = UTC_WEEKDAYS[date.getUTCDay()] ?? "Unknown";
  return `${isoDate} (${weekday})`;
}

export function calendarContext(now: Date = new Date()): string {
  const isoToday = now.toISOString().slice(0, 10);
  const today = new Date(`${isoToday}T00:00:00Z`);
  const before = Array.from({ length: DAYS_BEFORE }, (_, i) => {
    const prev = new Date(today.getTime() - (i + 1) * 86_400_000);
    return withWeekday(prev.toISOString().slice(0, 10));
  }).join(", ");
  return `Calendar (UTC): today is ${withWeekday(isoToday)}. The ${DAYS_BEFORE} days before: ${before}.`;
}
