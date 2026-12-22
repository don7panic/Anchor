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

defineProps<{
  catalog: ModelCatalog | null;
  modelId?: string | undefined;
  effortId?: string | undefined;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{ model: [string]; effort: [string]; refresh: [] }>();
</script>
<template>
  <div class="space-y-2.5 text-xs">
    <div class="space-y-1">
      <span class="block text-[11px] font-medium text-muted-foreground">模型</span>
      <Select :model-value="modelId ?? ''" :disabled="busy" @update:model-value="emit('model', String($event))">
        <SelectTrigger aria-label="模型" data-testid="research-model-select" :data-value="modelId" class="h-8 w-full text-xs">
          <SelectValue :placeholder="catalog ? '选择模型' : '模型待确认'" />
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
      <Select :model-value="effortId ?? ''" :disabled="busy" @update:model-value="emit('effort', String($event))">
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

    <div class="flex items-center justify-between gap-2 pt-0.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        class="h-7 gap-1.5 text-[11px]"
        :disabled="busy"
        @click="emit('refresh')"
      >
        <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': busy }" />
        <span>{{ busy ? '检测中…' : '刷新选项' }}</span>
      </Button>
      <span v-if="error" role="alert" class="text-[11px] text-destructive">{{ error }}</span>
    </div>
  </div>
</template>
