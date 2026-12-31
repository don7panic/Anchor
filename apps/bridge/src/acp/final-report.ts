export const FINAL_START = "<anchor-final>";
export const FINAL_END = "</anchor-final>";
const OVERVIEW_START = "<anchor-overview>";
const OVERVIEW_END = "</anchor-overview>";
export const FINAL_CONTRACT = `After all tool calls, emit your final Markdown in one message between ${FINAL_START} and ${FINAL_END}, exactly once per turn. Never use these markers in progress or quote them. Lead with the conclusion, then evidence with units and dates, risks and limitations. Use simple plain-text formulas with explicit parentheses and units; do not use LaTeX math delimiters or commands. Do not include diagnostic logs or private reasoning.`;

export interface MessageChunk {
  text: string;
  messageId?: string;
}

/** Strips optional Markdown ```json ... ``` code fences that some models emit inside <anchor-overview>. */
function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return match?.[1] !== undefined ? match[1].trim() : trimmed;
}

/** Closing tags inside JSON strings are literal text, including after escaped quotes. */
function overviewEnd(text: string, start: number): number {
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString && char === "\\") {
      i++;
    } else if (char === '"') {
      inString = !inString;
    } else if (!inString && text.startsWith(OVERVIEW_END, i)) {
      return i;
    }
  }
  return -1;
}

function parseReport(
  chunks: readonly MessageChunk[],
): { markdown: string; overview: unknown } | undefined {
  const text = chunks.map((chunk) => chunk.text).join("");
  const start = text.indexOf(FINAL_START);
  const end = text.indexOf(FINAL_END);
  if (
    start < 0 ||
    (text.includes(OVERVIEW_START) && text.indexOf(OVERVIEW_START) < end) ||
    end < start + FINAL_START.length
  )
    return undefined;
  const reportEnd = end + FINAL_END.length;
  let offset = 0;
  const ids = new Set<string>();
  let closingChunk = 0;
  for (const [index, chunk] of chunks.entries()) {
    if (offset < reportEnd && offset + chunk.text.length > start && chunk.messageId !== undefined)
      ids.add(chunk.messageId);
    offset += chunk.text.length;
    if (offset >= reportEnd) {
      closingChunk = index;
      break;
    }
  }
  if (ids.size > 1) return undefined;

  // Restrict metadata to contiguous chunks of the message containing the closing tag.
  const messageId = chunks[closingChunk]?.messageId;
  const closingChunkEnd = offset;
  for (const chunk of chunks.slice(closingChunk + 1)) {
    if (chunk.messageId !== messageId || (messageId === undefined && ids.size > 0)) break;
    offset += chunk.text.length;
  }
  const tail = text.slice(reportEnd, offset);
  let consumed = 0;
  let blocks = 0;
  let overview: unknown;
  while (true) {
    const remaining = tail.slice(consumed).trimStart();
    const metadataStart = tail.length - remaining.length;
    if (!remaining.startsWith(OVERVIEW_START)) break;
    const metadataEnd = overviewEnd(tail, metadataStart + OVERVIEW_START.length);
    if (metadataEnd < 0) break;
    const json = tail.slice(metadataStart + OVERVIEW_START.length, metadataEnd);
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonCodeFence(json));
    } catch {
      // Without valid JSON, final markers cannot safely be attributed to metadata.
      break;
    }
    // With no message ID, a complete second report in later chunks is ambiguous
    // even if the concatenated text happens to form a JSON string.
    if (
      messageId === undefined &&
      reportEnd + metadataEnd + OVERVIEW_END.length > closingChunkEnd &&
      json.includes(FINAL_START) &&
      json.includes(FINAL_END)
    )
      break;
    consumed = metadataEnd + OVERVIEW_END.length;
    blocks++;
    if (
      metadataEnd - metadataStart <= 64 * 1024 &&
      !json.includes(FINAL_START) &&
      !json.includes(FINAL_END)
    )
      overview = parsed;
  }

  const prefix = text.slice(0, reportEnd);
  const suffix = text.slice(reportEnd + consumed);
  if (
    prefix.lastIndexOf(FINAL_START) !== start ||
    prefix.lastIndexOf(FINAL_END) !== end ||
    suffix.includes(FINAL_START) ||
    suffix.includes(FINAL_END)
  )
    return undefined;
  if (
    blocks !== 1 ||
    prefix.includes(OVERVIEW_END) ||
    suffix.includes(OVERVIEW_START) ||
    suffix.includes(OVERVIEW_END)
  )
    overview = undefined;
  return { markdown: text.slice(start + FINAL_START.length, end).trim(), overview };
}

/** Extract only the unique complete report; identifiers, when present, must agree. */
export function extractFinalReport(chunks: readonly MessageChunk[]): string {
  return parseReport(chunks)?.markdown ?? "";
}

export const AUTO_OVERVIEW_REQUIREMENT =
  'Every Auto turn must emit both blocks in the same final message: <anchor-final>Markdown</anchor-final> immediately followed by <anchor-overview>JSON</anchor-overview>. Always emit exactly one overview block, including for ordinary questions and follow-ups. Use version:1 and populate all four modules (verdict, analyses, debate, riskExecution) to the extent supported by the report and its cited evidence. Omit unsupported fields, items or modules, never invent data or evidence, and if no module is supported, emit {"version":1} inside the overview block. Match the user\'s language in every natural-language field (for example, write all summaries, claims, assumptions, and rules in Simplified Chinese when the user asks in Chinese), while keeping JSON keys, enum values, tickers, and provider metric labels exact. Do not end the response after the Markdown block.';

