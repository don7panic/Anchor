<script setup lang="ts">
import { ListTree } from "lucide-vue-next";

export interface TocItem {
  id: string;
  label: string;
  level: number;
  selector?: string;
}

defineProps<{
  toc?: readonly TocItem[];
}>();

const emit = defineEmits<{
  jump: [item: TocItem];
}>();
</script>
<template>
  <aside
    v-if="toc && toc.length > 0"
    data-testid="research-context"
    class="hidden w-56 shrink-0 flex-col border-l border-border/60 bg-background/60 xl:flex print:hidden"
  >
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-5">
      <nav data-testid="report-toc" aria-label="研报目录大纲" class="space-y-2.5">
        <h3 class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <ListTree class="h-3.5 w-3.5 text-primary" />
          <span>目录大纲</span>
        </h3>
        <ul class="space-y-0.5 border-l border-border/70 pl-2 text-xs">
          <li v-for="item in toc" :key="item.id">
            <button
              type="button"
              :data-testid="'toc-item-' + item.id"
              :title="item.label"
              class="block w-full rounded-md px-2 py-1.5 text-left leading-snug text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              :class="item.level >= 3 ? 'pl-4 text-[11px]' : 'font-medium'"
              @click="emit('jump', item)"
            >
              <span class="line-clamp-2">{{ item.label }}</span>
            </button>
          </li>
        </ul>
      </nav>
    </div>
  </aside>
</template>
