// @vitest-environment happy-dom
import type { CitationSource } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";
import ReportReferences from "../src/components/ReportReferences.vue";
import ResearchMarkdown from "../src/components/ResearchMarkdown.vue";

function makeSources(count: number): CitationSource[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const hex = String(n).padStart(8, "0");
    return {
      n,
      evidenceId: `ev_${hex}`,
      kind: "data" as const,
      title: `Source ${n}`,
      source: "yahoo:quote",
      asOf: "2026-12-20T09:00:00Z",
      summary: `Evidence summary ${n}`,
    };
  });
}

describe("CitationGroup, ReportReferences & ResearchMarkdown citation collapsing (F1)", () => {
  it("TC-F1-01: renders 3 consecutive citations without collapsing for both adjacent and single-bracket forms", async () => {
    const sources = makeSources(3);
    const adjacent = mount(ResearchMarkdown, {
      props: {
        content: "盈利增速稳健 [ev_00000001][ev_00000002][ev_00000003]。",
        sources,
      },
    });
    await nextTick();

    expect(adjacent.find('[data-testid="citation-badge-1"]').exists()).toBe(true);
    expect(adjacent.find('[data-testid="citation-badge-2"]').exists()).toBe(true);
    expect(adjacent.find('[data-testid="citation-badge-3"]').exists()).toBe(true);
    expect(adjacent.find('[data-testid="citation-cluster-toggle"]').exists()).toBe(false);
    adjacent.unmount();

    const singleBracket = mount(ResearchMarkdown, {
      props: {
        content: "盈利增速稳健 [ev_00000001, ev_00000002, ev_00000003]。",
        sources,
      },
    });
    await nextTick();

    expect(singleBracket.find('[data-testid="citation-badge-1"]').exists()).toBe(true);
    expect(singleBracket.find('[data-testid="citation-badge-2"]').exists()).toBe(true);
    expect(singleBracket.find('[data-testid="citation-badge-3"]').exists()).toBe(true);
    expect(singleBracket.find('[data-testid="citation-cluster-toggle"]').exists()).toBe(false);
    singleBracket.unmount();
  });

  it("TC-F1-02: collapses 6 adjacent bracket citations to first 2 badges + '+4 条来源' toggle", async () => {
    const sources = makeSources(6);
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "核心指标表现强劲 [ev_00000001][ev_00000002][ev_00000003][ev_00000004][ev_00000005][ev_00000006]。",
        sources,
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="citation-badge-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="citation-badge-2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="citation-badge-3"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="citation-badge-6"]').exists()).toBe(false);

    const toggle = wrapper.find('[data-testid="citation-cluster-toggle"]');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toBe("+4 条来源");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.attributes("aria-label")).toBe("展开其余 4 条引用来源");
    wrapper.unmount();
  });

  it("TC-F1-03: collapses 5 single-bracket citations, expands in place, emits selectCitation, and collapses back", async () => {
    const sources = makeSources(5);
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "现金流充裕 [ev_00000001, ev_00000002, ev_00000003, ev_00000004, ev_00000005]。",
        sources,
      },
    });
    await nextTick();

    const toggle = wrapper.find('[data-testid="citation-cluster-toggle"]');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toBe("+3 条来源");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-testid="citation-badge-5"]').exists()).toBe(false);

    await toggle.trigger("click");
    expect(toggle.text()).toBe("收起");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    for (let i = 1; i <= 5; i++) {
      expect(wrapper.find(`[data-testid="citation-badge-${i}"]`).exists()).toBe(true);
    }

    await wrapper.find('[data-testid="citation-badge-5"]').trigger("click");
    const emitted = wrapper.emitted("selectCitation");
    expect(emitted).toBeTruthy();
    expect(emitted?.[0]?.[0]).toEqual(sources[4]);

    await toggle.trigger("click");
    expect(toggle.text()).toBe("+3 条来源");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-testid="citation-badge-5"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("TC-F1-04: collapses ReportReferences inline mode when >= 4 sources and preserves overview-reference prefix", async () => {
    const sources = makeSources(5);
    const wrapper = mount(ReportReferences, {
      props: {
        ids: sources.map((s) => s.evidenceId),
        sources,
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="overview-reference-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="overview-reference-2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="overview-reference-3"]').exists()).toBe(false);

    const toggle = wrapper.find('[data-testid="citation-cluster-toggle"]');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toBe("+3 条来源");
    expect(toggle.attributes("aria-expanded")).toBe("false");

    await toggle.trigger("click");
    expect(toggle.text()).toBe("收起");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-testid="overview-reference-4"]').exists()).toBe(true);

    await wrapper.find('[data-testid="overview-reference-4"]').trigger("click");
    expect(wrapper.emitted("select")?.[0]?.[0]).toEqual(sources[3]);
    wrapper.unmount();
  });

  it("TC-F1-05: splits CitationGroup outside <a> tags and preserves numeric table column alignment", async () => {
    const sources = makeSources(4);
    const content = [
      "详情参见 [年度财报摘要 [ev_00000001, ev_00000002, ev_00000003, ev_00000004]](https://example.com/report)。",
      "",
      "| 指标 | 数值 |",
      "| --- | --- |",
      "| 营业收入 | $400.0B [ev_00000001, ev_00000002, ev_00000003, ev_00000004] |",
      "| 净利润 | $100.0B [ev_00000001] |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content, sources },
    });
    await nextTick();
    await nextTick();

    const anchor = wrapper.find("a");
    expect(anchor.exists()).toBe(true);
    expect(anchor.find("button").exists()).toBe(false);
    expect(anchor.find("[data-citation-group]").exists()).toBe(false);
    expect(
      wrapper.findAll('[data-testid="citation-cluster-toggle"]').length,
    ).toBeGreaterThanOrEqual(2);

    const headers = wrapper.findAll("thead th");
    const firstRowCells = wrapper.findAll("tbody tr:first-child td");
    expect(headers[0]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headers[1]?.attributes("data-numeric-col")).toBe("true");
    expect(firstRowCells[1]?.attributes("data-numeric-col")).toBe("true");
    wrapper.unmount();
  });

  it("TC-F1-06: collapses 4 resolved citations while keeping trailing missing citation alert visible", async () => {
    const sources = makeSources(4);
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "数据核验 [ev_00000001][ev_00000002][ev_00000003][ev_00000004][ev_deadbeef]。",
        sources,
        missingCitations: ["ev_deadbeef"],
      },
    });
    await nextTick();

    const toggle = wrapper.find('[data-testid="citation-cluster-toggle"]');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toBe("+2 条来源");

    const missingAlert = wrapper.find('[data-testid="inline-missing-citation-ev_deadbeef"]');
    expect(missingAlert.exists()).toBe(true);
    expect(missingAlert.text()).toBe("[未核验引用: ev_deadbeef]");
    wrapper.unmount();
  });

  it("TC-F1-07: preserves source order for single-bracket mixed resolved and missing citations without false collapsing", async () => {
    const sources = makeSources(4);
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "混合引用 [ev_00000001, ev_00000002, ev_deadbeef, ev_00000003, ev_00000004]。",
        sources,
        missingCitations: ["ev_deadbeef"],
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="citation-cluster-toggle"]').exists()).toBe(false);
    const orderedNodes = wrapper.findAll(
      '[data-testid^="citation-badge-"], [data-testid^="inline-missing-citation-"]',
    );
    expect(orderedNodes.map((n) => n.attributes("data-testid"))).toEqual([
      "citation-badge-1",
      "citation-badge-2",
      "inline-missing-citation-ev_deadbeef",
      "citation-badge-3",
      "citation-badge-4",
    ]);
    wrapper.unmount();
  });

  it("TC-F1-08: deduplicates repeated citations across adjacent brackets before checking collapse threshold", async () => {
    const sources = makeSources(2);
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "重复引用 [ev_00000001][ev_00000002][ev_00000001][ev_00000002]。",
        sources,
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="citation-cluster-toggle"]').exists()).toBe(false);
    const badges = wrapper.findAll('[data-testid^="citation-badge-"]');
    expect(badges.map((b) => b.attributes("data-testid"))).toEqual([
      "citation-badge-1",
      "citation-badge-2",
    ]);
    wrapper.unmount();
  });

  it("TC-F1-09: never collapses streaming pending citations when final=false", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "流式输出 [ev_aaaa0001][ev_aaaa0002][ev_aaaa0003][ev_aaaa0004]",
        sources: [],
        final: false,
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="citation-cluster-toggle"]').exists()).toBe(false);
    for (const id of ["ev_aaaa0001", "ev_aaaa0002", "ev_aaaa0003", "ev_aaaa0004"]) {
      expect(wrapper.find(`[data-testid="streaming-pending-citation-${id}"]`).exists()).toBe(true);
    }
    wrapper.unmount();
  });
});
