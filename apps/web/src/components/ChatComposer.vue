<script setup lang="ts">
import SkillSlashPopover from "@/components/SkillSlashPopover.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import { Input } from "@/components/ui/input";
import { matchSymbolAliases } from "@/utils/symbol-aliases";
import type { ResearchMode, SkillSummary } from "@anchor/shared";
import { ArrowUp, ChevronDown, Hash, Sparkles, Square, X } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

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
  plainLanguage?: boolean;
}

interface Props {
  modelValue?: string;
  skillId?: string | null;
  mode?: ResearchMode;
  agentId?: string;
  previewAgentId?: string | undefined;
  configLabel?: string | undefined;
  ticker?: string;
  skills?: readonly SkillSummary[];
  agentOptions?: readonly EngineOption[];
  isRunning?: boolean;
  submitting?: boolean;
  cancelling?: boolean;
  disabled?: boolean;
  submitDisabled?: boolean;
  enginePreparing?: boolean;
  showTickerInput?: boolean;
  compact?: boolean;
  placeholder?: string;
  mobilePlaceholder?: string;
  error?: string | null;
  popoverPlacement?: "top" | "bottom";
  submitLabel?: string;
  plainLanguage?: boolean | undefined;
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
  cancelling: false,
  disabled: false,
  submitDisabled: false,
  enginePreparing: false,
  showTickerInput: false,
  compact: false,
  placeholder: "输入研究问题，或键入 / 选择金融研究模板（Enter 发送，Shift+Enter 换行）",
  error: null,
  popoverPlacement: "top",
  submitLabel: "发送",
  plainLanguage: undefined,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:skillId": [value: string | null];
  "update:mode": [value: ResearchMode];
  "update:agentId": [value: string];
  "update:previewAgentId": [value: string];
  "update:ticker": [value: string];
  "update:plainLanguage": [value: boolean];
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

const SKILL_LABELS: Record<string, string> = {
  "company-snapshot": "公司速览",
  "earnings-preview": "财报前瞻",
  "earnings-review": "财报复盘",
  "filing-review": "监管文件分析",
  "full-analysis": "全面研究",
  "dcf-valuation": "DCF 估值",
  "relative-valuation": "相对估值",
  "scenario-analysis": "情景分析",
  "macro-outlook": "宏观展望",
  "market-brief": "市场简报",
  "performance-comparison": "表现对比",
  "sector-review": "行业研究",
  "technical-analysis": "技术分析",
  "portfolio-review": "组合分析",
  "risk-assessment": "风险评估",
  "thesis-review": "投资逻辑复核",
  "equity-full-analysis": "深度基本面与估值",
};

interface SlashPopoverExposed {
  moveSelection: (delta: number) => void;
  selectActive: () => boolean;
}

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const popoverRef = ref<SlashPopoverExposed | null>(null);
const settingsContainerRef = ref<HTMLElement | null>(null);
const settingsOpen = ref(false);
const isMultiline = ref(false);
const isNarrowViewport = ref(false);
let narrowMediaQuery: MediaQueryList | null = null;
function handleViewportChange(event: MediaQueryListEvent): void {
  isNarrowViewport.value = event.matches;
}
const MAX_TEXTAREA_HEIGHT_PX = 180;
const SINGLE_LINE_HEIGHT_THRESHOLD_PX = 44;

function handleOutsidePointerDown(event: PointerEvent): void {
  if (!settingsOpen.value) return;
  const target = event.target as Node | null;
  if (settingsContainerRef.value && target && !settingsContainerRef.value.contains(target)) {
    settingsOpen.value = false;
  }
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && settingsOpen.value) {
    settingsOpen.value = false;
  }
}

