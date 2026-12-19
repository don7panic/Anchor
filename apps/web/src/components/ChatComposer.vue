<script setup lang="ts">
import SkillSlashPopover from "@/components/SkillSlashPopover.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import type { ResearchMode, SkillSummary } from "@anchor/shared";
import { Cpu, ListChecks, Send, Slash, Sparkles, Square, X, Zap } from "lucide-vue-next";
import { computed, ref } from "vue";

export interface EngineOption {
  id: string;
  label: string;
  available: boolean;
}

export interface ChatComposerSubmitPayload {
  prompt: string;
  mode: ResearchMode;
  agentId: string;
  skillId: string | null;
  ticker?: string;
}

interface Props {
  modelValue?: string;
  skillId?: string | null;
  mode?: ResearchMode;
  agentId?: string;
  ticker?: string;
  skills?: readonly SkillSummary[];
  agentOptions?: readonly EngineOption[];
  isRunning?: boolean;
  submitting?: boolean;
  disabled?: boolean;
  showTickerInput?: boolean;
  placeholder?: string;
  error?: string | null;
  popoverPlacement?: "top" | "bottom";
  submitLabel?: string;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: "",
  skillId: null,
  mode: "auto",
  agentId: "agy",
  ticker: "",
  skills: () => [],
  agentOptions: () => [
    { id: "agy", label: "Antigravity", available: true },
    { id: "codex", label: "Codex", available: true },
  ],
  isRunning: false,
  submitting: false,
  disabled: false,
  showTickerInput: false,
  placeholder: "输入研究问题，或键入 / 呼出 16 个金融研究技能（Enter 发送，Shift+Enter 换行）",
  error: null,
  popoverPlacement: "top",
  submitLabel: "发送",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:skillId": [value: string | null];
  "update:mode": [value: ResearchMode];
  "update:agentId": [value: string];
  "update:ticker": [value: string];
  submit: [payload: ChatComposerSubmitPayload];
  cancel: [];
}>();

const BUILTIN_SKILL_IDS = [
  "company-snapshot",
  "earnings-preview",
  "earnings-review",
  "filing-review",
  "full-analysis",
  "dcf-valuation",
  "relative-valuation",
  "scenario-analysis",
  "macro-outlook",
  "market-brief",
  "performance-comparison",
  "sector-review",
  "technical-analysis",
  "portfolio-review",
  "risk-assessment",
  "thesis-review",
] as const;

const LEGACY_SKILL_LABELS: Record<string, string> = {
  "equity-full-analysis": "深度基本面与估值",
};

interface SlashPopoverExposed {
  moveSelection: (delta: number) => void;
  selectActive: () => boolean;
}

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const popoverRef = ref<SlashPopoverExposed | null>(null);

const slashOpen = ref(false);
const slashQuery = ref("");
const slashRange = ref<{ start: number; end: number } | null>(null);
const localError = ref<string | null>(null);

const selectSkillOptions = computed(() => {
  const fromProps = props.skills.map((skill) => ({
    id: skill.id,
    label: skill.name,
  }));
  const base =
    fromProps.length > 0
      ? fromProps
      : BUILTIN_SKILL_IDS.map((id) => ({
          id,
          label: id,
        }));
  const seen = new Set(base.map((item) => item.id));
  if (!seen.has("equity-full-analysis")) {
    base.push({ id: "equity-full-analysis", label: "深度基本面与估值" });
  }
  return base;
});

const activeSkillSummary = computed(() => {
  if (!props.skillId) {
    return null;
  }
  const matched = props.skills.find((item) => item.id === props.skillId);
  if (matched) {
    return matched;
  }
  return {
    id: props.skillId,
    name: LEGACY_SKILL_LABELS[props.skillId] ?? props.skillId,
  };
});

const displayedError = computed(() => props.error ?? localError.value);

const canSubmit = computed(
  () =>
    !props.isRunning && !props.submitting && !props.disabled && props.modelValue.trim().length > 0,
);

function formatEngineLabel(opt: EngineOption): string {
  const lower = opt.label.toLowerCase();
  const baseName =
    opt.id === "agy" && lower === "agy"
      ? "Antigravity"
      : opt.id === "codex" && lower === "codex"
        ? "Codex"
        : opt.label;
  return `${baseName}${opt.available ? "" : " (未就绪)"}`;
}

