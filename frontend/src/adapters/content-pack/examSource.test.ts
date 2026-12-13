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
import { type ContentPack, PACK_TABLES } from "../../core/content/types";
import type { ExamDocument, ExamIndex } from "../../core/exam/types";
import type { ProgressRow } from "../../core/progress";
import type { SrsCardRecord, SrsReviewRecord } from "../../core/srs/types";
import { db } from "../local-store/db";
import { examStore } from "../local-store/exams";
import {
  EMPTY_EXAM_INDEX_TTL_MS,
  ExamLoadError,
  METADATA_TIMEOUT_MS,
  clearExamIndexNegativeCache,
  loadExamDocument,
  loadExamIndex,
  shouldRetryExamQuery,
} from "./examSource";
import { DEFAULT_NATIVE_CONTENT_ORIGIN } from "./nativeOrigin";
import { loadPack } from "./packSource";

function sampleExam(id = "n4-2024-12", title = "Đề N4 12/2024"): ExamDocument {
  return {
    id,
    level: "n4",
    year: 2024,
    month: 12,
    code: "2024-12",
    title,
    answerSourceSummary: "official_key",
    hasListeningScript: false,
    hasSourceAudio: false,
    sections: [
      {
        key: "vocab",
        title: "Từ vựng",
        titleJa: "文字・語彙",
        durationSeconds: 1500,
        audioAvailable: false,
        groups: [
          {
            id: "v1",
            label: "問題1",
            instructionJa: "ja",
            instructionVi: "vi",
            questions: [
              {
                id: `${id}-q1`,
                number: 1,
                prompt: "学校",
                promptRuby: "{学校|がっこう}",
                choices: ["がっこう", "かっこう", "がくこう", "かくこう"],
                answerIndex: 0,
                answerSource: "official_key",
                translation: "Trường học",
                explanation: "学校 đọc là がっこう.",
              },
            ],
          },
        ],
      },
      {
        key: "grammar_reading",
        title: "Ngữ pháp & Đọc hiểu",
        titleJa: "文法・読解",
        durationSeconds: 3300,
        audioAvailable: false,
        groups: [],
      },
      {
        key: "listening",
        title: "Nghe hiểu",
        titleJa: "聴解",
        durationSeconds: 2100,
        audioAvailable: false,
        groups: [],
      },
    ],
  };
}

function makeFixture(exam: ExamDocument) {
  const body = JSON.stringify(exam, null, 1);
  const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
  const index: ExamIndex = {
    level: exam.level,
    version: "1.0.0",
    exams: [
      {
        id: exam.id,
        level: exam.level,
        year: exam.year,
        month: exam.month,
        code: exam.code,
        title: exam.title,
        answerSourceSummary: exam.answerSourceSummary,
        hasListeningScript: exam.hasListeningScript,
        hasSourceAudio: exam.hasSourceAudio,
        questionCounts: { vocab: 1, grammar_reading: 0, listening: 0 },
        totalQuestions: 1,
        totalDurationSeconds: 6900,
        sha256,
      },
    ],
  };
  return { body, sha256, index };
}

function mockFetch(responses: Map<string, string>) {
  const fn = vi.fn(async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const body = responses.get(url) ?? responses.get(url.split("?")[0]);
    if (body === undefined) throw new TypeError(`Offline: ${url}`);
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  tauriMock.isTauri.mockReturnValue(false);
  vi.stubGlobal("navigator", { onLine: true });
  return db.open();
});
afterEach(async () => {
  clearExamIndexNegativeCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await db.delete();
});