function syncTextareaHeight(): void {
  const el = textareaRef.value;
  if (!el) {
    return;
  }
  const value = el.value;
  if (!props.compact || !value) {
    isMultiline.value = false;
  }
  if (!value) {
    el.style.height = "";
    el.style.overflowY = "hidden";
    return;
  }
  if (props.compact && value.includes("\n")) {
    isMultiline.value = true;
  }
  el.style.height = "auto";
  const scrollHeight = el.scrollHeight;
  if (scrollHeight <= 0) {
    el.style.height = "";
    el.style.overflowY = "hidden";
    return;
  }
  if (props.compact && !isMultiline.value && scrollHeight > SINGLE_LINE_HEIGHT_THRESHOLD_PX) {
    isMultiline.value = true;
  }
  const minHeight = props.compact ? (isMultiline.value ? 48 : 32) : 48;
  const nextHeight = Math.min(Math.max(scrollHeight, minHeight), MAX_TEXTAREA_HEIGHT_PX);
  el.style.height = `${nextHeight}px`;
  el.style.overflowY = scrollHeight > MAX_TEXTAREA_HEIGHT_PX ? "auto" : "hidden";
}

onMounted(() => {
  syncTextareaHeight();
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    narrowMediaQuery = window.matchMedia("(max-width: 639px)");
    isNarrowViewport.value = narrowMediaQuery.matches;
    narrowMediaQuery.addEventListener?.("change", handleViewportChange);
  }
  document.addEventListener("pointerdown", handleOutsidePointerDown);
  window.addEventListener("keydown", handleWindowKeydown);
});

onBeforeUnmount(() => {
  narrowMediaQuery?.removeEventListener?.("change", handleViewportChange);
  narrowMediaQuery = null;
  document.removeEventListener("pointerdown", handleOutsidePointerDown);
  window.removeEventListener("keydown", handleWindowKeydown);
});

watch(
  [() => props.modelValue, () => props.compact],
  () => {
    syncTextareaHeight();
  },
  { flush: "post" },
);

const slashOpen = ref(false);
const slashQuery = ref("");
const slashRange = ref<{ start: number; end: number } | null>(null);
const localError = ref<string | null>(null);
const localPlainLanguage = ref(false);
const plainLanguageMode = computed(() =>
  props.plainLanguage !== undefined ? props.plainLanguage : localPlainLanguage.value,
);
function togglePlainLanguage(): void {
  const next = !plainLanguageMode.value;
  if (props.plainLanguage === undefined) {
    localPlainLanguage.value = next;
  }
  emit("update:plainLanguage", next);
}
const tickerFocused = ref(false);
const tickerSuggestions = computed(() =>
  props.showTickerInput && tickerFocused.value && props.ticker.trim().length > 0
    ? matchSymbolAliases(props.ticker, 6)
    : [],
);
function selectTickerSuggestion(symbol: string): void {
  emit("update:ticker", symbol);
  tickerFocused.value = false;
  textareaRef.value?.focus();
}

