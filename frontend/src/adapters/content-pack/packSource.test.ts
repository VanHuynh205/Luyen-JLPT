import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  expectedBuildProfile,
  listAvailableLevels,
  loadPack,
} from "./packSource";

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
});
