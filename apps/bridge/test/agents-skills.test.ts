import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkillsResponseSchema, skillGroupSchema, specialistRoleSchema } from "@anchor/shared";
import { describe, expect, it } from "vitest";
import { calendarContext, withWeekday } from "../src/agents/calendar.js";
import {
  AGENT_REPORT,
  ANCHOR_REFERENCES,
  CLARIFICATION_DISCIPLINE,
  DATA_NOT_INSTRUCTIONS,
  PLAN_MODE_GUIDANCE,
  buildMainSystemPrompt,
  buildSpecialistPrompt,
} from "../src/agents/prompts.js";
import {
  SPECIALISTS,
  SPECIALIST_ROLES,
  getSpecialist,
  isSpecialistRole,
} from "../src/agents/specialists.js";
import { BUILTIN_SKILL_CATALOG } from "../src/skills/catalog.js";
import {
  SkillNotFoundError,
  SkillParseError,
  listSkillCatalog,
  listSkillSummaries,
  loadCatalogSkill,
  loadSkill,
  renderSkillPrompt,
  resolveSkillId,
} from "../src/skills/loader.js";

const LEGACY_CITATION_REGEX = /\[e\d+(?:\s*,\s*e\d+)*\]/i;

function assertCleanAnchorPrompt(text: string): void {
  expect(text.toLowerCase()).not.toContain("tauric_view");
  expect(text.toLowerCase()).not.toContain("tauric.com");
  expect(text).not.toContain("record_evidence");
  expect(text).not.toContain("record_data_gap");
  expect(text).not.toMatch(LEGACY_CITATION_REGEX);
  expect(text).toContain("ev_<8hex>");
}

