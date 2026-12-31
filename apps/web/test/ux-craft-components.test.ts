// @vitest-environment happy-dom
import type { CitationSource } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import ResearchMarkdown from "../src/components/ResearchMarkdown.vue";
import SettingsPage from "../src/components/SettingsPage.vue";

async function flushRender(): Promise<void> {
  await nextTick();
  await nextTick();
}

describe("ResearchMarkdown numeric table column detection & SettingsPage mobile tab scrollbar", () => {
  const mountedWrappers: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount();
    }
    document.body.innerHTML = "";
  });

  it("TC-MD-01: auto-marks pure numeric columns with data-numeric-col='true' while skipping text columns", async () => {
    const markdown = [
      "| 指标名 | 数值 | 涨跌幅 | 备注 |",
      "| --- | --- | --- | --- |",
      "| 股价 | 325.00 | +12.34% | 高于均线 |",
      "| 市值 | $1,234.50 | -1.00% | 行业领先 |",
      "| 目标价 | — | +5.20% | 一致预期 |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content: markdown },
    });
    mountedWrappers.push(wrapper);
    await flushRender();

    const headerCells = wrapper.findAll("table thead th");
    expect(headerCells).toHaveLength(4);
    expect(headerCells[0]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headerCells[1]?.attributes("data-numeric-col")).toBe("true");
    expect(headerCells[2]?.attributes("data-numeric-col")).toBe("true");
    expect(headerCells[3]?.attributes("data-numeric-col")).toBeUndefined();

    const bodyRows = wrapper.findAll("table tbody tr");
    expect(bodyRows).toHaveLength(3);
    for (const row of bodyRows) {
      const cells = row.findAll("td");
      expect(cells[0]?.attributes("data-numeric-col")).toBeUndefined();
      expect(cells[1]?.attributes("data-numeric-col")).toBe("true");
      expect(cells[2]?.attributes("data-numeric-col")).toBe("true");
      expect(cells[3]?.attributes("data-numeric-col")).toBeUndefined();
    }
  });

  it("TC-MD-02: does not mark columns containing only placeholders as numeric", async () => {
    const markdown = [
      "| 指标名 | 历史值 | 现值 |",
      "| --- | --- | --- |",
      "| 毛利率 | — | 45.2% |",
      "| 净利率 | — | 22.8% |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content: markdown },
    });
    mountedWrappers.push(wrapper);
    await flushRender();

    const headerCells = wrapper.findAll("table thead th");
    expect(headerCells[0]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headerCells[1]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headerCells[2]?.attributes("data-numeric-col")).toBe("true");

    for (const row of wrapper.findAll("table tbody tr")) {
      const cells = row.findAll("td");
      expect(cells[1]?.attributes("data-numeric-col")).toBeUndefined();
      expect(cells[2]?.attributes("data-numeric-col")).toBe("true");
    }
  });

  it("TC-MD-03: strips rendered citation badges before classifying numeric cells", async () => {
    const sources: CitationSource[] = [
      {
        n: 1,
        evidenceId: "ev_11111111",
        source: "yahoo:quote",
        title: "Yahoo Quote",
        asOf: "2026-12-22T10:00:00Z",
        kind: "data",
      },
    ];
    const markdown = [
      "| 指标名 | 最新值 |",
      "| --- | --- |",
      "| 收盘价 | 325.00 [ev_11111111] |",
      "| 日涨跌 | +4.50% |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content: markdown, sources },
    });
    mountedWrappers.push(wrapper);
    await flushRender();

    expect(wrapper.find('[data-testid="citation-badge-1"]').exists()).toBe(true);
    const headerCells = wrapper.findAll("table thead th");
    expect(headerCells[0]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headerCells[1]?.attributes("data-numeric-col")).toBe("true");

    for (const row of wrapper.findAll("table tbody tr")) {
      const cells = row.findAll("td");
      expect(cells[1]?.attributes("data-numeric-col")).toBe("true");
    }
  });

  it("TC-MD-04: preserves explicit center alignment (:---:) without overriding with data-numeric-col", async () => {
    const markdown = [
      "| 指标名 | 居中数值 | 自动数值 |",
      "| --- | :---: | --- |",
      "| PE | 25.4x | 120.50 |",
      "| PB | 4.2x | 98.10 |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content: markdown },
    });
    mountedWrappers.push(wrapper);
    await flushRender();

    const headerCells = wrapper.findAll("table thead th");
    expect(headerCells[1]?.attributes("data-numeric-col")).toBeUndefined();
    expect(headerCells[2]?.attributes("data-numeric-col")).toBe("true");

    for (const row of wrapper.findAll("table tbody tr")) {
      const cells = row.findAll("td");
      expect(cells[1]?.attributes("data-numeric-col")).toBeUndefined();
      expect(cells[2]?.attributes("data-numeric-col")).toBe("true");
    }
  });

  it("TC-MD-05: clears stale data-numeric-col attributes when table content changes from numeric to text", async () => {
    const numericMarkdown = [
      "| 指标名 | 结果 |",
      "| --- | --- |",
      "| 估值 | 325.00 |",
      "| 增速 | +12.50% |",
    ].join("\n");
    const textMarkdown = [
      "| 指标名 | 结果 |",
      "| --- | --- |",
      "| 估值 | 合理偏低 |",
      "| 增速 | 稳健扩张 |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content: numericMarkdown },
    });
    mountedWrappers.push(wrapper);
    await flushRender();

    expect(wrapper.findAll("table thead th")[1]?.attributes("data-numeric-col")).toBe("true");
    expect(
      wrapper.findAll("table tbody tr")[0]?.findAll("td")[1]?.attributes("data-numeric-col"),
    ).toBe("true");

    await wrapper.setProps({ content: textMarkdown });
    await flushRender();

    expect(wrapper.findAll("table thead th")[1]?.attributes("data-numeric-col")).toBeUndefined();
    for (const row of wrapper.findAll("table tbody tr")) {
      expect(row.findAll("td")[1]?.attributes("data-numeric-col")).toBeUndefined();
    }
  });

  it("TC-SET-01: hides mobile tab scrollbar on SettingsPage navigation", () => {
    const wrapper = mount(SettingsPage, {
      props: {
        activeTab: "acp",
        preflight: null,
        datasources: null,
      },
    });
    mountedWrappers.push(wrapper);

    const nav = wrapper.get('nav[aria-label="设置分组"]');
    expect(nav.classes()).toContain("no-scrollbar");
  });
});
