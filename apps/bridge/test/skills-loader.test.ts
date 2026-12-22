import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SkillNotFoundError,
  SkillParseError,
  listSkills,
  loadSkill,
  renderSkillPrompt,
} from "../src/skills/loader.js";

describe("skills/loader", () => {
  it("lists both built-in skills with complete frontmatter fields", () => {
    const skills = listSkills();
    expect(skills.map((s) => s.id)).toEqual(["company-snapshot", "equity-full-analysis"]);

    for (const skill of skills) {
      expect(skill.id.length).toBeGreaterThan(0);
      expect(skill.name.length).toBeGreaterThan(0);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(Array.isArray(skill.recommendedTools)).toBe(true);
      expect(skill.recommendedTools.length).toBeGreaterThan(0);
      expect(skill.body.length).toBeGreaterThan(0);
    }
  });

  it("loads built-in SOPs with required MCP/quant/citation/data_gap instructions and no deprecated record_evidence", () => {
    for (const skillId of ["equity-full-analysis", "company-snapshot"] as const) {
      const skill = loadSkill(skillId);
      expect(skill.id).toBe(skillId);

      // Must not reference deprecated manual evidence recording tools.
      expect(skill.body).not.toContain("record_evidence");
      expect(skill.body).not.toContain("record_data_gap");

      // Must instruct direct Anchor MCP calls, ev_<8hex> citations, quant_* ref usage, and data_gap disclosure.
      expect(skill.body).toContain("ev_<8hex>");
      expect(skill.body).toContain("quant_");
      expect(skill.body).toContain('{"ref":"ev_<8hex>","path":"..."}');
      expect(skill.body).toContain("[ev_<8hex>]");
      expect(skill.body).toContain("data_gap");
    }

    const full = loadSkill("equity-full-analysis");
    expect(full.recommendedTools).toEqual(
      expect.arrayContaining([
        "yahoo_quote",
        "yahoo_price_history",
        "longport_financial_report_key_metrics",
        "longport_filings",
        "quant_series",
        "quant_risk",
        "quant_dcf",
        "get_evidence",
        "list_evidence",
      ]),
    );
  });

  it("renders question and ticker cleanly when priorEvidenceManifest is omitted", () => {
    const prompt = renderSkillPrompt("equity-full-analysis", {
      question: "Evaluate Apple valuation and drawdown risk.",
      ticker: "AAPL",
    });

    expect(prompt).toContain("Evaluate Apple valuation and drawdown risk.");
    expect(prompt).toContain("- **Target Ticker**: AAPL");
    expect(prompt).not.toContain("Prior Evidence Manifest");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("}}");
    expect(prompt).not.toContain("undefined");
  });

  it("injects priorEvidenceManifest when provided for cross-engine resume", () => {
    const manifest = [
      "- ev_1a2b3c4d | yahoo_quote | 2026-12-19 | AAPL spot quote $225.50",
      "- ev_5e6f7a8b | longport_financial_report_key_metrics | 2026-12-19 | AAPL FY2025 10-K facts",
    ].join("\n");

    const prompt = renderSkillPrompt("company-snapshot", {
      question: "Resume snapshot for AAPL",
      ticker: "AAPL",
      priorEvidenceManifest: manifest,
    });

    expect(prompt).toContain("Resume snapshot for AAPL");
    expect(prompt).toContain("## Prior Evidence Manifest (Resume Context)");
    expect(prompt).toContain("ev_1a2b3c4d");
    expect(prompt).toContain("ev_5e6f7a8b");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("undefined");
  });

  it("safely handles empty/whitespace variables and special replacement sequences", () => {
    const emptyOptsPrompt = renderSkillPrompt("company-snapshot", {
      question: "   ",
      ticker: "   ",
      priorEvidenceManifest: "",
    });

    expect(emptyOptsPrompt).toContain("(No specific question provided)");
    expect(emptyOptsPrompt).not.toContain("Target Ticker");
    expect(emptyOptsPrompt).not.toContain("Prior Evidence Manifest");
    expect(emptyOptsPrompt).not.toContain("{{");
    expect(emptyOptsPrompt).not.toContain("undefined");

    const specialCharsPrompt = renderSkillPrompt("equity-full-analysis", {
      question: "Check $& price impact and literal {{ticker}} token",
      ticker: "NVDA",
    });

    expect(specialCharsPrompt).toContain("Check $& price impact and literal {{ticker}} token");
    expect(specialCharsPrompt).toContain("- **Target Ticker**: NVDA");
  });

  it("throws SkillNotFoundError with available IDs for unknown or empty skillId", () => {
    expect(() => loadSkill("non-existent-skill")).toThrow(SkillNotFoundError);
    expect(() => loadSkill("non-existent-skill")).toThrow(
      /Unknown skill "non-existent-skill".*company-snapshot.*equity-full-analysis/,
    );
    expect(() => renderSkillPrompt("", { question: "Test" })).toThrow(SkillNotFoundError);
  });

  it("supports custom skillsDir fallback injection and rejects malformed skill files", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "anchor-skills-"));
    try {
      writeFileSync(
        join(tempDir, "custom.md"),
        [
          "---",
          "id: custom-skill",
          "name: Custom Skill",
          "description: Minimal skill without explicit template placeholders.",
          "recommendedTools:",
          "  - yahoo_quote",
          "---",
          "",
          "# Custom SOP",
          "Use Anchor MCP tools directly.",
        ].join("\n"),
        "utf8",
      );

      const prompt = renderSkillPrompt(
        "custom-skill",
        {
          question: "Check MSFT",
          priorEvidenceManifest: "- ev_deadbeef | yahoo_quote | 2026-12-19 | MSFT quote",
        },
        tempDir,
      );
      expect(prompt).toContain("# Custom SOP");
      expect(prompt).toContain("## Research Question\nCheck MSFT");
      expect(prompt).toContain("## Prior Evidence Manifest (Resume Context)");
      expect(prompt).toContain("ev_deadbeef");

      writeFileSync(
        join(tempDir, "broken.md"),
        "---\nid: broken\nname: Broken\n---\n\nMissing fields",
        "utf8",
      );
      expect(() => listSkills(tempDir)).toThrow(SkillParseError);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
