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
</script>

<template>
  <section data-testid="bull-bear-debate" class="space-y-3">
    <h2 class="research-heading text-xl font-semibold">多空论证</h2>
    <div v-if="!debate" class="rounded-lg border bg-card p-4 text-sm text-muted-foreground">本轮未提供结构化多空论证。</div>
    <template v-else>
      <div class="grid gap-2.5 sm:grid-cols-2">
        <article v-for="side in cases" :key="side.id" :data-testid="side.id + '-case'" class="min-w-0 rounded-lg border bg-card p-4">
          <h3 class="flex items-center gap-2 text-sm font-semibold" :class="side.color">
            <component :is="side.icon" class="h-4 w-4 shrink-0" />{{ side.label }}
          </h3>
          <ul v-if="side.claims?.length" class="mt-3 space-y-3">
            <li v-for="(claim, index) in side.claims" :key="index" class="flex min-w-0 items-start gap-2 text-sm leading-relaxed">
              <span aria-hidden="true" :class="side.color">•</span>
              <span class="min-w-0 whitespace-pre-wrap break-words">{{ claim.text }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></span>
            </li>
          </ul>
          <p v-else class="mt-3 text-sm text-muted-foreground">未提供有证据支持的论据</p>
        </article>
      </div>
      <div class="divide-y rounded-lg border bg-card">
        <section data-testid="debate-contention" class="space-y-2 p-4">
          <h3 class="text-sm font-semibold">交锋焦点</h3>
          <ul v-if="debate.contentionPoints?.length" class="space-y-2">
            <li v-for="(claim, index) in debate.contentionPoints" :key="index" class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ claim.text }} <ReportReferences :ids="claim.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></li>
          </ul>
          <p v-else class="text-sm text-muted-foreground">未提供</p>
        </section>
        <section data-testid="debate-synthesis" class="space-y-2 rounded-b-lg bg-primary/5 p-4">
          <h3 class="text-sm font-semibold text-primary">综合判断</h3>
          <p v-if="debate.synthesis" class="whitespace-pre-wrap break-words text-sm leading-relaxed">{{ debate.synthesis.text }} <ReportReferences :ids="debate.synthesis.evidenceIds" :sources="sources" @select="emit('selectCitation', $event)" /></p>
          <p v-else class="text-sm text-muted-foreground">未提供</p>
        </section>
      </div>
    </template>
  </section>
</template>
