// @vitest-environment happy-dom
import { type VueWrapper, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import MetricTooltip from "../src/components/MetricTooltip.vue";

const mountedWrappers: VueWrapper[] = [];

afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("MetricTooltip (TC-A3)", () => {
  it("renders tooltip into document.body via Teleport on mouseenter", async () => {
    const wrapper = mount(MetricTooltip, {
      props: { label: "市值" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).toBeNull();

    await wrapper.find("span").trigger("mouseenter");
    await nextTick();

    const tooltip = document.body.querySelector('[data-testid="metric-tooltip-content"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain("总市值 (Market Cap)");
    expect(tooltip?.getAttribute("data-pinned")).toBe("false");
  });

  it("pins tooltip on click immediately after mouseenter instead of closing it", async () => {
    vi.useFakeTimers();
    const wrapper = mount(MetricTooltip, {
      props: { label: "市值" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    await wrapper.find("span").trigger("mouseenter");
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).not.toBeNull();

    // Immediate click after hover must pin, not toggle closed
    await wrapper.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();

    const tooltip = document.body.querySelector('[data-testid="metric-tooltip-content"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.getAttribute("data-pinned")).toBe("true");

    // Mouseleave after pinning must keep tooltip open
    await wrapper.find("span").trigger("mouseleave");
    vi.advanceTimersByTime(200);
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).not.toBeNull();

    // Second click closes it
    await wrapper.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).toBeNull();
  });

  it("closes pinned tooltip on Escape key and on outside pointerdown", async () => {
    const wrapper = mount(MetricTooltip, {
      props: { label: "市盈率 (TTM)" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapper);

    await wrapper.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).toBeNull();

    // Re-open and close via outside pointerdown
    await wrapper.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).not.toBeNull();

    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('[data-testid="metric-tooltip-content"]')).toBeNull();
  });

  it("keeps at most one MetricTooltip open at a time", async () => {
    const wrapperA = mount(MetricTooltip, {
      props: { label: "市值" },
      attachTo: document.body,
    });
    const wrapperB = mount(MetricTooltip, {
      props: { label: "市盈率 (TTM)" },
      attachTo: document.body,
    });
    mountedWrappers.push(wrapperA, wrapperB);

    await wrapperA.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();
    expect(document.body.querySelectorAll('[data-testid="metric-tooltip-content"]')).toHaveLength(
      1,
    );
    expect(document.body.textContent).toContain("总市值 (Market Cap)");

    await wrapperB.find('[data-testid="metric-tooltip-trigger"]').trigger("click");
    await nextTick();
    const openTooltips = document.body.querySelectorAll('[data-testid="metric-tooltip-content"]');
    expect(openTooltips).toHaveLength(1);
    expect(openTooltips[0]?.textContent).toContain("滚动市盈率 (Trailing P/E)");
  });
});
