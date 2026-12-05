import { LEVELS } from "../content/types";
import { isVersion } from "../content/validate";
import type { Result } from "../result";
import {
  EXTENSION_PACK_IDS,
  type ExtensionAccess,
  type ExtensionFormat,
  type ExtensionsIndex,
} from "./types";

export const MAX_EXTENSION_BYTES = 104_857_600;

const SHA256 = /^[a-f0-9]{64}$/;
const ENTRY_PATH = /^[a-z0-9][a-z0-9/_.-]{0,199}$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ACCESS_VALUES: readonly ExtensionAccess[] = ["public", "private-signed"];
const FORMAT_VALUES: readonly ExtensionFormat[] = [
  "json",
  "json-gzip",
  "tar-opus",
];

export type ExtensionsIndexError = {
  code: "schema" | "unsafe-url" | "size-limit";
  detail: string;
};

type Row = Record<string, unknown>;

function isRecord(value: unknown): value is Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function safeJsonParse<T = unknown>(text: string, maxDepth = 16): T {
  const parsed: unknown = JSON.parse(text, (key, value: unknown) => {
    if (FORBIDDEN_KEYS.has(key)) return undefined;
    return value;
  });

  // Iteratively verify nesting depth <= maxDepth to avoid stack overflow or deeply nested payloads.
  const stack: Array<{ value: unknown; depth: number }> = [
    { value: parsed, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { value, depth } = current;
    if (typeof value !== "object" || value === null) continue;
    if (depth > maxDepth) {
      throw new Error(`JSON nesting depth exceeds maximum (${maxDepth})`);
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "object" && item !== null) {
          stack.push({ value: item, depth: depth + 1 });
        }
      }
    } else {
      for (const key of Object.keys(value)) {
        const child = (value as Row)[key];
        if (typeof child === "object" && child !== null) {
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }
  return parsed as T;
}

export function isSafeEntryPath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0) return false;
  if (
    path.includes("\0") ||
    path.includes("\\") ||
    path.includes("//") ||
    path.startsWith("/") ||
    path.includes("..")
  ) {
    return false;
  }
  return ENTRY_PATH.test(path);
}

export function isAllowedExtensionUrl(
  url: string,
  allowLocalhost = false,
): boolean {
  if (typeof url !== "string" || url.length === 0 || url.includes("\0")) {
    return false;
  }
  if (url.startsWith("/packs/extensions/")) {
    const rest = url.slice("/packs/extensions/".length);
    return isSafeEntryPath(rest);
  }
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") return true;
    if (
      allowLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function fail(
  code: ExtensionsIndexError["code"],
  detail: string,
): Result<never, ExtensionsIndexError> {
  return { ok: false, error: { code, detail } };
}

export function validateExtensionsIndex(
  raw: unknown,
  options?: { allowLocalhost?: boolean },
): Result<ExtensionsIndex, ExtensionsIndexError> {
  const allowLocalhost = options?.allowLocalhost === true;
  if (!isRecord(raw)) return fail("schema", "index");
  if (!isVersion(raw.version)) return fail("schema", "version");
  if (
    !isNonEmptyString(raw.updatedAt) ||
    Number.isNaN(Date.parse(raw.updatedAt))
  ) {
    return fail("schema", "updatedAt");
  }
  if (!Array.isArray(raw.packs)) return fail("schema", "packs");

  const seenIds = new Set<string>();
  for (let i = 0; i < raw.packs.length; i++) {
    const entry: unknown = raw.packs[i];
    const path = `packs[${i}]`;
    if (!isRecord(entry)) return fail("schema", path);

    if (
      typeof entry.id !== "string" ||
      !EXTENSION_PACK_IDS.some((id) => id === entry.id)
    ) {
      return fail("schema", `${path}.id`);
    }
    if (seenIds.has(entry.id)) {
      return fail("schema", `${path}.id (duplicate)`);
    }
    seenIds.add(entry.id);

    if (!isVersion(entry.version)) return fail("schema", `${path}.version`);
    if (
      entry.level !== "all" &&
      !LEVELS.some((level) => level === entry.level)
    ) {
      return fail("schema", `${path}.level`);
    }
    if (!ACCESS_VALUES.some((access) => access === entry.access)) {
      return fail("schema", `${path}.access`);
    }
    if (
      typeof entry.url !== "string" ||
      !isAllowedExtensionUrl(entry.url, allowLocalhost)
    ) {
      return fail("unsafe-url", `${path}.url`);
    }
    // Relative /packs/extensions/ URLs are only allowed for public metadata packs.
    if (
      entry.access === "private-signed" &&
      entry.url.startsWith("/packs/extensions/")
    ) {
      return fail("unsafe-url", `${path}.url`);
    }
    if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)) {
      return fail("schema", `${path}.sha256`);
    }
    if (!isNonNegInt(entry.sizeBytes)) {
      return fail("schema", `${path}.sizeBytes`);
    }
    if (entry.sizeBytes > MAX_EXTENSION_BYTES) {
      return fail("size-limit", `${path}.sizeBytes`);
    }
    if (!isNonNegInt(entry.uncompressedSizeBytes)) {
      return fail("schema", `${path}.uncompressedSizeBytes`);
    }
    if (entry.uncompressedSizeBytes > MAX_EXTENSION_BYTES) {
      return fail("size-limit", `${path}.uncompressedSizeBytes`);
    }
    if (!FORMAT_VALUES.some((format) => format === entry.format)) {
      return fail("schema", `${path}.format`);
    }
    if (!isNonEmptyString(entry.license)) {
      return fail("schema", `${path}.license`);
    }
    if (!isNonEmptyString(entry.descriptionVi)) {
      return fail("schema", `${path}.descriptionVi`);
    }
  }

  return { ok: true, value: raw as unknown as ExtensionsIndex };
}
