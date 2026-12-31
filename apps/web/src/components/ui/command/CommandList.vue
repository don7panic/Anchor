<script setup lang="ts">
import { definedProps } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { reactiveOmit } from "@vueuse/core";
import type { ListboxContentProps } from "reka-ui";
import { ListboxContent, useForwardProps } from "reka-ui";
import type { HTMLAttributes } from "vue";

const props = defineProps<ListboxContentProps & { class?: HTMLAttributes["class"] }>();

const delegatedProps = reactiveOmit(props, "class");

const forwarded = useForwardProps(delegatedProps);
</script>

<template>
  <ListboxContent v-bind="definedProps(forwarded)" :class="cn('max-h-[300px] overflow-y-auto overflow-x-hidden', props.class)">
    <div role="presentation" class="w-full min-w-0">
      <slot />
    </div>
  </ListboxContent>
</template>
