---
id: equity-full-analysis
name: Equity Full Analysis
description: Comprehensive single-equity research SOP covering market data collection, SEC filings, deterministic quant risk/DCF calculations, and cited reporting.
recommendedTools:
  - yahoo_quote
  - yahoo_price_history
  - sec_company_facts
  - sec_filings
  - quant_series
  - quant_risk
  - quant_dcf
  - get_evidence
  - list_evidence
---

# Equity Full Analysis SOP

## Research Task
- **Question**: {{question}}
{{#if ticker}}- **Target Ticker**: {{ticker}}
{{/if}}
{{#if priorEvidenceManifest}}
## Prior Evidence Manifest (Resume Context)
The following evidence records have already been persisted in this session's SQLite ledger. Reuse these `ev_<8hex>` handles for citations and `quant_*` reference inputs instead of redundantly re-fetching identical data unless additional fields or newer periods are required:

{{priorEvidenceManifest}}
{{/if}}
## Standard Operating Procedure

1. **Inspect Existing Session Evidence (If Resuming)**
   - If continuing from prior work or a manifest above, call `list_evidence` to confirm available `ev_<8hex>` records and use `get_evidence` (`{ evidenceId, path? }`) when specific nested fields are needed.

2. **Collect Financial & Market Data via Anchor MCP**
   - Directly call the local Anchor MCP built-in financial tools (`yahoo_quote`, `yahoo_price_history`, `sec_company_facts`, `sec_filings`) and any enabled read-only proxy tools (`longport_*`, when configured).
   - Every MCP tool response is automatically hashed and persisted by the Bridge, returning an immutable `ev_<8hex>` handle and a bounded preview (up to 12 KB). For large payloads, call `get_evidence` with a `path` slice instead of re-fetching.
   - **Strictly forbidden**: Never attempt to manually record, fabricate, or re-emit raw evidence records.

3. **Run All Quantitative Calculations via `quant_*` Tools**
   - All returns, series alignments, volatility, Sharpe ratio, maximum drawdown, VaR, WACC, and DCF valuations **must** be executed through `quant_series`, `quant_risk`, and `quant_dcf`.
   - Pass structured reference pointers in the form `{"ref":"ev_<8hex>","path":"..."}` to link inputs directly to persisted evidence records.
   - **Strictly forbidden**: Never perform mental math, manual arithmetic, or hand-estimated returns, volatility, drawdown, or DCF calculations.

4. **Produce the Cited Markdown Research Report**
   - Structure the final report with clear sections:
     1. Executive Summary & Investment Thesis
     2. Market Snapshot & Price Performance
     3. Financial Fundamentals (Revenue, Margins, Cash Flow & Balance Sheet)
     4. Valuation & DCF Analysis
     5. Risk & Drawdown Profile
     6. Risks, Data Gaps & Limitations
   - **Mandatory inline citations**: Every key number, valuation metric, financial figure, and factual claim must cite its source inline using `[ev_<8hex>]` (e.g., `[ev_a1b2c3d4]`). Never invent or guess an `ev_<8hex>` ID.
   - **Explicit `data_gap` disclosure**: If any tool call fails or returns an evidence record with `kind: "data_gap"`, never fabricate or extrapolate the missing data. Explicitly disclose the gap, affected metrics/timeframes, and its `[ev_<8hex>]` handle in the **Risks, Data Gaps & Limitations** section.
