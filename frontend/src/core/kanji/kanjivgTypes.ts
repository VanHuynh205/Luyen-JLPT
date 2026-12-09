export const SVG_PATH_D_REGEX = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/;
export const MAX_STROKE_D_LENGTH = 2048;
export const MAX_KANJI_STROKES = 40;

export interface KanjiStroke {
  order: number;
  d: string;
  type?: string;
}

export interface RadicalNode {
  element: string;
  position?: string;
  radical?: "general" | "tradit" | "nelson";
  children: RadicalNode[];
}

export interface KanjiVgEntry {
  kanji: string;
  codepoint: string;
  strokeCount: number;
  strokes: KanjiStroke[];
  radicals: RadicalNode[];
}

export interface StrokeIndexEntry {
  kanji: string;
  strokeCount: number;
  vectors: number[][][];
}

export interface KanjiMatchCandidate {
  kanji: string;
  score: number;
  strokeCount: number;
}

export type StrokeCoordSpace = "viewbox-109" | "bbox-100";

export interface KanjiVgPack {
  version: string;
  license: "CC-BY-SA-3.0";
  attribution: string;
  coordSpace?: StrokeCoordSpace;
  entries: Record<string, KanjiVgEntry>;
  strokeIndex: StrokeIndexEntry[];
}
