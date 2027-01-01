import { defineComponent, h } from "vue";
import {
  type RouteLocationNormalizedLoaded,
  type Router,
  createMemoryHistory,
  createRouter,
  createWebHistory,
  useRoute,
  useRouter,
} from "vue-router";

const EmptyView = defineComponent({
  name: "EmptyRouteView",
  render: () => h("span"),
});

export function createAppRouter(): Router {
  const history = typeof window !== "undefined" ? createWebHistory() : createMemoryHistory();
  return createRouter({
    history,
    routes: [
      { path: "/", name: "home", component: EmptyView },
      { path: "/sessions/:id", name: "session", component: EmptyView },
      { path: "/theses", name: "theses", component: EmptyView },
      { path: "/theses/:id", name: "thesis", component: EmptyView },
      { path: "/settings", redirect: "/settings/acp" },
      { path: "/settings/:tab(acp|mcp|appearance)", name: "settings", component: EmptyView },
      { path: "/:pathMatch(.*)*", redirect: "/" },
    ],
  });
}

export function useOptionalRouter(): {
  router: Router | null;
  route: RouteLocationNormalizedLoaded | null;
} {
  try {
    const router = useRouter();
    const route = useRoute();
    return { router: router ?? null, route: route ?? null };
  } catch {
    return { router: null, route: null };
  }
}
