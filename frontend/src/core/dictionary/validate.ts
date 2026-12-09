import { isVersion } from "../content/validate";
import type { WordClass } from "../japanese/conjugate";
import type { Result } from "../result";
import type {
  DictCoverageMetric,
  DictEntry,
  DictEntrySource,
  DictExample,
  DictExampleSource,
  DictHanVietStatus,
  DictJlptLevel,
  DictLegacyExample,
  DictLicense,
  DictPack,
  DictPackError,
  DictPackQaSummary,
  DictSense,
  DictSenseAttribution,
  DictSenseEnSource,
  DictSenseSource,
  DictSenseViSource,
  DictStratifiedSampleMetric,
  DictTransitivity,
} from "./types";

const SHA256 = /^[a-f0-9]{64}$/;
const HTML_TAG = /<[^>]+>/;
const WIKTIONARY_VI_PREFIX = "https://vi.wiktionary.org/";
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const ALLOWED_V1_SOURCES: ReadonlySet<DictEntrySource> = new Set([
  "jmdict-vi",
  "wiktionary-vi",
]);
const ALLOWED_VI_SOURCES: ReadonlySet<DictSenseViSource> = new Set([
  "tufs-vi",
  "wiktionary-vi",
  "curriculum-vi",
  "jmdict-vi",
]);
const ALLOWED_EN_SOURCES: ReadonlySet<DictSenseEnSource> = new Set([
  "jmdict-en",
]);
const ALLOWED_ALL_SOURCES: ReadonlySet<DictSenseSource> = new Set([
  "tufs-vi",
  "wiktionary-vi",
  "curriculum-vi",
  "jmdict-vi",
  "jmdict-en",
]);
const ALLOWED_LICENSES: ReadonlySet<DictLicense> = new Set([
  "CC-BY-4.0",
  "CC-BY-SA-4.0",
]);
const ALLOWED_EXAMPLE_SOURCES: ReadonlySet<DictExampleSource> = new Set([
  "talpco",
  "tufs",
  "curriculum",
]);
const ALLOWED_SENSE_LICENSES: Record<
  DictSenseSource,
  ReadonlySet<DictLicense>
> = {
  "jmdict-en": new Set(["CC-BY-SA-4.0"]),
  "jmdict-vi": new Set(["CC-BY-SA-4.0"]),
  "wiktionary-vi": new Set(["CC-BY-SA-4.0"]),
  "tufs-vi": new Set(["CC-BY-4.0"]),
  "curriculum-vi": new Set(["CC-BY-4.0", "CC-BY-SA-4.0"]),
};
const ALLOWED_EXAMPLE_LICENSES: Record<
  DictExampleSource,
  ReadonlySet<DictLicense>
> = {
  talpco: new Set(["CC-BY-4.0"]),
  tufs: new Set(["CC-BY-4.0"]),
  curriculum: new Set(["CC-BY-4.0", "CC-BY-SA-4.0"]),
};
const ALLOWED_JLPT: ReadonlySet<DictJlptLevel> = new Set([
  "n5",
  "n4",
  "n3",
  "n2",
  "n1",
]);
const ALLOWED_HAN_VIET_STATUS: ReadonlySet<DictHanVietStatus> = new Set([
  "reviewed",
  "legacy-unverified",
]);
const ALLOWED_WORD_CLASSES: ReadonlySet<WordClass> = new Set([
  "v1",
  "v2",
  "v3-suru",
  "v3-kuru",
  "adj-i",
  "adj-na",
]);
const ALLOWED_TRANSITIVITIES: ReadonlySet<DictTransitivity> = new Set([
  "vi",
  "vt",
]);

type Row = Record<string, unknown>;

