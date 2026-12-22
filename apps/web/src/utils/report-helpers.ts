export interface ReportHeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

const EVIDENCE_BRACKET_RE = /\[(?:\s*ev_[0-9a-f]{8}\s*[,;]?)+\]/gi;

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
    const cleanText = (match[2] ?? "")
      .replace(EVIDENCE_BRACKET_RE, "")
      .replace(/[*_`~]/g, "")
      .trim();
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
  const cleaned = markdown.replace(EVIDENCE_BRACKET_RE, "").trim();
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
      const text = bulletMatch[1].replace(/\*\*/g, "").trim();
      if (text.length >= 8) bullets.push(text);
      if (bullets.length >= 3) break;
      continue;
    }
    if (!headline && line.length >= 16) {
      headline = line.replace(/\*\*/g, "").trim();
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
