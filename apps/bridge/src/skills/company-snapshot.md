---
id: company-snapshot
name: Company Snapshot
description: Focused single-company snapshot SOP covering live quote, recent price/risk metrics, core financial facts, and cited takeaways.
recommendedTools:
  - yahoo_find_instrument
  - yahoo_news
  - yahoo_corporate_actions
  - yahoo_quote
  - yahoo_profile
  - yahoo_estimates
  - yahoo_price_history
  - longport_financial_report_key_metrics
  - longport_financial_report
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
   - Directly call local Anchor MCP financial data tools (`yahoo_quote`, `yahoo_price_history`, `longport_financial_report_key_metrics`, `longport_financial_report`) and any enabled read-only `longport_*` proxy tools.
   - Each tool response is automatically saved by the Bridge and returns an `ev_<8hex>` evidence handle (with up to 12 KB preview). Use `get_evidence` for large payloads.
   - Use longport_financial_report for matching annual or standalone quarterly metrics. Follow nextAfter and compare actual dates, fiscal labels, currency, unit and revisions. Null means unconfirmed or missing; use netDebt only when complete. An all-null page returns data_gap; follow its nextAfter when available. An exhausted cursor returns no evidence.
   - Use yahoo_profile for company and valuation data and yahoo_estimates for analyst forecasts where relevant; cite explicit fiscal periods and currencies, disclose coverage gaps and treat collection time as distinct from observation time.
   - Use longport_financial_report for matching annual or standalone quarterly metrics. Follow nextAfter and compare actual dates, fiscal labels, currency, unit and revisions. Null means unconfirmed or missing; use netDebt only when complete. An all-null page returns data_gap; follow its nextAfter when available. An exhausted cursor returns no evidence.
   - For ambiguous identities call yahoo_find_instrument; for relevant news call yahoo_news and cite publisher, publication time, and the returned public link. Disclose missing article full text, historical pagination, sentiment and impact. For dividends and price adjustment events call yahoo_corporate_actions; the legacy splits array contains Yahoo-reported ratios, and actual action types (including splits and spin-offs) require separate verification; distinguish vendor-reported event date/amount from payment date/declared amount, and use adjusted prices without adding dividends again.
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
