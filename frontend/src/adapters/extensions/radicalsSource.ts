import type { RadicalsEdrdgPack } from "../../core/kanji/radicalsTypes";
import { validateRadicalsPack } from "../../core/kanji/radicalsValidate";
import { extensionPackStore } from "./index";

const RADICALS_PACK_ID = "radicals-edrdg" as const;

interface CachedRadicalsPack {
  key: string;
  pack: RadicalsEdrdgPack | null;
}

let cachedPack: CachedRadicalsPack | null = null;

export function resetRadicalsCache(): void {
  cachedPack = null;
}

export async function isRadicalsPackInstalled(): Promise<boolean> {
  const meta = await extensionPackStore.getMeta(RADICALS_PACK_ID);
  return meta !== null;
}

export async function loadRadicalsPack(): Promise<RadicalsEdrdgPack | null> {
  const meta = await extensionPackStore.getMeta(RADICALS_PACK_ID);
  if (!meta) {
    cachedPack = null;
    return null;
  }

  const cacheKey = `${meta.version}:${meta.sha256}`;
  if (cachedPack && cachedPack.key === cacheKey) {
    return cachedPack.pack;
  }

  const rawPack = await extensionPackStore.getEntryJson<unknown>(
    RADICALS_PACK_ID,
    "pack.json",
  );
  const validated = validateRadicalsPack(rawPack);
  const pack = validated.ok ? validated.value : null;
  cachedPack = { key: cacheKey, pack };
  return pack;
}

export function filterKanjiByComponents(
  pack: RadicalsEdrdgPack,
  selectedSymbols: readonly string[],
): Set<string> {
  if (selectedSymbols.length === 0) return new Set();

  const bySymbol = new Map<string, readonly string[]>();
  for (const entry of pack.components) {
    bySymbol.set(entry.symbol, entry.kanji);
  }

  let intersection: Set<string> | null = null;
  for (const symbol of selectedSymbols) {
    const kanjiList = bySymbol.get(symbol);
    if (!kanjiList || kanjiList.length === 0) return new Set();

    if (intersection === null) {
      intersection = new Set(kanjiList);
    } else {
      const next = new Set<string>();
      for (const kanji of kanjiList) {
        if (intersection.has(kanji)) next.add(kanji);
      }
      intersection = next;
      if (intersection.size === 0) return intersection;
    }
  }

  return intersection ?? new Set();
}
