<script lang="ts">
import { ref as sharedRef } from "vue";
const activeTooltipId = sharedRef<symbol | null>(null);
</script>

<script setup lang="ts">
import { lookupMetricHelp } from "@/utils/finance-glossary";
import { HelpCircle } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ label: string }>();
const help = computed(() => lookupMetricHelp(props.label));
const tooltipId = Symbol("metric-tooltip");
const open = computed({
  get: () => activeTooltipId.value === tooltipId,
  set: (val: boolean) => {
    if (val) {
      activeTooltipId.value = tooltipId;
    } else if (activeTooltipId.value === tooltipId) {
      activeTooltipId.value = null;
    }
  },
});
const containerRef = ref<HTMLElement | null>(null);
let closeTimer: ReturnType<typeof setTimeout> | null = null;

function clearCloseTimer(): void {
  if (closeTimer !== null) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function handleEnter(): void {
  clearCloseTimer();
  open.value = true;
}

function handleLeave(): void {
  clearCloseTimer();
  closeTimer = setTimeout(() => {
    open.value = false;
  }, 140);
}

function handleToggle(): void {
  clearCloseTimer();
  open.value = !open.value;
}

function handleOutsideClick(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (containerRef.value && target && !containerRef.value.contains(target)) {
    open.value = false;
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && open.value) {
    open.value = false;
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", handleOutsideClick);
  window.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  clearCloseTimer();
  document.removeEventListener("pointerdown", handleOutsideClick);
  window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <span
    v-if="help"
    ref="containerRef"
    class="relative inline-flex items-center"
    @mouseenter="handleEnter"
    @mouseleave="handleLeave"
  >
    <button
      type="button"
      data-testid="metric-tooltip-trigger"
      :aria-label="'解释指标 ' + label"
      :aria-expanded="open"
      class="inline-flex items-center gap-1 text-left underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      @click.stop="handleToggle"
    >
      <span>{{ label }}</span>
      <HelpCircle class="size-3 shrink-0 text-muted-foreground/70" />
    </button>

    <div
      v-if="open"
      role="tooltip"
      data-testid="metric-tooltip-content"
      class="absolute bottom-full left-0 z-[70] mb-2 w-64 max-w-[calc(100vw-2rem)] space-y-1.5 rounded-xl border border-border bg-popover p-3 text-left text-xs leading-relaxed text-popover-foreground shadow-xl"
      @mouseenter="handleEnter"
      @mouseleave="handleLeave"
    >
      <p class="font-semibold text-foreground">{{ help.title }}</p>
      <p class="text-muted-foreground">{{ help.summary }}</p>
      <p v-if="help.anchor" class="border-t border-border/60 pt-1.5 text-[11px] font-medium text-primary">
        {{ help.anchor }}
      </p>
    </div>
  </span>
  <span v-else>{{ label }}</span>
</template>