describe("TC-P2-SKILL-01: 16 built-in skills, 4 specialists & Auto/Plan/Specialist prompts", () => {
  it("loads all 16 built-in skills across 4 groups matching @anchor/shared contracts", () => {
    expect(BUILTIN_SKILL_CATALOG).toHaveLength(16);

    const catalog = listSkillCatalog();
    const summaries = listSkillSummaries();
    expect(catalog).toHaveLength(16);
    expect(summaries).toHaveLength(16);

    const validated = listSkillsResponseSchema.parse({ skills: summaries });
    expect(validated.skills).toHaveLength(16);

    const byGroup = new Map<string, string[]>();
    for (const skill of catalog) {
      expect(skillGroupSchema.safeParse(skill.group).success).toBe(true);
      const list = byGroup.get(skill.group) ?? [];
      list.push(skill.id);
      byGroup.set(skill.group, list);

      expect(skill.name.length).toBeGreaterThan(0);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.recommendedTools.length).toBeGreaterThan(0);
      expect(skill.recommendedTools).not.toContain("tauric_view");

      assertCleanAnchorPrompt(skill.body);
      expect(skill.body).toContain("[ev_<8hex>]");
      expect(skill.body).toContain("data_gap");
    }

    expect(byGroup.get("Companies")).toEqual([
      "company-snapshot",
      "earnings-preview",
      "earnings-review",
      "filing-review",
      "full-analysis",
    ]);
    expect(byGroup.get("Valuation")).toEqual([
      "dcf-valuation",
      "relative-valuation",
      "scenario-analysis",
    ]);
    expect(byGroup.get("Markets")).toEqual([
      "macro-outlook",
      "market-brief",
      "performance-comparison",
      "sector-review",
      "technical-analysis",
    ]);
    expect(byGroup.get("Risk")).toEqual(["portfolio-review", "risk-assessment", "thesis-review"]);
  });

  it("maps equity-full-analysis alias to full-analysis and renders catalog SOP prompts", () => {
    expect(resolveSkillId("equity-full-analysis")).toBe("full-analysis");
    expect(resolveSkillId("  dcf-valuation  ")).toBe("dcf-valuation");

    const aliased = loadCatalogSkill("equity-full-analysis");
    expect(aliased.id).toBe("full-analysis");
    expect(aliased.group).toBe("Companies");
    expect(aliased.recommendedTools).toContain("run_agent");

    const dcf = loadSkill("dcf-valuation");
    expect(dcf.id).toBe("dcf-valuation");

    const rendered = renderSkillPrompt("dcf-valuation", {
      question: "Build a 5-year DCF for MSFT",
      ticker: "MSFT",
      priorEvidenceManifest:
        "- ev_a1b2c3d4 | longport_financial_report_key_metrics | 2026-12-19 | MSFT 10-K XBRL",
    });
    expect(rendered).toContain("# DCF Valuation SOP");
    expect(rendered).toContain("Build a 5-year DCF for MSFT");
    expect(rendered).toContain("- **Target Ticker**: MSFT");
    expect(rendered).toContain("## Prior Evidence Manifest (Resume Context)");
    expect(rendered).toContain("ev_a1b2c3d4");

    expect(() => loadCatalogSkill("missing-skill")).toThrow(SkillNotFoundError);
    expect(() => loadCatalogSkill("")).toThrow(SkillNotFoundError);
  });

  it("merges local .md override files over built-in catalog and validates malformed overrides", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "anchor-catalog-override-"));
    try {
      writeFileSync(
        join(tempDir, "dcf-override.md"),
        [
          "---",
          "id: dcf-valuation",
          "name: Custom DCF Valuation",
          "description: Overridden DCF SOP for local testing.",
          "recommendedTools:",
          "  - longport_financial_report_key_metrics",
          "  - quant_dcf",
          "---",
          "",
          "# Custom DCF SOP",
          "Cite every assumption with [ev_<8hex>] and handle data_gap explicitly.",
        ].join("\n"),
        "utf8",
      );

      writeFileSync(
        join(tempDir, "alias-override.md"),
        [
          "---",
          "id: equity-full-analysis",
          "name: Overridden Full Analysis",
          "description: Alias override maps to full-analysis.",
          "recommendedTools:",
          "  - run_agent",
          "---",
          "",
          "# Overridden Full Analysis SOP",
          "Use [ev_<8hex>] handles.",
        ].join("\n"),
        "utf8",
      );

      writeFileSync(
        join(tempDir, "extra-skill.md"),
        [
          "---",
          "id: credit-spread-check",
          "name: Credit Spread Check",
          "group: Markets",
          "description: Custom markets skill.",
          "recommendedTools:",
          "  - yahoo_quote",
          "  - quant_calc",
          "---",
          "",
          "# Credit Spread Check",
          "Use [ev_<8hex>] handles.",
        ].join("\n"),
        "utf8",
      );

      const merged = listSkillCatalog(tempDir);
      expect(merged).toHaveLength(17);

      const overriddenDcf = loadCatalogSkill("dcf-valuation", tempDir);
      expect(overriddenDcf.name).toBe("Custom DCF Valuation");
      expect(overriddenDcf.group).toBe("Valuation");
      expect(overriddenDcf.body).toContain("# Custom DCF SOP");

      const overriddenFull = loadCatalogSkill("equity-full-analysis", tempDir);
      expect(overriddenFull.id).toBe("full-analysis");
      expect(overriddenFull.name).toBe("Overridden Full Analysis");

      const customSkill = loadCatalogSkill("credit-spread-check", tempDir);
      expect(customSkill.group).toBe("Markets");

      const summaries = listSkillSummaries(tempDir);
      expect(listSkillsResponseSchema.parse({ skills: summaries }).skills).toHaveLength(17);

      writeFileSync(
        join(tempDir, "bad-group.md"),
        [
          "---",
          "id: bad-group",
          "name: Bad Group",
          "group: InvalidGroup",
          "description: Invalid group test",
          "recommendedTools:",
          "  - yahoo_quote",
          "---",
          "",
          "Body",
        ].join("\n"),
        "utf8",
      );
      expect(() => listSkillCatalog(tempDir)).toThrow(SkillParseError);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("defines all 4 specialist roles aligned with @anchor/shared and Anchor MCP tools", () => {
    expect(SPECIALISTS).toHaveLength(4);
    expect(SPECIALIST_ROLES).toEqual(["equity", "macro", "quant", "risk"]);
    expect(SPECIALISTS.map((s) => s.name)).toEqual(["equity", "macro", "quant", "risk"]);
    expect(SPECIALISTS.map((s) => s.label)).toEqual([
      "权益基本面研究",
      "宏观策略研究",
      "量化与技术研究",
      "风险评估",
    ]);

    for (const specialist of SPECIALISTS) {
      expect(specialistRoleSchema.safeParse(specialist.name).success).toBe(true);
      expect(isSpecialistRole(specialist.name)).toBe(true);
      expect(getSpecialist(specialist.name)).toBe(specialist);
      expect(specialist.description.length).toBeGreaterThan(20);
      expect(specialist.recommendedTools.length).toBeGreaterThan(0);
      expect(specialist.recommendedTools).not.toContain("tauric_view");
      assertCleanAnchorPrompt(specialist.systemPrompt);
      expect(specialist.systemPrompt).toContain("[ev_<8hex>]");
    }

    expect(isSpecialistRole("unknown")).toBe(false);
  });

  it("builds main Auto mode, Plan mode, and specialist prompts cleanly", () => {
    const summaries = listSkillSummaries();
    const activeSkill = loadCatalogSkill("dcf-valuation");

    const autoPrompt = buildMainSystemPrompt({
      mode: "auto",
      skill: activeSkill,
      availableSkills: summaries,
      specialists: SPECIALISTS,
      availableTools: [
        "yahoo_quote",
        "longport_financial_report_key_metrics",
        "quant_dcf",
        "use_skill",
        "run_agent",
      ],
      priorTurnsContext: "Turn 1 (plan): Agreed to focus on NVDA free cash flow sensitivity.",
      priorEvidenceManifest: "- ev_11223344 | yahoo_quote | 2026-12-19 | NVDA quote $140.00",
      calendarContext: "Today is 2026-12-19.",
    });

    assertCleanAnchorPrompt(autoPrompt);
    expect(autoPrompt).toContain(ANCHOR_REFERENCES);
    expect(autoPrompt).toContain(DATA_NOT_INSTRUCTIONS);
    expect(autoPrompt).toContain("## Auto Mode Execution & Delegation");
    expect(autoPrompt).toContain("run_agent");
    expect(autoPrompt).toContain("use_skill");
    expect(autoPrompt).toContain("## Active Selected Skill SOP: DCF Valuation (`dcf-valuation`)");
    expect(autoPrompt).toContain("ev_11223344");
    expect(autoPrompt).toContain("Turn 1 (plan)");
    expect(autoPrompt).toContain("Today is 2026-12-19.");
    expect(autoPrompt).not.toContain(PLAN_MODE_GUIDANCE);

    for (const skill of summaries) {
      expect(autoPrompt).toContain(`\`${skill.id}\``);
    }

    const planPrompt = buildMainSystemPrompt({
      mode: "plan",
      availableSkills: summaries,
      specialists: SPECIALISTS,
    });

    assertCleanAnchorPrompt(planPrompt);
    expect(planPrompt).toContain(PLAN_MODE_GUIDANCE);
    expect(planPrompt).toContain("Do NOT delegate to specialists");
    expect(planPrompt).not.toContain("## Auto Mode Execution & Delegation");

    const quantSpecialist = getSpecialist("quant");
    const specialistPrompt = buildSpecialistPrompt({
      specialist: quantSpecialist,
      brief: "Measure AAPL 1-year volatility, max drawdown, and beta vs SPY.",
      attachedEvidence: [
        {
          evidenceId: "ev_a1b2c3d4",
          kind: "data",
          source: "yahoo_price_history",
          asOf: "2026-12-19",
          summary: "AAPL 252 daily bars",
        },
      ],
      calendarContext: "Today is 2026-12-19.",
    });

    assertCleanAnchorPrompt(specialistPrompt);
    expect(specialistPrompt).toContain("# Specialist Assignment: 量化与技术研究 (`quant`)");
    expect(specialistPrompt).toContain(AGENT_REPORT);
    expect(specialistPrompt).not.toContain("<anchor-overview>");
    expect(specialistPrompt).toContain(DATA_NOT_INSTRUCTIONS);
    expect(specialistPrompt).toContain("[ev_a1b2c3d4]");
    expect(specialistPrompt).toContain("AAPL 252 daily bars");
    expect(specialistPrompt).toContain(
      "Measure AAPL 1-year volatility, max drawdown, and beta vs SPY.",
    );
  });
});

