<script setup lang="ts">
import CitationReference from "@/components/CitationReference.vue";
import type { CitationSource } from "@anchor/shared";
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    sources: readonly CitationSource[];
    testIdPrefix?: string;
    collapseThreshold?: number;
    previewCount?: number;
  }>(),
  {
    testIdPrefix: "citation-badge",
    collapseThreshold: 4,
    previewCount: 2,
  },
);

const emit = defineEmits<{
  select: [source: CitationSource];
}>();

const expanded = ref(false);

const shouldCollapse = computed(() => props.sources.length >= props.collapseThreshold);

const visibleSources = computed(() =>
  shouldCollapse.value && !expanded.value
    ? props.sources.slice(0, props.previewCount)
    : props.sources,
);

const hiddenCount = computed(() => Math.max(0, props.sources.length - props.previewCount));
</script>

<template>
  <span data-citation-group class="inline-flex flex-wrap items-center align-baseline">
    <CitationReference
      v-for="source in visibleSources"
      :key="source.evidenceId"
      :source="source"
      :test-id="`${testIdPrefix}-${source.n}`"
      @select="emit('select', $event)"
    />
    <button
      v-if="shouldCollapse"
      type="button"
      data-testid="citation-cluster-toggle"
      :aria-expanded="expanded"
      :aria-label="expanded ? '收起引用来源' : `展开其余 ${hiddenCount} 条引用来源`"
      class="ml-0.5 mr-px inline-flex -translate-y-0.5 items-center rounded border border-primary/25 bg-primary/[0.08] px-1.5 py-0 text-[10px] font-medium leading-[1.3] text-primary tabular-nums transition-colors hover:border-primary/45 hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="expanded = !expanded"
    >{{ expanded ? "收起" : `+${hiddenCount} 条来源` }}</button>
  </span>
</template>
