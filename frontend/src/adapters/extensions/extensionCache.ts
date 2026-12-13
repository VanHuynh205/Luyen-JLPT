import {
  type PitchEntry,
  normalizePitchLookupKey,
  parsePitchEntry,
} from "@/core/audio/pitch";
import type { ContentPack, Level } from "@/core/content/types";
import {
  type UnifiedSearchIndex,
  buildUnifiedSearchIndex,
} from "@/core/dictionary/search";
import type { DictEntry, DictPack } from "@/core/dictionary/types";
import { validateDictPack } from "@/core/dictionary/validate";
import type {
  ExtensionPackId,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "@/core/extensions/types";
import { createDexieExtensionStore, extensionPackStore } from "./index";

export type ExtensionCacheBackend = "default" | "dexie";

export interface ExtensionCacheOptions {
  dexieOnly?: boolean;
}

export type PitchMap = ReadonlyMap<string, PitchEntry>;

export interface UnifiedSearchIndexResult {
  index: UnifiedSearchIndex;
  hasExtDict: boolean;
  revision: number;
}

export interface SharedExtensionCache {
  getMeta(
    packId: ExtensionPackId,
    opts?: ExtensionCacheOptions,
  ): Promise<InstalledExtensionMeta | null>;
  getDictEntries(
    opts?: ExtensionCacheOptions,
  ): Promise<readonly DictEntry[] | undefined>;
  getPitchMap(level: Level, opts?: ExtensionCacheOptions): Promise<PitchMap>;
  getUnifiedSearchIndex(
    pack: ContentPack,
    opts?: ExtensionCacheOptions,
  ): Promise<UnifiedSearchIndexResult>;
  invalidate(packId?: ExtensionPackId): void;
  clear(): void;
}

type MetaCacheEntry =
  | { status: "not-installed" }
  | { status: "installed"; meta: InstalledExtensionMeta };

type DictCacheEntry =
  | { status: "not-installed" }
  | {
      status: "installed";
      versionKey: string;
      entries: readonly DictEntry[] | undefined;
    };

type PitchCacheEntry =
  | { status: "not-installed" }
  | { status: "installed"; versionKey: string; map: PitchMap };

interface DictLoadResult {
  versionKey: string | null;
  entries: readonly DictEntry[] | undefined;
}

interface ReadToken {
  globalEpoch: number;
  packEpoch: number;
}

interface InFlightRecord<T> {
  token: ReadToken;
  promise: Promise<T>;
}

const DICT_PACK_ID: ExtensionPackId = "dict-javi-core";
const EMPTY_PITCH_MAP: PitchMap = new Map();

let globalEpoch = 0;
let dictRevision = 0;
const packEpochs = new Map<ExtensionPackId, number>();

const metaCache = new Map<string, MetaCacheEntry>();
const dictCache = new Map<string, DictCacheEntry>();
const pitchCache = new Map<string, PitchCacheEntry>();

const inFlightMeta = new Map<
  string,
  InFlightRecord<InstalledExtensionMeta | null>
>();
const inFlightDict = new Map<string, InFlightRecord<DictLoadResult>>();
const inFlightPitch = new Map<string, InFlightRecord<PitchMap>>();

let searchIndexCache = new WeakMap<
  ContentPack,
  Map<string, UnifiedSearchIndex>
>();
let dexieStoreSingleton: ExtensionPackStore | null = null;

function resolveBackend(opts?: ExtensionCacheOptions): ExtensionCacheBackend {
  return opts?.dexieOnly ? "dexie" : "default";
}

function getStore(backend: ExtensionCacheBackend): ExtensionPackStore {
  if (backend === "dexie") {
    if (!dexieStoreSingleton) {
      dexieStoreSingleton = createDexieExtensionStore();
    }
    return dexieStoreSingleton;
  }
  return extensionPackStore;
}

function makeCacheKey(
  backend: ExtensionCacheBackend,
  packId: ExtensionPackId,
): string {
  return `${backend}:${packId}`;
}

function makeVersionKey(meta: InstalledExtensionMeta): string {
  return `${meta.version}:${meta.sha256}`;
}

function captureReadToken(packId: ExtensionPackId): ReadToken {
  return {
    globalEpoch,
    packEpoch: packEpochs.get(packId) ?? 0,
  };
}

function isReadStale(packId: ExtensionPackId, token: ReadToken): boolean {
  return (
    globalEpoch !== token.globalEpoch ||
    (packEpochs.get(packId) ?? 0) !== token.packEpoch
  );
}

function bumpPackEpoch(packId?: ExtensionPackId): void {
  if (!packId) {
    globalEpoch += 1;
    packEpochs.clear();
    return;
  }
  packEpochs.set(packId, (packEpochs.get(packId) ?? 0) + 1);
}

function deleteByPackId<T>(
  map: Map<string, T>,
  packId?: ExtensionPackId,
): void {
  if (!packId) {
    map.clear();
    return;
  }
  map.delete(`default:${packId}`);
  map.delete(`dexie:${packId}`);
}

async function getMeta(
  packId: ExtensionPackId,
  opts?: ExtensionCacheOptions,
): Promise<InstalledExtensionMeta | null> {
  const backend = resolveBackend(opts);
  const cacheKey = makeCacheKey(backend, packId);

  const cached = metaCache.get(cacheKey);
  if (cached) {
    return cached.status === "installed" ? cached.meta : null;
  }

  const existing = inFlightMeta.get(cacheKey);
  if (existing && !isReadStale(packId, existing.token)) {
    return existing.promise;
  }

  const token = captureReadToken(packId);
  const store = getStore(backend);
  const record: InFlightRecord<InstalledExtensionMeta | null> = {
    token,
    promise: Promise.resolve(null),
  };

  record.promise = (async () => {
    try {
      const meta = await store.getMeta(packId);
      if (isReadStale(packId, token)) {
        return null;
      }
      if (!meta) {
        metaCache.set(cacheKey, { status: "not-installed" });
        return null;
      }
      metaCache.set(cacheKey, { status: "installed", meta });
      return meta;
    } finally {
      if (inFlightMeta.get(cacheKey) === record) {
        inFlightMeta.delete(cacheKey);
      }
    }
  })();

  inFlightMeta.set(cacheKey, record);
  return record.promise;
}

async function loadDictWithKey(
  opts?: ExtensionCacheOptions,
): Promise<DictLoadResult> {
  const backend = resolveBackend(opts);
  const cacheKey = makeCacheKey(backend, DICT_PACK_ID);

  const cached = dictCache.get(cacheKey);
  if (cached) {
    if (cached.status === "not-installed") {
      return { versionKey: null, entries: undefined };
    }
    const metaEntry = metaCache.get(cacheKey);
    const metaMatches =
      !metaEntry ||
      (metaEntry.status === "installed" &&
        makeVersionKey(metaEntry.meta) === cached.versionKey);
    if (metaMatches) {
      return { versionKey: cached.versionKey, entries: cached.entries };
    }
  }

  const existing = inFlightDict.get(cacheKey);
  if (existing && !isReadStale(DICT_PACK_ID, existing.token)) {
    return existing.promise;
  }

  const token = captureReadToken(DICT_PACK_ID);
  const store = getStore(backend);
  const record: InFlightRecord<DictLoadResult> = {
    token,
    promise: Promise.resolve({ versionKey: null, entries: undefined }),
  };

  record.promise = (async (): Promise<DictLoadResult> => {
    try {
      const meta = await getMeta(DICT_PACK_ID, opts);
      if (isReadStale(DICT_PACK_ID, token)) {
        return { versionKey: null, entries: undefined };
      }
      if (!meta) {
        dictCache.set(cacheKey, { status: "not-installed" });
        return { versionKey: null, entries: undefined };
      }

      const versionKey = makeVersionKey(meta);
      let raw = await store.getEntryJson<DictPack>(DICT_PACK_ID, "pack.json");
      if (isReadStale(DICT_PACK_ID, token)) {
        return { versionKey: null, entries: undefined };
      }
      if (!raw) {
        raw = await store.getEntryJson<DictPack>(DICT_PACK_ID, "dict.json");
      }
      if (isReadStale(DICT_PACK_ID, token)) {
        return { versionKey: null, entries: undefined };
      }
      if (!raw) {
        dictCache.set(cacheKey, {
          status: "installed",
          versionKey,
          entries: undefined,
        });
        return { versionKey, entries: undefined };
      }

      const checked = validateDictPack(raw);
      const entries = checked.ok ? checked.value.entries : undefined;
      dictCache.set(cacheKey, {
        status: "installed",
        versionKey,
        entries,
      });
      return { versionKey, entries };
    } catch {
      return { versionKey: null, entries: undefined };
    } finally {
      if (inFlightDict.get(cacheKey) === record) {
        inFlightDict.delete(cacheKey);
      }
    }
  })();

  inFlightDict.set(cacheKey, record);
  return record.promise;
}

async function getDictEntries(
  opts?: ExtensionCacheOptions,
): Promise<readonly DictEntry[] | undefined> {
  const result = await loadDictWithKey(opts);
  return result.entries;
}

async function getPitchMap(
  level: Level,
  opts?: ExtensionCacheOptions,
): Promise<PitchMap> {
  const packId = `pitch-${level}` as ExtensionPackId;
  const backend = resolveBackend(opts);
  const cacheKey = makeCacheKey(backend, packId);

  const cached = pitchCache.get(cacheKey);
  if (cached) {
    if (cached.status === "not-installed") {
      return EMPTY_PITCH_MAP;
    }
    const metaEntry = metaCache.get(cacheKey);
    const metaMatches =
      !metaEntry ||
      (metaEntry.status === "installed" &&
        makeVersionKey(metaEntry.meta) === cached.versionKey);
    if (metaMatches) {
      return cached.map;
    }
  }

  const existing = inFlightPitch.get(cacheKey);
  if (existing && !isReadStale(packId, existing.token)) {
    return existing.promise;
  }

  const token = captureReadToken(packId);
  const store = getStore(backend);
  const record: InFlightRecord<PitchMap> = {
    token,
    promise: Promise.resolve(EMPTY_PITCH_MAP),
  };

  record.promise = (async (): Promise<PitchMap> => {
    try {
      const meta = await getMeta(packId, opts);
      if (isReadStale(packId, token)) {
        return EMPTY_PITCH_MAP;
      }
      if (!meta) {
        pitchCache.set(cacheKey, { status: "not-installed" });
        return EMPTY_PITCH_MAP;
      }

      const versionKey = makeVersionKey(meta);
      let raw = await store.getEntryJson<Record<string, unknown>>(
        packId,
        "pack.json",
      );
      if (isReadStale(packId, token)) {
        return EMPTY_PITCH_MAP;
      }
      if (!raw) {
        raw = await store.getEntryJson<Record<string, unknown>>(
          packId,
          `${packId}.json`,
        );
      }
      if (isReadStale(packId, token)) {
        return EMPTY_PITCH_MAP;
      }

      const next = new Map<string, PitchEntry>();
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [rawKey, rawValue] of Object.entries(raw)) {
          const parsed = parsePitchEntry(rawValue);
          if (!parsed) continue;
          const sep = rawKey.indexOf("|");
          const key =
            sep >= 0
              ? normalizePitchLookupKey(
                  rawKey.slice(0, sep),
                  rawKey.slice(sep + 1),
                )
              : rawKey;
          if (!next.has(key)) next.set(key, parsed);
        }
      }

      pitchCache.set(cacheKey, { status: "installed", versionKey, map: next });
      return next;
    } catch {
      return EMPTY_PITCH_MAP;
    } finally {
      if (inFlightPitch.get(cacheKey) === record) {
        inFlightPitch.delete(cacheKey);
      }
    }
  })();

  inFlightPitch.set(cacheKey, record);
  return record.promise;
}