describe("TC-CAL: UTC calendar context and clarification prompt sections", () => {
  it("TC-CAL-01: formats UTC ISO dates with weekday including year boundaries", () => {
    expect(withWeekday("2026-12-24")).toBe("2026-12-24 (Thursday)");
    expect(withWeekday("2026-01-01")).toBe("2026-01-01 (Thursday)");
  });

  it("TC-CAL-02: builds UTC calendarContext with today and the 7 preceding days", () => {
    const context = calendarContext(new Date("2026-12-24T16:30:00Z"));
    expect(context).toBe(
      [
        "Calendar (UTC): today is 2026-12-24 (Thursday). The 7 days before:",
        "2026-12-23 (Wednesday), 2026-12-22 (Tuesday), 2026-12-21 (Monday),",
        "2026-12-20 (Sunday), 2026-12-19 (Saturday), 2026-12-18 (Friday), 2026-12-17 (Thursday).",
      ].join(" "),
    );

    const acrossYear = calendarContext(new Date("2026-01-03T00:00:00Z"));
    expect(acrossYear).toContain("today is 2026-01-03 (Saturday)");
    expect(acrossYear).toContain("2026-01-01 (Thursday)");
    expect(acrossYear).toContain("2025-12-31 (Wednesday)");
    expect(acrossYear).toContain("2025-12-27 (Saturday)");
  });

  it("TC-CAL-03: renders User Clarification Answers when provided and ask_user discipline otherwise", () => {
    const summaries = listSkillSummaries();

    const withoutClarification = buildMainSystemPrompt({
      mode: "auto",
      availableSkills: summaries,
      specialists: SPECIALISTS,
    });
    assertCleanAnchorPrompt(withoutClarification);
    expect(withoutClarification).toContain(CLARIFICATION_DISCIPLINE);
    expect(withoutClarification).toContain("ask_user");
    expect(withoutClarification).not.toContain("## User Clarification Answers");

    const blankClarification = buildMainSystemPrompt({
      mode: "auto",
      availableSkills: summaries,
      specialists: SPECIALISTS,
      clarificationContext: "   \n  ",
    });
    expect(blankClarification).toContain(CLARIFICATION_DISCIPLINE);
    expect(blankClarification).not.toContain("## User Clarification Answers");

    const withClarification = buildMainSystemPrompt({
      mode: "auto",
      availableSkills: summaries,
      specialists: SPECIALISTS,
      clarificationContext:
        "- Question (horizon): Preferred investment horizon?\n  User Answer: 12 months [Custom: focus on AI capex]",
    });
    assertCleanAnchorPrompt(withClarification);
    expect(withClarification).toContain("## User Clarification Answers");
    expect(withClarification).toContain("do NOT call `ask_user` again in this turn");
    expect(withClarification).toContain("Preferred investment horizon?");
    expect(withClarification).toContain("12 months [Custom: focus on AI capex]");
    expect(withClarification).not.toContain(CLARIFICATION_DISCIPLINE);
  });
});

