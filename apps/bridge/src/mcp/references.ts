// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
//
// Ported from TauricResearch/TradingAgents (src/tools/references.ts)
// at commit 1d94c9c3a81567987d56b14b093f98fa995b71cd.
// Modifications for Anchor:
// - Updated evidence ID pattern to /^ev_[0-9a-f]{8}$/.
// - Removed engine-specific run/step (`at`), `pending`, and `localOnly` checks.
// - Simplified `ReferenceSource` to read persisted payloads directly by `evidenceId`
//   (with `createRepositoryReferenceSource` adapter for `AnchorRepository`).
// - Converted resolution failures into structured `ReferenceResolutionError` throws,
//   including explicit rejection of malformed/non-compliant `ref` IDs.

import type { EvidenceRecord } from "@anchor/shared";
import type { AnchorRepository } from "../db/repository.js";

/** A recorded evidence's id: ev_<8hex>. */
export const ID = /^ev_[0-9a-f]{8}$/;

const STEP = String.raw`\[-?\d+\]|\[(?:-?\d+)?:(?:-?\d+)?\]`;

/** A path into a result: fields, [N] indexes and [a:b] slices, such as closes[-60:] or periods[0].lines. */
export const PATH = new RegExp(
  String.raw`^(?:[A-Za-z_][A-Za-z0-9_]*|${STEP})(?:\.[A-Za-z_][A-Za-z0-9_]*|${STEP})*$`,
);

/** The longest name a series, or a result referenced whole, may be given. */
export const NAME_CHARS = 40;

const PART = /(?:^|\.)([A-Za-z_][A-Za-z0-9_]*)|\[(-?\d+)\]|\[((?:-?\d+)?):((?:-?\d+)?)\]/g;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Where references read persisted raw payloads from, scoped to a single research session. */
export type ReferenceSource = {
  payload(id: string): { payload: unknown; source?: string; kind?: string } | undefined;
  /** Full trusted record for tools that must validate native provider provenance. */
  record?(id: string): EvidenceRecord | undefined;
};

export type ReferenceErrorCode =
  | "INVALID_EVIDENCE_ID"
  | "EVIDENCE_NOT_FOUND"
  | "INVALID_PATH"
  | "PATH_NOT_FOUND"
  | "INDEX_OUT_OF_BOUNDS"
  | "EMPTY_SLICE"
  | "INVALID_REFERENCE";

export interface ReferenceResolutionErrorOptions {
  code: ReferenceErrorCode;
  evidenceId?: string | undefined;
  path?: string | undefined;
}

export class ReferenceResolutionError extends Error {
  readonly code: ReferenceErrorCode;
  readonly evidenceId?: string | undefined;
  readonly path?: string | undefined;

  constructor(message: string, options: ReferenceResolutionErrorOptions) {
    super(message);
    this.name = "ReferenceResolutionError";
    this.code = options.code;
    if (options.evidenceId !== undefined) {
      this.evidenceId = options.evidenceId;
    }
    if (options.path !== undefined) {
      this.path = options.path;
    }
  }
}

/** Creates a session-scoped `ReferenceSource` backed by `AnchorRepository.getEvidence`. */
export function createRepositoryReferenceSource(
  repository: Pick<AnchorRepository, "getEvidence">,
  sessionId: string,
): ReferenceSource {
  return {
    record(id: string) {
      return repository.getEvidence(sessionId, id) ?? undefined;
    },
    payload(id: string) {
      const record = repository.getEvidence(sessionId, id);
      return record
        ? { payload: record.rawPayload, source: record.source, kind: record.kind }
        : undefined;
    },
  };
}

/**
 * How a reference to evidence `id`'s data at `path` ("closes", "closes[-60:]", or none for all of it)
 * is written: the one place the syntax the model reads and writes is spelled.
 */
export function referenceTo(id: string, path?: string): string {
  return JSON.stringify(path ? { ref: id, path } : { ref: id });
}

/** References as the agents' instructions show them: a column, and one value of it. */
export const REFERENCE_EXAMPLES = {
  column: referenceTo("ev_a1b2c3d4", "closes"),
  value: referenceTo("ev_a1b2c3d4", "closes[-1]"),
};

/** A reference in arguments: `ref` with an optional `path`, or a whole result's `ref` with a `label`. */
type Reference = {
  ref: string;
  path?: string | undefined;
  label?: string | undefined;
};

