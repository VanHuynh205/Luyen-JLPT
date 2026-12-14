import { isTauri } from "@tauri-apps/api/core";
import {
  type ContentPack,
  LEVELS,
  type Level,
  PACK_PROFILES,
  type PackError,
  type PackProfile,
} from "../../core/content/types";
import { isVersion, validatePack } from "../../core/content/validate";
import type { Result } from "../../core/result";
import { isLocalhostRuntime } from "../extensions/dexieExtensionStore";
import { db } from "../local-store/db";
import {
  isBundledPackSource,
  resolveNativeContentPackBaseUrl,
} from "./nativeOrigin";
import {
  type PackIndexEntry,
  compareVersions,
  fetchPack,
  onReadIndexCacheClear,
  readIndex,
} from "./packTransport";

export type { PackIndexEntry } from "./packTransport";

export interface AvailableLevelMeta {
  levels: Level[];
  hasExamsByLevel: Partial<Record<Level, boolean>>;
  profile?: PackProfile;
  sourceKey: string;
}

export interface LoadPackOptions {
  preferCache?: boolean;
  onBackgroundUpdate?: (pack: ContentPack) => void;
}

const bundled = "/packs";
const PACK_PROFILE_KEY = "contentPackProfile";

const verifiedPackCache = new Map<string, ContentPack>();
const inflightVerifications = new Map<
  string,
  Promise<ContentPack | undefined>
>();
const backgroundRefreshInflight = new Map<
  string,
  {
    task: Promise<void>;
    subscribers: Set<(pack: ContentPack) => void>;
    rerunRequested: boolean;
  }
>();
let packCacheGeneration = 0;

onReadIndexCacheClear(() => {
  for (const entry of backgroundRefreshInflight.values()) {
    entry.rerunRequested = true;
  }
});

function verifiedCacheKey(
  level: Level,
  version: string,
  digest: string,
): string {
  return `${level}:${version}:${digest}`;
}

function invalidateVerifiedPack(level?: Level, version?: string): void {
  packCacheGeneration += 1;
  if (!level || !version) {
    verifiedPackCache.clear();
    inflightVerifications.clear();
    return;
  }
  const prefix = `${level}:${version}:`;
  for (const key of verifiedPackCache.keys()) {
    if (key.startsWith(prefix)) verifiedPackCache.delete(key);
  }
  for (const key of inflightVerifications.keys()) {
    if (key.startsWith(prefix)) inflightVerifications.delete(key);
  }
}

export function clearVerifiedPackCache(): void {
  invalidateVerifiedPack();
}

// Keep RAM cache strictly in sync with any Dexie mutation so tampering/deletes are never masked.
db.packs.hook("creating", (_primKey, obj) => {
  invalidateVerifiedPack(obj?.level, obj?.version);
});
db.packs.hook("updating", (_mods, primKey, obj) => {
  const level = Array.isArray(primKey) ? (primKey[0] as Level) : obj?.level;
  const version = Array.isArray(primKey) ? String(primKey[1]) : obj?.version;
  invalidateVerifiedPack(level, version);
});
db.packs.hook("deleting", (primKey, obj) => {
  const level = Array.isArray(primKey) ? (primKey[0] as Level) : obj?.level;
  const version = Array.isArray(primKey) ? String(primKey[1]) : obj?.version;
  invalidateVerifiedPack(level, version);
});

async function checksum(pack: ContentPack): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(pack));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function configuredSource(): string {
  return resolveNativeContentPackBaseUrl({
    envContentUrl: import.meta.env.VITE_CONTENT_INDEX_URL,
    envExtensionsBaseUrl:
      typeof import.meta.env.VITE_EXTENSIONS_BASE_URL === "string"
        ? import.meta.env.VITE_EXTENSIONS_BASE_URL
        : undefined,
    allowLocalhost: isLocalhostRuntime(),
  });
}

function parseProfile(value: unknown): PackProfile | undefined {
  return PACK_PROFILES.find((profile) => profile === value);
}

export function expectedBuildProfile(): PackProfile | undefined {
  const raw = import.meta.env.VITE_PACK_PROFILE?.trim();
  if (!raw) return undefined;
  const profile = parseProfile(raw);
  if (!profile) throw new Error(`Invalid VITE_PACK_PROFILE: ${raw}`);
  return profile;
}

export function effectiveExpectedProfile(
  baseUrl: string,
  isNative = isTauri(),
): PackProfile | undefined {
  const pinned = expectedBuildProfile();
  if (!pinned) return undefined;
  if (isNative && !isBundledPackSource(baseUrl)) return undefined;
  return pinned;
}