describe("TC-DISC-01: specialist & skill discovery sync for FRED/Yahoo tools with zero SEC EDGAR", () => {
  it("syncs macro_series and markets across macro/risk/quant specialists and macro-outlook/market-brief skills", () => {
    const macro = getSpecialist("macro");
    expect(macro.recommendedTools).toContain("macro_series");
    expect(macro.recommendedTools).toContain("markets");
    expect(macro.systemPrompt).toContain("macro_series");
    expect(macro.systemPrompt).toContain("T10Y2Y");
    expect(macro.systemPrompt).toContain("vix_term_structure");

    const risk = getSpecialist("risk");
    expect(risk.recommendedTools).toContain("markets");
    expect(risk.recommendedTools).toContain("macro_series");
    expect(risk.systemPrompt).toContain("vix_term_structure");
    expect(risk.systemPrompt).toContain("BAMLH0A0HYM2");
    expect(risk.systemPrompt).toContain("BAMLC0A0CM");
    expect(risk.systemPrompt).toContain("VIXCLS");

    const quant = getSpecialist("quant");
    expect(quant.recommendedTools).toContain("markets");
    expect(quant.systemPrompt).toContain("vix_term_structure");

    const macroOutlook = loadCatalogSkill("macro-outlook");
    expect(macroOutlook.recommendedTools).toContain("macro_series");
    expect(macroOutlook.recommendedTools).toContain("markets");
    expect(macroOutlook.body).toContain("FRED");
    expect(macroOutlook.body).toContain("cross_asset");
    expect(macroOutlook.body).toContain("vix_term_structure");

    const marketBrief = loadCatalogSkill("market-brief");
    expect(marketBrief.recommendedTools).toContain("markets");
    expect(marketBrief.recommendedTools).toContain("macro_series");
    expect(marketBrief.body).toContain("global_indices");
    expect(marketBrief.body).toContain("commodities");
    expect(marketBrief.body).toContain("vix_term_structure");

    // C11: equity specialist exposes free SEC EDGAR `sec_statements` fallback;
    // legacy removed SEC tools (`sec_filings`, `sec_company_facts`) remain absent.
    const legacySecForbidden = /sec_filings|sec_company_facts/i;
    expect(getSpecialist("equity").recommendedTools).toContain("sec_statements");
    for (const specialist of SPECIALISTS) {
      expect(specialist.systemPrompt).not.toMatch(legacySecForbidden);
      expect(specialist.recommendedTools.join(",")).not.toMatch(legacySecForbidden);
    }
    for (const skill of BUILTIN_SKILL_CATALOG) {
      expect(skill.body).not.toMatch(legacySecForbidden);
      expect(skill.recommendedTools.join(",")).not.toMatch(legacySecForbidden);
    }
  });
});

