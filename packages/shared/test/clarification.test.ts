import { describe, expect, it } from "vitest";
import { clarificationAnswerSchema, clarificationSetSchema } from "../src/clarification.js";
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
});
