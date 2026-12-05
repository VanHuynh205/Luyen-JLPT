import type { WordClass } from "../japanese/conjugate";

export type DictEntrySource = "jmdict-vi" | "wiktionary-vi";

export interface DictExample {
  ja: string;
  vi: string;
}

export interface DictEntry {
  id: string;
  word: string;
  reading: string;
  readingNorm: string;
  hanViet?: string;
  pitch?: number[];
  jlpt?: "n5" | "n4" | "n3" | "n2" | "n1";
  wordClass?: WordClass;
  sensesVi: string[];
  examples?: DictExample[];
  source: DictEntrySource;
  license: "CC-BY-SA-4.0";
}

export interface DictPackQaSummary {
  totalChecked: number;
  rejectedCount: number;
  minnaCrossCheckPassRate: number;
}

export interface DictPack {
  id: "dict-javi-core";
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