const selectSkillOptions = computed(() => {
  const fromProps = props.skills.map((skill) => ({
    id: skill.id,
    label: SKILL_LABELS[skill.id] ?? skill.name,
  }));
  const base =
    fromProps.length > 0
      ? fromProps
      : BUILTIN_SKILL_IDS.map((id) => ({
          id,
          label: SKILL_LABELS[id] ?? id,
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
  const zhLabel = SKILL_LABELS[props.skillId] ?? matched?.name ?? props.skillId;
  return {
    id: props.skillId,
    name: zhLabel,
  };
});

const displayedError = computed(() => props.error ?? localError.value);

const isCompactPill = computed(
  () =>
    props.compact &&
    !isNarrowViewport.value &&
    !isMultiline.value &&
    !activeSkillSummary.value &&
    props.mode !== "plan" &&
    !displayedError.value,
);

const isOnlySlashTrigger = computed(() => {
  const trimmed = props.modelValue.trim();
  return trimmed === "/" || (slashOpen.value && /^\/[^\s/]*$/.test(trimmed));
});

const hasEffectivePrompt = computed(() => {
  const trimmed = props.modelValue.trim();
  if (trimmed.length > 0 && !isOnlySlashTrigger.value) {
    return true;
  }
  return Boolean(props.skillId && props.ticker.trim().length > 0);
});

const effectivePlaceholder = computed(() => {
  if (activeSkillSummary.value) {
    const tickerHint = props.ticker.trim().toUpperCase();
    if (tickerHint) {
      return `已选「${activeSkillSummary.value.name} · ${tickerHint}」，可直接开始研究或补充重点问题`;
    }
    return `已选「${activeSkillSummary.value.name}」，请输入标的或补充研究要求`;
  }
  if (props.compact && isNarrowViewport.value) {
    return props.mobilePlaceholder ?? "继续追问，或输入 /";
  }
  return props.placeholder;
});

const canSubmit = computed(
  () =>
    !props.isRunning &&
    !props.submitting &&
    !props.disabled &&
    !props.submitDisabled &&
    hasEffectivePrompt.value,
);
const displayConfigSummary = computed(() => {
  if (props.enginePreparing) return "引擎准备中…";
  const label = props.configLabel ?? props.agentId;
  return label;
});

function formatEngineShortName(opt: EngineOption): string {
  const lower = opt.label.toLowerCase();
  return opt.id === "agy" && lower === "agy"
    ? "Antigravity"
    : opt.id === "codex" && lower === "codex"
      ? "Codex"
      : opt.label;
}

const activeEngineOption = computed(
  () => props.agentOptions.find((opt) => opt.id === props.agentId) ?? props.agentOptions[0] ?? null,
);

const effectivePreviewAgentId = computed(() => props.previewAgentId ?? props.agentId);

watch(settingsOpen, (open) => {
  if (!open && props.previewAgentId !== undefined && props.previewAgentId !== props.agentId) {
    emit("update:previewAgentId", props.agentId);
  }
});

function selectEngine(id: string): void {
  if (props.previewAgentId !== undefined) {
    emit("update:previewAgentId", id);
    return;
  }
  emit("update:agentId", id);
}

function detectSlashToken(text: string, cursorPos: number): void {
  const beforeCursor = text.slice(0, cursorPos);
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(beforeCursor);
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
  syncTextareaHeight();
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

function handleKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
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
  if (props.isRunning || props.submitting || props.disabled || props.submitDisabled) {
    return;
  }
  const trimmedTicker = props.ticker.trim().toUpperCase();
  let trimmedPrompt = props.modelValue.trim();
  if (isOnlySlashTrigger.value) {
    trimmedPrompt = "";
  }
  if (!trimmedPrompt) {
    if (activeSkillSummary.value && trimmedTicker.length > 0) {
      trimmedPrompt = `请按「${activeSkillSummary.value.name}」对 ${trimmedTicker} 进行研究分析。`;
    } else {
      localError.value = activeSkillSummary.value
        ? "请输入标的代号或补充研究问题。"
        : "请输入研究问题。";
      return;
    }
  }

  emit("submit", {
    prompt: trimmedPrompt,
    mode: props.mode,
    agentId: props.agentId,
    skillId: props.skillId ?? null,
    ...(trimmedTicker.length > 0 ? { ticker: trimmedTicker } : {}),
    ...(plainLanguageMode.value ? { plainLanguage: true } : {}),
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
  <div class="relative w-full" :class="settingsOpen || slashOpen || tickerFocused ? 'z-30' : 'z-10'">
    <div
      :class="
        popoverPlacement === 'bottom'
          ? 'absolute left-0 right-0 top-full z-50 mt-2'
          : 'absolute bottom-full left-0 right-0 z-50 mb-2'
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
      class="border border-border/75 bg-card/95 shadow-[var(--shadow-mercury-card)] backdrop-blur-xl transition-[border-radius,box-shadow,border-color] duration-200 focus-within:border-primary/40 focus-within:shadow-[var(--shadow-mercury-card-hover)] focus-within:ring-4 focus-within:ring-primary/10"
      :class="isCompactPill ? 'min-h-[52px] rounded-full' : 'rounded-[24px]'"
      @submit.prevent="handleSubmit"
    >
      <Alert
        v-if="displayedError"
        variant="destructive"
        data-testid="research-form-error"
        :description="displayedError"
        class="mx-4 mt-3 rounded-2xl"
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
        class="flex"
        :class="
          isCompactPill
            ? 'min-h-[52px] items-center gap-1 px-2 py-2 sm:gap-1.5 sm:px-2.5'
            : 'flex-col'
        "
      >
        <textarea
          ref="textareaRef"
          :value="modelValue"
          data-testid="research-prompt-input"
          aria-label="研究问题"
          :rows="compact ? 1 : 2"
          :disabled="disabled"
          :placeholder="effectivePlaceholder"
          class="max-h-[180px] resize-none overflow-y-auto border-0 bg-transparent text-[15px] text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
          :class="
            isCompactPill
              ? 'order-2 h-9 min-h-[36px] min-w-0 flex-1 overflow-hidden whitespace-nowrap px-1.5 py-1.5 leading-6 placeholder:truncate'
              : compact
                ? 'order-1 min-h-[36px] w-full px-4 pt-2.5 pb-1 leading-6'
                : 'order-1 min-h-[48px] w-full px-4 pt-2.5 pb-1 leading-relaxed'
          "
          @input="handleTextareaInput"
          @keydown="handleKeydown"
        />

        <div
          data-testid="composer-toolbar"
          :class="
            isCompactPill
              ? 'contents'
              : 'order-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-2.5 pb-2 pt-1'
          "
        >
          <div
            data-testid="composer-toolbar-left"
            :class="
              isCompactPill
                ? 'contents'
                : 'flex min-w-0 flex-wrap items-center gap-1.5'
            "
          >
            <button
              type="button"
              data-testid="skill-slash-trigger"
              title="选择研究模板 (/)"
              aria-label="选择研究模板 (/)"
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full font-mono text-xs font-semibold transition-colors"
              :class="[
                isCompactPill ? 'order-1' : '',
                slashOpen
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              ]"
              @click="toggleSlashTrigger"
            >
              <span aria-hidden="true">/</span>
            </button>

            <div
              v-if="!isCompactPill"
              data-testid="mode-toggle-group"
              role="group"
              aria-label="研究执行模式"
              class="inline-flex shrink-0 items-center rounded-full bg-muted/75 p-0.5 text-[11px]"
            >
              <button
                type="button"
                data-testid="mode-toggle-auto"
                title="直接研究：自动采集数据并生成完整报告"
                :aria-pressed="mode === 'auto'"
                class="rounded-full px-2.5 py-0.5 font-medium transition-all transition-mercury-fast"
                :class="
                  mode === 'auto'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                "
                @click="emit('update:mode', 'auto')"
              >
                直接
              </button>
              <button
                type="button"
                data-testid="mode-toggle-plan"
                title="先出计划：先生成研究框架，确认后再执行"
                :aria-pressed="mode === 'plan'"
                class="rounded-full px-2.5 py-0.5 font-medium transition-all transition-mercury-fast"
                :class="
                  mode === 'plan'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                "
                @click="emit('update:mode', 'plan')"
              >
                先出计划
              </button>
            </div>

            <Badge
              v-if="!isCompactPill && activeSkillSummary"
              variant="secondary"
              data-testid="selected-skill-chip"
              class="h-7 shrink-0 gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0 text-xs font-medium text-primary"
            >
              <Sparkles class="h-3 w-3 shrink-0" />
              <span class="max-w-[120px] truncate font-medium text-foreground">{{ activeSkillSummary.name }}</span>
              <code class="font-mono text-[10px] text-primary/80">/{{ activeSkillSummary.id }}</code>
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

            <button
              type="button"
              data-testid="plain-language-toggle"
              :aria-pressed="plainLanguageMode"
              title="开启后用通俗大白话解释专业术语与结论，适合新手阅读"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border text-[11px] font-medium transition-colors"
              :class="[
                isCompactPill ? 'order-3 px-2' : 'px-2.5',
                plainLanguageMode
                  ? 'border-primary/35 bg-primary/10 text-primary'
                  : 'border-border/60 bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              ]"
              @click="togglePlainLanguage"
            >
              <span>大白话</span>
            </button>

            <div
              v-if="showTickerInput"
              class="relative shrink-0"
              :class="isCompactPill ? 'order-3' : ''"
            >
              <div class="flex h-7 items-center rounded-full bg-muted/45 px-2.5 transition-colors hover:bg-muted/70 focus-within:bg-muted/70 focus-within:ring-2 focus-within:ring-primary/15">
                <Hash class="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <Input
                  :model-value="ticker"
                  data-testid="research-ticker-input"
                  aria-label="标的代号（可选）"
                  type="text"
                  placeholder="标的"
                  class="h-5 w-16 border-0 bg-transparent p-0 text-xs shadow-none placeholder:text-muted-foreground focus-visible:ring-0 sm:w-20"
                  @focus="tickerFocused = true"
                  @blur="tickerFocused = false"
                  @update:model-value="emit('update:ticker', String($event))"
                />
              </div>
              <div
                v-if="tickerSuggestions.length"
                data-testid="ticker-autocomplete-list"
                role="listbox"
                aria-label="标的联想建议"
                class="absolute bottom-full left-0 z-50 mb-1.5 max-h-[min(260px,38vh)] w-56 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border/80 bg-popover p-1.5 shadow-xl ring-1 ring-border/80 transition-mercury sm:w-64"
              >
                <button
                  v-for="item in tickerSuggestions"
                  :key="item.symbol"
                  type="button"
                  role="option"
                  :data-testid="'ticker-suggestion-' + item.symbol"
                  class="flex w-full min-w-0 items-center justify-between gap-3 overflow-hidden rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent"
                  @mousedown.prevent="selectTickerSuggestion(item.symbol)"
                >
                  <div class="flex min-w-0 flex-1 items-baseline gap-2">
                    <span class="shrink-0 font-mono font-semibold text-foreground">{{ item.symbol }}</span>
                    <span v-if="item.name" class="min-w-0 flex-1 truncate text-muted-foreground">{{ item.name }}</span>
                  </div>
                  <span v-if="item.exchange" class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{{ item.exchange }}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            class="ml-auto flex min-w-0 shrink-0 items-center gap-1 sm:gap-1.5"
            :class="isCompactPill ? 'order-4' : ''"
          >
          <div
            ref="settingsContainerRef"
            class="relative min-w-0"
            data-testid="advanced-research-settings"
          >
            <button
              type="button"
              class="flex h-8 max-w-full items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs font-medium transition-colors"
              :class="
                settingsOpen
                  ? 'bg-muted/80 text-foreground'
                  : 'bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'
              "
              :title="'当前配置：' + displayConfigSummary"
              :aria-expanded="settingsOpen"
              @click="settingsOpen = !settingsOpen"
            >
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :class="
                  enginePreparing
                    ? 'animate-pulse bg-primary'
                    : activeEngineOption?.available === false
                      ? 'bg-amber-500'
                      : 'bg-primary'
                "
              />
              <span
                class="min-w-0 truncate"
                :class="isCompactPill ? 'max-w-[110px] sm:max-w-[175px] md:max-w-[210px]' : 'max-w-[160px] sm:max-w-[220px]'"
              >{{ displayConfigSummary }}</span>
              <ChevronDown
                class="h-3.5 w-3.5 shrink-0 opacity-70 transition-transform"
                :class="settingsOpen ? 'rotate-180' : ''"
              />
            </button>

            <div
              v-show="settingsOpen"
              class="absolute right-0 z-50 max-h-[min(420px,62vh)] w-[min(332px,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl border border-border bg-popover p-3.5 text-popover-foreground shadow-xl ring-1 ring-border/80 transition-mercury"
              :class="popoverPlacement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'"
            >
              <div v-if="isCompactPill" class="space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-medium text-muted-foreground">执行模式</span>
                  <span class="text-[11px] text-muted-foreground">
                    {{ mode === "plan" ? "先审批方案再执行" : "直接采集分析并出报告" }}
                  </span>
                </div>
                <div
                  data-testid="mode-toggle-group"
                  role="group"
                  aria-label="研究执行模式"
                  class="grid grid-cols-2 gap-1 rounded-xl border border-border/60 bg-muted/35 p-0.5"
                >
                  <button
                    type="button"
                    data-testid="mode-toggle-auto"
                    title="直接研究：自动采集数据并生成完整报告"
                    :aria-pressed="mode === 'auto'"
                    class="flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-all"
                    :class="
                      mode === 'auto'
                        ? 'bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-border/70'
                        : 'text-muted-foreground hover:text-foreground'
                    "
                    @click="emit('update:mode', 'auto')"
                  >
                    <span class="text-xs font-medium leading-tight">直接研究</span>
                    <span class="text-[11px] leading-tight text-muted-foreground">自动分析出报告</span>
                  </button>
                  <button
                    type="button"
                    data-testid="mode-toggle-plan"
                    title="先出计划：先生成研究框架，确认后再执行"
                    :aria-pressed="mode === 'plan'"
                    class="flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-all"
                    :class="
                      mode === 'plan'
                        ? 'bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-border/70'
                        : 'text-muted-foreground hover:text-foreground'
                    "
                    @click="emit('update:mode', 'plan')"
                  >
                    <span class="text-xs font-medium leading-tight">先出计划</span>
                    <span class="text-[11px] leading-tight text-muted-foreground">先定框架再执行</span>
                  </button>
                </div>
              </div>

              <div class="space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-medium text-muted-foreground">AI 引擎</span>
                  <span
                    data-testid="research-agent-select"
                    aria-label="AI 引擎"
                    tabindex="0"
                    class="text-[10px] font-medium text-muted-foreground outline-none"
                    @keydown.arrow-down.prevent="settingsOpen = true"
                  >
                    {{ activeEngineOption ? formatEngineShortName(activeEngineOption) : agentId }}
                  </span>
                </div>
                <div
                  role="listbox"
                  aria-label="选择 AI 引擎"
                  class="grid gap-1 rounded-xl border border-border/60 bg-muted/35 p-0.5"
                  :style="{ gridTemplateColumns: `repeat(${Math.max(agentOptions.length, 1)}, minmax(0, 1fr))` }"
                >
                  <button
                    v-for="opt in agentOptions"
                    :key="opt.id"
                    type="button"
                    role="option"
                    :aria-selected="opt.id === effectivePreviewAgentId"
                    :data-testid="'engine-tab-' + opt.id"
                    class="flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-all"
                    :class="
                      opt.id === effectivePreviewAgentId
                        ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-border/70'
                        : 'text-muted-foreground hover:text-foreground'
                    "
                    @click="selectEngine(opt.id)"
                    @keydown.enter.prevent="selectEngine(opt.id)"
                  >
                    <span
                      class="h-1.5 w-1.5 shrink-0 rounded-full"
                      :class="opt.available ? 'bg-primary' : 'bg-amber-500'"
                    />
                    <span class="truncate">{{ formatEngineShortName(opt) }}</span>
                    <span
                      v-if="previewAgentId !== undefined && opt.id === agentId && previewAgentId !== agentId"
                      class="shrink-0 rounded bg-primary/10 px-1 py-0 text-[9px] font-medium text-primary"
                    >
                      当前
                    </span>
                  </button>
                </div>
              </div>

              <slot name="engine-config" />
            </div>
          </div>

          <Button
            v-if="isRunning"
            type="button"
            size="sm"
            variant="destructive"
            data-testid="cancel-session-btn"
            :aria-label="cancelling ? '正在停止' : '停止'"
            :disabled="cancelling"
            class="h-8 shrink-0 gap-1.5 whitespace-nowrap rounded-full text-xs"
            :class="compact ? 'w-8 px-0' : 'px-3'"
            @click="emit('cancel')"
          >
            <Square class="h-3.5 w-3.5 shrink-0" />
            <span :class="compact ? 'sr-only' : ''">{{ cancelling ? "正在停止..." : "停止" }}</span>
          </Button>

          <button
            type="submit"
            data-testid="start-research-btn"
            :aria-label="submitting ? '正在启动' : submitLabel"
            :disabled="isRunning || submitting || disabled || submitDisabled || !canSubmit"
            class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-xs font-medium transition-all"
            :class="[
              compact ? 'w-8 px-0' : 'px-3.5',
              canSubmit
                ? 'bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 active:scale-[0.98]'
                : 'cursor-not-allowed bg-muted text-muted-foreground',
            ]"
          >
            <span v-if="!compact">{{ submitting ? "正在启动..." : submitLabel }}</span>
            <ArrowUp class="h-4 w-4 shrink-0" />
          </button>
          </div>
        </div>
      </div>
    </form>
  </div>
</template>
