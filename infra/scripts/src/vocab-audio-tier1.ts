import { normalizePitchLookupKey } from "../../../frontend/src/core/audio/pitch";
import { isSafeEntryPath } from "../../../frontend/src/core/extensions/validate";

export interface KanjiAliveExampleRow {
  word: string;
  reading: string;
  audioPath: string;
  license?: string;
  sourceUrl?: string;
  attribution?: string;
}

export interface TufsAudioRow {
  word: string;
  reading: string;
  audioPath: string;
  lang: string;
  formType?: string;
  license?: string;
  sourceUrl?: string;
  attribution?: string;
}

export interface MatchedClip {
  vocabId: string;
  word: string;
  reading: string;
  lookupKey: string;
  entryKey: string;
  source: "kanji-alive" | "tufs";
  audioPath: string;
  license: "CC-BY-4.0";
  licenseUrl: string;
  sourceUrl?: string;
  attribution: string;
}

export type Tier1RejectReason =
  | "missing-license"
  | "license-nc-nd"
  | "unsupported-license"
  | "non-ja-lang"
  | "sentence-form"
  | "missing-reading"
  | "reading-mismatch";

export interface RejectedClip {
  source: "kanji-alive" | "tufs";
  word: string;
  reading: string;
  audioPath: string;
  reason: Tier1RejectReason;
}

export interface Tier1CoverageReport {
  totalVocab: number;
  kanjiAliveCount: number;
  tufsCount: number;
  packagedClipCount: number;
  unmatchedCount: number;
  packagedCoverageRate: number;
  localWebSpeechExcludedFromCoverage: true;
  localWebSpeechNote: string;
}

const CC_BY_4_URL = "https://creativecommons.org/licenses/by/4.0/";
const KANJI_ALIVE_DEFAULT_SOURCE_URL =
  "https://github.com/kanjialive/kanji-data-media";
const KANJI_ALIVE_DEFAULT_ATTRIBUTION = "Kanji alive (University of Chicago)";
const TUFS_DEFAULT_SOURCE_URL =
  "https://malindo.aa-ken.jp/TUFSOpenLgResources.html";
const TUFS_DEFAULT_ATTRIBUTION =
  "Tokyo University of Foreign Studies (TUFS Language Modules)";
const NC_ND_RE = /(?:^|[^a-z])(?:nc|nd)(?:$|[^a-z])/i;
const SENTENCE_PUNCT_RE = /[。！？?!]/;
const MAX_SINGLE_VOCAB_CHARS = 25;

function checkLicense(license?: unknown): Tier1RejectReason | null {
  if (typeof license !== "string" || license.trim() === "") {
    return "missing-license";
  }
  const trimmed = license.trim();
  if (NC_ND_RE.test(trimmed)) return "license-nc-nd";
  if (trimmed.toLowerCase() !== "cc-by-4.0") return "unsupported-license";
  return null;
}

function isSentenceLike(row: TufsAudioRow): boolean {
  if (row.formType?.trim().toLowerCase() === "sentence") return true;
  const trimmed = row.word.trim();
  if (SENTENCE_PUNCT_RE.test(trimmed)) return true;
  if (trimmed.split(/\s+/).length >= 4) return true;
  return trimmed.length > MAX_SINGLE_VOCAB_CHARS;
}

function wordPart(lookupKey: string): string {
  const sep = lookupKey.indexOf("|");
  return sep === -1 ? lookupKey : lookupKey.slice(0, sep);
}

