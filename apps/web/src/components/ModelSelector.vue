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
  <div class="flex flex-wrap items-center gap-2 text-xs">
    <Select :model-value="modelId ?? ''" :disabled="busy" @update:model-value="emit('model', String($event))">
      <SelectTrigger aria-label="模型" data-testid="research-model-select" :data-value="modelId" class="h-8 w-40 text-xs"><SelectValue :placeholder="catalog ? '选择模型' : '模型待确认'" /></SelectTrigger>
      <SelectContent>
        <template v-for="option in catalog?.model.options ?? []" :key="option.name">
          <SelectGroup v-if="'options' in option"><SelectLabel>{{ option.name }}</SelectLabel><SelectItem v-for="choice in option.options" :key="choice.value" :value="choice.value">{{ choice.name }}</SelectItem></SelectGroup>
          <SelectItem v-else :value="option.value">{{ option.name }}</SelectItem>
        </template>
      </SelectContent>
    </Select>
    <Select v-if="catalog?.effort" :model-value="effortId ?? ''" :disabled="busy" @update:model-value="emit('effort', String($event))">
      <SelectTrigger aria-label="推理强度" data-testid="research-effort-select" class="h-8 w-32 text-xs"><SelectValue placeholder="选择强度" /></SelectTrigger>
      <SelectContent>
        <template v-for="option in catalog.effort.options" :key="option.name">
          <SelectGroup v-if="'options' in option"><SelectLabel>{{ option.name }}</SelectLabel><SelectItem v-for="choice in option.options" :key="choice.value" :value="choice.value">{{ choice.name }}</SelectItem></SelectGroup>
          <SelectItem v-else :value="option.value">{{ option.name }}</SelectItem>
        </template>
      </SelectContent>
    </Select>
    <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="emit('refresh')">{{ busy ? '检测中…' : '刷新选项' }}</Button>
    <span v-if="error" role="alert" class="text-destructive">{{ error }}</span>
  </div>
</template>
