import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { createSupabaseProgressRemote } from ".";
import type { ProgressRow } from "../../core/progress";

const owner = "10a99891-7c81-46e4-abcd-2b9095c49de1";
const attemptId = "bb08258f-378c-4052-9f95-2cab971b8cd4";
const time = "2026-11-22T01:00:00.123456+00:00";

function setup(rows: unknown[] = []) {
  const requests: Request[] = [];
  const client = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        return Response.json(request.method === "GET" ? rows : null);
      },
    },
  });
  return { remote: createSupabaseProgressRemote(client), requests };
}

it("uses the owner's composite query with the exact timestamp and escaped item key", async () => {
  const item = 'a,"(bc)\\d';
  const { remote, requests } = setup([
    {
      user_id: owner,
      item_id: "later",
      level: "n4",
      client_updated_at: time,
      server_updated_at: time,
      known: false,
    },
  ]);
  const page = await remote.pull(
    owner,
    "card_status",
    { id: item, serverUpdatedAt: time },
    10,
    new AbortController().signal,
  );
  expect(page[0].cursor).toEqual({ id: "later", serverUpdatedAt: time });
  const { searchParams } = new URL(requests[0].url);
  expect(searchParams.get("user_id")).toBe(`eq.${owner}`);
  expect(searchParams.get("order")).toBe("server_updated_at.asc,item_id.asc");
  expect(searchParams.get("limit")).toBe("10");
  expect(searchParams.get("or")).toBe(
    `(server_updated_at.gt."${time}",and(server_updated_at.eq."${time}",item_id.gt."a,\\"(bc)\\\\d"))`,
  );
});

it("coalesces state upserts and sends immutable reading attempts with the SQL wire keys", async () => {
  const { remote, requests } = setup();
  const card = {
    owner,
    level: "n4",
    id: "card",
    updatedAt: time,
    kind: "card_status",
    known: true,
  } as const;
  const rows: ProgressRow[] = [
    card,
    { ...card, known: false, updatedAt: "2026-11-22T01:00:00.123457Z" },
    { ...card, level: "n3" },
    {
      owner,
      level: "n3",
      id: attemptId,
      updatedAt: time,
      kind: "reading_attempts",
      passageId: "passage",
      score: 1,
      total: 2,
    },
  ];
  const signal = new AbortController().signal;
  await expect(
    remote.push(
      "other",
      rows.map((row) => ({ owner, row, opId: row.id })),
      signal,
    ),
  ).rejects.toThrow("scope mismatch");
  expect(requests).toHaveLength(0);
  await remote.push(
    owner,
    rows.map((row) => ({ owner, row, opId: row.id })),
    signal,
  );
  const byTable = (table: string) =>
    requests.find((request) =>
      new URL(request.url).pathname.endsWith(`/${table}`),
    )!;
  const state = byTable("card_status");
  expect(new URL(state.url).searchParams.get("on_conflict")).toBe(
    "user_id,level,item_id",
  );
  expect(state.headers.get("prefer")).toContain("resolution=merge-duplicates");
  expect(await state.json()).toEqual([
    {
      user_id: owner,
      level: "n4",
      item_id: "card",
      known: false,
      client_updated_at: rows[1].updatedAt,
    },
    {
      user_id: owner,
      level: "n3",
      item_id: "card",
      known: true,
      client_updated_at: time,
    },
  ]);
  const attempt = byTable("reading_attempts");
  expect(new URL(attempt.url).searchParams.get("on_conflict")).toBe("id");
  expect(attempt.headers.get("prefer")).toContain(
    "resolution=ignore-duplicates",
  );
  expect(await attempt.json()).toEqual([
    {
      user_id: owner,
      id: attemptId,
      item_id: "passage",
      level: "n3",
      score: 1,
      total: 2,
      client_updated_at: time,
    },
  ]);
});

