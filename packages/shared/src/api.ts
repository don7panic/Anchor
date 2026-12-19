import { z } from "zod";
import { sessionStatusSchema, workbenchEventSchema } from "./events.js";
import { evidenceRecordSchema, reportBundleSchema } from "./evidence.js";

export { sessionStatusSchema, type SessionStatus } from "./events.js";

export const agentProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  transport: z.enum(["http", "stdio-shim"]).optional(),
  quotaErrorPatterns: z.array(z.string()).optional(),
  available: z.boolean().optional(),
  authenticatedHint: z.string().optional(),
});
export type AgentProfile = z.infer<typeof agentProfileSchema>;

export const preflightAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  available: z.boolean(),
  command: z.string().min(1),
  authenticatedHint: z.string().optional(),
});
export type PreflightAgent = z.infer<typeof preflightAgentSchema>;

export const preflightResponseSchema = z.object({
  agents: z.array(preflightAgentSchema),
  datasources: z.object({
    yahoo: z.boolean(),
    secEdgar: z.object({
      configured: z.boolean(),
      userAgentSet: z.boolean(),
    }),
    longport: z.object({
      configured: z.boolean(),
    }),
  }),
});
export type PreflightResponse = z.infer<typeof preflightResponseSchema>;

export const maskedSecretSchema = z.object({
  configured: z.boolean(),
  masked: z.string(),
});
export type MaskedSecret = z.infer<typeof maskedSecretSchema>;

export const datasourceConfigSchema = z.object({
  yahoo: z.object({
    enabled: z.boolean(),
  }),
  secEdgar: z.object({
    configured: z.boolean(),
    userAgentSet: z.boolean(),
    masked: z.string(),
  }),
  longport: z.object({
    enabled: z.boolean(),
    configured: z.boolean(),
    masked: z.string(),
    readOnlyAllowlist: z.array(z.string()).optional(),
  }),
});
export type DatasourceConfig = z.infer<typeof datasourceConfigSchema>;

export const updateDatasourcesRequestSchema = z.object({
  secEdgar: z
    .object({
      userAgent: z.string().min(1),
    })
    .optional(),
  longport: z
    .object({
      enabled: z.boolean().optional(),
      appKey: z.string().min(1).optional(),
      appSecret: z.string().min(1).optional(),
      accessToken: z.string().min(1).optional(),
    })
    .optional(),
});
export type UpdateDatasourcesRequest = z.infer<typeof updateDatasourcesRequestSchema>;

export const researchSessionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  ticker: z.string().nullable().optional(),
  status: sessionStatusSchema,
  preferredAgent: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ResearchSession = z.infer<typeof researchSessionSchema>;

export const listSessionsResponseSchema = z.object({
  sessions: z.array(researchSessionSchema),
});
export type ListSessionsResponse = z.infer<typeof listSessionsResponseSchema>;

export const createSessionRequestSchema = z.object({
  title: z.string().min(1).optional(),
  ticker: z.string().min(1).optional(),
  prompt: z.string().min(1),
  agentId: z.string().min(1),
  skillId: z.string().min(1).optional(),
});
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

export const createSessionResponseSchema = z.object({
  session: researchSessionSchema,
});
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;

export const sessionDetailResponseSchema = z.object({
  session: researchSessionSchema,
  report: reportBundleSchema.nullable(),
  evidence: z.array(evidenceRecordSchema),
  events: z.array(workbenchEventSchema).optional(),
});
export type SessionDetailResponse = z.infer<typeof sessionDetailResponseSchema>;

export const resumeSessionRequestSchema = z.object({
  agentId: z.string().min(1).optional(),
});
export type ResumeSessionRequest = z.infer<typeof resumeSessionRequestSchema>;

export const resumeSessionResponseSchema = z.object({
  session: researchSessionSchema,
});
export type ResumeSessionResponse = z.infer<typeof resumeSessionResponseSchema>;

export const cancelSessionResponseSchema = z.object({
  session: researchSessionSchema,
  cancelled: z.boolean(),
});
export type CancelSessionResponse = z.infer<typeof cancelSessionResponseSchema>;

export const wsSubscribeFrameSchema = z.object({
  type: z.literal("subscribe"),
  sessionId: z.string().min(1),
  lastSeq: z.number().int().nonnegative(),
});
export type WsSubscribeFrame = z.infer<typeof wsSubscribeFrameSchema>;

export const wsPingFrameSchema = z.object({
  type: z.literal("ping"),
});
export type WsPingFrame = z.infer<typeof wsPingFrameSchema>;

export const wsClientFrameSchema = z.discriminatedUnion("type", [
  wsSubscribeFrameSchema,
  wsPingFrameSchema,
]);
export type WsClientFrame = z.infer<typeof wsClientFrameSchema>;

export const wsEventFrameSchema = z.object({
  type: z.literal("event"),
  event: workbenchEventSchema,
});
export type WsEventFrame = z.infer<typeof wsEventFrameSchema>;

export const wsPongFrameSchema = z.object({
  type: z.literal("pong"),
});
export type WsPongFrame = z.infer<typeof wsPongFrameSchema>;

export const wsServerFrameSchema = z.discriminatedUnion("type", [
  wsEventFrameSchema,
  wsPongFrameSchema,
]);
export type WsServerFrame = z.infer<typeof wsServerFrameSchema>;
