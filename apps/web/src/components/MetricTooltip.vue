<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { lookupMetricHelp } from "@/utils/finance-glossary";
import { HelpCircle } from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{ label: string }>();
const help = computed(() => lookupMetricHelp(props.label));
</script>

<template>
  <TooltipProvider v-if="help" :delay-duration="200">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          type="button"
          :aria-label="'解释指标 ' + label"
          class="inline-flex items-center gap-1 text-left underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span>{{ label }}</span>
          <HelpCircle class="size-3 shrink-0 text-muted-foreground/70" />
        </button>
      </TooltipTrigger>
      <TooltipContent :side-offset="6" class="w-64 max-w-[calc(100vw-2rem)] space-y-1 p-3 text-xs leading-relaxed">
        <p class="font-semibold text-foreground">{{ help.title }}</p>
        <p class="text-muted-foreground">{{ help.summary }}</p>
        <p v-if="help.anchor" class="border-t pt-1 text-[11px] text-primary">{{ help.anchor }}</p>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
  <span v-else>{{ label }}</span>
</template>
