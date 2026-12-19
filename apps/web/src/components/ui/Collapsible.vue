<script setup lang="ts">
import { cn } from "@/lib/utils";
import type { ClassValue } from "clsx";
import { ChevronDown } from "lucide-vue-next";
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from "reka-ui";
import { computed } from "vue";

interface Props {
  open?: boolean;
  defaultOpen?: boolean;
  disabled?: boolean;
  title?: string;
  class?: ClassValue;
  triggerClass?: ClassValue;
  contentClass?: ClassValue;
}

const props = withDefaults(defineProps<Props>(), {
  defaultOpen: false,
  disabled: false,
});

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const rootBindings = computed(() => {
  const bindings: {
    open?: boolean;
    defaultOpen: boolean;
    disabled: boolean;
  } = {
    defaultOpen: props.defaultOpen,
    disabled: props.disabled,
  };
  if (props.open !== undefined) {
    bindings.open = props.open;
  }
  return bindings;
});
</script>

<template>
  <CollapsibleRoot
    v-slot="{ open: isOpen }"
    v-bind="rootBindings"
    :class="cn('w-full', props.class)"
    @update:open="emit('update:open', $event)"
  >
    <CollapsibleTrigger
      :class="
        cn(
          'flex w-full items-center justify-between rounded-md py-2 text-sm font-medium transition-all hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&[data-state=open]>svg]:rotate-180',
          props.triggerClass,
        )
      "
    >
      <slot name="trigger" :open="isOpen">
        <span>{{ title ?? "Details" }}</span>
        <ChevronDown class="h-4 w-4 shrink-0 transition-transform duration-200" />
      </slot>
    </CollapsibleTrigger>

    <CollapsibleContent
      :class="cn('overflow-hidden text-sm', props.contentClass)"
    >
      <slot />
    </CollapsibleContent>
  </CollapsibleRoot>
</template>