it("pushes exam_attempts with merge-duplicates on id and pulls using id cursor column", async () => {
  const examRow1: Extract<ProgressRow, { kind: "exam_attempts" }> = {
    owner,
    level: "n4",
    id: attemptId,
    kind: "exam_attempts",
    examId: "n4-2024-12",
    status: "in_progress",
    attemptNumber: 1,
    startedAt: "2026-11-27T07:45:00.000Z",
    completedAt: null,
    updatedAt: "2026-11-27T08:00:00.000Z",
    totalScore: 24,
    totalQuestions: 85,
    sections: [
      {
        key: "vocab",
        status: "submitted",
        score: 24,
        total: 28,
        elapsedSeconds: 900,
        submittedAt: "2026-11-27T08:00:00.000Z",
      },
      {
        key: "grammar_reading",
        status: "pending",
        score: 0,
        total: 29,
        elapsedSeconds: 0,
        submittedAt: null,
      },
      {
        key: "listening",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
    ],
    answers: { "q-1": 2 },
  };
  const examRow2: Extract<ProgressRow, { kind: "exam_attempts" }> = {
    ...examRow1,
    updatedAt: "2026-11-27T08:30:00.000Z",
    totalScore: 44,
    sections: [
      examRow1.sections[0],
      {
        key: "grammar_reading",
        status: "submitted",
        score: 20,
        total: 29,
        elapsedSeconds: 1800,
        submittedAt: "2026-11-27T08:30:00.000Z",
      },
      examRow1.sections[2],
    ],
    answers: { "q-1": 2, "q-2": 1 },
  };

  const { remote, requests } = setup([
    {
      id: attemptId,
      user_id: owner,
      level: "n4",
      exam_id: "n4-2024-12",
      status: "in_progress",
      attempt_number: 1,
      total_score: 44,
      total_questions: 85,
      sections: examRow2.sections,
      answers: examRow2.answers,
      started_at: examRow2.startedAt,
      completed_at: null,
      client_updated_at: examRow2.updatedAt,
      server_updated_at: time,
    },
  ]);

  const signal = new AbortController().signal;
  await remote.push(
    owner,
    [
      { opId: "op-1", owner, row: examRow1 },
      { opId: "op-2", owner, row: examRow2 },
    ],
    signal,
  );

  const pushReq = requests.find((r) =>
    new URL(r.url).pathname.endsWith("/exam_attempts"),
  )!;
  expect(new URL(pushReq.url).searchParams.get("on_conflict")).toBe("id");
  expect(pushReq.headers.get("prefer")).toContain(
    "resolution=merge-duplicates",
  );
  expect(await pushReq.json()).toEqual([
    {
      id: attemptId,
      user_id: owner,
      level: "n4",
      exam_id: "n4-2024-12",
      status: "in_progress",
      attempt_number: 1,
      total_score: 44,
      total_questions: 85,
      sections: examRow2.sections,
      answers: examRow2.answers,
      started_at: examRow2.startedAt,
      completed_at: null,
      client_updated_at: examRow2.updatedAt,
    },
  ]);

  const pulled = await remote.pull(
    owner,
    "exam_attempts",
    { id: attemptId, serverUpdatedAt: time },
    10,
    signal,
  );
  expect(pulled).toHaveLength(1);
  expect(pulled[0].row).toEqual(examRow2);
  expect(pulled[0].cursor).toEqual({ id: attemptId, serverUpdatedAt: time });
  const pullUrl = new URL(requests[requests.length - 1].url);
  expect(pullUrl.searchParams.get("order")).toBe(
    "server_updated_at.asc,id.asc",
  );
  expect(pullUrl.searchParams.get("or")).toBe(
    `(server_updated_at.gt."${time}",and(server_updated_at.eq."${time}",id.gt."${attemptId}"))`,
  );
});

function makeExamAttemptRow(
  overrides: Partial<Extract<ProgressRow, { kind: "exam_attempts" }>> = {},
): Extract<ProgressRow, { kind: "exam_attempts" }> {
  return {
    owner,
    level: "n4",
    id: attemptId,
    kind: "exam_attempts",
    examId: "n4-2024-12",
    status: "in_progress",
    attemptNumber: 1,
    startedAt: "2026-11-27T07:45:00.000Z",
    completedAt: null,
    updatedAt: "2026-11-27T08:00:00.000Z",
    totalScore: 24,
    totalQuestions: 85,
    sections: [
      {
        key: "vocab",
        status: "submitted",
        score: 24,
        total: 28,
        elapsedSeconds: 900,
        submittedAt: "2026-11-27T08:00:00.000Z",
      },
      {
        key: "grammar_reading",
        status: "pending",
        score: 0,
        total: 29,
        elapsedSeconds: 0,
        submittedAt: null,
      },
      {
        key: "listening",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
    ],
    answers: { "q-1": 2 },
    ...overrides,
  };
}

function toRemoteWire(
  row: Extract<ProgressRow, { kind: "exam_attempts" }>,
  serverUpdatedAt = time,
) {
  return {
    id: row.id,
    user_id: row.owner,
    level: row.level,
    exam_id: row.examId,
    status: row.status,
    attempt_number: row.attemptNumber,
    total_score: row.totalScore,
    total_questions: row.totalQuestions,
    sections: row.sections,
    answers: row.answers,
    started_at: row.startedAt,
    completed_at: row.completedAt,
    client_updated_at: row.updatedAt,
    server_updated_at: serverUpdatedAt,
  };
}

function setupHandler(
  handler: (request: Request, url: URL) => Promise<Response> | Response,
) {
  const requests: Request[] = [];
  const client = createClient("https://sync.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        return handler(request, new URL(request.url));
      },
    },
  });
  return { remote: createSupabaseProgressRemote(client), requests };
}

