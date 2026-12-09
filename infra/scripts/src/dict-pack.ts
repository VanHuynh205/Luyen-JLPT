import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import {
  type PitchEntry,
  extractPitchDownsteps,
  normalizePitchLookupKey,
  parsePitchEntry,
} from "../../../frontend/src/core/audio/pitch";
import type { VocabWord } from "../../../frontend/src/core/content/types";
import {
  type DictCoverageMetric,
  type DictEntry,
  type DictEntryV2Raw,
  type DictExample,
  type DictExampleSource,
  type DictHanVietStatus,
  type DictJlptLevel,
  type DictLicense,
  type DictPackV2Raw,
  type DictSense,
  type DictSenseAttribution,
  type DictSenseEnSource,
  type DictSenseSource,
  type DictSenseViSource,
  type DictStratifiedSampleMetric,
  type DictTransitivity,
  formatEntryMeaning,
} from "../../../frontend/src/core/dictionary/types";
import {
  parseSafeWiktionaryArticleUrl,
  validateDictPack,
} from "../../../frontend/src/core/dictionary/validate";
import { safeJsonParse } from "../../../frontend/src/core/extensions/validate";
import {
  type WordClass,
  inferWordClass,
} from "../../../frontend/src/core/japanese/conjugate";
import { normalizeQuery } from "../../../frontend/src/core/japanese/normalize";
import {
  type ReviewedHanVietEntry,
  assertNoKanjiDictVn,
  loadReviewedHanVietMap,
} from "./hanviet-candidates";

export type RejectedSenseReason =
  | "empty-sense"
  | "html-or-null-byte"
  | "placeholder-or-garbled"
  | "untranslated-english"
  | "disallowed-bridge-or-reverse-source"
  | "disallowed-license"
  | "missing-wiktionary-attribution";

export interface RejectedSenseLog {
  entryId: string;
  word: string;
  lang: "vi" | "en" | "example";
  rawText: string;
  reason: RejectedSenseReason;
}

export interface SemanticAuditReport {
  accepted: DictEntry[];
  rejected: Array<{ id: string; word: string; reason: string }>;
  rejectedSenses: RejectedSenseLog[];
  minnaOverlapCount: number;
  minnaCrossCheckPassRate: number | null;
  minnaCrossCheckStatus: "measured" | "unmeasured";
  minnaMismatchWarnings: Array<{
    word: string;
    dictVi: string;
    minnaVi: string;
  }>;
  coverageN4: DictCoverageMetric;
  coverageN3: DictCoverageMetric;
  humanReviewedSenses: Record<string, number>;
  stratifiedSample: DictStratifiedSampleMetric;
}

export interface FilterSensesContext {
  entryId: string;
  word: string;
  defaultSource?: unknown;
  defaultLicense?: unknown;
  defaultReviewed?: boolean;
  defaultAttribution?: unknown;
  enSenseTexts?: readonly string[];
}

export interface JmdictSourceItem {
  id: string;
  word: string;
  reading: string;
  sensesEn: Array<
    | string
    | (Omit<Partial<DictSense>, "source" | "license"> & {
        source?: string;
        license?: string;
      })
  >;
  source?: string;
  license?: string;
  wordClass?: WordClass;
  pos?: string;
  transitivity?: DictTransitivity;
  tags?: string[];
  jlpt?: DictJlptLevel;
  jlptSource?: "tanos" | string;
  hanViet?: string;
  hanVietStatus?: DictHanVietStatus;
  hanVietSource?: string | string[];
  pitch?: number[];
}

export interface TufsSourceItem {
  id?: string;
  entryId?: string;
  word: string;
  reading: string;
  sensesVi: Array<
    | string
    | (Omit<Partial<DictSense>, "source" | "license"> & {
        source?: string;
        license?: string;
      })
  >;
  source?: string;
  license?: string;
  wordClass?: WordClass;
  pos?: string;
  transitivity?: DictTransitivity;
  tags?: string[];
  senseHintEn?: string;
  reviewed?: boolean;
  hanVietSource?: string | string[];
  examples?: Array<{
    ja: string;
    vi: string;
    sentenceId?: string;
    source?: string;
    license?: string;
  }>;
}

export interface WiktionaryViSourceItem {
  id?: string;
  word: string;
  reading: string;
  source?: string;
  license?: string;
  hanVietSource?: string | string[];
  sensesVi: Array<{
    text: string;
    source?: string;
    license?: string;
    attribution?: DictSenseAttribution;
    reviewed?: boolean;
  }>;
}

export interface TalpcoSourceItem {
  word: string;
  reading?: string;
  ja: string;
  vi: string;
  sentenceId?: string;
  source?: string;
  license?: string;
}

export interface CleanDictSourcesInput {
  jmdict?: JmdictSourceItem[];
  tufs?: TufsSourceItem[];
  wiktionaryVi?: WiktionaryViSourceItem[];
  talpco?: TalpcoSourceItem[];
}

export interface AuditDictPackOptions {
  n3Vocab?: VocabWord[];
  reviewedHanVietMap?: ReadonlyMap<string, ReviewedHanVietEntry>;
  stratifiedSample?: {
    sampleSize: number;
    verifiedCorrect: number;
  };
}

const HTML_TAG = /<[^>]+>/;
const PLACEHOLDER_RE =
  /\b(?:TODO|FIXME|TBD)\b|\?\?\?|\[[^\]]*todo[^\]]*\]|\uFFFD/i;
const VI_DIACRITIC_RE =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const ENGLISH_GLOSS_RE =
  /^(?:to|a|an|the)\s+[a-z]|\b(?:the|and|with|from|into|onto|about|quickly|slowly|something|someone|which|that|this|these|those|being|having|making)\b/i;
const NC_ND_LICENSE_RE = /(?:^|[^a-z])(?:nc|nd)(?:[^a-z]|$)/i;

