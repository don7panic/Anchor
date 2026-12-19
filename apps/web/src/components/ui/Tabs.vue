<script setup lang="ts">
import { cn } from "@/lib/utils";
import type { ClassValue } from "clsx";
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from "reka-ui";
import { computed } from "vue";

export interface TabItem {
  value: string;
  label: string;
  disabled?: boolean;
}

interface Props {
  items: readonly TabItem[];
  modelValue?: string;
  defaultValue?: string;
  orientation?: "horizontal" | "vertical";
  class?: ClassValue;
  listClass?: ClassValue;
  contentClass?: ClassValue;
}

const props = withDefaults(defineProps<Props>(), {
  orientation: "horizontal",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const rootBindings = computed(() => {
  const bindings: {
    modelValue?: string;
    defaultValue?: string;
    orientation: "horizontal" | "vertical";
  } = {
    orientation: props.orientation,
  };
  if (props.modelValue !== undefined) {
    bindings.modelValue = props.modelValue;
  }
  const fallbackDefault = props.defaultValue ?? props.items[0]?.value;
  if (fallbackDefault !== undefined) {
    bindings.defaultValue = fallbackDefault;
  }
  return bindings;
});
</script>

<template>
  <TabsRoot
    v-bind="rootBindings"
    :class="cn('w-full', props.class)"
    @update:model-value="emit('update:modelValue', String($event))"
  >
    <TabsList
      :class="
        cn(
          'inline-flex h-10 items-center justify-center rounded-md bg-muted p-1 text-muted-foreground',
          props.listClass,
        )
      "
    >
      <TabsTrigger
        v-for="item in items"
        :key="item.value"
        :value="item.value"
        :disabled="Boolean(item.disabled)"
        class="inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
      >
        {{ item.label }}
      </TabsTrigger>
    </TabsList>

    <TabsContent
      v-for="item in items"
      :key="item.value"
      :value="item.value"
      :class="
        cn(
          'mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          props.contentClass,
        )
      "
    >
      <slot :name="item.value">
        <slot :value="item.value" />
      </slot>
    </TabsContent>
  </TabsRoot>
</template>