function detectSlashToken(text: string, cursorPos: number): void {
  const beforeCursor = text.slice(0, cursorPos);
  const match = /(?:^|\s)\/([a-zA-Z0-9-]*)$/.exec(beforeCursor);
  if (match) {
    const leadingOffset = match[0].startsWith("/") ? 0 : 1;
    slashOpen.value = true;
    slashQuery.value = match[1] ?? "";
    slashRange.value = {
      start: match.index + leadingOffset,
      end: cursorPos,
    };
    return;
  }
  slashOpen.value = false;
  slashQuery.value = "";
  slashRange.value = null;
}

function handleTextareaInput(event: Event): void {
  const el = event.target as HTMLTextAreaElement;
  const nextValue = el.value;
  localError.value = null;
  emit("update:modelValue", nextValue);
  const cursor = typeof el.selectionStart === "number" ? el.selectionStart : nextValue.length;
  detectSlashToken(nextValue, cursor);
}

function handleSkillSelect(skill: SkillSummary): void {
  emit("update:skillId", skill.id);
  if (slashRange.value !== null) {
    const { start, end } = slashRange.value;
    const before = props.modelValue.slice(0, start);
    const after = props.modelValue.slice(end);
    const joined = `${before}${after}`.replace(/^\s+/, "");
    emit("update:modelValue", joined);
  }
  slashOpen.value = false;
  slashQuery.value = "";
  slashRange.value = null;
  localError.value = null;
  textareaRef.value?.focus();
}

function toggleSlashTrigger(): void {
  if (slashOpen.value) {
    closeSlashPopover();
    return;
  }
  slashQuery.value = "";
  slashRange.value = null;
  slashOpen.value = true;
  textareaRef.value?.focus();
}

function closeSlashPopover(): void {
  slashOpen.value = false;
  slashQuery.value = "";
  slashRange.value = null;
}

function clearSelectedSkill(): void {
  emit("update:skillId", null);
  textareaRef.value?.focus();
}

function handleHiddenSkillChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit("update:skillId", value.length > 0 ? value : null);
}

function handleAgentChange(event: Event): void {
  emit("update:agentId", (event.target as HTMLSelectElement).value);
}

function handleTickerInput(event: Event): void {
  emit("update:ticker", (event.target as HTMLInputElement).value);
}

function handleKeydown(event: KeyboardEvent): void {
  if (slashOpen.value) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      popoverRef.value?.moveSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      popoverRef.value?.moveSelection(-1);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      popoverRef.value?.selectActive();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSlashPopover();
      return;
    }
  }

  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    handleSubmit();
  }
}

function handleSubmit(): void {
  localError.value = null;
  if (props.isRunning || props.submitting || props.disabled) {
    return;
  }
  const trimmedPrompt = props.modelValue.trim();
  if (!trimmedPrompt) {
    localError.value = "请输入研究问题。";
    return;
  }

  const trimmedTicker = props.ticker.trim().toUpperCase();
  emit("submit", {
    prompt: trimmedPrompt,
    mode: props.mode,
    agentId: props.agentId,
    skillId: props.skillId ?? null,
    ...(trimmedTicker.length > 0 ? { ticker: trimmedTicker } : {}),
  });
}

function focus(): void {
  textareaRef.value?.focus();
}

defineExpose({
  focus,
});
</script>