describe("examSource", () => {
  it("loads, validates, and caches exam index, falling back offline", async () => {
    const exam = sampleExam();
    const { index } = makeFixture(exam);
    mockFetch(new Map([["/packs/n4/exams/index.json", JSON.stringify(index)]]));

    expect(await loadExamIndex("n4", "/packs")).toEqual({
      ok: true,
      value: index,
    });

    mockFetch(new Map());
    expect(await loadExamIndex("n4", "/packs")).toEqual({
      ok: true,
      value: index,
    });
  });

  it("returns an error when index fetch fails and no offline cache exists", async () => {
    mockFetch(new Map());
    const result = await loadExamIndex("n4", "/packs");
    expect(result.ok).toBe(false);
  });

  it("verifies SHA-256 on fetched exam document and serves subsequent reads from Dexie cache", async () => {
    const exam = sampleExam();
    const { body, index } = makeFixture(exam);
    const entry = index.exams[0];
    const fetchMock = mockFetch(
      new Map([[`/packs/n4/exams/${exam.id}.json`, body]]),
    );

    expect(await loadExamDocument("n4", entry, "/packs")).toEqual({
      ok: true,
      value: exam,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second call hits Dexie cache with matching sha256 and skips network
    expect(await loadExamDocument("n4", entry, "/packs")).toEqual({
      ok: true,
      value: exam,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Updated sha256 triggers a fresh fetch
    const updated = sampleExam("n4-2024-12", "Đề N4 12/2024 (hiệu đính)");
    const nextFixture = makeFixture(updated);
    const fetchUpdated = mockFetch(
      new Map([[`/packs/n4/exams/${updated.id}.json`, nextFixture.body]]),
    );
    expect(
      await loadExamDocument("n4", nextFixture.index.exams[0], "/packs"),
    ).toEqual({
      ok: true,
      value: updated,
    });
    expect(fetchUpdated).toHaveBeenCalledTimes(1);
  });

  it("rejects exam document when SHA-256 does not match", async () => {
    const exam = sampleExam();
    const { body, index } = makeFixture(exam);
    const tamperedEntry = { ...index.exams[0], sha256: "0".repeat(64) };
    mockFetch(new Map([[`/packs/n4/exams/${exam.id}.json`, body]]));

    const result = await loadExamDocument("n4", tamperedEntry, "/packs");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "hash-mismatch" },
    });
    expect(await db.examPacks.get(["n4", exam.id])).toBeUndefined();
  });

  it("rejects exam document with invalid schema even when SHA-256 matches", async () => {
    const invalidBody = JSON.stringify({ id: "n4-2024-12", broken: true });
    const sha256 = createHash("sha256")
      .update(invalidBody, "utf8")
      .digest("hex");
    const { index } = makeFixture(sampleExam());
    const entry = { ...index.exams[0], sha256 };
    mockFetch(new Map([[`/packs/n4/exams/${entry.id}.json`, invalidBody]]));

    const result = await loadExamDocument("n4", entry, "/packs");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "schema" },
    });
    expect(await db.examPacks.get(["n4", entry.id])).toBeUndefined();
  });

  it("returns code not-found when exam index or document responds with HTTP 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status: 404 })),
    );

    const indexResult = await loadExamIndex("n3", "/packs");
    expect(indexResult).toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });

    const { index } = makeFixture(sampleExam());
    const docResult = await loadExamDocument("n4", index.exams[0], "/packs");
    expect(docResult).toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
  });

  it("returns code size-limit when exam index exceeds 1 MB or exam document exceeds 16 MB", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("{}", {
            status: 200,
            headers: { "Content-Length": String(1_048_577) },
          }),
      ),
    );
    const oversizedIndex = await loadExamIndex("n4", "/packs");
    expect(oversizedIndex).toMatchObject({
      ok: false,
      error: { code: "size-limit" },
    });

    const { index } = makeFixture(sampleExam());
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(4 * 1024 * 1024);
        for (let i = 0; i < 5; i++) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { status: 200 })),
    );
    const oversizedDoc = await loadExamDocument("n4", index.exams[0], "/packs");
    expect(oversizedDoc).toMatchObject({
      ok: false,
      error: { code: "size-limit" },
    });
  });

  it("aborts hung exam fetch via AbortSignal", async () => {
    let seenSignal: AbortSignal | undefined;
    const fetchSpy = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seenSignal = init?.signal ?? undefined;
          if (init?.signal?.aborted) {
            reject(
              init.signal.reason ?? new DOMException("Aborted", "AbortError"),
            );
            return;
          }
          init?.signal?.addEventListener("abort", () => {
            reject(
              init.signal?.reason ?? new DOMException("Aborted", "AbortError"),
            );
          });
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const controller = new AbortController();
    const pending = loadExamIndex("n4", "/packs", controller.signal);
    controller.abort(new DOMException("Timed out", "TimeoutError"));

    const result = await pending;
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(seenSignal?.aborted).toBe(true);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "network" },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces fetch timeout even when AbortSignal.any is absent and an external signal is passed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const originalAny = AbortSignal.any;
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
    });
    try {
      let seenSignal: AbortSignal | undefined;
      const fetchSpy = vi.fn(
        (_input: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            seenSignal = init?.signal ?? undefined;
            init?.signal?.addEventListener("abort", () => {
              reject(
                init.signal?.reason ??
                  new DOMException("Timed out", "TimeoutError"),
              );
            });
          }),
      );
      vi.stubGlobal("fetch", fetchSpy);

      const external = new AbortController();
      const pending = loadExamIndex("n4", "/packs", external.signal);
      await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

      const result = await pending;
      expect(seenSignal?.aborted).toBe(true);
      expect(external.signal.aborted).toBe(false);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "timeout" },
      });
    } finally {
      Object.defineProperty(AbortSignal, "any", {
        value: originalAny,
        configurable: true,
      });
      vi.useRealTimers();
    }
  });

  it("maps SPA text/html 200 fallback to not-found for exam index and document while keeping 500 as network", async () => {
    const htmlFetch = vi.fn(
      async () =>
        new Response("<!doctype html><html><body>SPA</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    vi.stubGlobal("fetch", htmlFetch);

    expect(await loadExamIndex("n4", "/packs")).toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });

    const { index } = makeFixture(sampleExam());
    expect(
      await loadExamDocument("n4", index.exams[0], "/packs"),
    ).toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });

    clearExamIndexNegativeCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("Internal Server Error", {
            status: 500,
            headers: { "Content-Type": "text/plain" },
          }),
      ),
    );
    expect(await loadExamIndex("n4", "/packs")).toMatchObject({
      ok: false,
      error: { code: "network" },
    });
  });

  it("preserves upstream HTTP 503 network error when bundled fallback returns 200 text/html", async () => {
    const { index } = makeFixture(sampleExam());
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.startsWith("https://remote.test/")) {
          return new Response("Service Unavailable", {
            status: 503,
            headers: { "Content-Type": "text/plain" },
          });
        }
        return new Response("<!doctype html><html><body>SPA</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }),
    );

    expect(
      await loadExamIndex("n4", "https://remote.test/packs"),
    ).toMatchObject({
      ok: false,
      error: { code: "network" },
    });

    expect(
      await loadExamDocument("n4", index.exams[0], "https://remote.test/packs"),
    ).toMatchObject({
      ok: false,
      error: { code: "network" },
    });
  });

  it("short-circuits public-open exam reads without fetch, purges cached personal exams on profile switch, and preserves user data", async () => {
    const exam = sampleExam();
    const { body, sha256, index } = makeFixture(exam);
    await examStore.cacheIndex(index);
    await examStore.cacheExam(exam, sha256);

    const progressRow: ProgressRow = {
      owner: "user-1",
      level: "n4",
      kind: "card_status",
      id: "v001",
      known: true,
      updatedAt: "2026-12-08T10:00:00.000Z",
    };
    const srsCard: SrsCardRecord = {
      owner: "user-1",
      level: "n4",
      cardType: "vocab",
      itemId: "v001",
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
      id: "rev-exam-1",
      owner: "user-1",
      level: "n4",
      cardType: "vocab",
      itemId: "v001",
      rating: 3,
      stateBefore: 1,
      stateAfter: 2,
      stabilityAfter: 4.5,
      difficultyAfter: 5.1,
      durationMs: 1200,
      reviewedAt: "2026-12-08T10:00:00.000Z",
    };
    const attempt = {
      id: "attempt-1",
      owner: "user-1",
      level: "n4" as const,
      examId: exam.id,
      status: "completed" as const,
      attemptNumber: 1,
      startedAt: "2026-12-08T10:00:00.000Z",
      completedAt: "2026-12-08T10:30:00.000Z",
      updatedAt: "2026-12-08T10:30:00.000Z",
      totalScore: 1,
      totalQuestions: 1,
      sections: [],
      answers: { [`${exam.id}-q1`]: 0 },
    };
    await db.progress.put(progressRow);
    await db.srsCards.put(srsCard);
    await db.srsReviews.put(srsReview);
    await db.examAttempts.put(attempt);

    // Switch same origin to public-open pack
    const publicPack: ContentPack = structuredClone(miniPack);
    publicPack.manifest.profile = "public-open";
    const responses = new Map<string, string>([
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
            },
          ],
        }),
      ],
    ]);
    for (const table of PACK_TABLES) {
      const json = JSON.stringify(publicPack[table]);
      publicPack.manifest.sha256[table] = createHash("sha256")
        .update(json)
        .digest("hex");
      const file = table === "verbPairs" ? "verb-pairs" : table;
      responses.set(`/packs/n4/1.0.0/${file}.json`, json);
    }
    responses.set(
      "/packs/n4/1.0.0/manifest.json",
      JSON.stringify(publicPack.manifest),
    );
    responses.set(`/packs/n4/exams/${exam.id}.json`, body);
    mockFetch(responses);

    expect((await loadPack("n4", "/packs")).ok).toBe(true);
    expect(await db.examPacks.count()).toBe(0);
    expect(await db.settings.get("examIndex:n4")).toBeUndefined();

    // Even without VITE_PACK_PROFILE, stored public-open profile blocks exam fetch & cache
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await loadExamIndex("n4", "/packs")).toEqual({
      ok: true,
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    expect(await loadExamDocument("n4", index.exams[0], "/packs")).toEqual({
      ok: false,
      error: {
        code: "not-found",
        detail: "Public open build does not bundle copyrighted exams.",
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // User study data remains 100% intact
    expect(await db.examAttempts.toArray()).toEqual([attempt]);
    expect(await db.progress.toArray()).toEqual([progressRow]);
    expect(await db.srsCards.toArray()).toEqual([srsCard]);
    expect(await db.srsReviews.toArray()).toEqual([srsReview]);
  });

  it("defaults native Tauri builds to remote worker exam index and documents", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const exam = sampleExam();
    const { body, index } = makeFixture(exam);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;
    const fetchMock = mockFetch(
      new Map([
        [`${remoteBase}/n4/exams/index.json`, JSON.stringify(index)],
        [`${remoteBase}/n4/exams/${exam.id}.json`, body],
      ]),
    );

    expect(await loadExamIndex("n4")).toEqual({ ok: true, value: index });
    expect(await loadExamDocument("n4", index.exams[0])).toEqual({
      ok: true,
      value: exam,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("short-circuits remote exam fetches when navigator.onLine is false under Tauri", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    const exam = sampleExam();
    const { body, index } = makeFixture(exam);

    // 1. Offline with no cache: skips remote worker URL and falls back to bundled /packs
    vi.stubGlobal("navigator", { onLine: false });
    const fetchMock = mockFetch(
      new Map([
        ["/packs/n4/exams/index.json", JSON.stringify(index)],
        [`/packs/n4/exams/${exam.id}.json`, body],
      ]),
    );

    expect(await loadExamIndex("n4")).toEqual({ ok: true, value: index });
    expect(await loadExamDocument("n4", index.exams[0])).toEqual({
      ok: true,
      value: exam,
    });
    const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(
      calledUrls.some((url) => url.startsWith(DEFAULT_NATIVE_CONTENT_ORIGIN)),
    ).toBe(false);

    // 2. Offline with cached exam index: returns cache with 0 fetch calls
    const zeroFetch = vi.fn();
    vi.stubGlobal("fetch", zeroFetch);
    expect(await loadExamIndex("n4")).toEqual({ ok: true, value: index });
    expect(zeroFetch).not.toHaveBeenCalled();
  });

  it("loads remote exams on native Tauri when VITE_PACK_PROFILE=public-open while blocking Web", async () => {
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const exam = sampleExam();
    const { body, index } = makeFixture(exam);
    const remoteBase = `${DEFAULT_NATIVE_CONTENT_ORIGIN}/packs`;

    // (a) Web (isTauri() === false): returns empty exams without fetching
    tauriMock.isTauri.mockReturnValue(false);
    const webFetch = vi.fn();
    vi.stubGlobal("fetch", webFetch);
    expect(await loadExamIndex("n4", remoteBase)).toEqual({
      ok: true,
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    expect(webFetch).not.toHaveBeenCalled();

    // (b) Native (isTauri() === true): after upgrading stored profile to personal-study, loads remote exams
    tauriMock.isTauri.mockReturnValue(true);
    await db.settings.put({
      key: "contentPackProfile",
      value: "personal-study",
    });
    const nativeFetch = mockFetch(
      new Map([
        [`${remoteBase}/n4/exams/index.json`, JSON.stringify(index)],
        [`${remoteBase}/n4/exams/${exam.id}.json`, body],
      ]),
    );
    expect(await loadExamIndex("n4")).toEqual({ ok: true, value: index });
    expect(await loadExamDocument("n4", index.exams[0])).toEqual({
      ok: true,
      value: exam,
    });
    expect(nativeFetch).toHaveBeenCalledTimes(2);
  });

  it("treats /packs/index.json?rev=1 as bundled under Tauri with VITE_PACK_PROFILE=public-open and blocks personal exams", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    vi.stubEnv("VITE_PACK_PROFILE", "public-open");
    const exam = sampleExam();
    const { sha256, index } = makeFixture(exam);
    await examStore.cacheIndex(index);
    await examStore.cacheExam(exam, sha256);
    await db.settings.put({
      key: "contentPackProfile",
      value: "personal-study",
    });

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await loadExamIndex("n4", "/packs/index.json?rev=1")).toEqual({
      ok: true,
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    expect(
      await loadExamDocument("n4", index.exams[0], "/packs/index.json?rev=1"),
    ).toEqual({
      ok: false,
      error: {
        code: "not-found",
        detail: "Public open build does not bundle copyrighted exams.",
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("short-circuits with 0 fetch calls when hasExamsHint is false and bypasses on forceRefresh", async () => {
    const exam = sampleExam();
    const { index } = makeFixture(exam);
    const fetchMock = mockFetch(
      new Map([["/packs/n4/exams/index.json", JSON.stringify(index)]]),
    );

    const hinted = await loadExamIndex("n4", "/packs", {
      hasExamsHint: false,
    });
    expect(hinted).toEqual({
      ok: true,
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Subsequent call without forceRefresh hits negative session cache
    const cachedNegative = await loadExamIndex("n4", "/packs");
    expect(cachedNegative).toEqual({
      ok: true,
      value: { level: "n4", version: "1.0.0", exams: [] },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // forceRefresh bypasses negative cache and loads fresh index
    const refreshed = await loadExamIndex("n4", "/packs", {
      forceRefresh: true,
    });
    expect(refreshed).toEqual({ ok: true, value: index });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches 404 not-found responses for 5 minutes and bypasses with forceRefresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    try {
      const fetch404 = vi.fn(
        async () => new Response("Not Found", { status: 404 }),
      );
      vi.stubGlobal("fetch", fetch404);

      const first = await loadExamIndex("n3", "/packs");
      expect(first).toMatchObject({ ok: false, error: { code: "not-found" } });
      expect(fetch404).toHaveBeenCalledTimes(1);

      // Within 5 minutes: served from negative cache, 0 network requests
      vi.setSystemTime(
        new Date("2026-12-10T00:00:00Z").getTime() +
          EMPTY_EXAM_INDEX_TTL_MS -
          1_000,
      );
      const second = await loadExamIndex("n3", "/packs");
      expect(second).toMatchObject({ ok: false, error: { code: "not-found" } });
      expect(fetch404).toHaveBeenCalledTimes(1);

      // forceRefresh bypasses negative cache
      const forced = await loadExamIndex("n3", "/packs", {
        forceRefresh: true,
      });
      expect(forced).toMatchObject({ ok: false, error: { code: "not-found" } });
      expect(fetch404).toHaveBeenCalledTimes(2);

      // After TTL expires: re-fetches automatically
      vi.setSystemTime(
        new Date("2026-12-10T00:00:00Z").getTime() +
          EMPTY_EXAM_INDEX_TTL_MS * 2 +
          1_000,
      );
      await loadExamIndex("n3", "/packs");
      expect(fetch404).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns warm Dexie cache immediately (SWR) and triggers onBackgroundUpdate only when remote changed", async () => {
    const initial = sampleExam("n4-2024-12", "Đề N4 12/2024");
    const updated = sampleExam("n4-2024-12", "Đề N4 12/2024 (mới)");
    const initialFixture = makeFixture(initial);
    const updatedFixture = makeFixture(updated);
    await examStore.cacheIndex(initialFixture.index);

    let resolveRemote!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveRemote = resolve;
          }),
      ),
    );

    const onBackgroundUpdate = vi.fn();
    const start = performance.now();
    const result = await loadExamIndex("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate,
    });
    const elapsedMs = performance.now() - start;

    expect(result).toEqual({ ok: true, value: initialFixture.index });
    expect(elapsedMs).toBeLessThan(200);
    expect(onBackgroundUpdate).not.toHaveBeenCalled();

    // Complete background fetch with updated index
    resolveRemote(
      new Response(JSON.stringify(updatedFixture.index), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await vi.waitFor(() => {
      expect(onBackgroundUpdate).toHaveBeenCalledWith({
        ok: true,
        value: updatedFixture.index,
      });
    });

    // If background fetch returns identical data, onBackgroundUpdate is NOT called
    mockFetch(
      new Map([
        ["/packs/n4/exams/index.json", JSON.stringify(updatedFixture.index)],
      ]),
    );
    const unchangedCb = vi.fn();
    const secondResult = await loadExamIndex("n4", "/packs", {
      preferCache: true,
      onBackgroundUpdate: unchangedCb,
    });
    expect(secondResult).toEqual({ ok: true, value: updatedFixture.index });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unchangedCb).not.toHaveBeenCalled();
  });

  it("returns pinnedSha256 cached exam document without switching mid-attempt", async () => {
    const v1 = sampleExam("n4-2024-12", "Bản 1");
    const v2 = sampleExam("n4-2024-12", "Bản 2");
    const f1 = makeFixture(v1);
    const f2 = makeFixture(v2);

    await examStore.cacheExam(v1, f1.sha256);
    await examStore.cacheIndex(f2.index);
    const fetchMock = mockFetch(
      new Map([
        ["/packs/n4/exams/index.json", JSON.stringify(f2.index)],
        [`/packs/n4/exams/${v2.id}.json`, f2.body],
      ]),
    );

    const refreshedIndex = await loadExamIndex("n4", "/packs", {
      forceRefresh: true,
    });
    expect(refreshedIndex).toEqual({ ok: true, value: f2.index });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const pinned = await loadExamDocument("n4", f2.index.exams[0], "/packs", {
      pinnedSha256: f1.sha256,
    });
    expect(pinned).toEqual({ ok: true, value: v1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Fail closed if pinnedSha256 is evicted and differs from latest index entry
    await examStore.clearCachedExams();
    const missingPinned = await loadExamDocument(
      "n4",
      f2.index.exams[0],
      "/packs",
      { pinnedSha256: f1.sha256 },
    );
    expect(missingPinned.ok).toBe(false);
    if (!missingPinned.ok) {
      expect(missingPinned.error.code).toBe("not-found");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Fetch URL includes SHA-versioned query string for Workbox cache-busting
    const fresh = await loadExamDocument("n4", f2.index.exams[0], "/packs");
    expect(fresh).toEqual({ ok: true, value: v2 });
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/packs/n4/exams/${v2.id}.json?v=${f2.sha256.slice(0, 16)}`,
      expect.any(Object),
    );
  });

  it("classifies terminal ExamLoadError codes as non-retryable and transient errors as retry-once", () => {
    for (const code of [
      "not-found",
      "schema",
      "duplicate-id",
      "hash-mismatch",
      "size-limit",
    ] as const) {
      expect(
        shouldRetryExamQuery(0, new ExamLoadError({ code, detail: code })),
      ).toBe(false);
    }
    for (const code of ["network", "timeout"] as const) {
      expect(
        shouldRetryExamQuery(0, new ExamLoadError({ code, detail: code })),
      ).toBe(true);
      expect(
        shouldRetryExamQuery(1, new ExamLoadError({ code, detail: code })),
      ).toBe(false);
    }
  });
});
