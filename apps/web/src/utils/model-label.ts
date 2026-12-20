import type { ModelCatalog } from "@anchor/shared";

function optionLabel(select: ModelCatalog["model"] | undefined, id: string): string {
  return (
    select?.options
      .flatMap((option) => ("options" in option ? option.options : [option]))
      .find((option) => option.value === id)?.name ?? id
  );
}

export function modelConfigLabel(
  catalog: ModelCatalog | null | undefined,
  modelId: string | undefined,
  effortId: string | undefined,
): string {
  if (modelId === undefined) return "模型未记录/待确认";
  const model = optionLabel(catalog?.model, modelId);
  const effort =
    effortId === undefined
      ? undefined
      : optionLabel(
          catalog?.model.currentValue === modelId ? catalog?.effort : undefined,
          effortId,
        );
  return effort === undefined ? model : `${model} · ${effort}`;
}
