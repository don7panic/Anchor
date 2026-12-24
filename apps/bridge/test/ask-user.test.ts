import { askUserRequestSchema } from "@anchor/shared";
import { describe, expect, it } from "vitest";

describe("ask_user request schema", () => {
  it("accepts one to three clarification questions with two to four options", () => {
    const result = askUserRequestSchema.safeParse({
      questions: [
        {
          id: "scope",
          prompt: "Which scope should the report use?",
          options: [
            { id: "us", label: "United States" },
            { id: "global", label: "Global" },
          ],
        },
      ],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.questions).toHaveLength(1);
      expect(result.data.questions[0]?.options).toHaveLength(2);
      expect(result.data.questions[0]?.options[0]?.custom).toBe(false);
      expect(result.data.questions[0]?.allowCustom).toBe(false);
    }
  });

  it("rejects extra fields and option counts outside the contract", () => {
    expect(
      askUserRequestSchema.safeParse({
        extra: true,
        questions: [
          {
            id: "scope",
            prompt: "Choose a scope",
            options: [{ id: "only", label: "Only option" }],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      askUserRequestSchema.safeParse({
        questions: Array.from({ length: 4 }, (_, index) => ({
          id: `question-${index}`,
          prompt: "Question",
          options: [
            { id: "first", label: "First" },
            { id: "second", label: "Second" },
          ],
        })),
      }).success,
    ).toBe(false);
  });
});
