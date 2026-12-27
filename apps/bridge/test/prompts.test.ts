import { describe, expect, it } from "vitest";
import {
  CLARIFICATION_DISCIPLINE,
  PLAIN_LANGUAGE_GUIDANCE,
  PLAN_MODE_GUIDANCE,
  buildMainSystemPrompt,
} from "../src/agents/prompts.js";
import { AnchorRepository } from "../src/db/repository.js";

describe("Prompt de-engineering and plainLanguage injection (TC-B8)", () => {
  it("injects PLAIN_LANGUAGE_GUIDANCE only when plainLanguage is true", () => {
    const withPlain = buildMainSystemPrompt({
      mode: "auto",
      plainLanguage: true,
      availableSkills: [],
      specialists: [],
    });
    const withoutPlain = buildMainSystemPrompt({
      mode: "auto",
      plainLanguage: false,
      availableSkills: [],
      specialists: [],
    });

    expect(withPlain).toContain(PLAIN_LANGUAGE_GUIDANCE);
    expect(withPlain).toContain("## Plain Language Output Style");
    expect(withoutPlain).not.toContain("## Plain Language Output Style");
  });

  it("enforces user language matching and bans internal tool/JSON path leakage in Plan and Clarification guidance", () => {
    expect(PLAN_MODE_GUIDANCE).toContain("Language Matching");
    expect(PLAN_MODE_GUIDANCE).toContain("User-Facing Vocabulary Only");
    expect(PLAN_MODE_GUIDANCE).toContain("NEVER mention internal tool names");

    expect(CLARIFICATION_DISCIPLINE).toContain("Simplified Chinese");
    expect(CLARIFICATION_DISCIPLINE).toContain("其他标的");
    expect(CLARIFICATION_DISCIPLINE).toContain("Never expose internal tool names");
    expect(CLARIFICATION_DISCIPLINE).toContain(
      'concrete choices like `"AAPL"` MUST have `custom: false`',
    );
  });

  it("persists plainLanguage flag on session_turns across DB reads", () => {
    const repo = new AnchorRepository(":memory:");
    const session = repo.createSession({ title: "AAPL 速览", preferredAgent: "codex" });
    const created = repo.createTurn({
      sessionId: session.id,
      prompt: "分析苹果",
      mode: "auto",
      agentId: "codex",
      plainLanguage: true,
    });
    expect(created.plainLanguage).toBe(true);
    expect(repo.getTurn(created.id)?.plainLanguage).toBe(true);
    expect(repo.listTurns(session.id)[0]?.plainLanguage).toBe(true);
    expect(repo.getLatestTurn(session.id)?.plainLanguage).toBe(true);
  });

  it("guides Auto mode to use sec_statements as free US financial statement fallback", () => {
    const autoPrompt = buildMainSystemPrompt({
      mode: "auto",
      availableSkills: [],
      specialists: [],
    });
    expect(autoPrompt).toContain("sec_statements");
    expect(autoPrompt).toContain("data_gap");
  });
});
