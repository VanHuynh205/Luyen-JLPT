import { throwIfAborted } from "../../core/abort";
import {
  type ContentPack,
  LEVELS,
  type Level,
  PACK_PROFILES,
  PACK_TABLES,
  type PackProfile,
} from "../../core/content/types";
import { isVersion, validatePack } from "../../core/content/validate";
import { isBundledPackSource } from "./nativeOrigin";

export interface PackIndexEntry {
  level: Level;
  version: string;
  path: string;
  profile?: PackProfile;
  hasExams?: boolean;
}

const REQUEST_TIMEOUT_MS = 30_000;
const INDEX_TIMEOUT_MS = 5_000;
const READ_INDEX_CACHE_TTL_MS = 5_000;
const METADATA_LIMIT = 1024 * 1024;
const TABLE_LIMIT = 16 * 1024 * 1024;

const readIndexInflight = new Map<string, Promise<PackIndexEntry[]>>();
const readIndexCache = new Map<
  string,
  { entries: PackIndexEntry[]; expiresAt: number }
>();

const readIndexCacheClearListeners = new Set<() => void>();

export function onReadIndexCacheClear(listener: () => void): () => void {
  readIndexCacheClearListeners.add(listener);
  return () => {
    readIndexCacheClearListeners.delete(listener);
  };
}

export function clearReadIndexCache(): void {
  readIndexInflight.clear();
  readIndexCache.clear();
  for (const listener of readIndexCacheClearListeners) {
    try {
      listener();
    } catch {
      // Keep notifying remaining listeners.
    }
  }
}

function parseProfile(value: unknown, label: string): PackProfile | undefined {
  if (value === undefined) return undefined;
  const profile = PACK_PROFILES.find((item) => item === value);
  if (!profile) throw new Error(`Invalid ${label}`);
  return profile;
}

function isEntry(value: unknown): value is PackIndexEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    LEVELS.some((level) => level === entry.level) &&
    isVersion(entry.version) &&
    entry.path === `${entry.level}/${entry.version}` &&
    (entry.profile === undefined ||
      PACK_PROFILES.some((profile) => profile === entry.profile)) &&
    (entry.hasExams === undefined || typeof entry.hasExams === "boolean")
  );
}

function basePath(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/index\.json$/, "")
    .replace(/\/+$/, "");
}