interface CommonEntryFields {
  id: string;
  word: string;
  reading: string;
  readingNorm: string;
  hanViet?: string;
  pitch?: number[];
  jlpt?: DictJlptLevel;
  wordClass?: WordClass;
}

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

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUnitRate(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function hasUnsafeContent(value: string): boolean {
  return value.includes("\0") || HTML_TAG.test(value);
}

export function parseSafeWiktionaryArticleUrl(url: string): string | null {
  if (
    typeof url !== "string" ||
    !url.startsWith(WIKTIONARY_VI_PREFIX) ||
    hasUnsafeContent(url)
  ) {
    return null;
  }
  try {
    const parsed = new URL(url);
    const hasValidIndexQuery =
      parsed.pathname === "/w/index.php" &&
      ((parsed.searchParams.get("title")?.trim().length ?? 0) > 0 ||
        /^\d+$/.test(parsed.searchParams.get("oldid") ?? ""));
    const isArticlePath =
      (parsed.pathname.startsWith("/wiki/") &&
        parsed.pathname.length > "/wiki/".length) ||
      hasValidIndexQuery;
    if (
      parsed.protocol === "https:" &&
      parsed.hostname === "vi.wiktionary.org" &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.port === "" &&
      isArticlePath
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isValidWiktionaryUrl(url: string): boolean {
  return parseSafeWiktionaryArticleUrl(url) !== null;
}

function isValidHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

function inSet<T extends string>(
  set: ReadonlySet<T>,
  value: unknown,
): value is T {
  return typeof value === "string" && set.has(value as T);
}

function fail(
  code: DictPackError["code"],
  detail: string,
): Result<never, DictPackError> {
  return { ok: false, error: { code, detail } };
}

function validateCoverageMetric(
  raw: unknown,
  path: string,
): Result<DictCoverageMetric, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  if (!isNonNegativeInt(raw.total)) return fail("schema", `${path}.total`);
  if (!isNonNegativeInt(raw.coveredVi) || raw.coveredVi > raw.total) {
    return fail("schema", `${path}.coveredVi`);
  }
  let coveredEn: number | undefined;
  if (raw.coveredEn !== undefined) {
    if (!isNonNegativeInt(raw.coveredEn) || raw.coveredEn > raw.total) {
      return fail("schema", `${path}.coveredEn`);
    }
    coveredEn = raw.coveredEn;
  }
  let coverageRateVi: number | null;
  if (raw.coverageRateVi === null) {
    coverageRateVi = null;
  } else if (isUnitRate(raw.coverageRateVi)) {
    if (raw.total === 0) return fail("schema", `${path}.coverageRateVi`);
    if (Math.abs(raw.coverageRateVi - raw.coveredVi / raw.total) > 1e-4) {
      return fail("schema", `${path}.coverageRateVi`);
    }
    coverageRateVi = raw.coverageRateVi;
  } else {
    return fail("schema", `${path}.coverageRateVi`);
  }
  let status: "measured" | "unmeasured" | undefined;
  if (raw.status !== undefined) {
    if (raw.status !== "measured" && raw.status !== "unmeasured") {
      return fail("schema", `${path}.status`);
    }
    if (raw.total === 0 && raw.status === "measured") {
      return fail("schema", `${path}.status`);
    }
    if (
      (coverageRateVi === null && raw.status !== "unmeasured") ||
      (coverageRateVi !== null && raw.status === "unmeasured")
    ) {
      return fail("schema", `${path}.status`);
    }
    status = raw.status;
  }
  const out: DictCoverageMetric = {
    total: raw.total,
    coveredVi: raw.coveredVi,
    coverageRateVi,
  };
  if (coveredEn !== undefined) out.coveredEn = coveredEn;
  if (status !== undefined) out.status = status;
  return { ok: true, value: out };
}

function validateStratifiedSample(
  raw: unknown,
  path: string,
): Result<DictStratifiedSampleMetric, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  if (!isNonNegativeInt(raw.sampleSize)) {
    return fail("schema", `${path}.sampleSize`);
  }
  if (
    !isNonNegativeInt(raw.verifiedCorrect) ||
    raw.verifiedCorrect > raw.sampleSize
  ) {
    return fail("schema", `${path}.verifiedCorrect`);
  }
  if (raw.status !== "measured" && raw.status !== "unmeasured") {
    return fail("schema", `${path}.status`);
  }
  let accuracy: number | null;
  if (raw.status === "unmeasured") {
    if (raw.accuracy !== null) return fail("schema", `${path}.accuracy`);
    accuracy = null;
  } else {
    if (raw.sampleSize === 0) return fail("schema", `${path}.sampleSize`);
    if (!isUnitRate(raw.accuracy)) return fail("schema", `${path}.accuracy`);
    if (Math.abs(raw.accuracy - raw.verifiedCorrect / raw.sampleSize) > 1e-4) {
      return fail("schema", `${path}.accuracy`);
    }
    accuracy = raw.accuracy;
  }
  return {
    ok: true,
    value: {
      sampleSize: raw.sampleSize,
      verifiedCorrect: raw.verifiedCorrect,
      accuracy,
      status: raw.status,
    },
  };
}

function validateQaSummary(
  raw: unknown,
  isV2: boolean,
): Result<DictPackQaSummary, DictPackError> {
  if (!isRecord(raw)) return fail("schema", "qaSummary");
  if (
    !isNonNegativeInt(raw.totalChecked) ||
    !isNonNegativeInt(raw.rejectedCount)
  ) {
    return fail("schema", "qaSummary");
  }

  let minnaOverlapCount: number | undefined;
  if (raw.minnaOverlapCount !== undefined) {
    if (!isNonNegativeInt(raw.minnaOverlapCount)) {
      return fail("schema", "qaSummary.minnaOverlapCount");
    }
    minnaOverlapCount = raw.minnaOverlapCount;
  }

  let minnaCrossCheckPassRate: number | null;
  let minnaCrossCheckStatus: "measured" | "unmeasured";

  if (raw.minnaCrossCheckPassRate === null) {
    if (raw.minnaCrossCheckStatus !== "unmeasured") {
      return fail("schema", "qaSummary.minnaCrossCheckStatus");
    }
    minnaCrossCheckPassRate = null;
    minnaCrossCheckStatus = "unmeasured";
  } else if (isUnitRate(raw.minnaCrossCheckPassRate)) {
    if (raw.minnaCrossCheckStatus === undefined) {
      if (isV2) return fail("schema", "qaSummary.minnaCrossCheckStatus");
      minnaCrossCheckStatus = "measured";
    } else if (raw.minnaCrossCheckStatus === "measured") {
      minnaCrossCheckStatus = "measured";
    } else {
      return fail("schema", "qaSummary.minnaCrossCheckStatus");
    }
    minnaCrossCheckPassRate = raw.minnaCrossCheckPassRate;
  } else {
    return fail("schema", "qaSummary.minnaCrossCheckPassRate");
  }

  if (
    minnaOverlapCount === 0 &&
    (minnaCrossCheckPassRate !== null || minnaCrossCheckStatus !== "unmeasured")
  ) {
    return fail("schema", "qaSummary.minnaCrossCheckStatus");
  }

  const out: DictPackQaSummary = {
    totalChecked: raw.totalChecked,
    rejectedCount: raw.rejectedCount,
    minnaCrossCheckPassRate,
    minnaCrossCheckStatus,
  };
  if (minnaOverlapCount !== undefined) {
    out.minnaOverlapCount = minnaOverlapCount;
  }

  if (raw.coverageN4 !== undefined) {
    const cov = validateCoverageMetric(raw.coverageN4, "qaSummary.coverageN4");
    if (!cov.ok) return cov;
    out.coverageN4 = cov.value;
  }
  if (raw.coverageN3 !== undefined) {
    const cov = validateCoverageMetric(raw.coverageN3, "qaSummary.coverageN3");
    if (!cov.ok) return cov;
    out.coverageN3 = cov.value;
  }
  if (raw.humanReviewedSenses !== undefined) {
    if (!isRecord(raw.humanReviewedSenses)) {
      return fail("schema", "qaSummary.humanReviewedSenses");
    }
    const reviewed: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw.humanReviewedSenses)) {
      if (!isNonEmptyString(key) || FORBIDDEN_KEYS.has(key)) {
        return fail("schema", "qaSummary.humanReviewedSenses");
      }
      if (hasUnsafeContent(key)) {
        return fail("unsafe-content", "qaSummary.humanReviewedSenses");
      }
      if (!isNonNegativeInt(value)) {
        return fail("schema", `qaSummary.humanReviewedSenses.${key}`);
      }
      reviewed[key] = value;
    }
    out.humanReviewedSenses = reviewed;
  }
  if (raw.stratifiedSample !== undefined) {
    const sample = validateStratifiedSample(
      raw.stratifiedSample,
      "qaSummary.stratifiedSample",
    );
    if (!sample.ok) return sample;
    out.stratifiedSample = sample.value;
  }

  return { ok: true, value: out };
}

