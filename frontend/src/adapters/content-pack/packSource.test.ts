import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMock = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: tauriMock.isTauri,
}));
import { miniPack } from "../../core/content/__fixtures__/mini-pack";
import {
  type ContentPack,
  type Level,
  PACK_TABLES,
  type PackProfile,
} from "../../core/content/types";
import type { ProgressRow } from "../../core/progress";
import type { SrsCardRecord, SrsReviewRecord } from "../../core/srs/types";
import { db } from "../local-store/db";
import {
  DEFAULT_NATIVE_CONTENT_ORIGIN,
  isBundledPackSource,
  normalizeOriginBaseUrl,
  resolveNativeContentPackBaseUrl,
} from "./nativeOrigin";
import {
  clearVerifiedPackCache,
  effectiveExpectedProfile,
  expectedBuildProfile,
  listAvailableLevelMeta,
  listAvailableLevels,
  loadPack,
} from "./packSource";
import { clearReadIndexCache } from "./packTransport";

function fixture(
  version: string,
  options?: {
    level?: Level;
    profile?: PackProfile;
    vocabId?: string;
    vocabMeaning?: string;
  },
): ContentPack {
  const pack: ContentPack = structuredClone(miniPack);
  pack.manifest.level = options?.level ?? "n4";
  pack.manifest.version = version;
  if (options?.profile) pack.manifest.profile = options.profile;
  if (options?.vocabId) pack.vocabulary[0].id = options.vocabId;
  if (options?.vocabMeaning) pack.vocabulary[0].meaning = options.vocabMeaning;
  for (const table of PACK_TABLES) {
    pack.manifest.sha256[table] = createHash("sha256")
      .update(JSON.stringify(pack[table]))
      .digest("hex");
  }
  return pack;
}

function servePack(
  base: string,
  pack: ContentPack,
  indexVersion = pack.manifest.version,
  options?: { indexProfile?: PackProfile | null; indexLevel?: Level },
) {
  const level = options?.indexLevel ?? pack.manifest.level;
  const path = `${level}/${indexVersion}`;
  const profile =
    options?.indexProfile === null
      ? undefined
      : (options?.indexProfile ?? pack.manifest.profile);
  const entry = {
    level,
    version: indexVersion,
    path,
    ...(profile ? { profile } : {}),
  };
  const responses = new Map<string, string>([
    [
      `${base}/index.json`,
      JSON.stringify({
        ...(profile ? { profile } : {}),
        levels: [entry],
      }),
    ],
    [`${base}/${path}/manifest.json`, JSON.stringify(pack.manifest)],
  ]);
  for (const table of PACK_TABLES) {
    const file = table === "verbPairs" ? "verb-pairs" : table;
    responses.set(`${base}/${path}/${file}.json`, JSON.stringify(pack[table]));
  }
  return responses;
}

function mockFetch(responses: Map<string, string>, htmlIndex?: string) {
  clearReadIndexCache();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === htmlIndex)
        return new Response("<html>Not Found</html>", { status: 404 });
      const body = responses.get(url);
      if (body === undefined) throw new TypeError(`Offline: ${url}`);
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

async function cache(
  pack: ContentPack,
  version = pack.manifest.version,
  level: Level = pack.manifest.level,
) {
  const checksum = createHash("sha256")
    .update(JSON.stringify(pack))
    .digest("hex");
  await db.packs.put({ level, version, pack, checksum });
}

