import { normalizePitchLookupKey } from "../audio/pitch";
import type { ContentPack } from "../content/types";
import { type WordClass, inferWordClass } from "../japanese/conjugate";
import { normalizeQuery, romajiToHiragana } from "../japanese/normalize";
import {
  type DictEntry,
  type DictExample,
  type DictLegacyExample,
  type DictSense,
  formatEntryMeaning,
  getEntrySenseTexts,
} from "./types";

/** Longest text a lookup box takes. The search time grows with the length. */
export const MAX_LOOKUP_CHARS = 120;

export type UnifiedSearchSource =
  | "minna-vocab"
  | "minna-kanji"
  | "minna-compound"
  | "minna-grammar"
  | "dict-ext";

export interface UnifiedSearchHit {
  id: string;
  source: UnifiedSearchSource;
  primary: string;
  reading?: string;
  hanViet?: string;
  hanVietStatus?: DictEntry["hanVietStatus"];
  meaning: string;
  meaningLang?: "vi" | "en";
  sensesVi?: DictSense[];
  sensesEn?: DictSense[];
  examples?: Array<DictExample | DictLegacyExample>;
  jlpt?: DictEntry["jlpt"];
  jlptSource?: DictEntry["jlptSource"];
  lesson?: number;
  curriculumLabel?: string;
  pitch?: number[];
  wordClass?: WordClass;
  rankScore: number;
  route?: { to: string; params?: Record<string, string> };
}

export interface UnifiedSearchIndex {
  search(
    query: string,
    limit?: number,
    preferredReading?: string,
  ): UnifiedSearchHit[];
  lookupExact(surface: string): UnifiedSearchHit[];
}

interface IndexedItem {
  idx: number;
  hit: Omit<UnifiedSearchHit, "rankScore">;
  isMinna: boolean;
  hasVi: boolean;
  primaryNorm: string;
  readingNorm: string;
  hanVietNorm: string;
  meaningNorm: string;
}

