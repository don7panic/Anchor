<script setup lang="ts">
import AppearanceSettings from "@/components/AppearanceSettings.vue";
import Button from "@/components/ui/Button.vue";
import { Separator } from "@/components/ui/separator";
import { Database } from "lucide-vue-next";
defineProps<{
  environment: { tone: "ok" | "warn" | "error"; label: string };
}>();
const emit = defineEmits<{ openSettings: []; openOnboarding: [] }>();
</script>
<template>
  <aside data-testid="research-context" class="hidden w-64 shrink-0 flex-col border-l bg-card/75 xl:flex print:hidden">
    <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
      <div class="space-y-3">
        <h3 class="text-xs font-semibold">本地环境</h3>
        <button type="button" class="flex w-full items-center gap-2 rounded-md border bg-background px-3 py-2.5 text-left text-xs" @click="emit('openOnboarding')"><span class="h-2 w-2 shrink-0 rounded-full" :class="environment.tone === 'ok' ? 'bg-emerald-600' : environment.tone === 'warn' ? 'bg-amber-500' : 'bg-destructive'" />{{ environment.label }}</button>
        <Button variant="ghost" class="w-full justify-start text-xs" @click="emit('openSettings')"><Database class="h-4 w-4" />配置数据源</Button>
      </div>
      <Separator />
      <AppearanceSettings />
    </div>
  </aside>
</template>