function readEntryProfile(entry: PackIndexEntry): PackProfile | undefined {
  const raw = entry.profile;
  if (raw === undefined) return undefined;
  const profile = parseProfile(raw);
  if (!profile) throw new Error("Invalid pack index profile");
  return profile;
}

function resolveIndexProfile(
  entries: readonly PackIndexEntry[],
): PackProfile | undefined {
  let detected: PackProfile | undefined;
  let hasUnprofiled = false;
  for (const entry of entries) {
    const profile = readEntryProfile(entry);
    if (!profile) {
      hasUnprofiled = true;
      continue;
    }
    if (detected && detected !== profile) {
      throw new Error("Inconsistent pack index profiles");
    }
    detected = profile;
  }
  if (detected && hasUnprofiled) {
    throw new Error("Incomplete pack index profiles");
  }
  return detected;
}

export async function readStoredPackProfile(): Promise<
  PackProfile | undefined
> {
  const row = await db.settings.get(PACK_PROFILE_KEY).catch(() => undefined);
  return parseProfile(row?.value);
}

// Only mutates pack/exam caches and profile metadata, never user attempts, drafts, progress, or SRS tables.
async function purgeMismatchedPacks(profile: PackProfile): Promise<void> {
  const rows = await db.packs.toArray();
  const staleKeys = rows
    .filter((row) => row.pack?.manifest?.profile !== profile)
    .map((row): [Level, string] => [row.level, row.version]);
  if (staleKeys.length > 0) {
    await db.packs.bulkDelete(staleKeys);
  }
}

async function clearCachedExams(): Promise<void> {
  await db.examPacks.clear();
  await db.settings.bulkDelete(LEVELS.map((level) => `examIndex:${level}`));
}

async function applyCachedProfile(
  profile: PackProfile,
  options?: { allowDowngrade?: boolean },
): Promise<boolean> {
  const previous = parseProfile(
    (await db.settings.get(PACK_PROFILE_KEY))?.value,
  );
  if (
    options?.allowDowngrade === false &&
    previous === "personal-study" &&
    profile === "public-open"
  ) {
    return false;
  }
  await purgeMismatchedPacks(profile);
  if (profile === "public-open" || previous !== profile) {
    await clearCachedExams();
  }
  await db.settings.put({ key: PACK_PROFILE_KEY, value: profile });
  return true;
}

async function syncCachedProfile(
  profile: PackProfile,
  options?: { allowDowngrade?: boolean },
): Promise<boolean> {
  return db
    .transaction("rw", [db.packs, db.examPacks, db.settings], async () =>
      applyCachedProfile(profile, options),
    )
    .catch(() => false);
}

async function verifyCachedRow(
  level: Level,
  version: string,
  row: { pack: ContentPack; checksum: string } | undefined,
): Promise<ContentPack | undefined> {
  if (!row || typeof row.checksum !== "string") return undefined;
  const cacheKey = verifiedCacheKey(level, version, row.checksum);
  const fromRam = verifiedPackCache.get(cacheKey);
  if (fromRam) return fromRam;

  const inflight = inflightVerifications.get(cacheKey);
  if (inflight) return inflight;

  const generation = packCacheGeneration;
  const verification = (async (): Promise<ContentPack | undefined> => {
    const result = validatePack(row.pack);
    if (
      !result.ok ||
      result.value.manifest.level !== level ||
      result.value.manifest.version !== version
    ) {
      return undefined;
    }
    const digest = await checksum(result.value).catch(() => undefined);
    if (digest !== row.checksum) return undefined;
    if (packCacheGeneration === generation) {
      verifiedPackCache.set(cacheKey, result.value);
    }
    return result.value;
  })().finally(() => {
    if (inflightVerifications.get(cacheKey) === verification) {
      inflightVerifications.delete(cacheKey);
    }
  });

  inflightVerifications.set(cacheKey, verification);
  return verification;
}

async function latestCached(
  level: Level,
  expectedProfile?: PackProfile,
): Promise<ContentPack | undefined> {
  try {
    const keys = await db.packs.where("level").equals(level).primaryKeys();
    const versions = keys.map(([, version]) => version).filter(isVersion);
    versions.sort((left, right) => compareVersions(right, left));
    for (const version of versions) {
      const row = await db.packs.get([level, version]).catch(() => undefined);
      const verified = await verifyCachedRow(level, version, row);
      if (
        verified &&
        (expectedProfile === undefined ||
          verified.manifest.profile === expectedProfile)
      ) {
        return verified;
      }
    }
  } catch {
    return undefined;
  }
}

