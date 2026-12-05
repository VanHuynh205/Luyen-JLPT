import type { KanjiEntry } from "../content/types";
import type { KanjiStroke, KanjiVgEntry } from "./kanjivgTypes";

export const MAX_WRITING_SHEET_ROWS = 50;

export interface WritingSheetRow {
  kanji: string;
  hanViet: string;
  onyomi: string[];
  kunyomi: string[];
  meaning: string;
  strokes: KanjiStroke[];
  ghostCells: 2;
  blankCells: 6;
}

export function buildWritingSheetRows(
  entries: readonly KanjiEntry[],
  vgMap: ReadonlyMap<string, KanjiVgEntry>,
  maxRows = MAX_WRITING_SHEET_ROWS,
): WritingSheetRow[] {
  const limit = Math.min(
    Math.max(0, Math.floor(maxRows)),
    MAX_WRITING_SHEET_ROWS,
  );
  return entries.slice(0, limit).map((entry) => ({
    kanji: entry.kanji,
    hanViet: entry.hanViet,
    onyomi: entry.onyomi,
    kunyomi: entry.kunyomi,
    meaning: entry.meaning,
    strokes: vgMap.get(entry.kanji)?.strokes ?? [],
    ghostCells: 2,
    blankCells: 6,
  }));
}
