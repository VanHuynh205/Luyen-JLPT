import type { ExtensionPackId } from "../../core/extensions/types";
import type {
  KanjiVgEntry,
  KanjiVgPack,
  StrokeIndexEntry,
} from "../../core/kanji/kanjivgTypes";
import { validateKanjiVgEntry } from "../../core/kanji/svgSanitizer";
import { extensionPackStore } from "./index";

const KANJIVG_PACK_IDS: readonly ExtensionPackId[] = [
  "kanjivg-n4",
  "kanjivg-joyo",
];

interface CachedPack {
  key: string;
  entries: Map<string, KanjiVgEntry>;
  strokeIndex: StrokeIndexEntry[];
}

const packCache = new Map<ExtensionPackId, CachedPack | null>();

function isValidStrokeIndexEntry(raw: unknown): raw is StrokeIndexEntry {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.kanji === "string" &&
    candidate.kanji.length > 0 &&
    typeof candidate.strokeCount === "number" &&
    Number.isInteger(candidate.strokeCount) &&
    candidate.strokeCount >= 1 &&
    Array.isArray(candidate.vectors)
  );
}

async function loadPack(packId: ExtensionPackId): Promise<CachedPack | null> {
  const meta = await extensionPackStore.getMeta(packId);
  if (!meta) {
    packCache.delete(packId);
    return null;
  }
  const cacheKey = `${meta.version}:${meta.sha256}`;
  const cached = packCache.get(packId);
  if (cached && cached.key === cacheKey) {
    return cached;
  }

  const rawPack = await extensionPackStore.getEntryJson<KanjiVgPack>(
    packId,
    "pack.json",
  );
  if (!rawPack || typeof rawPack !== "object" || !rawPack.entries) {
    packCache.set(packId, null);
    return null;
  }

  const entries = new Map<string, KanjiVgEntry>();
  for (const [key, rawEntry] of Object.entries(rawPack.entries)) {
    const validated = validateKanjiVgEntry(rawEntry);
    if (validated.ok) {
      entries.set(key, validated.value);
    }
  }

  const strokeIndex = Array.isArray(rawPack.strokeIndex)
    ? rawPack.strokeIndex.filter(isValidStrokeIndexEntry)
    : [];

  const next: CachedPack = { key: cacheKey, entries, strokeIndex };
  packCache.set(packId, next);
  return next;
}

export function resetKanjiVgCache(): void {
  packCache.clear();
}

export async function isKanjiVgInstalled(): Promise<boolean> {
  for (const packId of KANJIVG_PACK_IDS) {
    const meta = await extensionPackStore.getMeta(packId);
    if (meta) return true;
  }
  return false;
}

export async function loadKanjiVgEntry(
  kanji: string,
): Promise<KanjiVgEntry | null> {
  if (!kanji) return null;
  for (const packId of KANJIVG_PACK_IDS) {
    const pack = await loadPack(packId);
    const entry = pack?.entries.get(kanji);
    if (entry) {
      const checked = validateKanjiVgEntry(entry);
      if (checked.ok) return checked.value;
    }
  }
  return null;
}

export async function loadKanjiVgPackMap(): Promise<Map<string, KanjiVgEntry>> {
  const combined = new Map<string, KanjiVgEntry>();
  for (let i = KANJIVG_PACK_IDS.length - 1; i >= 0; i--) {
    const pack = await loadPack(KANJIVG_PACK_IDS[i]);
    if (!pack) continue;
    for (const [kanji, entry] of pack.entries.entries()) {
      combined.set(kanji, entry);
    }
  }
  return combined;
}

export async function loadStrokeIndex(): Promise<StrokeIndexEntry[] | null> {
  const byKanji = new Map<string, StrokeIndexEntry>();
  let foundAny = false;
  for (const packId of KANJIVG_PACK_IDS) {
    const pack = await loadPack(packId);
    if (!pack) continue;
    foundAny = true;
    for (const item of pack.strokeIndex) {
      if (!byKanji.has(item.kanji)) {
        byKanji.set(item.kanji, item);
      }
    }
  }
  return foundAny ? [...byKanji.values()] : null;
}