const DISALLOWED_SOURCES = new Set([
  "jmdict-en-bridge",
  "en-wikt-bridge",
  "wiktionary-vi-reverse",
  "mt-vi",
  "tatoeba-vi",
  "tatoeba",
  "kanjidictvn",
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
const ALLOWED_EXAMPLE_SOURCES: ReadonlySet<DictExampleSource> = new Set([
  "talpco",
  "tufs",
  "curriculum",
]);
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
const KANJI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const KANA_RE = /[\u3041-\u3096\u30A1-\u30F6]/;
const ATEJI_OR_GIKUN_RE = /\b(?:ateji|gikun)\b/i;
const ALLOWED_WORD_CLASSES = new Set<WordClass>([
  "v1",
  "v2",
  "v3-suru",
  "v3-kuru",
  "adj-i",
  "adj-na",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnsafeText(value: string): boolean {
  return value.includes("\0") || HTML_TAG.test(value);
}

function hasOkurigana(word: string): boolean {
  return KANJI_RE.test(word) && KANA_RE.test(word);
}

function hasAtejiOrGikun(raw: Record<string, unknown>): boolean {
  if (typeof raw.pos === "string" && ATEJI_OR_GIKUN_RE.test(raw.pos)) {
    return true;
  }
  if (Array.isArray(raw.tags)) {
    return raw.tags.some(
      (tag) => typeof tag === "string" && ATEJI_OR_GIKUN_RE.test(tag),
    );
  }
  return false;
}

function extractExactPitchDownsteps(raw: unknown): number[] | undefined {
  const parsed = parsePitchEntry(raw);
  if (!parsed || parsed.matchType !== "exact") return undefined;
  return extractPitchDownsteps(parsed);
}

function normalizePitchEntries(
  entries: Iterable<[string, unknown]>,
): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const [k, v] of entries) {
    const sep = k.indexOf("|");
    if (sep <= 0) continue;
    const downsteps = extractExactPitchDownsteps(v);
    if (!downsteps) continue;
    const key = normalizePitchLookupKey(k.slice(0, sep), k.slice(sep + 1));
    if (!key.endsWith("|")) {
      map.set(key, downsteps);
    }
  }
  return map;
}

function hasKanjiDictVnRef(value: string): boolean {
  try {
    assertNoKanjiDictVn([value]);
    return false;
  } catch {
    return true;
  }
}

function assertNoKanjiDictVnInRecord(record: Record<string, unknown>): void {
  if (typeof record.hanVietSource === "string") {
    assertNoKanjiDictVn([record.hanVietSource]);
  } else if (Array.isArray(record.hanVietSource)) {
    assertNoKanjiDictVn(
      record.hanVietSource.filter((s): s is string => typeof s === "string"),
    );
  }
}

function isDisallowedSource(source: unknown): boolean {
  if (typeof source !== "string") return false;
  return (
    DISALLOWED_SOURCES.has(source.trim().toLowerCase()) ||
    hasKanjiDictVnRef(source)
  );
}

function isDisallowedLicense(license: unknown): boolean {
  return typeof license !== "string" || NC_ND_LICENSE_RE.test(license);
}

function isValidWiktionaryAttribution(
  raw: unknown,
): raw is DictSenseAttribution {
  if (!isRecord(raw)) return false;
  if (
    typeof raw.url !== "string" ||
    parseSafeWiktionaryArticleUrl(raw.url) === null
  ) {
    return false;
  }
  if (
    typeof raw.revision !== "string" ||
    raw.revision.trim().length === 0 ||
    isUnsafeText(raw.revision)
  ) {
    return false;
  }
  if (typeof raw.modified !== "boolean") return false;
  if (raw.shareAlike !== true) return false;
  return true;
}

function isValidOptionalAttribution(raw: unknown): raw is DictSenseAttribution {
  if (!isRecord(raw)) return false;
  if (typeof raw.url !== "string" || isUnsafeText(raw.url)) return false;
  try {
    const parsed = new URL(raw.url);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return false;
    }
  } catch {
    return false;
  }
  if (
    typeof raw.revision !== "string" ||
    raw.revision.trim().length === 0 ||
    isUnsafeText(raw.revision)
  ) {
    return false;
  }
  return (
    typeof raw.modified === "boolean" && typeof raw.shareAlike === "boolean"
  );
}

function isLikelyUntranslatedEnglish(sense: string): boolean {
  if (VI_DIACRITIC_RE.test(sense)) return false;
  if (ENGLISH_GLOSS_RE.test(sense)) return true;
  const asciiWords = sense
    .trim()
    .split(/\s+/)
    .filter((w) => /^[a-z]+$/i.test(w));
  return asciiWords.length >= 4;
}

function tokenizeMeaning(text: string): Set<string> {
  return new Set(
    normalizeQuery(text)
      .split(/[\s,;/()·•\-]+/)
      .filter((token) => token.length >= 2),
  );
}

function hasMeaningOverlap(
  dictSenses: string[],
  minnaMeaning: string,
): boolean {
  const minnaNorm = normalizeQuery(minnaMeaning);
  const dictNorm = normalizeQuery(dictSenses.join(" "));
  if (!minnaNorm || !dictNorm) return false;
  if (dictNorm.includes(minnaNorm) || minnaNorm.includes(dictNorm)) return true;
  const minnaTokens = tokenizeMeaning(minnaMeaning);
  const dictTokens = tokenizeMeaning(dictSenses.join(" "));
  for (const t of minnaTokens) {
    if (dictTokens.has(t)) return true;
  }
  return false;
}

const ASCII_ONLY_RE = /^[\x20-\x7E]+$/;

function normalizeWordReadingKey(word: string, reading: string): string {
  return `${normalizeQuery(word)}|${normalizeQuery(reading)}`;
}

const LEADING_EN_PREFIX_RE = /^(?:to|a|an|the)\s+/i;
const LEADING_EN_ARTICLE_RE = /^(?:a|an|the)\s+/i;

function stripBalancedParens(text: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      depth += 1;
      out += " ";
    } else if (ch === ")") {
      if (depth > 0) {
        depth -= 1;
        out += " ";
      } else {
        out += ch;
      }
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function splitOutsideParens(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth > 0) depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "," || ch === "/")) {
      const part = text.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function normalizeStrictSensePhrase(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(LEADING_EN_ARTICLE_RE, "")
    .trim()
    .toLowerCase();
}

function normalizeEnGloss(text: string): string {
  return stripBalancedParens(text)
    .replace(LEADING_EN_PREFIX_RE, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function hasStrictSenseOverlap(
  enTexts: string[],
  senseHintEn: string,
): boolean {
  const hintParts = splitOutsideParens(senseHintEn);
  const candParts = enTexts.flatMap((t) => splitOutsideParens(t));

  for (const hint of hintParts) {
    const hintNorm = normalizeStrictSensePhrase(hint);
    if (!hintNorm) continue;
    for (const cand of candParts) {
      const candNorm = normalizeStrictSensePhrase(cand);
      if (candNorm && candNorm === hintNorm) {
        return true;
      }
    }
  }
  return false;
}

function buildEnSenseLowerSet(enSenseTexts?: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (!enSenseTexts) return out;
  const addVariants = (phrase: string) => {
    const lower = phrase.trim().toLowerCase();
    if (!lower) return;
    out.add(lower);
    const noPrefix = lower.replace(LEADING_EN_PREFIX_RE, "").trim();
    if (noPrefix) out.add(noPrefix);
    const noParens = stripBalancedParens(lower);
    if (noParens) {
      out.add(noParens);
      const noParensNoPrefix = noParens
        .replace(LEADING_EN_PREFIX_RE, "")
        .trim();
      if (noParensNoPrefix) out.add(noParensNoPrefix);
    }
  };
  for (const raw of enSenseTexts) {
    addVariants(raw);
    for (const part of splitOutsideParens(raw)) {
      addVariants(part);
    }
    for (const part of stripBalancedParens(raw).split(/[;,/]/)) {
      addVariants(part);
    }
  }
  return out;
}

function matchesEnglishSenseSet(
  trimmed: string,
  enLowerSet: ReadonlySet<string>,
): boolean {
  if (
    enLowerSet.has(trimmed.toLowerCase()) ||
    enLowerSet.has(normalizeEnGloss(trimmed))
  ) {
    return true;
  }
  const parts = splitOutsideParens(trimmed);
  if (parts.length === 0) return false;
  return parts.every(
    (p) =>
      enLowerSet.has(p.toLowerCase()) || enLowerSet.has(normalizeEnGloss(p)),
  );
}

function filterSensesByLang(
  rawSenses: unknown,
  ctx: FilterSensesContext,
  lang: "vi" | "en",
): { kept: DictSense[]; rejected: RejectedSenseLog[] } {
  const kept: DictSense[] = [];
  const rejected: RejectedSenseLog[] = [];
  if (!Array.isArray(rawSenses)) return { kept, rejected };

  const enLowerSet =
    lang === "vi" ? buildEnSenseLowerSet(ctx.enSenseTexts) : null;

  for (const item of rawSenses) {
    let rawText = "";
    let source: unknown = ctx.defaultSource;
    let license: unknown = ctx.defaultLicense;
    let reviewed = ctx.defaultReviewed ?? false;
    let attribution: unknown = ctx.defaultAttribution;

    if (typeof item === "string") {
      rawText = item;
    } else if (isRecord(item)) {
      rawText = typeof item.text === "string" ? item.text : "";
      if (item.source !== undefined) source = item.source;
      if (item.license !== undefined) license = item.license;
      if (typeof item.reviewed === "boolean") reviewed = item.reviewed;
      if (item.attribution !== undefined) attribution = item.attribution;
    } else {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText: "",
        reason: "empty-sense",
      });
      continue;
    }

    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "empty-sense",
      });
      continue;
    }
    if (isUnsafeText(trimmed)) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "html-or-null-byte",
      });
      continue;
    }
    if (PLACEHOLDER_RE.test(trimmed)) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "placeholder-or-garbled",
      });
      continue;
    }
    if (
      lang === "vi" &&
      (isLikelyUntranslatedEnglish(trimmed) ||
        (!reviewed &&
          ASCII_ONLY_RE.test(trimmed) &&
          enLowerSet !== null &&
          matchesEnglishSenseSet(trimmed, enLowerSet)))
    ) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "untranslated-english",
      });
      continue;
    }

    const allowedSources =
      lang === "vi" ? ALLOWED_VI_SOURCES : ALLOWED_EN_SOURCES;
    if (
      typeof source !== "string" ||
      isDisallowedSource(source) ||
      !allowedSources.has(source as never)
    ) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "disallowed-bridge-or-reverse-source",
      });
      continue;
    }
    const validSource = source as DictSenseSource;

    if (
      isDisallowedLicense(license) ||
      !ALLOWED_LICENSES.has(license as DictLicense) ||
      !ALLOWED_SENSE_LICENSES[validSource].has(license as DictLicense)
    ) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang,
        rawText,
        reason: "disallowed-license",
      });
      continue;
    }
    const validLicense = license as DictLicense;

    const sense: DictSense = {
      text: trimmed,
      source: validSource,
      license: validLicense,
      reviewed,
    };

    if (validSource === "wiktionary-vi") {
      if (!isValidWiktionaryAttribution(attribution)) {
        rejected.push({
          entryId: ctx.entryId,
          word: ctx.word,
          lang,
          rawText,
          reason: "missing-wiktionary-attribution",
        });
        continue;
      }
      sense.attribution = {
        url: attribution.url,
        revision: attribution.revision.trim(),
        modified: attribution.modified,
        shareAlike: true,
      };
    } else if (
      attribution !== undefined &&
      isValidOptionalAttribution(attribution)
    ) {
      sense.attribution = {
        url: attribution.url,
        revision: attribution.revision.trim(),
        modified: attribution.modified,
        shareAlike: attribution.shareAlike,
      };
    }

    kept.push(sense);
  }

  return { kept, rejected };
}

