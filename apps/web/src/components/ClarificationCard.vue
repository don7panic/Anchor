<script setup lang="ts">
import Button from "@/components/ui/Button.vue";
import type { TurnClarificationState } from "@/composables/useBridgeClient";
import { sanitizeDisplayText } from "@/utils/export-report";
import type {
  ClarificationAnswer,
  ClarificationAnswerItem,
  ClarificationAnswerRequest,
  ClarificationQuestion,
} from "@anchor/shared";
import { CheckCircle2, HelpCircle, Loader2, Send } from "lucide-vue-next";
import { computed, nextTick, reactive, watch } from "vue";

type ClarificationOption = ClarificationQuestion["options"][number];

const CUSTOM_PLACEHOLDER_LABEL_RE = /其他|自定义|手动|other|custom/i;

interface Props {
  clarification: TurnClarificationState;
  submitting?: boolean;
  error?: string | null;
}

const props = withDefaults(defineProps<Props>(), {
  submitting: false,
  error: null,
});

const emit = defineEmits<{
  submit: [payload: ClarificationAnswerRequest];
}>();

const selectedOptions = reactive<Record<string, string>>({});
const customTexts = reactive<Record<string, string>>({});
const customInputRefs = new Map<string, HTMLInputElement>();

function setCustomInputRef(questionId: string, el: unknown): void {
  if (el instanceof HTMLInputElement) {
    customInputRefs.set(questionId, el);
  } else {
    customInputRefs.delete(questionId);
  }
}

watch(
  () => props.clarification.set.turnId,
  () => {
    for (const key of Object.keys(selectedOptions)) {
      delete selectedOptions[key];
    }
    for (const key of Object.keys(customTexts)) {
      delete customTexts[key];
    }
  },
);

function selectOption(questionId: string, optionId: string): void {
  if (props.submitting || props.clarification.status !== "pending") {
    return;
  }
  selectedOptions[questionId] = optionId;
  const question = props.clarification.set.questions.find((item) => item.id === questionId);
  const opt = question?.options.find((item) => item.id === optionId);
  if (question && requiresCustomText(question, opt)) {
    void nextTick(() => {
      customInputRefs.get(questionId)?.focus();
    });
  }
}

function updateCustomText(questionId: string, value: string): void {
  customTexts[questionId] = value;
}

function selectedOptionFor(question: ClarificationQuestion): ClarificationOption | undefined {
  const optId = selectedOptions[question.id];
  if (!optId) return undefined;
  return question.options.find((opt) => opt.id === optId);
}

function requiresCustomText(
  question: ClarificationQuestion,
  opt: ClarificationOption | undefined,
): boolean {
  if (opt?.custom !== true) {
    return false;
  }
  const hasNonCustomOption = question.options.some((item) => !item.custom);
  return hasNonCustomOption && CUSTOM_PLACEHOLDER_LABEL_RE.test(opt.label);
}

function showCustomInput(question: ClarificationQuestion): boolean {
  return question.allowCustom === true || selectedOptionFor(question)?.custom === true;
}

function needsCustomTextHint(question: ClarificationQuestion): boolean {
  const opt = selectedOptionFor(question);
  return requiresCustomText(question, opt) && (customTexts[question.id] ?? "").trim().length === 0;
}

function isQuestionAnswered(question: ClarificationQuestion): boolean {
  const opt = selectedOptionFor(question);
  const trimmedCustom = (customTexts[question.id] ?? "").trim();
  if (requiresCustomText(question, opt)) {
    return trimmedCustom.length > 0;
  }
  if (opt !== undefined) {
    return true;
  }
  return question.allowCustom === true && trimmedCustom.length > 0;
}

const canSubmit = computed(
  () =>
    !props.submitting &&
    props.clarification.status === "pending" &&
    props.clarification.set.questions.length > 0 &&
    props.clarification.set.questions.every((q) => isQuestionAnswered(q)),
);

function handleSubmit(): void {
  if (!canSubmit.value) {
    return;
  }
  const questions = props.clarification.set.questions;
  const items: ClarificationAnswerItem[] = questions.map((q) => {
    const opt = selectedOptionFor(q);
    const trimmedCustom = (customTexts[q.id] ?? "").trim();
    const allowCustomText = q.allowCustom === true || opt?.custom === true;
    return {
      questionId: q.id,
      ...(opt !== undefined ? { optionId: opt.id } : {}),
      ...(allowCustomText && trimmedCustom.length > 0 ? { customText: trimmedCustom } : {}),
    };
  });

  if (items.length === 1 && items[0]) {
    const first = items[0];
    const single: ClarificationAnswer = {
      answerToTurnId: props.clarification.set.turnId,
      questionId: first.questionId,
      ...(first.optionId !== undefined ? { optionId: first.optionId } : {}),
      ...(first.customText !== undefined ? { customText: first.customText } : {}),
    };
    emit("submit", single);
    return;
  }

  emit("submit", {
    answerToTurnId: props.clarification.set.turnId,
    answers: items,
  });
}

