import { describe, expect, it } from "vitest";
import { AUTO_OVERVIEW_REQUIREMENT, OVERVIEW_CONTRACT } from "../src/acp/final-report.js";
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

describe("Overview prompt language anchoring & plain-language risk definitions (TC-P01–TC-P03)", () => {
  it("TC-P01: OVERVIEW_CONTRACT anchors natural-language fields to user language and includes a valid Simplified Chinese JSON example", () => {
    expect(OVERVIEW_CONTRACT).toContain("Language & Style Anchoring");
    expect(OVERVIEW_CONTRACT).toContain("Simplified Chinese");
    expect(OVERVIEW_CONTRACT).toContain("verdict.summary");
    expect(OVERVIEW_CONTRACT).toContain("riskExecution.scenarios[].assumptions");
    expect(OVERVIEW_CONTRACT).toContain("Machine fields MUST stay exact and untranslated");

    const chineseExampleLine = OVERVIEW_CONTRACT.split("\n").find(
      (line) => line.startsWith('{"version":1,') && /[\u4e00-\u9fff]/.test(line),
    );
    expect(chineseExampleLine).toBeDefined();
    const parsed = JSON.parse(chineseExampleLine ?? "{}") as {
      version: number;
      verdict?: { rating?: string; summary?: string; evidenceIds?: string[] };
      debate?: { bullCase?: unknown[]; bearCase?: unknown[] };
      riskExecution?: { scenarios?: unknown[] };
    };
    expect(parsed.version).toBe(1);
    expect(parsed.verdict?.rating).toBe("hold");
    expect(parsed.verdict?.summary).toMatch(/[\u4e00-\u9fff]/);
    expect(parsed.debate).toEqual({ bullCase: [], bearCase: [] });
    expect(parsed.riskExecution).toEqual({ scenarios: [] });
  });

  it("TC-P02: AUTO_OVERVIEW_REQUIREMENT concisely requires matching user language while keeping machine fields exact", () => {
    expect(AUTO_OVERVIEW_REQUIREMENT).toContain("Match the user's language");
    expect(AUTO_OVERVIEW_REQUIREMENT).toContain("Simplified Chinese");
    expect(AUTO_OVERVIEW_REQUIREMENT).toContain(
      "while keeping JSON keys, enum values, tickers, and provider metric labels exact",
    );
  });

  it("TC-P03: PLAIN_LANGUAGE_GUIDANCE extends to <anchor-overview> and locks accurate plain-language definitions for 95% VaR and risk metrics", () => {
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("<anchor-overview>");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("var_95_1d_pct");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("95% 的正常交易日");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("严禁");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("95% 的概率会亏钱");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("shortfall_95_1d_pct");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("max_drawdown.depth_pct");
    expect(PLAIN_LANGUAGE_GUIDANCE).toContain("volatility_pct");
  });
});