export function filterSensesVi(
  rawSenses: unknown,
  ctx: FilterSensesContext,
): { kept: DictSense[]; rejected: RejectedSenseLog[] } {
  return filterSensesByLang(rawSenses, ctx, "vi");
}

export function filterSensesEn(
  rawSenses: unknown,
  ctx: FilterSensesContext,
): { kept: DictSense[]; rejected: RejectedSenseLog[] } {
  return filterSensesByLang(rawSenses, ctx, "en");
}

function extractTransitivity(
  transitivity?: "vi" | "vt",
  tags?: string[],
): "vi" | "vt" | undefined {
  if (transitivity === "vi" || transitivity === "vt") return transitivity;
  if (!Array.isArray(tags)) return undefined;
  const hasVi = tags.includes("vi");
  const hasVt = tags.includes("vt");
  if (hasVi && !hasVt) return "vi";
  if (hasVt && !hasVi) return "vt";
  return undefined;
}

interface MergedRawEntry {
  id: string;
  word: string;
  reading: string;
  wordClass?: WordClass;
  pos?: string;
  tags?: string[];
  transitivity?: DictTransitivity;
  jlpt?: DictJlptLevel;
  jlptSource?: string;
  hanViet?: string;
  hanVietStatus?: DictHanVietStatus;
  hanVietSource?: string | string[];
  pitch?: number[];
  sensesVi: Array<Record<string, unknown>>;
  sensesEn: Array<Record<string, unknown>>;
  examples: Array<Record<string, unknown>>;
}

function canAttachTufsSense(
  base: MergedRawEntry,
  tufs: TufsSourceItem,
): boolean {
  if (tufs.reviewed === true) return true;

  const baseTrans = base.transitivity;
  const tufsTrans = extractTransitivity(tufs.transitivity, tufs.tags);
  if (baseTrans && tufsTrans && baseTrans !== tufsTrans) {
    return false;
  }

  if (base.wordClass && tufs.wordClass && base.wordClass !== tufs.wordClass) {
    return false;
  }

  if (base.pos && tufs.pos && base.pos !== tufs.pos) {
    return false;
  }

  if (
    typeof tufs.senseHintEn === "string" &&
    tufs.senseHintEn.trim().length > 0
  ) {
    const { kept: keptEn } = filterSensesEn(base.sensesEn, {
      entryId: base.id,
      word: base.word,
    });
    const enTexts = keptEn.map((s) => s.text);
    return hasStrictSenseOverlap(enTexts, tufs.senseHintEn);
  }

  if (baseTrans && tufsTrans && baseTrans === tufsTrans) return true;
  if (base.wordClass && tufs.wordClass && base.wordClass === tufs.wordClass) {
    return true;
  }
  if (base.pos && tufs.pos && base.pos === tufs.pos) return true;

  return false;
}

