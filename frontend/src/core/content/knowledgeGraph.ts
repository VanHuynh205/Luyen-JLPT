import { buildComparisonLinks } from "./comparisonLinks";
import type { ContentPack, KanjiEntry, KeigoEntry, VerbPair } from "./types";

export type CrossLinkKind =
  | "lesson"
  | "kanji"
  | "grammar"
  | "comparison"
  | "conjugation"
  | "keigo"
  | "verb-pair";

export interface CrossLinkTarget {
  kind: CrossLinkKind;
  label: string;
  badge: string;
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
}

export interface KnowledgeGraphStats {
  vocabEdges: number;
  kanjiEdges: number;
  verbPairEdges: number;
  keigoEdges: number;
  comparisonEdges: number;
}

export interface MinnaKnowledgeGraph {
  forWord(word: string, reading?: string): CrossLinkTarget[];
  forKanji(kanjiChar: string): CrossLinkTarget[];
  forGrammarId(grammarId: string): CrossLinkTarget[];
  forSentence(sentenceJa: string): CrossLinkTarget[];
  stats(): KnowledgeGraphStats;
}

const KANJI_CHAR_RE = /[\u4e00-\u9faf]/g;

function pushUnique(
  out: CrossLinkTarget[],
  seen: Set<string>,
  target: CrossLinkTarget,
): void {
  const key = `${target.kind}|${target.to}|${target.params ? JSON.stringify(target.params) : ""}|${target.label}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(target);
}

function splitJaTokens(raw: string): string[] {
  return raw
    .split(/[・／/、,\s（）()]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function buildMinnaKnowledgeGraph(
  pack: ContentPack,
): MinnaKnowledgeGraph {
  const comparisonLinks = buildComparisonLinks(pack.comparisons, pack.grammar);

  const kanjiByChar = new Map<string, KanjiEntry>();
  for (const k of pack.kanji) {
    kanjiByChar.set(k.kanji, k);
  }

  const vocabBySurface = new Map<string, number[]>();
  const registerVocab = (surface: string, lesson: number) => {
    const key = surface.trim();
    if (!key) return;
    const list = vocabBySurface.get(key);
    if (list) {
      if (!list.includes(lesson)) list.push(lesson);
    } else {
      vocabBySurface.set(key, [lesson]);
    }
  };
  for (const v of pack.vocabulary) {
    registerVocab(v.word, v.lesson);
    registerVocab(v.reading, v.lesson);
  }

  const compoundsByKanji = new Map<string, string[]>();
  for (const c of pack.compounds) {
    for (const comp of c.components) {
      const list = compoundsByKanji.get(comp.kanji);
      if (list) {
        if (!list.includes(c.word)) list.push(c.word);
      } else {
        compoundsByKanji.set(comp.kanji, [c.word]);
      }
    }
  }

  const verbPairBySurface = new Map<string, VerbPair[]>();
  const registerVerbPair = (surface: string, vp: VerbPair) => {
    const key = surface.trim();
    if (!key) return;
    const list = verbPairBySurface.get(key);
    if (list) {
      if (!list.includes(vp)) list.push(vp);
    } else {
      verbPairBySurface.set(key, [vp]);
    }
  };
  for (const vp of pack.verbPairs) {
    registerVerbPair(vp.transitiveJa, vp);
    registerVerbPair(vp.transitiveKana, vp);
    registerVerbPair(vp.intransitiveJa, vp);
    registerVerbPair(vp.intransitiveKana, vp);
  }

  const keigoBySurface = new Map<string, KeigoEntry[]>();
  const registerKeigo = (raw: string, entry: KeigoEntry) => {
    for (const token of splitJaTokens(raw)) {
      if (token === "—" || token === "-") continue;
      const list = keigoBySurface.get(token);
      if (list) {
        if (!list.includes(entry)) list.push(entry);
      } else {
        keigoBySurface.set(token, [entry]);
      }
    }
  };
  for (const k of pack.keigo) {
    registerKeigo(k.plainJa, k);
    registerKeigo(k.plainKana, k);
    registerKeigo(k.sonkeigo, k);
    registerKeigo(k.sonkeigoMasu, k);
    registerKeigo(k.kenjogoI, k);
    registerKeigo(k.kenjogoII, k);
  }

  const conjugationBySurface = new Map<string, string[]>();
  for (const rule of pack.conjugations) {
    for (const exampleField of [
      rule.examplesG1,
      rule.examplesG2,
      rule.examplesG3,
    ]) {
      for (const token of splitJaTokens(exampleField)) {
        const list = conjugationBySurface.get(token);
        if (list) {
          if (!list.includes(rule.name)) list.push(rule.name);
        } else {
          conjugationBySurface.set(token, [rule.name]);
        }
      }
    }
  }

  // Deterministic sorted vocab surfaces (longest first) for sentence scanning.
  const vocabScanList = pack.vocabulary
    .map((v) => ({ word: v.word.trim(), lesson: v.lesson }))
    .filter((v) => v.word.length >= 2)
    .sort((a, b) => b.word.length - a.word.length);

  function addWordLinks(
    word: string,
    reading: string | undefined,
    out: CrossLinkTarget[],
    seen: Set<string>,
  ): void {
    const surfaces = [word.trim(), ...(reading ? [reading.trim()] : [])].filter(
      Boolean,
    );

    for (const surface of surfaces) {
      const lessons = vocabBySurface.get(surface);
      if (lessons) {
        for (const lesson of lessons) {
          pushUnique(out, seen, {
            kind: "lesson",
            label: `Minna Bài ${lesson}`,
            badge: "Bài học",
            to: "/tu-vung",
          });
        }
      }

      const pairs = verbPairBySurface.get(surface);
      if (pairs) {
        for (const vp of pairs) {
          pushUnique(out, seen, {
            kind: "verb-pair",
            label: `${vp.intransitiveJa} / ${vp.transitiveJa}`,
            badge: "Tự / Tha động từ",
            to: "/ngu-phap/tu-dong-tha-dong",
          });
        }
      }

      const keigos = keigoBySurface.get(surface);
      if (keigos) {
        for (const k of keigos) {
          pushUnique(out, seen, {
            kind: "keigo",
            label: `Kính ngữ: ${k.plainJa}`,
            badge: "Kính ngữ",
            to: "/ngu-phap/kinh-ngu",
          });
        }
      }

      const conjNames = conjugationBySurface.get(surface);
      if (conjNames && conjNames.length > 0) {
        pushUnique(out, seen, {
          kind: "conjugation",
          label: conjNames[0] ?? "Cách chia",
          badge: "Cách chia",
          to: "/ngu-phap/cach-chia",
        });
      }
    }

    const kanjiChars = word.match(KANJI_CHAR_RE) ?? [];
    for (const ch of kanjiChars) {
      const entry = kanjiByChar.get(ch);
      if (entry) {
        pushUnique(out, seen, {
          kind: "kanji",
          label: `${entry.kanji} (${entry.hanViet})`,
          badge: "Kanji",
          to: "/kanji/tra-cuu",
        });
      }
    }
  }

  function forWord(word: string, reading?: string): CrossLinkTarget[] {
    const out: CrossLinkTarget[] = [];
    const seen = new Set<string>();
    addWordLinks(word, reading, out, seen);
    return out;
  }

  function forKanji(kanjiChar: string): CrossLinkTarget[] {
    const out: CrossLinkTarget[] = [];
    const seen = new Set<string>();
    const entry = kanjiByChar.get(kanjiChar.trim());
    if (!entry) return out;

    pushUnique(out, seen, {
      kind: "kanji",
      label: `${entry.kanji} · ${entry.hanViet}`,
      badge: "Tra cứu Kanji",
      to: "/kanji/tra-cuu",
    });

    for (const lesson of entry.lessons) {
      pushUnique(out, seen, {
        kind: "lesson",
        label: `Minna Bài ${lesson}`,
        badge: "Bài học",
        to: "/tu-vung",
      });
    }

    const compounds = compoundsByKanji.get(entry.kanji) ?? [];
    for (const compound of compounds.slice(0, 3)) {
      pushUnique(out, seen, {
        kind: "kanji",
        label: compound,
        badge: "Từ ghép",
        to: "/kanji/tra-cuu",
      });
    }

    return out;
  }

  function forGrammarId(grammarId: string): CrossLinkTarget[] {
    const out: CrossLinkTarget[] = [];
    const seen = new Set<string>();
    const grammar = pack.grammar.find((g) => g.id === grammarId);
    if (grammar) {
      pushUnique(out, seen, {
        kind: "grammar",
        label: `Bài ${grammar.lesson}: ${grammar.pattern}`,
        badge: "Ngữ pháp",
        to: "/ngu-phap/$patternId",
        params: { patternId: grammar.id },
      });
    }

    const comparisons = comparisonLinks.byGrammarId.get(grammarId) ?? [];
    for (const cmp of comparisons) {
      pushUnique(out, seen, {
        kind: "comparison",
        label: cmp.patterns,
        badge: "So sánh",
        to: "/ngu-phap/so-sanh/$comparisonId",
        params: { comparisonId: cmp.id },
      });
    }
    return out;
  }

  function forSentence(sentenceJa: string): CrossLinkTarget[] {
    const out: CrossLinkTarget[] = [];
    const seen = new Set<string>();
    const sentence = sentenceJa.trim();
    if (!sentence) return out;

    for (const item of vocabScanList) {
      if (sentence.includes(item.word)) {
        addWordLinks(item.word, undefined, out, seen);
      }
    }

    for (const vp of pack.verbPairs) {
      if (
        sentence.includes(vp.transitiveJa) ||
        sentence.includes(vp.intransitiveJa)
      ) {
        pushUnique(out, seen, {
          kind: "verb-pair",
          label: `${vp.intransitiveJa} / ${vp.transitiveJa}`,
          badge: "Tự / Tha động từ",
          to: "/ngu-phap/tu-dong-tha-dong",
        });
      }
    }

    for (const k of pack.keigo) {
      if (k.plainJa && sentence.includes(k.plainJa)) {
        pushUnique(out, seen, {
          kind: "keigo",
          label: `Kính ngữ: ${k.plainJa}`,
          badge: "Kính ngữ",
          to: "/ngu-phap/kinh-ngu",
        });
      }
    }

    const kanjiChars = sentence.match(KANJI_CHAR_RE) ?? [];
    for (const ch of kanjiChars) {
      const entry = kanjiByChar.get(ch);
      if (entry) {
        pushUnique(out, seen, {
          kind: "kanji",
          label: `${entry.kanji} (${entry.hanViet})`,
          badge: "Kanji",
          to: "/kanji/tra-cuu",
        });
      }
    }

    return out;
  }

  function stats(): KnowledgeGraphStats {
    let comparisonEdges = 0;
    for (const list of comparisonLinks.byGrammarId.values()) {
      comparisonEdges += list.length;
    }
    return {
      vocabEdges: vocabBySurface.size,
      kanjiEdges: kanjiByChar.size,
      verbPairEdges: verbPairBySurface.size,
      keigoEdges: keigoBySurface.size,
      comparisonEdges,
    };
  }

  return { forWord, forKanji, forGrammarId, forSentence, stats };
}
