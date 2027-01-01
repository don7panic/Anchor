import { z } from "zod";
import { clarificationAnswerSchema, clarificationSetSchema } from "./clarification.js";
import { researchModeSchema, sessionStatusSchema, workbenchEventSchema } from "./events.js";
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

export const modelSelectionSchema = z.object({
  modelId: z.string().max(512).optional(),
  effortId: z.string().max(512).optional(),
});
export type ModelSelection = z.infer<typeof modelSelectionSchema>;
export const researchPreferenceSchema = modelSelectionSchema.extend({
  agentId: z.enum(["codex", "agy"]),
});
export type ResearchPreference = z.infer<typeof researchPreferenceSchema>;
export const DEFAULT_RESEARCH_PREFERENCE: ResearchPreference = {
  agentId: "codex",
  modelId: "dim-oauth/gpt-6.2-sol",
  effortId: "medium",
};
export const enginePolicySchema = z
  .object({ agentId: z.enum(["codex", "agy"]), enabled: z.boolean() })
  .strict();
const choiceSchema = z.object({ value: z.string(), name: z.string() });
export const catalogSelectSchema = z
  .object({
    id: z.string(),
    category: z.string(),
    currentValue: z.string(),
    options: z.array(
      z.union([choiceSchema, z.object({ name: z.string(), options: z.array(choiceSchema) })]),
    ),
  })
  .refine((item) => {
    const values = item.options
      .flatMap((option) => ("options" in option ? option.options : [option]))
      .map((option) => option.value);
    return new Set(values).size === values.length && values.includes(item.currentValue);
  }, "ACP choices must be unique and contain the current value");
export const catalogSchema = z.object({
  model: catalogSelectSchema,
  effort: catalogSelectSchema.optional(),
});
export type ModelCatalog = z.infer<typeof catalogSchema>;
export const catalogRequestSchema = z
  .object({
    agentId: z.enum(["codex", "agy"]).default("codex"),
    modelId: z.string().max(512).optional(),
    forceRefresh: z.boolean().optional(),
  })
  .strict();

export const preflightAgentSchema = z.object({
  enabled: z.boolean().optional(),
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  available: z.boolean(),
  command: z.string().min(1),
  authenticatedHint: z.string().optional(),
});
export type PreflightAgent = z.infer<typeof preflightAgentSchema>;

export const longportTransportSchema = z.enum(["hosted", "stdio"]);
export const longportRuntimeSchema = z.object({
  state: z.enum([
    "disabled",
    "unconfigured",
    "connecting",
    "ready",
    "not_installed",
    "unauthorized",
    "unavailable",
  ]),
  authentication: z.enum(["unknown", "authenticated", "unauthorized", "missing"]),
  reachable: z.boolean(),
  tools: z.array(z.string()),
  guidance: z.string(),
});
export type LongportRuntime = z.infer<typeof longportRuntimeSchema>;

export const fuyaoRuntimeSchema = z.object({
  state: z.enum(["disabled", "unconfigured", "connecting", "ready", "unauthorized", "unavailable"]),
  reachable: z.boolean(),
  tools: z.array(z.string()),
  guidance: z.string(),
});
export type FuyaoRuntime = z.infer<typeof fuyaoRuntimeSchema>;

export const preflightResponseSchema = z.object({
  preference: researchPreferenceSchema.optional(),
  agents: z.array(preflightAgentSchema),
  datasources: z.object({
    yahoo: z.boolean(),
    longport: z.object({
      configured: z.boolean(),
      enabled: z.boolean().optional(),
      transport: longportTransportSchema.optional(),
      runtime: longportRuntimeSchema.optional(),
    }),
  }),
});
export type PreflightResponse = z.infer<typeof preflightResponseSchema>;

export const maskedSecretSchema = z.object({
  configured: z.boolean(),
  masked: z.string(),
});
export type MaskedSecret = z.infer<typeof maskedSecretSchema>;

export const freeMarketSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  markets: z.array(z.string().min(1)),
  capabilities: z.array(z.string().min(1)).optional(),
  description: z.string().min(1).optional(),
});
export type FreeMarketSource = z.infer<typeof freeMarketSourceSchema>;