function safeIdString(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function toRejectedBucketSource(val: unknown): string {
  return typeof val === "string" && isDisallowedSource(val)
    ? val
    : `bucket-mismatch:${safeIdString(val, typeof val)}`;
}

function resolveGroupedProvenance(
  parentSource: unknown,
  parentLicense: unknown,
  childSource: unknown,
  childLicense: unknown,
  defaultSource: DictSenseSource | DictExampleSource,
  defaultLicense: DictLicense,
  licenseMatrix: Record<string, ReadonlySet<DictLicense>>,
  allowParentSourceAlias?: string,
): { source: unknown; license: unknown } {
  const bucketAllowed = new Set<string>([defaultSource]);
  const effectiveParentSource =
    allowParentSourceAlias !== undefined &&
    parentSource === allowParentSourceAlias
      ? undefined
      : parentSource;

  const parentSourceInvalid =
    effectiveParentSource !== undefined &&
    (typeof effectiveParentSource !== "string" ||
      isDisallowedSource(effectiveParentSource) ||
      !bucketAllowed.has(effectiveParentSource));

  const parentLicenseInvalid =
    parentLicense !== undefined &&
    (isDisallowedLicense(parentLicense) ||
      !ALLOWED_LICENSES.has(parentLicense as DictLicense) ||
      !licenseMatrix[defaultSource]?.has(parentLicense as DictLicense));

  if (parentSourceInvalid || parentLicenseInvalid) {
    return {
      source: parentSourceInvalid
        ? toRejectedBucketSource(effectiveParentSource)
        : defaultSource,
      license: parentLicense !== undefined ? parentLicense : defaultLicense,
    };
  }

  const childSourceInvalid =
    childSource !== undefined &&
    (typeof childSource !== "string" ||
      isDisallowedSource(childSource) ||
      !bucketAllowed.has(childSource));

  const childLicenseInvalid =
    childLicense !== undefined &&
    (isDisallowedLicense(childLicense) ||
      !ALLOWED_LICENSES.has(childLicense as DictLicense) ||
      !licenseMatrix[defaultSource]?.has(childLicense as DictLicense));

  if (childSourceInvalid || childLicenseInvalid) {
    return {
      source: childSourceInvalid
        ? toRejectedBucketSource(childSource)
        : defaultSource,
      license:
        childLicense !== undefined
          ? childLicense
          : parentLicense !== undefined
            ? parentLicense
            : defaultLicense,
    };
  }

  return {
    source: defaultSource,
    license:
      childLicense !== undefined
        ? childLicense
        : parentLicense !== undefined
          ? parentLicense
          : defaultLicense,
  };
}

export function mergeCleanDictSources(
  sources: CleanDictSourcesInput,
  rejectedOut?: Array<{ id: string; word: string; reason: string }>,
): unknown[] {
  const byId = new Map<string, MergedRawEntry>();
  const byKey = new Map<string, MergedRawEntry[]>();
  const byWord = new Map<string, MergedRawEntry[]>();

  const register = (entry: MergedRawEntry): boolean => {
    if (byId.has(entry.id)) {
      return false;
    }
    byId.set(entry.id, entry);
    const key = normalizeWordReadingKey(entry.word, entry.reading);
    const keyList = byKey.get(key) ?? [];
    keyList.push(entry);
    byKey.set(key, keyList);
    const wordList = byWord.get(entry.word) ?? [];
    wordList.push(entry);
    byWord.set(entry.word, wordList);
    return true;
  };

  const readBucket = <T>(
    bucketName: "jmdict" | "tufs" | "wiktionaryVi" | "talpco",
    raw: unknown,
  ): T[] => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      rejectedOut?.push({
        id: `grouped-${bucketName}`,
        word: "",
        reason: "invalid-bucket",
      });
      return [];
    }
    return raw as T[];
  };

  const jmdictItems = readBucket<JmdictSourceItem>("jmdict", sources.jmdict);
  const tufsItems = readBucket<TufsSourceItem>("tufs", sources.tufs);
  const wiktItems = readBucket<WiktionaryViSourceItem>(
    "wiktionaryVi",
    sources.wiktionaryVi,
  );
  const talpcoItems = readBucket<TalpcoSourceItem>("talpco", sources.talpco);

  const reservedIds = new Set<string>();
  for (const item of [...jmdictItems, ...tufsItems, ...wiktItems]) {
    if (
      isRecord(item) &&
      typeof item.id === "string" &&
      item.id.trim().length > 0
    ) {
      reservedIds.add(item.id.trim());
    }
  }

  let tufsAutoId = 1;
  let wiktAutoId = 1;
  const nextTufsAutoId = (): string => {
    let candidate = `tufs-${tufsAutoId++}`;
    while (byId.has(candidate) || reservedIds.has(candidate)) {
      candidate = `tufs-${tufsAutoId++}`;
    }
    return candidate;
  };
  const nextWiktAutoId = (): string => {
    let candidate = `wikt-${wiktAutoId++}`;
    while (byId.has(candidate) || reservedIds.has(candidate)) {
      candidate = `wikt-${wiktAutoId++}`;
    }
    return candidate;
  };

  for (let idx = 0; idx < jmdictItems.length; idx++) {
    const item = jmdictItems[idx];
    if (isRecord(item)) {
      assertNoKanjiDictVnInRecord(item);
    }
    if (
      !isRecord(item) ||
      typeof item.word !== "string" ||
      typeof item.reading !== "string" ||
      !Array.isArray(item.sensesEn)
    ) {
      rejectedOut?.push({
        id: `jmdict-${idx}`,
        word:
          isRecord(item) && typeof item.word === "string"
            ? item.word.trim()
            : "",
        reason: "invalid-record",
      });
      continue;
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      rejectedOut?.push({
        id: safeIdString(item.id, `grouped-jmdict-${idx}`),
        word: item.word.trim(),
        reason: "invalid-record",
      });
      continue;
    }
    const trimmedId = item.id.trim();
    const word = item.word.trim();
    const reading = item.reading.trim();
    if (!word || !reading) {
      rejectedOut?.push({
        id: trimmedId,
        word,
        reason: "missing-word-or-reading",
      });
      continue;
    }
    if (
      isUnsafeText(trimmedId) ||
      isUnsafeText(word) ||
      isUnsafeText(reading)
    ) {
      rejectedOut?.push({
        id: trimmedId,
        word,
        reason: "unsafe-content",
      });
      continue;
    }
    if (item.sensesEn.length === 0) {
      rejectedOut?.push({
        id: trimmedId,
        word,
        reason: "empty-senses",
      });
      continue;
    }
    const entry: MergedRawEntry = {
      id: trimmedId,
      word,
      reading,
      wordClass: item.wordClass,
      pos: item.pos,
      tags: Array.isArray(item.tags) ? item.tags : undefined,
      transitivity: extractTransitivity(item.transitivity, item.tags),
      jlpt: item.jlpt,
      jlptSource: item.jlptSource,
      hanViet: item.hanViet,
      hanVietStatus: item.hanVietStatus,
      hanVietSource: item.hanVietSource,
      pitch: item.pitch,
      sensesVi: [],
      sensesEn: item.sensesEn.map((s) => {
        if (typeof s !== "string" && !isRecord(s)) {
          return s as unknown as Record<string, unknown>;
        }
        const prov = resolveGroupedProvenance(
          item.source,
          item.license,
          typeof s === "string" ? undefined : s.source,
          typeof s === "string" ? undefined : s.license,
          "jmdict-en",
          "CC-BY-SA-4.0",
          ALLOWED_SENSE_LICENSES,
        );
        return typeof s === "string"
          ? {
              text: s,
              source: prov.source,
              license: prov.license,
              reviewed: false,
            }
          : {
              ...s,
              source: prov.source,
              license: prov.license,
              reviewed: s.reviewed ?? false,
            };
      }),
      examples: [],
    };
    if (!register(entry)) {
      rejectedOut?.push({
        id: entry.id,
        word: entry.word,
        reason: "duplicate-id",
      });
    }
  }

  for (let idx = 0; idx < tufsItems.length; idx++) {
    const item = tufsItems[idx];
    if (isRecord(item)) {
      assertNoKanjiDictVnInRecord(item);
    }
    if (
      !isRecord(item) ||
      typeof item.word !== "string" ||
      typeof item.reading !== "string" ||
      !Array.isArray(item.sensesVi)
    ) {
      rejectedOut?.push({
        id: `tufs-row-${idx}`,
        word:
          isRecord(item) && typeof item.word === "string"
            ? item.word.trim()
            : "",
        reason: "invalid-record",
      });
      continue;
    }
    if (item.id !== undefined) {
      if (typeof item.id !== "string" || item.id.trim().length === 0) {
        rejectedOut?.push({
          id: safeIdString(item.id, `grouped-tufs-${idx}`),
          word: item.word.trim(),
          reason: "invalid-record",
        });
        continue;
      }
      if (isUnsafeText(item.id.trim())) {
        rejectedOut?.push({
          id: item.id.trim(),
          word: item.word.trim(),
          reason: "unsafe-content",
        });
        continue;
      }
    }
    const word = item.word.trim();
    const reading = item.reading.trim();
    if (!word || !reading) {
      rejectedOut?.push({
        id: safeIdString(item.id ?? item.entryId, `grouped-tufs-${idx}`),
        word,
        reason: "missing-word-or-reading",
      });
      continue;
    }
    if (isUnsafeText(word) || isUnsafeText(reading)) {
      rejectedOut?.push({
        id: safeIdString(item.id ?? item.entryId, `grouped-tufs-${idx}`),
        word,
        reason: "unsafe-content",
      });
      continue;
    }
    const key = normalizeWordReadingKey(word, reading);
    const candidates = byKey.get(key);

    const tufsSenses = item.sensesVi.map((s) => {
      if (typeof s !== "string" && !isRecord(s)) {
        return s as unknown as Record<string, unknown>;
      }
      const prov = resolveGroupedProvenance(
        item.source,
        item.license,
        typeof s === "string" ? undefined : s.source,
        typeof s === "string" ? undefined : s.license,
        "tufs-vi",
        "CC-BY-4.0",
        ALLOWED_SENSE_LICENSES,
      );
      return typeof s === "string"
        ? {
            text: s,
            source: prov.source,
            license: prov.license,
            reviewed: item.reviewed ?? false,
          }
        : {
            ...s,
            source: prov.source,
            license: prov.license,
            reviewed: s.reviewed ?? item.reviewed ?? false,
          };
    });
    const tufsExamples: Array<Record<string, unknown>> =
      item.examples === undefined
        ? []
        : !Array.isArray(item.examples)
          ? [
              {
                ja: "",
                vi: "",
                source: "invalid-examples-field",
                license: null,
              },
            ]
          : item.examples.map((ex) => {
              if (!isRecord(ex)) {
                return ex as unknown as Record<string, unknown>;
              }
              const prov = resolveGroupedProvenance(
                item.source,
                item.license,
                ex.source,
                ex.license,
                "tufs",
                "CC-BY-4.0",
                ALLOWED_EXAMPLE_LICENSES,
                "tufs-vi",
              );
              return {
                ja: ex.ja,
                vi: ex.vi,
                source: prov.source,
                license: prov.license,
                ...(ex.sentenceId ? { sentenceId: ex.sentenceId } : {}),
              };
            });

    if (item.entryId !== undefined) {
      if (
        typeof item.entryId !== "string" ||
        item.entryId.trim().length === 0
      ) {
        rejectedOut?.push({
          id: safeIdString(item.entryId, `grouped-tufs-${idx}`),
          word,
          reason: "invalid-record",
        });
        continue;
      }
      const trimmedEntryId = item.entryId.trim();
      if (isUnsafeText(trimmedEntryId)) {
        rejectedOut?.push({
          id: trimmedEntryId,
          word,
          reason: "unsafe-content",
        });
        continue;
      }
      const explicitTarget = byId.get(trimmedEntryId);
      if (
        explicitTarget &&
        normalizeWordReadingKey(explicitTarget.word, explicitTarget.reading) ===
          key &&
        canAttachTufsSense(explicitTarget, item)
      ) {
        explicitTarget.sensesVi.push(...tufsSenses);
        explicitTarget.examples.push(...tufsExamples);
      }
      continue;
    }

    if (candidates && candidates.length === 1) {
      const only = candidates[0];
      if (only && canAttachTufsSense(only, item)) {
        only.sensesVi.push(...tufsSenses);
        only.examples.push(...tufsExamples);
      }
    } else if (candidates && candidates.length > 1) {
      if (item.reviewed === true) {
        const trimmedItemId = typeof item.id === "string" ? item.id.trim() : "";
        const explicit = trimmedItemId
          ? candidates.find((c) => c.id === trimmedItemId)
          : undefined;
        if (explicit) {
          explicit.sensesVi.push(...tufsSenses);
          explicit.examples.push(...tufsExamples);
        }
      } else {
        const matched = candidates.filter((c) => canAttachTufsSense(c, item));
        if (matched.length === 1) {
          matched[0]?.sensesVi.push(...tufsSenses);
          matched[0]?.examples.push(...tufsExamples);
        }
      }
    } else {
      let standaloneId: string;
      if (item.id !== undefined) {
        if (typeof item.id !== "string" || item.id.trim().length === 0) {
          continue;
        }
        standaloneId = item.id.trim();
        if (byId.has(standaloneId)) {
          rejectedOut?.push({
            id: standaloneId,
            word,
            reason: "duplicate-id",
          });
          continue;
        }
      } else {
        standaloneId = nextTufsAutoId();
      }
      const standalone: MergedRawEntry = {
        id: standaloneId,
        word,
        reading,
        wordClass: item.wordClass,
        pos: item.pos,
        tags: Array.isArray(item.tags) ? item.tags : undefined,
        transitivity: extractTransitivity(item.transitivity, item.tags),
        sensesVi: tufsSenses,
        sensesEn: [],
        examples: tufsExamples,
      };
      if (!register(standalone)) {
        rejectedOut?.push({
          id: standalone.id,
          word,
          reason: "duplicate-id",
        });
      }
    }
  }

  for (let idx = 0; idx < wiktItems.length; idx++) {
    const item = wiktItems[idx];
    if (isRecord(item)) {
      assertNoKanjiDictVnInRecord(item);
    }
    if (
      !isRecord(item) ||
      typeof item.word !== "string" ||
      typeof item.reading !== "string" ||
      !Array.isArray(item.sensesVi)
    ) {
      rejectedOut?.push({
        id: `wikt-row-${idx}`,
        word:
          isRecord(item) && typeof item.word === "string"
            ? item.word.trim()
            : "",
        reason: "invalid-record",
      });
      continue;
    }
    let trimmedWiktId: string | undefined;
    if (item.id !== undefined) {
      if (typeof item.id !== "string" || item.id.trim().length === 0) {
        rejectedOut?.push({
          id: safeIdString(item.id, `grouped-wiktionaryVi-${idx}`),
          word: item.word.trim(),
          reason: "invalid-record",
        });
        continue;
      }
      trimmedWiktId = item.id.trim();
      if (isUnsafeText(trimmedWiktId)) {
        rejectedOut?.push({
          id: trimmedWiktId,
          word: item.word.trim(),
          reason: "unsafe-content",
        });
        continue;
      }
    }
    const word = item.word.trim();
    const reading = item.reading.trim();
    if (!word || !reading) {
      rejectedOut?.push({
        id: trimmedWiktId ?? `grouped-wiktionaryVi-${idx}`,
        word,
        reason: "missing-word-or-reading",
      });
      continue;
    }
    if (isUnsafeText(word) || isUnsafeText(reading)) {
      rejectedOut?.push({
        id: trimmedWiktId ?? `grouped-wiktionaryVi-${idx}`,
        word,
        reason: "unsafe-content",
      });
      continue;
    }
    const key = normalizeWordReadingKey(word, reading);
    const wiktSenses = item.sensesVi.map((s) => {
      if (!isRecord(s)) {
        return s as unknown as Record<string, unknown>;
      }
      const prov = resolveGroupedProvenance(
        item.source,
        item.license,
        s.source,
        s.license,
        "wiktionary-vi",
        "CC-BY-SA-4.0",
        ALLOWED_SENSE_LICENSES,
      );
      return {
        text: s.text,
        source: prov.source,
        license: prov.license,
        reviewed: s.reviewed ?? false,
        ...(s.attribution ? { attribution: s.attribution } : {}),
      };
    });

    if (trimmedWiktId !== undefined) {
      const idTarget = byId.get(trimmedWiktId);
      if (idTarget) {
        if (normalizeWordReadingKey(idTarget.word, idTarget.reading) === key) {
          idTarget.sensesVi.push(...wiktSenses);
        } else {
          rejectedOut?.push({
            id: trimmedWiktId,
            word,
            reason: "duplicate-id",
          });
        }
        continue;
      }
      if ((byKey.get(key)?.length ?? 0) > 0) {
        continue;
      }
      const standalone: MergedRawEntry = {
        id: trimmedWiktId,
        word,
        reading,
        sensesVi: wiktSenses,
        sensesEn: [],
        examples: [],
      };
      if (!register(standalone)) {
        rejectedOut?.push({
          id: standalone.id,
          word,
          reason: "duplicate-id",
        });
      }
      continue;
    }

    const candidates = byKey.get(key);
    if (candidates && candidates.length === 1) {
      candidates[0]?.sensesVi.push(...wiktSenses);
    } else if (!candidates || candidates.length === 0) {
      const standalone: MergedRawEntry = {
        id: nextWiktAutoId(),
        word,
        reading,
        sensesVi: wiktSenses,
        sensesEn: [],
        examples: [],
      };
      register(standalone);
    }
  }

  for (let idx = 0; idx < talpcoItems.length; idx++) {
    const item = talpcoItems[idx];
    if (
      !isRecord(item) ||
      typeof item.word !== "string" ||
      (item.reading !== undefined && typeof item.reading !== "string")
    ) {
      rejectedOut?.push({
        id: `talpco-row-${idx}`,
        word:
          isRecord(item) && typeof item.word === "string"
            ? item.word.trim()
            : "",
        reason: "invalid-record",
      });
      continue;
    }
    const word = item.word.trim();
    const reading = item.reading?.trim();
    const prov = resolveGroupedProvenance(
      item.source,
      item.license,
      undefined,
      undefined,
      "talpco",
      "CC-BY-4.0",
      ALLOWED_EXAMPLE_LICENSES,
    );
    const example: Record<string, unknown> = {
      ja: item.ja,
      vi: item.vi,
      source: prov.source,
      license: prov.license,
      ...(item.sentenceId ? { sentenceId: item.sentenceId } : {}),
    };
    if (reading) {
      const exactCandidates = byKey.get(normalizeWordReadingKey(word, reading));
      if (exactCandidates && exactCandidates.length === 1) {
        exactCandidates[0]?.examples.push(example);
      }
      continue;
    }
    const wordCandidates = byWord.get(word);
    if (wordCandidates && wordCandidates.length === 1) {
      wordCandidates[0]?.examples.push(example);
    }
  }

  return Array.from(byId.values()).map((e) => {
    const out: Record<string, unknown> = {
      id: e.id,
      word: e.word,
      reading: e.reading,
    };
    if (e.wordClass) out.wordClass = e.wordClass;
    if (e.pos) out.pos = e.pos;
    if (e.tags && e.tags.length > 0) out.tags = e.tags;
    if (e.transitivity) out.transitivity = e.transitivity;
    if (e.jlpt) out.jlpt = e.jlpt;
    if (e.jlptSource) out.jlptSource = e.jlptSource;
    if (e.hanViet) out.hanViet = e.hanViet;
    if (e.hanVietStatus) out.hanVietStatus = e.hanVietStatus;
    if (e.hanVietSource) out.hanVietSource = e.hanVietSource;
    if (e.pitch) out.pitch = e.pitch;
    if (e.sensesVi.length > 0) out.sensesVi = e.sensesVi;
    if (e.sensesEn.length > 0) out.sensesEn = e.sensesEn;
    if (e.examples.length > 0) out.examples = e.examples;
    return out;
  });
}

