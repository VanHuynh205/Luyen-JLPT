import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionPackId,
  InstalledExtensionMeta,
} from "../../core/extensions/types";
import type {
  KanjiVgEntry,
  KanjiVgPack,
  StrokeCoordSpace,
} from "../../core/kanji/kanjivgTypes";
import { MAX_POINTS_PER_STROKE } from "../../core/kanji/strokeMatcher";

const mockGetMeta = vi.fn();
const mockGetEntryJson = vi.fn();

vi.mock("./index", () => ({
  extensionPackStore: {
    getMeta: (...args: unknown[]) => mockGetMeta(...args),
    getEntryJson: (...args: unknown[]) => mockGetEntryJson(...args),
  },
}));

import {
  isKanjiVgInstalled,
  loadKanjiVgEntry,
  loadKanjiVgPackMap,
  loadStrokeIndex,
  resetKanjiVgCache,
} from "./kanjivgSource";
import { enqueuePackMutation } from "./packEvents";

function makeEntry(kanji: string, strokeD: string): KanjiVgEntry {
  const cp = kanji.codePointAt(0)!.toString(16).padStart(5, "0");
  return {
    kanji,
    codepoint: cp,
    strokeCount: 1,
    strokes: [{ order: 1, d: strokeD }],
    radicals: [{ element: kanji, children: [] }],
  };
}

function makePack(
  entriesList: KanjiVgEntry[],
  vectorSeed: number,
  coordSpace: StrokeCoordSpace | undefined = "bbox-100",
): KanjiVgPack {
  const entries: Record<string, KanjiVgEntry> = {};
  const strokeIndex = entriesList.map((entry) => {
    entries[entry.kanji] = entry;
    return {
      kanji: entry.kanji,
      strokeCount: entry.strokeCount,
      vectors: [
        Array.from({ length: 16 }, (_, idx) => [
          vectorSeed + idx,
          vectorSeed + idx,
        ]),
      ],
    };
  });
  return {
    version: "1.0.0",
    license: "CC-BY-SA-3.0",
    attribution: "KanjiVG by Ulrich Apel (CC-BY-SA-3.0)",
    ...(coordSpace !== undefined ? { coordSpace } : {}),
    entries,
    strokeIndex,
  };
}

function makeMeta(packId: ExtensionPackId): InstalledExtensionMeta {
  return {
    packId,
    version: "1.0.0",
    sha256: `sha-${packId}`,
    sizeBytes: 128,
    installedAt: "2026-12-08T00:00:00.000Z",
    storageBackend: "dexie",
  };
}

describe("kanjivgSource load priority (kanjivg-n4 -> kanjivg-n3 -> kanjivg-joyo)", () => {
  beforeEach(() => {
    resetKanjiVgCache();
    mockGetMeta.mockReset();
    mockGetEntryJson.mockReset();
  });

  it("loads kanjivg-n3 when only kanjivg-n3 is installed", async () => {
    const n3Pack = makePack([makeEntry("議", "M10,10 L90,90")], 30);
    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n3" ? makeMeta("kanjivg-n3") : null,
    );
    mockGetEntryJson.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n3" ? n3Pack : null,
    );

    expect(await isKanjiVgInstalled()).toBe(true);
    const entry = await loadKanjiVgEntry("議");
    expect(entry?.strokes[0]?.d).toBe("M10,10 L90,90");
  });

  it("resolves priority kanjivg-n4 > kanjivg-n3 > kanjivg-joyo across loadKanjiVgEntry, loadKanjiVgPackMap, and loadStrokeIndex", async () => {
    const n4Pack = makePack([makeEntry("食", "M1,1 L10,10")], 10);
    const n3Pack = makePack(
      [makeEntry("食", "M2,2 L20,20"), makeEntry("議", "M3,3 L30,30")],
      20,
    );
    const joyoPack = makePack(
      [
        makeEntry("食", "M4,4 L40,40"),
        makeEntry("議", "M5,5 L50,50"),
        makeEntry("鬱", "M6,6 L60,60"),
      ],
      30,
    );

    const packs: Partial<Record<ExtensionPackId, KanjiVgPack>> = {
      "kanjivg-n4": n4Pack,
      "kanjivg-n3": n3Pack,
      "kanjivg-joyo": joyoPack,
    };

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packs[packId] ? makeMeta(packId) : null,
    );
    mockGetEntryJson.mockImplementation(
      async (packId: ExtensionPackId) => packs[packId] ?? null,
    );

    // loadKanjiVgEntry: n4 wins over n3/joyo, n3 wins over joyo, joyo fills remaining
    expect((await loadKanjiVgEntry("食"))?.strokes[0]?.d).toBe("M1,1 L10,10");
    expect((await loadKanjiVgEntry("議"))?.strokes[0]?.d).toBe("M3,3 L30,30");
    expect((await loadKanjiVgEntry("鬱"))?.strokes[0]?.d).toBe("M6,6 L60,60");

    // loadKanjiVgPackMap: same priority order
    const packMap = await loadKanjiVgPackMap();
    expect(packMap.size).toBe(3);
    expect(packMap.get("食")?.strokes[0]?.d).toBe("M1,1 L10,10");
    expect(packMap.get("議")?.strokes[0]?.d).toBe("M3,3 L30,30");
    expect(packMap.get("鬱")?.strokes[0]?.d).toBe("M6,6 L60,60");

    // loadStrokeIndex: same priority order
    const strokeIndex = await loadStrokeIndex();
    expect(strokeIndex).not.toBeNull();
    const byKanji = new Map(strokeIndex!.map((item) => [item.kanji, item]));
    expect(byKanji.get("食")?.vectors[0]?.[0]).toEqual([10, 10]);
    expect(byKanji.get("議")?.vectors[0]?.[0]).toEqual([20, 20]);
    expect(byKanji.get("鬱")?.vectors[0]?.[0]).toEqual([30, 30]);
  });
});