export const datasourceConfigSchema = z.object({
  yahoo: z.object({
    enabled: z.boolean(),
  }),
  longport: z.object({
    enabled: z.boolean(),
    configured: z.boolean(),
    masked: z.string(),
    readOnlyAllowlist: z.array(z.string()).optional(),
    transport: longportTransportSchema.optional(),
    runtime: longportRuntimeSchema.optional(),
  }),
  fuyao: z
    .object({
      enabled: z.boolean(),
      configured: z.boolean(),
      masked: z.string(),
      endpointUrl: z.string().optional(),
      runtime: fuyaoRuntimeSchema.optional(),
    })
    .optional(),
  freeMarketSources: z.array(freeMarketSourceSchema).optional(),
});
export type DatasourceConfig = z.infer<typeof datasourceConfigSchema>;

export const updateDatasourcesRequestSchema = z.object({
  longport: z
    .object({
      enabled: z.boolean().optional(),
      transport: longportTransportSchema.optional(),
      oauthAccessToken: z.string().min(1).optional(),
      oauthRefreshToken: z.string().min(1).optional(),
      oauthExpiresAt: z.number().finite().optional(),
      appKey: z.string().min(1).optional(),
      appSecret: z.string().min(1).optional(),
      accessToken: z.string().min(1).optional(),
    })
    .optional(),
  fuyao: z
    .object({
      enabled: z.boolean().optional(),
      endpointUrl: z.string().min(1).optional(),
      apiKey: z.string().min(1).optional(),
    })
    .optional(),
});
export type UpdateDatasourcesRequest = z.infer<typeof updateDatasourcesRequestSchema>;

export const discoveredMcpServerSchema = z.object({
  id: z.string().min(1),
  sourceAgent: z.string().min(1),
  sourcePath: z.string().min(1),
  serverName: z.string().min(1),
  transport: z.enum(["stdio", "http", "sse"]),
  command: z.string().optional(),
  url: z.string().optional(),
  hasCredentials: z.boolean(),
  importable: z.boolean(),
});
export type DiscoveredMcpServer = z.infer<typeof discoveredMcpServerSchema>;

export const mcpDiscoveryResponseSchema = z.object({
  longportBinaryFound: z.boolean(),
  scannedAgents: z.array(z.string()),
  longportCandidates: z.array(discoveredMcpServerSchema),
});
export type McpDiscoveryResponse = z.infer<typeof mcpDiscoveryResponseSchema>;

export const importLongportRequestSchema = z.object({
  candidateId: z.string().min(1),
});
export type ImportLongportRequest = z.infer<typeof importLongportRequestSchema>;

export const portfolioPositionSchema = z.object({
  symbol: z.string().min(1),
  name: z.string().optional(),
  market: z.string().optional(),
  quantity: z.number(),
  costPrice: z.number().nullable().optional(),
  lastPrice: z.number().nullable().optional(),
  marketValue: z.number().nullable().optional(),
  pnl: z.number().nullable().optional(),
  pnlPct: z.number().nullable().optional(),
  weightPct: z.number().nullable().optional(),
  currency: z.string().default("USD"),
});
export type PortfolioPosition = z.infer<typeof portfolioPositionSchema>;

export const portfolioSnapshotSchema = z.object({
  connectorId: z.string().min(1),
  connectorName: z.string().min(1),
  connected: z.boolean(),
  portfolioSupported: z.boolean(),
  syncedAt: z.string().nullable().optional(),
  totalMarketValue: z.number().nullable().optional(),
  cashBalance: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
  positions: z.array(portfolioPositionSchema),
  note: z.string().nullable().optional(),
});
export type PortfolioSnapshot = z.infer<typeof portfolioSnapshotSchema>;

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

export const createSessionRequestSchema = modelSelectionSchema.extend({
  title: z.string().min(1).optional(),
  ticker: z.string().min(1).optional(),
  prompt: z.string().min(1),
  agentId: z.string().min(1),
  skillId: z.string().min(1).optional(),
  mode: researchModeSchema.optional(),
  plainLanguage: z.boolean().optional(),
});
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