function isCleanDictSourcesInput(
  value: unknown,
): value is CleanDictSourcesInput {
  if (!isRecord(value)) return false;
  return (
    "jmdict" in value ||
    "tufs" in value ||
    "wiktionaryVi" in value ||
    "talpco" in value
  );
}

function filterExamples(
  rawExamples: unknown,
  ctx: { entryId: string; word: string },
): { kept: DictExample[] | undefined; rejected: RejectedSenseLog[] } {
  const rejected: RejectedSenseLog[] = [];
  if (!Array.isArray(rawExamples) || rawExamples.length === 0) {
    return { kept: undefined, rejected };
  }
  const clean: DictExample[] = [];
  for (const ex of rawExamples) {
    if (!isRecord(ex)) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang: "example",
        rawText: "",
        reason: "empty-sense",
      });
      continue;
    }
    const ja = typeof ex.ja === "string" ? ex.ja.trim() : "";
    const vi = typeof ex.vi === "string" ? ex.vi.trim() : "";
    const rawText = `${ja}${ja && vi ? " | " : ""}${vi}`;
    if (!ja || !vi) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang: "example",
        rawText,
        reason: "empty-sense",
      });
      continue;
    }
    if (isUnsafeText(ja) || isUnsafeText(vi)) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang: "example",
        rawText,
        reason: "html-or-null-byte",
      });
      continue;
    }
    if (
      typeof ex.source !== "string" ||
      isDisallowedSource(ex.source) ||
      !ALLOWED_EXAMPLE_SOURCES.has(ex.source as DictExampleSource)
    ) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang: "example",
        rawText,
        reason: "disallowed-bridge-or-reverse-source",
      });
      continue;
    }
    const source = ex.source as DictExampleSource;
    if (
      isDisallowedLicense(ex.license) ||
      !ALLOWED_LICENSES.has(ex.license as DictLicense) ||
      !ALLOWED_EXAMPLE_LICENSES[source].has(ex.license as DictLicense)
    ) {
      rejected.push({
        entryId: ctx.entryId,
        word: ctx.word,
        lang: "example",
        rawText,
        reason: "disallowed-license",
      });
      continue;
    }
    const item: DictExample = {
      ja,
      vi,
      source,
      license: ex.license as DictLicense,
    };
    if (
      typeof ex.sentenceId === "string" &&
      ex.sentenceId.trim().length > 0 &&
      !isUnsafeText(ex.sentenceId)
    ) {
      item.sentenceId = ex.sentenceId.trim();
    }
    clean.push(item);
  }
  return { kept: clean.length > 0 ? clean : undefined, rejected };
}