async function getUnifiedSearchIndex(
  pack: ContentPack,
  opts?: ExtensionCacheOptions,
): Promise<UnifiedSearchIndexResult> {
  const backend = resolveBackend(opts);
  const token = captureReadToken(DICT_PACK_ID);
  const revision = dictRevision;
  const { versionKey, entries } = await loadDictWithKey(opts);

  if (isReadStale(DICT_PACK_ID, token)) {
    throw new Error("Stale dictionary read during search index build");
  }

  const hasExtDict = Boolean(entries && entries.length > 0);
  const dictKey = hasExtDict && versionKey ? versionKey : "none";
  const compositeKey = `${backend}:${dictKey}`;

  let byPack = searchIndexCache.get(pack);
  const existing = byPack?.get(compositeKey);
  if (existing) {
    return { index: existing, hasExtDict, revision };
  }

  const index = buildUnifiedSearchIndex(pack, entries);
  if (!byPack) {
    byPack = new Map();
    searchIndexCache.set(pack, byPack);
  }
  byPack.set(compositeKey, index);
  return { index, hasExtDict, revision };
}

function invalidate(packId?: ExtensionPackId): void {
  bumpPackEpoch(packId);
  deleteByPackId(metaCache, packId);
  deleteByPackId(inFlightMeta, packId);
  if (!packId || packId === DICT_PACK_ID) {
    dictRevision += 1;
    deleteByPackId(dictCache, DICT_PACK_ID);
    deleteByPackId(inFlightDict, DICT_PACK_ID);
    searchIndexCache = new WeakMap();
  }
  if (!packId || packId.startsWith("pitch-")) {
    deleteByPackId(pitchCache, packId);
    deleteByPackId(inFlightPitch, packId);
  }
}

function clear(): void {
  invalidate();
  dexieStoreSingleton = null;
}

export function resetExtensionCacheForPack(packId?: ExtensionPackId): void {
  invalidate(packId);
}

export const sharedExtensionCache: SharedExtensionCache = {
  getMeta,
  getDictEntries,
  getPitchMap,
  getUnifiedSearchIndex,
  invalidate,
  clear,
};