const ASCII_ROMAJI_RE = /^[a-z'\-\s]+$/;
const HAS_HIRAGANA_RE = /[\u3041-\u3096]/;

function parseLessonNumber(lessons?: string[]): number | undefined {
  if (!lessons || lessons.length === 0) return undefined;
  const n = Number.parseInt(lessons[0] ?? "", 10);
  return Number.isSafeInteger(n) ? n : undefined;
}

function collectBucketResults(
  buckets: ReadonlyArray<readonly [IndexedItem[], number]>,
  limit: number,
): UnifiedSearchHit[] {
  const out: UnifiedSearchHit[] = [];
  for (let b = 0; b < buckets.length; b++) {
    const pair = buckets[b];
    if (!pair) continue;
    const [list, score] = pair;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;
      out.push({ ...item.hit, rankScore: score });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function buildUnifiedSearchIndex(
  pack: ContentPack,
  extEntries?: readonly DictEntry[],
): UnifiedSearchIndex {
  const pitchByKey = new Map<string, number[]>();
  if (extEntries) {
    for (const entry of extEntries) {
      if (entry.pitch && entry.pitch.length > 0) {
        pitchByKey.set(
          normalizePitchLookupKey(entry.word, entry.reading),
          entry.pitch,
        );
      }
    }
  }

  const minnaItems: IndexedItem[] = [];
  const extItems: IndexedItem[] = [];
  const exactMap = new Map<string, IndexedItem[]>();
  let nextIdx = 0;

  const registerExact = (key: string, item: IndexedItem) => {
    if (!key) return;
    const list = exactMap.get(key);
    if (list) {
      list.push(item);
    } else {
      exactMap.set(key, [item]);
    }
  };

  const levelUpper = pack.manifest.level.toUpperCase();
  const isOpenSample =
    pack.vocabulary.some((v) => v.id.startsWith("open-")) ||
    pack.kanji.some((k) => k.id.startsWith("open-")) ||
    pack.compounds.some((c) => c.id.startsWith("open-")) ||
    pack.grammar.some((g) => g.id.startsWith("open-"));
  const formatCurriculumLabel = (lesson?: number): string => {
    if (isOpenSample) {
      return lesson !== undefined
        ? `Bài ${lesson} · Mẫu mở ${levelUpper}`
        : `Mẫu mở ${levelUpper}`;
    }
    if (pack.manifest.level === "n4") {
      return lesson !== undefined
        ? `Bài ${lesson} · Minna`
        : "Giáo trình Minna";
    }
    return lesson !== undefined
      ? `Bài ${lesson} · Giáo trình ${levelUpper}`
      : `Giáo trình ${levelUpper}`;
  };

  const addMinnaItem = (
    hit: Omit<UnifiedSearchHit, "rankScore">,
    extraMeaning?: string,
  ) => {
    const primaryNorm = normalizeQuery(hit.primary);
    const readingNorm = hit.reading ? normalizeQuery(hit.reading) : "";
    const hanVietNorm = hit.hanViet ? normalizeQuery(hit.hanViet) : "";
    const meaningNorm = normalizeQuery(
      extraMeaning ? `${hit.meaning} ${extraMeaning}` : hit.meaning,
    );
    const indexed: IndexedItem = {
      idx: nextIdx++,
      hit: {
        ...hit,
        meaningLang: "vi",
        curriculumLabel: formatCurriculumLabel(hit.lesson),
      },
      isMinna: true,
      hasVi: true,
      primaryNorm,
      readingNorm,
      hanVietNorm,
      meaningNorm,
    };
    minnaItems.push(indexed);
    registerExact(primaryNorm, indexed);
    if (readingNorm && readingNorm !== primaryNorm) {
      registerExact(readingNorm, indexed);
    }
  };

  for (const v of pack.vocabulary) {
    const pitch = pitchByKey.get(normalizePitchLookupKey(v.word, v.reading));
    const wordClass = inferWordClass(v.word, v.reading) ?? undefined;
    addMinnaItem({
      id: v.id,
      source: "minna-vocab",
      primary: v.word,
      reading: v.reading,
      meaning: v.meaning,
      lesson: v.lesson,
      pitch,
      wordClass,
      route: { to: "/tu-vung" },
    });
  }

  for (const k of pack.kanji) {
    addMinnaItem({
      id: k.id,
      source: "minna-kanji",
      primary: k.kanji,
      reading: [...k.onyomi, ...k.kunyomi].join(" · "),
      hanViet: k.hanViet,
      meaning: k.meaning,
      lesson: parseLessonNumber(k.lessons),
      route: { to: "/kanji/tra-cuu" },
    });
  }

  for (const c of pack.compounds) {
    const pitch = pitchByKey.get(normalizePitchLookupKey(c.word, c.reading));
    addMinnaItem({
      id: c.id,
      source: "minna-compound",
      primary: c.word,
      reading: c.reading,
      hanViet: c.hanViet,
      meaning: c.meaning,
      lesson: parseLessonNumber(c.lessons),
      pitch,
      route: { to: "/kanji/tra-cuu" },
    });
  }

  for (const g of pack.grammar) {
    addMinnaItem(
      {
        id: g.id,
        source: "minna-grammar",
        primary: g.pattern,
        meaning: g.meaning,
        lesson: g.lesson,
        route: { to: "/ngu-phap/$patternId", params: { patternId: g.id } },
      },
      g.usage,
    );
  }

  if (extEntries) {
    for (const e of extEntries) {
      const hasVi = (e.sensesVi?.length ?? 0) > 0;
      const hasEn = (e.sensesEn?.length ?? 0) > 0;
      const meaning = formatEntryMeaning(e);
      const primaryNorm = normalizeQuery(e.word);
      const readingNorm = normalizeQuery(e.readingNorm || e.reading);
      const trustedHanViet =
        e.hanVietStatus === "reviewed" ? e.hanViet : undefined;
      const hanVietNorm = trustedHanViet ? normalizeQuery(trustedHanViet) : "";
      const meaningParts: string[] = [];
      if (hasVi) meaningParts.push(...getEntrySenseTexts(e, "vi"));
      if (hasEn) meaningParts.push(...getEntrySenseTexts(e, "en"));
      const meaningNorm = normalizeQuery(meaningParts.join(" "));
      const hasTanosJlpt = Boolean(e.jlpt && e.jlptSource === "tanos");

      const indexed: IndexedItem = {
        idx: nextIdx++,
        hit: {
          id: e.id,
          source: "dict-ext",
          primary: e.word,
          reading: e.reading,
          ...(trustedHanViet ? { hanViet: trustedHanViet } : {}),
          ...(e.hanVietStatus ? { hanVietStatus: e.hanVietStatus } : {}),
          meaning,
          meaningLang: hasVi ? "vi" : "en",
          ...(hasVi ? { sensesVi: e.sensesVi } : {}),
          ...(hasEn ? { sensesEn: e.sensesEn } : {}),
          ...(e.examples && e.examples.length > 0
            ? { examples: e.examples }
            : {}),
          ...(hasTanosJlpt ? { jlpt: e.jlpt, jlptSource: e.jlptSource } : {}),
          pitch: e.pitch,
          wordClass: e.wordClass,
        },
        isMinna: false,
        hasVi,
        primaryNorm,
        readingNorm,
        hanVietNorm,
        meaningNorm,
      };
      extItems.push(indexed);
      registerExact(primaryNorm, indexed);
      if (readingNorm && readingNorm !== primaryNorm) {
        registerExact(readingNorm, indexed);
      }
    }
  }

  function lookupExact(surface: string): UnifiedSearchHit[] {
    const q = normalizeQuery(surface);
    if (!q) return [];
    const matched = exactMap.get(q);
    if (!matched) return [];
    return matched
      .map((item) => ({
        ...item.hit,
        rankScore: item.isMinna ? 1000 : item.hasVi ? 820 : 800,
      }))
      .sort((a, b) => b.rankScore - a.rankScore);
  }

  function search(
    query: string,
    limit = 20,
    preferredReading?: string,
  ): UnifiedSearchHit[] {
    const q = normalizeQuery(query);
    if (!q || limit <= 0) return [];
    const prefReadingNorm = preferredReading
      ? normalizeQuery(preferredReading)
      : "";

    let kanaQ = "";
    if (ASCII_ROMAJI_RE.test(q)) {
      const converted = romajiToHiragana(q);
      if (HAS_HIRAGANA_RE.test(converted)) {
        kanaQ = converted;
      }
    }

    const bPrefMinna: IndexedItem[] = [];
    const bPrefExtVi: IndexedItem[] = [];
    const bPrefExtEn: IndexedItem[] = [];
    const b1000: IndexedItem[] = [];
    const b820: IndexedItem[] = [];
    const b800: IndexedItem[] = [];
    const exactSeen = new Set<number>();

    const collectExact = (key: string) => {
      const list = exactMap.get(key);
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || exactSeen.has(item.idx)) continue;
        exactSeen.add(item.idx);
        const matchesPreferredReading =
          prefReadingNorm !== "" &&
          item.readingNorm === prefReadingNorm &&
          (item.primaryNorm === q ||
            (kanaQ !== "" && item.primaryNorm === kanaQ));
        if (matchesPreferredReading) {
          if (item.isMinna) {
            bPrefMinna.push(item);
          } else if (item.hasVi) {
            bPrefExtVi.push(item);
          } else {
            bPrefExtEn.push(item);
          }
        } else if (item.isMinna) {
          b1000.push(item);
        } else if (item.hasVi) {
          b820.push(item);
        } else {
          b800.push(item);
        }
      }
    };

    collectExact(q);
    if (kanaQ && kanaQ !== q) {
      collectExact(kanaQ);
    }

    const exactCount =
      bPrefMinna.length +
      bPrefExtVi.length +
      bPrefExtEn.length +
      b1000.length +
      b820.length +
      b800.length;
    if (exactCount >= limit) {
      return collectBucketResults(
        [
          [bPrefMinna, 1200],
          [bPrefExtVi, 1120],
          [bPrefExtEn, 1100],
          [b1000, 1000],
          [b820, 820],
          [b800, 800],
        ],
        limit,
      );
    }

    const b600: IndexedItem[] = [];
    const b300: IndexedItem[] = [];
    const hasExact = exactSeen.size > 0;
    const hasKana = kanaQ !== "";

    for (let i = 0; i < minnaItems.length; i++) {
      const item = minnaItems[i];
      if (!item) continue;
      if (hasExact && exactSeen.has(item.idx)) continue;

      if (
        item.primaryNorm.startsWith(q) ||
        item.readingNorm.startsWith(q) ||
        (hasKana && item.readingNorm.startsWith(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.startsWith(q))
      ) {
        b600.push(item);
      } else if (
        item.primaryNorm.includes(q) ||
        item.readingNorm.includes(q) ||
        (hasKana && item.readingNorm.includes(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.includes(q)) ||
        item.meaningNorm.includes(q)
      ) {
        b300.push(item);
      }
    }

    const highCount = exactCount + b600.length;
    if (highCount >= limit) {
      return collectBucketResults(
        [
          [bPrefMinna, 1200],
          [bPrefExtVi, 1120],
          [bPrefExtEn, 1100],
          [b1000, 1000],
          [b820, 820],
          [b800, 800],
          [b600, 600],
        ],
        limit,
      );
    }

    const remaining = limit - highCount;
    const b370: IndexedItem[] = [];
    const b350: IndexedItem[] = [];
    const b170: IndexedItem[] = [];
    const b150: IndexedItem[] = [];

    for (let i = 0; i < extItems.length; i++) {
      if (b370.length >= remaining) break;
      const item = extItems[i];
      if (!item) continue;

      const prefixCount = b370.length + b350.length;
      const prefixFull = prefixCount >= remaining;
      if (prefixFull && !item.hasVi) continue;
      if (hasExact && exactSeen.has(item.idx)) continue;

      if (
        item.primaryNorm.startsWith(q) ||
        item.readingNorm.startsWith(q) ||
        (hasKana && item.readingNorm.startsWith(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.startsWith(q))
      ) {
        if (item.hasVi) {
          b370.push(item);
        } else {
          b350.push(item);
        }
        continue;
      }

      if (prefixFull || prefixCount + b300.length >= remaining) continue;
      const containsViCount = prefixCount + b300.length + b170.length;
      if (containsViCount >= remaining && !item.hasVi) continue;
      if (!item.hasVi && containsViCount + b150.length >= remaining) continue;

      if (
        item.meaningNorm.includes(q) ||
        item.primaryNorm.includes(q) ||
        item.readingNorm.includes(q) ||
        (hasKana && item.readingNorm.includes(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.includes(q))
      ) {
        if (item.hasVi) {
          b170.push(item);
        } else {
          b150.push(item);
        }
      }
    }

    return collectBucketResults(
      [
        [bPrefMinna, 1200],
        [bPrefExtVi, 1120],
        [bPrefExtEn, 1100],
        [b1000, 1000],
        [b820, 820],
        [b800, 800],
        [b600, 600],
        [b370, 370],
        [b350, 350],
        [b300, 300],
        [b170, 170],
        [b150, 150],
      ],
      limit,
    );
  }

  return { search, lookupExact };
}