function validateCommonEntryFields(
  entry: Row,
  path: string,
): Result<CommonEntryFields, DictPackError> {
  if (!isNonEmptyString(entry.id) || entry.id !== entry.id.trim()) {
    return fail("schema", `${path}.id`);
  }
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

  const out: CommonEntryFields = {
    id: entry.id,
    word: entry.word,
    reading: entry.reading,
    readingNorm: entry.readingNorm,
  };

  if (entry.hanViet !== undefined) {
    if (typeof entry.hanViet !== "string") {
      return fail("schema", `${path}.hanViet`);
    }
    if (hasUnsafeContent(entry.hanViet)) {
      return fail("unsafe-content", `${path}.hanViet`);
    }
    out.hanViet = entry.hanViet;
  }

  if (entry.jlpt !== undefined) {
    if (!inSet(ALLOWED_JLPT, entry.jlpt)) {
      return fail("schema", `${path}.jlpt`);
    }
    out.jlpt = entry.jlpt;
  }

  if (entry.wordClass !== undefined) {
    if (!inSet(ALLOWED_WORD_CLASSES, entry.wordClass)) {
      return fail("schema", `${path}.wordClass`);
    }
    out.wordClass = entry.wordClass;
  }

  if (entry.pitch !== undefined) {
    if (
      !Array.isArray(entry.pitch) ||
      !entry.pitch.every((n) => isNonNegativeInt(n))
    ) {
      return fail("schema", `${path}.pitch`);
    }
    out.pitch = [...entry.pitch];
  }

  return { ok: true, value: out };
}

