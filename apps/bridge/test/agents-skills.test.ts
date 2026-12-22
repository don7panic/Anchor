import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkillsResponseSchema, skillGroupSchema, specialistRoleSchema } from "@anchor/shared";
import { describe, expect, it } from "vitest";
import {
  AGENT_REPORT,
  ANCHOR_REFERENCES,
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
      priorEvidenceManifest: "- ev_a1b2c3d4 | longport_financial_report_key_metrics | 2026-12-19 | MSFT 10-K XBRL",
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
      availableTools: ["yahoo_quote", "longport_financial_report_key_metrics", "quant_dcf", "use_skill", "run_agent"],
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
