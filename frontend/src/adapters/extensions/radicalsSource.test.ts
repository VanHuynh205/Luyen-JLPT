import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstalledExtensionMeta } from "../../core/extensions/types";
import type { RadicalsEdrdgPack } from "../../core/kanji/radicalsTypes";

const mockGetMeta = vi.fn();
const mockGetEntryJson = vi.fn();

vi.mock("./index", () => ({
  extensionPackStore: {
    getMeta: (...args: unknown[]) => mockGetMeta(...args),
    getEntryJson: (...args: unknown[]) => mockGetEntryJson(...args),
  },
}));

import {
  filterKanjiByComponents,
  isRadicalsPackInstalled,
  loadRadicalsPack,
  resetRadicalsCache,
} from "./radicalsSource";

function makePack(version = "1.0.0"): RadicalsEdrdgPack {
  return {
    version,
    license: "CC-BY-SA-4.0",
    source: "EDRDG RADKFILE/KRADFILE Part 1",
    attribution: "EDRDG RADKFILE/KRADFILE Part 1 (CC-BY-SA-4.0)",
    components: [
      { symbol: "木", strokes: 4, kanji: ["休", "林", "森", "相", "校"] },
      { symbol: "目", strokes: 5, kanji: ["相", "見", "看", "校"] },
      { symbol: "亻", strokes: 2, kanji: ["休", "体", "何"] },
    ],
  };
}

function makeMeta(
  version = "1.0.0",
  sha256 = "a".repeat(64),
): InstalledExtensionMeta {
  return {
    packId: "radicals-edrdg",
    version,
    sha256,
    sizeBytes: 256,
    installedAt: "2026-12-09T00:00:00.000Z",
    storageBackend: "dexie",
  };
}

describe("radicalsSource", () => {
  beforeEach(() => {
    resetRadicalsCache();
    mockGetMeta.mockReset();
    mockGetEntryJson.mockReset();
  });

  it("reports not installed and returns null when radicals-edrdg is missing", async () => {
    mockGetMeta.mockResolvedValue(null);

    expect(await isRadicalsPackInstalled()).toBe(false);
    expect(await loadRadicalsPack()).toBeNull();
    expect(mockGetMeta).toHaveBeenCalledWith("radicals-edrdg");
    expect(mockGetEntryJson).not.toHaveBeenCalled();
  });

  it("loads, validates, and caches pack by version:sha256", async () => {
    const packV1 = makePack("1.0.0");
    const packV2 = makePack("1.1.0");

    mockGetMeta.mockResolvedValue(makeMeta("1.0.0", "a".repeat(64)));
    mockGetEntryJson.mockResolvedValue(packV1);

    expect(await isRadicalsPackInstalled()).toBe(true);
    const first = await loadRadicalsPack();
    const second = await loadRadicalsPack();

    expect(first).toEqual(packV1);
    expect(second).toEqual(packV1);
    expect(mockGetEntryJson).toHaveBeenCalledTimes(1);
    expect(mockGetEntryJson).toHaveBeenCalledWith(
      "radicals-edrdg",
      "pack.json",
    );

    // Cache invalidates when version:sha256 changes
    mockGetMeta.mockResolvedValue(makeMeta("1.1.0", "b".repeat(64)));
    mockGetEntryJson.mockResolvedValue(packV2);

    const updated = await loadRadicalsPack();
    expect(updated?.version).toBe("1.1.0");
    expect(mockGetEntryJson).toHaveBeenCalledTimes(2);
  });

  it("returns null when stored pack.json fails validation", async () => {
    mockGetMeta.mockResolvedValue(makeMeta());
    mockGetEntryJson.mockResolvedValue({
      ...makePack(),
      license: "MIT",
    });

    expect(await loadRadicalsPack()).toBeNull();
  });

  it("intersects kanji across selected components and returns empty Set on empty or unmatched selection", () => {
    const pack = makePack();

    expect(filterKanjiByComponents(pack, [])).toEqual(new Set());
    expect(filterKanjiByComponents(pack, ["木"])).toEqual(
      new Set(["休", "林", "森", "相", "校"]),
    );
    expect(filterKanjiByComponents(pack, ["木", "目"])).toEqual(
      new Set(["相", "校"]),
    );
    expect(filterKanjiByComponents(pack, ["木", "亻"])).toEqual(
      new Set(["休"]),
    );
    expect(filterKanjiByComponents(pack, ["木", "目", "亻"])).toEqual(
      new Set(),
    );
    expect(filterKanjiByComponents(pack, ["木", "不存在"])).toEqual(new Set());
  });
});
