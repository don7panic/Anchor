<script setup lang="ts">
import Badge from "@/components/ui/Badge.vue";
import Collapsible from "@/components/ui/Collapsible.vue";
import Tabs, { type TabItem } from "@/components/ui/Tabs.vue";
import type { WorkbenchEvent } from "@anchor/shared";
import { ChevronDown, Terminal } from "lucide-vue-next";
import { ref } from "vue";

interface Props {
  rawTrace: string;
  thoughtTrace?: string;
  events: readonly WorkbenchEvent[];
  defaultOpen?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  thoughtTrace: "",
  defaultOpen: false,
});

const isOpen = ref(props.defaultOpen);
const activeTab = ref("output");

const tabs: TabItem[] = [
  { value: "output", label: "原始输出流" },
  { value: "thought", label: "推理过程" },
  { value: "events", label: "事件日志" },
];
</script>

<template>
  <div
    data-testid="raw-trace-drawer"
    class="rounded-xl border bg-muted/20 px-4 py-2.5 text-foreground"
  >
    <Collapsible v-model:open="isOpen" :default-open="defaultOpen">
      <template #trigger="{ open: triggerOpen }">
        <div
          data-testid="raw-trace-toggle"
          class="flex w-full items-center justify-between gap-2 py-0.5"
        >
          <span class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Terminal class="h-3.5 w-3.5" />
            <span>原始输出与运行明细</span>
          </span>
          <div class="flex items-center gap-2">
            <Badge variant="outline" class="px-1.5 py-0 text-[10px] font-normal">
              {{ events.length }} 条事件
            </Badge>
            <ChevronDown
              class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200"
              :class="{ 'rotate-180': triggerOpen }"
            />
          </div>
        </div>
      </template>

      <div data-testid="raw-trace-content" class="pt-3">
        <Tabs v-model="activeTab" :items="tabs">
          <template #output>
            <pre
              data-testid="raw-trace-text"
              class="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-background p-3.5 font-mono text-xs leading-relaxed text-foreground"
            >{{ rawTrace || "暂无原始输出文本。" }}</pre>
          </template>

          <template #thought>
            <pre
              data-testid="raw-thought-text"
              class="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-background p-3.5 font-mono text-xs leading-relaxed text-muted-foreground"
            >{{ thoughtTrace || "暂无推理过程输出。" }}</pre>
          </template>

          <template #events>
            <div
              data-testid="raw-trace-events"
              class="max-h-[420px] space-y-1.5 overflow-auto rounded-lg border border-border/60 bg-background p-3 text-xs"
            >
              <p v-if="events.length === 0" class="text-muted-foreground">
                暂无结构化事件记录。
              </p>
              <div
                v-for="ev in events"
                :key="ev.seq"
                class="space-y-1 rounded-md border border-border/40 bg-muted/30 px-2.5 py-1.5 font-mono"
              >
                <div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
                  <span class="shrink-0 text-[11px] text-muted-foreground tabular-nums">#{{ ev.seq }}</span>
                  <span class="min-w-0 truncate font-medium text-foreground">{{ ev.type }}</span>
                  <span class="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground tabular-nums">{{ ev.timestamp }}</span>
                </div>
                <pre v-if="ev.type !== 'agent.delta' && ev.type !== 'run.completed' && ev.type !== 'evidence.recorded'" class="overflow-x-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-foreground/85">{{ JSON.stringify(ev, null, 2) }}</pre>
              </div>
            </div>
          </template>
        </Tabs>
      </div>
    </Collapsible>
  </div>
</template>