function computeCoverageMetric(
  vocab: VocabWord[],
  acceptedByKey: Map<string, DictEntry[]>,
): DictCoverageMetric {
  const total = vocab.length;
  if (total === 0) {
    return {
      total: 0,
      coveredVi: 0,
      coveredEn: 0,
      coverageRateVi: null,
      status: "unmeasured",
    };
  }
  let coveredVi = 0;
  let coveredEn = 0;
  for (const v of vocab) {
    const matches =
      acceptedByKey.get(normalizeWordReadingKey(v.word, v.reading)) ?? [];
    if (matches.some((e) => (e.sensesVi?.length ?? 0) > 0)) {
      coveredVi += 1;
    }
    if (matches.some((e) => (e.sensesEn?.length ?? 0) > 0)) {
      coveredEn += 1;
    }
  }
  return {
    total,
    coveredVi,
    coveredEn,
    coverageRateVi: Number((coveredVi / total).toFixed(4)),
    status: "measured",
  };
}

function computeStratifiedSample(
  input?: AuditDictPackOptions["stratifiedSample"],
): DictStratifiedSampleMetric {
  if (input === undefined) {
    return {
      sampleSize: 0,
      verifiedCorrect: 0,
      accuracy: null,
      status: "unmeasured",
    };
  }
  if (
    typeof input.sampleSize !== "number" ||
    !Number.isSafeInteger(input.sampleSize) ||
    input.sampleSize < 0
  ) {
    throw new Error(
      `Invalid stratifiedSample.sampleSize: ${String(input.sampleSize)}`,
    );
  }
  if (
    typeof input.verifiedCorrect !== "number" ||
    !Number.isSafeInteger(input.verifiedCorrect) ||
    input.verifiedCorrect < 0
  ) {
    throw new Error(
      `Invalid stratifiedSample.verifiedCorrect: ${String(input.verifiedCorrect)}`,
    );
  }
  if (input.verifiedCorrect > input.sampleSize) {
    throw new Error(
      `Invalid stratifiedSample: verifiedCorrect (${input.verifiedCorrect}) exceeds sampleSize (${input.sampleSize})`,
    );
  }
  if (input.sampleSize === 0) {
    return {
      sampleSize: 0,
      verifiedCorrect: 0,
      accuracy: null,
      status: "unmeasured",
    };
  }
  return {
    sampleSize: input.sampleSize,
    verifiedCorrect: input.verifiedCorrect,
    accuracy: Number((input.verifiedCorrect / input.sampleSize).toFixed(4)),
    status: "measured",
  };
}

