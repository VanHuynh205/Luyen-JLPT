import type { ContentPack } from "@/core/content/types";
import * as dictionarySearch from "@/core/dictionary/search";
import type {
  ExtensionPackId,
  InstalledExtensionMeta,
} from "@/core/extensions/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const defaultGetMeta = vi.fn();
const defaultGetEntryJson = vi.fn();
const dexieGetMeta = vi.fn();
const dexieGetEntryJson = vi.fn();

vi.mock("./index", () => ({
  extensionPackStore: {
    getMeta: (...args: unknown[]) => defaultGetMeta(...args),
    getEntryJson: (...args: unknown[]) => defaultGetEntryJson(...args),
  },
  createDexieExtensionStore: vi.fn(() => ({
    getMeta: (...args: unknown[]) => dexieGetMeta(...args),
    getEntryJson: (...args: unknown[]) => dexieGetEntryJson(...args),
  })),
}));

import { sharedExtensionCache } from "./extensionCache";
import { enqueuePackMutation } from "./packEvents";

function makeMeta(
  packId: ExtensionPackId,
  version = "1.0.0",
  sha256 = "a".repeat(64),
  storageBackend: "dexie" | "tauri-fs" = "dexie",
): InstalledExtensionMeta {
  return {
    packId,
    version,
    sha256,
    sizeBytes: 1024,
    installedAt: "2026-12-10T00:00:00.000Z",
    storageBackend,
  };
}

function makeDictPack(
  word: string,
  reading: string,
  version = "2.0.0",
  sha256 = "a".repeat(64),
) {
  return {
    id: "dict-javi-core",
    schemaVersion: 2,
    version,
    entryCount: 1,
    sha256,
    auditedAt: "2026-12-10T00:00:00Z",
    qaSummary: {
      totalChecked: 1,
      rejectedCount: 0,
      minnaOverlapCount: 1,
      minnaCrossCheckPassRate: 1,
      minnaCrossCheckStatus: "measured",
    },
    entries: [
      {
        id: `jmd-${word}`,
        word,
        reading,
        readingNorm: reading,
        sensesEn: [
          {
            text: "sample meaning",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: true,
          },
        ],
      },
    ],
  };
}