export function matchTier1AudioSources(
  vocab: ReadonlyArray<{ id: string; word: string; reading: string }>,
  kanjiAliveRows: readonly KanjiAliveExampleRow[],
  tufsRows: readonly TufsAudioRow[],
): {
  matched: MatchedClip[];
  unmatchedIds: string[];
  rejected: RejectedClip[];
  report: Tier1CoverageReport;
} {
  const vocabKeys = new Set<string>();
  const vocabWords = new Set<string>();
  for (const item of vocab) {
    const key = normalizePitchLookupKey(item.word, item.reading);
    vocabKeys.add(key);
    vocabWords.add(wordPart(key));
  }

  const rejected: RejectedClip[] = [];
  const kanjiAliveByKey = new Map<string, KanjiAliveExampleRow>();
  const tufsByKey = new Map<string, TufsAudioRow>();

  for (const row of kanjiAliveRows) {
    const licenseErr = checkLicense(row.license);
    if (licenseErr) {
      rejected.push({
        source: "kanji-alive",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: licenseErr,
      });
      continue;
    }
    if (!row.reading.trim()) {
      rejected.push({
        source: "kanji-alive",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: "missing-reading",
      });
      continue;
    }
    const key = normalizePitchLookupKey(row.word, row.reading);
    if (!vocabKeys.has(key)) {
      if (vocabWords.has(wordPart(key))) {
        rejected.push({
          source: "kanji-alive",
          word: row.word,
          reading: row.reading,
          audioPath: row.audioPath,
          reason: "reading-mismatch",
        });
      }
      continue;
    }
    if (!kanjiAliveByKey.has(key)) {
      kanjiAliveByKey.set(key, row);
    }
  }

  for (const row of tufsRows) {
    if (row.lang !== "ja") {
      rejected.push({
        source: "tufs",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: "non-ja-lang",
      });
      continue;
    }
    if (isSentenceLike(row)) {
      rejected.push({
        source: "tufs",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: "sentence-form",
      });
      continue;
    }
    const licenseErr = checkLicense(row.license);
    if (licenseErr) {
      rejected.push({
        source: "tufs",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: licenseErr,
      });
      continue;
    }
    if (!row.reading.trim()) {
      rejected.push({
        source: "tufs",
        word: row.word,
        reading: row.reading,
        audioPath: row.audioPath,
        reason: "missing-reading",
      });
      continue;
    }
    const key = normalizePitchLookupKey(row.word, row.reading);
    if (!vocabKeys.has(key)) {
      if (vocabWords.has(wordPart(key))) {
        rejected.push({
          source: "tufs",
          word: row.word,
          reading: row.reading,
          audioPath: row.audioPath,
          reason: "reading-mismatch",
        });
      }
      continue;
    }
    if (!tufsByKey.has(key)) {
      tufsByKey.set(key, row);
    }
  }

  const matched: MatchedClip[] = [];
  const unmatchedIds: string[] = [];
  let kanjiAliveCount = 0;
  let tufsCount = 0;

  for (const item of vocab) {
    const key = normalizePitchLookupKey(item.word, item.reading);
    const entryKey = `${item.id}.opus`;
    const ka = kanjiAliveByKey.get(key);
    if (ka) {
      if (!isSafeEntryPath(entryKey)) {
        throw new Error(`Unsafe vocab audio entry key: ${entryKey}`);
      }
      kanjiAliveCount += 1;
      matched.push({
        vocabId: item.id,
        word: item.word,
        reading: item.reading,
        lookupKey: key,
        entryKey,
        source: "kanji-alive",
        audioPath: ka.audioPath,
        license: "CC-BY-4.0",
        licenseUrl: CC_BY_4_URL,
        sourceUrl: ka.sourceUrl ?? KANJI_ALIVE_DEFAULT_SOURCE_URL,
        attribution: ka.attribution ?? KANJI_ALIVE_DEFAULT_ATTRIBUTION,
      });
      continue;
    }

    const tufs = tufsByKey.get(key);
    if (tufs) {
      if (!isSafeEntryPath(entryKey)) {
        throw new Error(`Unsafe vocab audio entry key: ${entryKey}`);
      }
      tufsCount += 1;
      matched.push({
        vocabId: item.id,
        word: item.word,
        reading: item.reading,
        lookupKey: key,
        entryKey,
        source: "tufs",
        audioPath: tufs.audioPath,
        license: "CC-BY-4.0",
        licenseUrl: CC_BY_4_URL,
        sourceUrl: tufs.sourceUrl ?? TUFS_DEFAULT_SOURCE_URL,
        attribution: tufs.attribution ?? TUFS_DEFAULT_ATTRIBUTION,
      });
      continue;
    }

    unmatchedIds.push(item.id);
  }

  const totalVocab = vocab.length;
  const packagedClipCount = kanjiAliveCount + tufsCount;
  const report: Tier1CoverageReport = {
    totalVocab,
    kanjiAliveCount,
    tufsCount,
    packagedClipCount,
    unmatchedCount: unmatchedIds.length,
    packagedCoverageRate: totalVocab > 0 ? packagedClipCount / totalVocab : 0,
    localWebSpeechExcludedFromCoverage: true,
    localWebSpeechNote:
      "Web Speech cục bộ (localService === true) chỉ là fallback runtime trên thiết bị, tách riêng và không cộng vào packagedClipCount/packagedCoverageRate.",
  };

  return { matched, unmatchedIds, rejected, report };
}
