import type { ModelCatalog } from "@anchor/shared";

const INTERNAL_TAG_SEGMENT_RE = /^(?:ZDR|DimAgent|routing\s*group(?:\s*[:：].*)?|via\s+.+)$/i;
const INTERNAL_INLINE_PARENS_RE =
  /\s*(?:\((?:ZDR|DimAgent|routing\s*group[^)]*)\)|\[(?:ZDR|DimAgent|routing\s*group[^\]]*)\])/gi;

export function cleanModelDisplayName(rawName: string): string {
  const withoutParens = rawName.replace(INTERNAL_INLINE_PARENS_RE, "").trim();
  const segments = withoutParens
    .split(/\s*[·|]\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !INTERNAL_TAG_SEGMENT_RE.test(part));
  const cleaned = segments
    .join(" · ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || rawName.trim();
}

export function isInternalModelGroupLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return true;
  return (
    INTERNAL_TAG_SEGMENT_RE.test(trimmed) || /^(?:ZDR|DimAgent|routing\s*group)/i.test(trimmed)
  );
}

function optionLabel(select: ModelCatalog["model"] | undefined, id: string): string {
  const raw =
    select?.options
      .flatMap((option) => ("options" in option ? option.options : [option]))
      .find((option) => option.value === id)?.name ?? id;
  return cleanModelDisplayName(raw);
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
