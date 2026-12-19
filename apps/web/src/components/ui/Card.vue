<script setup lang="ts">
import { cn } from "@/lib/utils";
import type { ClassValue } from "clsx";
import { computed, useSlots } from "vue";

interface Props {
  title?: string;
  description?: string;
  class?: ClassValue;
  headerClass?: ClassValue;
  contentClass?: ClassValue;
  footerClass?: ClassValue;
}

const props = defineProps<Props>();
const slots = useSlots();

const hasHeader = computed(() => Boolean(slots.header || props.title || props.description));
</script>

<template>
  <div :class="cn('rounded-lg border bg-card text-card-foreground shadow-sm', props.class)">
    <div v-if="hasHeader" :class="cn('flex flex-col space-y-1.5 p-6', props.headerClass)">
      <slot name="header">
        <h3 v-if="title" class="text-lg font-semibold leading-none tracking-tight">
          {{ title }}
        </h3>
        <p v-if="description" class="text-sm text-muted-foreground">
          {{ description }}
        </p>
      </slot>
    </div>
    <div
      v-if="slots.default"
      :class="cn('p-6', hasHeader ? 'pt-0' : '', props.contentClass)"
    >
      <slot />
    </div>
    <div v-if="slots.footer" :class="cn('flex items-center p-6 pt-0', props.footerClass)">
      <slot name="footer" />
    </div>
  </div>
</template>