function validateSenseAttribution(
  raw: unknown,
  path: string,
  requireWiktionary: boolean,
): Result<DictSenseAttribution, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  if (!isNonEmptyString(raw.url)) return fail("schema", `${path}.url`);
  if (hasUnsafeContent(raw.url)) return fail("unsafe-content", `${path}.url`);
  if (requireWiktionary) {
    if (!isValidWiktionaryUrl(raw.url)) return fail("schema", `${path}.url`);
  } else if (!isValidHttpsUrl(raw.url)) {
    return fail("schema", `${path}.url`);
  }

  if (!isNonEmptyString(raw.revision)) {
    return fail("schema", `${path}.revision`);
  }
  if (hasUnsafeContent(raw.revision)) {
    return fail("unsafe-content", `${path}.revision`);
  }
  if (typeof raw.modified !== "boolean") {
    return fail("schema", `${path}.modified`);
  }
  if (typeof raw.shareAlike !== "boolean") {
    return fail("schema", `${path}.shareAlike`);
  }
  if (requireWiktionary && raw.shareAlike !== true) {
    return fail("schema", `${path}.shareAlike`);
  }

  return {
    ok: true,
    value: {
      url: raw.url,
      revision: raw.revision,
      modified: raw.modified,
      shareAlike: raw.shareAlike,
    },
  };
}

