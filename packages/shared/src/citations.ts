// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
//
// Modified by Anchor contributors (2026):
// Ported from TauricResearch/TradingAgents (commit 1d94c9c3a81567987d56b14b093f98fa995b71cd):
// - src/contracts/citations.ts (`citedIds`, `numberCitations`, `sourceLine`)
// - src/tools/evidence-store.ts (`citationsOf`)
// Adaptations for Anchor:
// - Switched evidence ID format from `e<int>` to content-hashed `ev_<8hex>` (`/^ev_[0-9a-f]{8}$/`).
// - Removed numeric range expansion (hash IDs cannot be expanded as integer ranges).
// - Preserved dangling citations in `numberCitations` for explicit UI audit warnings.
// - Extended `citationsOf` to return `{ numberedMarkdown, sources, validCitations, missingCitations, unusedEvidenceIds }`.

import { z } from "zod";
import { type EvidenceRecord, evidenceIdSchema, evidenceKindSchema } from "./evidence.js";

/** A cited source: its display number in the report and the evidence metadata it stands for. */
export const citationSourceSchema = z.object({
  n: z.number().int().positive(),
  evidenceId: evidenceIdSchema,
  kind: evidenceKindSchema,
  source: z.string().min(1),
  title: z.string().min(1),
  asOf: z.string().min(1),
  summary: z.string(),
  url: z.string().nullable().optional(),
});
export type CitationSource = z.infer<typeof citationSourceSchema>;

export interface CitationAuditResult {
  numberedMarkdown: string;
  sources: CitationSource[];
  validCitations: string[];
  missingCitations: string[];
  unusedEvidenceIds: string[];
}

/** One Anchor evidence ID: `ev_` followed by exactly 8 lowercase hex characters. */
const ITEM = String.raw`ev_[0-9a-f]{8}`;
/** A bracket of one or more evidence IDs separated by commas or semicolons: `[ev_1a2b3c4d]`, `[ev_1a2b3c4d, ev_5e6f7a8b]`. */
const GROUP = new RegExp(String.raw`\[\s*(${ITEM}(?:\s*[,;]\s*${ITEM})*)\s*\]`, "g");

function idsOf(group: string): string[] {
  return group
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Format a cited source as a single plain-text line:
 * `"[1] AAPL Q4 Revenue (Longbridge, as of 2026-11-19)"`.
 */
export function sourceLine(source: CitationSource): string {
  return `[${source.n}] ${source.title} (${source.source}, as of ${source.asOf})`;
}

/**
 * The evidence IDs a markdown report cites, deduplicated in order of first appearance.
 */
export function citedIds(text: string): string[] {
  const ids = new Set<string>();
  for (const [, group] of text.matchAll(GROUP)) {
    for (const id of idsOf(group as string)) {
      ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Rewrite cited evidence IDs in `text` to their 1-based source numbers (`[ev_aaaa1111, ev_bbbb2222]` -> `[1, 2]`).
 * Unknown / dangling evidence IDs are preserved verbatim (not assigned a number) so the UI can highlight them.
 */
export function numberCitations(
  text: string,
  sources: readonly Pick<CitationSource, "evidenceId" | "n">[],
): string {
  const numbers = new Map(sources.map((source) => [source.evidenceId, source.n]));
  return text.replace(GROUP, (_whole, group: string) => {
    const tokens: string[] = [];
    const seen = new Set<string>();
    for (const id of idsOf(group)) {
      const n = numbers.get(id);
      const token = n !== undefined ? String(n) : id;
      if (!seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }
    return `[${tokens.join(", ")}]`;
  });
}

/**
 * Audit and number all citations in `markdown` against the session's `evidence` records.
 */
export function citationsOf(
  markdown: string,
  evidence: readonly EvidenceRecord[],
): CitationAuditResult {
  const byId = new Map<string, EvidenceRecord>();
  for (const record of evidence) {
    if (!byId.has(record.evidenceId)) {
      byId.set(record.evidenceId, record);
    }
  }

  const sources: CitationSource[] = [];
  const validCitations: string[] = [];
  const missingCitations: string[] = [];
  const citedSet = new Set<string>();

  for (const id of citedIds(markdown)) {
    const record = byId.get(id);
    if (!record) {
      missingCitations.push(id);
      continue;
    }
    citedSet.add(id);
    validCitations.push(id);
    sources.push({
      n: sources.length + 1,
      evidenceId: record.evidenceId,
      kind: record.kind,
      source: record.source,
      title: record.title,
      asOf: record.asOf,
      summary: record.summary,
      ...(record.url !== undefined ? { url: record.url } : {}),
    });
  }

  const unusedEvidenceIds: string[] = [];
  for (const id of byId.keys()) {
    if (!citedSet.has(id)) {
      unusedEvidenceIds.push(id);
    }
  }

  const numberedMarkdown = numberCitations(markdown, sources);
  return {
    numberedMarkdown,
    sources,
    validCitations,
    missingCitations,
    unusedEvidenceIds,
  };
}
