<script setup lang="ts">
import { cn } from "@/lib/utils";
import { type VariantProps, cva } from "class-variance-authority";
import type { ClassValue } from "clsx";
import { X } from "lucide-vue-next";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  VisuallyHidden,
} from "reka-ui";
import { computed } from "vue";

const sheetVariants = cva(
  "fixed z-50 gap-4 overflow-y-auto bg-background p-6 shadow-lg transition ease-in-out",
  {
    variants: {
      side: {
        top: "inset-x-0 top-0 border-b",
        bottom: "inset-x-0 bottom-0 border-t",
        left: "inset-y-0 left-0 h-full w-full max-w-full border-r sm:max-w-sm",
        right: "inset-y-0 right-0 h-full w-full max-w-full border-l sm:max-w-md",
      },
    },
    defaultVariants: {
      side: "right",
    },
  },
);

type SheetVariants = VariantProps<typeof sheetVariants>;

interface Props {
  open?: boolean;
  defaultOpen?: boolean;
  side?: NonNullable<SheetVariants["side"]>;
  title?: string;
  description?: string;
  class?: ClassValue;
}

const props = withDefaults(defineProps<Props>(), {
  defaultOpen: false,
  side: "right",
});

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const rootBindings = computed(() => {
  const bindings: {
    open?: boolean;
    defaultOpen: boolean;
  } = {
    defaultOpen: props.defaultOpen,
  };
  if (props.open !== undefined) {
    bindings.open = props.open;
  }
  return bindings;
});
</script>

<template>
  <DialogRoot v-bind="rootBindings" @update:open="emit('update:open', $event)">
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>

    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
      />
      <DialogContent :class="cn(sheetVariants({ side }), props.class)">
        <div class="flex flex-col space-y-2 text-left">
          <slot name="header">
              <DialogTitle v-if="title" class="break-words pr-5 text-lg font-semibold text-foreground">
              {{ title }}
            </DialogTitle>
            <VisuallyHidden v-else as-child>
              <DialogTitle>Panel</DialogTitle>
            </VisuallyHidden>

            <DialogDescription v-if="description" class="text-sm text-muted-foreground">
              {{ description }}
            </DialogDescription>
            <VisuallyHidden v-else as-child>
              <DialogDescription>Details panel</DialogDescription>
            </VisuallyHidden>
          </slot>
        </div>

        <div class="mt-4">
          <slot />
        </div>

        <div v-if="$slots.footer" class="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2">
          <slot name="footer" />
        </div>

        <DialogClose
          class="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none"
        >
          <X class="h-4 w-4" />
          <span class="sr-only">关闭</span>
        </DialogClose>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
