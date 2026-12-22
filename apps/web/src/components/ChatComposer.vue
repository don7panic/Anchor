<script setup lang="ts">
import SkillSlashPopover from "@/components/SkillSlashPopover.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { matchSymbolAliases } from "@/utils/symbol-aliases";
import type { ResearchMode, SkillSummary } from "@anchor/shared";
import {
  ArrowUp,
  Cpu,
  Hash,
  ListChecks,
  Slash,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
  Zap,
} from "lucide-vue-next";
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

const slashOpen = ref(false);
const slashQuery = ref("");
const slashRange = ref<{ start: number; end: number } | null>(null);
const localError = ref<string | null>(null);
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
  if (matched) {
    return matched;
  }
  return {
    id: props.skillId,
    name: SKILL_LABELS[props.skillId] ?? props.skillId,
  };
});

const displayedError = computed(() => props.error ?? localError.value);

const canSubmit = computed(
  () =>
    !props.isRunning &&
    !props.submitting &&
    !props.disabled &&
    !props.submitDisabled &&
    props.modelValue.trim().length > 0,
);
const displayConfigSummary = computed(() => {
  if (props.enginePreparing) return "引擎准备中…";
  const label = props.configLabel ?? props.agentId;
  return label;
});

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
      class="rounded-2xl border border-border/80 bg-card shadow-[0_2px_16px_-6px_rgba(0,0,0,0.08)] transition-all focus-within:border-primary/50 focus-within:shadow-[0_4px_20px_-6px_rgba(17,116,109,0.16)] focus-within:ring-2 focus-within:ring-primary/15"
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
          class="gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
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
        :rows="compact ? 1 : popoverPlacement === 'top' ? 2 : 3"
        :disabled="disabled"
        :placeholder="placeholder"
        class="w-full resize-none rounded-t-2xl border-0 bg-transparent px-4 pt-3.5 text-[15px] leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
        :class="compact ? 'min-h-11 pb-1.5 sm:min-h-12' : 'min-h-[88px] pb-2'"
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
        class="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <div
            data-testid="mode-toggle-group"
            role="group"
            aria-label="研究执行模式"
            class="inline-flex h-8 items-center rounded-full border border-border/70 bg-muted/60 p-0.5"
          >
            <button
              type="button"
              data-testid="mode-toggle-auto"
              :aria-pressed="mode === 'auto'"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-all"
              :class="
                mode === 'auto'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="emit('update:mode', 'auto')"
            >
              <Zap class="h-3 w-3" :class="mode === 'auto' ? 'text-primary' : ''" />
              <span>自动分析</span>
            </button>
            <button
              type="button"
              data-testid="mode-toggle-plan"
              :aria-pressed="mode === 'plan'"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-all"
              :class="
                mode === 'plan'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="emit('update:mode', 'plan')"
            >
              <ListChecks class="h-3 w-3" :class="mode === 'plan' ? 'text-primary' : ''" />
              <span>先出计划</span>
            </button>
          </div>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="skill-slash-trigger"
            class="h-8 gap-1 rounded-full px-2.5 text-xs text-muted-foreground hover:bg-muted/80 hover:text-foreground"
            @click="toggleSlashTrigger"
          >
            <Slash class="h-3 w-3" />
            <span>模板</span>
          </Button>

          <div v-if="showTickerInput" class="relative">
            <div class="flex h-8 items-center rounded-full border border-border/70 bg-muted/40 px-2.5 transition-colors focus-within:border-primary/50 focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/15">
              <Hash class="mr-1 h-3 w-3 shrink-0 text-muted-foreground" />
              <Input
                :model-value="ticker"
                data-testid="research-ticker-input"
                aria-label="标的代号（可选）"
                type="text"
                placeholder="标的 / 中文名"
                class="h-6 w-24 border-0 bg-transparent p-0 text-xs shadow-none placeholder:text-muted-foreground focus-visible:ring-0 sm:w-28"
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
              class="absolute left-0 top-full z-40 mt-1.5 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border/80 bg-popover p-1.5 shadow-xl"
            >
              <button
                v-for="item in tickerSuggestions"
                :key="item.symbol"
                type="button"
                role="option"
                :data-testid="'ticker-suggestion-' + item.symbol"
                class="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent"
                @mousedown.prevent="selectTickerSuggestion(item.symbol)"
              >
                <div class="flex min-w-0 flex-1 items-baseline gap-2">
                  <span class="shrink-0 font-mono font-semibold text-foreground">{{ item.symbol }}</span>
                  <span v-if="item.name" class="truncate text-muted-foreground">{{ item.name }}</span>
                </div>
                <span v-if="item.exchange" class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{{ item.exchange }}</span>
              </button>
            </div>
          </div>

          <details class="relative" data-testid="advanced-research-settings">
            <summary
              class="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground [&::-webkit-details-marker]:hidden"
              :title="'当前配置：' + displayConfigSummary"
            >
              <SlidersHorizontal class="h-3.5 w-3.5 shrink-0" />
              <span class="max-w-[140px] truncate">{{ displayConfigSummary }}</span>
            </summary>
            <div
              class="absolute right-0 z-40 w-[min(340px,calc(100vw-2rem))] space-y-3 rounded-xl border border-border/80 bg-popover p-3.5 text-popover-foreground shadow-xl"
              :class="popoverPlacement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'"
            >
              <div class="flex items-center justify-between border-b border-border/60 pb-2">
                <span class="text-xs font-semibold text-foreground">研究引擎与模型配置</span>
                <span class="text-[10px] text-muted-foreground">自动保存</span>
              </div>
              <div class="space-y-2.5">
                <div class="space-y-1">
                  <span class="block text-[11px] font-medium text-muted-foreground">AI 引擎</span>
                  <div class="flex items-center gap-1.5 rounded-lg border border-input bg-background px-2">
                    <Cpu class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <Select :model-value="agentId" @update:model-value="emit('update:agentId', String($event))">
                      <SelectTrigger data-testid="research-agent-select" aria-label="AI 引擎" class="h-8 w-full border-0 bg-transparent px-1 text-xs shadow-none focus:ring-0"><SelectValue placeholder="选择引擎" /></SelectTrigger>
                      <SelectContent><SelectItem v-for="opt in agentOptions" :key="opt.id" :value="opt.id">{{ formatEngineLabel(opt) }}</SelectItem></SelectContent>
                    </Select>
                  </div>
                </div>

                <slot name="engine-config" />
              </div>
            </div>
          </details>
        </div>

        <div class="ml-auto flex items-center gap-1.5">
          <Button
            v-if="isRunning"
            type="button"
            size="sm"
            variant="destructive"
            data-testid="cancel-session-btn"
            :disabled="cancelling"
            class="h-8 gap-1.5 rounded-full px-3 text-xs"
            @click="emit('cancel')"
          >
            <Square class="h-3 w-3" />
            <span>{{ cancelling ? "正在停止..." : "停止分析" }}</span>
          </Button>

          <Button
            type="submit"
            size="sm"
            data-testid="start-research-btn"
            :disabled="isRunning || submitting || disabled || submitDisabled || !canSubmit"
            class="h-8 gap-1.5 rounded-full px-3.5 text-xs font-medium shadow-sm"
          >
            <span>{{ submitting ? "正在启动..." : enginePreparing ? "引擎准备中..." : submitLabel }}</span>
            <ArrowUp class="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </form>
  </div>
</template>
