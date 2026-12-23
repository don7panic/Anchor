<script setup lang="ts">
import { Switch } from "@/components/ui/switch";
import { useAppearance } from "@/composables/useAppearance";
import { Moon, Sun } from "lucide-vue-next";
const { theme, redUp } = useAppearance();
</script>
<template>
  <div class="space-y-6 text-xs" data-testid="appearance-settings">
    <section class="space-y-3">
      <div>
        <h2 class="text-sm font-semibold text-foreground">主题外观</h2>
        <p class="mt-0.5 text-xs text-muted-foreground">选择适合长时间阅读研报与行情数据的界面色调。</p>
      </div>
      <div role="group" aria-label="主题" class="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          data-testid="theme-light"
          aria-label="浅色"
          :aria-pressed="theme === 'light'"
          class="group flex flex-col gap-3 rounded-xl border p-3.5 text-left transition-all"
          :class="
            theme === 'light'
              ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/20'
              : 'border-border/70 bg-card hover:border-border hover:bg-muted/30'
          "
          @click="theme = 'light'"
        >
          <div class="flex h-14 w-full overflow-hidden rounded-lg border border-slate-200 bg-[#f8f9fa] p-2">
            <div class="w-8 shrink-0 space-y-1.5 border-r border-slate-200 pr-2">
              <div class="h-1.5 w-full rounded bg-teal-700/80" />
              <div class="h-1 w-4/5 rounded bg-slate-300" />
              <div class="h-1 w-3/5 rounded bg-slate-200" />
            </div>
            <div class="flex-1 space-y-1.5 pl-2.5">
              <div class="h-2 w-1/2 rounded bg-slate-800/80" />
              <div class="h-1.5 w-4/5 rounded bg-slate-300" />
              <div class="h-1.5 w-2/3 rounded bg-slate-200" />
            </div>
          </div>
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Sun class="h-3.5 w-3.5 text-amber-500" /> 浅色纸感
            </span>
            <span v-if="theme === 'light'" class="text-[11px] font-medium text-primary">当前使用</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="theme-dark"
          aria-label="深色"
          :aria-pressed="theme === 'dark'"
          class="group flex flex-col gap-3 rounded-xl border p-3.5 text-left transition-all"
          :class="
            theme === 'dark'
              ? 'border-primary bg-primary/[0.06] ring-1 ring-primary/20'
              : 'border-border/70 bg-card hover:border-border hover:bg-muted/30'
          "
          @click="theme = 'dark'"
        >
          <div class="flex h-14 w-full overflow-hidden rounded-lg border border-slate-700 bg-[#0f1419] p-2">
            <div class="w-8 shrink-0 space-y-1.5 border-r border-slate-800 pr-2">
              <div class="h-1.5 w-full rounded bg-teal-400/80" />
              <div class="h-1 w-4/5 rounded bg-slate-700" />
              <div class="h-1 w-3/5 rounded bg-slate-800" />
            </div>
            <div class="flex-1 space-y-1.5 pl-2.5">
              <div class="h-2 w-1/2 rounded bg-slate-200/85" />
              <div class="h-1.5 w-4/5 rounded bg-slate-700" />
              <div class="h-1.5 w-2/3 rounded bg-slate-800" />
            </div>
          </div>
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Moon class="h-3.5 w-3.5 text-sky-400" /> 深色终端
            </span>
            <span v-if="theme === 'dark'" class="text-[11px] font-medium text-primary">当前使用</span>
          </div>
        </button>
      </div>
    </section>

    <section class="space-y-3 border-t border-border/60 pt-5">
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-foreground">行情涨跌色习惯</h2>
          <p class="mt-0.5 text-xs text-muted-foreground">
            同步应用于自选股报价、研报行情卡片及价格走势曲线。
          </p>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-[11px] font-medium text-muted-foreground">{{ redUp ? "红涨绿跌" : "绿涨红跌" }}</span>
          <Switch v-model="redUp" aria-label="红涨绿跌" data-testid="red-up-switch" />
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          class="flex items-center justify-between rounded-xl border p-3.5 text-left transition-all"
          :class="
            redUp
              ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/20'
              : 'border-border/70 bg-card hover:bg-muted/30'
          "
          @click="redUp = true"
        >
          <div class="space-y-0.5">
            <p class="text-xs font-semibold text-foreground">A 股 / 港股习惯</p>
            <p class="text-[11px] text-muted-foreground">红涨绿跌</p>
          </div>
          <div class="flex items-center gap-2 font-mono text-xs font-semibold tabular-nums">
            <span class="text-red-600 dark:text-red-400">+2.48%</span>
            <span class="text-emerald-600 dark:text-emerald-400">−1.25%</span>
          </div>
        </button>

        <button
          type="button"
          class="flex items-center justify-between rounded-xl border p-3.5 text-left transition-all"
          :class="
            !redUp
              ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/20'
              : 'border-border/70 bg-card hover:bg-muted/30'
          "
          @click="redUp = false"
        >
          <div class="space-y-0.5">
            <p class="text-xs font-semibold text-foreground">美股国际习惯</p>
            <p class="text-[11px] text-muted-foreground">绿涨红跌</p>
          </div>
          <div class="flex items-center gap-2 font-mono text-xs font-semibold tabular-nums">
            <span class="text-emerald-600 dark:text-emerald-400">+2.48%</span>
            <span class="text-red-600 dark:text-red-400">−1.25%</span>
          </div>
        </button>
      </div>

      <div class="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2 text-[11px]">
        <span class="text-muted-foreground">当前涨跌色实时预览</span>
        <span class="flex items-center gap-3 font-mono font-semibold tabular-nums">
          <span class="text-bull">+1.25%</span>
          <span class="text-bear">−1.25%</span>
        </span>
      </div>
    </section>
  </div>
</template>
