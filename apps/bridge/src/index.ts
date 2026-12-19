import { WORKBENCH_SCHEMA_VERSION } from "@anchor/shared";

export function bridgeInfo() {
  return { name: "anchor-bridge", schemaVersion: WORKBENCH_SCHEMA_VERSION };
}
