import { z } from "zod";

export const clarificationOptionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    label: z.string().trim().min(1).max(160),
    custom: z.boolean().default(false),
  })
  .strict();

export const clarificationQuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    prompt: z.string().trim().min(1).max(1000),
    options: z.array(clarificationOptionSchema).min(2).max(4),
    allowCustom: z.boolean().default(false),
  })
  .strict();

export const askUserRequestSchema = z
  .object({
    questions: z.array(clarificationQuestionSchema).min(1).max(3),
  })
  .strict();

export const clarificationSetSchema = z
  .object({
    turnId: z.string().min(1),
    sessionId: z.string().min(1),
    questions: z.array(clarificationQuestionSchema).min(1).max(3),
    createdAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
  })
  .strict();

export const clarificationAnswerSchema = z
  .object({
    answerToTurnId: z.string().min(1),
    questionId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    optionId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,31}$/)
      .optional(),
    customText: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export const clarificationAnswerItemSchema = z
  .object({
    questionId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    optionId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,31}$/)
      .optional(),
    customText: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .refine(
    (item) => item.optionId !== undefined || item.customText !== undefined,
    "Each clarification answer must include optionId or customText",
  );

export const clarificationBatchAnswerSchema = z
  .object({
    answerToTurnId: z.string().min(1),
    answers: z.array(clarificationAnswerItemSchema).min(1).max(3),
  })
  .strict();

export const clarificationAnswerRequestSchema = z.union([
  clarificationAnswerSchema,
  clarificationBatchAnswerSchema,
]);

export type ClarificationOption = z.infer<typeof clarificationOptionSchema>;
export type ClarificationQuestion = z.infer<typeof clarificationQuestionSchema>;
export type ClarificationSet = z.infer<typeof clarificationSetSchema>;
export type ClarificationAnswer = z.infer<typeof clarificationAnswerSchema>;
export type ClarificationAnswerItem = z.infer<typeof clarificationAnswerItemSchema>;
export type ClarificationBatchAnswer = z.infer<typeof clarificationBatchAnswerSchema>;
export type ClarificationAnswerRequest = z.infer<typeof clarificationAnswerRequestSchema>;