export const OVERVIEW_CONTRACT = [
  AUTO_OVERVIEW_REQUIREMENT,
  "Summarize the conclusion in verdict, the supported analyst perspectives in analyses, the evidence-backed bull and bear arguments in debate, and the supported risk assumptions or execution rules in riskExecution. Qualitative findings and risk rules can be included without numeric estimates when supported by evidence. Use only the following module fields:",
  "verdict: {rating: buy|hold|avoid|neutral|null, summary, evidenceIds, theses:[{text,evidenceIds}] (max 3), risks:[{text,evidenceIds}], thesisKillers:[{text,evidenceIds}], positionPct, confidence (subjective model estimate, 0–100)}.",
  "analyses: [{dimension: fundamentals|technical|news|sentiment, stance: bullish|neutral|bearish|null, summary, evidenceIds, metrics:[{label,value,unit,asOf,evidenceId}]}]. Include only observed metrics actually returned by cited evidence, use original provider field keys as label, exact observation values and dates, % for percentage points, x for PE, pure for unitless computations. For financial reports use the reported period end, and for quotes and computations use evidence asOf. Unsupported metrics can stay in Markdown.",
  "For nested computations, quant:risk max_drawdown.depth_pct uses label depth_pct and unit %. For quant:indicators RSI use the exact results[].lines[].column (such as rsi_14), latest.value and unit pure, with the computation evidence asOf. Include only supported observation fields; keep other indicator values in Markdown.",
  "debate: {bullCase:[{text,evidenceIds}], bearCase:[{text,evidenceIds}], contentionPoints:[{text,evidenceIds}], synthesis:{text,evidenceIds}}. Synthesize arguments without fabricating roles, rounds or dialogue.",
  "riskExecution: {scenarios:[{profile: aggressive|balanced|conservative, positionPct, stopPrice, stopPriceCurrency, drawdownPct, assumptions,evidenceIds}], rules:[{text,evidenceIds}], riskMetricRefs:[evidence IDs]}. Distinguish observed history from scenario estimates.",
  "Required collection fields: when debate is present, always include both bullCase and bearCase; when riskExecution is present, always include scenarios, even for rules-only guidance. Use [] for each of these arrays when no supported items exist. Never omit these required arrays or use null.",
  "The collections analyses, verdict.theses, verdict.risks, verdict.thesisKillers, analyses[].metrics, debate.contentionPoints and riskExecution.rules may be omitted or set to [].",
  "Every evidenceIds array is required and must contain 1–30 IDs, including those on verdict, each analysis, each claim (including synthesis and rules), and each scenario. Omit unsupported items or modules rather than using empty evidenceIds or inventing evidence. If present, riskExecution.riskMetricRefs must also contain 1–30 IDs of cited data or computations; omit it when none apply.",
  "Minimal legal JSON example showing required empty collections (structure only; include only relevant modules):",
  '{"version":1,"debate":{"bullCase":[],"bearCase":[]},"riskExecution":{"scenarios":[]}}',
  "Language & Style Anchoring:",
  "- Natural-language fields (`verdict.summary`, `verdict.theses[].text`, `verdict.risks[].text`, `verdict.thesisKillers[].text`, `analyses[].summary`, `debate.bullCase[].text`, `debate.bearCase[].text`, `debate.contentionPoints[].text`, `debate.synthesis.text`, `riskExecution.scenarios[].assumptions`, `riskExecution.rules[].text`) MUST match the language of the user's question and `<anchor-final>` report. When the user asks in Chinese, write all of these fields in natural Simplified Chinese — NEVER output English paragraphs or sentences.",
  "- Machine fields MUST stay exact and untranslated: JSON keys, enum values (`buy|hold|avoid|neutral`, `fundamentals|technical|news|sentiment`, `bullish|neutral|bearish`, `aggressive|balanced|conservative`), instrument tickers, raw provider keys in `metrics[].label`, `metrics[].unit`, and `ev_<8hex>` evidence IDs.",
  "Valid Simplified Chinese JSON example (Chinese natural-language text paired with exact English JSON keys and enums):",
  '{"version":1,"verdict":{"rating":"hold","summary":"估值处于历史中枢附近，建议观望等待业绩兑现。","evidenceIds":["ev_aaaa1111"]},"debate":{"bullCase":[],"bearCase":[]},"riskExecution":{"scenarios":[]}}',
  "Before emitting metadata, check that these required arrays and non-empty reference lists are present wherever their containing objects are included.",
  "Every evidenceIds array must contain exact IDs from the same session cited in final Markdown, including valid prior-turn records, with at least one non-data_gap record. Data gaps describe missing coverage only. Omit unsupported claims, observations and modules. Use finite numbers, percentage points, ISO currency codes and ISO dates. The server derives market snapshots from evidence. Use plain JSON with no code fences.",
].join("\n");

/** Metadata is optional and must be a unique complete block after the report. */
export function extractResearchOverview(chunks: readonly MessageChunk[]): unknown {
  const report = parseReport(chunks);
  return report?.markdown ? report.overview : undefined;
}
