// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
//
// Ported from TauricResearch/TradingAgents (src/contracts/limits.ts)
// at commit 1d94c9c3a81567987d56b14b093f98fa995b71cd.
// Minimal extraction of compute constants (SCREEN, PORTFOLIO, OPTIMIZER, INDICATORS)
// for Anchor strict TypeScript and Biome formatting.

/** Sector screens: a fiscal year this far from the sector's usual end is marked; years of lengths further apart are not compared. */
export const SCREEN = { offCalendarDays: 183, lengthDays: 30 } as const;

/** Portfolio tools: the most holdings one call takes, and how far weights may sum from 1 before a note says so. */
export const PORTFOLIO = {
  holdings: 20,
  weightSumTolerance: 1e-9,
  /** A portfolio variance at or below this fraction of its holdings' own (weighted) variances is 0. */
  varianceTolerance: 1e-12,
  /** Efficient-frontier points one optimization gives at most. */
  frontierPoints: 10,
} as const;

/**
 * The portfolio optimizer's iterations: an active-set solve stops when no held weight's multiplier is
 * wrong by more than the tolerance (relative), or at its cap; risk parity stops when no weight moves by
 * more than the tolerance; a one-dimensional search (golden section, bisection, doubling) takes at most
 * a fixed number of steps. The frontier's high end is reached when its return is within the end
 * tolerance of the spread of mean returns. Risk parity's shares of variance are equal within the share
 * tolerance.
 */
export const OPTIMIZER = {
  activeSetIterations: 1_000,
  riskParitySweeps: 10_000,
  tolerance: 1e-13,
  searchSteps: 60,
  endTolerance: 1e-10,
  shareTolerance: 1e-8,
} as const;

/**
 * The indicators tool: indicators one call computes and the longest period it takes; per line, the
 * crossings of each kind and the last values its result lists (the rest is in its data).
 */
export const INDICATORS = { perCall: 6, maxPeriod: 250, events: 10, tail: 10 } as const;
