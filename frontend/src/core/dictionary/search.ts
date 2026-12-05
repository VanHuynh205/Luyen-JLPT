import type { ContentPack } from "../content/types";
import { type WordClass, inferWordClass } from "../japanese/conjugate";
import { normalizeQuery, romajiToHiragana } from "../japanese/normalize";
import type { DictEntry } from "./types";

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
  meaning: string;
  lesson?: number;
  pitch?: number[];
  wordClass?: WordClass;
  rankScore: number;
  route?: { to: string; params?: Record<string, string> };
}

export interface UnifiedSearchIndex {
  search(query: string, limit?: number): UnifiedSearchHit[];
  lookupExact(surface: string): UnifiedSearchHit[];
}

interface IndexedItem {
  hit: Omit<UnifiedSearchHit, "rankScore">;
  isMinna: boolean;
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

export function buildUnifiedSearchIndex(
  pack: ContentPack,
  extEntries?: readonly DictEntry[],
): UnifiedSearchIndex {
  const pitchByKey = new Map<string, number[]>();
  if (extEntries) {
    for (const entry of extEntries) {
      if (entry.pitch && entry.pitch.length > 0) {
        pitchByKey.set(`${entry.word}|${entry.reading}`, entry.pitch);
      }
    }
  }

  const items: IndexedItem[] = [];
  const exactMap = new Map<string, IndexedItem[]>();

  const registerExact = (key: string, item: IndexedItem) => {
    if (!key) return;
    const list = exactMap.get(key);
    if (list) {
      list.push(item);
    } else {
      exactMap.set(key, [item]);
    }
  };

  const addItem = (
    hit: Omit<UnifiedSearchHit, "rankScore">,
    isMinna: boolean,
    extraMeaning?: string,
  ) => {
    const primaryNorm = normalizeQuery(hit.primary);
    const readingNorm = hit.reading ? normalizeQuery(hit.reading) : "";
    const hanVietNorm = hit.hanViet ? normalizeQuery(hit.hanViet) : "";
    const meaningNorm = normalizeQuery(
      extraMeaning ? `${hit.meaning} ${extraMeaning}` : hit.meaning,
    );
    const indexed: IndexedItem = {
      hit,
      isMinna,
      primaryNorm,
      readingNorm,
      hanVietNorm,
      meaningNorm,
    };
    items.push(indexed);
    registerExact(primaryNorm, indexed);
    if (readingNorm && readingNorm !== primaryNorm) {
      registerExact(readingNorm, indexed);
    }
  };

  for (const v of pack.vocabulary) {
    const pitch = pitchByKey.get(`${v.word}|${v.reading}`);
    const wordClass = inferWordClass(v.word, v.reading) ?? undefined;
    addItem(
      {
        id: v.id,
        source: "minna-vocab",
        primary: v.word,
        reading: v.reading,
        meaning: v.meaning,
        lesson: v.lesson,
        pitch,
        wordClass,
        route: { to: "/tu-vung" },
      },
      true,
    );
  }

  for (const k of pack.kanji) {
    addItem(
      {
        id: k.id,
        source: "minna-kanji",
        primary: k.kanji,
        reading: [...k.onyomi, ...k.kunyomi].join(" · "),
        hanViet: k.hanViet,
        meaning: k.meaning,
        lesson: parseLessonNumber(k.lessons),
        route: { to: "/kanji/tra-cuu" },
      },
      true,
    );
  }

  for (const c of pack.compounds) {
    const pitch = pitchByKey.get(`${c.word}|${c.reading}`);
    addItem(
      {
        id: c.id,
        source: "minna-compound",
        primary: c.word,
        reading: c.reading,
        hanViet: c.hanViet,
        meaning: c.meaning,
        lesson: parseLessonNumber(c.lessons),
        pitch,
        route: { to: "/kanji/tra-cuu" },
      },
      true,
    );
  }

  for (const g of pack.grammar) {
    addItem(
      {
        id: g.id,
        source: "minna-grammar",
        primary: g.pattern,
        meaning: g.meaning,
        lesson: g.lesson,
        route: { to: "/ngu-phap/$patternId", params: { patternId: g.id } },
      },
      true,
      g.usage,
    );
  }

  if (extEntries) {
    for (const e of extEntries) {
      const meaning = e.sensesVi.join("; ");
      const primaryNorm = normalizeQuery(e.word);
      const readingNorm = e.readingNorm || normalizeQuery(e.reading);
      const hanVietNorm = e.hanViet ? normalizeQuery(e.hanViet) : "";
      const meaningNorm = normalizeQuery(meaning);
      const indexed: IndexedItem = {
        hit: {
          id: e.id,
          source: "dict-ext",
          primary: e.word,
          reading: e.reading,
          hanViet: e.hanViet,
          meaning,
          pitch: e.pitch,
          wordClass: e.wordClass,
        },
        isMinna: false,
        primaryNorm,
        readingNorm,
        hanVietNorm,
        meaningNorm,
      };
      items.push(indexed);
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
        rankScore: item.isMinna ? 1000 : 400,
      }))
      .sort((a, b) => b.rankScore - a.rankScore);
  }

  function search(query: string, limit = 20): UnifiedSearchHit[] {
    const q = normalizeQuery(query);
    if (!q) return [];

    let kanaQ = "";
    if (ASCII_ROMAJI_RE.test(q)) {
      const converted = romajiToHiragana(q);
      if (HAS_HIRAGANA_RE.test(converted)) {
        kanaQ = converted;
      }
    }

    const scored: UnifiedSearchHit[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;

      let score = 0;
      const exactMatch =
        item.primaryNorm === q ||
        item.readingNorm === q ||
        (kanaQ !== "" && item.readingNorm === kanaQ);

      if (exactMatch) {
        score = item.isMinna ? 1000 : 400;
      } else if (
        item.primaryNorm.startsWith(q) ||
        item.readingNorm.startsWith(q) ||
        (kanaQ !== "" && item.readingNorm.startsWith(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.startsWith(q))
      ) {
        score = item.isMinna ? 600 : 150;
      } else if (
        item.primaryNorm.includes(q) ||
        item.readingNorm.includes(q) ||
        (kanaQ !== "" && item.readingNorm.includes(kanaQ)) ||
        (item.hanVietNorm !== "" && item.hanVietNorm.includes(q)) ||
        item.meaningNorm.includes(q)
      ) {
        score = item.isMinna ? 300 : 100;
      }

      if (score > 0) {
        scored.push({ ...item.hit, rankScore: score });
      }
    }

    scored.sort((a, b) => b.rankScore - a.rankScore);
    return scored.slice(0, limit);
  }

  return { search, lookupExact };
}
