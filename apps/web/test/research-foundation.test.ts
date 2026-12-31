// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import dayjs from "dayjs";
import { describe, expect, it } from "vitest";
import ResearchMarkdown from "../src/components/ResearchMarkdown.vue";
import {
  formatCompact,
  formatDateTime,
  formatDuration,
  formatFixed,
  formatNumber,
  formatPercent,
  formatPrice,
} from "../src/utils/format";
import { selectPriceWindow } from "../src/utils/price-history";

describe("AR-02 research foundation", () => {
  it("preserves zero, missing data, signs, calendar dates and local timestamps", () => {
    expect(formatNumber(0)).toBe("0");
    for (const value of [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ])
      expect(formatNumber(value)).toBe("—");
    expect(formatNumber(1234.567)).toBe("1,234.57");
    expect(formatCompact(-123456789)).toBe("-1.23亿");
    expect(formatPercent(0)).toBe("0.00%");
    expect(formatPercent(-0)).toBe("0.00%");
    expect(formatPercent(1.25)).toBe("+1.25%");
    expect(formatPercent(-1.25)).toBe("-1.25%");
    expect(formatPercent(-1)).toBe("-1.00%");
    expect(formatPercent(10, false)).toBe("10%");
    expect(formatFixed(1234.5)).toBe("1,234.50");
    expect(formatPrice(0, "USD")).toContain("USD");
    expect(formatPrice(228.9715, "USD")).toBe("USD 228.97");
    expect(formatPrice(0.004157, "USD")).toContain("0.0042");
    expect(formatPrice(0.00000123, "USD")).toContain("0.0000012");
    expect(formatPrice(5.1234, "HKD")).toContain("5.12");
    expect(formatDateTime("2024-02-29")).toBe("2024-02-29");
    expect(formatDateTime("2025-02-29")).toBe("—");
    expect(formatDateTime("2025-12-31T23:00:00Z")).toBe(
      dayjs("2025-12-31T23:00:00Z").format("YYYY-MM-DD HH:mm:ss"),
    );
    expect(formatDuration(0)).toBe("0 ms");
    expect(formatDuration(null)).toBe("—");
  });
  it("filters unique valid observations by calendar period and reports partial history", () => {
    const points = [
      { date: "2025-12-31", close: 103 },
      { date: "2025-10-01", close: 100 },
      { date: "2025-12-01", close: 0 },
      { date: "2025-12-01", close: 101 },
      { date: "2026-01-01", close: 105 },
      { date: "2025-11-31", close: 106 },
      { date: "2025-12-02", close: Number.NaN },
    ];
    expect(selectPriceWindow(points, "1M", "2025-12-31").points).toEqual([
      { date: "2025-12-01", close: 101 },
      { date: "2025-12-31", close: 103 },
    ]);
    expect(selectPriceWindow(points, "3M", "2025-12-31").partial).toBe(true);
    expect(selectPriceWindow(points, "1Y", "2025-12-31").partial).toBe(true);
    expect(selectPriceWindow([], "1M").points).toEqual([]);
  });
  it("keeps coverage uncertain without a verified trading calendar, including scattered omissions", () => {
    const end = "2025-12-31";
    const start = dayjs(end).subtract(1, "year");
    const daily = Array.from({ length: 366 }, (_, index) => start.add(index, "day"))
      .filter((date) => date.day() !== 0 && date.day() !== 6)
      .map((date) => ({ date: date.format("YYYY-MM-DD"), close: 100 }));
    for (const period of ["1M", "3M", "1Y"] as const) {
      expect(selectPriceWindow(daily, period, end).partial).toBe(true);
    }
    // Scattered missing trading days preserve the endpoints, density and short gaps.
    const sparse = daily.filter((_point, index) => index % 9 !== 4);
    expect(sparse.length).toBeLessThan(daily.length);
    expect(sparse[0]).toEqual(daily[0]);
    expect(sparse.at(-1)).toEqual(daily.at(-1));
    for (const period of ["1M", "3M", "1Y"] as const) {
      const selected = selectPriceWindow(sparse, period, end);
      expect(selected.points.length).toBeLessThan(
        selectPriceWindow(daily, period, end).points.length,
      );
      expect(selected.partial).toBe(true);
    }
    expect(
      selectPriceWindow(
        [
          { date: "2024-12-31", close: 1 },
          { date: end, close: 2 },
        ],
        "1Y",
        end,
      ).partial,
    ).toBe(true);
    const withGap = daily.filter((point) => point.date < "2025-06-10" || point.date > "2025-06-18");
    expect(selectPriceWindow(withGap, "1Y", end).partial).toBe(true);
    expect(
      selectPriceWindow(
        daily.filter((point) => point.date < "2025-12-20"),
        "1Y",
        end,
      ).partial,
    ).toBe(true);
  });
  it("renders GFM and scopes citations to each report, filters external destinations", async () => {
    const source = {
      n: 1,
      evidenceId: "ev_11111111",
      kind: "data" as const,
      title: "Source",
      source: "SEC",
      asOf: "2025-12-31",
      summary: "Evidence",
    };
    const content = [
      "## Heading",
      "| Price | Return |",
      "|---|---:|",
      "| [ev_11111111] | 12.5% |",
      "",
      "Literal numeric label [1] is not an evidence ID.",
      "",
      "- [x] Done",
      "",
      "~~old~~ **new**",
      "",
      "[safe](https://example.com) [local](/api/sessions) [email](mailto:a@example.com) [bad](javascript:alert(1))",
      "",
      "![bad](data:image/svg+xml;base64,AAAA)",
      "",
      "<script>alert(1)</script>",
      "",
      "\x60\x60\x60js",
      "const label = '[ev_11111111]'",
      "\x60\x60\x60",
    ].join("\n");
    const first = mount(ResearchMarkdown, { props: { content, sources: [source] } });
    const second = mount(ResearchMarkdown, {
      props: { content: "Text [ev_22222222]", sources: [{ ...source, evidenceId: "ev_22222222" }] },
    });
    try {
      expect(first.find("table").exists()).toBe(true);
      expect(first.find("del, s").exists()).toBe(true);
      expect(first.findAll('[data-testid="citation-badge-1"]')).toHaveLength(1);
      await first.get('[data-testid="citation-badge-1"]').trigger("click");
      expect(first.emitted("selectCitation")?.[0]).toEqual([source]);
      expect(second.get('[data-testid="citation-badge-1"]').attributes("data-evidence-id")).toBe(
        "ev_22222222",
      );
      expect(first.findAll("a[href]").map((link) => link.attributes("href"))).toEqual([
        "https://example.com/",
      ]);
      expect(first.find("script, iframe, img[src]").exists()).toBe(false);
      expect(first.find("pre").text()).toContain("[ev_11111111]");
    } finally {
      first.unmount();
      second.unmount();
    }
  });
  it("preserves safe HTML and link citations while rejecting executable markup", async () => {
    const source = {
      n: 1,
      evidenceId: "ev_11111111",
      kind: "data" as const,
      title: "Source",
      source: "SEC",
      asOf: "2025-12-31",
      summary: "Evidence",
    };
    const content = [
      '<p onclick="alert(1)">估值结论 [ev_11111111] <strong>正文</strong><script>hiddenPayload()</script></p>',
      "",
      '内联 <b style="position:fixed">保留 [ev_11111111]</b>。',
      "",
      "[报告 [ev_11111111]](https://example.com/report)",
      "",
      '<a href="https://example.com/html" onclick="alert(1)"><strong>HTML</strong> [ev_11111111]<script>hiddenAnchorPayload()</script></a>',
      "",
      '<a href="javascript:alert(1)" onmouseover="alert(1)">危险链接 [ev_11111111]</a>',
      "",
      "[outer [inner](javascript:alert(1))](https://example.com/nested)",
      "",
      "[outer [ev_11111111]](javascript:alert(1))",
      "",
      '<div><a href="data:text/html,bad">块级链接 [ev_11111111]</a><img src="x" onerror="alert(1)"><iframe src="https://example.com">hiddenFrame</iframe></div>',
      "",
      '~~~js" onmouseover="alert(1)',
      "<img src=x onerror=alert(1)> [ev_11111111]",
      "~~~",
    ].join("\n");
    const wrapper = mount(ResearchMarkdown, { props: { content, sources: [source] } });
    try {
      expect(wrapper.text()).toContain("估值结论 [1]");
      expect(wrapper.text()).toContain("正文");
      expect(wrapper.text()).toContain("危险链接 [1]");
      expect(wrapper.text()).not.toContain("hiddenPayload");
      expect(wrapper.text()).not.toContain("hiddenFrame");
      expect(wrapper.text()).not.toContain("hiddenAnchorPayload");
      expect(wrapper.findAll("a[href]").map((link) => link.attributes("href"))).toEqual([
        "https://example.com/report",
        "https://example.com/html",
        "https://example.com/nested",
      ]);
      expect(
        wrapper
          .find("script, iframe, img[src], [onclick], [onerror], [onmouseover], a a, a button")
          .exists(),
      ).toBe(false);
      expect(wrapper.find("pre").text()).toContain("<img src=x onerror=alert(1)> [ev_11111111]");
      expect(wrapper.findAll('[data-testid="citation-badge-1"]')).toHaveLength(7);
      for (const badge of wrapper.findAll('[data-testid="citation-badge-1"]'))
        await badge.trigger("click");
      expect(wrapper.emitted("selectCitation")).toEqual(Array.from({ length: 7 }, () => [source]));
    } finally {
      wrapper.unmount();
    }
  });
  it("preserves linked images, inline formatting and literal code with independent citations", async () => {
    const source = {
      n: 1,
      evidenceId: "ev_11111111",
      kind: "data" as const,
      title: "Source",
      source: "SEC",
      asOf: "2025-12-31",
      summary: "Evidence",
    };
    const content = [
      "[![Markdown chart](https://example.com/chart.png) [ev_11111111]](https://example.com/markdown)",
      "[**bold** *italic* ~~old~~ \x60[ev_11111111]\x60](https://example.com/formatted)",
      "[**before [ev_11111111] after**](https://example.com/citation)",
      '<a href="https://example.com/html" onclick="alert(1)"><strong>HTML [ev_11111111]</strong> <img src="https://example.com/figure.png" alt="HTML chart" onerror="alert(1)"><code>[ev_11111111]</code></a>',
      '<div><a href="https://example.com/block"><em>Block</em> <img src="https://example.com/block.png" alt="Block chart"><code>[ev_11111111]</code> [ev_11111111]</a></div>',
      "Standalone \x60[ev_11111111]\x60",
    ].join("\n\n");
    const wrapper = mount(ResearchMarkdown, { props: { content, sources: [source] } });
    try {
      for (const [link, image, alt] of [
        ["markdown", "chart.png", "Markdown chart"],
        ["html", "figure.png", "HTML chart"],
        ["block", "block.png", "Block chart"],
      ]) {
        const img = wrapper.get(`a[href="https://example.com/${link}"] img`);
        expect(img.attributes("src")).toBe(`https://example.com/${image}`);
        expect(img.attributes("alt")).toBe(alt);
      }
      const formatted = wrapper.get('a[href="https://example.com/formatted"]');
      expect(formatted.get("strong").text()).toBe("bold");
      expect(formatted.get("em").text()).toBe("italic");
      expect(formatted.get("s").text()).toBe("old");
      expect(formatted.get("code").text()).toBe("[ev_11111111]");
      expect(wrapper.findAll("code").map((node) => node.text())).toEqual([
        "[ev_11111111]",
        "[ev_11111111]",
        "[ev_11111111]",
        "[ev_11111111]",
      ]);
      expect(
        wrapper.findAll('a[href="https://example.com/citation"] strong').map((node) => node.text()),
      ).toEqual(["before", "after"]);
      expect(wrapper.find("a button, a a, code button, [onclick], [onerror]").exists()).toBe(false);
      const badges = wrapper.findAll('[data-testid="citation-badge-1"]');
      expect(badges).toHaveLength(4);
      for (const badge of badges) await badge.trigger("click");
      expect(wrapper.emitted("selectCitation")).toEqual(Array.from({ length: 4 }, () => [source]));
    } finally {
      wrapper.unmount();
    }
  });
});
