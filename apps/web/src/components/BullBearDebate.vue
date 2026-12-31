<script setup lang="ts">
import ReportReferences from "@/components/ReportReferences.vue";
import type { Debate } from "@/utils/adapters/research-report";
import type { CitationSource } from "@anchor/shared";
import { TrendingDown, TrendingUp } from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{ debate?: Debate | undefined; sources: readonly CitationSource[] }>();
const emit = defineEmits<{ selectCitation: [source: CitationSource] }>();
const cases = computed(() => [
  {
    id: "bull",
    label: "看多论据",
    icon: TrendingUp,
    color: "text-bull",
    claims: props.debate?.bullCase,
  },
  {
    id: "bear",
    label: "看空论据",
    icon: TrendingDown,
    color: "text-bear",
    claims: props.debate?.bearCase,
  },
]);
const activeCases = computed(() => cases.value.filter((side) => (side.claims?.length ?? 0) > 0));
const hasBottomSection = computed(
  () => (props.debate?.contentionPoints?.length ?? 0) > 0 || Boolean(props.debate?.synthesis),
);
const hasContent = computed(
  () => Boolean(props.debate) && (activeCases.value.length > 0 || hasBottomSection.value),
);
</script>

<template>
  <section v-if="hasContent && debate" data-testid="bull-bear-debate" class="space-y-3.5">
    <h2 class="research-heading text-xl font-semibold">多空论证</h2>
    <div v-if="activeCases.length" class="grid gap-3.5" :class="activeCases.length > 1 ? 'sm:grid-cols-2' : 'grid-cols-1'">
      <article v-for="side in activeCases" :key="side.id" :data-testid="side.id + '-case'" class="mercury-surface min-w-0 p-5 sm:p-6">
        <h3 class="flex items-center gap-2 text-sm font-semibold" :class="side.color">
          <component :is="side.icon" class="h-4 w-4 shrink-0" />{{ side.label }}
        </h3>
        <ul class="mt-3.5 space-y-3">
          <li v-for="(claim, index) in side.claims" :key="index" class="flex min-w-0 items-start gap-2 text-sm leading-relaxed">
            <span aria-hidden="true" :class="side.color">•</span>
            <span class="min-w-0 whitespace-pre-wrap break-words">{{ claim.text }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></span>
          </li>
        </ul>
      </article>
    </div>
    <div v-if="hasBottomSection" class="mercury-surface divide-y divide-border/60 overflow-hidden">
      <section v-if="debate.contentionPoints?.length" data-testid="debate-contention" class="space-y-2.5 p-5 sm:p-6">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">交锋焦点</h3>
        <ul class="space-y-2">
          <li v-for="(claim, index) in debate.contentionPoints" :key="index" class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ claim.text }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></li>
        </ul>
      </section>
      <section v-if="debate.synthesis" data-testid="debate-synthesis" class="space-y-2.5 bg-accent/45 p-5 sm:p-6">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-primary">综合判断</h3>
        <p class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ debate.synthesis.text }} <ReportReferences :ids="debate.synthesis.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
      </section>
    </div>
  </section>
</template>