function validateV2Sense(
  raw: unknown,
  path: string,
  lang: "vi" | "en",
): Result<DictSense, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  if (!isNonEmptyString(raw.text)) return fail("schema", `${path}.text`);
  if (hasUnsafeContent(raw.text)) {
    return fail("unsafe-content", `${path}.text`);
  }

  let source: DictSenseSource;
  if (lang === "vi") {
    if (!inSet(ALLOWED_VI_SOURCES, raw.source)) {
      return fail("schema", `${path}.source`);
    }
    source = raw.source;
  } else {
    if (!inSet(ALLOWED_EN_SOURCES, raw.source)) {
      return fail("schema", `${path}.source`);
    }
    source = raw.source;
  }

  if (
    !inSet(ALLOWED_LICENSES, raw.license) ||
    !ALLOWED_SENSE_LICENSES[source].has(raw.license)
  ) {
    return fail("schema", `${path}.license`);
  }
  if (typeof raw.reviewed !== "boolean") {
    return fail("schema", `${path}.reviewed`);
  }

  const out: DictSense = {
    text: raw.text,
    source,
    license: raw.license,
    reviewed: raw.reviewed,
  };

  if (source === "wiktionary-vi") {
    const attr = validateSenseAttribution(
      raw.attribution,
      `${path}.attribution`,
      true,
    );
    if (!attr.ok) return attr;
    out.attribution = attr.value;
  } else if (raw.attribution !== undefined) {
    const attr = validateSenseAttribution(
      raw.attribution,
      `${path}.attribution`,
      false,
    );
    if (!attr.ok) return attr;
    out.attribution = attr.value;
  }

  return { ok: true, value: out };
}

export function validateV1Entry(
  raw: unknown,
  path: string,
): Result<DictEntry, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  const common = validateCommonEntryFields(raw, path);
  if (!common.ok) return common;

  if (!inSet(ALLOWED_V1_SOURCES, raw.source)) {
    return fail("schema", `${path}.source`);
  }
  if (raw.license !== "CC-BY-SA-4.0") {
    return fail("schema", `${path}.license`);
  }
  if (!Array.isArray(raw.sensesVi) || raw.sensesVi.length === 0) {
    return fail("schema", `${path}.sensesVi`);
  }

  const sensesVi: DictSense[] = [];
  for (let j = 0; j < raw.sensesVi.length; j++) {
    const text = raw.sensesVi[j];
    if (!isNonEmptyString(text)) {
      return fail("schema", `${path}.sensesVi[${j}]`);
    }
    if (hasUnsafeContent(text)) {
      return fail("unsafe-content", `${path}.sensesVi[${j}]`);
    }
    // Preserve v1 entry source/license without fabricating attribution or reviewed status.
    sensesVi.push({
      text,
      source: raw.source,
      license: "CC-BY-SA-4.0",
      reviewed: false,
    });
  }

  let examples: DictLegacyExample[] | undefined;
  if (raw.examples !== undefined) {
    if (!Array.isArray(raw.examples)) {
      return fail("schema", `${path}.examples`);
    }
    examples = [];
    for (let j = 0; j < raw.examples.length; j++) {
      const ex = raw.examples[j];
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
      examples.push({ ja: ex.ja, vi: ex.vi });
    }
  }

  const normalized: DictEntry = {
    ...common.value,
    sensesVi,
    source: raw.source,
    license: "CC-BY-SA-4.0",
    legacyV1: true,
  };
  if (common.value.hanViet && common.value.hanViet.trim().length > 0) {
    normalized.hanVietStatus = "legacy-unverified";
  }
  if (examples !== undefined) {
    normalized.examples = examples;
  }

  return { ok: true, value: normalized };
}

