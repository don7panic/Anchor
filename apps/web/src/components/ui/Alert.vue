<script setup lang="ts">
import { cn } from "@/lib/utils";
import { type VariantProps, cva } from "class-variance-authority";
import type { ClassValue } from "clsx";

const alertVariants = cva(
  "relative w-full rounded-lg border p-4 [&>svg~*]:pl-7 [&>svg+div]:translate-y-[-3px] [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-4 [&>svg]:text-foreground",
  {
    variants: {
      variant: {
        default: "bg-background text-foreground",
        destructive:
          "border-destructive/50 text-destructive dark:border-destructive [&>svg]:text-destructive",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type AlertVariants = VariantProps<typeof alertVariants>;

interface Props {
  variant?: NonNullable<AlertVariants["variant"]>;
  title?: string;
  description?: string;
  class?: ClassValue;
}

const props = withDefaults(defineProps<Props>(), {
  variant: "default",
});
</script>

<template>
  <div role="alert" :class="cn(alertVariants({ variant }), props.class)">
    <slot name="icon" />
    <div>
      <h5 v-if="$slots.title || title" class="mb-1 font-medium leading-none tracking-tight">
        <slot name="title">{{ title }}</slot>
      </h5>
      <div v-if="$slots.description || description || $slots.default" class="text-sm [&_p]:leading-relaxed">
        <slot name="description">
          <p v-if="description">{{ description }}</p>
        </slot>
        <slot />
      </div>
    </div>
  </div>
</template>
