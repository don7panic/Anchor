<script lang="ts">
import { ref as sharedRef } from "vue";
const pinnedTooltipId = sharedRef<symbol | null>(null);
const hoveredTooltipId = sharedRef<symbol | null>(null);
</script>

<script setup lang="ts">
import { lookupMetricHelp } from "@/utils/finance-glossary";
import { HelpCircle } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps<{ label: string }>();
const help = computed(() => lookupMetricHelp(props.label));
const tooltipId = Symbol("metric-tooltip");

const pinned = computed(() => pinnedTooltipId.value === tooltipId);
const hovered = computed(() => hoveredTooltipId.value === tooltipId);
const open = computed(() => pinned.value || (pinnedTooltipId.value === null && hovered.value));

const containerRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const position = ref<{ top: number; left: number; placement: "top" | "bottom" }>({
  top: 0,
  left: 0,
  placement: "top",
});

let closeTimer: ReturnType<typeof setTimeout> | null = null;
let viewportListenersAttached = false;

function clearCloseTimer(): void {
  if (closeTimer !== null) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function closeSelf(): void {
  clearCloseTimer();
  if (pinnedTooltipId.value === tooltipId) {
    pinnedTooltipId.value = null;
  }
  if (hoveredTooltipId.value === tooltipId) {
    hoveredTooltipId.value = null;
  }
}

function updatePosition(): void {
  if (typeof window === "undefined" || !triggerRef.value) return;
  const rect = triggerRef.value.getBoundingClientRect();
  const viewportW = window.innerWidth || 1024;
  const viewportH = window.innerHeight || 768;
  const margin = 12;
  const gap = 8;
  const width =
    popoverRef.value?.offsetWidth || Math.min(256, Math.max(160, viewportW - margin * 2));
  const height = popoverRef.value?.offsetHeight || 110;

  let placement: "top" | "bottom" = "top";
  let top = rect.top - height - gap;
  if (top < margin) {
    const belowTop = rect.bottom + gap;
    if (belowTop + height <= viewportH - margin || belowTop > rect.top) {
      placement = "bottom";
      top = Math.min(belowTop, Math.max(margin, viewportH - height - margin));
    } else {
      top = margin;
    }
  }
  const left = Math.min(Math.max(margin, rect.left), Math.max(margin, viewportW - width - margin));
  position.value = { top, left, placement };
}

function handleViewportChange(): void {
  if (!open.value || !triggerRef.value || typeof window === "undefined") return;
  const rect = triggerRef.value.getBoundingClientRect();
  const viewportH = window.innerHeight || 768;
  if (rect.bottom < 0 || rect.top > viewportH) {
    closeSelf();
    return;
  }
  updatePosition();
}

function attachViewportListeners(): void {
  if (viewportListenersAttached || typeof window === "undefined") return;
  viewportListenersAttached = true;
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("scroll", handleViewportChange, true);
}

function detachViewportListeners(): void {
  if (!viewportListenersAttached || typeof window === "undefined") return;
  viewportListenersAttached = false;
  window.removeEventListener("resize", handleViewportChange);
  window.removeEventListener("scroll", handleViewportChange, true);
}

watch(open, (isOpen) => {
  if (isOpen) {
    updatePosition();
    attachViewportListeners();
    void nextTick(() => {
      if (open.value) {
        updatePosition();
      }
    });
  } else {
    detachViewportListeners();
  }
});

function handleEnter(): void {
  clearCloseTimer();
  hoveredTooltipId.value = tooltipId;
}

function handleLeave(): void {
  clearCloseTimer();
  closeTimer = setTimeout(() => {
    if (hoveredTooltipId.value === tooltipId) {
      hoveredTooltipId.value = null;
    }
  }, 140);
}

function handleToggle(): void {
  clearCloseTimer();
  if (!pinned.value) {
    pinnedTooltipId.value = tooltipId;
    hoveredTooltipId.value = null;
  } else {
    pinnedTooltipId.value = null;
    hoveredTooltipId.value = null;
  }
}

function handleOutsideClick(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target as Node | null;
  const insideTrigger = Boolean(containerRef.value && target && containerRef.value.contains(target));
  const insidePopover = Boolean(popoverRef.value && target && popoverRef.value.contains(target));
  if (!insideTrigger && !insidePopover) {
    closeSelf();
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && open.value) {
    closeSelf();
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", handleOutsideClick);
  window.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  closeSelf();
  detachViewportListeners();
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
      ref="triggerRef"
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

    <Teleport to="body">
      <Transition
        enter-active-class="transition duration-150 ease-out"
        enter-from-class="opacity-0 scale-95"
        enter-to-class="opacity-100 scale-100"
        leave-active-class="transition duration-100 ease-in"
        leave-from-class="opacity-100 scale-100"
        leave-to-class="opacity-0 scale-95"
      >
        <div
          v-if="open"
          ref="popoverRef"
          role="tooltip"
          data-testid="metric-tooltip-content"
          :data-pinned="pinned ? 'true' : 'false'"
          :data-placement="position.placement"
          :style="{ top: `${position.top}px`, left: `${position.left}px` }"
          class="fixed z-[90] w-64 max-w-[calc(100vw-1.5rem)] space-y-1.5 rounded-xl border border-border bg-popover p-3 text-left text-xs leading-relaxed text-popover-foreground shadow-xl"
          @mouseenter="handleEnter"
          @mouseleave="handleLeave"
        >
          <p class="font-semibold text-foreground">{{ help.title }}</p>
          <p class="text-muted-foreground">{{ help.summary }}</p>
          <p v-if="help.anchor" class="border-t border-border/60 pt-1.5 text-[11px] font-medium text-primary">
            {{ help.anchor }}
          </p>
        </div>
      </Transition>
    </Teleport>
  </span>
  <span v-else>{{ label }}</span>
</template>
