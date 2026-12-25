import { describe, expect, it } from "vitest";
import {
  clarificationAnswerItemSchema,
  clarificationAnswerRequestSchema,
  clarificationAnswerSchema,
  clarificationBatchAnswerSchema,
  clarificationSetSchema,
} from "../src/clarification.js";
import {
  questionAnsweredEventSchema,
  questionAskedEventSchema,
  workbenchEventSchema,
} from "../src/events.js";

const option = { id: "alpha", label: "Alpha" };
const question = {
  id: "choice",
  prompt: "Choose one",
  options: [option, { id: "beta", label: "Beta" }],
};

describe("clarification contracts", () => {
  it("accepts a valid set", () => {
    const result = clarificationSetSchema.parse({
      turnId: "turn-1",
      sessionId: "session-1",
      questions: [question],
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T01:00:00.000Z",
    });

    expect(result.questions[0]?.options[0]?.custom).toBe(false);
  });

  it("rejects sets with zero or four questions", () => {
    const base = {
      turnId: "turn-1",
      sessionId: "session-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T01:00:00.000Z",
    };

    expect(() => clarificationSetSchema.parse({ ...base, questions: [] })).toThrow();
    expect(() =>
      clarificationSetSchema.parse({
        ...base,
        questions: [question, question, question, question],
      }),
    ).toThrow();
  });

  it("rejects an invalid option count", () => {
    expect(() =>
      clarificationSetSchema.parse({
        turnId: "turn-1",
        sessionId: "session-1",
        questions: [{ ...question, options: [option] }],
        createdAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-01T01:00:00.000Z",
      }),
    ).toThrow();
  });

  it("accepts an answer", () => {
    expect(
      clarificationAnswerSchema.parse({
        answerToTurnId: "turn-1",
        questionId: "choice",
        optionId: "alpha",
        customText: "Additional context",
      }),
    ).toMatchObject({ answerToTurnId: "turn-1", questionId: "choice" });
  });

  it("parses a question asked event", () => {
    const event = questionAskedEventSchema.parse({
      seq: 1,
      sessionId: "session-1",
      turnId: "turn-1",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      type: "question.asked",
      payload: {
        turnId: "turn-1",
        sessionId: "session-1",
        questions: [question],
        createdAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-01T01:00:00.000Z",
      },
    });

    expect(workbenchEventSchema.parse(event).type).toBe("question.asked");
  });

  it("parses a question answered event", () => {
    const event = questionAnsweredEventSchema.parse({
      seq: 2,
      sessionId: "session-1",
      turnId: "turn-2",
      timestamp: "2026-01-01T00:05:00.000Z",
      schemaVersion: 1,
      type: "question.answered",
      payload: {
        answerToTurnId: "turn-1",
        questionId: "choice",
        optionId: "alpha",
      },
    });

    expect(workbenchEventSchema.parse(event).type).toBe("question.answered");
  });

  it("validates clarificationAnswerItemSchema (TC-CLR-SH-02)", () => {
    expect(
      clarificationAnswerItemSchema.parse({
        questionId: "q1",
        optionId: "alpha",
      }),
    ).toEqual({ questionId: "q1", optionId: "alpha" });

    expect(
      clarificationAnswerItemSchema.parse({
        questionId: "q2",
        customText: "  Focus on 2026 guidance  ",
      }),
    ).toEqual({ questionId: "q2", customText: "Focus on 2026 guidance" });

    expect(
      clarificationAnswerItemSchema.parse({
        questionId: "q3",
        optionId: "other",
        customText: "Extra details",
      }),
    ).toEqual({ questionId: "q3", optionId: "other", customText: "Extra details" });

    expect(clarificationAnswerItemSchema.safeParse({ questionId: "q1" }).success).toBe(false);
    expect(
      clarificationAnswerItemSchema.safeParse({ questionId: "q1", customText: "   " }).success,
    ).toBe(false);
    expect(
      clarificationAnswerItemSchema.safeParse({
        questionId: "q1",
        optionId: "alpha",
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("validates clarificationBatchAnswerSchema for 1..3 answers and rejects invalid payloads (TC-CLR-SH-02)", () => {
    const one = clarificationBatchAnswerSchema.parse({
      answerToTurnId: "turn-1",
      answers: [{ questionId: "q1", optionId: "alpha" }],
    });
    expect(one.answers).toHaveLength(1);

    const three = clarificationBatchAnswerSchema.parse({
      answerToTurnId: "turn-1",
      answers: [
        { questionId: "q1", optionId: "alpha" },
        { questionId: "q2", customText: "Next 12 months" },
        { questionId: "q3", optionId: "beta", customText: "Include peers" },
      ],
    });
    expect(three.answers).toHaveLength(3);

    expect(
      clarificationBatchAnswerSchema.safeParse({
        answerToTurnId: "turn-1",
        answers: [],
      }).success,
    ).toBe(false);

    expect(
      clarificationBatchAnswerSchema.safeParse({
        answerToTurnId: "turn-1",
        answers: [
          { questionId: "q1", optionId: "alpha" },
          { questionId: "q2", optionId: "alpha" },
          { questionId: "q3", optionId: "alpha" },
          { questionId: "q4", optionId: "alpha" },
        ],
      }).success,
    ).toBe(false);

    expect(
      clarificationBatchAnswerSchema.safeParse({
        answerToTurnId: "turn-1",
        answers: [{ questionId: "q1" }],
      }).success,
    ).toBe(false);

    expect(
      clarificationBatchAnswerSchema.safeParse({
        answerToTurnId: "turn-1",
        answers: [{ questionId: "q1", optionId: "alpha" }],
        unknownField: "nope",
      }).success,
    ).toBe(false);
  });

  it("accepts both single and batch formats in clarificationAnswerRequestSchema", () => {
    const single = clarificationAnswerRequestSchema.parse({
      answerToTurnId: "turn-1",
      questionId: "choice",
      optionId: "alpha",
    });
    expect("questionId" in single).toBe(true);

    const batch = clarificationAnswerRequestSchema.parse({
      answerToTurnId: "turn-1",
      answers: [
        { questionId: "choice", optionId: "alpha" },
        { questionId: "horizon", customText: "3 years" },
      ],
    });
    expect("answers" in batch).toBe(true);

    expect(
      clarificationAnswerRequestSchema.safeParse({
        answerToTurnId: "turn-1",
        questionId: "choice",
        answers: [{ questionId: "choice", optionId: "alpha" }],
      }).success,
    ).toBe(false);
  });
});
