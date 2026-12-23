<script lang="ts">
export { localizeEvidenceTitle, localizeSourceName } from "@/components/CitationReference.vue";
</script>

<script setup lang="ts">
import CitationReference, {
  localizeEvidenceTitle,
  localizeSourceName,
} from "@/components/CitationReference.vue";
import { formatDateTime } from "@/utils/format";
import type { CitationSource } from "@anchor/shared";
import { ChevronDown, FileText } from "lucide-vue-next";
import { computed, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    ids?: readonly string[];
    sources: readonly CitationSource[];
    grouped?: boolean;
    open?: boolean;
  }>(),
  {
    grouped: false,
    open: false,
  },
);

const emit = defineEmits<{
  select: [source: CitationSource];
  "update:open": [value: boolean];
}>();

const isOpen = ref(props.open);
watch(
  () => props.open,
  (next) => {
    isOpen.value = next;
  },
);

function toggleOpen(): void {
  const next = !isOpen.value;
  isOpen.value = next;
  emit("update:open", next);
}

const references = computed(() => {
  const idList = props.ids;
  if (!idList) return [];
  return props.sources.filter((source) => idList.includes(source.evidenceId));
});

const sourceGroups = computed(() =>
  (
    [
      ["data", "原始数据"],
      ["compute", "量化计算"],
      ["agent_report", "专家报告"],
      ["data_gap", "数据缺口"],
    ] as const
  )
    .map(([kind, label]) => ({
      kind,
      label,
      sources: props.sources.filter((source) => source.kind === kind),
    }))
    .filter((group) => group.sources.length > 0),
);
</script>

<template>
  <template v-if="grouped">
    <div class="space-y-3">
      <button
        type="button"
        data-testid="sources-section-toggle"
        :aria-expanded="isOpen"
        class="flex w-full items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="toggleOpen"
      >
        <span class="flex items-center gap-2">
          <FileText class="h-4 w-4 text-primary" />
          <span>来源 · {{ sources.length }} 条引用</span>
        </span>
        <ChevronDown
          class="h-4 w-4 text-muted-foreground transition-transform duration-200"
          :class="{ 'rotate-180': isOpen }"
        />
      </button>

      <div v-show="isOpen" data-testid="sources-section-content" class="space-y-3 pt-1">
        <p v-if="sources.length === 0" class="text-xs text-muted-foreground">
          报告正文中暂无可点击引用来源。
        </p>

        <div
          v-for="group in sourceGroups"
          :key="group.kind"
          :data-testid="'source-group-' + group.kind"
          class="space-y-1.5"
        >
          <h4 class="text-xs font-medium text-muted-foreground">
            {{ group.label }} · {{ group.sources.length }}
          </h4>
          <ol class="flex flex-wrap gap-2">
            <li
              v-for="src in group.sources"
              :key="src.evidenceId"
              :data-testid="`cited-source-item-${src.n}`"
              class="min-w-0 max-w-full"
            >
              <button
                type="button"
                class="flex max-w-full items-start gap-2.5 rounded-lg border border-border/70 bg-card px-3 py-2 text-left text-xs transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="emit('select', src)"
              >
                <span class="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-border/80 bg-muted/70 px-1.5 font-mono text-[11px] font-semibold text-foreground/80">
                  [{{ src.n }}]
                </span>
                <div class="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                  <p class="font-medium text-foreground">
                    {{ localizeEvidenceTitle(src.title, src.source) }}
                  </p>
                  <p class="text-[11px] text-muted-foreground tabular-nums">
                    {{ localizeSourceName(src.source) }} · {{ formatDateTime(src.asOf, "YYYY-MM-DD") }}
                  </p>
                </div>
              </button>
            </li>
          </ol>
        </div>
      </div>
    </div>
  </template>

  <span v-else-if="references.length" class="inline-flex flex-wrap items-center gap-1 align-baseline">
    <CitationReference
      v-for="source in references"
      :key="source.evidenceId"
      :source="source"
      :test-id="'overview-reference-' + source.n"
      @select="emit('select', $event)"
    />
  </span>
</template>