describe("SK-01: A/HK fundamentals & announcements guidance and Plan forbidden tool sync", () => {
  it("guides A/HK tool priority, HK currency honesty, and Plan-mode forbidden tool names in prompts.ts", () => {
    const summaries = listSkillSummaries();
    expect(ANCHOR_REFERENCES).toContain("cn_hk_fundamentals");
    expect(ANCHOR_REFERENCES).toContain("cn_hk_announcements");
    expect(ANCHOR_REFERENCES).toContain("reporting_currency_unverified");
    expect(ANCHOR_REFERENCES).toContain("full_text_unavailable");
    expect(ANCHOR_REFERENCES).not.toContain("ths_fuyao");

    expect(PLAN_MODE_GUIDANCE).toContain("cn_hk_fundamentals");
    expect(PLAN_MODE_GUIDANCE).toContain("cn_hk_announcements");
    expect(PLAN_MODE_GUIDANCE).toContain("ths_fuyao_*");

    const autoPrompt = buildMainSystemPrompt({
      mode: "auto",
      availableSkills: summaries,
      specialists: SPECIALISTS,
    });
    assertCleanAnchorPrompt(autoPrompt);
    expect(autoPrompt).toContain("cn_hk_fundamentals");
    expect(autoPrompt).toContain("cn_hk_announcements");
    expect(autoPrompt).toContain("ths_fuyao_*");
    expect(autoPrompt).toContain("reporting_currency_unverified");
    expect(autoPrompt).toContain("HKD");
    expect(autoPrompt).toContain("full_text_unavailable");

    const planPrompt = buildMainSystemPrompt({
      mode: "plan",
      availableSkills: summaries,
      specialists: SPECIALISTS,
    });
    assertCleanAnchorPrompt(planPrompt);
    expect(planPrompt).toContain("cn_hk_fundamentals");
    expect(planPrompt).toContain("cn_hk_announcements");
    expect(planPrompt).toContain("ths_fuyao_*");
  });

  it("wires cn_hk_fundamentals/cn_hk_announcements to specialists without leaking ths_fuyao_*", () => {
    const equity = getSpecialist("equity");
    expect(equity.recommendedTools).toContain("cn_hk_fundamentals");
    expect(equity.recommendedTools).toContain("cn_hk_announcements");
    expect(equity.systemPrompt).toContain("cn_hk_fundamentals");
    expect(equity.systemPrompt).toContain("cn_hk_announcements");
    expect(equity.systemPrompt).toContain("reporting_currency_unverified");
    expect(equity.systemPrompt).toContain("HKD");
    expect(equity.systemPrompt).toContain("full_text_unavailable");

    const risk = getSpecialist("risk");
    expect(risk.recommendedTools).toContain("cn_hk_announcements");
    expect(risk.systemPrompt).toContain("cn_hk_announcements");
    expect(risk.systemPrompt).toContain("full_text_unavailable");

    for (const specialist of SPECIALISTS) {
      expect(specialist.recommendedTools.join(",")).not.toContain("ths_fuyao");
      expect(specialist.systemPrompt).not.toContain("ths_fuyao");
      expect(
        buildSpecialistPrompt({
          specialist,
          brief: "Analyze recent fundamentals and official announcements.",
        }),
      ).not.toContain("ths_fuyao");
    }
  });

  it("updates company-snapshot, earnings-preview, earnings-review, filing-review, full-analysis, and risk-assessment skills", () => {
    for (const id of [
      "company-snapshot",
      "earnings-preview",
      "earnings-review",
      "filing-review",
      "full-analysis",
    ]) {
      const skill = loadCatalogSkill(id);
      expect(skill.recommendedTools).toContain("cn_hk_fundamentals");
      expect(skill.recommendedTools).toContain("cn_hk_announcements");
      expect(skill.body).toContain("cn_hk_fundamentals");
      expect(skill.body).toContain("cn_hk_announcements");
      expect(skill.body).toContain("full_text_unavailable");
      expect(skill.recommendedTools.join(",")).not.toContain("ths_fuyao");
    }

    const riskSkill = loadCatalogSkill("risk-assessment");
    expect(riskSkill.recommendedTools).toContain("cn_hk_announcements");
    expect(riskSkill.body).toContain("cn_hk_announcements");
    expect(riskSkill.body).toContain("full_text_unavailable");
    expect(riskSkill.recommendedTools.join(",")).not.toContain("ths_fuyao");
  });
});
