import { type WatchStopHandle, computed, ref, watch } from "vue";

export type ThemeMode = "light" | "dark" | "system";

const theme = ref<ThemeMode>("light");
const systemDark = ref(false);
const redUp = ref(true);
let initialized = false;
let mediaQuery: MediaQueryList | null = null;
let stopAppearanceWatch: WatchStopHandle | null = null;

function onMediaChange(event: MediaQueryListEvent): void {
  systemDark.value = event.matches;
}

export function resetAppearance(): void {
  if (mediaQuery) {
    if (typeof mediaQuery.removeEventListener === "function") {
      mediaQuery.removeEventListener("change", onMediaChange);
    } else if (typeof mediaQuery.removeListener === "function") {
      mediaQuery.removeListener(onMediaChange);
    }
    mediaQuery = null;
  }
  stopAppearanceWatch?.();
  stopAppearanceWatch = null;
  initialized = false;
  theme.value = "light";
  systemDark.value = false;
  redUp.value = true;
}

export function useAppearance() {
  if (!initialized && typeof window !== "undefined") {
    initialized = true;
    try {
      const savedTheme = localStorage.getItem("anchor.theme");
      theme.value = savedTheme === "dark" || savedTheme === "system" ? savedTheme : "light";
      redUp.value = localStorage.getItem("anchor.redUp") !== "false";
    } catch {
      /* Storage can be unavailable in private browsing. */
    }
    if (typeof window.matchMedia === "function") {
      mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      systemDark.value = mediaQuery.matches;
      if (typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", onMediaChange);
      } else if (typeof mediaQuery.addListener === "function") {
        mediaQuery.addListener(onMediaChange);
      }
    }
    stopAppearanceWatch = watch(
      [theme, systemDark, redUp],
      () => {
        const root = document.documentElement;
        const dark = theme.value === "dark" || (theme.value === "system" && systemDark.value);
        if (root.classList.contains("dark") !== dark) {
          // Switch foreground and background tokens together before restoring transitions.
          root.dataset.themeChanging = "true";
          root.classList.toggle("dark", dark);
          root.getBoundingClientRect();
          delete root.dataset.themeChanging;
        }
        root.dataset.redUp = String(redUp.value);
        try {
          localStorage.setItem("anchor.theme", theme.value);
          localStorage.setItem("anchor.redUp", String(redUp.value));
        } catch {
          /* Keep the in-memory preference. */
        }
      },
      { immediate: true, flush: "sync" },
    );
  }
  return {
    theme,
    redUp,
    isDark: computed(
      () => theme.value === "dark" || (theme.value === "system" && systemDark.value),
    ),
  };
}