export function auditAndBuildDictPack(
  rawInput: unknown[] | CleanDictSourcesInput,
  minnaVocab: VocabWord[] = [],
  kanjiumPitch: ReadonlyMap<string, number[] | PitchEntry> = new Map(),
  options?: AuditDictPackOptions,
): SemanticAuditReport {
  const reviewedHanVietMap = options?.reviewedHanVietMap;
  if (reviewedHanVietMap) {
    for (const [k, v] of reviewedHanVietMap) {
      assertNoKanjiDictVn([
        k,
        v.kanji,
        v.hanViet,
        v.reviewedBy,
        v.reviewedAt,
        ...v.sourceBasis,
      ]);
    }
  }

  const normalizedPitchMap = normalizePitchEntries(kanjiumPitch);
  const rejected: Array<{ id: string; word: string; reason: string }> = [];
  const rawEntries = Array.isArray(rawInput)
    ? rawInput
    : mergeCleanDictSources(rawInput, rejected);

  const minnaByKey = new Map<string, VocabWord>();
  for (const v of minnaVocab) {
    minnaByKey.set(normalizeWordReadingKey(v.word, v.reading), v);
  }
  const curriculumHanVietByKey = new Map<string, string>();
  for (const v of [...minnaVocab, ...(options?.n3Vocab ?? [])]) {
    const hv = v.hanViet?.trim();
    if (hv && !isUnsafeText(hv)) {
      curriculumHanVietByKey.set(
        normalizeWordReadingKey(v.word, v.reading),
        hv,
      );
    }
  }

  const accepted: DictEntry[] = [];
  const rejectedSenses: RejectedSenseLog[] = [];
  const minnaMismatchWarnings: Array<{
    word: string;
    dictVi: string;
    minnaVi: string;
  }> = [];
  let minnaOverlapCount = 0;

  const reservedFlatIds = new Set<string>();
  for (const raw of rawEntries) {
    if (
      isRecord(raw) &&
      typeof raw.id === "string" &&
      raw.id.trim().length > 0
    ) {
      reservedFlatIds.add(raw.id.trim());
    }
  }
  const reservedPositionalIds = new Set<string>();
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (
      isRecord(raw) &&
      raw.id === undefined &&
      !reservedFlatIds.has(`row-${i}`)
    ) {
      reservedPositionalIds.add(`row-${i}`);
    }
  }
  const seenIds = new Set<string>();
  let flatAutoIdx = 0;
  const nextFlatAutoId = (preferredIndex: number): string => {
    const preferred = `row-${preferredIndex}`;
    if (!reservedFlatIds.has(preferred) && !seenIds.has(preferred)) {
      return preferred;
    }
    let cand = `row-${flatAutoIdx++}`;
    while (
      reservedFlatIds.has(cand) ||
      reservedPositionalIds.has(cand) ||
      seenIds.has(cand)
    ) {
      cand = `row-${flatAutoIdx++}`;
    }
    return cand;
  };

  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (!isRecord(raw)) {
      rejected.push({ id: `row-${i}`, word: "", reason: "invalid-record" });
      continue;
    }
    const word = typeof raw.word === "string" ? raw.word.trim() : "";
    const reading = typeof raw.reading === "string" ? raw.reading.trim() : "";
    if (
      raw.id !== undefined &&
      (typeof raw.id !== "string" || raw.id.trim().length === 0)
    ) {
      rejected.push({ id: `row-${i}`, word, reason: "invalid-id" });
      continue;
    }
    const id = typeof raw.id === "string" ? raw.id.trim() : nextFlatAutoId(i);

    if (!id || !word || !reading) {
      rejected.push({ id, word, reason: "missing-word-or-reading" });
      continue;
    }
    if (isUnsafeText(id) || isUnsafeText(word) || isUnsafeText(reading)) {
      rejected.push({ id, word, reason: "unsafe-content" });
      continue;
    }
    if (seenIds.has(id)) {
      rejected.push({ id, word, reason: "duplicate-id" });
      continue;
    }

    let entrySource: DictSenseSource | undefined;
    if (raw.source !== undefined) {
      if (
        typeof raw.source !== "string" ||
        isDisallowedSource(raw.source) ||
        !ALLOWED_ALL_SOURCES.has(raw.source as DictSenseSource)
      ) {
        rejected.push({
          id,
          word,
          reason: "disallowed-bridge-or-reverse-source",
        });
        continue;
      }
      entrySource = raw.source as DictSenseSource;
    }

    let entryLicense: DictLicense | undefined;
    if (raw.license !== undefined) {
      if (
        isDisallowedLicense(raw.license) ||
        !ALLOWED_LICENSES.has(raw.license as DictLicense) ||
        (entrySource !== undefined &&
          !ALLOWED_SENSE_LICENSES[entrySource].has(raw.license as DictLicense))
      ) {
        rejected.push({ id, word, reason: "disallowed-license" });
        continue;
      }
      entryLicense = raw.license as DictLicense;
    }

    const enResult = filterSensesEn(raw.sensesEn, {
      entryId: id,
      word,
      defaultSource: entrySource,
      defaultLicense: entryLicense,
      defaultReviewed: typeof raw.reviewed === "boolean" ? raw.reviewed : false,
      defaultAttribution: raw.attribution,
    });
    const viResult = filterSensesVi(raw.sensesVi, {
      entryId: id,
      word,
      defaultSource: entrySource,
      defaultLicense: entryLicense,
      defaultReviewed: typeof raw.reviewed === "boolean" ? raw.reviewed : false,
      defaultAttribution: raw.attribution,
      enSenseTexts: enResult.kept.map((s) => s.text),
    });

    const examplesResult = filterExamples(raw.examples, { entryId: id, word });
    rejectedSenses.push(
      ...viResult.rejected,
      ...enResult.rejected,
      ...examplesResult.rejected,
    );

    if (viResult.kept.length === 0 && enResult.kept.length === 0) {
      const firstReason =
        viResult.rejected[0]?.reason ??
        enResult.rejected[0]?.reason ??
        "empty-senses";
      rejected.push({ id, word, reason: firstReason });
      continue;
    }

    assertNoKanjiDictVnInRecord(raw);

    const pitch =
      normalizedPitchMap.get(normalizePitchLookupKey(word, reading)) ??
      extractExactPitchDownsteps(raw.pitch);
    const wordClass =
      typeof raw.wordClass === "string" &&
      ALLOWED_WORD_CLASSES.has(raw.wordClass as WordClass)
        ? (raw.wordClass as WordClass)
        : (inferWordClass(word, reading) ?? undefined);

    const entry: DictEntry = {
      id,
      word,
      reading,
      readingNorm: normalizeQuery(reading),
    };
    if (viResult.kept.length > 0) {
      entry.sensesVi = viResult.kept;
    }
    if (enResult.kept.length > 0) {
      entry.sensesEn = enResult.kept;
    }
    if (entrySource !== undefined) {
      entry.source = entrySource;
    }
    if (entryLicense !== undefined) {
      entry.license = entryLicense;
    }
    if (!hasAtejiOrGikun(raw) && !hasOkurigana(word)) {
      const reviewed = reviewedHanVietMap?.get(word);
      if (
        reviewed &&
        reviewed.status === "reviewed" &&
        reviewed.hanViet.trim().length > 0 &&
        !isUnsafeText(reviewed.hanViet)
      ) {
        entry.hanViet = reviewed.hanViet.trim();
        entry.hanVietStatus = "reviewed";
      } else {
        const curriculumHanViet = curriculumHanVietByKey.get(
          normalizeWordReadingKey(word, reading),
        );
        if (curriculumHanViet) {
          entry.hanViet = curriculumHanViet;
          entry.hanVietStatus = "reviewed";
        }
      }
    }
    if (pitch && pitch.length > 0) {
      entry.pitch = pitch;
    }
    if (
      raw.jlptSource === "tanos" &&
      typeof raw.jlpt === "string" &&
      ALLOWED_JLPT.has(raw.jlpt as DictJlptLevel)
    ) {
      entry.jlpt = raw.jlpt as DictJlptLevel;
      entry.jlptSource = "tanos";
    }
    if (wordClass) {
      entry.wordClass = wordClass;
    }
    if (
      typeof raw.pos === "string" &&
      raw.pos.trim().length > 0 &&
      !isUnsafeText(raw.pos)
    ) {
      entry.pos = raw.pos.trim();
    }
    if (raw.transitivity === "vi" || raw.transitivity === "vt") {
      entry.transitivity = raw.transitivity;
    }
    if (examplesResult.kept) {
      entry.examples = examplesResult.kept;
    }

    seenIds.add(id);
    accepted.push(entry);

    if (viResult.kept.length > 0) {
      const minnaHit = minnaByKey.get(normalizeWordReadingKey(word, reading));
      if (minnaHit) {
        minnaOverlapCount += 1;
        const viTexts = viResult.kept.map((s) => s.text);
        if (!hasMeaningOverlap(viTexts, minnaHit.meaning)) {
          minnaMismatchWarnings.push({
            word,
            dictVi: formatEntryMeaning(entry),
            minnaVi: minnaHit.meaning,
          });
        }
      }
    }
  }

  const minnaCrossCheckPassRate =
    minnaOverlapCount === 0
      ? null
      : Number(
          (
            (minnaOverlapCount - minnaMismatchWarnings.length) /
            minnaOverlapCount
          ).toFixed(4),
        );
  const minnaCrossCheckStatus: "measured" | "unmeasured" =
    minnaOverlapCount === 0 ? "unmeasured" : "measured";

  const acceptedByKey = new Map<string, DictEntry[]>();
  const humanReviewedSenses: Record<string, number> = {};

  for (const entry of accepted) {
    const key = normalizeWordReadingKey(entry.word, entry.reading);
    const byK = acceptedByKey.get(key) ?? [];
    byK.push(entry);
    acceptedByKey.set(key, byK);

    for (const s of [...(entry.sensesVi ?? []), ...(entry.sensesEn ?? [])]) {
      if (s.reviewed) {
        humanReviewedSenses[s.source] =
          (humanReviewedSenses[s.source] ?? 0) + 1;
      }
    }
  }

  const coverageN4 = computeCoverageMetric(minnaVocab, acceptedByKey);
  const coverageN3 = computeCoverageMetric(
    options?.n3Vocab ?? [],
    acceptedByKey,
  );
  const stratifiedSample = computeStratifiedSample(options?.stratifiedSample);

  return {
    accepted,
    rejected,
    rejectedSenses,
    minnaOverlapCount,
    minnaCrossCheckPassRate,
    minnaCrossCheckStatus,
    minnaMismatchWarnings,
    coverageN4,
    coverageN3,
    humanReviewedSenses,
    stratifiedSample,
  };
}

function loadOptionalVocab(path: string): VocabWord[] {
  if (!existsSync(path)) return [];
  const parsed = safeJsonParse<unknown>(readFileSync(path, "utf8"));
  return Array.isArray(parsed) ? (parsed as VocabWord[]) : [];
}

