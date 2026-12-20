<script setup lang="ts">
import CitationReference from "@/components/CitationReference.vue";
import type { CitationSource } from "@anchor/shared";
import { computed } from "vue";
const props = defineProps<{ ids: readonly string[]; sources: readonly CitationSource[] }>();
const emit = defineEmits<{ select: [source: CitationSource] }>();
const references = computed(() =>
  props.sources.filter((source) => props.ids.includes(source.evidenceId)),
);
</script>
<template>
  <span v-if="references.length" class="inline-flex flex-wrap items-center gap-1 align-baseline">
    <CitationReference v-for="source in references" :key="source.evidenceId" :source="source"
      :test-id="'overview-reference-' + source.n" @select="emit('select', $event)" />
  </span>
</template>
