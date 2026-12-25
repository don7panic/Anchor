import { z } from "zod";
import { clarificationAnswerSchema, clarificationSetSchema } from "./clarification.js";
import { evidenceIdSchema, evidenceKindSchema, reportBundleSchema } from "./evidence.js";

export const WORKBENCH_SCHEMA_VERSION = 1 as const;

export const sessionStatusSchema = z.enum([
  "IDLE",
  "RUNNING",
  "AWAITING_CLARIFICATION",
  "PAUSED_QUOTA",
  "INTERRUPTED",
  "COMPLETED",
  "FAILED",
]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const normalizedErrorCodeSchema = z.enum([
  "ENGINE_QUOTA_OR_AUTH",
  "DATA_SOURCE_ERROR",
  "LOCAL_RUNTIME_ERROR",
]);
export type NormalizedErrorCode = z.infer<typeof normalizedErrorCodeSchema>;

export const toolErrorCodeSchema = z.union([
  normalizedErrorCodeSchema,
  z.enum([
    "TOOL_BUDGET_EXCEEDED",
    "TOOL_BUDGET_SOFT_LIMIT",
    "TOOL_CONCURRENCY_LIMIT",
    "TOOL_NOT_ALLOWED",
    "RUN_CANCELLED",
    "RUN_EXPIRED",
  ]),
]);
export type ToolErrorCode = z.infer<typeof toolErrorCodeSchema>;

export const researchModeSchema = z.enum(["auto", "plan"]);
export type ResearchMode = z.infer<typeof researchModeSchema>;

export const specialistRoleSchema = z.enum(["equity", "macro", "quant", "risk"]);
export type SpecialistRole = z.infer<typeof specialistRoleSchema>;

export const specialistStatusSchema = z.enum(["queued", "running", "completed", "failed"]);
export type SpecialistStatus = z.infer<typeof specialistStatusSchema>;

export const workbenchEventEnvelopeSchema = z.object({
  seq: z.number().int().nonnegative(),
  sessionId: z.string().min(1),
  turnId: z.string().min(1).optional(),
  timestamp: z.string().min(1),
  schemaVersion: z.literal(WORKBENCH_SCHEMA_VERSION),
});
export type WorkbenchEventEnvelope = z.infer<typeof workbenchEventEnvelopeSchema>;

export const sessionStateEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("session.state"),
  status: sessionStatusSchema,
  agentId: z.string().min(1).optional(),
  reason: z.string().optional(),
});
export type SessionStateEvent = z.infer<typeof sessionStateEventSchema>;

export const toolCalledEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("tool.called"),
  toolName: z.string().min(1),
  callId: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  status: z.enum(["started", "succeeded", "failed"]).optional(),
  durationMs: z.number().nonnegative().optional(),
  evidenceId: evidenceIdSchema.optional(),
  errorCode: toolErrorCodeSchema.optional(),
});
export type ToolCalledEvent = z.infer<typeof toolCalledEventSchema>;

export const toolDeniedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("tool.denied"),
  toolName: z.string().min(1),
  reason: z.string().min(1),
  serverName: z.string().optional(),
});
export type ToolDeniedEvent = z.infer<typeof toolDeniedEventSchema>;

export const evidenceRecordedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("evidence.recorded"),
  evidenceId: evidenceIdSchema,
  kind: evidenceKindSchema,
  source: z.string().min(1),
  title: z.string().min(1),
  asOf: z.string().min(1),
  summary: z.string(),
  url: z.string().nullable().optional(),
  rawPayload: z.unknown().optional(),
});
export type EvidenceRecordedEvent = z.infer<typeof evidenceRecordedEventSchema>;

export const agentDeltaEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("agent.delta"),
  text: z.string(),
  stream: z.enum(["thought", "message"]).optional(),
});
export type AgentDeltaEvent = z.infer<typeof agentDeltaEventSchema>;

export const runCompletedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("run.completed"),
  reportId: z.string().min(1).optional(),
  bundle: reportBundleSchema.optional(),
  evidenceCount: z.number().int().nonnegative().optional(),
});
export type RunCompletedEvent = z.infer<typeof runCompletedEventSchema>;

export const runFailedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("run.failed"),
  errorCode: normalizedErrorCodeSchema,
  message: z.string().min(1),
  guidance: z.string().optional(),
  recoverable: z.boolean().optional(),
});
export type RunFailedEvent = z.infer<typeof runFailedEventSchema>;

export const specialistStatusEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("specialist.status"),
  subRunId: z.string().min(1),
  agent: specialistRoleSchema,
  label: z.string().min(1),
  brief: z.string(),
  status: specialistStatusSchema,
  evidenceId: evidenceIdSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});
export type SpecialistStatusEvent = z.infer<typeof specialistStatusEventSchema>;

export const configConfirmedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("config.confirmed"),
  turnId: z.string().min(1),
  modelId: z.string().optional(),
  effortId: z.string().optional(),
  mode: z.string().optional(),
  subRunId: z.string().optional(),
});
export const questionAskedEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("question.asked"),
  turnId: z.string().min(1),
  payload: clarificationSetSchema,
});
export type QuestionAskedEvent = z.infer<typeof questionAskedEventSchema>;

export const questionAnsweredEventSchema = workbenchEventEnvelopeSchema.extend({
  type: z.literal("question.answered"),
  turnId: z.string().min(1),
  payload: clarificationAnswerSchema,
});
export type QuestionAnsweredEvent = z.infer<typeof questionAnsweredEventSchema>;

export const workbenchEventSchema = z.discriminatedUnion("type", [
  configConfirmedEventSchema,
  questionAskedEventSchema,
  questionAnsweredEventSchema,
  sessionStateEventSchema,
  toolCalledEventSchema,
  toolDeniedEventSchema,
  evidenceRecordedEventSchema,
  agentDeltaEventSchema,
  specialistStatusEventSchema,
  runCompletedEventSchema,
  runFailedEventSchema,
]);
export type WorkbenchEvent = z.infer<typeof workbenchEventSchema>;
export type WorkbenchEventType = WorkbenchEvent["type"];
