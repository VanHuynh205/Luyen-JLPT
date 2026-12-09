import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionsIndex } from "../../../frontend/src/core/extensions/types";
import {
  safeJsonParse,
  validateExtensionsIndex,
} from "../../../frontend/src/core/extensions/validate";

export type PackProfile = "public-open" | "personal-study";

export const EXTENSIONS_INDEX_FILE = "extensions-index.json";

export const PUBLIC_OPEN_EXTENSION_IDS: ReadonlySet<string> = new Set([
  "kanjivg-n4",
  "kanjivg-n3",
  "kanjivg-joyo",
  "radicals-edrdg",
  "dict-javi-core",
  "tokenizer-wasm",
  "pitch-n4",
  "pitch-n3",
  "audio-n4-vocab",
  "audio-n3-vocab",
]);

export const PUBLIC_OPEN_LICENSES: ReadonlySet<string> = new Set([
  "CC-BY-4.0",
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "BSD-3-Clause",
  "MIT",
  "Unicode-3.0",
]);

const NEMO_PATTERN = /(?:^|[^a-z])nemo(?:[^a-z]|$)|voicevox/i;

function collectPublicOpenErrors(indexPath: string, raw: unknown): string[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  const packs = (raw as { packs?: unknown }).packs;
  if (!Array.isArray(packs)) return [];

  const errors: string[] = [];
  for (let i = 0; i < packs.length; i++) {
    const pack = packs[i];
    if (typeof pack !== "object" || pack === null || Array.isArray(pack)) {
      continue;
    }
    const { id, access, license, url } = pack as Record<string, unknown>;
    const prefix = `${indexPath}: packs[${i}]`;

    if (typeof id === "string" && !PUBLIC_OPEN_EXTENSION_IDS.has(id)) {
      errors.push(`${prefix}.id "${id}" is not allowed in public-open profile`);
    }
    if (
      (typeof id === "string" && NEMO_PATTERN.test(id)) ||
      (typeof url === "string" && NEMO_PATTERN.test(url))
    ) {
      errors.push(
        `${prefix} references a VOICEVOX Nemo pack, which is not allowed in public-open profile`,
      );
    }
    if (typeof access === "string" && access !== "public") {
      errors.push(
        `${prefix}.access "${access}" is not allowed in public-open profile`,
      );
    }
    if (typeof license === "string" && !PUBLIC_OPEN_LICENSES.has(license)) {
      errors.push(
        `${prefix}.license "${license}" is not allowed in public-open profile`,
      );
    }
  }
  return errors;
}

function isLocalExamExtensionUrl(url: string): boolean {
  if (url.startsWith("/packs/extensions/")) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" &&
      !parsed.username &&
      !parsed.password &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

function collectPersonalStudyErrors(indexPath: string, raw: unknown): string[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  const packs = (raw as { packs?: unknown }).packs;
  if (!Array.isArray(packs)) return [];

  const errors: string[] = [];
  for (let i = 0; i < packs.length; i++) {
    const pack = packs[i];
    if (typeof pack !== "object" || pack === null || Array.isArray(pack)) {
      continue;
    }
    const { id, access, url } = pack as Record<string, unknown>;
    if (id !== "audio-n4-exams") continue;
    const prefix = `${indexPath}: packs[${i}]`;
    if (access !== "public") {
      errors.push(
        `${prefix}.access "${String(access)}" is not allowed for audio-n4-exams in personal-study (expected "public")`,
      );
    }
    if (typeof url !== "string" || !isLocalExamExtensionUrl(url)) {
      errors.push(
        `${prefix}.url "${String(url)}" is not allowed for audio-n4-exams in personal-study (expected /packs/extensions/... or loopback http://localhost / http://127.0.0.1)`,
      );
    }
  }
  return errors;
}

function validateExtensionsIndexForProfile(
  indexLabel: string,
  raw: unknown,
  profile: PackProfile,
): string[] {
  const errors: string[] = [];
  const checked = validateExtensionsIndex(raw, {
    allowLocalhost: profile === "personal-study",
  });
  if (!checked.ok) {
    errors.push(
      `${indexLabel}: ${checked.error.code} (${checked.error.detail})`,
    );
  }
  if (profile === "public-open") {
    errors.push(...collectPublicOpenErrors(indexLabel, raw));
  } else {
    errors.push(...collectPersonalStudyErrors(indexLabel, raw));
  }
  return errors;
}

export function writeExtensionsIndex(
  outDir: string,
  index: ExtensionsIndex,
  options?: { profile?: PackProfile },
): void {
  const profile: PackProfile = options?.profile ?? "public-open";
  const errors = validateExtensionsIndexForProfile(
    EXTENSIONS_INDEX_FILE,
    index,
    profile,
  );
  if (errors.length > 0) {
    throw new Error(`Invalid extensions-index.json: ${errors.join("; ")}`);
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, EXTENSIONS_INDEX_FILE),
    `${JSON.stringify(index, null, 2)}\n`,
    "utf8",
  );
}

export function verifyExtensionsIndex(
  root: string,
  options?: { profile?: PackProfile },
): string[] {
  const profile: PackProfile = options?.profile ?? "public-open";
  const indexPath = join(root, "frontend/public/packs", EXTENSIONS_INDEX_FILE);
  if (!existsSync(indexPath)) return [];
  try {
    const raw = safeJsonParse(readFileSync(indexPath, "utf8"));
    return validateExtensionsIndexForProfile(indexPath, raw, profile);
  } catch (error) {
    return [
      `${indexPath}: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
}
