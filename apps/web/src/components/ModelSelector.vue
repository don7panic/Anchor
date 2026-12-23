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
import { RefreshCw } from "lucide-vue-next";

withDefaults(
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
</script>
<template>
  <div class="space-y-2 text-xs">
    <div
      :class="
        layout === 'inline'
          ? 'grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end'
          : 'space-y-2.5'
      "
    >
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

      <div :class="layout === 'inline' ? 'flex items-center' : 'flex items-center justify-between gap-2 pt-0.5'">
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
</template>