function answerDisplayFor(question: ClarificationQuestion): string {
  const answer = props.clarification.answers.find((item) => item.questionId === question.id);
  if (!answer) {
    return "已提交";
  }
  const parts: string[] = [];
  if (answer.optionId) {
    const opt = question.options.find((item) => item.id === answer.optionId);
    parts.push(sanitizeDisplayText(opt?.label ?? answer.optionId));
  }
  if (answer.customText) {
    parts.push(sanitizeDisplayText(answer.customText));
  }
  return parts.join(" · ") || "已提交";
}
</script>

<template>
  <section
    data-testid="clarification-card"
    :data-status="clarification.status"
    class="rounded-2xl border transition-colors"
    :class="
      clarification.status === 'pending'
        ? 'border-primary/35 bg-primary/[0.03] px-5 py-4 shadow-[0_1px_3px_rgba(0,0,0,0.03)]'
        : 'border-border/70 bg-muted/20 px-4 py-3'
    "
  >
    <template v-if="clarification.status === 'pending'">
      <div class="mb-3.5 flex items-start gap-2.5">
        <div
          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
        >
          <HelpCircle class="h-3.5 w-3.5" />
        </div>
        <div class="min-w-0 space-y-0.5">
          <h3 class="text-sm font-semibold text-foreground">请补充研究澄清信息</h3>
          <p class="text-xs text-muted-foreground">
            完成以下选择后，系统将按您的口径继续深度研究。
          </p>
        </div>
      </div>

      <div class="space-y-4">
        <div
          v-for="(question, qIdx) in clarification.set.questions"
          :key="question.id"
          :data-testid="`clarification-question-${question.id}`"
          class="space-y-2 rounded-xl border border-border/60 bg-card/80 p-3.5"
        >
          <p class="text-xs font-medium leading-relaxed text-foreground">
            <span class="mr-1.5 font-mono text-primary">{{ qIdx + 1 }}.</span>
            <span>{{ sanitizeDisplayText(question.prompt) }}</span>
          </p>

          <div class="flex flex-wrap gap-2">
            <button
              v-for="opt in question.options"
              :key="opt.id"
              type="button"
              :data-testid="`clarification-option-${question.id}-${opt.id}`"
              :aria-pressed="selectedOptions[question.id] === opt.id"
              :disabled="submitting"
              class="rounded-lg border px-3 py-1.5 text-left text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              :class="
                selectedOptions[question.id] === opt.id
                  ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                  : 'border-border/80 bg-background text-foreground/85 hover:border-primary/50 hover:bg-muted/40'
              "
              @click="selectOption(question.id, opt.id)"
            >
              {{ sanitizeDisplayText(opt.label) }}
            </button>
          </div>

          <div v-if="showCustomInput(question)" class="pt-1">
            <input
              :ref="(el) => setCustomInputRef(question.id, el)"
              type="text"
              :data-testid="`clarification-custom-input-${question.id}`"
              :value="customTexts[question.id] ?? ''"
              :disabled="submitting"
              maxlength="1000"
              placeholder="可输入自定义补充说明…"
              class="h-8 w-full rounded-lg border border-border/80 bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              @input="updateCustomText(question.id, ($event.target as HTMLInputElement).value)"
            />
            <p
              v-if="needsCustomTextHint(question)"
              :data-testid="`clarification-custom-hint-${question.id}`"
              class="mt-1 text-[11px] text-amber-700 dark:text-amber-400"
            >
              请输入您的具体说明后即可提交
            </p>
          </div>
        </div>
      </div>

      <p
        v-if="error"
        data-testid="clarification-error"
        role="alert"
        class="mt-3 text-xs text-destructive"
      >
        {{ sanitizeDisplayText(error) }}
      </p>

      <div class="mt-4 flex items-center justify-end gap-2">
        <Button
          size="sm"
          data-testid="clarification-submit-btn"
          :disabled="!canSubmit"
          class="gap-1.5 shadow-sm"
          @click="handleSubmit"
        >
          <Loader2 v-if="submitting" class="h-3.5 w-3.5 animate-spin" />
          <Send v-else class="h-3.5 w-3.5" />
          <span>{{ submitting ? "正在提交并继续研究…" : "提交并继续研究" }}</span>
        </Button>
      </div>
    </template>

    <template v-else>
      <div
        data-testid="clarification-answered-summary"
        class="space-y-2 text-xs"
      >
        <div class="flex items-center gap-1.5 font-medium text-foreground/90">
          <CheckCircle2 class="h-3.5 w-3.5 shrink-0 text-primary" />
          <span>已补充澄清</span>
        </div>
        <ul class="space-y-1 pl-5 text-muted-foreground">
          <li
            v-for="question in clarification.set.questions"
            :key="question.id"
            class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
          >
            <span class="text-foreground/80">{{ sanitizeDisplayText(question.prompt) }}：</span>
            <span class="font-medium text-foreground">{{ answerDisplayFor(question) }}</span>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>