beforeEach(async () => {
  clearReadIndexCache();
  clearVerifiedPackCache();
  tauriMock.isTauri.mockReturnValue(false);
  vi.stubGlobal("navigator", { onLine: true });
  await db.packs.clear();
  await db.examPacks.clear();
  await db.examAttempts.clear();
  await db.activeExamDrafts.clear();
  await db.settings.clear();
  await db.progress.clear();
  await db.srsCards.clear();
  await db.srsReviews.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("content pack source", () => {
  it("uses the configured index URL; online levels come from the current release", async () => {
    const remote = "https://example.test/releases";
    const indexUrl = `${remote}/index.json`;
    vi.stubEnv("VITE_CONTENT_INDEX_URL", indexUrl);
    const pack = fixture("1.0.0");
    const responses = servePack(remote, pack);
    const index = {
      levels: [
        { level: "n4", version: "1.0.0", path: "n4/1.0.0" },
        { level: "n3", version: "1.0.1", path: "n3/1.0.1" },
      ],
    };
    responses.set(indexUrl, JSON.stringify(index));
    mockFetch(responses);
    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
    expect(await loadPack("n4")).toEqual({ ok: true, value: pack });
    responses.set(indexUrl, JSON.stringify({ levels: [index.levels[0]] }));
    clearReadIndexCache();
    expect(await listAvailableLevels()).toEqual(["n4"]);
  });

  it("lists valid cached levels offline but omits a level whose only pack is corrupt", async () => {
    const good = fixture("1.0.0");
    good.manifest.level = "n3";
    const checksum = createHash("sha256")
      .update(JSON.stringify(good))
      .digest("hex");
    await db.packs.put({ level: "n3", version: "1.0.0", pack: good, checksum });
    const broken = fixture("1.0.0");
    broken.manifest.counts.grammar += 1;
    await cache(broken);
    mockFetch(new Map());
    expect(await listAvailableLevels("/packs")).toEqual(["n3"]);
  });

  it("does not download an older release when the latest valid cached version is newer", async () => {
    const stable = fixture("1.10.0");
    await cache(stable);
    await cache(fixture("1.9.0"));
    mockFetch(servePack("/packs", fixture("1.10.0-rc.2")));
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: stable });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("returns an error result if neither source nor cache has the requested level", async () => {
    mockFetch(servePack("/packs", fixture("1.0.0")));
    expect((await loadPack("n3", "https://example.test/packs")).ok).toBe(false);
    expect(await db.packs.count()).toBe(0);
  });

  it("uses the bundled pack when the cached pack is incomplete and the remote is offline", async () => {
    const { kanji: _kanji, ...incomplete } = fixture("1.0.0");
    await cache(incomplete as ContentPack);
    const bundled = fixture("1.0.0");
    mockFetch(servePack("/packs", bundled));

    expect(await loadPack("n4", "https://example.test/packs")).toEqual({
      ok: true,
      value: bundled,
    });
  });

  it("uses the cache when the remote index returns an HTML 404", async () => {
    const old = fixture("1.0.0");
    await cache(old);
    mockFetch(new Map(), "https://example.test/packs/index.json");

    expect(
      await loadPack("n4", "https://example.test/packs/index.json"),
    ).toEqual({ ok: true, value: old });
  });

  it("downloads, verifies and stores a newer version", async () => {
    await cache(fixture("1.0.0"));
    const newer = fixture("1.1.0");
    mockFetch(servePack("/packs", newer));

    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: newer });
    expect(await db.packs.get(["n4", "1.1.0"])).toEqual({
      level: "n4",
      version: "1.1.0",
      pack: newer,
      checksum: createHash("sha256")
        .update(JSON.stringify(newer))
        .digest("hex"),
    });
  });

  it("keeps the old pack when a downloaded table fails its SHA-256 check", async () => {
    const old = fixture("1.0.0");
    await cache(old);
    const newer = fixture("1.1.0");
    newer.manifest.sha256.kanji = "0".repeat(64);
    mockFetch(servePack("/packs", newer));

    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
    expect(await db.packs.get(["n4", "1.1.0"])).toBeUndefined();
  });

  it("lists N4 when offline with an empty cache", async () => {
    mockFetch(new Map());
    expect(await listAvailableLevels("/packs")).toEqual(["n4"]);
  });

  it("finds an older valid cache entry when a newer entry is corrupt and offline", async () => {
    const old = fixture("1.0.0");
    await cache(old);
    const { kanji: _kanji, ...incomplete } = fixture("1.1.0");
    await cache(incomplete as ContentPack);
    mockFetch(new Map());

    expect(await loadPack("n4", "https://example.test/packs")).toEqual({
      ok: true,
      value: old,
    });
  });
  it("rejects a valid-shaped translation changed after installation and falls back offline", async () => {
    const old = fixture("1.0.0");
    const newer = fixture("1.1.0");
    mockFetch(servePack("/packs", old));
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
    mockFetch(servePack("/packs", newer));
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: newer });

    const row = await db.packs.get(["n4", "1.1.0"]);
    if (!row) throw new Error("Pack was not installed");
    row.pack.vocabulary[0].meaning = "bản dịch bị sửa";
    await db.packs.update(["n4", "1.1.0"], { pack: row.pack });
    expect((await db.packs.get(["n4", "1.1.0"]))?.checksum).toBe(row.checksum);

    mockFetch(new Map());
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
    await db.packs.delete(["n4", "1.0.0"]);
    expect((await loadPack("n4", "/packs")).ok).toBe(false);
  });
  it("rejects a legacy cache record without a checksum", async () => {
    const pack = fixture("1.0.0");
    await cache(pack);
    await db.packs.update(["n4", "1.0.0"], { checksum: undefined });
    mockFetch(new Map());
    expect((await loadPack("n4", "/packs")).ok).toBe(false);
  });

  it("skips a cached pack with a cyclic extra property and finds an older pack", async () => {
    const old = fixture("1.0.0");
    const newer = fixture("1.1.0");
    mockFetch(servePack("/packs", old));
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
    mockFetch(servePack("/packs", newer));
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: newer });

    const row = await db.packs.get(["n4", "1.1.0"]);
    if (!row) throw new Error("Pack was not installed");
    const cyclic = Object.assign(row.pack, {
      extra: {} as Record<string, unknown>,
    });
    cyclic.extra.self = cyclic.extra;
    await db.packs.update(["n4", "1.1.0"], { pack: cyclic });
    mockFetch(new Map());
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
  });
  it("rejects invalid cached data even when its checksum matches", async () => {
    const pack = fixture("1.0.0");
    pack.manifest.counts.grammar += 1;
    await cache(pack);
    mockFetch(new Map());
    expect((await loadPack("n4", "/packs")).ok).toBe(false);
  });
  it("caches parsed data from tables with valid noncompact JSON", async () => {
    const pack = fixture("1.0.0");
    const responses = servePack("/packs", pack);
    for (const table of PACK_TABLES) {
      const body = JSON.stringify(pack[table], null, 2);
      pack.manifest.sha256[table] = createHash("sha256")
        .update(body)
        .digest("hex");
      const file = table === "verbPairs" ? "verb-pairs" : table;
      responses.set(`/packs/n4/1.0.0/${file}.json`, body);
    }
    responses.set(
      "/packs/n4/1.0.0/manifest.json",
      JSON.stringify(pack.manifest),
    );
    mockFetch(responses);
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
    mockFetch(new Map());
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
  });

  it.each([
    { level: "n3" as const, version: "1.1.0" },
    { level: "n4" as const, version: "1.2.0" },
  ])(
    "ignores a cache entry whose manifest identity disagrees with its key: $level $version",
    async (identity) => {
      const old = fixture("1.0.0");
      await cache(old);
      const wrong = fixture(identity.version);
      wrong.manifest.level = identity.level;
      await cache(wrong, "1.1.0", "n4");
      mockFetch(new Map());

      expect(await loadPack("n4", "https://example.test/packs")).toEqual({
        ok: true,
        value: old,
      });
    },
  );

  it.each([
    { level: "n3" as const, version: "1.1.0" },
    { level: "n4" as const, version: "1.2.0" },
  ])(
    "rejects a downloaded manifest with the wrong identity: $level $version",
    async (identity) => {
      const old = fixture("1.0.0");
      await cache(old);
      const wrong = fixture(identity.version);
      wrong.manifest.level = identity.level;
      mockFetch(servePack("/packs", wrong, "1.1.0", { indexLevel: "n4" }));

      expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: old });
      expect(await db.packs.get(["n4", "1.1.0"])).toBeUndefined();
    },
  );

  it("returns verified learning data even when saving the downloaded pack fails", async () => {
    const pack = fixture("1.1.0");
    mockFetch(servePack("/packs", pack));
    const failWrite = () => {
      throw new Error("storage unavailable");
    };
    db.packs.hook("creating", failWrite);
    try {
      expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
      expect(await db.packs.get(["n4", "1.1.0"])).toBeUndefined();
    } finally {
      db.packs.hook("creating").unsubscribe(failWrite);
    }
  });

  it("returns the verified downloaded pack when computing its cache checksum fails", async () => {
    const pack = fixture("1.1.0");
    mockFetch(servePack("/packs", pack));
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let calls = 0;
    vi.spyOn(crypto.subtle, "digest").mockImplementation((algorithm, data) => {
      if (++calls > PACK_TABLES.length)
        return Promise.reject(new Error("digest unavailable"));
      return digest(algorithm, data);
    });
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
    expect(await db.packs.get(["n4", "1.1.0"])).toBeUndefined();
  });

  it("replaces a newer personal-study n3 1.0.1 cache when switching to public-open 1.0.0 and preserves progress and SRS", async () => {
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
      vocabId: "n3-personal-001",
      vocabMeaning: "nghĩa cá nhân",
    });
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "xem (cá nhân)",
    });
    await cache(personalN3);
    await cache(personalN4);

    const progressRow: ProgressRow = {
      owner: "user-1",
      level: "n3",
      kind: "card_status",
      id: "n3-personal-001",
      known: true,
      updatedAt: "2026-12-08T10:00:00.000Z",
    };
    const srsCard: SrsCardRecord = {
      owner: "user-1",
      level: "n3",
      cardType: "vocab",
      itemId: "n3-personal-001",
      state: 2,
      stability: 4.5,
      difficulty: 5.1,
      reps: 3,
      lapses: 0,
      dueAt: "2026-12-12T10:00:00.000Z",
      lastReviewAt: "2026-12-08T10:00:00.000Z",
      updatedAt: "2026-12-08T10:00:00.000Z",
    };
    const srsReview: SrsReviewRecord = {
      id: "rev-1",
      owner: "user-1",
      level: "n3",
      cardType: "vocab",
      itemId: "n3-personal-001",
      rating: 3,
      stateBefore: 1,
      stateAfter: 2,
      stabilityAfter: 4.5,
      difficultyAfter: 5.1,
      durationMs: 1400,
      reviewedAt: "2026-12-08T10:00:00.000Z",
    };
    await db.progress.put(progressRow);
    await db.srsCards.put(srsCard);
    await db.srsReviews.put(srsReview);

    const publicN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-vocab-001",
      vocabMeaning: "nghĩa mở công khai",
    });
    mockFetch(servePack("/packs", publicN3));

    expect(await loadPack("n3", "/packs")).toEqual({
      ok: true,
      value: publicN3,
    });
    expect(await db.packs.get(["n3", "1.0.1"])).toBeUndefined();
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
    expect((await db.packs.get(["n3", "1.0.0"]))?.pack.manifest.profile).toBe(
      "public-open",
    );

    mockFetch(new Map());
    expect(await loadPack("n3", "/packs")).toEqual({
      ok: true,
      value: publicN3,
    });

    expect(await db.progress.toArray()).toEqual([progressRow]);
    expect(await db.srsCards.toArray()).toEqual([srsCard]);
    expect(await db.srsReviews.toArray()).toEqual([srsReview]);
  });

  it("replaces a legacy unprofiled cache of the same version when switching to public-open", async () => {
    const legacyN4 = fixture("1.0.0", {
      level: "n4",
      vocabId: "v001",
      vocabMeaning: "bản cũ không có profile",
    });
    await cache(legacyN4);

    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-vocab-001",
      vocabMeaning: "bản mẫu công khai",
    });
    mockFetch(servePack("/packs", publicN4));

    expect(await loadPack("n4", "/packs")).toEqual({
      ok: true,
      value: publicN4,
    });
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack).toEqual(publicN4);
  });

  it("never falls back to stale personal-study cache when public-open download fails", async () => {
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
      vocabId: "n3-personal-001",
    });
    await cache(personalN3);

    const brokenPublicN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-vocab-001",
    });
    brokenPublicN3.manifest.sha256.vocabulary = "0".repeat(64);
    mockFetch(servePack("/packs", brokenPublicN3));

    const result = await loadPack("n3", "/packs");
    expect(result.ok).toBe(false);
    expect(await db.packs.get(["n3", "1.0.1"])).toBeUndefined();
  });

  it("reuses cached pack without downloading when profile matches and cached version is newer", async () => {
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
    });
    await cache(personalN3);

    const olderPersonalN3 = fixture("1.0.0", {
      level: "n3",
      profile: "personal-study",
    });
    mockFetch(servePack("/packs", olderPersonalN3));

    expect(await loadPack("n3", "/packs")).toEqual({
      ok: true,
      value: personalN3,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("purges mismatched cached profiles when listing available levels online without touching progress", async () => {
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
    });
    await cache(personalN3);

    const progressRow: ProgressRow = {
      owner: "user-1",
      level: "n3",
      kind: "card_status",
      id: "n3-personal-001",
      known: true,
      updatedAt: "2026-12-08T10:00:00.000Z",
    };
    await db.progress.put(progressRow);

    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-vocab-001",
    });
    mockFetch(servePack("/packs", publicN4));

    expect(await listAvailableLevels("/packs")).toEqual(["n4"]);
    expect(await db.packs.get(["n3", "1.0.1"])).toBeUndefined();
    expect(await db.progress.toArray()).toEqual([progressRow]);
  });

  it("rejects a downloaded pack whose manifest profile disagrees with the index profile", async () => {
    const smuggledPersonal = fixture("1.0.0", {
      level: "n3",
      profile: "personal-study",
      vocabId: "n3-personal-001",
    });
    mockFetch(
      servePack("/packs", smuggledPersonal, "1.0.0", {
        indexProfile: "public-open",
      }),
    );

    const result = await loadPack("n3", "/packs");
    expect(result.ok).toBe(false);
    expect(await db.packs.get(["n3", "1.0.0"])).toBeUndefined();
  });

  it("validates VITE_PACK_PROFILE via expectedBuildProfile", () => {
    expect(expectedBuildProfile()).toBeUndefined();
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    expect(expectedBuildProfile()).toBe("public-open");
    vi.stubEnv("VITE_PACK_PROFILE", "personal-study");
    expect(expectedBuildProfile()).toBe("personal-study");
    vi.stubEnv("VITE_PACK_PROFILE", "bogus");
    expect(() => expectedBuildProfile()).toThrow("Invalid VITE_PACK_PROFILE");
  });

  it("rejects stale personal cache on 503/offline when built as public-open and purges exam caches", async () => {
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
      vocabId: "n3-personal-001",
    });
    await cache(personalN3);
    await db.settings.put({
      key: "examIndex:n4",
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    await db.examPacks.put({
      level: "n4",
      id: "n4-2024-12",
      sha256: "a".repeat(64),
      exam: {
        id: "n4-2024-12",
        level: "n4",
        year: 2024,
        month: 12,
        code: "2024-12",
        title: "Personal Exam",
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        sections: [],
      },
    });
    await db.examAttempts.put({
      id: "att-1",
      owner: "user-1",
      level: "n4",
      examId: "n4-2024-12",
      status: "completed",
      attemptNumber: 1,
      startedAt: "2026-12-08T10:00:00.000Z",
      completedAt: "2026-12-08T10:30:00.000Z",
      updatedAt: "2026-12-08T10:30:00.000Z",
      totalScore: 10,
      totalQuestions: 10,
      sections: [],
      answers: {},
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 })),
    );

    expect((await loadPack("n3", "/packs")).ok).toBe(false);
    expect(await db.packs.get(["n3", "1.0.1"])).toBeUndefined();
    expect(await db.examPacks.count()).toBe(0);
    expect(await db.settings.get("examIndex:n4")).toBeUndefined();
    expect(await db.examAttempts.count()).toBe(1);
  });

  it("rejects unprofiled or mismatched remote indexes when VITE_PACK_PROFILE is public-open", async () => {
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const unprofiled = fixture("1.0.0", { level: "n4" });
    mockFetch(servePack("/packs", unprofiled, "1.0.0", { indexProfile: null }));
    expect((await loadPack("n4", "/packs")).ok).toBe(false);
    expect(await db.packs.count()).toBe(0);

    const personal = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
    });
    mockFetch(servePack("/packs", personal));
    expect((await loadPack("n4", "/packs")).ok).toBe(false);
    expect(await db.packs.count()).toBe(0);

    // No root profile + profiled N4 sibling + unprofiled N3 entry must be rejected
    const unprofiledN3 = fixture("1.0.0", { level: "n3" });
    const partialResponses = servePack("/packs", unprofiledN3, "1.0.0", {
      indexProfile: null,
    });
    partialResponses.set(
      "/packs/index.json",
      JSON.stringify({
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "public-open",
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
          },
        ],
      }),
    );
    mockFetch(partialResponses);
    expect((await loadPack("n3", "/packs")).ok).toBe(false);
    expect(await listAvailableLevels("/packs")).toEqual(["n4"]);
    expect(await db.packs.count()).toBe(0);
  });

  it("isolates listAvailableLevels and hits matching public-open cache offline when VITE_PACK_PROFILE is public-open", async () => {
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
    });
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-vocab-01",
    });
    await cache(personalN3);
    await cache(publicN4);

    // Online personal-study index must be rejected -> falls back to matching public-open cache only
    mockFetch(servePack("/packs", personalN3));
    expect(await listAvailableLevels("/packs")).toEqual(["n4"]);
    expect(await db.packs.get(["n3", "1.0.1"])).toBeUndefined();

    // Offline matching public-open cache still loads cleanly
    mockFetch(new Map());
    expect(await loadPack("n4", "/packs")).toEqual({
      ok: true,
      value: publicN4,
    });
    expect(await listAvailableLevels("/packs")).toEqual(["n4"]);
  });

  it("normalizes and resolves native content pack base URLs strictly", () => {
    expect(
      normalizeOriginBaseUrl(
        "https://luyen-jlpt.vanhuynh20050808.workers.dev/",
      ),
    ).toBe(DEFAULT_NATIVE_CONTENT_ORIGIN);
    expect(normalizeOriginBaseUrl("http://localhost:8787")).toBeNull();
    expect(normalizeOriginBaseUrl("http://localhost:8787/", true)).toBe(
      "http://localhost:8787",
    );
    expect(normalizeOriginBaseUrl("http://127.0.0.1:4173", true)).toBe(
      "http://127.0.0.1:4173",
    );
    expect(normalizeOriginBaseUrl("https://example.test/packs")).toBeNull();
    expect(normalizeOriginBaseUrl("https://example.test?a=1")).toBeNull();
    expect(normalizeOriginBaseUrl("https://example.test#frag")).toBeNull();
    expect(normalizeOriginBaseUrl("https://user:pass@example.test")).toBeNull();
    expect(normalizeOriginBaseUrl("https://example.test\n")).toBeNull();

    expect(resolveNativeContentPackBaseUrl({ isNative: false })).toBe("/packs");
    expect(resolveNativeContentPackBaseUrl({ isNative: true })).toBe(
      `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`,
    );
    expect(
      resolveNativeContentPackBaseUrl({
        isNative: true,
        envContentUrl: " https://custom.test/releases/index.json ",
        envExtensionsBaseUrl: "https://ignored.test",
      }),
    ).toBe("https://custom.test/releases/index.json");
    expect(
      resolveNativeContentPackBaseUrl({
        isNative: true,
        envExtensionsBaseUrl: "https://mirror.example.test/",
      }),
    ).toBe("https://mirror.example.test/packs");
    expect(
      resolveNativeContentPackBaseUrl({
        isNative: true,
        envExtensionsBaseUrl: "http://evil.example.test",
        allowLocalhost: false,
      }),
    ).toBe("/packs");
  });

  it("defaults native Tauri builds to remote worker packs and upgrades from bundled public-open to personal-study", async () => {
    tauriMock.isTauri.mockReturnValue(true);

    const bundledN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
      vocabMeaning: "mẫu công khai",
    });
    const bundledN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-01",
    });
    const remoteN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });

    const bundledResponses = servePack("/packs", bundledN4);
    bundledResponses.set(
      "/packs/index.json",
      JSON.stringify({
        profile: "public-open",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "public-open",
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "public-open",
          },
        ],
      }),
    );
    for (const [k, v] of servePack("/packs", bundledN3)) {
      if (k !== "/packs/index.json") bundledResponses.set(k, v);
    }

    // 1. Fresh offline launch under Tauri: short-circuits remote fetch, lists both bundled levels, loads bundled public-open
    vi.stubGlobal("navigator", { onLine: false });
    mockFetch(bundledResponses);
    const offlineFetch = vi.mocked(fetch);

    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
    expect(await loadPack("n4")).toEqual({ ok: true, value: bundledN4 });
    const offlineUrls = offlineFetch.mock.calls.map(([input]) => String(input));
    expect(
      offlineUrls.some((url) => url.startsWith(DEFAULT_NATIVE_CONTENT_ORIGIN)),
    ).toBe(false);

    // 2. Connectivity returns: fetches remote personal-study and upgrades cached public-open pack
    vi.stubGlobal("navigator", { onLine: true });
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const remoteResponses = servePack(remoteBase, remoteN4);
    mockFetch(remoteResponses);

    expect(await listAvailableLevels()).toEqual(["n4"]);
    expect(await loadPack("n4")).toEqual({ ok: true, value: remoteN4 });
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack.manifest.profile).toBe(
      "personal-study",
    );

    // 3. Subsequent offline launch with cached personal-study pack: returns cache with 0 fetch calls
    vi.stubGlobal("navigator", { onLine: false });
    const zeroFetch = vi.fn();
    vi.stubGlobal("fetch", zeroFetch);
    expect(await loadPack("n4")).toEqual({ ok: true, value: remoteN4 });
    expect(zeroFetch).not.toHaveBeenCalled();
  });

  it("falls back to bundled levels when native remote index fails with network error and cache is empty", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const bundledN4 = fixture("1.0.0", { level: "n4", profile: "public-open" });
    const responses = servePack("/packs", bundledN4);
    responses.set(
      "/packs/index.json",
      JSON.stringify({
        profile: "public-open",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "public-open",
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "public-open",
          },
        ],
      }),
    );
    mockFetch(responses);

    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
  });

  it("allows native remote upgrade when VITE_PACK_PROFILE=public-open while preserving Web public-open isolation", async () => {
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });
    const personalN3 = fixture("1.0.1", {
      level: "n3",
      profile: "personal-study",
      vocabId: "n3-001",
    });

    const remoteResponses = servePack(remoteBase, personalN4);
    remoteResponses.set(
      `${remoteBase}/index.json`,
      JSON.stringify({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "personal-study",
          },
          {
            level: "n3",
            version: "1.0.1",
            path: "n3/1.0.1",
            profile: "personal-study",
          },
        ],
      }),
    );
    for (const [k, v] of servePack(remoteBase, personalN3)) {
      if (k !== `${remoteBase}/index.json`) remoteResponses.set(k, v);
    }

    // (a) Web (isTauri() === false): rejects remote personal-study pack
    tauriMock.isTauri.mockReturnValue(false);
    expect(effectiveExpectedProfile(remoteBase)).toBe("public-open");
    expect(effectiveExpectedProfile("/packs")).toBe("public-open");
    mockFetch(remoteResponses);
    expect((await loadPack("n4", remoteBase)).ok).toBe(false);
    expect(await db.packs.count()).toBe(0);

    // (b) Native (isTauri() === true): upgrades N4 + N3 to remote personal-study
    tauriMock.isTauri.mockReturnValue(true);
    expect(effectiveExpectedProfile(remoteBase)).toBeUndefined();
    expect(effectiveExpectedProfile("/packs")).toBe("public-open");
    mockFetch(remoteResponses);
    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    expect(await loadPack("n3")).toEqual({ ok: true, value: personalN3 });
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack.manifest.profile).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n3", "1.0.1"]))?.pack.manifest.profile).toBe(
      "personal-study",
    );
  });

  it("keeps bundled N3 listed on 2nd offline launch after only N4 was loaded", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    vi.stubGlobal("navigator", { onLine: false });

    const bundledN4 = fixture("1.0.0", { level: "n4", profile: "public-open" });
    const responses = servePack("/packs", bundledN4);
    responses.set(
      "/packs/index.json",
      JSON.stringify({
        profile: "public-open",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "public-open",
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "public-open",
          },
        ],
      }),
    );
    mockFetch(responses);

    // Offline launch 1: lists both bundled levels, load only N4
    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
    expect(await loadPack("n4")).toEqual({ ok: true, value: bundledN4 });

    // Offline launch 2: N4 is cached, N3 is still only bundled -> both must remain listed
    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
  });

  it("preserves cached personal-study N4 and exam index when loading uncached bundled N3 offline", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna cá nhân",
    });

    // 1. Online: load personal-study N4 and cache examIndex:n4
    mockFetch(servePack(remoteBase, personalN4));
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 2. Go offline and load uncached N3 from bundled public-open fallback
    vi.stubGlobal("navigator", { onLine: false });
    const bundledN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-01",
    });
    const bundledResponses = servePack("/packs", bundledN3);
    bundledResponses.set(
      "/packs/index.json",
      JSON.stringify({
        profile: "public-open",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "public-open",
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "public-open",
          },
        ],
      }),
    );
    mockFetch(bundledResponses);

    expect(await listAvailableLevels()).toEqual(["n4", "n3"]);
    expect(await loadPack("n3")).toEqual({ ok: true, value: bundledN3 });

    // Personal N4 pack, stored profile, and cached exam index must all remain intact
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n3", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });

  it("classifies /packs/index.json?rev=1 as bundled and enforces public-open under Tauri when VITE_PACK_PROFILE=public-open", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");

    expect(isBundledPackSource("/packs")).toBe(true);
    expect(isBundledPackSource("/packs/")).toBe(true);
    expect(isBundledPackSource("/packs/index.json")).toBe(true);
    expect(isBundledPackSource("/packs/index.json?rev=1")).toBe(true);
    expect(isBundledPackSource("/packs/index.json#hash")).toBe(true);
    expect(isBundledPackSource("https://example.test/packs/index.json")).toBe(
      false,
    );

    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
    });
    await cache(personalN4);
    await db.settings.put({
      key: "contentPackProfile",
      value: "personal-study",
    });

    expect(effectiveExpectedProfile("/packs/index.json?rev=1")).toBe(
      "public-open",
    );
    mockFetch(new Map());
    expect((await loadPack("n4", "/packs/index.json?rev=1")).ok).toBe(false);
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
  });

  it("does not overwrite newer personal-study profile/cache when an earlier bundled fallback completes later", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });
    const bundledN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-01",
    });

    const remoteResponses = servePack(remoteBase, personalN4);
    const bundledResponses = servePack("/packs", bundledN3);
    const allResponses = new Map<string, string>([
      ...remoteResponses,
      ...bundledResponses,
    ]);

    let releaseBundledManifest: (() => void) | undefined;
    const bundledManifestStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url === "/packs/n3/1.0.0/manifest.json") {
            resolve();
            await new Promise<void>((r) => {
              releaseBundledManifest = r;
            });
          }
          const body = allResponses.get(url);
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // 1. Start bundled N3 fallback while storedProfile is empty (offline for remote)
    vi.stubGlobal("navigator", { onLine: false });
    const pendingN3 = loadPack("n3");
    await bundledManifestStarted;

    // 2. While N3 bundled fallback is in flight, come online and complete personal-study N4 + cache examIndex:n4
    vi.stubGlobal("navigator", { onLine: true });
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 3. Resume delayed bundled N3 fallback -> must return bundledN3 WITHOUT clobbering personal-study N4 or exams
    releaseBundledManifest?.();
    expect(await pendingN3).toEqual({ ok: true, value: bundledN3 });
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n3", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });

  it("does not clobber personal-study cache when a delayed bundled fallback index fetch resumes after personal-study commits", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });
    const bundledN3 = fixture("1.0.0", {
      level: "n3",
      profile: "public-open",
      vocabId: "open-n3-01",
    });

    const allResponses = new Map<string, string>([
      ...servePack(remoteBase, personalN4),
      ...servePack("/packs", bundledN3),
    ]);

    let releaseBundledIndex: (() => void) | undefined;
    const bundledIndexStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url === "/packs/index.json") {
            resolve();
            await new Promise<void>((r) => {
              releaseBundledIndex = r;
            });
          }
          const body = allResponses.get(url);
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // 1. Start bundled N3 fallback while storedProfile is empty (offline for remote), paused at /packs/index.json
    vi.stubGlobal("navigator", { onLine: false });
    const pendingN3 = loadPack("n3");
    await bundledIndexStarted;

    // 2. While N3 bundled index fetch is paused, come online and commit personal-study N4 + examIndex:n4
    vi.stubGlobal("navigator", { onLine: true });
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 3. Resume bundled N3 index -> returns bundledN3 while preserving personal-study N4, profile, and examIndex:n4
    releaseBundledIndex?.();
    expect(await pendingN3).toEqual({ ok: true, value: bundledN3 });
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n3", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });

  it("loads bundled packs cleanly for /packs?rev=1 and /packs/#local while enforcing VITE_PACK_PROFILE=public-open", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");

    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });
    mockFetch(servePack("/packs", publicN4));

    expect(await loadPack("n4", "/packs?rev=1")).toEqual({
      ok: true,
      value: publicN4,
    });
    await db.packs.clear();
    expect(await loadPack("n4", "/packs/#local")).toEqual({
      ok: true,
      value: publicN4,
    });

    // Must still enforce public-open and reject personal-study on /packs?rev=1 and /packs/#local
    await db.packs.clear();
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
    });
    mockFetch(servePack("/packs", personalN4));
    expect((await loadPack("n4", "/packs?rev=1")).ok).toBe(false);
    expect((await loadPack("n4", "/packs/#local")).ok).toBe(false);
  });

  it("returns levels, hasExamsByLevel, profile, and sourceKey from listAvailableLevelMeta and reuses cached index", async () => {
    const pack = fixture("1.0.0", { level: "n4", profile: "personal-study" });
    const responses = servePack("/packs", pack);
    responses.set(
      "/packs/index.json",
      JSON.stringify({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: "1.0.0",
            path: "n4/1.0.0",
            profile: "personal-study",
            hasExams: true,
          },
          {
            level: "n5",
            version: "1.0.0",
            path: "n5/1.0.0",
            profile: "personal-study",
            hasExams: false,
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "personal-study",
          },
        ],
      }),
    );
    mockFetch(responses);

    expect(await listAvailableLevelMeta("/packs")).toEqual({
      levels: ["n4", "n5", "n3"],
      hasExamsByLevel: { n4: true, n5: false },
      profile: "personal-study",
      sourceKey: "/packs",
    });

    // Consecutive loadPack reuses cached index.json (no extra index fetch)
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
    const indexCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => String(input).endsWith("/index.json"));
    expect(indexCalls).toHaveLength(1);
  });

  it("deduplicates concurrent Dexie verifications and skips redundant SHA-256 on repeated RAM-cached reads", async () => {
    const pack = fixture("1.0.0");
    await cache(pack);
    clearVerifiedPackCache();
    mockFetch(new Map());

    const digestSpy = vi.spyOn(crypto.subtle, "digest");
    const [first, second] = await Promise.all([
      loadPack("n4", "/packs"),
      loadPack("n4", "/packs"),
    ]);
    expect(first).toEqual({ ok: true, value: pack });
    expect(second).toEqual({ ok: true, value: pack });
    expect(digestSpy).toHaveBeenCalledTimes(1);

    // Subsequent read hits RAM cache with 0 additional SHA-256 calls
    expect(await loadPack("n4", "/packs")).toEqual({ ok: true, value: pack });
    expect(digestSpy).toHaveBeenCalledTimes(1);
  });

  it("returns verified cache immediately with preferCache while updating in the background", async () => {
    const old = fixture("1.0.0", { vocabMeaning: "nghĩa cũ" });
    const newer = fixture("1.1.0", { vocabMeaning: "nghĩa mới" });
    await cache(old);

    const newerResponses = servePack("/packs", newer);
    let releaseIndex!: () => void;
    const indexGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    clearReadIndexCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url === "/packs/index.json") {
          await indexGate;
        }
        const body = newerResponses.get(url);
        if (body === undefined) throw new TypeError(`Offline: ${url}`);
        return new Response(body, { status: 200 });
      }),
    );

    const onBackgroundUpdate = vi.fn();
    const immediate = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate,
    });
    expect(immediate).toEqual({ ok: true, value: old });
    expect(onBackgroundUpdate).not.toHaveBeenCalled();

    releaseIndex();
    await vi.waitFor(() => {
      expect(onBackgroundUpdate).toHaveBeenCalledWith(newer);
    });
    expect((await db.packs.get(["n4", "1.1.0"]))?.pack).toEqual(newer);
  });

  it("omits hasExams from mismatched bundled public-open fallback while personal-study is cached offline", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.0.0", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna cá nhân",
    });

    mockFetch(servePack(remoteBase, personalN4));
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });

    // Offline native: bundled index has profile=public-open and hasExams=false
    vi.stubGlobal("navigator", { onLine: false });
    const bundledResponses = new Map<string, string>([
      [
        "/packs/index.json",
        JSON.stringify({
          profile: "public-open",
          levels: [
            {
              level: "n4",
              version: "1.0.0",
              path: "n4/1.0.0",
              profile: "public-open",
              hasExams: false,
            },
            {
              level: "n3",
              version: "1.0.0",
              path: "n3/1.0.0",
              profile: "public-open",
              hasExams: false,
            },
          ],
        }),
      ],
    ]);
    mockFetch(bundledResponses);

    const meta = await listAvailableLevelMeta();
    expect(meta.levels).toEqual(["n4", "n3"]);
    expect(meta.profile).toBe("personal-study");
    expect(meta.hasExamsByLevel).toEqual({});
    expect(meta.hasExamsByLevel.n4).toBeUndefined();
  });

  it("notifies late onBackgroundUpdate subscribers attached to an already in-flight SWR refresh", async () => {
    const old = fixture("1.0.0", { vocabMeaning: "nghĩa cũ" });
    const newer = fixture("1.1.0", { vocabMeaning: "nghĩa mới" });
    await cache(old);

    const newerResponses = servePack("/packs", newer);
    let releaseIndex!: () => void;
    const indexGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    clearReadIndexCache();
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "/packs/index.json") {
        await indexGate;
      }
      const body = newerResponses.get(url);
      if (body === undefined) throw new TypeError(`Offline: ${url}`);
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const firstSubscriber = vi.fn();
    const secondSubscriber = vi.fn();

    const first = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate: firstSubscriber,
    });
    expect(first).toEqual({ ok: true, value: old });

    // Caller switches away and returns while background refresh is still in-flight
    const second = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate: secondSubscriber,
    });
    expect(second).toEqual({ ok: true, value: old });

    releaseIndex();
    await vi.waitFor(() => {
      expect(firstSubscriber).toHaveBeenCalledWith(newer);
      expect(secondSubscriber).toHaveBeenCalledWith(newer);
    });

    const indexCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).endsWith("/index.json"),
    );
    expect(indexCalls).toHaveLength(1);
  });

  it("runs one automatic follow-up background refresh when clearReadIndexCache is called before an in-flight refresh fails", async () => {
    const old = fixture("1.0.0", { vocabMeaning: "nghĩa cũ" });
    const newer = fixture("1.1.0", { vocabMeaning: "nghĩa mới" });
    await cache(old);

    const newerResponses = servePack("/packs", newer);
    let releaseFirstIndex!: () => void;
    const firstIndexGate = new Promise<void>((resolve) => {
      releaseFirstIndex = resolve;
    });
    let indexAttempt = 0;

    clearReadIndexCache();
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "/packs/index.json") {
        indexAttempt += 1;
        if (indexAttempt === 1) {
          await firstIndexGate;
          throw new TypeError("Offline: /packs/index.json");
        }
      }
      const body = newerResponses.get(url);
      if (body === undefined) throw new TypeError(`Offline: ${url}`);
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const firstSubscriber = vi.fn();
    const secondSubscriber = vi.fn();

    const first = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate: firstSubscriber,
    });
    expect(first).toEqual({ ok: true, value: old });

    // Reconnect / retry clears index cache while the initial background refresh is still in-flight
    clearReadIndexCache();
    const second = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate: secondSubscriber,
    });
    expect(second).toEqual({ ok: true, value: old });

    // Initial attempt fails -> exactly one fresh follow-up refresh runs and notifies all subscribers
    releaseFirstIndex();
    await vi.waitFor(() => {
      expect(firstSubscriber).toHaveBeenCalledWith(newer);
      expect(secondSubscriber).toHaveBeenCalledWith(newer);
    });

    const indexCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).endsWith("/index.json"),
    );
    expect(indexCalls).toHaveLength(2);
    expect(firstSubscriber).toHaveBeenCalledTimes(1);
    expect(secondSubscriber).toHaveBeenCalledTimes(1);
    expect((await db.packs.get(["n4", "1.1.0"]))?.pack).toEqual(newer);
  });

  it("runs one follow-up refresh comparing against v2 and delivers v3 when clearReadIndexCache is called while v2 is in-flight", async () => {
    const v1 = fixture("1.0.0", { vocabMeaning: "nghĩa v1" });
    const v2 = fixture("1.1.0", { vocabMeaning: "nghĩa v2" });
    const v3 = fixture("1.2.0", { vocabMeaning: "nghĩa v3" });
    await cache(v1);

    const v2Responses = servePack("/packs", v2);
    const v3Responses = servePack("/packs", v3);
    let releaseFirstIndex!: () => void;
    const firstIndexGate = new Promise<void>((resolve) => {
      releaseFirstIndex = resolve;
    });
    let indexAttempt = 0;

    clearReadIndexCache();
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "/packs/index.json") {
        indexAttempt += 1;
        if (indexAttempt === 1) {
          await firstIndexGate;
          const body = v2Responses.get(url);
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, { status: 200 });
        }
        const body = v3Responses.get(url);
        if (body === undefined) throw new TypeError(`Offline: ${url}`);
        return new Response(body, { status: 200 });
      }
      const body = v3Responses.get(url) ?? v2Responses.get(url);
      if (body === undefined) throw new TypeError(`Offline: ${url}`);
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const onBackgroundUpdate = vi.fn();
    const immediate = await loadPack("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate,
    });
    expect(immediate).toEqual({ ok: true, value: v1 });
    expect(onBackgroundUpdate).not.toHaveBeenCalled();

    // Reconnect invalidates index cache while the v2 refresh is still in-flight
    clearReadIndexCache();

    // v2 finishes and succeeds -> follow-up refresh runs once, compares against v2, and delivers v3
    releaseFirstIndex();
    await vi.waitFor(() => {
      expect(onBackgroundUpdate).toHaveBeenCalledTimes(2);
    });

    expect(onBackgroundUpdate.mock.calls).toEqual([[v2], [v3]]);
    const indexCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).endsWith("/index.json"),
    );
    expect(indexCalls).toHaveLength(2);
    expect((await db.packs.get(["n4", "1.1.0"]))?.pack).toEqual(v2);
    expect((await db.packs.get(["n4", "1.2.0"]))?.pack).toEqual(v3);
  });

  it("does not re-download or re-notify v2 when a post-invalidation follow-up sees v2 is still latest", async () => {
    const v1 = fixture("1.0.0", { vocabMeaning: "nghĩa v1" });
    const v2 = fixture("1.1.0", { vocabMeaning: "nghĩa v2" });
    await cache(v1);

    const v2Responses = servePack("/packs", v2);
    let releaseFirstIndex!: () => void;
    const firstIndexGate = new Promise<void>((resolve) => {
      releaseFirstIndex = resolve;
    });
    let indexAttempt = 0;

    clearReadIndexCache();
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "/packs/index.json") {
        indexAttempt += 1;
        if (indexAttempt === 1) {
          await firstIndexGate;
        }
      }
      const body = v2Responses.get(url);
      if (body === undefined) throw new TypeError(`Offline: ${url}`);
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const onBackgroundUpdate = vi.fn();
    expect(
      await loadPack("n4", "/packs", {
        preferCache: true,
        onBackgroundUpdate,
      }),
    ).toEqual({ ok: true, value: v1 });

    clearReadIndexCache();
    releaseFirstIndex();

    await vi.waitFor(() => {
      const indexCalls = fetchSpy.mock.calls.filter(([input]) =>
        String(input).endsWith("/index.json"),
      );
      expect(indexCalls).toHaveLength(2);
    });
    // Flush any pending microtasks from the follow-up refresh
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onBackgroundUpdate).toHaveBeenCalledTimes(1);
    expect(onBackgroundUpdate).toHaveBeenCalledWith(v2);
    const v2ManifestCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).endsWith("/n4/1.1.0/manifest.json"),
    );
    expect(v2ManifestCalls).toHaveLength(1);
  });

  it("preserves cached personal-study pack and exams when native remote unexpectedly serves public-open", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });

    // Seed native personal-study cache and exam cache
    mockFetch(servePack(remoteBase, personalN4));
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });
    await db.examPacks.put({
      level: "n4",
      id: "n4-2024-12",
      sha256: "a".repeat(64),
      exam: {
        id: "n4-2024-12",
        level: "n4",
        year: 2024,
        month: 12,
        code: "2024-12",
        title: "Personal Exam",
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        sections: [],
      },
    });

    // Remote unexpectedly reports public-open 1.0.0
    mockFetch(servePack(remoteBase, publicN4));

    const meta = await listAvailableLevelMeta();
    expect(meta.levels).toEqual(["n4"]);
    expect(meta.profile).toBe("personal-study");

    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
    expect(await db.examPacks.count()).toBe(1);
  });

  it("preserves existing native public-open cache when upgrading to personal-study fails during fetchPack", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });
    await cache(publicN4);
    await db.settings.put({ key: "contentPackProfile", value: "public-open" });

    const brokenPersonalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
    });
    brokenPersonalN4.manifest.sha256.vocabulary = "0".repeat(64);
    mockFetch(servePack(remoteBase, brokenPersonalN4));

    // Even if metadata check runs first, cache must NOT be wiped before fetchPack succeeds
    await listAvailableLevelMeta();
    expect(await loadPack("n4")).toEqual({ ok: true, value: publicN4 });
    expect((await db.packs.get(["n4", "1.0.0"]))?.pack).toEqual(publicN4);
    expect(await db.packs.get(["n4", "1.1.1"])).toBeUndefined();
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "public-open",
    );
  });

  it("upgrades native public-open 1.0.0 to valid remote personal-study 1.1.1 cleanly", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });
    await cache(publicN4);
    await db.settings.put({ key: "contentPackProfile", value: "public-open" });

    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });
    mockFetch(servePack(remoteBase, personalN4));

    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
  });

  it("refuses out-of-order stale remote public-open write after personal-study commits and preserves exams", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });
    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });

    const publicResponses = servePack(remoteBase, publicN4);
    const personalResponses = servePack(remoteBase, personalN4);

    let releasePublicManifest!: () => void;
    let servePersonal = false;
    const publicManifestStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (
            !servePersonal &&
            url === `${remoteBase}/n4/1.0.0/manifest.json`
          ) {
            resolve();
            await new Promise<void>((r) => {
              releasePublicManifest = r;
            });
          }
          const table = servePersonal
            ? (personalResponses.get(url) ?? publicResponses.get(url))
            : publicResponses.get(url);
          if (table === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(table, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // 1. Start slow remote fetch that sees public-open while cache is empty
    const slowPublicLoad = loadPack("n4");
    await publicManifestStarted;

    // 2. Newer remote fetch commits personal-study N4 + caches examIndex:n4
    servePersonal = true;
    clearReadIndexCache();
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 3. Stale public-open fetch resumes -> must NOT overwrite personal-study or return public-open
    releasePublicManifest();
    expect(await slowPublicLoad).toEqual({ ok: true, value: personalN4 });
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });

  it("preserves personal-study pack and exams when an older public-open listAvailableLevelMeta finishes after personal-study commits", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
    });
    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });

    const publicResponses = servePack(remoteBase, publicN4);
    const personalResponses = servePack(remoteBase, personalN4);

    let releaseFirstIndex!: () => void;
    let indexCalls = 0;
    const firstIndexStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url === `${remoteBase}/index.json`) {
            indexCalls += 1;
            if (indexCalls === 1) {
              resolve();
              await new Promise<void>((r) => {
                releaseFirstIndex = r;
              });
              const body = publicResponses.get(url);
              if (body === undefined) throw new TypeError(`Offline: ${url}`);
              return new Response(body, {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
          }
          const body = personalResponses.get(url);
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // 1. Start older listAvailableLevelMeta that will resolve to public-open
    const staleMetaPromise = listAvailableLevelMeta();
    await firstIndexStarted;

    // 2. Newer loadPack commits personal-study N4 + caches examIndex:n4
    clearReadIndexCache();
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 3. Stale public-open listAvailableLevelMeta resumes -> must NOT purge personal-study or exams
    releaseFirstIndex();
    const meta = await staleMetaPromise;
    expect(meta.profile).toBe("personal-study");
    expect(meta.levels).toEqual(["n4"]);
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });

  it("returns cached personal-study pack instead of falling back to bundled public-open when a stale remote public-open write is refused", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const publicN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
      vocabMeaning: "bản mẫu công khai",
    });
    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });

    const publicResponses = servePack(remoteBase, publicN4);
    const personalResponses = servePack(remoteBase, personalN4);
    const bundledResponses = servePack("/packs", publicN4);

    let releasePublicManifest!: () => void;
    let servePersonal = false;
    const publicManifestStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (
            !servePersonal &&
            url === `${remoteBase}/n4/1.0.0/manifest.json`
          ) {
            resolve();
            await new Promise<void>((r) => {
              releasePublicManifest = r;
            });
          }
          const body =
            bundledResponses.get(url) ??
            (servePersonal
              ? (personalResponses.get(url) ?? publicResponses.get(url))
              : publicResponses.get(url));
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // Start loadPack with empty cache (so sources = [remoteBase, "/packs"])
    const slowPublicLoad = loadPack("n4");
    await publicManifestStarted;

    // Newer loadPack commits personal-study N4
    servePersonal = true;
    clearReadIndexCache();
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });

    // Stale remote public-open resumes -> must return cached personalN4, NOT bundled publicN4
    releasePublicManifest();
    expect(await slowPublicLoad).toEqual({ ok: true, value: personalN4 });
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
  });

  it("returns cached personal-study N4 when a stale bundled fallback completes after personal-study N4 commits", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const bundledN4 = fixture("1.0.0", {
      level: "n4",
      profile: "public-open",
      vocabId: "open-n4-01",
      vocabMeaning: "bản mẫu công khai",
    });
    const personalN4 = fixture("1.1.1", {
      level: "n4",
      profile: "personal-study",
      vocabId: "v001",
      vocabMeaning: "Minna đầy đủ",
    });

    const bundledResponses = servePack("/packs", bundledN4);
    const personalResponses = servePack(remoteBase, personalN4);

    let releaseBundledManifest!: () => void;
    let remoteAvailable = false;
    const bundledManifestStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url.startsWith(remoteBase)) {
            if (!remoteAvailable) throw new TypeError(`Offline: ${url}`);
            const body = personalResponses.get(url);
            if (body === undefined) throw new TypeError(`Offline: ${url}`);
            return new Response(body, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url === "/packs/n4/1.0.0/manifest.json") {
            resolve();
            await new Promise<void>((r) => {
              releaseBundledManifest = r;
            });
          }
          const body = bundledResponses.get(url);
          if (body === undefined) throw new TypeError(`Offline: ${url}`);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );
    });

    // 1. Remote fails -> stale loadPack("n4") falls back to bundled public-open N4
    const staleFallbackLoad = loadPack("n4");
    await bundledManifestStarted;

    // 2. Remote recovers -> newer loadPack("n4") commits personal-study N4 + caches examIndex:n4
    remoteAvailable = true;
    clearReadIndexCache();
    expect(await loadPack("n4")).toEqual({ ok: true, value: personalN4 });
    const cachedExamIndex = { level: "n4", version: "1.0.0", exams: [] };
    await db.settings.put({ key: "examIndex:n4", value: cachedExamIndex });

    // 3. Stale bundled fallback finishes -> must return personalN4 (not bundledN4) and preserve cache/exams
    releaseBundledManifest();
    expect(await staleFallbackLoad).toEqual({ ok: true, value: personalN4 });
    expect((await db.settings.get("contentPackProfile"))?.value).toBe(
      "personal-study",
    );
    expect((await db.packs.get(["n4", "1.1.1"]))?.pack).toEqual(personalN4);
    expect(await db.packs.get(["n4", "1.0.0"])).toBeUndefined();
    expect((await db.settings.get("examIndex:n4"))?.value).toEqual(
      cachedExamIndex,
    );
  });
});
