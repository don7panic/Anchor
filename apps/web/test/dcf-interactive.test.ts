import { type CitationSource, type EvidenceRecord, dcfOf } from "@anchor/shared";
// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import QuantSummaryPanel from "../src/components/QuantSummaryPanel.vue";
import {
  applySliderGuard,
  computeSliderBounds,
  extractDcfBaseline,
  formatDcfError,
  recomputeDcf,
} from "../src/utils/adapters/dcf-baseline";
import { formatCompact, formatNumber, formatPercent } from "../src/utils/format";

const AS_OF = "2027-01-02T00:00:00Z";

function makeDcfEvidence(
  evidenceId: string,
  rawPayload: Record<string, unknown>,
  title = "DCF 估值模型",
): EvidenceRecord {
  return {
    evidenceId,
    sessionId: "sess_1",
    kind: "compute",
    source: "quant:dcf",
    title,
    asOf: AS_OF,
    summary: "Deterministic DCF valuation",
    rawPayload,
    contentHash: evidenceId,
    createdAt: AS_OF,
  };
}

function makeCitation(evidenceId: string, index = 1): CitationSource {
  return {
    index,
    evidenceId,
    kind: "compute",
    source: "quant:dcf",
    title: "DCF 估值模型",
    asOf: AS_OF,
    summary: "Deterministic DCF valuation",
  };
}