async function withDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        // Counted in tenths, so one long block of the main thread uses up a tenth, not the whole deadline.
        let left = 10;
        const tick = () => {
          left -= 1;
          if (left > 0) {
            timeout = setTimeout(tick, timeoutMs / 10);
            return;
          }
          controller.abort();
          reject(new Error("Pack request timed out"));
        };
        timeout = setTimeout(tick, timeoutMs / 10);
      }),
    ]);
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function getBytes(
  url: string,
  signal: AbortSignal,
  limit: number,
  cache?: RequestCache,
): Promise<Uint8Array<ArrayBuffer>> {
  throwIfAborted(signal);
  const response = await fetch(url, cache ? { signal, cache } : { signal });
  throwIfAborted(signal);
  if (!response.ok)
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  if (!response.body) throw new Error(`Missing response body: ${url}`);
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        cancel();
        throw new Error(`Response too large: ${url}`);
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export async function readIndex(
  baseUrl: string,
  // Bundled packs have no other source to fall back to, and the 3D scene can block a slow phone for over 5 s at startup.
  timeoutMs = isBundledPackSource(baseUrl)
    ? REQUEST_TIMEOUT_MS
    : INDEX_TIMEOUT_MS,
): Promise<PackIndexEntry[]> {
  const trimmed = baseUrl.trim();
  const url = /\/index\.json(?:[?#].*)?$/.test(trimmed)
    ? trimmed
    : `${basePath(trimmed)}/index.json`;
  const cached = readIndexCache.get(url);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.entries;
  }
  const inflight = readIndexInflight.get(url);
  if (inflight) {
    return inflight;
  }
  let request!: Promise<PackIndexEntry[]>;
  request = (async (): Promise<PackIndexEntry[]> => {
    const index = parseJson(
      await withDeadline(
        (signal) => getBytes(url, signal, METADATA_LIMIT, "no-cache"),
        timeoutMs,
      ),
    );
    if (
      typeof index !== "object" ||
      index === null ||
      !("levels" in index) ||
      !Array.isArray(index.levels)
    ) {
      throw new Error("Invalid pack index");
    }
    const rootProfile = parseProfile(
      (index as Record<string, unknown>).profile,
      "pack index profile",
    );
    const seen = new Set<string>();
    let detectedProfile: PackProfile | undefined = rootProfile;
    let hasUnprofiled = false;
    const entries = index.levels.map((entry: unknown) => {
      if (!isEntry(entry) || seen.has(entry.path))
        throw new Error("Invalid pack index entry");
      seen.add(entry.path);
      const entryProfile = parseProfile(
        entry.profile,
        "pack index entry profile",
      );
      if (rootProfile && entryProfile && rootProfile !== entryProfile) {
        throw new Error("Conflicting pack index profiles");
      }
      const resolvedProfile = entryProfile ?? rootProfile;
      if (resolvedProfile) {
        if (detectedProfile && detectedProfile !== resolvedProfile) {
          throw new Error("Conflicting pack index profiles");
        }
        detectedProfile = resolvedProfile;
        if (entry.profile === undefined) {
          return { ...entry, profile: resolvedProfile };
        }
      } else {
        hasUnprofiled = true;
      }
      return entry;
    });
    if (detectedProfile && hasUnprofiled) {
      throw new Error("Incomplete pack index profiles");
    }
    if (readIndexInflight.get(url) === request) {
      readIndexCache.set(url, {
        entries,
        expiresAt: Date.now() + READ_INDEX_CACHE_TTL_MS,
      });
    }
    return entries;
  })().finally(() => {
    if (readIndexInflight.get(url) === request) {
      readIndexInflight.delete(url);
    }
  });
  readIndexInflight.set(url, request);
  return request;
}

export async function fetchPack(
  baseUrl: string,
  entry: PackIndexEntry,
): Promise<ContentPack> {
  if (!isEntry(entry)) throw new Error("Invalid pack index entry");
  return withDeadline((signal) => loadPack(baseUrl, entry, signal));
}

async function loadPack(
  baseUrl: string,
  entry: PackIndexEntry,
  signal: AbortSignal,
): Promise<ContentPack> {
  const packUrl = `${basePath(baseUrl)}/${entry.path}`;
  const manifest = parseJson(
    await getBytes(`${packUrl}/manifest.json`, signal, METADATA_LIMIT),
  );
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("level" in manifest) ||
    manifest.level !== entry.level ||
    !("version" in manifest) ||
    manifest.version !== entry.version ||
    !("sha256" in manifest) ||
    typeof manifest.sha256 !== "object" ||
    manifest.sha256 === null
  )
    throw new Error("Invalid pack manifest");

  const hashes = manifest.sha256 as Record<string, unknown>;
  const expectedHashes = PACK_TABLES.map((table) => {
    const expected = hashes[table];
    if (typeof expected !== "string" || !/^[a-f\d]{64}$/i.test(expected))
      throw new Error(`Invalid hash: ${table}`);
    return [table, expected.toLowerCase()] as const;
  });
  const loadedTables = await Promise.all(
    expectedHashes.map(async ([table, expected]) => {
      const name = table === "verbPairs" ? "verb-pairs" : table;
      const bytes = await getBytes(
        `${packUrl}/${name}.json`,
        signal,
        TABLE_LIMIT,
      );
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const actual = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      if (actual !== expected) throw new Error(`Hash mismatch: ${table}`);
      return [table, parseJson(bytes)] as const;
    }),
  );
  const tables = Object.fromEntries(loadedTables);
  const result = validatePack({ manifest, ...tables });
  if (!result.ok) throw new Error(`Invalid pack: ${result.error.detail}`);
  return result.value;
}

function compareNumeric(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

export function compareVersions(left: string, right: string): number {
  if (!isVersion(left) || !isVersion(right))
    throw new Error("Invalid semantic version");
  const leftVersion = left.split("+")[0];
  const rightVersion = right.split("+")[0];
  const leftDash = leftVersion.indexOf("-");
  const rightDash = rightVersion.indexOf("-");
  const leftCore = leftDash < 0 ? leftVersion : leftVersion.slice(0, leftDash);
  const rightCore =
    rightDash < 0 ? rightVersion : rightVersion.slice(0, rightDash);
  const leftPre = leftDash < 0 ? undefined : leftVersion.slice(leftDash + 1);
  const rightPre =
    rightDash < 0 ? undefined : rightVersion.slice(rightDash + 1);
  const leftParts = leftCore.split(".");
  const rightParts = rightCore.split(".");
  for (let index = 0; index < 3; index++) {
    const comparison = compareNumeric(leftParts[index], rightParts[index]);
    if (comparison) return comparison;
  }
  if (leftPre === undefined || rightPre === undefined)
    return leftPre === rightPre ? 0 : leftPre === undefined ? 1 : -1;
  const leftIds = leftPre.split(".");
  const rightIds = rightPre.split(".");
  for (
    let index = 0;
    index < Math.min(leftIds.length, rightIds.length);
    index++
  ) {
    const leftIdentifier = leftIds[index];
    const rightIdentifier = rightIds[index];
    const leftNumeric = /^\d+$/.test(leftIdentifier);
    const rightNumeric = /^\d+$/.test(rightIdentifier);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    const comparison = leftNumeric
      ? compareNumeric(leftIdentifier, rightIdentifier)
      : leftIdentifier === rightIdentifier
        ? 0
        : leftIdentifier < rightIdentifier
          ? -1
          : 1;
    if (comparison) return comparison;
  }
  return Math.sign(leftIds.length - rightIds.length);
}
