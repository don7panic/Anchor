<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { sanitizeDisplayText } from "@/utils/export-report";
import type { CitationSource } from "@anchor/shared";

defineProps<{ source: CitationSource; testId: string }>();
const emit = defineEmits<{ select: [source: CitationSource] }>();
</script>

<template>
  <TooltipProvider :delay-duration="250" :ignore-non-keyboard-focus="true">
    <Tooltip>
      <TooltipTrigger as-child>
        <button type="button" :data-testid="testId" :data-citation-n="source.n" :data-evidence-id="source.evidenceId"
          :aria-label="'查看证据 ' + source.n + ' ' + sanitizeDisplayText(source.title)"
          class="inline-flex rounded border border-primary/25 bg-primary/5 px-1.5 py-0.5 align-baseline text-xs font-medium leading-tight text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="emit('select', source)">[{{ source.n }}]</button>
      </TooltipTrigger>
      <TooltipContent :side-offset="6" class="w-72 max-w-[calc(100vw-2rem)] space-y-1.5 break-words p-3" :data-testid="'citation-preview-' + source.n">
        <p class="font-semibold">[{{ source.n }}] {{ sanitizeDisplayText(source.title) }}</p>
        <p class="text-xs text-muted-foreground">{{ sanitizeDisplayText(source.source) }} · {{ sanitizeDisplayText(source.asOf) }}</p>
        <p class="line-clamp-4 text-xs leading-relaxed">{{ sanitizeDisplayText(source.summary) || '暂无摘要' }}</p>
        <p class="text-xs text-muted-foreground">点击查看冻结证据</p>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