function loadOptionalPitchMap(path: string): Map<string, number[]> {
  if (!existsSync(path)) return new Map();
  const pitchRaw = safeJsonParse<Record<string, unknown>>(
    readFileSync(path, "utf8"),
  );
  if (!isRecord(pitchRaw)) return new Map();
  return normalizePitchEntries(Object.entries(pitchRaw));
}

export function buildDictPackFromFile(
  root: string,
  sourcePath: string,
  options?: {
    auditOnly?: boolean;
    version?: string;
    kanjiumPath?: string;
    n4VocabPath?: string;
    n3VocabPath?: string;
    reviewedHanVietPath?: string;
    stratifiedSample?: { sampleSize: number; verifiedCorrect: number };
  },
): { report: SemanticAuditReport; outPath?: string; sha256?: string } {
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing dictionary source JSON: ${sourcePath}`);
  }
  const rawInput = safeJsonParse<unknown>(readFileSync(sourcePath, "utf8"));
  if (!Array.isArray(rawInput) && !isCleanDictSourcesInput(rawInput)) {
    throw new Error(
      "Dictionary source JSON must be an array of entries or a CleanDictSourcesInput object",
    );
  }

  const n4VocabPath =
    options?.n4VocabPath ?? join(root, "infra/content/n4/vocabulary.json");
  const n3VocabPath =
    options?.n3VocabPath ?? join(root, "infra/content/n3/vocabulary.json");
  const minnaVocab = loadOptionalVocab(n4VocabPath);
  const n3Vocab = loadOptionalVocab(n3VocabPath);

  const pitchPath =
    options?.kanjiumPath ??
    join(root, "infra/extensions-dist/n4/pitch-n4.json");
  const kanjiumPitch = loadOptionalPitchMap(pitchPath);

  let reviewedHanVietMap: Map<string, ReviewedHanVietEntry> | undefined;
  if (options?.reviewedHanVietPath) {
    if (!existsSync(options.reviewedHanVietPath)) {
      throw new Error(
        `Missing reviewed Han Viet JSON: ${options.reviewedHanVietPath}`,
      );
    }
    const reviewedRaw = safeJsonParse<unknown>(
      readFileSync(options.reviewedHanVietPath, "utf8"),
    );
    reviewedHanVietMap = loadReviewedHanVietMap(reviewedRaw);
  }

  const report = auditAndBuildDictPack(rawInput, minnaVocab, kanjiumPitch, {
    n3Vocab,
    reviewedHanVietMap,
    stratifiedSample: options?.stratifiedSample,
  });
  if (options?.auditOnly) {
    return { report };
  }
  if (
    report.accepted.length === 0 &&
    report.rejected.some((r) => r.reason === "invalid-bucket")
  ) {
    throw new Error(
      "Refusing to write empty dictionary pack: all supplied grouped buckets were malformed",
    );
  }

  const v2Entries: DictEntryV2Raw[] = report.accepted.map((e) => {
    const rawEntry: DictEntryV2Raw = {
      id: e.id,
      word: e.word,
      reading: e.reading,
      readingNorm: e.readingNorm,
    };
    if (e.hanViet !== undefined) rawEntry.hanViet = e.hanViet;
    if (e.hanVietStatus !== undefined) rawEntry.hanVietStatus = e.hanVietStatus;
    if (e.pitch !== undefined) rawEntry.pitch = e.pitch;
    if (e.jlpt !== undefined && e.jlptSource === "tanos") {
      rawEntry.jlpt = e.jlpt;
      rawEntry.jlptSource = "tanos";
    }
    if (e.wordClass !== undefined) rawEntry.wordClass = e.wordClass;
    if (e.pos !== undefined) rawEntry.pos = e.pos;
    if (e.transitivity !== undefined) rawEntry.transitivity = e.transitivity;
    if (e.sensesVi !== undefined && e.sensesVi.length > 0) {
      rawEntry.sensesVi = e.sensesVi;
    }
    if (e.sensesEn !== undefined && e.sensesEn.length > 0) {
      rawEntry.sensesEn = e.sensesEn;
    }
    if (e.examples !== undefined && e.examples.length > 0) {
      rawEntry.examples = e.examples.filter(
        (ex): ex is DictExample => ex.source !== undefined,
      );
    }
    if (e.source !== undefined) rawEntry.source = e.source;
    if (e.license !== undefined) rawEntry.license = e.license;
    return rawEntry;
  });

  const entriesHash = createHash("sha256")
    .update(JSON.stringify(v2Entries))
    .digest("hex");

  const pack: DictPackV2Raw = {
    id: "dict-javi-core",
    schemaVersion: 2,
    version: options?.version ?? "2.0.0",
    entryCount: v2Entries.length,
    sha256: entriesHash,
    auditedAt: new Date().toISOString(),
    qaSummary: {
      totalChecked: report.accepted.length + report.rejected.length,
      rejectedCount: report.rejected.length,
      minnaOverlapCount: report.minnaOverlapCount,
      minnaCrossCheckPassRate: report.minnaCrossCheckPassRate,
      minnaCrossCheckStatus: report.minnaCrossCheckStatus,
      coverageN4: report.coverageN4,
      coverageN3: report.coverageN3,
      humanReviewedSenses: report.humanReviewedSenses,
      stratifiedSample: report.stratifiedSample,
    },
    entries: v2Entries,
  };

  const checked = validateDictPack(pack);
  if (!checked.ok) {
    throw new Error(
      `Generated dict pack failed validation (${checked.error.code}): ${checked.error.detail}`,
    );
  }

  const outDir = join(root, "infra/extensions-dist");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "dict-javi-core.json.gz");
  const compressed = gzipSync(Buffer.from(JSON.stringify(pack), "utf8"), {
    level: 9,
  });
  writeFileSync(outPath, compressed);
  const sha256 = createHash("sha256").update(compressed).digest("hex");
  return { report, outPath, sha256 };
}

export function parseDictPackCliArgs(
  argv: readonly string[],
  defaultSourcePath: string,
): {
  mode: "audit" | "build";
  sourcePath: string;
  reviewedHanVietPath?: string;
} {
  let mode: "audit" | "build" = "build";
  let sourcePath: string | undefined;
  let reviewedHanVietPath: string | undefined;

  for (const arg of argv) {
    if (arg === "audit" || arg === "build") {
      mode = arg;
    } else if (arg.startsWith("--reviewed-hanviet=")) {
      const value = arg.slice("--reviewed-hanviet=".length).trim();
      if (value.length === 0) {
        throw new Error("--reviewed-hanviet=<path> requires a non-empty path");
      }
      reviewedHanVietPath = value;
    } else if (!arg.startsWith("--") && sourcePath === undefined) {
      sourcePath = arg;
    }
  }

  return {
    mode,
    sourcePath: sourcePath ?? defaultSourcePath,
    ...(reviewedHanVietPath ? { reviewedHanVietPath } : {}),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const cli = parseDictPackCliArgs(
    process.argv.slice(2),
    join(root, "infra/sources/jmdict-vi.json"),
  );
  const result = buildDictPackFromFile(root, cli.sourcePath, {
    auditOnly: cli.mode === "audit",
    reviewedHanVietPath: cli.reviewedHanVietPath,
  });
  console.log(
    JSON.stringify(
      {
        mode: cli.mode,
        accepted: result.report.accepted.length,
        rejected: result.report.rejected.length,
        rejectedSenses: result.report.rejectedSenses.length,
        minnaOverlapCount: result.report.minnaOverlapCount,
        minnaCrossCheckPassRate: result.report.minnaCrossCheckPassRate,
        minnaCrossCheckStatus: result.report.minnaCrossCheckStatus,
        minnaMismatchWarnings: result.report.minnaMismatchWarnings.length,
        coverageN4: result.report.coverageN4,
        coverageN3: result.report.coverageN3,
        humanReviewedSenses: result.report.humanReviewedSenses,
        stratifiedSample: result.report.stratifiedSample,
        outPath: result.outPath,
        sha256: result.sha256,
      },
      null,
      2,
    ),
  );
}
