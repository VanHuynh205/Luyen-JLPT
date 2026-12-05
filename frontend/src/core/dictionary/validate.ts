import { isVersion } from "../content/validate";
import type { Result } from "../result";
import type { DictPack, DictPackError } from "./types";

const SHA256 = /^[a-f0-9]{64}$/;
const HTML_TAG = /<[^>]+>/;
const ALLOWED_SOURCES = new Set(["jmdict-vi", "wiktionary-vi"]);
const ALLOWED_JLPT = new Set(["n5", "n4", "n3", "n2", "n1"]);
const ALLOWED_WORD_CLASSES = new Set([
  "v1",
  "v2",
  "v3-suru",
  "v3-kuru",
  "adj-i",
  "adj-na",
]);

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

function hasUnsafeContent(value: string): boolean {
  return value.includes("\0") || HTML_TAG.test(value);
}

function fail(
  code: DictPackError["code"],
  detail: string,
): Result<never, DictPackError> {
  return { ok: false, error: { code, detail } };
}

export function validateDictPack(
  raw: unknown,
): Result<DictPack, DictPackError> {
  if (!isRecord(raw)) return fail("schema", "pack");
  if (raw.id !== "dict-javi-core") return fail("schema", "id");
  if (!isVersion(raw.version)) return fail("schema", "version");
  if (
    typeof raw.entryCount !== "number" ||
    !Number.isSafeInteger(raw.entryCount) ||
    raw.entryCount < 0
  ) {
    return fail("schema", "entryCount");
  }
  if (typeof raw.sha256 !== "string" || !SHA256.test(raw.sha256)) {
    return fail("schema", "sha256");
  }
  if (
    !isNonEmptyString(raw.auditedAt) ||
    Number.isNaN(Date.parse(raw.auditedAt))
  ) {
    return fail("schema", "auditedAt");
  }
  if (!isRecord(raw.qaSummary)) return fail("schema", "qaSummary");
  if (
    typeof raw.qaSummary.totalChecked !== "number" ||
    typeof raw.qaSummary.rejectedCount !== "number" ||
    typeof raw.qaSummary.minnaCrossCheckPassRate !== "number"
  ) {
    return fail("schema", "qaSummary");
  }
  if (!Array.isArray(raw.entries)) return fail("schema", "entries");
  if (raw.entries.length !== raw.entryCount) {
    return fail(
      "count-mismatch",
      `expected ${raw.entryCount}, got ${raw.entries.length}`,
    );
  }

  for (let i = 0; i < raw.entries.length; i++) {
    const entry = raw.entries[i];
    const path = `entries[${i}]`;
    if (!isRecord(entry)) return fail("schema", path);
    if (!isNonEmptyString(entry.id)) return fail("schema", `${path}.id`);
    if (!isNonEmptyString(entry.word)) return fail("schema", `${path}.word`);
    if (!isNonEmptyString(entry.reading)) {
      return fail("schema", `${path}.reading`);
    }
    if (!isNonEmptyString(entry.readingNorm)) {
      return fail("schema", `${path}.readingNorm`);
    }
    if (
      hasUnsafeContent(entry.id) ||
      hasUnsafeContent(entry.word) ||
      hasUnsafeContent(entry.reading) ||
      hasUnsafeContent(entry.readingNorm)
    ) {
      return fail("unsafe-content", path);
    }
    if (
      typeof entry.source !== "string" ||
      !ALLOWED_SOURCES.has(entry.source)
    ) {
      return fail("schema", `${path}.source`);
    }
    if (entry.license !== "CC-BY-SA-4.0") {
      return fail("schema", `${path}.license`);
    }
    if (entry.hanViet !== undefined) {
      if (typeof entry.hanViet !== "string") {
        return fail("schema", `${path}.hanViet`);
      }
      if (hasUnsafeContent(entry.hanViet)) {
        return fail("unsafe-content", `${path}.hanViet`);
      }
    }
    if (entry.jlpt !== undefined) {
      if (typeof entry.jlpt !== "string" || !ALLOWED_JLPT.has(entry.jlpt)) {
        return fail("schema", `${path}.jlpt`);
      }
    }
    if (entry.wordClass !== undefined) {
      if (
        typeof entry.wordClass !== "string" ||
        !ALLOWED_WORD_CLASSES.has(entry.wordClass)
      ) {
        return fail("schema", `${path}.wordClass`);
      }
    }
    if (entry.pitch !== undefined) {
      if (
        !Array.isArray(entry.pitch) ||
        !entry.pitch.every(
          (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
        )
      ) {
        return fail("schema", `${path}.pitch`);
      }
    }
    if (!Array.isArray(entry.sensesVi) || entry.sensesVi.length === 0) {
      return fail("schema", `${path}.sensesVi`);
    }
    for (let j = 0; j < entry.sensesVi.length; j++) {
      const sense = entry.sensesVi[j];
      if (!isNonEmptyString(sense)) {
        return fail("schema", `${path}.sensesVi[${j}]`);
      }
      if (hasUnsafeContent(sense)) {
        return fail("unsafe-content", `${path}.sensesVi[${j}]`);
      }
    }
    if (entry.examples !== undefined) {
      if (!Array.isArray(entry.examples)) {
        return fail("schema", `${path}.examples`);
      }
      for (let j = 0; j < entry.examples.length; j++) {
        const ex = entry.examples[j];
        if (
          !isRecord(ex) ||
          !isNonEmptyString(ex.ja) ||
          !isNonEmptyString(ex.vi)
        ) {
          return fail("schema", `${path}.examples[${j}]`);
        }
        if (hasUnsafeContent(ex.ja) || hasUnsafeContent(ex.vi)) {
          return fail("unsafe-content", `${path}.examples[${j}]`);
        }
      }
    }
  }

  return { ok: true, value: raw as unknown as DictPack };
}
