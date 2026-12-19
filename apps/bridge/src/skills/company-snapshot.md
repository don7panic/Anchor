---
id: company-snapshot
name: Company Snapshot
description: Focused single-company snapshot SOP covering live quote, recent price/risk metrics, core financial facts, and cited takeaways.
recommendedTools:
  - yahoo_quote
  - yahoo_price_history
  - sec_company_facts
  - quant_series
  - quant_risk
  - get_evidence
  - list_evidence
---

# Company Snapshot SOP

## Research Task
- **Question**: {{question}}
{{#if ticker}}- **Target Ticker**: {{ticker}}
{{/if}}
{{#if priorEvidenceManifest}}
## Prior Evidence Manifest (Resume Context)
The following evidence records already exist in this session's ledger. Reuse these `ev_<8hex>` handles for citations and `quant_*` reference inputs rather than re-fetching identical data:

{{priorEvidenceManifest}}
{{/if}}
## Standard Operating Procedure

1. **Check Prior Evidence (If Resuming)**
   - When resuming a session, call `list_evidence` to review persisted `ev_<8hex>` records and call `get_evidence` (`{ evidenceId, path? }`) to read any needed payload slices.

2. **Fetch Core Quote, Price History & Fundamentals via Anchor MCP**
   - Directly call local Anchor MCP financial data tools (`yahoo_quote`, `yahoo_price_history`, `sec_company_facts`) and any enabled read-only `longport_*` proxy tools.
   - Each tool response is automatically saved by the Bridge and returns an `ev_<8hex>` evidence handle (with up to 12 KB preview). Use `get_evidence` for large payloads.
   - **Strictly forbidden**: Never attempt to manually record, fabricate, or re-emit raw evidence records.

3. **Compute Returns & Risk Metrics via `quant_*` Tools**
   - All return series, volatility, maximum drawdown, Sharpe ratio, VaR, or DCF calculations **must** call `quant_series`, `quant_risk` (or `quant_dcf` if valuation is requested) with reference pointers `{"ref":"ev_<8hex>","path":"..."}`.
   - **Strictly forbidden**: Never compute returns, volatility, drawdown, or valuation metrics by mental math.

4. **Produce the Concise Snapshot Report**
   - Include concise sections:
     1. Key Takeaways
     2. Market Quote & Recent Performance
     3. Core Financial Highlights & Risk Metrics
     4. Risks & Limitations
   - **Mandatory inline citations**: Annotate every key number and factual claim with `[ev_<8hex>]`. Only cite `ev_<8hex>` IDs actually returned by tools or listed in prior evidence.
   - **Explicit `data_gap` disclosure**: If any tool returns a `data_gap` evidence record (e.g., upstream timeout or missing filing), never fill in missing numbers by guessing; explicitly disclose the limitation and its `[ev_<8hex>]` handle in the **Risks & Limitations** section.
