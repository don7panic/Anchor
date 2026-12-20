import { computed, ref, watch } from "vue";

const theme = ref<"light" | "dark">("light");
const redUp = ref(true);
let initialized = false;

export function useAppearance() {
  if (!initialized && typeof window !== "undefined") {
    initialized = true;
    try {
      theme.value = localStorage.getItem("anchor.theme") === "dark" ? "dark" : "light";
      redUp.value = localStorage.getItem("anchor.redUp") !== "false";
    } catch {
      /* Storage can be unavailable in private browsing. */
    }
    watch(
      [theme, redUp],
      () => {
        const root = document.documentElement;
        const dark = theme.value === "dark";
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
  return { theme, redUp, isDark: computed(() => theme.value === "dark") };
}
