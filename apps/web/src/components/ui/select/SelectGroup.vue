<script setup lang="ts">
import { definedProps } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { reactiveOmit } from "@vueuse/core";
import type { SelectGroupProps } from "reka-ui";
import { SelectGroup } from "reka-ui";
import type { HTMLAttributes } from "vue";

const props = defineProps<SelectGroupProps & { class?: HTMLAttributes["class"] }>();

const delegatedProps = reactiveOmit(props, "class");
</script>

<template>
  <SelectGroup :class="cn('p-1 w-full', props.class)" v-bind="definedProps(delegatedProps)">
    <slot />
  </SelectGroup>
</template>