export interface ResolvedReferences {
  value: unknown;
  inputs: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function meantAsReference(
  value: unknown,
): value is { ref: unknown; path?: unknown; label?: unknown } {
  return isPlainRecord(value) && Object.hasOwn(value, "ref");
}

function parseReference(value: { ref: unknown; path?: unknown; label?: unknown }): Reference {
  if (typeof value.ref !== "string" || !ID.test(value.ref)) {
    throw new ReferenceResolutionError(
      `${JSON.stringify(value)}: invalid evidence ID "${String(value.ref)}"; expected format ev_<8hex> (e.g., ${REFERENCE_EXAMPLES.column})`,
      {
        code: "INVALID_EVIDENCE_ID",
        evidenceId: typeof value.ref === "string" ? value.ref : undefined,
        path: typeof value.path === "string" ? value.path : undefined,
      },
    );
  }

  const ref = value.ref;
  const extra = Object.keys(value).filter((key) => !["ref", "path", "label"].includes(key));
  const pathText = typeof value.path === "string" ? value.path : undefined;
  const instead = referenceTo(ref, pathText);

  if (extra.length > 0) {
    throw new ReferenceResolutionError(
      `${JSON.stringify(value)}: a reference holds ref and a path or a label, so ${extra.join(", ")} cannot go in it; write ${instead}, which brings the result's own data`,
      { code: "INVALID_REFERENCE", evidenceId: ref, path: pathText },
    );
  }

  if (value.path !== undefined && value.label !== undefined) {
    throw new ReferenceResolutionError(
      `${JSON.stringify(value)}: a label names a whole result, not part of one; write ${instead}`,
      { code: "INVALID_REFERENCE", evidenceId: ref, path: pathText },
    );
  }

  if (value.path !== undefined && typeof value.path !== "string") {
    throw new ReferenceResolutionError(
      `${JSON.stringify(value)}: a reference's path is text, such as ${REFERENCE_EXAMPLES.column}; write ${referenceTo(ref)} for the whole result`,
      { code: "INVALID_PATH", evidenceId: ref },
    );
  }

  if (
    value.label !== undefined &&
    (typeof value.label !== "string" || !value.label.trim() || value.label.length > NAME_CHARS)
  ) {
    throw new ReferenceResolutionError(
      `${JSON.stringify(value)}: a label is a name of 1 to ${NAME_CHARS} characters, such as {"ref":"${ref}","label":"NVDA"}`,
      { code: "INVALID_REFERENCE", evidenceId: ref },
    );
  }

  return {
    ref,
    ...(typeof value.path === "string" ? { path: value.path } : {}),
    ...(typeof value.label === "string" ? { label: value.label } : {}),
  };
}

/**
 * Resolves an optional dot/index/slice path against an evidence payload.
 * Throws `ReferenceResolutionError` on invalid ID, invalid path syntax, missing field,
 * out-of-bounds index, or empty slice.
 */
export function resolveEvidencePath(
  evidenceId: string,
  payload: unknown,
  rawPath?: string,
): unknown {
  if (!ID.test(evidenceId)) {
    throw new ReferenceResolutionError(
      `Invalid evidence ID "${evidenceId}"; expected format ev_<8hex>`,
      { code: "INVALID_EVIDENCE_ID", evidenceId, path: rawPath },
    );
  }

  // A path written with a leading dot (.closes) is read as without it.
  const path = (rawPath ?? "").replace(/^\./, "");
  if (rawPath !== undefined && rawPath.length > 0 && path.length === 0) {
    throw new ReferenceResolutionError(
      `${referenceTo(evidenceId, rawPath)}: invalid path "${rawPath}"; expected fields, [N] indexes or [a:b] slices such as ${REFERENCE_EXAMPLES.column}`,
      { code: "INVALID_PATH", evidenceId, path: rawPath },
    );
  }
  if (path && !PATH.test(path)) {
    throw new ReferenceResolutionError(
      `${referenceTo(evidenceId, rawPath)}: invalid path "${rawPath}"; a reference path uses fields, [N] indexes and [a:b] slices, such as ${REFERENCE_EXAMPLES.column}, ${REFERENCE_EXAMPLES.value} or ${referenceTo("ev_a1b2c3d4", "closes[-60:]")}`,
      { code: "INVALID_PATH", evidenceId, path: rawPath },
    );
  }

  let value: unknown = payload;
  let walked = "";
  const where = () => (walked ? `${walked} in ${evidenceId}` : evidenceId);

  for (const [, field, index, from, to] of path.matchAll(PART)) {
    if (from !== undefined && to !== undefined) {
      // A list by its values, a text by its characters.
      if (!Array.isArray(value) && typeof value !== "string") {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: ${where()} is not a list or a text to slice`,
          { code: "INVALID_PATH", evidenceId, path: rawPath },
        );
      }
      const part = value.slice(
        from === "" ? undefined : Number(from),
        to === "" ? undefined : Number(to),
      );
      if (part.length === 0) {
        const size =
          typeof value === "string" ? `${value.length} characters` : `${value.length} values`;
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: the slice [${from}:${to}] of ${where()} (${size}) is empty`,
          { code: "EMPTY_SLICE", evidenceId, path: rawPath },
        );
      }
      value = part;
      walked += `[${from}:${to}]`;
      continue;
    }

    if (field !== undefined) {
      if (Array.isArray(value)) {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: ${where()} is a list, not a record with fields; use an index such as [0]`,
          { code: "PATH_NOT_FOUND", evidenceId, path: rawPath },
        );
      }
      if (value === null || typeof value !== "object") {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: ${where()} is a single value, with no fields`,
          { code: "PATH_NOT_FOUND", evidenceId, path: rawPath },
        );
      }
      if (FORBIDDEN_KEYS.has(field) || !Object.hasOwn(value, field)) {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: ${where()} has no field ${field}; its fields are ${Object.keys(value).join(", ")}`,
          { code: "PATH_NOT_FOUND", evidenceId, path: rawPath },
        );
      }
      value = (value as Record<string, unknown>)[field];
      walked += walked ? `.${field}` : field;
    } else {
      const n = Number(index);
      if (!Array.isArray(value)) {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: ${where()} is not a list to index`,
          { code: "INVALID_PATH", evidenceId, path: rawPath },
        );
      }
      const position = n < 0 ? value.length + n : n;
      if (position < 0 || position >= value.length) {
        throw new ReferenceResolutionError(
          `${referenceTo(evidenceId, rawPath)}: index ${n} is outside ${where()} (${value.length} values)`,
          { code: "INDEX_OUT_OF_BOUNDS", evidenceId, path: rawPath },
        );
      }
      value = value[position];
      walked += `[${n}]`;
    }
  }

  return value;
}