async function validCachedPacks(profile?: PackProfile): Promise<ContentPack[]> {
  const packs = await Promise.all(
    LEVELS.map((level) => latestCached(level, profile)),
  );
  return packs.filter((pack): pack is ContentPack => pack !== undefined);
}

async function validCachedLevels(profile?: PackProfile): Promise<Level[]> {
  const packs = await validCachedPacks(profile);
  return packs.map((pack) => pack.manifest.level);
}

async function cachedLevelsForProfile(profile?: PackProfile): Promise<Level[]> {
  const levels = await validCachedLevels(profile);
  return levels.length ? levels : ["n4"];
}

function extractHasExamsByLevel(
  entries: readonly PackIndexEntry[],
): Partial<Record<Level, boolean>> {
  const hasExamsByLevel: Partial<Record<Level, boolean>> = {};
  for (const entry of entries) {
    if (entry.hasExams !== undefined) {
      hasExamsByLevel[entry.level] = entry.hasExams;
    }
  }
  return hasExamsByLevel;
}

async function resolveMetaFromEntries(
  entries: readonly PackIndexEntry[],
  expectedProfile: PackProfile | undefined,
  sourceKey: string,
  isBundled: boolean,
): Promise<AvailableLevelMeta | null> {
  try {
    const remoteProfile = resolveIndexProfile(entries);
    if (expectedProfile) {
      if (remoteProfile !== expectedProfile) {
        return null;
      }
    } else if (remoteProfile) {
      const isNativeRemote = isTauri() && !isBundled;
      if (
        isNativeRemote &&
        remoteProfile === "public-open" &&
        ((await readStoredPackProfile()) === "personal-study" ||
          (await validCachedPacks("personal-study")).length > 0)
      ) {
        return null;
      }
      if (remoteProfile === "public-open") {
        const applied = await syncCachedProfile(remoteProfile, {
          allowDowngrade: false,
        });
        if (!applied) {
          return null;
        }
      }
    }
    return {
      levels: [...new Set(entries.map((entry) => entry.level))],
      hasExamsByLevel: extractHasExamsByLevel(entries),
      profile: remoteProfile ?? expectedProfile,
      sourceKey,
    };
  } catch {
    if (expectedProfile) {
      return null;
    }
    return {
      levels: [...new Set(entries.map((entry) => entry.level))],
      hasExamsByLevel: extractHasExamsByLevel(entries),
      profile: undefined,
      sourceKey,
    };
  }
}

export async function listAvailableLevelMeta(
  baseUrl = configuredSource(),
): Promise<AvailableLevelMeta> {
  const sourceKey = baseUrl.trim();
  const expectedProfile = effectiveExpectedProfile(baseUrl);
  if (expectedProfile) {
    await syncCachedProfile(expectedProfile);
  }
  const isBundled = isBundledPackSource(baseUrl);
  const entries =
    !isBundled && isNavigatorOffline()
      ? []
      : await readIndex(baseUrl).catch(() => []);
  if (entries.length) {
    const resolved = await resolveMetaFromEntries(
      entries,
      expectedProfile,
      sourceKey,
      isBundled,
    );
    if (resolved) return resolved;
    const fallbackProfile = expectedProfile ?? (await readStoredPackProfile());
    return {
      levels: await cachedLevelsForProfile(fallbackProfile),
      hasExamsByLevel: {},
      profile: fallbackProfile,
      sourceKey,
    };
  }
  const activeProfile = expectedProfile ?? (await readStoredPackProfile());
  const cachedPacks = await validCachedPacks(activeProfile);
  const cachedLevels = cachedPacks.map((pack) => pack.manifest.level);
  const cachedProfileByLevel = new Map(
    cachedPacks.map((pack) => [pack.manifest.level, pack.manifest.profile]),
  );
  if (!isBundled) {
    const bundledEntries = await readIndex(bundled).catch(() => []);
    if (bundledEntries.length) {
      let bundledLevels: Level[] = [];
      let bundledProfile: PackProfile | undefined;
      let acceptedBundled: readonly PackIndexEntry[] = [];
      try {
        bundledProfile = resolveIndexProfile(bundledEntries);
        if (
          expectedProfile === undefined ||
          bundledProfile === expectedProfile
        ) {
          acceptedBundled = bundledEntries;
          bundledLevels = bundledEntries.map((entry) => entry.level);
        }
      } catch {
        if (expectedProfile === undefined) {
          acceptedBundled = bundledEntries;
          bundledLevels = bundledEntries.map((entry) => entry.level);
        }
      }
      const merged = [...new Set([...cachedLevels, ...bundledLevels])];
      if (merged.length) {
        const hasExamsEntries = acceptedBundled.filter((entry) => {
          const levelProfile =
            activeProfile ?? cachedProfileByLevel.get(entry.level);
          return levelProfile === undefined || entry.profile === levelProfile;
        });
        return {
          levels: merged,
          hasExamsByLevel: extractHasExamsByLevel(hasExamsEntries),
          profile: activeProfile ?? bundledProfile,
          sourceKey,
        };
      }
    }
  }
  return {
    levels: cachedLevels.length ? cachedLevels : ["n4"],
    hasExamsByLevel: {},
    profile: activeProfile,
    sourceKey,
  };
}

