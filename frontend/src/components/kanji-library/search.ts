import type { CompoundEntry, KanjiEntry } from "@/core/content/types";
import { normalizeQuery } from "@/core/japanese/normalize";

export { normalizeQuery as normalize };

function matches(fields: string[], query: string): boolean {
  return fields.some((field) => normalizeQuery(field).includes(query));
}

export function filterKanji(list: KanjiEntry[], query: string): KanjiEntry[] {
  const q = normalizeQuery(query);
  if (!q) return list;
  return list.filter((k) =>
    matches([k.kanji, k.hanViet, k.meaning, ...k.onyomi, ...k.kunyomi], q),
  );
}

export function filterCompounds(
  list: CompoundEntry[],
  query: string,
): CompoundEntry[] {
  const q = normalizeQuery(query);
  if (!q) return list;
  return list.filter((c) =>
    matches(
      [
        c.word,
        c.reading,
        c.hanViet,
        c.meaning,
        ...c.components.flatMap((p) => [p.kanji, p.hanViet, p.meaning]),
      ],
      q,
    ),
  );
}
