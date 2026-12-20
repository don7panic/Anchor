<script setup lang="ts">
import { Switch } from "@/components/ui/switch";
import { useAppearance } from "@/composables/useAppearance";
import { Moon, Sun } from "lucide-vue-next";
const { theme, redUp } = useAppearance();
</script>
<template>
  <div class="space-y-4 text-xs" data-testid="appearance-settings">
    <div class="flex items-center justify-between gap-2">
      <span class="font-medium">外观</span>
      <div role="group" aria-label="主题" class="flex rounded-md border bg-background p-0.5">
        <button type="button" data-testid="theme-light" aria-label="浅色" :aria-pressed="theme === 'light'" :class="theme === 'light' ? 'bg-accent text-primary' : 'text-muted-foreground'" class="rounded px-2 py-1.5" @click="theme = 'light'"><Sun class="h-4 w-4" /></button>
        <button type="button" data-testid="theme-dark" aria-label="深色" :aria-pressed="theme === 'dark'" :class="theme === 'dark' ? 'bg-accent text-primary' : 'text-muted-foreground'" class="rounded px-2 py-1.5" @click="theme = 'dark'"><Moon class="h-4 w-4" /></button>
      </div>
    </div>
    <div class="flex items-center justify-between gap-2">
      <div><p class="font-medium">红涨绿跌</p><p class="mt-1 text-[11px]"><span class="text-bull">+1.25%</span> <span class="text-bear">−1.25%</span></p></div>
      <Switch v-model="redUp" aria-label="红涨绿跌" data-testid="red-up-switch" />
    </div>
  </div>
</template>