<template>
  <div class="relative w-full">
    <div
      :class="
        popoverPlacement === 'bottom'
          ? 'absolute left-0 right-0 top-full z-30 mt-2'
          : 'absolute bottom-full left-0 right-0 z-30 mb-2'
      "
    >
      <SkillSlashPopover
        ref="popoverRef"
        :open="slashOpen"
        :skills="skills"
        :query="slashQuery"
        @select="handleSkillSelect"
        @close="closeSlashPopover"
      />
    </div>

    <form
      data-testid="new-research-form"
      class="rounded-2xl border bg-card shadow-sm transition-all focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-ring/20"
      @submit.prevent="handleSubmit"
    >
      <Alert
        v-if="displayedError"
        variant="destructive"
        data-testid="research-form-error"
        :description="displayedError"
        class="m-3 mb-0 rounded-xl"
      />

      <div
        v-if="activeSkillSummary"
        class="flex flex-wrap items-center gap-2 px-4 pt-3"
      >
        <Badge
          variant="secondary"
          data-testid="selected-skill-chip"
          class="gap-1.5 rounded-lg border border-primary/20 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
        >
          <Sparkles class="h-3 w-3" />
          <code class="font-mono text-[11px]">/{{ activeSkillSummary.id }}</code>
          <span v-if="activeSkillSummary.name !== activeSkillSummary.id" class="text-foreground/80">
            · {{ activeSkillSummary.name }}
          </span>
          <button
            type="button"
            data-testid="clear-skill-btn"
            aria-label="移除研究技能"
            class="ml-0.5 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-primary/15 hover:text-foreground"
            @click="clearSelectedSkill"
          >
            <X class="h-3 w-3" />
          </button>
        </Badge>
      </div>

      <textarea
        ref="textareaRef"
        :value="modelValue"
        data-testid="research-prompt-input"
        aria-label="研究问题"
        rows="3"
        :disabled="disabled"
        :placeholder="placeholder"
        class="w-full resize-none rounded-t-2xl border-0 bg-transparent px-4 pb-2.5 pt-3.5 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
        @input="handleTextareaInput"
        @keydown="handleKeydown"
      />

      <select
        :value="skillId ?? ''"
        data-testid="research-skill-select"
        aria-label="研究深度"
        tabindex="-1"
        class="sr-only"
        @change="handleHiddenSkillChange"
      >
        <option value="">自由提问</option>
        <option v-for="opt in selectSkillOptions" :key="opt.id" :value="opt.id">
          {{ opt.label }}
        </option>
      </select>

      <div
        class="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t bg-muted/20 px-3 py-2"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="skill-slash-trigger"
            class="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
            @click="toggleSlashTrigger"
          >
            <Slash class="h-3 w-3" />
            <span>研究模板</span>
          </Button>

          <div
            data-testid="mode-toggle-group"
            role="group"
            aria-label="研究执行模式"
            class="inline-flex items-center rounded-lg border bg-background p-0.5"
          >
            <button
              type="button"
              data-testid="mode-toggle-auto"
              :aria-pressed="mode === 'auto'"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors"
              :class="
                mode === 'auto'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="emit('update:mode', 'auto')"
            >
              <Zap class="h-3 w-3" />
              <span>自动分析</span>
            </button>
            <button
              type="button"
              data-testid="mode-toggle-plan"
              :aria-pressed="mode === 'plan'"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors"
              :class="
                mode === 'plan'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="emit('update:mode', 'plan')"
            >
              <ListChecks class="h-3 w-3" />
              <span>先出计划</span>
            </button>
          </div>

          <div class="inline-flex items-center gap-1 rounded-lg border bg-background px-2">
            <Cpu class="h-3 w-3 text-muted-foreground" />
            <select
              :value="agentId"
              data-testid="research-agent-select"
              aria-label="AI 引擎"
              class="h-7 bg-transparent text-[11px] font-medium text-foreground focus:outline-none"
              @change="handleAgentChange"
            >
              <option v-for="opt in agentOptions" :key="opt.id" :value="opt.id">
                {{ formatEngineLabel(opt) }}
              </option>
            </select>
          </div>

          <input
            v-if="showTickerInput"
            :value="ticker"
            data-testid="research-ticker-input"
            aria-label="标的代号（可选）"
            type="text"
            placeholder="标的 (如 AAPL)"
            class="h-7 w-24 rounded-lg border border-input bg-background px-2 text-[11px] uppercase placeholder:normal-case placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:w-28"
            @input="handleTickerInput"
          />
        </div>

        <div class="flex items-center gap-1.5">
          <Button
            v-if="isRunning"
            type="button"
            size="sm"
            variant="destructive"
            data-testid="cancel-session-btn"
            class="h-7 gap-1 rounded-lg px-2.5 text-xs"
            @click="emit('cancel')"
          >
            <Square class="h-3 w-3" />
            <span>停止分析</span>
          </Button>

          <Button
            type="submit"
            size="sm"
            data-testid="start-research-btn"
            :disabled="isRunning || submitting || disabled || !canSubmit"
            class="h-7 gap-1 rounded-lg px-3 text-xs"
          >
            <Send class="h-3 w-3" />
            <span>{{ submitting ? "正在启动..." : submitLabel }}</span>
          </Button>
        </div>
      </div>
    </form>
  </div>
</template>
