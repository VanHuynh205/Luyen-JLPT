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
  readIndex,
} from "./packTransport";

export type { PackIndexEntry } from "./packTransport";

const bundled = "/packs";
const PACK_PROFILE_KEY = "contentPackProfile";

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

async function applyCachedProfile(profile: PackProfile): Promise<void> {
  const previous = parseProfile(
    (await db.settings.get(PACK_PROFILE_KEY))?.value,
  );
  await purgeMismatchedPacks(profile);
  if (profile === "public-open" || previous !== profile) {
    await clearCachedExams();
  }
  await db.settings.put({ key: PACK_PROFILE_KEY, value: profile });
}

async function syncCachedProfile(profile: PackProfile): Promise<void> {
  await db
    .transaction("rw", [db.packs, db.examPacks, db.settings], async () => {
      await applyCachedProfile(profile);
    })
    .catch(() => undefined);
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
      const result = validatePack(row?.pack);
      if (
        result.ok &&
        result.value.manifest.level === level &&
        result.value.manifest.version === version &&
        (expectedProfile === undefined ||
          result.value.manifest.profile === expectedProfile) &&
        typeof row?.checksum === "string" &&
        (await checksum(result.value).catch(() => undefined)) === row.checksum
      ) {
        return result.value;
      }
    }
  } catch {
    return undefined;
  }
}

async function validCachedLevels(profile?: PackProfile): Promise<Level[]> {
  const packs = await Promise.all(
    LEVELS.map((level) => latestCached(level, profile)),
  );
  return packs.flatMap((pack) => (pack ? [pack.manifest.level] : []));
}

async function cachedLevelsForProfile(profile?: PackProfile): Promise<Level[]> {
  const levels = await validCachedLevels(profile);
  return levels.length ? levels : ["n4"];
}

async function resolveLevelsFromEntries(
  entries: readonly PackIndexEntry[],
  expectedProfile: PackProfile | undefined,
): Promise<Level[] | null> {
  try {
    const remoteProfile = resolveIndexProfile(entries);
    if (expectedProfile) {
      if (remoteProfile !== expectedProfile) {
        return null;
      }
    } else if (remoteProfile) {
      await syncCachedProfile(remoteProfile);
    }
    return [...new Set(entries.map((entry) => entry.level))];
  } catch {
    if (expectedProfile) {
      return null;
    }
    return [...new Set(entries.map((entry) => entry.level))];
  }
}

export async function listAvailableLevels(
  baseUrl = configuredSource(),
): Promise<Level[]> {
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
    const resolved = await resolveLevelsFromEntries(entries, expectedProfile);
    return resolved ?? cachedLevelsForProfile(expectedProfile);
  }
  const activeProfile = expectedProfile ?? (await readStoredPackProfile());
  const cachedLevels = await validCachedLevels(activeProfile);
  if (!isBundled) {
    const bundledEntries = await readIndex(bundled).catch(() => []);
    if (bundledEntries.length) {
      let bundledLevels: Level[] = [];
      try {
        const bundledProfile = resolveIndexProfile(bundledEntries);
        if (
          expectedProfile === undefined ||
          bundledProfile === expectedProfile
        ) {
          bundledLevels = bundledEntries.map((entry) => entry.level);
        }
      } catch {
        if (expectedProfile === undefined) {
          bundledLevels = bundledEntries.map((entry) => entry.level);
        }
      }
      const merged = [...new Set([...cachedLevels, ...bundledLevels])];
      if (merged.length) return merged;
    }
  }
  return cachedLevels.length ? cachedLevels : ["n4"];
}

export async function loadPack(
  level: Level,
  baseUrl = configuredSource(),
): Promise<Result<ContentPack, PackError>> {
  const expectedProfile = effectiveExpectedProfile(baseUrl);
  if (expectedProfile) {
    await syncCachedProfile(expectedProfile);
  }
  const storedProfile = await readStoredPackProfile();
  const activeProfile = expectedProfile ?? storedProfile;
  let cached = await latestCached(level, activeProfile);
  const isBundled = isBundledPackSource(baseUrl);
  const sources = isBundled || cached ? [baseUrl] : [baseUrl, bundled];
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
        !isFallbackBundled &&
        indexProfile &&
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
        return { ok: true, value: pack };
      }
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
            },
          ),
        )
        .catch(() => undefined);
      return { ok: true, value: pack };
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
  }
  return cached
    ? { ok: true, value: cached }
    : { ok: false, error: { code: "schema", detail } };
}
