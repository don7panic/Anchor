// @vitest-environment happy-dom
import type { CitationSource } from "@anchor/shared";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";
import ResearchMarkdown from "../src/components/ResearchMarkdown.vue";

function makeSource(n = 1, evidenceId = "ev_a1b2c3d4"): CitationSource {
  return {
    n,
    evidenceId,
    kind: "data",
    title: "Official Filing",
    source: "sec:edgar",
    asOf: "2026-12-20T09:00:00Z",
    summary: "Verified filing summary",
  };
}

describe("ResearchMarkdown bracketed bare URL rendering", () => {
  it("TC-BU-01: renders a single bracketed bare HTTPS URL as a compact external source pill", async () => {
    const url = "https://www.anthropic.com/news/anthropic-prices-initial-public-offering";
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: `Anthropic 宣布 IPO [${url}]。`,
      },
    });
    await nextTick();

    const pills = wrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(1);

    const pill = pills[0];
    expect(pill?.element.tagName).toBe("A");
    expect(pill?.attributes("href")).toBe(url);
    expect(pill?.attributes("target")).toBe("_blank");
    expect(pill?.attributes("rel")).toBe("noopener noreferrer");
    expect(pill?.attributes("title")).toBe(url);
    expect(pill?.attributes("aria-label")).toBe("打开外部来源 anthropic.com");
    expect(pill?.classes()).toContain("research-source-pill");
    expect(pill?.text()).toBe("anthropic.com");
    expect(wrapper.text()).not.toContain("[");
    expect(wrapper.text()).not.toContain("]");
    wrapper.unmount();
  });

  it("TC-BU-02: supports HTTP, subdomains, query, hash, parentheses, and inner spaces", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "查看 [ http://finance.yahoo.com/quote/AAPL?p=AAPL&t=1#summary ] 与 [https://en.wikipedia.org/wiki/Anthropic_(company)]。",
      },
    });
    await nextTick();

    const pills = wrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(2);

    expect(pills[0]?.text()).toBe("finance.yahoo.com");
    expect(pills[0]?.attributes("href")).toBe(
      "http://finance.yahoo.com/quote/AAPL?p=AAPL&t=1#summary",
    );
    expect(pills[1]?.text()).toBe("en.wikipedia.org");
    expect(pills[1]?.attributes("href")).toBe("https://en.wikipedia.org/wiki/Anthropic_(company)");
    wrapper.unmount();
  });

  it("TC-BU-03: converts multiple adjacent and inline bracketed URLs independently without nesting", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "参考 [https://www.anthropic.com/news/a][https://openai.com/blog/b] 以及 [https://sec.gov/edgar]。",
      },
    });
    await nextTick();

    const pills = wrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(3);
    expect(pills.map((p) => p.text())).toEqual(["anthropic.com", "openai.com", "sec.gov"]);
    for (const pill of pills) {
      expect(pill.find("a").exists()).toBe(false);
    }
    wrapper.unmount();
  });

  it("TC-BU-04: strips stray spaces around pills before CJK punctuation while keeping mid-sentence spacing", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "估值提升 [https://www.anthropic.com/news/ipo] 。下一句 [https://sec.gov/filing] ，以及句中 [https://openai.com/blog] 并继续。",
      },
    });
    await nextTick();

    const text = wrapper.text();
    expect(text).not.toContain(" 。");
    expect(text).not.toContain(" ，");
    expect(text).toContain("估值提升anthropic.com。");
    expect(text).toContain("下一句sec.gov，");
    expect(text).toContain("句中 openai.com 并继续。");
    wrapper.unmount();
  });

  it("TC-BU-05: rejects dangerous schemes and malformed URLs safely", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "危险 [javascript:alert(1)] [data:text/html,<script>alert(1)</script>] [vbscript:msgbox(1)] 畸形 [https://] [http://:invalid]",
      },
    });
    await nextTick();

    expect(wrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    expect(wrapper.find("script").exists()).toBe(false);
    for (const link of wrapper.findAll("a")) {
      expect(link.attributes("href") ?? "").toMatch(/^https?:\/\//i);
    }
    expect(wrapper.text()).toContain("[https://]");
    expect(wrapper.text()).toContain("[http://:invalid]");
    wrapper.unmount();
  });

  it("TC-BU-06: preserves fenced code blocks and single/double backtick inline code spans", async () => {
    const content = [
      "```markdown",
      "[https://www.anthropic.com/fenced-backtick]",
      "```",
      "",
      "~~~text",
      "[https://www.anthropic.com/fenced-tilde]",
      "~~~",
      "",
      "单反引号 `[https://www.anthropic.com/a]` 与双反引号 ``[https://www.anthropic.com/b]``。",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content },
    });
    await nextTick();

    expect(wrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    const codeText = wrapper
      .findAll("pre, code")
      .map((el) => el.text())
      .join("\n");
    expect(codeText).toContain("[https://www.anthropic.com/fenced-backtick]");
    expect(codeText).toContain("[https://www.anthropic.com/fenced-tilde]");
    expect(codeText).toContain("[https://www.anthropic.com/a]");
    expect(codeText).toContain("[https://www.anthropic.com/b]");
    wrapper.unmount();
  });

  it("TC-BU-07: leaves existing citations, standard links, and images intact", async () => {
    const source = makeSource(1, "ev_a1b2c3d4");
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content:
          "证据 [ev_a1b2c3d4] 与 [官方文档](https://example.com/doc) 及 [https://example.com/same](https://example.com/target) 与 ![图表](https://example.com/chart.png) 和 [https://www.anthropic.com/news/ipo]。",
        sources: [source],
      },
    });
    await nextTick();

    expect(wrapper.find('[data-testid="citation-badge-1"]').exists()).toBe(true);

    const img = wrapper.find("img");
    expect(img.exists()).toBe(true);
    expect(img.attributes("src")).toBe("https://example.com/chart.png");

    const pills = wrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(1);
    expect(pills[0]?.attributes("href")).toBe("https://www.anthropic.com/news/ipo");

    const docLink = wrapper.find('a[href="https://example.com/doc"]');
    expect(docLink.exists()).toBe(true);
    expect(docLink.classes()).not.toContain("research-source-pill");

    const sameLink = wrapper.find('a[href="https://example.com/target"]');
    expect(sameLink.exists()).toBe(true);
    expect(sameLink.classes()).not.toContain("research-source-pill");
    wrapper.unmount();
  });

  it("TC-BU-08: keeps numeric table alignment and handles streaming unclosed brackets", async () => {
    const tableWrapper = mount(ResearchMarkdown, {
      props: {
        content: [
          "| 指标 | 数值 |",
          "| --- | --- |",
          "| 估值 | $380B [https://www.anthropic.com/news/ipo] |",
        ].join("\n"),
      },
    });
    await nextTick();
    await nextTick();

    expect(tableWrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(1);
    expect(tableWrapper.findAll("thead th")[1]?.attributes("data-numeric-col")).toBe("true");
    expect(tableWrapper.findAll("tbody tr td")[1]?.attributes("data-numeric-col")).toBe("true");
    tableWrapper.unmount();

    const streamWrapper = mount(ResearchMarkdown, {
      props: {
        content: "进展 [https://www.anthropic.com/news",
        final: false,
      },
    });
    await nextTick();
    expect(streamWrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);

    await streamWrapper.setProps({
      content: "进展 [https://www.anthropic.com/news]",
    });
    await nextTick();
    const pills = streamWrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(1);
    expect(pills[0]?.text()).toBe("anthropic.com");
    streamWrapper.unmount();
  });

  it("TC-BU-09: blocks spoofed sentinel titles from rendering as source pills", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: '[anthropic.com](https://evil.com "__anchor_bracketed_url__")',
      },
    });
    await nextTick();

    expect(wrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    const link = wrapper.find('a[href="https://evil.com/"], a[href="https://evil.com"]');
    expect(link.exists()).toBe(true);
    expect(link.classes()).not.toContain("research-source-pill");
    wrapper.unmount();
  });

  it("TC-BU-10: preserves reference links and collapsed reference links", async () => {
    const content = [
      "参见 [https://example.com/a][ref] 与 [https://example.com/a][]。",
      "",
      "[ref]: https://target.example.com",
      "[https://example.com/a]: https://collapsed.example.com",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content },
    });
    await nextTick();

    expect(wrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    const hrefs = wrapper.findAll("a").map((a) => a.attributes("href"));
    expect(hrefs).toContain("https://target.example.com/");
    expect(hrefs).toContain("https://collapsed.example.com/");
    wrapper.unmount();
  });

  it("TC-BU-11: preserves double-backtick inline code containing an embedded single backtick", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "示例 ``foo ` [https://example.com/a]`` 结束。",
      },
    });
    await nextTick();

    expect(wrapper.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    expect(wrapper.find("code").text()).toBe("foo ` [https://example.com/a]");
    wrapper.unmount();
  });

  it("TC-BU-12: does not swallow trailing English period after closing bracket", async () => {
    const wrapper = mount(ResearchMarkdown, {
      props: {
        content: "See the announcement [https://example.com/a].",
      },
    });
    await nextTick();

    const pills = wrapper.findAll('[data-testid="bracketed-source-link"]');
    expect(pills).toHaveLength(1);
    expect(pills[0]?.attributes("href")).toBe("https://example.com/a");
    expect(wrapper.text()).toContain("example.com.");
    wrapper.unmount();
  });

  it("TC-BU-13: excludes pipe character so malformed table cell URLs do not break columns", async () => {
    const content = [
      "| 项目 | 说明 | 备注 |",
      "| --- | --- | --- |",
      "| 异常 | [https://example.com/a | 备注 |",
      "| 估值 | [https://example.com/b] | 正常 |",
    ].join("\n");

    const wrapper = mount(ResearchMarkdown, {
      props: { content },
    });
    await nextTick();

    const rows = wrapper.findAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.findAll("td")).toHaveLength(3);
    expect(rows[1]?.findAll("td")).toHaveLength(3);
    expect(rows[0]?.findAll('[data-testid="bracketed-source-link"]')).toHaveLength(0);
    const pills = rows[1]?.findAll('[data-testid="bracketed-source-link"]') ?? [];
    expect(pills).toHaveLength(1);
    expect(pills[0]?.attributes("href")).toBe("https://example.com/b");
    wrapper.unmount();
  });
});