describe("DCF baseline adapter & interactive controls (DCF-UI-01 ~ DCF-UI-10)", () => {
  it("DCF-UI-01: extracts Tier 1 (dcfInputs) baseline accurately and falls back when projectedFlows has nulls", () => {
    const baseResult = dcfOf({
      flows: [100_000_000, 112_000_000, 125_000_000, 138_000_000, 150_000_000],
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 50_000_000,
      shares: 10_000_000,
      market_cap: 1_800_000_000,
      mid_year: false,
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00001", {
      ...baseResult,
      dcfInputs: {
        discount_pct: 9,
        terminal_growth_pct: 2.5,
        net_debt: 50_000_000,
        shares: 10_000_000,
        market_cap: 1_800_000_000,
        currency: "USD",
        mid_year: false,
        projectedFlows: [100_000_000, 112_000_000, 125_000_000, 138_000_000, 150_000_000],
      },
    });

    const baseline = extractDcfBaseline(record);
    expect(baseline).not.toBeNull();
    expect(baseline?.sourceTier).toBe("evidence_dcf");
    expect(baseline?.discountPct).toBe(9);
    expect(baseline?.terminalGrowthPct).toBe(2.5);
    expect(baseline?.netDebt).toBe(50_000_000);
    expect(baseline?.shares).toBe(10_000_000);
    expect(baseline?.marketCap).toBe(1_800_000_000);
    expect(baseline?.currency).toBe("USD");
    expect(baseline?.flows).toEqual([
      100_000_000, 112_000_000, 125_000_000, 138_000_000, 150_000_000,
    ]);

    // When projectedFlows contains null, falls back to payload.flows[].flow
    const recordWithNullFlow = makeDcfEvidence("ev_dcf0001b", {
      ...baseResult,
      dcfInputs: {
        discount_pct: 9,
        terminal_growth_pct: 2.5,
        net_debt: 50_000_000,
        projectedFlows: [100_000_000, null, 125_000_000],
      },
    });
    const fallbackBaseline = extractDcfBaseline(recordWithNullFlow);
    expect(fallbackBaseline?.sourceTier).toBe("evidence_dcf");
    expect(fallbackBaseline?.flows).toEqual(baseResult.flows.map((f) => f.flow));
  });

  it("DCF-UI-02: extracts Tier 2 (explicit top-level inputs) including base & stages", () => {
    const stages = [
      { years: 3, growth_pct: 12 },
      { years: 2, growth_pct: 8 },
    ];
    const baseResult = dcfOf({
      base: 100_000_000,
      stages,
      discount_pct: 9.5,
      terminal_growth_pct: 3,
      net_debt: -20_000_000,
      shares: 5_000_000,
      market_cap: 2_000_000_000,
      mid_year: true,
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00002", {
      ...baseResult,
      discount_pct: 9.5,
      terminal_growth_pct: 3,
      net_debt: -20_000_000,
      shares: 5_000_000,
      market_cap: 2_000_000_000,
      mid_year: true,
      base: 100_000_000,
      stages,
    });

    const baseline = extractDcfBaseline(record);
    expect(baseline).not.toBeNull();
    expect(baseline?.sourceTier).toBe("explicit_inputs");
    expect(baseline?.discountPct).toBe(9.5);
    expect(baseline?.terminalGrowthPct).toBe(3);
    expect(baseline?.netDebt).toBe(-20_000_000);
    expect(baseline?.midYear).toBe(true);
    expect(baseline?.base).toBe(100_000_000);
    expect(baseline?.stages).toEqual(stages);
    expect(baseline?.shares).toBe(5_000_000);
    expect(baseline?.marketCap).toBe(2_000_000_000);
  });

  it("DCF-UI-03: recovers Tier 3 legacy snapshot for both mid_year=false and mid_year=true", () => {
    for (const midYear of [false, true]) {
      const baseResult = dcfOf({
        flows: [100_000_000, 110_000_000, 121_000_000, 133_100_000, 146_410_000],
        discount_pct: 10,
        terminal_growth_pct: 2.5,
        net_debt: 80_000_000,
        shares: 10_000_000,
        market_cap: 1_500_000_000,
        mid_year: midYear,
      });
      if ("error" in baseResult) throw new Error(baseResult.error);

      // Legacy payload has only computed outputs, no top-level input fields
      const record = makeDcfEvidence(`ev_dcf0003${midYear ? "t" : "f"}`, {
        flows: baseResult.flows,
        enterprise_value: baseResult.enterprise_value,
        equity_value: baseResult.equity_value,
        terminal_value: baseResult.terminal_value,
        per_share: baseResult.per_share,
        vs_market_cap_pct: baseResult.vs_market_cap_pct,
        terminal_share_pct: baseResult.terminal_share_pct,
      });

      const baseline = extractDcfBaseline(record);
      expect(baseline).not.toBeNull();
      expect(baseline?.sourceTier).toBe("recovered_legacy");
      expect(baseline?.midYear).toBe(midYear);
      expect(Math.abs((baseline?.discountPct ?? 0) - 10)).toBeLessThanOrEqual(0.05);
      expect(Math.abs((baseline?.terminalGrowthPct ?? 0) - 2.5)).toBeLessThanOrEqual(0.05);
      expect(Math.abs((baseline?.netDebt ?? 0) - 80_000_000)).toBeLessThanOrEqual(1);

      if (baseline) {
        const check = recomputeDcf(baseline, {
          discountPct: baseline.discountPct,
          terminalGrowthPct: baseline.terminalGrowthPct,
          growthDeltaPct: 0,
        });
        expect("error" in check).toBe(false);
        if (!("error" in check)) {
          const relErr =
            Math.abs(check.equity_value - baseResult.equity_value) /
            Math.max(1, Math.abs(baseResult.equity_value));
          expect(relErr).toBeLessThanOrEqual(0.015);
        }
      }
    }
  });

  it("DCF-UI-04: degrades gracefully to static DCF card when Tier 3 self-consistency fails", () => {
    const inconsistentRecord = makeDcfEvidence("ev_dcf00004", {
      flows: [{ year: 1, flow: 100_000_000, discount_factor: 0.909091, present_value: 90_909_100 }],
      enterprise_value: 999_999_999,
      equity_value: 500_000_000,
      terminal_value: 50_000_000,
      per_share: 50,
      terminal_share_pct: 60,
    });

    expect(extractDcfBaseline(inconsistentRecord)).toBeNull();

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [inconsistentRecord],
        sources: [makeCitation("ev_dcf00004")],
      },
    });

    expect(wrapper.find('[data-testid="quant-dcf-card"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="dcf-interactive-controls"]').exists()).toBe(false);
  });

  it("DCF-UI-05: does not render DCF card or sliders when quant:dcf is absent or uncited", () => {
    const baseResult = dcfOf({
      flows: [100, 110, 120],
      discount_pct: 9,
      terminal_growth_pct: 2,
      net_debt: 10,
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const uncitedDcf = makeDcfEvidence("ev_dcf00005", {
      ...baseResult,
      discount_pct: 9,
      terminal_growth_pct: 2,
      net_debt: 10,
    });

    const quoteRecord: EvidenceRecord = {
      evidenceId: "ev_quote001",
      sessionId: "sess_1",
      kind: "data",
      source: "yahoo:quote",
      title: "AAPL Quote",
      asOf: AS_OF,
      summary: "Quote",
      rawPayload: { price: 200 },
      contentHash: "ev_quote001",
      createdAt: AS_OF,
    };

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [quoteRecord, uncitedDcf],
        sources: [
          {
            index: 1,
            evidenceId: "ev_quote001",
            kind: "data",
            source: "yahoo:quote",
            title: "AAPL Quote",
            asOf: AS_OF,
            summary: "Quote",
          },
        ],
      },
    });

    expect(wrapper.find('[data-testid="quant-dcf-card"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="dcf-interactive-controls"]').exists()).toBe(false);
  });

  it("DCF-UI-06: recomputes deterministically with 3 sliders matching dcfOf() and displays delta & banner", async () => {
    const flows = [100_000_000, 110_000_000, 121_000_000, 133_100_000, 146_410_000];
    const gridDef = { discount_pcts: [8, 9, 10], growth_pcts: [2, 2.5, 3] };
    const baseResult = dcfOf({
      flows,
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 100_000_000,
      shares: 10_000_000,
      market_cap: 2_000_000_000,
      mid_year: false,
      grid: gridDef,
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00006", {
      ...baseResult,
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 100_000_000,
      shares: 10_000_000,
      market_cap: 2_000_000_000,
      mid_year: false,
    });

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [record],
        sources: [makeCitation("ev_dcf00006")],
      },
    });

    expect(wrapper.text()).toContain("本地交互试算 · 拖动参数实时重算，不改动原始研报");
    expect(wrapper.find('[data-testid="dcf-modified-badge"]').exists()).toBe(false);

    // Drag WACC 9 -> 10, g 2.5 -> 3.0, growthDelta 0 -> +2
    const waccInput = wrapper.find('[data-testid="dcf-slider-wacc"]');
    const gInput = wrapper.find('[data-testid="dcf-slider-growth"]');
    const deltaInput = wrapper.find('[data-testid="dcf-slider-fcf-delta"]');

    await waccInput.setValue("10");
    await gInput.setValue("3");
    await deltaInput.setValue("2");

    const expected = dcfOf({
      flows: flows.map((f, i) => f * 1.02 ** (i + 1)),
      discount_pct: 10,
      terminal_growth_pct: 3,
      net_debt: 100_000_000,
      shares: 10_000_000,
      market_cap: 2_000_000_000,
      mid_year: false,
      grid: gridDef,
    });
    if ("error" in expected) throw new Error(expected.error);

    expect(wrapper.find('[data-testid="dcf-modified-badge"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="dcf-metric-per-share"]').text()).toBe(
      formatNumber(expected.per_share),
    );
    expect(wrapper.find('[data-testid="dcf-metric-equity"]').text()).toBe(
      formatCompact(expected.equity_value),
    );
    expect(wrapper.find('[data-testid="dcf-metric-vs-mcap"]').text()).toBe(
      formatPercent(expected.vs_market_cap_pct),
    );
    expect(wrapper.find('[data-testid="dcf-delta-per-share"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="dcf-delta-equity"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="dcf-delta-vs-mcap"]').exists()).toBe(true);
  });

  it("DCF-UI-07: enforces WACC - g >= 0.5% guardrail on slider drag with zero NaN or crash", async () => {
    const baseResult = dcfOf({
      flows: [100_000_000, 110_000_000, 121_000_000],
      discount_pct: 6,
      terminal_growth_pct: 3,
      net_debt: 0,
      shares: 1_000_000,
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00007", {
      ...baseResult,
      discount_pct: 6,
      terminal_growth_pct: 3,
      net_debt: 0,
      shares: 1_000_000,
    });

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [record],
        sources: [makeCitation("ev_dcf00007")],
      },
    });

    // Drag WACC down below g + 0.5% (e.g., to 3.0% when g = 3.0%)
    const waccInput = wrapper.find('[data-testid="dcf-slider-wacc"]');
    await waccInput.setValue("3");
    expect(wrapper.find('[data-testid="dcf-guard-message"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("NaN");
    const gValueAfterWaccDrop = Number(
      (wrapper.find('[data-testid="dcf-slider-growth"]').element as HTMLInputElement).value,
    );
    expect(3 - gValueAfterWaccDrop).toBeGreaterThanOrEqual(0.5);

    // Drag g above WACC - 0.5% (e.g., to 9.5% when WACC = 3%)
    const gInput = wrapper.find('[data-testid="dcf-slider-growth"]');
    await gInput.setValue("9.5");
    expect(wrapper.find('[data-testid="dcf-guard-message"]').exists()).toBe(true);
    const waccValueAfterGRise = Number(
      (wrapper.find('[data-testid="dcf-slider-wacc"]').element as HTMLInputElement).value,
    );
    expect(waccValueAfterGRise - 9.5).toBeGreaterThanOrEqual(0.5);
    expect(wrapper.text()).not.toContain("NaN");

    // Verify formatDcfError returns friendly Chinese messages
    expect(formatDcfError("a discount rate of 0.5% is below 1%")).toContain("折现率");
    expect(
      formatDcfError("the terminal growth rate (9%) must be below the discount rate (8%)"),
    ).toContain("永续增长率");
  });

  it("DCF-UI-08: reset button restores sliders, metrics, and sensitivity matrix to baseline", async () => {
    const flows = [100_000_000, 110_000_000, 121_000_000];
    const baseResult = dcfOf({
      flows,
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 20_000_000,
      shares: 1_000_000,
      grid: { discount_pcts: [8, 9, 10], growth_pcts: [2, 2.5, 3] },
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00008", {
      ...baseResult,
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 20_000_000,
      shares: 1_000_000,
    });

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [record],
        sources: [makeCitation("ev_dcf00008")],
      },
    });

    const resetBtn = wrapper.find('[data-testid="dcf-reset-btn"]');
    expect((resetBtn.element as HTMLButtonElement).disabled).toBe(true);
    const initialEquityText = wrapper.find('[data-testid="dcf-metric-equity"]').text();

    await wrapper.find('[data-testid="dcf-slider-wacc"]').setValue("11");
    await wrapper.find('[data-testid="dcf-slider-fcf-delta"]').setValue("4");
    expect((resetBtn.element as HTMLButtonElement).disabled).toBe(false);
    expect(wrapper.find('[data-testid="dcf-metric-equity"]').text()).not.toBe(initialEquityText);
    expect(wrapper.find('[data-testid="dcf-delta-equity"]').exists()).toBe(true);

    await resetBtn.trigger("click");
    expect((resetBtn.element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.find('[data-testid="dcf-metric-equity"]').text()).toBe(initialEquityText);
    expect(wrapper.find('[data-testid="dcf-delta-equity"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="dcf-modified-badge"]').exists()).toBe(false);
  });

  it("DCF-UI-09: highlights sensitivity matrix baseline cell with ring-primary/40", () => {
    const baseResult = dcfOf({
      flows: [100_000_000, 110_000_000, 121_000_000],
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 0,
      grid: { discount_pcts: [8, 9, 10], growth_pcts: [2, 2.5, 3] },
    });
    if ("error" in baseResult) throw new Error(baseResult.error);

    const record = makeDcfEvidence("ev_dcf00009", {
      ...baseResult,
      discount_pct: 9,
      terminal_growth_pct: 2.5,
      net_debt: 0,
    });

    const wrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [record],
        sources: [makeCitation("ev_dcf00009")],
      },
    });

    const baseCells = wrapper.findAll('[data-dcf-base-cell="true"]');
    expect(baseCells).toHaveLength(1);
    expect(baseCells[0]?.classes().join(" ")).toContain("ring-primary/40");
  });

  it("DCF-UI-10: handles extreme bounds, narrow initial spread, base+stages exclusion, wacc_pct fallback, and invalid stages fallback", async () => {
    // ① Extreme baseline values: baseWacc = 35%, baseG = 12%
    const extremeBounds = computeSliderBounds({ discountPct: 35, terminalGrowthPct: 12 });
    expect(extremeBounds.maxWacc).toBeGreaterThanOrEqual(35);
    expect(extremeBounds.maxG).toBeGreaterThanOrEqual(12);
    expect(extremeBounds.minWacc).toBeLessThanOrEqual(35);
    expect(extremeBounds.minG).toBeLessThanOrEqual(12);

    // ② Narrow initial spread: 0 < baseWacc - baseG < 0.5% (e.g. 8.2% vs 8.0%)
    const narrowResult = dcfOf({
      flows: [100_000_000, 110_000_000],
      discount_pct: 8.2,
      terminal_growth_pct: 8.0,
      net_debt: 0,
    });
    if ("error" in narrowResult) throw new Error(narrowResult.error);
    const narrowRecord = makeDcfEvidence("ev_dcf0010a", {
      ...narrowResult,
      discount_pct: 8.2,
      terminal_growth_pct: 8.0,
      net_debt: 0,
    });
    const narrowWrapper = mount(QuantSummaryPanel, {
      props: {
        evidence: [narrowRecord],
        sources: [makeCitation("ev_dcf0010a")],
      },
    });
    // Initial mount preserves original baseline without tampering
    const initialWaccEl = narrowWrapper.find('[data-testid="dcf-slider-wacc"]')
      .element as HTMLInputElement;
    const initialGEl = narrowWrapper.find('[data-testid="dcf-slider-growth"]')
      .element as HTMLInputElement;
    expect(Number(initialWaccEl.value)).toBeCloseTo(8.2, 2);
    expect(Number(initialGEl.value)).toBeCloseTo(8.0, 2);
    expect(narrowWrapper.find('[data-testid="dcf-guard-message"]').exists()).toBe(false);

    // Only on drag does 0.5% guardrail activate
    const guarded = applySliderGuard(
      { discountPct: 8.2, terminalGrowthPct: 8.0, growthDeltaPct: 0 },
      "discountPct",
      8.1,
      computeSliderBounds({ discountPct: 8.2, terminalGrowthPct: 8.0 }),
    );
    expect(
      guarded.adjustment.discountPct - guarded.adjustment.terminalGrowthPct,
    ).toBeGreaterThanOrEqual(0.5);
    expect(guarded.guardMessage).not.toBeNull();

    // ③ base+stages path must NOT mix flows into dcfOf() and only clamps at -99% when growthDeltaPct !== 0
    const stages = [
      { years: 2, growth_pct: 10 },
      { years: 2, growth_pct: -95 },
    ];
    const stagedResult = dcfOf({
      base: 100_000_000,
      stages,
      discount_pct: 9,
      terminal_growth_pct: 2,
      net_debt: 0,
    });
    if ("error" in stagedResult) throw new Error(stagedResult.error);
    const stagedRecord = makeDcfEvidence("ev_dcf0010b", {
      ...stagedResult,
      discount_pct: 9,
      terminal_growth_pct: 2,
      net_debt: 0,
      base: 100_000_000,
      stages,
    });
    const stagedBaseline = extractDcfBaseline(stagedRecord);
    expect(stagedBaseline).not.toBeNull();
    if (stagedBaseline) {
      // With growthDeltaPct = -6, second stage (-95 + -6 = -101) is clamped to -99
      const recomputed = recomputeDcf(stagedBaseline, {
        discountPct: 9,
        terminalGrowthPct: 2,
        growthDeltaPct: -6,
      });
      const direct = dcfOf({
        base: 100_000_000,
        stages: [
          { years: 2, growth_pct: 4 },
          { years: 2, growth_pct: -99 },
        ],
        discount_pct: 9,
        terminal_growth_pct: 2,
        net_debt: 0,
      });
      expect(recomputed).toEqual(direct);
    }

    // ④ dcfInputs.discount_pct === null falls back to dcfInputs.wacc.wacc_pct
    const waccFallbackResult = dcfOf({
      flows: [100_000_000, 110_000_000],
      discount_pct: 8.75,
      terminal_growth_pct: 2.5,
      net_debt: 0,
    });
    if ("error" in waccFallbackResult) throw new Error(waccFallbackResult.error);
    const waccFallbackRecord = makeDcfEvidence("ev_dcf0010c", {
      ...waccFallbackResult,
      dcfInputs: {
        discount_pct: null,
        wacc: { wacc_pct: 8.75 },
        terminal_growth_pct: 2.5,
        net_debt: 0,
        projectedFlows: [100_000_000, 110_000_000],
      },
    });
    const waccBaseline = extractDcfBaseline(waccFallbackRecord);
    expect(waccBaseline?.sourceTier).toBe("evidence_dcf");
    expect(waccBaseline?.discountPct).toBe(8.75);

    // ⑤ Invalid stages (fractional/non-positive years) falls back to flows[]
    const invalidStagesRecord = makeDcfEvidence("ev_dcf0010d", {
      ...waccFallbackResult,
      discount_pct: 8.75,
      terminal_growth_pct: 2.5,
      net_debt: 0,
      base: 100_000_000,
      stages: [
        { years: 2.5, growth_pct: 10 },
        { years: 0, growth_pct: 5 },
      ],
    });
    const invalidStagesBaseline = extractDcfBaseline(invalidStagesRecord);
    expect(invalidStagesBaseline?.sourceTier).toBe("explicit_inputs");
    expect(invalidStagesBaseline?.stages).toBeUndefined();
    expect(invalidStagesBaseline?.base).toBeUndefined();
    expect(invalidStagesBaseline?.flows).toEqual(waccFallbackResult.flows.map((f) => f.flow));
  });
});
