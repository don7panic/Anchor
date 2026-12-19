import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  recommendedTools: string[];
  body: string;
}

export interface RenderSkillPromptOptions {
  question: string;
  ticker?: string | undefined;
  priorEvidenceManifest?: string | undefined;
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

  return {
    id,
    name,
    description,
    recommendedTools,
    body,
  };
}

function loadAllSkills(skillsDir?: string): SkillDefinition[] {
  const dir = resolveSkillsDir(skillsDir);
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

export function listSkills(skillsDir?: string): SkillDefinition[] {
  return loadAllSkills(skillsDir);
}

export function loadSkill(skillId: string, skillsDir?: string): SkillDefinition {
  const normalizedId = typeof skillId === "string" ? skillId.trim() : "";
  const skills = loadAllSkills(skillsDir);

  if (normalizedId.length === 0) {
    throw new SkillNotFoundError(
      skillId,
      skills.map((skill) => skill.id),
    );
  }

  const found = skills.find((skill) => skill.id === normalizedId);
  if (!found) {
    throw new SkillNotFoundError(
      normalizedId,
      skills.map((skill) => skill.id),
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
    rendered = `${rendered}\n\n## Research Question\n${rawQuestion}`;
  }

  if (!hasManifestPlaceholder && rawManifest.length > 0) {
    rendered = `${rendered}\n\n## Prior Evidence Manifest (Resume Context)\n${rawManifest}`;
  }

  return rendered.replace(/\n{3,}/g, "\n\n").trim();
}
