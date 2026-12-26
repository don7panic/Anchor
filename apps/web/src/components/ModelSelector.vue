<script setup lang="ts">
import Button from "@/components/ui/Button.vue";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ModelCatalog } from "@anchor/shared";
import { Check, RefreshCw } from "lucide-vue-next";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    catalog: ModelCatalog | null;
    modelId?: string | undefined;
    effortId?: string | undefined;
    busy: boolean;
    error: string;
    layout?: "stacked" | "inline";
  }>(),
  { layout: "stacked" },
);
const emit = defineEmits<{ model: [string]; effort: [string]; refresh: [] }>();

interface FlatChoice {
  value: string;
  name: string;
  displayName: string;
  tags: string[];
}

interface ModelGroup {
  label: string | null;
  options: FlatChoice[];
}

const NON_RESEARCH_MODEL_RE =
  /(?:seedream|seedance|gpt[- ]?image|imagen|veo\b|sora\b|dall[- ]?e|flux\b|midjourney|whisper|tts\b|text-embedding|embedding)/i;

function isResearchModel(
  option: { value: string; name: string },
  currentModelId?: string,
): boolean {
  if (currentModelId && option.value === currentModelId) return true;
  return !NON_RESEARCH_MODEL_RE.test(option.value) && !NON_RESEARCH_MODEL_RE.test(option.name);
}

function splitModelDisplay(rawName: string): { displayName: string; tags: string[] } {
  const parts = rawName
    .split(/\s*·\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return { displayName: rawName.trim(), tags: [] };
  }
  const primary = parts[0] ?? rawName.trim();
  const secondary = parts.slice(1).filter((p) => !/^(?:ZDR|DimAgent)$/i.test(p));
  return {
    displayName: secondary.length > 0 ? `${primary} · ${secondary.join(" · ")}` : primary,
    tags: parts.slice(1).filter((p) => /^(?:ZDR|DimAgent)$/i.test(p)),
  };
}

function toFlatChoice(option: { value: string; name: string }): FlatChoice {
  const { displayName, tags } = splitModelDisplay(option.name);
  return { value: option.value, name: option.name, displayName, tags };
}

const modelGroups = computed<ModelGroup[]>(() => {
  const options = props.catalog?.model.options ?? [];
  const groups: ModelGroup[] = [];
  let ungrouped: FlatChoice[] = [];
  for (const option of options) {
    if ("options" in option) {
      if (ungrouped.length > 0) {
        groups.push({ label: null, options: ungrouped });
        ungrouped = [];
      }
      const filtered = option.options
        .filter((item) => isResearchModel(item, props.modelId))
        .map(toFlatChoice);
      if (filtered.length > 0) {
        groups.push({ label: option.name, options: filtered });
      }
    } else if (isResearchModel(option, props.modelId)) {
      ungrouped.push(toFlatChoice(option));
    }
  }
  if (ungrouped.length > 0) {
    groups.push({ label: null, options: ungrouped });
  }
  return groups;
});

const activeModelName = computed(() => {
  for (const group of modelGroups.value) {
    const matched = group.options.find((item) => item.value === props.modelId);
    if (matched) return matched.name;
  }
  return props.catalog ? "选择模型" : props.busy ? "加载模型中…" : "模型待确认";
});

const flatEffortOptions = computed<Array<{ value: string; name: string }>>(() => {
  const options = props.catalog?.effort?.options ?? [];
  const result: Array<{ value: string; name: string }> = [];
  for (const option of options) {
    if ("options" in option) {
      result.push(...option.options);
    } else {
      result.push({ value: option.value, name: option.name });
    }
  }
  return result;
});
</script>