export const sessionTurnStatusSchema = z.enum([
  "RUNNING",
  "AWAITING_CLARIFICATION",
  "COMPLETED",
  "PAUSED_QUOTA",
  "INTERRUPTED",
  "FAILED",
]);
export type SessionTurnStatus = z.infer<typeof sessionTurnStatusSchema>;

export const sessionTurnSchema = z.object({
  requestedConfig: modelSelectionSchema.optional(),
  actualConfig: modelSelectionSchema.extend({ mode: z.string().optional() }).optional(),
  id: z.string().min(1),
  sessionId: z.string().min(1),
  turnIndex: z.number().int().positive(),
  prompt: z.string().min(1),
  mode: researchModeSchema,
  agentId: z.string().min(1),
  skillId: z.string().min(1).nullable(),
  approvedPlanTurnId: z.string().min(1).nullable().optional(),
  plainLanguage: z.boolean().optional(),
  status: sessionTurnStatusSchema,
  report: reportBundleSchema.nullable(),
  createdAt: z.string().min(1),
  completedAt: z.string().min(1).nullable(),
});
export type SessionTurn = z.infer<typeof sessionTurnSchema>;

export const createSessionResponseSchema = z.object({
  session: researchSessionSchema,
  turn: sessionTurnSchema.optional(),
});
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;

export const createTurnRequestSchema = modelSelectionSchema.extend({
  prompt: z.string().min(1),
  mode: researchModeSchema.optional(),
  agentId: z.string().min(1).optional(),
  skillId: z.string().min(1).optional(),
  approvedPlanTurnId: z.string().min(1).optional(),
  plainLanguage: z.boolean().optional(),
});
export type CreateTurnRequest = z.infer<typeof createTurnRequestSchema>;

export const createTurnResponseSchema = z.object({
  session: researchSessionSchema,
  turn: sessionTurnSchema,
});
export type CreateTurnResponse = z.infer<typeof createTurnResponseSchema>;

export const sessionDetailResponseSchema = z.object({
  session: researchSessionSchema,
  turns: z.array(sessionTurnSchema).optional(),
  report: reportBundleSchema.nullable(),
  evidence: z.array(evidenceRecordSchema),
  events: z.array(workbenchEventSchema).optional(),
  pendingClarification: clarificationSetSchema.nullable().optional(),
});
export type SessionDetailResponse = z.infer<typeof sessionDetailResponseSchema>;

export const submitClarificationResponseSchema = z.object({
  set: clarificationSetSchema,
  answer: clarificationAnswerSchema.optional(),
  answers: z.array(clarificationAnswerSchema).optional(),
  resumed: z.boolean().optional(),
  session: researchSessionSchema.optional(),
  turn: sessionTurnSchema.optional(),
});
export type SubmitClarificationResponse = z.infer<typeof submitClarificationResponseSchema>;

export const skillGroupSchema = z.enum(["Companies", "Valuation", "Markets", "Risk"]);
export type SkillGroup = z.infer<typeof skillGroupSchema>;

export const skillSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  group: skillGroupSchema,
  description: z.string().min(1),
  recommendedTools: z.array(z.string().min(1)),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;

export const listSkillsResponseSchema = z.object({
  skills: z.array(skillSummarySchema),
});
export type ListSkillsResponse = z.infer<typeof listSkillsResponseSchema>;

export const resumeSessionRequestSchema = modelSelectionSchema.extend({
  agentId: z.string().min(1).optional(),
});
export type ResumeSessionRequest = z.infer<typeof resumeSessionRequestSchema>;

export const resumeSessionResponseSchema = z.object({
  session: researchSessionSchema,
  turn: sessionTurnSchema.optional(),
});
export type ResumeSessionResponse = z.infer<typeof resumeSessionResponseSchema>;

export const cancelSessionResponseSchema = z.object({
  session: researchSessionSchema,
  cancelled: z.boolean(),
});
export type CancelSessionResponse = z.infer<typeof cancelSessionResponseSchema>;

export const deleteSessionResponseSchema = z.object({
  id: z.string().min(1),
  deleted: z.boolean(),
});
export type DeleteSessionResponse = z.infer<typeof deleteSessionResponseSchema>;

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
