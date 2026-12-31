<script setup lang="ts">
import { useAppearance } from "@/composables/useAppearance";
import { Monitor, Moon, Sun } from "lucide-vue-next";
const { theme, redUp } = useAppearance();
</script>
<template>
  <div class="space-y-6 text-xs" data-testid="appearance-settings">
    <section class="space-y-3">
      <div>
        <h2 class="text-sm font-semibold text-foreground">主题外观</h2>
        <p class="mt-0.5 text-xs text-muted-foreground">选择适合长时间阅读研报与行情数据的界面色调。</p>
      </div>
      <div role="group" aria-label="主题" class="grid gap-3.5 sm:grid-cols-3">
        <button
          type="button"
          data-testid="theme-light"
          aria-label="浅色"
          :aria-pressed="theme === 'light'"
          class="mercury-card-interactive group flex flex-col gap-3 rounded-2xl border p-4 text-left"
          :class="
            theme === 'light'
              ? 'border-primary/60 bg-accent/55 ring-1 ring-primary/20'
              : 'border-border/75 bg-card hover:bg-muted/25'
          "
          @click="theme = 'light'"
        >
          <div class="flex h-16 w-full overflow-hidden rounded-xl border border-[#e4e0d8] bg-[#FAF8F4] p-2">
            <div class="w-9 shrink-0 space-y-1.5 border-r border-[#e4e0d8] pr-2">
              <div class="h-1.5 w-full rounded-full bg-[#17635D]" />
              <div class="h-1 w-4/5 rounded-full bg-[#cbc5ba]" />
              <div class="h-1 w-3/5 rounded-full bg-[#e0dbd2]" />
            </div>
            <div class="flex-1 pl-2">
              <div class="h-full space-y-1.5 rounded-lg border border-[#eae6de] bg-white p-1.5 shadow-sm">
                <div class="flex items-center justify-between">
                  <div class="h-1.5 w-1/2 rounded-full bg-[#151a23]/80" />
                  <div class="h-1.5 w-4 rounded-full bg-[#17635D]/75" />
                </div>
                <div class="h-1 w-4/5 rounded-full bg-[#d6d1c7]" />
                <div class="h-1 w-2/3 rounded-full bg-[#e9e5dd]" />
              </div>
            </div>
          </div>
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Sun class="h-3.5 w-3.5 text-[#17635D]" /> 温润浅色
            </span>
            <span v-if="theme === 'light'" class="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">当前使用</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="theme-dark"
          aria-label="深色"
          :aria-pressed="theme === 'dark'"
          class="mercury-card-interactive group flex flex-col gap-3 rounded-2xl border p-4 text-left"
          :class="
            theme === 'dark'
              ? 'border-primary/60 bg-accent/55 ring-1 ring-primary/20'
              : 'border-border/75 bg-card hover:bg-muted/25'
          "
          @click="theme = 'dark'"
        >
          <div class="flex h-16 w-full overflow-hidden rounded-xl border border-[#262b33] bg-[#0E1015] p-2">
            <div class="w-9 shrink-0 space-y-1.5 border-r border-[#222730] pr-2">
              <div class="h-1.5 w-full rounded-full bg-[#36BFAD]" />
              <div class="h-1 w-4/5 rounded-full bg-[#363e4d]" />
              <div class="h-1 w-3/5 rounded-full bg-[#262c38]" />
            </div>
            <div class="flex-1 pl-2">
              <div class="h-full space-y-1.5 rounded-lg border border-[#262c38] bg-[#15181F] p-1.5">
                <div class="flex items-center justify-between">
                  <div class="h-1.5 w-1/2 rounded-full bg-[#eef1f8]/85" />
                  <div class="h-1.5 w-4 rounded-full bg-[#36BFAD]/80" />
                </div>
                <div class="h-1 w-4/5 rounded-full bg-[#3a4354]" />
                <div class="h-1 w-2/3 rounded-full bg-[#282f3d]" />
              </div>
            </div>
          </div>
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Moon class="h-3.5 w-3.5 text-[#36BFAD]" /> 深色终端
            </span>
            <span v-if="theme === 'dark'" class="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">当前使用</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="theme-system"
          aria-label="跟随系统"
          :aria-pressed="theme === 'system'"
          class="mercury-card-interactive group flex flex-col gap-3 rounded-2xl border p-4 text-left"
          :class="
            theme === 'system'
              ? 'border-primary/60 bg-accent/55 ring-1 ring-primary/20'
              : 'border-border/75 bg-card hover:bg-muted/25'
          "
          @click="theme = 'system'"
        >
          <div class="grid h-16 w-full grid-cols-2 overflow-hidden rounded-xl border border-border/80">
            <div class="flex flex-col gap-1.5 bg-[#FAF8F4] p-2">
              <div class="h-1.5 w-3/4 rounded-full bg-[#17635D]" />
              <div class="h-full space-y-1 rounded-md border border-[#eae6de] bg-white p-1.5">
                <div class="h-1.5 w-2/3 rounded-full bg-[#151a23]/80" />
                <div class="h-1 w-4/5 rounded-full bg-[#d6d1c7]" />
              </div>
            </div>
            <div class="flex flex-col gap-1.5 border-l border-[#262b33] bg-[#0E1015] p-2">
              <div class="h-1.5 w-3/4 rounded-full bg-[#36BFAD]" />
              <div class="h-full space-y-1 rounded-md border border-[#262c38] bg-[#15181F] p-1.5">
                <div class="h-1.5 w-2/3 rounded-full bg-[#eef1f8]/85" />
                <div class="h-1 w-4/5 rounded-full bg-[#3a4354]" />
              </div>
            </div>
          </div>
          <div class="flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Monitor class="h-3.5 w-3.5 text-primary" /> 跟随系统
            </span>
            <span v-if="theme === 'system'" class="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">当前使用</span>
          </div>
        </button>
      </div>
    </section>

    <section class="space-y-3 border-t border-border/60 pt-5">
      <div>
        <h2 class="text-sm font-semibold text-foreground">行情涨跌色习惯</h2>
        <p class="mt-0.5 text-xs text-muted-foreground">
          同步应用于自选股报价、研报行情卡片及涨跌幅指标。
        </p>
      </div>

      <div role="group" aria-label="行情涨跌色习惯" class="grid gap-3.5 sm:grid-cols-2">
        <button
          type="button"
          data-testid="red-up-option-cn"
          :aria-pressed="redUp"
          class="mercury-card-interactive flex flex-col gap-2.5 rounded-2xl border p-4 text-left"
          :class="
            redUp
              ? 'border-primary/60 bg-accent/55 ring-1 ring-primary/20'
              : 'border-border/75 bg-card hover:bg-muted/25'
          "
          @click="redUp = true"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="space-y-0.5">
              <p class="text-xs font-semibold text-foreground">A 股 / 港股习惯</p>
              <p class="text-[11px] text-muted-foreground">红涨绿跌</p>
            </div>
            <span v-if="redUp" class="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">当前使用</span>
          </div>
          <div class="flex items-center justify-between rounded-xl border border-border/50 bg-muted/35 px-3 py-1.5 font-mono text-xs font-semibold tabular-nums">
            <span class="text-[#c8333a] dark:text-[#f27c7e]">+2.48%</span>
            <span class="text-[#0f7a53] dark:text-[#4cd49c]">−1.25%</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="red-up-option-us"
          :aria-pressed="!redUp"
          class="mercury-card-interactive flex flex-col gap-2.5 rounded-2xl border p-4 text-left"
          :class="
            !redUp
              ? 'border-primary/60 bg-accent/55 ring-1 ring-primary/20'
              : 'border-border/75 bg-card hover:bg-muted/25'
          "
          @click="redUp = false"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="space-y-0.5">
              <p class="text-xs font-semibold text-foreground">美股国际习惯</p>
              <p class="text-[11px] text-muted-foreground">绿涨红跌</p>
            </div>
            <span v-if="!redUp" class="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">当前使用</span>
          </div>
          <div class="flex items-center justify-between rounded-xl border border-border/50 bg-muted/35 px-3 py-1.5 font-mono text-xs font-semibold tabular-nums">
            <span class="text-[#0f7a53] dark:text-[#4cd49c]">+2.48%</span>
            <span class="text-[#c8333a] dark:text-[#f27c7e]">−1.25%</span>
          </div>
        </button>
      </div>
    </section>
  </div>
</template>