<template>
  <div v-if="layout === 'inline'" class="space-y-2 text-xs">
    <div class="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
      <div class="space-y-1">
        <span class="block text-[11px] font-medium text-muted-foreground">默认模型</span>
        <Select :model-value="modelId ?? ''" :disabled="busy && !catalog" @update:model-value="emit('model', String($event))">
          <SelectTrigger aria-label="模型" data-testid="research-model-select" :data-value="modelId" class="h-8 w-full text-xs">
            <SelectValue :placeholder="catalog ? '选择模型' : busy ? '加载模型中…' : '模型待确认'" />
          </SelectTrigger>
          <SelectContent>
            <template v-for="option in catalog?.model.options ?? []" :key="option.name">
              <SelectGroup v-if="'options' in option">
                <SelectLabel>{{ option.name }}</SelectLabel>
                <SelectItem v-for="choice in option.options" :key="choice.value" :value="choice.value">{{ choice.name }}</SelectItem>
              </SelectGroup>
              <SelectItem v-else :value="option.value">{{ option.name }}</SelectItem>
            </template>
          </SelectContent>
        </Select>
      </div>

      <div v-if="catalog?.effort" class="space-y-1">
        <span class="block text-[11px] font-medium text-muted-foreground">推理强度</span>
        <Select :model-value="effortId ?? ''" :disabled="busy && !catalog" @update:model-value="emit('effort', String($event))">
          <SelectTrigger aria-label="推理强度" data-testid="research-effort-select" class="h-8 w-full text-xs">
            <SelectValue placeholder="选择强度" />
          </SelectTrigger>
          <SelectContent>
            <template v-for="option in catalog.effort.options" :key="option.name">
              <SelectGroup v-if="'options' in option">
                <SelectLabel>{{ option.name }}</SelectLabel>
                <SelectItem v-for="choice in option.options" :key="choice.value" :value="choice.value">{{ choice.name }}</SelectItem>
              </SelectGroup>
              <SelectItem v-else :value="option.value">{{ option.name }}</SelectItem>
            </template>
          </SelectContent>
        </Select>
      </div>

      <div class="flex items-center">
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-8 gap-1.5 px-2.5 text-[11px]"
          :disabled="busy"
          @click="emit('refresh')"
        >
          <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': busy }" />
          <span>{{ busy ? "刷新中…" : "刷新" }}</span>
        </Button>
      </div>
    </div>

    <p v-if="error" role="alert" class="text-[11px] text-destructive">{{ error }}</p>
  </div>

  <!-- Popover interactive layout: 1-click model list + segmented reasoning effort -->
  <div v-else class="space-y-3 text-xs">
    <div class="space-y-1.5">
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-medium text-muted-foreground">模型</span>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-50"
          :disabled="busy"
          @click="emit('refresh')"
        >
          <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': busy }" />
          <span>{{ busy ? "同步中" : "刷新" }}</span>
        </button>
      </div>

      <!-- Accessible state anchor for tests & screen readers -->
      <button
        type="button"
        aria-label="模型"
        data-testid="research-model-select"
        :data-value="modelId"
        :disabled="busy && !catalog"
        class="sr-only"
      >
        {{ activeModelName }}
      </button>

      <div
        v-if="modelGroups.length > 0"
        class="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-border/60 bg-muted/25 p-1"
      >
        <div v-for="(group, gIdx) in modelGroups" :key="group.label ?? gIdx" class="space-y-0.5">
          <div
            v-if="group.label"
            class="px-2 pb-0.5 pt-1 text-[10px] font-medium tracking-wide text-muted-foreground/80"
          >
            {{ group.label }}
          </div>
          <button
            v-for="choice in group.options"
            :key="choice.value"
            type="button"
            :title="choice.name"
            class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-all"
            :class="
              modelId === choice.value
                ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-border/70'
                : 'text-foreground/80 hover:bg-muted/70 hover:text-foreground'
            "
            @click="emit('model', choice.value)"
          >
            <span class="min-w-0 truncate">{{ choice.displayName }}</span>
            <span class="flex shrink-0 items-center gap-1">
              <span
                v-if="choice.tags.length"
                class="rounded bg-muted px-1 py-0.5 text-[9px] font-normal text-muted-foreground"
              >
                {{ choice.tags[0] }}
              </span>
              <Check
                v-if="modelId === choice.value"
                class="h-3.5 w-3.5 shrink-0 text-primary"
              />
            </span>
          </button>
        </div>
      </div>

      <div
        v-else
        class="rounded-xl border border-dashed border-border/60 px-3 py-3 text-center text-[11px] text-muted-foreground"
      >
        {{ busy ? "正在拉取可用模型列表…" : "暂无可用模型，请点击刷新" }}
      </div>
    </div>

    <div v-if="flatEffortOptions.length > 0" class="space-y-1.5">
      <span class="block text-[11px] font-medium text-muted-foreground">推理强度</span>
      <div
        data-testid="research-effort-select"
        role="radiogroup"
        aria-label="推理强度"
        class="flex items-center gap-0.5 rounded-xl border border-border/60 bg-muted/35 p-0.5"
      >
        <button
          v-for="choice in flatEffortOptions"
          :key="choice.value"
          type="button"
          role="radio"
          :aria-checked="effortId === choice.value"
          :disabled="busy && !catalog"
          class="flex-1 truncate rounded-lg px-2 py-1 text-center text-[11px] transition-all"
          :class="
            effortId === choice.value
              ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-border/70'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="emit('effort', choice.value)"
        >
          {{ choice.name }}
        </button>
      </div>
    </div>

    <p v-if="error" role="alert" class="text-[11px] text-destructive">{{ error }}</p>
  </div>
</template>
