import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  ExamSourceHttpError,
  clearExamIndexNegativeCache,
  shouldRetryExamQuery,
} from "@/adapters/content-pack/examSource";
import { db } from "@/adapters/local-store/db";
import { examStore } from "@/adapters/local-store/exams";
import type { Level } from "@/core/content/types";
import type { ExamDocument, ExamIndex } from "@/core/exam/types";
import { GUEST_OWNER } from "@/core/progress";
import {
  QueryClient,
  QueryObserver,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  queryClient: null as QueryClient | null,
  lastOptions: null as UseQueryOptions<unknown, unknown> | null,
  lastMutationOptions: null as {
    mutationFn?: (input: unknown) => Promise<unknown>;
  } | null,
  auth: {
    session: null as { user: { id: string } } | null,
    authReady: true,
    waitForAuthReady: undefined as (() => Promise<string>) | undefined,
  },
  content: {
    level: "n4" as Level,
    available: ["n4", "n3"] as Level[],
    hasExamsByLevel: undefined as Partial<Record<Level, boolean>> | undefined,
    pack: {
      manifest: {
        level: "n4" as Level,
        version: "1.0.0",
        profile: "personal-study" as const,
        counts: {},
        sha256: {},
      },
    },
    status: "ready" as "loading" | "ready" | "error",
    setLevel: vi.fn(),
    retry: vi.fn(),
    preferenceSync: { pending: false, synced: false },
  },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => {
      if (!harness.queryClient) throw new Error("Test QueryClient not set");
      return harness.queryClient;
    },
    useQuery: (options: UseQueryOptions<unknown, unknown>) => {
      harness.lastOptions = options;
      const cached = harness.queryClient?.getQueryData(options.queryKey);
      return {
        data: cached,
        options,
      };
    },
    useMutation: (options: {
      mutationFn?: (input: unknown) => Promise<unknown>;
    }) => {
      harness.lastMutationOptions = options;
      return options;
    },
  };
});

vi.mock("@/hooks/useContent", () => ({
  useContent: () => harness.content,
}));

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => harness.auth,
}));

import {
  prefetchExamIndex,
  refreshExamIndex,
  useActiveExamAttempt,
  useExamAttempts,
  useExamDocument,
  useExamDraft,
  useExamIndex,
  useRecordExamAttempt,
  useSaveExamProgress,
} from "./useExams";

function makeExamFixture(
  id = "n4-2024-12",
  title = "Đề N4 12/2024",
  level: Level = "n4",
): { exam: ExamDocument; body: string; sha256: string; index: ExamIndex } {
  const exam: ExamDocument = {
    id,
    level,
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
  const body = JSON.stringify(exam);
  const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
  const index: ExamIndex = {
    level,
    version: "1.0.0",
    exams: [
      {
        id: exam.id,
        level,
        year: 2024,
        month: 12,
        code: "2024-12",
        title,
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        questionCounts: { vocab: 1, grammar_reading: 0, listening: 0 },
        totalQuestions: 1,
        totalDurationSeconds: 6900,
        sha256,
      },
    ],
  };
  return { exam, body, sha256, index };
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 10 * 60_000,
        refetchOnWindowFocus: false,
        retry: shouldRetryExamQuery,
        retryDelay: 0,
      },
    },
  });
}

function runObserverToSettled<T>(
  client: QueryClient,
  options: UseQueryOptions<unknown, unknown>,
): Promise<{
  status: "success" | "error";
  data: T | undefined;
  error: unknown;
}> {
  return new Promise((resolve) => {
    const observer = new QueryObserver(
      client,
      client.defaultQueryOptions(options),
    );
    const unsub = observer.subscribe((result) => {
      if (result.status === "success" || result.status === "error") {
        unsub();
        resolve({
          status: result.status,
          data: result.data as T | undefined,
          error: result.error,
        });
      }
    });
    const current = observer.getCurrentResult();
    if (
      (current.status === "success" || current.status === "error") &&
      !current.isFetching
    ) {
      unsub();
      resolve({
        status: current.status,
        data: current.data as T | undefined,
        error: current.error,
      });
    }
  });
}