function lookUp(reference: Reference, source: ReferenceSource, inputs: Set<string>): unknown {
  const id = reference.ref;
  const found = source.payload(id);
  if (!found) {
    throw new ReferenceResolutionError(
      `${JSON.stringify(reference)}: evidence ${id} was not found in the current session`,
      { code: "EVIDENCE_NOT_FOUND", evidenceId: id, path: reference.path },
    );
  }

  let value = resolveEvidencePath(id, found.payload, reference.path);

  if (reference.label !== undefined) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new ReferenceResolutionError(
        `${JSON.stringify(reference)}: ${id} is not a record a label can name; write ${referenceTo(id)}`,
        { code: "INVALID_REFERENCE", evidenceId: id },
      );
    }
    value = { ...value, label: reference.label };
  }

  inputs.add(id);
  return value;
}

/**
 * Recursively resolves every `{"ref": "ev_<8hex>", "path"?: "..."}` reference in `args`
 * against the session-scoped `source`. Throws `ReferenceResolutionError` on any invalid
 * evidence ID, missing evidence, invalid path, out-of-bounds index, or empty slice.
 */
export function resolveReferences(args: unknown, source: ReferenceSource): ResolvedReferences {
  const inputs = new Set<string>();

  const walk = (value: unknown, resolve = true): unknown => {
    if (Array.isArray(value)) {
      return value.map((item) => walk(item, resolve));
    }
    if (isPlainRecord(value)) {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== null && prototype !== Object.prototype) {
        throw new ReferenceResolutionError("Reference records must contain only own JSON fields", {
          code: "INVALID_REFERENCE",
        });
      }
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new ReferenceResolutionError(`Forbidden reference property "${key}"`, {
            code: "INVALID_REFERENCE",
          });
        }
      }
      if (resolve && meantAsReference(value)) {
        // Copy persisted data without interpreting embedded references.
        return walk(lookUp(parseReference(value), source, inputs), false);
      }
      const out: Record<string, unknown> = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        out[key] = walk(item, resolve);
      }
      return out;
    }
    return value;
  };

  return {
    value: walk(args),
    inputs: [...inputs],
  };
}

/** Whether `args` holds a reference anywhere (or an object meant as one). */
export function holdsReference(args: unknown): boolean {
  if (meantAsReference(args)) return true;
  if (Array.isArray(args)) return args.some(holdsReference);
  if (isPlainRecord(args)) return Object.values(args).some(holdsReference);
  return false;
}