export function validateV2Entry(
  raw: unknown,
  path: string,
): Result<DictEntry, DictPackError> {
  if (!isRecord(raw)) return fail("schema", path);
  const common = validateCommonEntryFields(raw, path);
  if (!common.ok) return common;

  let hanVietStatus: DictHanVietStatus | undefined;
  if (raw.hanVietStatus !== undefined) {
    if (!inSet(ALLOWED_HAN_VIET_STATUS, raw.hanVietStatus)) {
      return fail("schema", `${path}.hanVietStatus`);
    }
    hanVietStatus = raw.hanVietStatus;
  }

  let jlptSource: "tanos" | undefined;
  if (raw.jlptSource !== undefined) {
    if (raw.jlptSource !== "tanos") {
      return fail("schema", `${path}.jlptSource`);
    }
    jlptSource = "tanos";
  }

  let pos: string | undefined;
  if (raw.pos !== undefined) {
    if (!isNonEmptyString(raw.pos)) {
      return fail("schema", `${path}.pos`);
    }
    if (hasUnsafeContent(raw.pos)) {
      return fail("unsafe-content", `${path}.pos`);
    }
    pos = raw.pos;
  }

  let transitivity: DictTransitivity | undefined;
  if (raw.transitivity !== undefined) {
    if (!inSet(ALLOWED_TRANSITIVITIES, raw.transitivity)) {
      return fail("schema", `${path}.transitivity`);
    }
    transitivity = raw.transitivity;
  }

  let source: DictSenseSource | undefined;
  if (raw.source !== undefined) {
    if (!inSet(ALLOWED_ALL_SOURCES, raw.source)) {
      return fail("schema", `${path}.source`);
    }
    source = raw.source;
  }

  let license: DictLicense | undefined;
  if (raw.license !== undefined) {
    if (!inSet(ALLOWED_LICENSES, raw.license)) {
      return fail("schema", `${path}.license`);
    }
    license = raw.license;
  }
  if (
    source !== undefined &&
    license !== undefined &&
    !ALLOWED_SENSE_LICENSES[source].has(license)
  ) {
    return fail("schema", `${path}.license`);
  }

  let sensesVi: DictSense[] | undefined;
  if (raw.sensesVi !== undefined) {
    if (!Array.isArray(raw.sensesVi)) {
      return fail("schema", `${path}.sensesVi`);
    }
    if (raw.sensesVi.length > 0) {
      sensesVi = [];
      for (let j = 0; j < raw.sensesVi.length; j++) {
        const sense = validateV2Sense(
          raw.sensesVi[j],
          `${path}.sensesVi[${j}]`,
          "vi",
        );
        if (!sense.ok) return sense;
        sensesVi.push(sense.value);
      }
    }
  }

  let sensesEn: DictSense[] | undefined;
  if (raw.sensesEn !== undefined) {
    if (!Array.isArray(raw.sensesEn)) {
      return fail("schema", `${path}.sensesEn`);
    }
    if (raw.sensesEn.length > 0) {
      sensesEn = [];
      for (let j = 0; j < raw.sensesEn.length; j++) {
        const sense = validateV2Sense(
          raw.sensesEn[j],
          `${path}.sensesEn[${j}]`,
          "en",
        );
        if (!sense.ok) return sense;
        sensesEn.push(sense.value);
      }
    }
  }

  if ((sensesVi?.length ?? 0) === 0 && (sensesEn?.length ?? 0) === 0) {
    return fail("schema", `${path}.senses`);
  }

  let examples: DictExample[] | undefined;
  if (raw.examples !== undefined) {
    if (!Array.isArray(raw.examples)) {
      return fail("schema", `${path}.examples`);
    }
    examples = [];
    for (let j = 0; j < raw.examples.length; j++) {
      const ex = raw.examples[j];
      const exPath = `${path}.examples[${j}]`;
      if (
        !isRecord(ex) ||
        !isNonEmptyString(ex.ja) ||
        !isNonEmptyString(ex.vi)
      ) {
        return fail("schema", exPath);
      }
      if (hasUnsafeContent(ex.ja) || hasUnsafeContent(ex.vi)) {
        return fail("unsafe-content", exPath);
      }
      if (!inSet(ALLOWED_EXAMPLE_SOURCES, ex.source)) {
        return fail("schema", `${exPath}.source`);
      }
      if (
        !inSet(ALLOWED_LICENSES, ex.license) ||
        !ALLOWED_EXAMPLE_LICENSES[ex.source].has(ex.license)
      ) {
        return fail("schema", `${exPath}.license`);
      }
      const cleanEx: DictExample = {
        ja: ex.ja,
        vi: ex.vi,
        source: ex.source,
        license: ex.license,
      };
      if (ex.sentenceId !== undefined) {
        if (!isNonEmptyString(ex.sentenceId)) {
          return fail("schema", `${exPath}.sentenceId`);
        }
        if (hasUnsafeContent(ex.sentenceId)) {
          return fail("unsafe-content", `${exPath}.sentenceId`);
        }
        cleanEx.sentenceId = ex.sentenceId;
      }
      examples.push(cleanEx);
    }
  }

  const normalized: DictEntry = { ...common.value };
  if (hanVietStatus !== undefined) normalized.hanVietStatus = hanVietStatus;
  if (jlptSource !== undefined) normalized.jlptSource = jlptSource;
  if (pos !== undefined) normalized.pos = pos;
  if (transitivity !== undefined) normalized.transitivity = transitivity;
  if (sensesVi !== undefined) normalized.sensesVi = sensesVi;
  if (sensesEn !== undefined) normalized.sensesEn = sensesEn;
  if (examples !== undefined) normalized.examples = examples;
  if (source !== undefined) normalized.source = source;
  if (license !== undefined) normalized.license = license;

  return { ok: true, value: normalized };
}