it("treats 23514 on an already-completed exam_attempts retry as converged without updating", async () => {
  const completedRow = makeExamAttemptRow({
    status: "completed",
    completedAt: "2026-11-27T08:40:00.000Z",
    updatedAt: "2026-11-27T08:40:00.000Z",
    totalScore: 50,
    sections: [
      {
        key: "vocab",
        status: "submitted",
        score: 24,
        total: 28,
        elapsedSeconds: 900,
        submittedAt: "2026-11-27T08:00:00.000Z",
      },
      {
        key: "grammar_reading",
        status: "submitted",
        score: 26,
        total: 29,
        elapsedSeconds: 2400,
        submittedAt: "2026-11-27T08:30:00.000Z",
      },
      {
        key: "listening",
        status: "skipped",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: "2026-11-27T08:40:00.000Z",
      },
    ],
    answers: { "q-1": 2, "q-2": 1 },
  });

  const { remote, requests } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(
        {
          code: "23514",
          message: "Completed exam attempt is immutable",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    }
    if (
      request.method === "GET" &&
      url.searchParams.get("id") === `eq.${attemptId}`
    ) {
      return Response.json([toRemoteWire(completedRow)]);
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  await expect(
    remote.push(
      owner,
      [{ opId: "op-retry", owner, row: completedRow }],
      new AbortController().signal,
    ),
  ).resolves.toBeUndefined();

  expect(requests.map((r) => r.method)).toEqual(["POST", "GET"]);
});

it("resolves 23514 section regression conflict by merging remote and local monotonically and preserving locked remote sections", async () => {
  const remoteInProgress = makeExamAttemptRow({
    updatedAt: "2026-11-27T08:05:00.000Z",
    totalScore: 25,
    sections: [
      {
        key: "vocab",
        status: "submitted",
        score: 25,
        total: 28,
        elapsedSeconds: 950,
        submittedAt: "2026-11-27T08:05:00.000Z",
      },
      {
        key: "grammar_reading",
        status: "pending",
        score: 0,
        total: 29,
        elapsedSeconds: 0,
        submittedAt: null,
      },
      {
        key: "listening",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
    ],
    answers: { "q-1": 2 },
  });

  // Device B has earlier vocab timestamp/score (08:00, score 20) + submitted grammar_reading
  const localStaleAndNewerSec2 = makeExamAttemptRow({
    updatedAt: "2026-11-27T08:30:00.000Z",
    totalScore: 40,
    sections: [
      {
        key: "vocab",
        status: "submitted",
        score: 20,
        total: 28,
        elapsedSeconds: 800,
        submittedAt: "2026-11-27T08:00:00.000Z",
      },
      {
        key: "grammar_reading",
        status: "submitted",
        score: 20,
        total: 29,
        elapsedSeconds: 1800,
        submittedAt: "2026-11-27T08:30:00.000Z",
      },
      {
        key: "listening",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
    ],
    answers: { "q-1": 0, "q-2": 1 },
  });

  let patchedBody: Record<string, unknown> | undefined;
  const { remote, requests } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(
        {
          code: "23514",
          message: "Exam section status cannot regress",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    }
    if (
      request.method === "GET" &&
      url.searchParams.get("id") === `eq.${attemptId}`
    ) {
      return Response.json([toRemoteWire(remoteInProgress)]);
    }
    if (request.method === "PATCH") {
      patchedBody = (await request.json()) as Record<string, unknown>;
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  await remote.push(
    owner,
    [{ opId: "op-b", owner, row: localStaleAndNewerSec2 }],
    new AbortController().signal,
  );

  expect(requests.map((r) => r.method)).toEqual(["POST", "GET", "PATCH"]);
  expect(patchedBody).toMatchObject({
    id: attemptId,
    user_id: owner,
    status: "in_progress",
    total_score: 45,
    answers: { "q-1": 2, "q-2": 1 },
    sections: [
      remoteInProgress.sections[0],
      localStaleAndNewerSec2.sections[1],
      remoteInProgress.sections[2],
    ],
  });
});

it("resolves 23505 parallel in_progress conflict onto the remote attempt id and attempt_number", async () => {
  const remoteId = "11111111-2222-4333-8444-555555555555";
  const localOtherId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  const remoteRow = makeExamAttemptRow({
    id: remoteId,
    attemptNumber: 2,
    totalScore: 24,
    answers: { "q-1": 2 },
  });
  const localRow = makeExamAttemptRow({
    id: localOtherId,
    attemptNumber: 1,
    updatedAt: "2026-11-27T08:30:00.000Z",
    totalScore: 20,
    sections: [
      {
        key: "vocab",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
      {
        key: "grammar_reading",
        status: "submitted",
        score: 20,
        total: 29,
        elapsedSeconds: 1800,
        submittedAt: "2026-11-27T08:30:00.000Z",
      },
      {
        key: "listening",
        status: "pending",
        score: 0,
        total: 28,
        elapsedSeconds: 0,
        submittedAt: null,
      },
    ],
    answers: { "q-2": 1 },
  });

  let patchedUrl = "";
  let patchedBody: Record<string, unknown> | undefined;
  const { remote, requests } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(
        {
          code: "23505",
          message:
            'duplicate key value violates unique constraint "exam_attempts_one_in_progress_idx"',
          details: null,
          hint: null,
        },
        { status: 409 },
      );
    }
    if (request.method === "GET") {
      if (url.searchParams.get("id") === `eq.${localOtherId}`) {
        return Response.json([]);
      }
      if (
        url.searchParams.get("exam_id") === "eq.n4-2024-12" &&
        url.searchParams.get("status") === "eq.in_progress"
      ) {
        return Response.json([toRemoteWire(remoteRow)]);
      }
    }
    if (request.method === "PATCH") {
      patchedUrl = url.toString();
      patchedBody = (await request.json()) as Record<string, unknown>;
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  await remote.push(
    owner,
    [{ opId: "op-c", owner, row: localRow }],
    new AbortController().signal,
  );

  expect(requests.map((r) => r.method)).toEqual([
    "POST",
    "GET",
    "GET",
    "PATCH",
  ]);
  expect(patchedUrl).toContain(`id=eq.${remoteId}`);
  expect(patchedBody).toMatchObject({
    id: remoteId,
    attempt_number: 2,
    total_score: 44,
    answers: { "q-1": 2, "q-2": 1 },
  });
});

it("stops cleanly when 23505 remote row completes concurrently during conflict update and rethrows genuine 23514 validation errors", async () => {
  const remoteId = "11111111-2222-4333-8444-555555555555";
  const localOtherId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const remoteInProgress = makeExamAttemptRow({ id: remoteId });
  const remoteCompleted = makeExamAttemptRow({
    id: remoteId,
    status: "completed",
    completedAt: "2026-11-27T08:40:00.000Z",
    sections: remoteInProgress.sections.map((s) => ({
      ...s,
      status: "submitted",
      submittedAt: "2026-11-27T08:40:00.000Z",
    })),
  });
  const localRow = makeExamAttemptRow({ id: localOtherId });

  let patchAttempts = 0;
  const { remote } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(
        { code: "23505", message: "duplicate", details: null, hint: null },
        { status: 409 },
      );
    }
    if (request.method === "GET") {
      if (url.searchParams.get("id") === `eq.${localOtherId}`) {
        return Response.json([]);
      }
      if (url.searchParams.get("id") === `eq.${remoteId}`) {
        return Response.json([toRemoteWire(remoteCompleted)]);
      }
      return Response.json([toRemoteWire(remoteInProgress)]);
    }
    if (request.method === "PATCH") {
      patchAttempts += 1;
      return Response.json(
        {
          code: "23514",
          message: "Completed exam attempt is immutable",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    }
    throw new Error(`Unexpected ${request.method}`);
  });

  await expect(
    remote.push(
      owner,
      [{ opId: "op-race", owner, row: localRow }],
      new AbortController().signal,
    ),
  ).resolves.toBeUndefined();
  expect(patchAttempts).toBe(1);

  const { remote: validationRemote } = setupHandler(async (request) => {
    if (request.method === "POST") {
      return Response.json(
        {
          code: "23514",
          message: "new row violates check constraint",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    }
    if (request.method === "GET") {
      return Response.json([]);
    }
    throw new Error(`Unexpected ${request.method}`);
  });

  await expect(
    validationRemote.push(
      owner,
      [{ opId: "op-invalid", owner, row: localRow }],
      new AbortController().signal,
    ),
  ).resolves.toEqual({
    acceptedOpIds: [],
    rejectedOpIds: ["op-invalid"],
    rejected: [
      {
        opId: "op-invalid",
        code: "23514",
        message: "new row violates check constraint",
      },
    ],
  });
});

it("still pushes remaining batch exam_attempts rows when another row in the same batch conflicts", async () => {
  const secondId = "22222222-3333-4444-8555-666666666666";
  const completedRow = makeExamAttemptRow({
    status: "completed",
    completedAt: "2026-11-27T08:40:00.000Z",
  });
  const secondRow = makeExamAttemptRow({
    id: secondId,
    examId: "n4-2024-07",
  });

  const postedIds: string[][] = [];
  const { remote } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      const body = (await request.json()) as Array<{ id: string }>;
      postedIds.push(body.map((item) => item.id));
      if (body.some((item) => item.id === attemptId)) {
        return Response.json(
          {
            code: "23514",
            message: "Completed exam attempt is immutable",
            details: null,
            hint: null,
          },
          { status: 400 },
        );
      }
      return Response.json(null);
    }
    if (
      request.method === "GET" &&
      url.searchParams.get("id") === `eq.${attemptId}`
    ) {
      return Response.json([toRemoteWire(completedRow)]);
    }
    throw new Error(`Unexpected ${request.method}`);
  });

  await remote.push(
    owner,
    [
      { opId: "op-1", owner, row: completedRow },
      { opId: "op-2", owner, row: secondRow },
    ],
    new AbortController().signal,
  );

  expect(postedIds).toEqual([[attemptId, secondId], [attemptId], [secondId]]);
});

it("retries upsert cleanly when 23505 clears before conflict lookup", async () => {
  const localRow = makeExamAttemptRow({
    id: "cccccccc-dddd-4eee-8fff-111111111111",
    attemptNumber: 2,
  });
  let postCalls = 0;
  const { remote, requests } = setupHandler(async (request) => {
    if (request.method === "POST") {
      postCalls += 1;
      if (postCalls === 1) {
        return Response.json(
          { code: "23505", message: "duplicate", details: null, hint: null },
          { status: 409 },
        );
      }
      return Response.json(null);
    }
    if (request.method === "GET") {
      return Response.json([]);
    }
    throw new Error(`Unexpected ${request.method}`);
  });

  await expect(
    remote.push(
      owner,
      [{ opId: "op-retry-insert", owner, row: localRow }],
      new AbortController().signal,
    ),
  ).resolves.toBeUndefined();
  expect(requests.map((r) => r.method)).toEqual(["POST", "GET", "GET", "POST"]);
});

it("pushes srs_cards with LWW merge-duplicates and srs_reviews with append-only ignore-duplicates, and pulls both", async () => {
  const reviewId = "60000000-0000-4000-8000-000000000001";
  const cardRow: ProgressRow = {
    owner,
    level: "n4",
    id: "vocab:vocab-001",
    kind: "srs_cards",
    cardType: "vocab",
    itemId: "vocab-001",
    state: 2,
    stability: 4.5,
    difficulty: 5.1,
    reps: 2,
    lapses: 0,
    dueAt: "2026-12-01T08:00:00.000Z",
    lastReviewAt: "2026-11-27T08:00:00.000Z",
    updatedAt: "2026-11-27T08:00:00.000Z",
  };
  const reviewRow: ProgressRow = {
    owner,
    level: "n4",
    id: reviewId,
    kind: "srs_reviews",
    cardType: "vocab",
    itemId: "vocab-001",
    rating: 3,
    stateBefore: 0,
    stateAfter: 2,
    stabilityAfter: 4.5,
    difficultyAfter: 5.1,
    durationMs: 1400,
    updatedAt: "2026-11-27T08:00:00.000Z",
  };

  const { remote, requests } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(null);
    }
    if (url.pathname.endsWith("/srs_cards")) {
      return Response.json([
        {
          user_id: owner,
          level: "n4",
          card_type: "vocab",
          item_id: "vocab-001",
          state: 2,
          stability: 4.5,
          difficulty: 5.1,
          reps: 2,
          lapses: 0,
          due_at: "2026-12-01T08:00:00.000Z",
          last_review_at: "2026-11-27T08:00:00.000Z",
          client_updated_at: "2026-11-27T08:00:00.000Z",
          server_updated_at: time,
        },
      ]);
    }
    if (url.pathname.endsWith("/srs_reviews")) {
      return Response.json([
        {
          id: reviewId,
          user_id: owner,
          level: "n4",
          card_type: "vocab",
          item_id: "vocab-001",
          rating: 3,
          state_before: 0,
          state_after: 2,
          stability_after: 4.5,
          difficulty_after: 5.1,
          duration_ms: 1400,
          client_updated_at: "2026-11-27T08:00:00.000Z",
          server_updated_at: time,
        },
      ]);
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  const signal = new AbortController().signal;
  await remote.push(
    owner,
    [
      { opId: "op-srs-card", owner, row: cardRow },
      { opId: "op-srs-review", owner, row: reviewRow },
    ],
    signal,
  );

  const cardPush = requests.find(
    (r) =>
      r.method === "POST" && new URL(r.url).pathname.endsWith("/srs_cards"),
  )!;
  expect(new URL(cardPush.url).searchParams.get("on_conflict")).toBe(
    "user_id,level,card_type,item_id",
  );
  expect(cardPush.headers.get("prefer")).toContain(
    "resolution=merge-duplicates",
  );

  const reviewPush = requests.find(
    (r) =>
      r.method === "POST" && new URL(r.url).pathname.endsWith("/srs_reviews"),
  )!;
  expect(new URL(reviewPush.url).searchParams.get("on_conflict")).toBe("id");
  expect(reviewPush.headers.get("prefer")).toContain(
    "resolution=ignore-duplicates",
  );

  const pulledCards = await remote.pull(
    owner,
    "srs_cards",
    { id: "vocab-000", serverUpdatedAt: time },
    10,
    signal,
  );
  expect(pulledCards).toHaveLength(1);
  expect(pulledCards[0].row).toEqual(cardRow);
  expect(pulledCards[0].cursor).toEqual({
    id: "vocab-001",
    serverUpdatedAt: time,
  });
  const cardPullUrl = new URL(requests[requests.length - 1].url);
  expect(cardPullUrl.searchParams.get("order")).toBe(
    "server_updated_at.asc,item_id.asc",
  );

  const pulledReviews = await remote.pull(
    owner,
    "srs_reviews",
    { id: reviewId, serverUpdatedAt: time },
    10,
    signal,
  );
  expect(pulledReviews).toHaveLength(1);
  expect(pulledReviews[0].row).toEqual(reviewRow);
  expect(pulledReviews[0].cursor).toEqual({
    id: reviewId,
    serverUpdatedAt: time,
  });
});

it("pushes user_mnemonics with merge-duplicates on user_id,level,kanji_id and pulls with kanji_id cursor", async () => {
  const mnemonicRow: Extract<ProgressRow, { kind: "user_mnemonics" }> = {
    owner,
    level: "n4",
    kind: "user_mnemonics",
    id: "kanji-01",
    kanjiId: "kanji-01",
    mnemonic: "Người dưới mái nhà ăn cơm",
    deleted: false,
    updatedAt: time,
  };
  const { remote, requests } = setup([
    {
      user_id: owner,
      level: "n4",
      kanji_id: "kanji-01",
      mnemonic: "Người dưới mái nhà ăn cơm",
      deleted: false,
      client_updated_at: time,
      server_updated_at: time,
    },
  ]);
  const signal = new AbortController().signal;
  await remote.push(
    owner,
    [{ owner, opId: "op-m1", row: mnemonicRow }],
    signal,
  );

  const pushReq = requests.find(
    (r) =>
      r.method === "POST" &&
      new URL(r.url).pathname.endsWith("/user_mnemonics"),
  )!;
  expect(new URL(pushReq.url).searchParams.get("on_conflict")).toBe(
    "user_id,level,kanji_id",
  );
  expect(pushReq.headers.get("prefer")).toContain(
    "resolution=merge-duplicates",
  );
  expect(await pushReq.json()).toEqual([
    {
      user_id: owner,
      level: "n4",
      kanji_id: "kanji-01",
      mnemonic: "Người dưới mái nhà ăn cơm",
      deleted: false,
      client_updated_at: time,
    },
  ]);

  const pulled = await remote.pull(
    owner,
    "user_mnemonics",
    { id: "kanji-00", serverUpdatedAt: time },
    10,
    signal,
  );
  expect(pulled).toHaveLength(1);
  expect(pulled[0].row).toEqual(mnemonicRow);
  expect(pulled[0].cursor).toEqual({
    id: "kanji-01",
    serverUpdatedAt: time,
  });
  const pullUrl = new URL(requests[requests.length - 1].url);
  expect(pullUrl.searchParams.get("order")).toBe(
    "server_updated_at.asc,kanji_id.asc",
  );
  expect(pullUrl.searchParams.get("or")).toContain("kanji_id.gt.");
});

it("pushes notebooks before notebook_items without level column and pulls with id cursor", async () => {
  const notebookId = "61000000-0000-4000-8000-000000000001";
  const itemId = "62000000-0000-4000-8000-000000000001";
  const notebookRow: Extract<ProgressRow, { kind: "notebooks" }> = {
    owner,
    kind: "notebooks",
    id: notebookId,
    title: "Bài 38",
    description: "Từ hay quên",
    deletedAt: null,
    updatedAt: time,
  };
  const itemRow: Extract<ProgressRow, { kind: "notebook_items" }> = {
    owner,
    kind: "notebook_items",
    id: itemId,
    notebookId,
    itemType: "vocab",
    itemRefId: "vocab-01",
    front: "届ける",
    reading: "とどける",
    hanViet: "GIỚI",
    meaning: "giao đến",
    note: "",
    payload: { lesson: 38 },
    deletedAt: null,
    updatedAt: time,
  };

  const { remote, requests } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      return Response.json(null);
    }
    if (url.pathname.endsWith("/notebooks")) {
      return Response.json([
        {
          id: notebookId,
          user_id: owner,
          title: "Bài 38",
          description: "Từ hay quên",
          deleted_at: null,
          client_updated_at: time,
          server_updated_at: time,
        },
      ]);
    }
    if (url.pathname.endsWith("/notebook_items")) {
      return Response.json([
        {
          id: itemId,
          user_id: owner,
          notebook_id: notebookId,
          item_type: "vocab",
          item_ref_id: "vocab-01",
          front: "届ける",
          reading: "とどける",
          han_viet: "GIỚI",
          meaning: "giao đến",
          note: "",
          payload: { lesson: 38 },
          deleted_at: null,
          client_updated_at: time,
          server_updated_at: time,
        },
      ]);
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  const signal = new AbortController().signal;
  // Pass item BEFORE notebook in outbox to verify PROGRESS_KINDS ordering pushes parent first.
  await remote.push(
    owner,
    [
      { owner, opId: "op-item", row: itemRow },
      { owner, opId: "op-nb", row: notebookRow },
    ],
    signal,
  );

  const postPaths = requests
    .filter((r) => r.method === "POST")
    .map((r) => new URL(r.url).pathname);
  expect(postPaths[0].endsWith("/notebooks")).toBe(true);
  expect(postPaths[1].endsWith("/notebook_items")).toBe(true);

  const nbPush = requests[0];
  expect(new URL(nbPush.url).searchParams.get("on_conflict")).toBe("id");
  expect(nbPush.headers.get("prefer")).toContain("resolution=merge-duplicates");
  expect(await nbPush.json()).toEqual([
    {
      user_id: owner,
      id: notebookId,
      title: "Bài 38",
      description: "Từ hay quên",
      deleted_at: null,
      client_updated_at: time,
    },
  ]);

  const pulledNb = await remote.pull(owner, "notebooks", null, 10, signal);
  expect(pulledNb[0].row).toEqual(notebookRow);
  const nbPullUrl = new URL(requests[requests.length - 1].url);
  expect(nbPullUrl.searchParams.get("select")).not.toContain("level");
  expect(nbPullUrl.searchParams.get("order")).toBe(
    "server_updated_at.asc,id.asc",
  );

  const pulledItems = await remote.pull(
    owner,
    "notebook_items",
    null,
    10,
    signal,
  );
  expect(pulledItems[0].row).toEqual(itemRow);
  const itemPullUrl = new URL(requests[requests.length - 1].url);
  expect(itemPullUrl.searchParams.get("select")).not.toContain("level");
});

it("isolates 1 deterministically rejected record in a batch while pushing valid siblings and other kinds", async () => {
  const notebookId = "61000000-0000-4000-8000-000000000001";
  const badItemId = "62000000-0000-4000-8000-000000000099";
  const goodItemId = "62000000-0000-4000-8000-000000000002";
  const srsReviewId = "63000000-0000-4000-8000-000000000001";

  const badItem: Extract<ProgressRow, { kind: "notebook_items" }> = {
    owner,
    kind: "notebook_items",
    id: badItemId,
    notebookId: "61000000-0000-4000-8000-000000000999",
    itemType: "vocab",
    front: "壊",
    reading: "",
    hanViet: "",
    meaning: "hỏng",
    note: "",
    payload: {},
    deletedAt: null,
    updatedAt: time,
  };
  const goodItem: Extract<ProgressRow, { kind: "notebook_items" }> = {
    ...badItem,
    id: goodItemId,
    notebookId,
    front: "良",
    meaning: "tốt",
  };
  const srsReview: Extract<ProgressRow, { kind: "srs_reviews" }> = {
    owner,
    level: "n4",
    id: srsReviewId,
    kind: "srs_reviews",
    cardType: "vocab",
    itemId: "vocab-001",
    rating: 3,
    stateBefore: 0,
    stateAfter: 2,
    stabilityAfter: 4.5,
    difficultyAfter: 5.1,
    durationMs: 1200,
    updatedAt: time,
  };

  const accepted: string[] = [];
  const { remote } = setupHandler(async (request, url) => {
    if (request.method === "POST") {
      const body = (await request.json()) as Array<{ id: string }>;
      if (url.pathname.endsWith("/notebook_items")) {
        if (body.some((row) => row.id === badItemId)) {
          return Response.json(
            {
              code: "23503",
              message:
                "insert or update on table violates foreign key constraint",
              details: null,
              hint: null,
            },
            { status: 409 },
          );
        }
        accepted.push(...body.map((row) => row.id));
        return Response.json(null);
      }
      accepted.push(...body.map((row) => row.id));
      return Response.json(null);
    }
    throw new Error(`Unexpected ${request.method} ${url.toString()}`);
  });

  const result = await remote.push(
    owner,
    [
      { owner, opId: "op-bad-item", row: badItem },
      { owner, opId: "op-good-item", row: goodItem },
      { owner, opId: "op-srs-review", row: srsReview },
    ],
    new AbortController().signal,
  );

  expect(result).toEqual({
    acceptedOpIds: ["op-srs-review", "op-good-item"],
    rejectedOpIds: ["op-bad-item"],
    rejected: [
      {
        opId: "op-bad-item",
        code: "23503",
        message: "insert or update on table violates foreign key constraint",
      },
    ],
  });
  expect(accepted).toEqual([srsReviewId, goodItemId]);
});

it("still throws on transient 5xx server errors without quarantining", async () => {
  const cardRow: Extract<ProgressRow, { kind: "card_status" }> = {
    owner,
    level: "n4",
    kind: "card_status",
    id: "card-1",
    known: true,
    updatedAt: time,
  };

  const { remote } = setupHandler(async () => {
    return Response.json(
      {
        message: "Internal Server Error",
        details: null,
        hint: null,
      },
      { status: 500 },
    );
  });

  await expect(
    remote.push(
      owner,
      [{ owner, opId: "op-500", row: cardRow }],
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ message: "Internal Server Error" });
});

it("quarantines 23502 with real error code while treating PGRST204 as retryable", async () => {
  const cardRow: Extract<ProgressRow, { kind: "card_status" }> = {
    owner,
    level: "n4",
    kind: "card_status",
    id: "card-1",
    known: true,
    updatedAt: time,
  };

  const { remote: notNullRemote } = setupHandler(async () =>
    Response.json(
      {
        code: "23502",
        message: 'null value in column "known" violates not-null constraint',
        details: null,
        hint: null,
      },
      { status: 400 },
    ),
  );

  await expect(
    notNullRemote.push(
      owner,
      [{ owner, opId: "op-23502", row: cardRow }],
      new AbortController().signal,
    ),
  ).resolves.toEqual({
    acceptedOpIds: [],
    rejectedOpIds: ["op-23502"],
    rejected: [
      {
        opId: "op-23502",
        code: "23502",
        message: 'null value in column "known" violates not-null constraint',
      },
    ],
  });

  const { remote: schemaCacheRemote } = setupHandler(async () =>
    Response.json(
      {
        code: "PGRST204",
        message: "Could not find the column in the schema cache",
        details: null,
        hint: null,
      },
      { status: 400 },
    ),
  );

  await expect(
    schemaCacheRemote.push(
      owner,
      [{ owner, opId: "op-pgrst204", row: cardRow }],
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "PGRST204" });
});

it("bisects a 100-row batch with 1 bad row in <= 20 requests and returns partial progress on abort", async () => {
  const entries = Array.from({ length: 100 }, (_, index) => ({
    owner,
    opId: `op-${String(index).padStart(3, "0")}`,
    row: {
      owner,
      level: "n4",
      kind: "card_status",
      id: `card-${String(index).padStart(3, "0")}`,
      known: true,
      updatedAt: time,
    } satisfies ProgressRow,
  }));

  const { remote, requests } = setupHandler(async (request) => {
    const body = (await request.json()) as Array<{ item_id: string }>;
    if (body.some((row) => row.item_id === "card-073")) {
      return Response.json(
        {
          code: "23514",
          message: "check constraint failed",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    }
    return Response.json(null);
  });

  const result = await remote.push(
    owner,
    entries,
    new AbortController().signal,
  );
  expect(requests.length).toBeLessThanOrEqual(20);
  expect(result).toMatchObject({
    rejectedOpIds: ["op-073"],
    rejected: [
      {
        opId: "op-073",
        code: "23514",
        message: "check constraint failed",
      },
    ],
  });
  expect(result?.acceptedOpIds).toHaveLength(99);
  expect(result?.acceptedOpIds).not.toContain("op-073");
  expect(result?.partial).toBeUndefined();

  // Mid-fallback abort after left half (50 ops) succeeds returns partial progress
  const abortController = new AbortController();
  let callCount = 0;
  const { remote: partialRemote } = setupHandler(async (request) => {
    callCount += 1;
    const body = (await request.json()) as Array<{ item_id: string }>;
    if (body.some((row) => row.item_id === "card-073")) {
      if (callCount >= 3) {
        abortController.abort(new DOMException("Timed out", "TimeoutError"));
      }
      return Response.json(
        { code: "23514", message: "bad row", details: null, hint: null },
        { status: 400 },
      );
    }
    return Response.json(null);
  });

  const partialResult = await partialRemote.push(
    owner,
    entries,
    abortController.signal,
  );
  expect(partialResult?.partial).toBe(true);
  expect(partialResult?.acceptedOpIds).toHaveLength(50);
  expect(partialResult?.rejected).toEqual([]);
});

it.each([
  ["card_status", "Row limit (50000) for card_status exceeded"],
  ["card_status", "Active notebook item limit (20000) exceeded"],
  ["exam_attempts", "Row limit (5000) for exam_attempts exceeded"],
] as const)(
  "settles some %s rows before a timeout when every row is refused with: %s",
  async (kind, message) => {
    const entries = Array.from({ length: 100 }, (_, index) => {
      const suffix = String(index).padStart(3, "0");
      const card: ProgressRow = {
        owner,
        level: "n4",
        kind: "card_status",
        id: `card-${suffix}`,
        known: true,
        updatedAt: time,
      };
      const row =
        kind === "card_status"
          ? card
          : makeExamAttemptRow({
              id: `30000000-0000-4000-8000-000000000${suffix}`,
            });
      return { owner: row.owner, opId: `op-${suffix}`, row };
    });
    const deadline = new AbortController();
    let calls = 0;
    const { remote } = setupHandler(async (request) => {
      calls += 1;
      if (calls === 6) {
        deadline.abort(new DOMException("Timed out", "TimeoutError"));
      }
      if (request.method === "GET") return Response.json([]);
      return Response.json(
        {
          code: "23514",
          message,
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    });

    const result = await remote.push(
      entries[0].owner,
      entries,
      deadline.signal,
    );
    expect(result?.partial).toBe(true);
    expect(result?.rejectedOpIds?.[0]).toBe("op-000");
  },
);
