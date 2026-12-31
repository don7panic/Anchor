import { sanitizeDisplayText } from "./export-report";

export interface ReportHeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

const EVIDENCE_BRACKET_RE = /\[(?:\s*ev_[0-9a-f]{8}\s*[,;]?)+\]/gi;
const EVIDENCE_ANGLE_RE = /<\s*ev_[0-9a-f]{8}\s*>/gi;
const CJK_PUNCT_SPACE_RE = /[ \t]+([。，；：！？、])/g;

const LEGACY_PLAIN_LANGUAGE_RE =
  /\s*[（(][^()（）]*大白话[^()（）]*(?:通俗解释|双重否定|普通投资者)[^()（）]*[)）]\s*/g;

export function hasLegacyPlainLanguageNote(text: string): boolean {
  LEGACY_PLAIN_LANGUAGE_RE.lastIndex = 0;
  return LEGACY_PLAIN_LANGUAGE_RE.test(text);
}

export function stripLegacyPlainLanguageNote(text: string): string {
  return text
    .replace(LEGACY_PLAIN_LANGUAGE_RE, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const HEADER_TITLE_SEP_RE = /^(?:[\s·:：\-—/]+|$)/;

export function formatHeaderSessionTitle(title: string, ticker?: string | null): string {
  let cleanedTitle = stripLegacyPlainLanguageNote(sanitizeDisplayText(title)).trim();
  const cleanTicker = ticker ? sanitizeDisplayText(ticker).trim() : "";
  if (
    cleanTicker &&
    cleanedTitle.slice(0, cleanTicker.length).toLowerCase() === cleanTicker.toLowerCase()
  ) {
    const rest = cleanedTitle.slice(cleanTicker.length);
    if (HEADER_TITLE_SEP_RE.test(rest)) {
      cleanedTitle = rest.replace(/^[\s·:：\-—/]+/, "").trim();
    }
  }
  return cleanedTitle || "研究分析";
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(EVIDENCE_BRACKET_RE, "")
    .replace(EVIDENCE_ANGLE_RE, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/[*~]/g, "")
    .replace(CJK_PUNCT_SPACE_RE, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function extractMarkdownHeadings(markdown: string): ReportHeadingItem[] {
  const headings: ReportHeadingItem[] = [];
  let inFence = false;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+)$/.exec(line);
    if (!match) continue;
    const level = (match[1]?.length ?? 2) as 1 | 2 | 3;
    const cleanText = cleanInlineMarkdown(match[2] ?? "");
    if (!cleanText) continue;
    headings.push({
      id: `heading-${headings.length}`,
      level,
      text: cleanText,
    });
  }
  return headings;
}

export interface QuickReportSummary {
  headline: string;
  bullets: string[];
}

/** Extract concise factual takeaways from the opening section of a non-structured Markdown report. */
export function extractQuickSummary(markdown: string): QuickReportSummary | null {
  const cleaned = markdown.replace(EVIDENCE_BRACKET_RE, "").replace(EVIDENCE_ANGLE_RE, "").trim();
  if (!cleaned) return null;
  const lines = cleaned.split(/\r?\n/);
  const bullets: string[] = [];
  let headline = "";
  let inFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line || line.startsWith("|") || /^[-=]{3,}$/.test(line)) continue;
    if (line.startsWith("#")) {
      if (bullets.length >= 2 || (headline && bullets.length >= 1)) break;
      continue;
    }
    const bulletMatch = /^(?:[-*•]|\d+[.、])\s+(.+)$/.exec(line);
    if (bulletMatch?.[1]) {
      const text = cleanInlineMarkdown(bulletMatch[1]);
      if (text.length >= 8) bullets.push(text);
      if (bullets.length >= 3) break;
      continue;
    }
    if (!headline && line.length >= 16) {
      headline = cleanInlineMarkdown(line);
    }
  }

  if (!headline && bullets.length === 0) return null;
  return { headline, bullets };
}

export function buildSuggestedFollowups(options: {
  ticker?: string | null;
  skillId?: string | null;
  hasDataGap?: boolean;
}): string[] {
  const symbol = options.ticker?.trim().toUpperCase();
  const list: string[] = [];
  if (symbol) {
    list.push(`用大白话总结 ${symbol} 当前最值得关注的 3 个看多理由和 3 个最大风险`);
    list.push(`如果 ${symbol} 未来毛利率下滑 2%，对当前估值会有什么影响？`);
    list.push(`将 ${symbol} 与核心竞争对手的估值、增速和盈利质量做个横向对比`);
  } else {
    list.push("用大白话提炼这份研报的核心结论和最需要警惕的 3 个风险点");
    list.push("如果后续利率或盈利预期低于市场共识，最坏情景下会怎么演进？");
    list.push("针对当前结论，给出普通投资者可以跟踪的 3 个关键观察指标");
  }
  if (options.hasDataGap) {
    list.push("当前报告存在部分财报数据缺口，请说明哪些结论最受影响以及如何补查");
  } else if (options.skillId !== "scenario-analysis" && symbol) {
    list.push(`帮我做一份 ${symbol} 的乐观 / 中性 / 悲观三情景价格区间测算`);
  }
  return list.slice(0, 4);
}
