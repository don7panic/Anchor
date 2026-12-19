import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type SkillGroup, type SkillSummary, skillGroupSchema } from "@anchor/shared";
import { parse as parseYaml } from "yaml";
import {
  BUILTIN_SKILL_CATALOG,
  type CatalogSkillDefinition,
  getBuiltinCatalogSkill,
} from "./catalog.js";

export type { CatalogSkillDefinition };

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  recommendedTools: string[];
  body: string;
  group?: SkillGroup | undefined;
}

export interface RenderSkillPromptOptions {
  question: string;
  ticker?: string | undefined;
  priorEvidenceManifest?: string | undefined;
}

export const SKILL_ALIASES: Readonly<Record<string, string>> = {
  "equity-full-analysis": "full-analysis",
};

export function resolveSkillId(skillId: string): string {
  const normalized = typeof skillId === "string" ? skillId.trim() : "";
  if (normalized.length === 0) {
    return "";
  }
  return SKILL_ALIASES[normalized] ?? normalized;
}

export class SkillNotFoundError extends Error {
  readonly skillId: string;

  constructor(skillId: string, availableIds: string[]) {
    const availableText = availableIds.length > 0 ? availableIds.join(", ") : "(none)";
    super(`Unknown skill "${skillId}". Available skills: ${availableText}`);
    this.name = "SkillNotFoundError";
    this.skillId = skillId;
  }
}

export class SkillParseError extends Error {
  readonly filePath: string;

  constructor(filePath: string, reason: string) {
    super(`Invalid skill file "${filePath}": ${reason}`);
    this.name = "SkillParseError";
    this.filePath = filePath;
  }
}

const FRONTMATTER_REGEX = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const CONDITIONAL_BLOCK_REGEX = /\{\{#if\s+(\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g;
const TEMPLATE_VAR_REGEX = /\{\{(\w+)\}\}/g;

function hasMarkdownFiles(dir: string): boolean {
  if (!existsSync(dir)) {
    return false;
  }
  return readdirSync(dir, { withFileTypes: true }).some(
    (entry) => entry.isFile() && entry.name.endsWith(".md"),
  );
}

function resolveSkillsDir(skillsDir?: string): string {
  if (skillsDir !== undefined) {
    return skillsDir;
  }

  const currentDir = dirname(fileURLToPath(import.meta.url));
  if (hasMarkdownFiles(currentDir)) {
    return currentDir;
  }

  // Fallback for compiled execution from dist/skills/loader.js.
  const sourceFallback = resolve(currentDir, "../../src/skills");
  if (hasMarkdownFiles(sourceFallback)) {
    return sourceFallback;
  }

  return currentDir;
}

function assertNonEmptyString(
  record: Record<string, unknown>,
  field: string,
  filePath: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SkillParseError(filePath, `frontmatter field "${field}" must be a non-empty string`);
  }
  return value.trim();
}

function assertRecommendedTools(record: Record<string, unknown>, filePath: string): string[] {
  const value = record.recommendedTools;
  if (!Array.isArray(value) || value.length === 0) {
    throw new SkillParseError(
      filePath,
      'frontmatter field "recommendedTools" must be a non-empty string array',
    );
  }

  const tools: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new SkillParseError(
        filePath,
        'frontmatter field "recommendedTools" must contain only non-empty strings',
      );
    }
    tools.push(item.trim());
  }
  return tools;
}

function parseOptionalGroup(
  record: Record<string, unknown>,
  filePath: string,
): SkillGroup | undefined {
  const raw = record.group;
  if (raw === undefined) {
    return undefined;
  }
  const parsed = skillGroupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SkillParseError(
      filePath,
      'frontmatter field "group" must be one of Companies, Valuation, Markets, Risk',
    );
  }
  return parsed.data;
}

