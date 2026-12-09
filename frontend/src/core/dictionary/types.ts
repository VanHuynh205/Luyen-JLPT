import type { WordClass } from "../japanese/conjugate";

export type DictEntrySource = "jmdict-vi" | "wiktionary-vi";
export type DictSenseViSource =
  | "tufs-vi"
  | "wiktionary-vi"
  | "curriculum-vi"
  | "jmdict-vi";
export type DictSenseEnSource = "jmdict-en";
export type DictSenseSource = DictSenseViSource | DictSenseEnSource;
export type DictLicense = "CC-BY-4.0" | "CC-BY-SA-4.0";
export type DictExampleSource = "talpco" | "tufs" | "curriculum";
export type DictJlptLevel = "n5" | "n4" | "n3" | "n2" | "n1";
export type DictHanVietStatus = "reviewed" | "legacy-unverified";
export type DictTransitivity = "vi" | "vt";

export interface DictSenseAttribution {
  url: string;
  revision: string;
  modified: boolean;
  shareAlike: boolean;
}

export interface DictSense {
  text: string;
  source: DictSenseSource;
  license: DictLicense;
  reviewed: boolean;
  attribution?: DictSenseAttribution;
}

export interface DictExampleV1Raw {
  ja: string;
  vi: string;
}

export interface DictLegacyExample {
  ja: string;
  vi: string;
  source?: undefined;
  license?: undefined;
  sentenceId?: undefined;
}

export interface DictExample {
  ja: string;
  vi: string;
  source: DictExampleSource;
  license: DictLicense;
  sentenceId?: string;
}

export type DictExampleV2Raw = DictExample;

export interface DictCoverageMetric {
  total: number;
  coveredVi: number;
  coveredEn?: number;
  coverageRateVi: number | null;
  status?: "measured" | "unmeasured";
}

export interface DictStratifiedSampleMetric {
  sampleSize: number;
  verifiedCorrect: number;
  accuracy: number | null;
  status: "measured" | "unmeasured";
}

export interface DictPackQaSummary {
  totalChecked: number;
  rejectedCount: number;
  minnaOverlapCount?: number;
  minnaCrossCheckPassRate: number | null;
  minnaCrossCheckStatus: "measured" | "unmeasured";
  coverageN4?: DictCoverageMetric;
  coverageN3?: DictCoverageMetric;
  humanReviewedSenses?: Record<string, number>;
  stratifiedSample?: DictStratifiedSampleMetric;
}

export interface DictPackV1QaSummaryRaw {
  totalChecked: number;
  rejectedCount: number;
  minnaOverlapCount?: number;
  minnaCrossCheckPassRate: number | null;
  minnaCrossCheckStatus?: "measured" | "unmeasured";
}

export interface DictEntryV1Raw {
  id: string;
  word: string;
  reading: string;
  readingNorm: string;
  hanViet?: string;
  pitch?: number[];
  jlpt?: DictJlptLevel;
  wordClass?: WordClass;
  sensesVi: string[];
  examples?: DictExampleV1Raw[];
  source: DictEntrySource;
  license: "CC-BY-SA-4.0";
}

export interface DictEntryV2Raw {
  id: string;
  word: string;
  reading: string;
  readingNorm: string;
  hanViet?: string;
  hanVietStatus?: DictHanVietStatus;
  pitch?: number[];
  jlpt?: DictJlptLevel;
  jlptSource?: "tanos";
  wordClass?: WordClass;
  pos?: string;
  transitivity?: DictTransitivity;
  sensesVi?: DictSense[];
  sensesEn?: DictSense[];
  examples?: DictExampleV2Raw[];
  source?: DictSenseSource;
  license?: DictLicense;
}

export interface DictEntry {
  id: string;
  word: string;
  reading: string;
  readingNorm: string;
  hanViet?: string;
  hanVietStatus?: DictHanVietStatus;
  pitch?: number[];
  jlpt?: DictJlptLevel;
  jlptSource?: "tanos";
  wordClass?: WordClass;
  pos?: string;
  transitivity?: DictTransitivity;
  sensesVi?: DictSense[];
  sensesEn?: DictSense[];
  examples?: Array<DictExample | DictLegacyExample>;
  source?: DictSenseSource;
  license?: DictLicense;
  legacyV1?: boolean;
}

export interface DictPackV1Raw {
  id: "dict-javi-core";
  schemaVersion?: 1;
  version: string;
  entryCount: number;
  sha256: string;
  auditedAt: string;
  qaSummary: DictPackV1QaSummaryRaw;
  entries: DictEntryV1Raw[];
}

export interface DictPackV2Raw {
  id: "dict-javi-core";
  schemaVersion: 2;
  version: string;
  entryCount: number;
  sha256: string;
  auditedAt: string;
  qaSummary: DictPackQaSummary;
  entries: DictEntryV2Raw[];
}

export interface DictPack {
  id: "dict-javi-core";
  schemaVersion: 1 | 2;
  legacyV1?: boolean;
  version: string;
  entryCount: number;
  sha256: string;
  auditedAt: string;
  qaSummary: DictPackQaSummary;
  entries: DictEntry[];
}

export type DictPackError = {
  code: "schema" | "count-mismatch" | "unsafe-content";
  detail: string;
};

export function getEntrySenseTexts(
  entry: Pick<DictEntry, "sensesVi" | "sensesEn">,
  lang?: "vi" | "en",
): string[] {
  if (lang === "vi") {
    return entry.sensesVi?.map((s) => s.text) ?? [];
  }
  if (lang === "en") {
    return entry.sensesEn?.map((s) => s.text) ?? [];
  }
  if (entry.sensesVi && entry.sensesVi.length > 0) {
    return entry.sensesVi.map((s) => s.text);
  }
  return entry.sensesEn?.map((s) => s.text) ?? [];
}

export function formatEntryMeaning(
  entry: Pick<DictEntry, "sensesVi" | "sensesEn">,
  separator = "; ",
): string {
  return getEntrySenseTexts(entry).join(separator);
}
