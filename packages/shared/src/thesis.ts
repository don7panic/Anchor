import { z } from "zod";
import { marketCurrencySchema, marketSymbolSchema } from "./market.js";

function isSingleLineControlChar(code: number): boolean {
  return code <= 0x1f || code === 0x7f;
}

function isMultiLineControlChar(code: number): boolean {
  return (
    code <= 0x08 ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f
  );
}

/** 去除单行文本中的全部控制字符并折叠多余空白。 */
export function sanitizeSingleLine(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += isSingleLineControlChar(code) ? " " : value.charAt(i);
  }
  return out.replace(/\s+/g, " ").trim();
}

/** 去除多行文本中的控制字符（保留制表符与换行符）。 */
export function sanitizeMultiLine(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (!isMultiLineControlChar(code)) {
      out += value.charAt(i);
    }
  }
  return out.trim();
}

const singleLineText = (max: number) =>
  z.string().transform(sanitizeSingleLine).pipe(z.string().min(1).max(max));

const optionalSingleLineText = (max: number) =>
  z
    .string()
    .transform(sanitizeSingleLine)
    .pipe(z.string().max(max))
    .transform((v) => (v.length > 0 ? v : null));

const multiLineText = (max: number) =>
  z.string().transform(sanitizeMultiLine).pipe(z.string().min(1).max(max));

const optionalMultiLineText = (max: number) =>
  z
    .string()
    .transform(sanitizeMultiLine)
    .pipe(z.string().max(max))
    .transform((v) => (v.length > 0 ? v : null));

export const thesisRatingSchema = z.enum(["buy", "hold", "avoid", "neutral"]);
export type ThesisRating = z.infer<typeof thesisRatingSchema>;

export const thesisStatusSchema = z.enum(["active", "archived"]);
export type ThesisStatus = z.infer<typeof thesisStatusSchema>;

export const thesisAssumptionStatusSchema = z.enum([
  "pending",
  "confirmed",
  "challenged",
  "invalidated",
]);
export type ThesisAssumptionStatus = z.infer<typeof thesisAssumptionStatusSchema>;

export const thesisReviewOutcomeSchema = z.enum([
  "right_logic_profit",
  "lucky_profit",
  "wrong_logic_loss",
  "discipline_breach",
]);
export type ThesisReviewOutcome = z.infer<typeof thesisReviewOutcomeSchema>;

export const thesisAssumptionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    text: singleLineText(300),
    status: thesisAssumptionStatusSchema.default("pending"),
    note: optionalSingleLineText(300).nullable().optional(),
  })
  .strict();
export type ThesisAssumption = z.infer<typeof thesisAssumptionSchema>;

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(date);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  }, "日期格式无效");

// 与 packages/shared/src/evidence.ts 的 observationTime 保持一致，兼容纯日期 YYYY-MM-DD 与带时区 RFC3339 时间戳
export const thesisBaselineAtSchema = z.union([dateOnly, z.string().datetime({ offset: true })]);

export const thesisSymbolSchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(marketSymbolSchema);

function hasDuplicateAssumptionIds(assumptions: readonly ThesisAssumption[]): boolean {
  const ids = new Set<string>();
  for (const item of assumptions) {
    if (ids.has(item.id)) {
      return true;
    }
    ids.add(item.id);
  }
  return false;
}

export const thesisSchema = z
  .object({
    id: z.string().min(1).max(64),
    symbol: marketSymbolSchema,
    name: z.string().min(1).max(200).nullable(),
    rating: thesisRatingSchema,
    coreClaim: z.string().min(1).max(1000),
    assumptions: z.array(thesisAssumptionSchema).max(10),
    killCriteria: z.array(z.string().min(1).max(300)).max(10),
    baselinePrice: z.number().finite().positive().nullable(),
    baselineCurrency: marketCurrencySchema.nullable(),
    baselineAt: thesisBaselineAtSchema.nullable(),
    sourceSessionId: z.string().min(1).max(128).nullable(),
    sourceTurnId: z.string().min(1).max(128).nullable(),
    status: thesisStatusSchema,
    reviewOutcome: thesisReviewOutcomeSchema.nullable(),
    reviewNote: z.string().max(2000).nullable(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
export type ThesisRecord = z.infer<typeof thesisSchema>;

export const createThesisRequestSchema = z
  .object({
    symbol: thesisSymbolSchema,
    name: optionalSingleLineText(200).nullable().optional(),
    rating: thesisRatingSchema,
    coreClaim: multiLineText(1000),
    assumptions: z.array(thesisAssumptionSchema).max(10).default([]),
    killCriteria: z.array(singleLineText(300)).max(10).default([]),
    baselinePrice: z.number().finite().positive().nullable().optional(),
    baselineCurrency: marketCurrencySchema.nullable().optional(),
    baselineAt: thesisBaselineAtSchema.nullable().optional(),
    sourceSessionId: z.string().trim().min(1).max(128).nullable().optional(),
    sourceTurnId: z.string().trim().min(1).max(128).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasPrice = data.baselinePrice !== undefined && data.baselinePrice !== null;
    const hasCurrency = data.baselineCurrency !== undefined && data.baselineCurrency !== null;
    if (hasPrice !== hasCurrency) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "基准价与基准币种必须同时提供或同时为空",
        path: [hasPrice ? "baselineCurrency" : "baselinePrice"],
      });
    }
    if (hasDuplicateAssumptionIds(data.assumptions)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "假设 ID 不得重复",
        path: ["assumptions"],
      });
    }
  });
export type CreateThesisRequest = z.infer<typeof createThesisRequestSchema>;

export const updateThesisRequestSchema = z
  .object({
    name: optionalSingleLineText(200).nullable().optional(),
    rating: thesisRatingSchema.optional(),
    coreClaim: multiLineText(1000).optional(),
    assumptions: z.array(thesisAssumptionSchema).max(10).optional(),
    killCriteria: z.array(singleLineText(300)).max(10).optional(),
    status: thesisStatusSchema.optional(),
    reviewOutcome: thesisReviewOutcomeSchema.nullable().optional(),
    reviewNote: optionalMultiLineText(2000).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Object.values(data).every((v) => v === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "至少需要提供一个更新字段",
      });
    }
    if (data.assumptions && hasDuplicateAssumptionIds(data.assumptions)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "假设 ID 不得重复",
        path: ["assumptions"],
      });
    }
  });
export type UpdateThesisRequest = z.infer<typeof updateThesisRequestSchema>;

export const listThesesResponseSchema = z
  .object({
    theses: z.array(thesisSchema),
  })
  .strict();
export type ListThesesResponse = z.infer<typeof listThesesResponseSchema>;

export const thesisResponseSchema = z
  .object({
    thesis: thesisSchema,
  })
  .strict();
export type ThesisResponse = z.infer<typeof thesisResponseSchema>;

export const deleteThesisResponseSchema = z
  .object({
    id: z.string().min(1),
    deleted: z.boolean(),
  })
  .strict();
export type DeleteThesisResponse = z.infer<typeof deleteThesisResponseSchema>;