export function validateDictPack(
  raw: unknown,
): Result<DictPack, DictPackError> {
  if (!isRecord(raw)) return fail("schema", "pack");
  if (raw.id !== "dict-javi-core") return fail("schema", "id");

  let schemaVersion: 1 | 2;
  if (raw.schemaVersion === undefined || raw.schemaVersion === 1) {
    schemaVersion = 1;
  } else if (raw.schemaVersion === 2) {
    schemaVersion = 2;
  } else {
    return fail("schema", "schemaVersion");
  }

  if (!isVersion(raw.version)) return fail("schema", "version");
  if (!isNonNegativeInt(raw.entryCount)) return fail("schema", "entryCount");
  if (typeof raw.sha256 !== "string" || !SHA256.test(raw.sha256)) {
    return fail("schema", "sha256");
  }
  if (
    !isNonEmptyString(raw.auditedAt) ||
    Number.isNaN(Date.parse(raw.auditedAt))
  ) {
    return fail("schema", "auditedAt");
  }

  const qa = validateQaSummary(raw.qaSummary, schemaVersion === 2);
  if (!qa.ok) return qa;

  if (!Array.isArray(raw.entries)) return fail("schema", "entries");
  if (raw.entries.length !== raw.entryCount) {
    return fail(
      "count-mismatch",
      `expected ${raw.entryCount}, got ${raw.entries.length}`,
    );
  }

  const entries: DictEntry[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.entries.length; i++) {
    const path = `entries[${i}]`;
    const checked =
      schemaVersion === 2
        ? validateV2Entry(raw.entries[i], path)
        : validateV1Entry(raw.entries[i], path);
    if (!checked.ok) return checked;
    if (seenIds.has(checked.value.id)) {
      return fail("schema", `${path}.id (duplicate)`);
    }
    seenIds.add(checked.value.id);
    entries.push(checked.value);
  }

  const pack: DictPack = {
    id: "dict-javi-core",
    schemaVersion,
    version: raw.version,
    entryCount: raw.entryCount,
    sha256: raw.sha256,
    auditedAt: raw.auditedAt,
    qaSummary: qa.value,
    entries,
  };
  if (schemaVersion === 1) {
    pack.legacyV1 = true;
  }

  return { ok: true, value: pack };
}
