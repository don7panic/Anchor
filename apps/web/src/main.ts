import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";
import { createApp } from "vue";
import App from "./App.vue";
import "./index.css";
import { createAppRouter } from "./router";

export const WEB_SCHEMA_VERSION = WORKBENCH_SCHEMA_VERSION;

if (typeof document !== "undefined") {
  document.title = "Anchor — 本地金融研究工作台";
}

createApp(App).use(createAppRouter()).mount("#app");
