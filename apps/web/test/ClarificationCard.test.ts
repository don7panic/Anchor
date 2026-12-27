// @vitest-environment happy-dom
import type { ClarificationAnswerRequest, ClarificationSet } from "@anchor/shared";
import { type VueWrapper, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import ClarificationCard from "../src/components/ClarificationCard.vue";

const mountedWrappers: VueWrapper[] = [];

afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
});

function makeSet(questions: ClarificationSet["questions"]): ClarificationSet {
  return {
    turnId: "turn_clarify_1",
    sessionId: "sess_clarify_1",
    questions,
    createdAt: "2026-12-26T05:00:00.000Z",
    expiresAt: "2026-12-26T05:30:00.000Z",
  };
}

describe("ClarificationCard (TC-A2)", () => {
  it("enables submit immediately when selecting a normal preset option", async () => {
    const submitted: ClarificationAnswerRequest[] = [];
    const wrapper = mount(ClarificationCard, {
      props: {
        clarification: {
          set: makeSet([
            {
              id: "ticker",
              prompt: "请选择研究标的",
              options: [
                { id: "aapl", label: "AAPL", custom: false },
                { id: "msft", label: "MSFT", custom: false },
              ],
              allowCustom: false,
            },
          ]),
          answers: [],
          status: "pending",
        },
        onSubmit: (payload: ClarificationAnswerRequest) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    const submitBtn = () =>
      wrapper.find('[data-testid="clarification-submit-btn"]').element as HTMLButtonElement;
    expect(submitBtn().disabled).toBe(true);

    await wrapper.find('[data-testid="clarification-option-ticker-aapl"]').trigger("click");
    await nextTick();
    expect(submitBtn().disabled).toBe(false);

    await wrapper.find('[data-testid="clarification-submit-btn"]').trigger("click");
    expect(submitted).toEqual([
      {
        answerToTurnId: "turn_clarify_1",
        questionId: "ticker",
        optionId: "aapl",
      },
    ]);
  });

  it("enables submit immediately when a small model mistakenly marks all preset options as custom: true", async () => {
    const submitted: ClarificationAnswerRequest[] = [];
    const wrapper = mount(ClarificationCard, {
      props: {
        clarification: {
          set: makeSet([
            {
              id: "ticker",
              prompt: "请选择需要深度分析的美股公司",
              options: [
                { id: "aapl", label: "AAPL", custom: true },
                { id: "msft", label: "MSFT", custom: true },
              ],
              allowCustom: false,
            },
          ]),
          answers: [],
          status: "pending",
        },
        onSubmit: (payload: ClarificationAnswerRequest) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    const submitBtn = () =>
      wrapper.find('[data-testid="clarification-submit-btn"]').element as HTMLButtonElement;
    expect(submitBtn().disabled).toBe(true);

    await wrapper.find('[data-testid="clarification-option-ticker-aapl"]').trigger("click");
    await nextTick();

    // Concrete preset choice should enable submit without requiring typed text
    expect(submitBtn().disabled).toBe(false);
    expect(wrapper.find('[data-testid="clarification-custom-hint-ticker"]').exists()).toBe(false);

    await wrapper.find('[data-testid="clarification-submit-btn"]').trigger("click");
    expect(submitted).toEqual([
      {
        answerToTurnId: "turn_clarify_1",
        questionId: "ticker",
        optionId: "aapl",
      },
    ]);
  });

  it("requires non-empty text and shows hint for a true catch-all Other/Custom option", async () => {
    const submitted: ClarificationAnswerRequest[] = [];
    const wrapper = mount(ClarificationCard, {
      props: {
        clarification: {
          set: makeSet([
            {
              id: "focus",
              prompt: "最关注的维度？",
              options: [
                { id: "valuation", label: "估值倍数", custom: false },
                { id: "other", label: "其他（请自定义说明）", custom: true },
              ],
              allowCustom: false,
            },
          ]),
          answers: [],
          status: "pending",
        },
        onSubmit: (payload: ClarificationAnswerRequest) => submitted.push(payload),
      },
    });
    mountedWrappers.push(wrapper);

    const submitBtn = () =>
      wrapper.find('[data-testid="clarification-submit-btn"]').element as HTMLButtonElement;

    await wrapper.find('[data-testid="clarification-option-focus-other"]').trigger("click");
    await nextTick();

    expect(submitBtn().disabled).toBe(true);
    expect(wrapper.find('[data-testid="clarification-custom-hint-focus"]').text()).toContain(
      "请输入您的具体说明后即可提交",
    );

    await wrapper.find('[data-testid="clarification-custom-input-focus"]').setValue("关注资本开支");
    await nextTick();
    expect(submitBtn().disabled).toBe(false);
    expect(wrapper.find('[data-testid="clarification-custom-hint-focus"]').exists()).toBe(false);

    await wrapper.find('[data-testid="clarification-submit-btn"]').trigger("click");
    expect(submitted).toEqual([
      {
        answerToTurnId: "turn_clarify_1",
        questionId: "focus",
        optionId: "other",
        customText: "关注资本开支",
      },
    ]);
  });
});
