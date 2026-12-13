import type { ExtensionPackId } from "../../core/extensions/types";
import {
  type KanjiVgEntry,
  type KanjiVgPack,
  MAX_KANJI_STROKES,
  type StrokeIndexEntry,
} from "../../core/kanji/kanjivgTypes";
import {
  type DrawnStroke,
  MAX_POINTS_PER_STROKE,
  normalizeDrawnStrokes,
} from "../../core/kanji/strokeMatcher";
import { validateKanjiVgEntry } from "../../core/kanji/svgSanitizer";
import {
  resetExtensionCacheForPack,
  sharedExtensionCache,
} from "./extensionCache";
import { extensionPackStore } from "./index";

const KANJIVG_PACK_IDS: readonly ExtensionPackId[] = [
  "kanjivg-n4",
  "kanjivg-n3",
  "kanjivg-joyo",
];

interface CachedPack {
  key: string;
  entries: Map<string, KanjiVgEntry>;
  strokeIndex: StrokeIndexEntry[];
}

const packCache = new Map<ExtensionPackId, CachedPack | null>();
const packRevisions = new Map<ExtensionPackId, number>();
const inFlightPacks = new Map<string, Promise<CachedPack | null>>();

function getPackRevision(packId: ExtensionPackId): number {
  return packRevisions.get(packId) ?? 0;
}

const EXPECTED_STROKE_SAMPLES = 16;

function clampInt100(value: number): number {
  const rounded = Math.round(value);
  if (rounded < 0) return 0;
  if (rounded > 100) return 100;
  return rounded;
}

function isBboxIntCoord(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100
  );
}

function isValidStrokeIndexEntry(
  raw: unknown,
  isBbox100: boolean,
): raw is StrokeIndexEntry {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.kanji !== "string" ||
    candidate.kanji.length === 0 ||
    typeof candidate.strokeCount !== "number" ||
    !Number.isInteger(candidate.strokeCount) ||
    candidate.strokeCount < 1 ||
    candidate.strokeCount > MAX_KANJI_STROKES ||
    !Array.isArray(candidate.vectors) ||
    candidate.vectors.length !== candidate.strokeCount
  ) {
    return false;
  }
  for (const stroke of candidate.vectors) {
    if (!Array.isArray(stroke)) {
      return false;
    }
    if (isBbox100) {
      if (stroke.length !== EXPECTED_STROKE_SAMPLES) {
        return false;
      }
      for (const pt of stroke) {
        if (
          !Array.isArray(pt) ||
          pt.length !== 2 ||
          !isBboxIntCoord(pt[0]) ||
          !isBboxIntCoord(pt[1])
        ) {
          return false;
        }
      }
    } else {
      if (stroke.length < 2 || stroke.length > MAX_POINTS_PER_STROKE) {
        return false;
      }
      for (const pt of stroke) {
        if (
          !Array.isArray(pt) ||
          pt.length !== 2 ||
          typeof pt[0] !== "number" ||
          typeof pt[1] !== "number" ||
          !Number.isFinite(pt[0]) ||
          !Number.isFinite(pt[1])
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

async function loadPack(packId: ExtensionPackId): Promise<CachedPack | null> {
  const startRev = getPackRevision(packId);
  const meta = await sharedExtensionCache.getMeta(packId);
  if (getPackRevision(packId) !== startRev) {
    return null;
  }
  if (!meta) {
    packCache.delete(packId);
    return null;
  }
  const cacheKey = `${meta.version}:${meta.sha256}`;
  const cached = packCache.get(packId);
  if (cached && cached.key === cacheKey) {
    return cached;
  }

  const inFlightKey = `${packId}:${startRev}`;
  const inflight = inFlightPacks.get(inFlightKey);
  if (inflight) {
    return inflight;
  }

  let loadPromise!: Promise<CachedPack | null>;
  loadPromise = (async (): Promise<CachedPack | null> => {
    try {
      const rawPack = await extensionPackStore.getEntryJson<KanjiVgPack>(
        packId,
        "pack.json",
      );
      if (getPackRevision(packId) !== startRev) {
        return null;
      }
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

      const isBbox100 = rawPack.coordSpace === "bbox-100";
      const strokeIndex: StrokeIndexEntry[] = [];
      if (Array.isArray(rawPack.strokeIndex)) {
        for (const rawItem of rawPack.strokeIndex) {
          if (!isValidStrokeIndexEntry(rawItem, isBbox100)) continue;
          if (isBbox100) {
            strokeIndex.push(rawItem);
            continue;
          }
          const normalized = normalizeDrawnStrokes(
            rawItem.vectors as DrawnStroke[],
            EXPECTED_STROKE_SAMPLES,
          ).map((stroke) =>
            stroke.map(([x, y]) => [clampInt100(x), clampInt100(y)]),
          );
          const normalizedEntry: StrokeIndexEntry = {
            kanji: rawItem.kanji,
            strokeCount: rawItem.strokeCount,
            vectors: normalized,
          };
          if (isValidStrokeIndexEntry(normalizedEntry, true)) {
            strokeIndex.push(normalizedEntry);
          }
        }
      }

      const next: CachedPack = { key: cacheKey, entries, strokeIndex };
      if (getPackRevision(packId) !== startRev) {
        return null;
      }
      packCache.set(packId, next);
      return next;
    } finally {
      if (inFlightPacks.get(inFlightKey) === loadPromise) {
        inFlightPacks.delete(inFlightKey);
      }
    }
  })();

  inFlightPacks.set(inFlightKey, loadPromise);
  return loadPromise;
}

export function resetKanjiVgCache(packId?: ExtensionPackId): void {
  if (packId) {
    packRevisions.set(packId, getPackRevision(packId) + 1);
    packCache.delete(packId);
    const prefix = `${packId}:`;
    for (const key of inFlightPacks.keys()) {
      if (key.startsWith(prefix)) {
        inFlightPacks.delete(key);
      }
    }
    resetExtensionCacheForPack(packId);
    return;
  }
  const ids = new Set<ExtensionPackId>([
    ...KANJIVG_PACK_IDS,
    ...packRevisions.keys(),
  ]);
  for (const id of ids) {
    packRevisions.set(id, getPackRevision(id) + 1);
  }
  packCache.clear();
  inFlightPacks.clear();
  for (const id of KANJIVG_PACK_IDS) {
    resetExtensionCacheForPack(id);
  }
}

export async function isKanjiVgInstalled(): Promise<boolean> {
  for (const packId of KANJIVG_PACK_IDS) {
    const meta = await sharedExtensionCache.getMeta(packId);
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
    if (entry) return entry;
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