export async function listAvailableLevels(
  baseUrl = configuredSource(),
): Promise<Level[]> {
  const meta = await listAvailableLevelMeta(baseUrl);
  return meta.levels;
}

async function fetchFromSources(params: {
  level: Level;
  baseUrl: string;
  isBundled: boolean;
  sources: readonly string[];
  expectedProfile: PackProfile | undefined;
  storedProfile: PackProfile | undefined;
  cached: ContentPack | undefined;
}): Promise<{
  pack?: ContentPack;
  updated: boolean;
  cached: ContentPack | undefined;
  detail: string;
}> {
  const { level, isBundled, sources, expectedProfile, storedProfile } = params;
  let cached = params.cached;
  let detail = `No pack for ${level}`;
  for (const source of sources) {
    if (!isBundledPackSource(source) && isNavigatorOffline()) {
      detail = "Offline";
      continue;
    }
    const isFallbackBundled = !isBundled && isBundledPackSource(source);
    try {
      const allEntries = await readIndex(source);
      const indexProfile = resolveIndexProfile(allEntries);
      const isNativeRemote = isTauri() && !isBundledPackSource(source);
      const preserveStoredProfile =
        isFallbackBundled &&
        storedProfile !== undefined &&
        indexProfile !== undefined &&
        storedProfile !== indexProfile;
      if (expectedProfile) {
        if (indexProfile !== expectedProfile) {
          throw new Error(
            `Pack index profile mismatch: expected ${expectedProfile}, got ${indexProfile ?? "none"}`,
          );
        }
      } else if (
        isNativeRemote &&
        indexProfile === "public-open" &&
        (storedProfile === "personal-study" ||
          cached?.manifest.profile === "personal-study")
      ) {
        detail =
          "Preserving cached personal-study pack against remote public-open index";
        const existingPersonal =
          cached?.manifest.profile === "personal-study"
            ? cached
            : await latestCached(level, "personal-study");
        if (existingPersonal) {
          return {
            pack: existingPersonal,
            updated: false,
            cached: existingPersonal,
            detail,
          };
        }
        continue;
      } else if (
        !isFallbackBundled &&
        !isNativeRemote &&
        indexProfile === "public-open" &&
        cached?.manifest.profile !== indexProfile
      ) {
        cached = undefined;
        await syncCachedProfile(indexProfile);
      }
      const entries = allEntries.filter((entry) => entry.level === level);
      const latest = entries.sort((left, right) =>
        compareVersions(right.version, left.version),
      )[0];
      if (!latest) continue;
      const remoteProfile = readEntryProfile(latest);
      if (expectedProfile && remoteProfile !== expectedProfile) {
        throw new Error(
          `Pack entry profile mismatch: expected ${expectedProfile}, got ${remoteProfile ?? "none"}`,
        );
      }
      const sameProfile = cached?.manifest.profile === remoteProfile;
      if (
        cached &&
        sameProfile &&
        compareVersions(latest.version, cached.manifest.version) <= 0
      )
        break;
      const pack = await fetchPack(source, latest);
      const requiredProfile = expectedProfile ?? remoteProfile;
      if (
        requiredProfile !== undefined &&
        pack.manifest.profile !== requiredProfile
      ) {
        throw new Error("Pack profile mismatch");
      }
      if (preserveStoredProfile) {
        if (storedProfile === "personal-study") {
          const existingPersonal = await latestCached(level, "personal-study");
          if (existingPersonal) {
            return {
              pack: existingPersonal,
              updated: false,
              cached: existingPersonal,
              detail,
            };
          }
        }
        return { pack, updated: true, cached, detail };
      }
      let rejectedDowngrade = false;
      let savedDigest: string | undefined;
      await checksum(pack)
        .then((digest) =>
          db.transaction(
            "rw",
            [db.packs, db.examPacks, db.settings],
            async () => {
              const packProfile = pack.manifest.profile;
              const currentStored = parseProfile(
                (await db.settings.get(PACK_PROFILE_KEY))?.value,
              );
              if (
                !expectedProfile &&
                currentStored === "personal-study" &&
                packProfile === "public-open"
              ) {
                rejectedDowngrade = true;
                return;
              }
              if (
                isFallbackBundled &&
                currentStored !== undefined &&
                packProfile !== undefined &&
                currentStored !== packProfile
              ) {
                return;
              }
              if (packProfile) {
                await applyCachedProfile(packProfile);
              }
              await db.packs.put({
                level,
                version: latest.version,
                pack,
                checksum: digest,
              });
              savedDigest = digest;
            },
          ),
        )
        .catch(() => undefined);
      if (rejectedDowngrade) {
        const existingPersonal =
          (await latestCached(level, "personal-study")) ?? cached;
        detail =
          "Preserving cached personal-study pack against stale public-open write";
        if (existingPersonal?.manifest.profile === "personal-study") {
          return {
            pack: existingPersonal,
            updated: false,
            cached: existingPersonal,
            detail,
          };
        }
        if (isFallbackBundled) {
          return { pack, updated: true, cached, detail };
        }
        cached = existingPersonal;
        continue;
      }
      if (savedDigest) {
        verifiedPackCache.set(
          verifiedCacheKey(level, latest.version, savedDigest),
          pack,
        );
      }
      return { pack, updated: true, cached, detail };
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
  }
  return { updated: false, cached, detail };
}

function startBackgroundRefresh(
  refreshKey: string,
  args: Parameters<typeof fetchFromSources>[0],
  subscribers: Set<(pack: ContentPack) => void>,
): void {
  const entry = {
    task: Promise.resolve(),
    subscribers,
    rerunRequested: false,
  };
  let latestPack: ContentPack | undefined;
  const task = fetchFromSources(args)
    .then((outcome) => {
      if (outcome.updated && outcome.pack) {
        latestPack = outcome.pack;
        for (const notify of entry.subscribers) {
          try {
            notify(outcome.pack);
          } catch {
            // Keep delivering updates to remaining subscribers.
          }
        }
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (backgroundRefreshInflight.get(refreshKey) === entry) {
        backgroundRefreshInflight.delete(refreshKey);
        if (entry.rerunRequested) {
          entry.rerunRequested = false;
          const nextArgs = { ...args, cached: latestPack ?? args.cached };
          startBackgroundRefresh(
            refreshKey,
            nextArgs,
            new Set(entry.subscribers),
          );
        }
      }
    });
  entry.task = task;
  backgroundRefreshInflight.set(refreshKey, entry);
}

export async function loadPack(
  level: Level,
  baseUrl = configuredSource(),
  options?: LoadPackOptions,
): Promise<Result<ContentPack, PackError>> {
  const expectedProfile = effectiveExpectedProfile(baseUrl);
  if (expectedProfile) {
    await syncCachedProfile(expectedProfile);
  }
  const storedProfile = await readStoredPackProfile();
  const activeProfile = expectedProfile ?? storedProfile;
  const cached = await latestCached(level, activeProfile);
  const isBundled = isBundledPackSource(baseUrl);
  const sources = isBundled || cached ? [baseUrl] : [baseUrl, bundled];

  if (options?.preferCache && cached) {
    const refreshKey = `${baseUrl.trim()}:${level}`;
    const existing = backgroundRefreshInflight.get(refreshKey);
    if (existing) {
      if (options.onBackgroundUpdate) {
        existing.subscribers.add(options.onBackgroundUpdate);
      }
    } else {
      const subscribers = new Set<(pack: ContentPack) => void>();
      if (options.onBackgroundUpdate) {
        subscribers.add(options.onBackgroundUpdate);
      }
      startBackgroundRefresh(
        refreshKey,
        {
          level,
          baseUrl,
          isBundled,
          sources,
          expectedProfile,
          storedProfile,
          cached,
        },
        subscribers,
      );
    }
    return { ok: true, value: cached };
  }

  const outcome = await fetchFromSources({
    level,
    baseUrl,
    isBundled,
    sources,
    expectedProfile,
    storedProfile,
    cached,
  });
  if (outcome.pack) {
    return { ok: true, value: outcome.pack };
  }
  return outcome.cached
    ? { ok: true, value: outcome.cached }
    : { ok: false, error: { code: "schema", detail: outcome.detail } };
}