function parseSkillFile(filePath: string): SkillDefinition {
  const raw = readFileSync(filePath, "utf8");
  const match = FRONTMATTER_REGEX.exec(raw);
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new SkillParseError(filePath, "missing YAML frontmatter block");
  }

  const yamlSource = match[1];
  const body = match[2].trim();
  if (body.length === 0) {
    throw new SkillParseError(filePath, "SOP markdown body must not be empty");
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlSource);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SkillParseError(filePath, `YAML parse error: ${message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SkillParseError(filePath, "frontmatter must be a YAML mapping object");
  }

  const record = parsed as Record<string, unknown>;
  const id = assertNonEmptyString(record, "id", filePath);
  const name = assertNonEmptyString(record, "name", filePath);
  const description = assertNonEmptyString(record, "description", filePath);
  const recommendedTools = assertRecommendedTools(record, filePath);
  const group = parseOptionalGroup(record, filePath);

  return {
    id,
    name,
    description,
    recommendedTools,
    body,
    ...(group !== undefined ? { group } : {}),
  };
}

function loadMarkdownSkillsFromDir(dir: string): SkillDefinition[] {
  if (!existsSync(dir)) {
    return [];
  }

  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const seenIds = new Set<string>();
  const skills: SkillDefinition[] = [];

  for (const fileName of files) {
    const filePath = join(dir, fileName);
    const skill = parseSkillFile(filePath);
    if (seenIds.has(skill.id)) {
      throw new SkillParseError(filePath, `duplicate skill id "${skill.id}"`);
    }
    seenIds.add(skill.id);
    skills.push(skill);
  }

  return skills.sort((a, b) => a.id.localeCompare(b.id));
}

function loadAllSkills(skillsDir?: string): SkillDefinition[] {
  const dir = resolveSkillsDir(skillsDir);
  return loadMarkdownSkillsFromDir(dir);
}

/**
 * Lists markdown-based skill definitions from `skillsDir` (or the default skills directory).
 * Preserves Phase 1 directory listing behavior.
 */
export function listSkills(skillsDir?: string): SkillDefinition[] {
  return loadAllSkills(skillsDir);
}

/**
 * Loads a skill by ID from `skillsDir` first, falling back to the built-in 16-skill catalog
 * (with `equity-full-analysis` -> `full-analysis` alias resolution when not directly overridden).
 */
export function loadSkill(skillId: string, skillsDir?: string): SkillDefinition {
  const normalizedId = typeof skillId === "string" ? skillId.trim() : "";
  const dirSkills = loadAllSkills(skillsDir);

  if (normalizedId.length === 0) {
    throw new SkillNotFoundError(
      skillId,
      dirSkills.map((skill) => skill.id),
    );
  }

  const foundInDir = dirSkills.find((skill) => skill.id === normalizedId);
  if (foundInDir) {
    return foundInDir;
  }

  const resolvedId = resolveSkillId(normalizedId);
  const foundInCatalog = getBuiltinCatalogSkill(resolvedId);
  if (foundInCatalog) {
    return {
      ...foundInCatalog,
      recommendedTools: [...foundInCatalog.recommendedTools],
    };
  }

  const availableIds = Array.from(
    new Set([...dirSkills.map((s) => s.id), ...BUILTIN_SKILL_CATALOG.map((s) => s.id)]),
  ).sort((a, b) => a.localeCompare(b));
  throw new SkillNotFoundError(normalizedId, availableIds);
}

/**
 * Merges the 16 built-in financial research skills with optional local `.md` overrides
 * from `overrideDir`. Local `.md` files sharing a built-in ID (or alias) override the built-in entry.
 */
export function listSkillCatalog(overrideDir?: string): CatalogSkillDefinition[] {
  const byId = new Map<string, CatalogSkillDefinition>();
  for (const builtin of BUILTIN_SKILL_CATALOG) {
    byId.set(builtin.id, {
      ...builtin,
      recommendedTools: [...builtin.recommendedTools],
    });
  }

  if (overrideDir !== undefined && existsSync(overrideDir)) {
    const files = readdirSync(overrideDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    const seenOverrideIds = new Set<string>();
    for (const fileName of files) {
      const filePath = join(overrideDir, fileName);
      const parsed = parseSkillFile(filePath);
      const canonicalId = resolveSkillId(parsed.id);
      if (seenOverrideIds.has(canonicalId)) {
        throw new SkillParseError(filePath, `duplicate skill id "${canonicalId}"`);
      }
      seenOverrideIds.add(canonicalId);

      const existing = byId.get(canonicalId);
      byId.set(canonicalId, {
        id: canonicalId,
        name: parsed.name,
        group: parsed.group ?? existing?.group ?? "Companies",
        description: parsed.description,
        recommendedTools: [...parsed.recommendedTools],
        body: parsed.body,
      });
    }
  }

  return Array.from(byId.values());
}

/**
 * Returns `SkillSummary[]` aligned with `@anchor/shared` (`GET /api/skills`).
 */
export function listSkillSummaries(overrideDir?: string): SkillSummary[] {
  return listSkillCatalog(overrideDir).map((skill) => ({
    id: skill.id,
    name: skill.name,
    group: skill.group,
    description: skill.description,
    recommendedTools: [...skill.recommendedTools],
  }));
}

/**
 * Loads a full skill definition (`SkillSummary` + `body`) from the merged 16-skill catalog,
 * resolving compatibility aliases (`equity-full-analysis` -> `full-analysis`).
 */
export function loadCatalogSkill(skillId: string, overrideDir?: string): CatalogSkillDefinition {
  const catalog = listSkillCatalog(overrideDir);
  const resolvedId = resolveSkillId(skillId);

  if (resolvedId.length === 0) {
    throw new SkillNotFoundError(
      skillId,
      catalog.map((skill) => skill.id),
    );
  }

  const found = catalog.find((skill) => skill.id === resolvedId);
  if (!found) {
    throw new SkillNotFoundError(
      skillId.trim(),
      catalog.map((skill) => skill.id),
    );
  }

  return found;
}

export function renderSkillPrompt(
  skillId: string,
  options: RenderSkillPromptOptions,
  skillsDir?: string,
): string {
  const skill = loadSkill(skillId, skillsDir);

  const rawQuestion = typeof options.question === "string" ? options.question.trim() : "";
  const rawTicker = typeof options.ticker === "string" ? options.ticker.trim() : "";
  const rawManifest =
    typeof options.priorEvidenceManifest === "string" ? options.priorEvidenceManifest.trim() : "";

  const vars: Record<string, string> = {
    question: rawQuestion.length > 0 ? rawQuestion : "(No specific question provided)",
    ticker: rawTicker,
    priorEvidenceManifest: rawManifest,
  };

  const hasQuestionPlaceholder = /\{\{question\}\}/.test(skill.body);
  const hasTickerPlaceholder = /\{\{ticker\}\}/.test(skill.body);
  const hasManifestPlaceholder = /\{\{priorEvidenceManifest\}\}/.test(skill.body);

  // Process conditionals before variable substitution so user text is never interpreted as syntax.
  let rendered = skill.body.replace(
    CONDITIONAL_BLOCK_REGEX,
    (_match, key: string, inner: string) => {
      const value = vars[key];
      return value !== undefined && value.length > 0 ? inner : "";
    },
  );

  // Single-pass token replacement avoids both $& replacement quirks and nested interpolation.
  rendered = rendered.replace(TEMPLATE_VAR_REGEX, (_match, key: string) => vars[key] ?? "");

  if (!hasQuestionPlaceholder && rawQuestion.length > 0) {
    const tickerLine =
      !hasTickerPlaceholder && rawTicker.length > 0 ? `\n- **Target Ticker**: ${rawTicker}` : "";
    rendered = `${rendered}\n\n## Research Question\n${rawQuestion}${tickerLine}`;
  } else if (!hasTickerPlaceholder && rawTicker.length > 0) {
    rendered = `${rendered}\n\n- **Target Ticker**: ${rawTicker}`;
  }

  if (!hasManifestPlaceholder && rawManifest.length > 0) {
    rendered = `${rendered}\n\n## Prior Evidence Manifest (Resume Context)\n${rawManifest}`;
  }

  return rendered.replace(/\n{3,}/g, "\n\n").trim();
}