describe("kanjivgSource strokeIndex validation & legacy bbox-100 normalization (TK-16)", () => {
  beforeEach(() => {
    resetKanjiVgCache();
    mockGetMeta.mockReset();
    mockGetEntryJson.mockReset();
  });

  it("rejects malformed strokeIndex vectors before normalization", async () => {
    const tooManyPoints = Array.from(
      { length: MAX_POINTS_PER_STROKE + 1 },
      () => [10, 10],
    );
    const legacyPack = {
      version: "1.0.0",
      license: "CC-BY-SA-3.0" as const,
      attribution: "KanjiVG by Ulrich Apel (CC-BY-SA-3.0)",
      entries: { 一: makeEntry("一", "M10,50 L90,50") },
      strokeIndex: [
        // Valid 1-stroke entry
        {
          kanji: "一",
          strokeCount: 1,
          vectors: [
            [
              [20, 50],
              [60, 50],
            ],
          ],
        },
        // Empty vectors array
        { kanji: "空", strokeCount: 1, vectors: [] },
        // Empty stroke inside vectors
        { kanji: "無", strokeCount: 1, vectors: [[]] },
        // Non-finite coordinate
        {
          kanji: "非",
          strokeCount: 1,
          vectors: [
            [
              [Number.NaN, 50],
              [60, 50],
            ],
          ],
        },
        // Malformed point tuple (length 1)
        { kanji: "短", strokeCount: 1, vectors: [[[10]]] },
        // Too many points in a stroke
        { kanji: "長", strokeCount: 1, vectors: [tooManyPoints] },
        // Mismatched vectors.length !== strokeCount
        {
          kanji: "違",
          strokeCount: 2,
          vectors: [
            [
              [20, 50],
              [60, 50],
            ],
          ],
        },
        // Single-point legacy stroke (< 2 points)
        { kanji: "点", strokeCount: 1, vectors: [[[50, 50]]] },
      ],
    };

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n4" ? makeMeta("kanjivg-n4") : null,
    );
    mockGetEntryJson.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n4" ? legacyPack : null,
    );

    const strokeIndex = await loadStrokeIndex();
    expect(strokeIndex).not.toBeNull();
    expect(strokeIndex!.map((e) => e.kanji)).toEqual(["一"]);
  });

  it("rejects vectors.length !== strokeCount and truncated 1-point vectors in bbox-100 packs (F-13)", async () => {
    const valid16 = Array.from({ length: 16 }, (_, i) => [
      Math.round((i / 15) * 100),
      50,
    ]);
    const bboxPack = {
      version: "1.0.0",
      license: "CC-BY-SA-3.0" as const,
      attribution: "KanjiVG by Ulrich Apel (CC-BY-SA-3.0)",
      coordSpace: "bbox-100" as const,
      entries: { 一: makeEntry("一", "M10,50 L90,50") },
      strokeIndex: [
        // Valid 1-stroke bbox-100 entry (16 integer points in [0, 100])
        { kanji: "一", strokeCount: 1, vectors: [valid16] },
        // Truncated 1-point vector
        { kanji: "点", strokeCount: 1, vectors: [[[0, 50]]] },
        // Wrong sample count (2 points instead of 16)
        {
          kanji: "二",
          strokeCount: 1,
          vectors: [
            [
              [0, 50],
              [100, 50],
            ],
          ],
        },
        // Mismatched vectors.length !== strokeCount
        { kanji: "違", strokeCount: 2, vectors: [valid16] },
        // Non-integer or out-of-range coordinate in bbox-100
        {
          kanji: "外",
          strokeCount: 1,
          vectors: [
            Array.from({ length: 16 }, (_, i) => [i === 0 ? 101 : i * 6, 50]),
          ],
        },
      ],
    };

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n4" ? makeMeta("kanjivg-n4") : null,
    );
    mockGetEntryJson.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n4" ? bboxPack : null,
    );

    const strokeIndex = await loadStrokeIndex();
    expect(strokeIndex).not.toBeNull();
    expect(strokeIndex!.map((e) => e.kanji)).toEqual(["一"]);
  });

  it("normalizes legacy packs (missing coordSpace or viewbox-109) once into bbox-100 on cache load", async () => {
    const legacyNoCoordSpace: KanjiVgPack = {
      version: "1.0.0",
      license: "CC-BY-SA-3.0",
      attribution: "KanjiVG by Ulrich Apel (CC-BY-SA-3.0)",
      entries: { 口: makeEntry("口", "M20,30 L60,70") },
      strokeIndex: [
        {
          kanji: "口",
          strokeCount: 2,
          vectors: [
            [
              [20, 30],
              [20, 70],
            ],
            [
              [20, 30],
              [60, 30],
            ],
          ],
        },
      ],
    };

    const legacyViewbox109: KanjiVgPack = {
      version: "1.0.0",
      license: "CC-BY-SA-3.0",
      attribution: "KanjiVG by Ulrich Apel (CC-BY-SA-3.0)",
      coordSpace: "viewbox-109",
      entries: { 一: makeEntry("一", "M20,50 L60,50") },
      strokeIndex: [
        {
          kanji: "一",
          strokeCount: 1,
          vectors: [
            [
              [20, 50],
              [60, 50],
            ],
          ],
        },
      ],
    };

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) => {
      if (packId === "kanjivg-n4" || packId === "kanjivg-n3") {
        return makeMeta(packId);
      }
      return null;
    });
    mockGetEntryJson.mockImplementation(async (packId: ExtensionPackId) => {
      if (packId === "kanjivg-n4") return legacyNoCoordSpace;
      if (packId === "kanjivg-n3") return legacyViewbox109;
      return null;
    });

    const firstLoad = await loadStrokeIndex();
    expect(firstLoad).not.toBeNull();
    const byKanji = new Map(firstLoad!.map((e) => [e.kanji, e]));

    const kuchi = byKanji.get("口")!;
    expect(kuchi.vectors[0]![0]).toEqual([0, 0]);
    expect(kuchi.vectors[0]![15]).toEqual([0, 100]);
    expect(kuchi.vectors[1]![0]).toEqual([0, 0]);
    expect(kuchi.vectors[1]![15]).toEqual([100, 0]);

    const ichi = byKanji.get("一")!;
    expect(ichi.vectors[0]![0]).toEqual([0, 50]);
    expect(ichi.vectors[0]![15]).toEqual([100, 50]);

    // Second call uses packCache without re-reading JSON
    const callsBefore = mockGetEntryJson.mock.calls.length;
    const secondLoad = await loadStrokeIndex();
    expect(mockGetEntryJson.mock.calls.length).toBe(callsBefore);
    expect(secondLoad).toEqual(firstLoad);
  });

  it("does not abort an in-flight KanjiVG read when unrelated pitch or dict packs mutate (#4)", async () => {
    let resolveJson!: (value: KanjiVgPack) => void;
    const deferredJson = new Promise<KanjiVgPack>((resolve) => {
      resolveJson = resolve;
    });
    const n3Pack = makePack([makeEntry("議", "M10,10 L90,90")], 30);

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n3" ? makeMeta("kanjivg-n3") : null,
    );
    mockGetEntryJson.mockImplementation((packId: ExtensionPackId) => {
      if (packId === "kanjivg-n3") return deferredJson;
      return Promise.resolve(null);
    });

    const pendingEntry = loadKanjiVgEntry("議");

    // Let getMeta resolve so getEntryJson is in flight.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Mutate unrelated packs while KanjiVG read is in flight.
    await enqueuePackMutation("pitch-n4", "download", async () => {});
    await enqueuePackMutation("dict-javi-core", "import", async () => {});

    resolveJson(n3Pack);
    const entry = await pendingEntry;
    expect(entry?.kanji).toBe("議");
    expect(entry?.strokes[0]?.d).toBe("M10,10 L90,90");
  });

  it("does not abort an in-flight kanjivg-n4 read when kanjivg-n3 is installed/invalidated (#4b)", async () => {
    let resolveN4Json!: (value: KanjiVgPack) => void;
    const deferredN4Json = new Promise<KanjiVgPack>((resolve) => {
      resolveN4Json = resolve;
    });
    const n4Pack = makePack([makeEntry("食", "M1,1 L10,10")], 10);

    mockGetMeta.mockImplementation(async (packId: ExtensionPackId) =>
      packId === "kanjivg-n4" ? makeMeta("kanjivg-n4") : null,
    );
    mockGetEntryJson.mockImplementation((packId: ExtensionPackId) => {
      if (packId === "kanjivg-n4") return deferredN4Json;
      return Promise.resolve(null);
    });

    const pendingEntry = loadKanjiVgEntry("食");

    // Let getMeta("kanjivg-n4") resolve so getEntryJson("kanjivg-n4", "pack.json") is in flight.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Install/invalidate kanjivg-n3 while kanjivg-n4 read is still in flight.
    await enqueuePackMutation("kanjivg-n3", "download", async () => {});

    resolveN4Json(n4Pack);
    const entry = await pendingEntry;
    expect(entry?.kanji).toBe("食");
    expect(entry?.strokes[0]?.d).toBe("M1,1 L10,10");
  });
});