beforeEach(async () => {
  harness.content.level = "n4";
  harness.content.hasExamsByLevel = undefined;
  harness.content.status = "ready";
  harness.auth.session = null;
  harness.auth.authReady = true;
  harness.auth.waitForAuthReady = undefined;
  harness.queryClient = createTestQueryClient();
  harness.lastOptions = null;
  harness.lastMutationOptions = null;
  vi.stubGlobal("navigator", { onLine: true });
  await db.open();
});

afterEach(async () => {
  clearExamIndexNegativeCache();
  harness.queryClient?.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.delete();
});

describe("useExams", () => {
  it("short-circuits useExamIndex with 0 fetches when hasExamsByLevel[level] is false", async () => {
    harness.content.level = "n3";
    harness.content.hasExamsByLevel = { n3: false };
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    useExamIndex();
    const res = await runObserverToSettled<ExamIndex>(
      harness.queryClient!,
      harness.lastOptions!,
    );

    expect(res.status).toBe("success");
    expect(res.data).toEqual({ level: "n3", version: "1.0.0", exams: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not retry terminal ExamSourceHttpError (not-found) in QueryClient", async () => {
    const fetch404 = vi.fn(
      async () => new Response("Not Found", { status: 404 }),
    );
    vi.stubGlobal("fetch", fetch404);

    useExamIndex();
    const res = await runObserverToSettled<ExamIndex>(
      harness.queryClient!,
      harness.lastOptions!,
    );

    expect(res.status).toBe("error");
    expect(res.error).toBeInstanceOf(ExamSourceHttpError);
    expect((res.error as ExamSourceHttpError).code).toBe("not-found");
    expect(fetch404).toHaveBeenCalledTimes(1);
  });

  it("retries transient network errors at most once in QueryClient", async () => {
    const fetch500 = vi.fn(
      async () => new Response("Server Error", { status: 500 }),
    );
    vi.stubGlobal("fetch", fetch500);

    useExamIndex();
    const res = await runObserverToSettled<ExamIndex>(
      harness.queryClient!,
      harness.lastOptions!,
    );

    expect(res.status).toBe("error");
    expect(fetch500).toHaveBeenCalledTimes(2);
  });

  it("updates query cache in background when warm Dexie SWR detects newer remote index", async () => {
    const v1 = makeExamFixture("n4-2024-12", "Bản 1");
    const v2 = makeExamFixture("n4-2024-12", "Bản 2");
    await examStore.cacheIndex(v1.index);

    let resolveRemote!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveRemote = resolve;
          }),
      ),
    );

    useExamIndex();
    const res = await runObserverToSettled<ExamIndex>(
      harness.queryClient!,
      harness.lastOptions!,
    );
    expect(res.data).toEqual(v1.index);

    resolveRemote(
      new Response(JSON.stringify(v2.index), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await vi.waitFor(() => {
      expect(
        harness.queryClient!.getQueryData([
          "exam-index",
          "personal-study",
          "n4",
        ]),
      ).toEqual(v2.index);
    });
  });

  it("skips prefetchExamIndex when hasExamsHint is false and prefetches when not false", async () => {
    const fixture = makeExamFixture();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(fixture.index), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = harness.queryClient!;
    await prefetchExamIndex(client, "n3", false);
    expect(fetchMock).not.toHaveBeenCalled();

    await prefetchExamIndex(client, "n4", true, "personal-study");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(["exam-index", "personal-study", "n4"])).toEqual(
      fixture.index,
    );
  });

  it("bypasses negative cache when refreshExamIndex is called manually", async () => {
    harness.content.hasExamsByLevel = { n4: false };
    const fixture = makeExamFixture("n4-2024-12", "Bản mới");
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(fixture.index), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    // Seed negative cache via hint
    useExamIndex();
    await runObserverToSettled<ExamIndex>(
      harness.queryClient!,
      harness.lastOptions!,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    // Manual refresh forces network fetch and updates cache
    const refreshed = await refreshExamIndex(
      harness.queryClient!,
      "n4",
      "personal-study",
    );
    expect(refreshed).toEqual(fixture.index);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps staleTime: 0 on local Dexie draft and attempt queries so remounts never read stale data", async () => {
    const client = harness.queryClient!;

    // 1. First read while no draft exists
    useExamDraft("n4-2024-12");
    const draftOpts = harness.lastOptions!;
    expect(draftOpts.staleTime).toBe(0);
    const first = await runObserverToSettled(client, draftOpts);
    expect(first.data).toBeNull();

    // 2. Write draft directly to Dexie
    const draft = {
      owner: GUEST_OWNER,
      level: "n4" as const,
      examId: "n4-2024-12",
      attemptId: "att-1",
      activeIndex: 0,
      answers: { "n4-2024-12-q1": 2 },
      startedAtMs: { vocab: Date.now() },
      deadlineMs: { vocab: Date.now() + 600_000 },
      listeningScriptMode: false,
      savedAt: "2026-12-10T00:01:00.000Z",
    };
    await examStore.saveDraft(draft);

    // 3. Remounting a new QueryObserver within global 60s staleTime must refetch fresh draft
    const remounted = await new Promise<typeof draft | null>((resolve) => {
      const observer = new QueryObserver(
        client,
        client.defaultQueryOptions(draftOpts),
      );
      const unsub = observer.subscribe((result) => {
        if (!result.isFetching && result.data !== null) {
          unsub();
          resolve(result.data as typeof draft | null);
        }
      });
    });
    expect(remounted?.answers).toEqual({ "n4-2024-12-q1": 2 });

    // Also verify useExamAttempts and useActiveExamAttempt declare staleTime: 0
    useExamAttempts("n4-2024-12");
    expect(harness.lastOptions?.staleTime).toBe(0);

    useActiveExamAttempt("n4-2024-12");
    expect(harness.lastOptions?.staleTime).toBe(0);
  });

  it("supports useExamDocument(level, id, { pinnedSha256 }) and backward-compatible 1-arg / 2-arg calls", async () => {
    const v1 = makeExamFixture("n4-2024-12", "Bản 1");
    const v2 = makeExamFixture("n4-2024-12", "Bản 2");
    await examStore.cacheIndex(v2.index);
    await examStore.cacheExam(v1.exam, v1.sha256);
    harness.queryClient!.setQueryData(
      ["exam-index", "personal-study", "n4"],
      v2.index,
    );

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    // 3-arg call with pinnedSha256
    useExamDocument("n4", "n4-2024-12", { pinnedSha256: v1.sha256 });
    const pinnedRes = await runObserverToSettled<ExamDocument>(
      harness.queryClient!,
      harness.lastOptions!,
    );
    expect(pinnedRes.status).toBe("success");
    expect(pinnedRes.data?.title).toBe("Bản 1");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Backward-compatible 1-arg call with options
    useExamDocument("n4-2024-12", { pinnedSha256: v1.sha256 });
    expect(harness.lastOptions?.queryKey).toEqual([
      "exam-document",
      "personal-study",
      "n4",
      "n4-2024-12",
      v1.sha256,
    ]);

    // Backward-compatible 2-arg (level, id) call without options
    useExamDocument("n4", "n4-2024-12");
    expect(harness.lastOptions?.queryKey).toEqual([
      "exam-document",
      "personal-study",
      "n4",
      "n4-2024-12",
      v2.sha256,
    ]);
  });

  it("blocks draft and attempt queries from running or reading GUEST_OWNER while !authReady", async () => {
    harness.auth.session = null;
    harness.auth.authReady = false;

    const loadDraftSpy = vi.spyOn(examStore, "loadDraft");
    const getActiveSpy = vi.spyOn(examStore, "getActiveAttempt");
    const listAttemptsSpy = vi.spyOn(examStore, "listAttempts");

    useExamDraft("n4-2024-12");
    expect(harness.lastOptions?.enabled).toBe(false);
    expect(harness.lastOptions?.queryKey).toEqual([
      "exam-draft",
      "__pending__",
      "n4",
      "n4-2024-12",
    ]);

    useActiveExamAttempt("n4-2024-12");
    expect(harness.lastOptions?.enabled).toBe(false);
    expect(harness.lastOptions?.queryKey).toEqual([
      "exam-attempts",
      "__pending__",
      "n4",
      "n4-2024-12",
      "active",
    ]);

    useExamAttempts("n4-2024-12");
    expect(harness.lastOptions?.enabled).toBe(false);
    expect(harness.lastOptions?.queryKey).toEqual([
      "exam-attempts",
      "__pending__",
      "n4",
      "n4-2024-12",
    ]);

    // Mounting an observer while enabled: false must not hit Dexie
    const observer = new QueryObserver(
      harness.queryClient!,
      harness.queryClient!.defaultQueryOptions(harness.lastOptions!),
    );
    const unsub = observer.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    unsub();

    expect(loadDraftSpy).not.toHaveBeenCalled();
    expect(getActiveSpy).not.toHaveBeenCalled();
    expect(listAttemptsSpy).not.toHaveBeenCalled();
  });

  it("awaits waitForAuthReady before writing attempts in mutations when !authReady", async () => {
    harness.auth.session = null;
    harness.auth.authReady = false;
    harness.auth.waitForAuthReady = vi.fn(async () => "user-settled-42");

    useRecordExamAttempt();
    const recordFn = harness.lastMutationOptions!.mutationFn!;
    const saved = (await recordFn({
      examId: "n4-2024-12",
      totalScore: 1,
      totalQuestions: 1,
      sections: [
        {
          key: "vocab",
          status: "submitted",
          score: 1,
          total: 1,
          elapsedSeconds: 10,
        },
        {
          key: "grammar_reading",
          status: "skipped",
          score: 0,
          total: 0,
          elapsedSeconds: 0,
        },
        {
          key: "listening",
          status: "skipped",
          score: 0,
          total: 0,
          elapsedSeconds: 0,
        },
      ],
      answers: { "n4-2024-12-q1": 0 },
    })) as { owner: string };

    expect(harness.auth.waitForAuthReady).toHaveBeenCalledTimes(1);
    expect(saved.owner).toBe("user-settled-42");

    useSaveExamProgress();
    const saveFn = harness.lastMutationOptions!.mutationFn!;
    const updated = (await saveFn({
      id: "11111111-1111-4111-8111-111111111111",
      owner: GUEST_OWNER,
      level: "n4",
      examId: "n4-2024-12",
      status: "in_progress",
      attemptNumber: 2,
      startedAt: "2026-12-10T10:00:00.000Z",
      completedAt: null,
      updatedAt: "2026-12-10T10:01:00.000Z",
      totalScore: 1,
      totalQuestions: 1,
      sections: [
        {
          key: "vocab",
          status: "submitted",
          score: 1,
          total: 1,
          elapsedSeconds: 10,
          submittedAt: "2026-12-10T10:01:00.000Z",
        },
        {
          key: "grammar_reading",
          status: "pending",
          score: 0,
          total: 0,
          elapsedSeconds: 0,
          submittedAt: null,
        },
        {
          key: "listening",
          status: "pending",
          score: 0,
          total: 0,
          elapsedSeconds: 0,
          submittedAt: null,
        },
      ],
      answers: { "n4-2024-12-q1": 0 },
    })) as { owner: string };

    expect(updated.owner).toBe("user-settled-42");
  });
});
