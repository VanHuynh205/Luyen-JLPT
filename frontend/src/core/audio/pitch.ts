const SMALL_YOON_KANA = new Set([
  "ゃ",
  "ゅ",
  "ょ",
  "ぁ",
  "ぃ",
  "ぅ",
  "ぇ",
  "ぉ",
  "ゎ",
  "ャ",
  "ュ",
  "ョ",
  "ァ",
  "ィ",
  "ゥ",
  "ェ",
  "ォ",
  "ヮ",
]);

export interface PitchMoraPoint {
  mora: string;
  high: boolean;
  dropAfter: boolean;
}

export type PitchSource =
  | "kanjium"
  | "unidic"
  | "wiktionary-tokyo"
  | "ojad-masu";

export type PitchMatchType = "exact" | "dictionary-form";

export interface PitchEntry {
  downsteps: number[];
  source: PitchSource;
  matchType: PitchMatchType;
  dictWord?: string;
  dictReading?: string;
}

const VALID_PITCH_SOURCES: ReadonlySet<string> = new Set<PitchSource>([
  "kanjium",
  "unidic",
  "wiktionary-tokyo",
  "ojad-masu",
]);

const VALID_PITCH_MATCH_TYPES: ReadonlySet<string> = new Set<PitchMatchType>([
  "exact",
  "dictionary-form",
]);

function normalizeDownsteps(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 0) {
      return undefined;
    }
    out.push(item);
  }
  return out;
}

export function parsePitchEntry(raw: unknown): PitchEntry | null {
  if (Array.isArray(raw)) {
    const downsteps = normalizeDownsteps(raw);
    if (!downsteps) return null;
    return { downsteps, source: "kanjium", matchType: "exact" };
  }
  if (typeof raw !== "object" || raw === null) return null;

  const obj = raw as Record<string, unknown>;
  const downsteps = normalizeDownsteps(obj.downsteps);
  if (!downsteps) return null;
  if (typeof obj.source !== "string" || !VALID_PITCH_SOURCES.has(obj.source)) {
    return null;
  }
  if (
    typeof obj.matchType !== "string" ||
    !VALID_PITCH_MATCH_TYPES.has(obj.matchType)
  ) {
    return null;
  }

  const entry: PitchEntry = {
    downsteps,
    source: obj.source as PitchSource,
    matchType: obj.matchType as PitchMatchType,
  };

  if (obj.dictWord !== undefined) {
    if (typeof obj.dictWord !== "string") return null;
    const trimmed = obj.dictWord.trim();
    if (trimmed.length > 0) entry.dictWord = trimmed;
  }
  if (obj.dictReading !== undefined) {
    if (typeof obj.dictReading !== "string") return null;
    const trimmed = obj.dictReading.trim();
    if (trimmed.length > 0) entry.dictReading = trimmed;
  }

  if (
    entry.matchType === "dictionary-form" &&
    (!entry.dictWord || !entry.dictReading)
  ) {
    return null;
  }

  return entry;
}

export function extractPitchDownsteps(raw: unknown): number[] | undefined {
  return parsePitchEntry(raw)?.downsteps;
}

const PURE_KATAKANA_RE = /^[\u30A1-\u30F6\u30FC\u30FB\u30FD\u30FE]+$/;

function katakanaToHiragana(text: string): string {
  return text.replace(/[\u30A1-\u30F6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}

function hiraganaToKatakana(text: string): string {
  return text.replace(/[\u3041-\u3096]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 0x60),
  );
}

function normalizePitchPart(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s~～〜]+|[\s~～〜]+$/g, "");
}

export function normalizePitchLookupKey(word: string, reading: string): string {
  const normWord = normalizePitchPart(word);
  const normReading = normalizePitchPart(reading);
  const canonicalReading = PURE_KATAKANA_RE.test(normWord)
    ? hiraganaToKatakana(normReading)
    : katakanaToHiragana(normReading);
  return `${normWord}|${canonicalReading}`;
}

export function splitMorae(kana: string): string[] {
  const morae: string[] = [];
  for (const ch of kana.trim()) {
    if (SMALL_YOON_KANA.has(ch) && morae.length > 0) {
      const last = morae.length - 1;
      morae[last] = `${morae[last]}${ch}`;
    } else {
      morae.push(ch);
    }
  }
  return morae;
}

export function computePitchContour(
  reading: string,
  downstep: number,
): PitchMoraPoint[] {
  const morae = splitMorae(reading);
  const n = morae.length;
  if (n === 0) return [];
  if (!Number.isSafeInteger(downstep) || downstep < 0 || downstep > n) {
    return [];
  }
  const drop = downstep;

  return morae.map((mora, index) => {
    const pos = index + 1;
    let high: boolean;
    if (drop === 0) {
      // Heiban: L H H ...
      high = pos >= 2;
    } else if (drop === 1) {
      // Atamadaka: H L L ...
      high = pos === 1;
    } else {
      // Nakadaka / Odaka: L H ... H (up to drop) L ...
      high = pos >= 2 && pos <= drop;
    }
    const dropAfter = drop > 0 && pos === drop;
    return { mora, high, dropAfter };
  });
}