function makeContentPack(): ContentPack {
  const zeroSha = "b".repeat(64);
  return {
    manifest: {
      level: "n4",
      version: "1.0.0",
      counts: {
        vocabulary: 0,
        kanji: 0,
        compounds: 0,
        grammar: 0,
        comparisons: 0,
        conjugations: 0,
        keigo: 0,
        verbPairs: 0,
        reading: 0,
      },
      sha256: {
        vocabulary: zeroSha,
        kanji: zeroSha,
        compounds: zeroSha,
        grammar: zeroSha,
        comparisons: zeroSha,
        conjugations: zeroSha,
        keigo: zeroSha,
        verbPairs: zeroSha,
        reading: zeroSha,
      },
    },
    vocabulary: [],
    kanji: [],
    compounds: [],
    grammar: [],
    comparisons: [],
    conjugations: [],
    keigo: [],
    verbPairs: [],
    reading: [],
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("sharedExtensionCache", () => {
  beforeEach(() => {
    sharedExtensionCache.clear();
    defaultGetMeta.mockReset();
    defaultGetEntryJson.mockReset();
    dexieGetMeta.mockReset();
    dexieGetEntryJson.mockReset();
  });

  it("deduplicates concurrent dict-javi-core reads to 1 getEntryJson call and serves subsequent calls from cache", async () => {
    const deferredJson = createDeferred<unknown>();
    defaultGetMeta.mockResolvedValue(makeMeta("dict-javi-core", "2.0.0"));
    defaultGetEntryJson.mockImplementation(() => deferredJson.promise);

    const p1 = sharedExtensionCache.getDictEntries();
    const p2 = sharedExtensionCache.getDictEntries();
    const p3 = sharedExtensionCache.getDictEntries();

    deferredJson.resolve(makeDictPack("食べる", "たべる"));
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(r1).toHaveLength(1);
    expect(r1?.[0]?.word).toBe("食べる");
    expect(r2).toBe(r1);
    expect(r3).toBe(r1);
    expect(defaultGetMeta).toHaveBeenCalledTimes(1);
    expect(defaultGetEntryJson).toHaveBeenCalledTimes(1);

    const r4 = await sharedExtensionCache.getDictEntries();
    expect(r4).toBe(r1);
    expect(defaultGetMeta).toHaveBeenCalledTimes(1);
    expect(defaultGetEntryJson).toHaveBeenCalledTimes(1);
  });

  it("isolates dexieOnly: true backend from default backend across dict and unified search index", async () => {
    defaultGetMeta.mockResolvedValue(
      makeMeta("dict-javi-core", "2.0.0", "1".repeat(64), "tauri-fs"),
    );
    defaultGetEntryJson.mockResolvedValue(
      makeDictPack("食べる", "たべる", "2.0.0", "1".repeat(64)),
    );

    dexieGetMeta.mockResolvedValue(
      makeMeta("dict-javi-core", "2.1.0", "2".repeat(64), "dexie"),
    );
    dexieGetEntryJson.mockResolvedValue(
      makeDictPack("飲む", "のむ", "2.1.0", "2".repeat(64)),
    );

    const defaultEntries = await sharedExtensionCache.getDictEntries();
    const dexieEntries = await sharedExtensionCache.getDictEntries({
      dexieOnly: true,
    });

    expect(defaultEntries?.[0]?.word).toBe("食べる");
    expect(dexieEntries?.[0]?.word).toBe("飲む");
    expect(defaultGetEntryJson).toHaveBeenCalledTimes(1);
    expect(dexieGetEntryJson).toHaveBeenCalledTimes(1);

    const pack = makeContentPack();
    const defaultIdx1 = await sharedExtensionCache.getUnifiedSearchIndex(pack);
    const defaultIdx2 = await sharedExtensionCache.getUnifiedSearchIndex(pack);
    const dexieIdx = await sharedExtensionCache.getUnifiedSearchIndex(pack, {
      dexieOnly: true,
    });

    expect(defaultIdx1.hasExtDict).toBe(true);
    expect(defaultIdx2.index).toBe(defaultIdx1.index);
    expect(dexieIdx.hasExtDict).toBe(true);
    expect(dexieIdx.index).not.toBe(defaultIdx1.index);
    expect(defaultIdx1.index.lookupExact("食べる").length).toBeGreaterThan(0);
    expect(dexieIdx.index.lookupExact("飲む").length).toBeGreaterThan(0);
    expect(dexieIdx.index.lookupExact("食べる")).toHaveLength(0);
  });

  it("caches not-installed state so absent packs do not re-hit store until mutated", async () => {
    defaultGetMeta.mockResolvedValue(null);

    const first = await sharedExtensionCache.getDictEntries();
    const second = await sharedExtensionCache.getDictEntries();
    const thirdMeta = await sharedExtensionCache.getMeta("dict-javi-core");

    expect(first).toBeUndefined();
    expect(second).toBeUndefined();
    expect(thirdMeta).toBeNull();
    expect(defaultGetMeta).toHaveBeenCalledTimes(1);
    expect(defaultGetEntryJson).toHaveBeenCalledTimes(0);

    const pack = makeContentPack();
    const idxBefore = await sharedExtensionCache.getUnifiedSearchIndex(pack);
    expect(idxBefore.hasExtDict).toBe(false);
    expect(defaultGetMeta).toHaveBeenCalledTimes(1);

    await enqueuePackMutation("dict-javi-core", "import", async () => {
      defaultGetMeta.mockResolvedValue(makeMeta("dict-javi-core", "2.0.0"));
      defaultGetEntryJson.mockResolvedValue(makeDictPack("行く", "いく"));
    });

    const after = await sharedExtensionCache.getDictEntries();
    expect(after?.[0]?.word).toBe("行く");
    expect(defaultGetMeta).toHaveBeenCalledTimes(2);
    expect(defaultGetEntryJson).toHaveBeenCalledTimes(1);
  });

  it("invalidates cache and discards stale in-flight read results on enqueuePackMutation", async () => {
    const staleDeferred = createDeferred<unknown>();
    defaultGetMeta.mockResolvedValue(
      makeMeta("dict-javi-core", "2.0.0", "1".repeat(64)),
    );
    defaultGetEntryJson.mockImplementationOnce(() => staleDeferred.promise);

    const inFlightRead = sharedExtensionCache.getDictEntries();

    // Let getMeta resolve so getEntryJson is in flight.
    await Promise.resolve();
    await Promise.resolve();

    await enqueuePackMutation("dict-javi-core", "import", async () => {
      defaultGetMeta.mockResolvedValue(
        makeMeta("dict-javi-core", "2.1.0", "2".repeat(64)),
      );
      defaultGetEntryJson.mockResolvedValue(
        makeDictPack("新しい", "あたらしい", "2.1.0", "2".repeat(64)),
      );
    });

    // Resolve the stale pre-mutation read after mutation completed.
    staleDeferred.resolve(
      makeDictPack("古い", "ふるい", "2.0.0", "1".repeat(64)),
    );
    const staleResult = await inFlightRead;
    expect(staleResult).toBeUndefined();

    // Next read must fetch fresh v2.1.0 data rather than stale cached data.
    const freshResult = await sharedExtensionCache.getDictEntries();
    expect(freshResult?.[0]?.word).toBe("新しい");
  });

  it("caches pitch-n4 map with normalized keys and invalidates only pitch-n4 on pitch mutation", async () => {
    defaultGetMeta.mockImplementation(async (packId: ExtensionPackId) => {
      if (packId === "pitch-n4") return makeMeta("pitch-n4", "1.0.0");
      if (packId === "dict-javi-core")
        return makeMeta("dict-javi-core", "2.0.0");
      return null;
    });
    defaultGetEntryJson.mockImplementation(
      async (packId: ExtensionPackId, entryKey: string) => {
        if (packId === "pitch-n4" && entryKey === "pack.json") {
          return {
            "食べる|タベル": [2],
            invalid: "bad",
          };
        }
        if (packId === "dict-javi-core" && entryKey === "pack.json") {
          return makeDictPack("食べる", "たべる");
        }
        return null;
      },
    );

    const [pitch1, pitch2] = await Promise.all([
      sharedExtensionCache.getPitchMap("n4"),
      sharedExtensionCache.getPitchMap("n4"),
    ]);
    await sharedExtensionCache.getDictEntries();

    expect(pitch1).toBe(pitch2);
    expect(pitch1.get("食べる|たべる")).toEqual({
      downsteps: [2],
      source: "kanjium",
      matchType: "exact",
    });
    expect(pitch1.has("invalid")).toBe(false);

    const dictCallsBefore = defaultGetEntryJson.mock.calls.filter(
      (call) => call[0] === "dict-javi-core",
    ).length;
    expect(dictCallsBefore).toBe(1);

    await enqueuePackMutation("pitch-n4", "remove", async () => {
      defaultGetMeta.mockImplementation(async (packId: ExtensionPackId) => {
        if (packId === "dict-javi-core")
          return makeMeta("dict-javi-core", "2.0.0");
        return null;
      });
    });

    const pitchAfter = await sharedExtensionCache.getPitchMap("n4");
    expect(pitchAfter.size).toBe(0);

    // dict-javi-core should remain cached without re-reading store.
    await sharedExtensionCache.getDictEntries();
    const dictCallsAfter = defaultGetEntryJson.mock.calls.filter(
      (call) => call[0] === "dict-javi-core",
    ).length;
    expect(dictCallsAfter).toBe(1);
  });

  it("does not cache not-installed on transient getMeta errors so dict and pitch reads remain retryable (#3)", async () => {
    defaultGetMeta.mockRejectedValueOnce(new Error("IndexedDB busy"));
    await expect(
      sharedExtensionCache.getMeta("dict-javi-core"),
    ).rejects.toThrow("IndexedDB busy");

    defaultGetMeta.mockRejectedValueOnce(new Error("IndexedDB busy"));
    const failedDict = await sharedExtensionCache.getDictEntries();
    expect(failedDict).toBeUndefined();

    defaultGetMeta.mockRejectedValueOnce(new Error("IndexedDB busy"));
    const failedPitch = await sharedExtensionCache.getPitchMap("n4");
    expect(failedPitch.size).toBe(0);

    // Subsequent reads after transient failure recovers must retry and succeed.
    defaultGetMeta.mockImplementation(async (packId: ExtensionPackId) => {
      if (packId === "dict-javi-core")
        return makeMeta("dict-javi-core", "2.0.0");
      if (packId === "pitch-n4") return makeMeta("pitch-n4", "1.0.0");
      return null;
    });
    defaultGetEntryJson.mockImplementation(
      async (packId: ExtensionPackId, entryKey: string) => {
        if (packId === "dict-javi-core" && entryKey === "pack.json") {
          return makeDictPack("食べる", "たべる");
        }
        if (packId === "pitch-n4" && entryKey === "pack.json") {
          return { "食べる|たべる": [2] };
        }
        return null;
      },
    );

    const recoveredDict = await sharedExtensionCache.getDictEntries();
    const recoveredPitch = await sharedExtensionCache.getPitchMap("n4");
    expect(recoveredDict?.[0]?.word).toBe("食べる");
    expect(recoveredPitch.get("食べる|たべる")?.downsteps).toEqual([2]);
  });

  it("aborts getUnifiedSearchIndex before buildUnifiedSearchIndex when a dict mutation invalidates an in-flight read (#6)", async () => {
    const staleDeferred = createDeferred<unknown>();
    const buildSpy = vi.spyOn(dictionarySearch, "buildUnifiedSearchIndex");
    defaultGetMeta.mockResolvedValue(
      makeMeta("dict-javi-core", "2.0.0", "1".repeat(64)),
    );
    defaultGetEntryJson.mockImplementationOnce(() => staleDeferred.promise);

    const pack = makeContentPack();
    const staleIndexPromise = sharedExtensionCache.getUnifiedSearchIndex(pack);

    await Promise.resolve();
    await Promise.resolve();

    await enqueuePackMutation("dict-javi-core", "remove", async () => {
      defaultGetMeta.mockResolvedValue(null);
      defaultGetEntryJson.mockResolvedValue(null);
    });

    staleDeferred.resolve(
      makeDictPack("古い", "ふるい", "2.0.0", "1".repeat(64)),
    );

    await expect(staleIndexPromise).rejects.toThrow(/stale/i);
    expect(buildSpy).toHaveBeenCalledTimes(0);

    const fresh = await sharedExtensionCache.getUnifiedSearchIndex(pack);
    expect(fresh.hasExtDict).toBe(false);
    expect(typeof fresh.revision).toBe("number");
    expect(buildSpy).toHaveBeenCalledTimes(1);
    buildSpy.mockRestore();
  });
});
