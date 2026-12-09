export const RADICALS_EDRDG_LICENSE = "CC-BY-SA-4.0" as const;
export const RADICALS_EDRDG_SOURCE = "EDRDG RADKFILE/KRADFILE Part 1" as const;

export interface LookupComponentEntry {
  symbol: string;
  strokes: number;
  kanji: string[];
  isKatakanaSubstitute?: boolean;
  noteVi?: string;
}

export interface RadicalsEdrdgPack {
  version: string;
  license: typeof RADICALS_EDRDG_LICENSE;
  source: typeof RADICALS_EDRDG_SOURCE;
  attribution: string;
  components: LookupComponentEntry[];
}
