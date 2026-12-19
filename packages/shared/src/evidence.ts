import { z } from "zod";

export const EVIDENCE_ID_REGEX = /^ev_[0-9a-f]{8}$/;

export const evidenceIdSchema = z
  .string()
  .regex(EVIDENCE_ID_REGEX, "Evidence ID must match ev_<8hex>");
export type EvidenceId = z.infer<typeof evidenceIdSchema>;

export const evidenceKindSchema = z.enum(["data", "compute", "data_gap", "agent_report"]);
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

export const evidenceRecordSchema = z.object({
  evidenceId: evidenceIdSchema,
  sessionId: z.string().min(1),
  kind: evidenceKindSchema,
  source: z.string().min(1),
  title: z.string().min(1),
  url: z.string().nullable().optional(),
  asOf: z.string().min(1),
  summary: z.string(),
  rawPayload: z.unknown(),
  contentHash: z.string().min(1),
  createdAt: z.string().min(1),
});
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;

export const dataGapRecordSchema = evidenceRecordSchema.extend({
  kind: z.literal("data_gap"),
});
export type DataGapRecord = z.infer<typeof dataGapRecordSchema>;

export const reportAuditSchema = z.object({
  validCitations: z.array(evidenceIdSchema),
  missingCitations: z.array(evidenceIdSchema),
  unusedEvidenceIds: z.array(evidenceIdSchema),
});
export type ReportAudit = z.infer<typeof reportAuditSchema>;

export const reportBundleSchema = z.object({
  schemaVersion: z.literal(1),
  sessionId: z.string().min(1).optional(),
  title: z.string().optional(),
  markdown: z.string(),
  frozenEvidence: z.array(evidenceRecordSchema),
  audit: reportAuditSchema,
  generatedAt: z.string().min(1).optional(),
});
export type ReportBundle = z.infer<typeof reportBundleSchema>;
