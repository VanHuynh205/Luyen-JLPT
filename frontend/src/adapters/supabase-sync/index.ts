import { throwIfAborted } from "@/core/abort";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Level } from "../../core/content/types";
import { mergeExamAttempts } from "../../core/exam/engine";
import type {
  ExamAttemptStatus,
  ExamSectionAttemptSummary,
} from "../../core/exam/types";
import type { NotebookItemType } from "../../core/notebook/types";
import {
  PROGRESS_KINDS,
  type ProgressKind,
  type ProgressRow,
  timestampKey,
  validateProgressRow,
} from "../../core/progress";
import type { KanjiQuizMode } from "../../core/progress/types";
import type { SrsCardType, SrsRating, SrsState } from "../../core/srs/types";
import type { ProgressRemote, RejectedOutboxOp } from "../../core/sync";

type WireLevelBase = {
  user_id: string;
  level: Level;
  client_updated_at: string;
};
type WireOwnerBase = {
  user_id: string;
  client_updated_at: string;
};
type WireRow =
  | (WireLevelBase &
      (
        | { item_id: string; known: boolean }
        | { item_id: string; learned: boolean }
        | {
            id: string;
            mode: KanjiQuizMode;
            score: number;
            total: number;
            wrong_item_ids: string[];
          }
        | { id: string; item_id: string; score: number; total: number }
        | {
            id: string;
            exam_id: string;
            status: ExamAttemptStatus;
            attempt_number: number;
            total_score: number;
            total_questions: number;
            sections: ExamSectionAttemptSummary[];
            answers: Record<string, number>;
            started_at: string;
            completed_at: string | null;
          }
        | {
            card_type: SrsCardType;
            item_id: string;
            state: SrsState;
            stability: number;
            difficulty: number;
            reps: number;
            lapses: number;
            due_at: string;
            last_review_at: string | null;
          }
        | {
            id: string;
            card_type: SrsCardType;
            item_id: string;
            rating: SrsRating;
            state_before: SrsState;
            state_after: SrsState;
            stability_after: number;
            difficulty_after: number;
            duration_ms: number;
          }
        | {
            kanji_id: string;
            mnemonic: string;
            deleted: boolean;
          }
      ))
  | (WireOwnerBase & {
      id: string;
      title: string;
      description: string;
      deleted_at: string | null;
    })
  | (WireOwnerBase & {
      id: string;
      notebook_id: string;
      item_type: NotebookItemType;
      item_ref_id: string | null;
      front: string;
      reading: string;
      han_viet: string;
      meaning: string;
      note: string;
      payload: Record<string, unknown>;
      deleted_at: string | null;
    });
type RemoteRow = WireRow & { server_updated_at: string };

const MAX_PUSH_BATCH = 100;
/** How the triggers begin their message when an account has no room for new rows. */
const ACCOUNT_FULL = /^(Row limit|Active notebook( item)? limit) /;

interface KindSyncMeta {
  hasLevel: boolean;
  columns: string;
  onConflict: string;
  ignoreDuplicates: boolean;
  cursorIdColumn: string;
}

const kindMeta: Record<ProgressKind, KindSyncMeta> = {
  card_status: {
    hasLevel: true,
    columns: "item_id,known",
    onConflict: "user_id,level,item_id",
    ignoreDuplicates: false,
    cursorIdColumn: "item_id",
  },
  grammar_learned: {
    hasLevel: true,
    columns: "item_id,learned",
    onConflict: "user_id,level,item_id",
    ignoreDuplicates: false,
    cursorIdColumn: "item_id",
  },
  kanji_quiz_attempts: {
    hasLevel: true,
    columns: "id,mode,score,total,wrong_item_ids",
    onConflict: "id",
    ignoreDuplicates: true,
    cursorIdColumn: "id",
  },
  reading_attempts: {
    hasLevel: true,
    columns: "id,item_id,score,total",
    onConflict: "id",
    ignoreDuplicates: true,
    cursorIdColumn: "id",
  },
  exam_attempts: {
    hasLevel: true,
    columns:
      "id,exam_id,status,attempt_number,total_score,total_questions,sections,answers,started_at,completed_at",
    onConflict: "id",
    ignoreDuplicates: false,
    cursorIdColumn: "id",
  },
  srs_cards: {
    hasLevel: true,
    columns:
      "card_type,item_id,state,stability,difficulty,reps,lapses,due_at,last_review_at",
    onConflict: "user_id,level,card_type,item_id",
    ignoreDuplicates: false,
    cursorIdColumn: "item_id",
  },
  srs_reviews: {
    hasLevel: true,
    columns:
      "id,card_type,item_id,rating,state_before,state_after,stability_after,difficulty_after,duration_ms",
    onConflict: "id",
    ignoreDuplicates: true,
    cursorIdColumn: "id",
  },
  user_mnemonics: {
    hasLevel: true,
    columns: "kanji_id,mnemonic,deleted",
    onConflict: "user_id,level,kanji_id",
    ignoreDuplicates: false,
    cursorIdColumn: "kanji_id",
  },
  notebooks: {
    hasLevel: false,
    columns: "id,title,description,deleted_at",
    onConflict: "id",
    ignoreDuplicates: false,
    cursorIdColumn: "id",
  },
  notebook_items: {
    hasLevel: false,
    columns:
      "id,notebook_id,item_type,item_ref_id,front,reading,han_viet,meaning,note,payload,deleted_at",
    onConflict: "id",
    ignoreDuplicates: false,
    cursorIdColumn: "id",
  },
};

function isStatus(kind: ProgressKind) {
  return (
    kind === "card_status" ||
    kind === "grammar_learned" ||
    kind === "srs_cards" ||
    kind === "user_mnemonics" ||
    kind === "notebooks" ||
    kind === "notebook_items"
  );
}

function toWire(row: ProgressRow): WireRow {
  if (row.kind === "notebooks") {
    return {
      user_id: row.owner,
      client_updated_at: row.updatedAt,
      id: row.id,
      title: row.title,
      description: row.description,
      deleted_at: row.deletedAt ?? null,
    };
  }
  if (row.kind === "notebook_items") {
    return {
      user_id: row.owner,
      client_updated_at: row.updatedAt,
      id: row.id,
      notebook_id: row.notebookId,
      item_type: row.itemType,
      item_ref_id: row.itemRefId ?? null,
      front: row.front,
      reading: row.reading ?? "",
      han_viet: row.hanViet ?? "",
      meaning: row.meaning,
      note: row.note,
      payload: row.payload,
      deleted_at: row.deletedAt ?? null,
    };
  }
  const base = {
    user_id: row.owner,
    level: row.level,
    client_updated_at: row.updatedAt,
  };
  switch (row.kind) {
    case "card_status":
      return { ...base, item_id: row.id, known: row.known };
    case "grammar_learned":
      return { ...base, item_id: row.id, learned: row.learned };
    case "kanji_quiz_attempts":
      return {
        ...base,
        id: row.id,
        mode: row.mode,
        score: row.score,
        total: row.total,
        wrong_item_ids: row.wrongItemIds,
      };
    case "reading_attempts":
      return {
        ...base,
        id: row.id,
        item_id: row.passageId,
        score: row.score,
        total: row.total,
      };
    case "exam_attempts":
      return {
        ...base,
        id: row.id,
        exam_id: row.examId,
        status: row.status,
        attempt_number: row.attemptNumber,
        total_score: row.totalScore,
        total_questions: row.totalQuestions,
        sections: row.sections,
        answers: row.answers,
        started_at: row.startedAt,
        completed_at: row.completedAt,
      };
    case "srs_cards":
      return {
        ...base,
        card_type: row.cardType,
        item_id: row.itemId,
        state: row.state,
        stability: row.stability,
        difficulty: row.difficulty,
        reps: row.reps,
        lapses: row.lapses,
        due_at: row.dueAt,
        last_review_at: row.lastReviewAt,
      };
    case "srs_reviews":
      return {
        ...base,
        id: row.id,
        card_type: row.cardType,
        item_id: row.itemId,
        rating: row.rating,
        state_before: row.stateBefore,
        state_after: row.stateAfter,
        stability_after: row.stabilityAfter,
        difficulty_after: row.difficultyAfter,
        duration_ms: row.durationMs,
      };
    case "user_mnemonics":
      return {
        ...base,
        kanji_id: row.kanjiId,
        mnemonic: row.mnemonic,
        deleted: row.deleted,
      };
  }
}

function fromWire(kind: ProgressKind, wire: RemoteRow): ProgressRow {
  if (kind === "notebooks" && "title" in wire) {
    return {
      owner: wire.user_id,
      kind,
      id: wire.id,
      title: wire.title,
      description: wire.description,
      deletedAt: wire.deleted_at,
      updatedAt: wire.client_updated_at,
    };
  }
  if (kind === "notebook_items" && "notebook_id" in wire) {
    return {
      owner: wire.user_id,
      kind,
      id: wire.id,
      notebookId: wire.notebook_id,
      itemType: wire.item_type,
      ...(wire.item_ref_id !== null ? { itemRefId: wire.item_ref_id } : {}),
      front: wire.front,
      reading: wire.reading,
      hanViet: wire.han_viet,
      meaning: wire.meaning,
      note: wire.note,
      payload: wire.payload,
      deletedAt: wire.deleted_at,
      updatedAt: wire.client_updated_at,
    };
  }
  if (!("level" in wire)) {
    throw new Error("Unexpected progress row");
  }
  const base = {
    owner: wire.user_id,
    level: wire.level,
    updatedAt: wire.client_updated_at,
  };
  if (kind === "card_status" && "known" in wire)
    return { ...base, kind, id: wire.item_id, known: wire.known };
  if (kind === "grammar_learned" && "learned" in wire)
    return { ...base, kind, id: wire.item_id, learned: wire.learned };
  if (kind === "kanji_quiz_attempts" && "mode" in wire)
    return {
      ...base,
      kind,
      id: wire.id,
      mode: wire.mode,
      score: wire.score,
      total: wire.total,
      wrongItemIds: wire.wrong_item_ids,
    };
  if (
    kind === "reading_attempts" &&
    "id" in wire &&
    "item_id" in wire &&
    "score" in wire
  )
    return {
      ...base,
      kind,
      id: wire.id,
      passageId: wire.item_id,
      score: wire.score,
      total: wire.total,
    };
  if (kind === "exam_attempts" && "exam_id" in wire)
    return {
      ...base,
      kind,
      id: wire.id,
      examId: wire.exam_id,
      status: wire.status,
      attemptNumber: wire.attempt_number,
      totalScore: wire.total_score,
      totalQuestions: wire.total_questions,
      sections: wire.sections,
      answers: wire.answers,
      startedAt: wire.started_at,
      completedAt: wire.completed_at,
    };
  if (kind === "srs_cards" && "due_at" in wire)
    return {
      ...base,
      kind,
      id: `${wire.card_type}:${wire.item_id}`,
      cardType: wire.card_type,
      itemId: wire.item_id,
      state: wire.state,
      stability: wire.stability,
      difficulty: wire.difficulty,
      reps: wire.reps,
      lapses: wire.lapses,
      dueAt: wire.due_at,
      lastReviewAt: wire.last_review_at,
    };
  if (kind === "srs_reviews" && "rating" in wire)
    return {
      ...base,
      kind,
      id: wire.id,
      cardType: wire.card_type,
      itemId: wire.item_id,
      rating: wire.rating,
      stateBefore: wire.state_before,
      stateAfter: wire.state_after,
      stabilityAfter: wire.stability_after,
      difficultyAfter: wire.difficulty_after,
      durationMs: wire.duration_ms,
    };
  if (kind === "user_mnemonics" && "kanji_id" in wire)
    return {
      ...base,
      kind,
      id: wire.kanji_id,
      kanjiId: wire.kanji_id,
      mnemonic: wire.mnemonic,
      deleted: wire.deleted,
    };
  throw new Error("Unexpected progress row");
}

function filterValue(value: string) {
  return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

type ExamAttemptProgressRow = Extract<ProgressRow, { kind: "exam_attempts" }>;

const MAX_CONFLICT_RETRIES = 3;

const DETERMINISTIC_REJECTION_CODES = new Set([
  "23503",
  "23514",
  "23502",
  "22P02",
  "22001",
  "22003",
  "42501",
]);

function deterministicRejectionError(
  error: unknown,
): { code: string; message?: string } | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string" || !DETERMINISTIC_REJECTION_CODES.has(code)) {
    return null;
  }
  const message = (error as { message?: unknown }).message;
  return {
    code,
    ...(typeof message === "string" && message ? { message } : {}),
  };
}

function isExamAttemptRow(row: ProgressRow): row is ExamAttemptProgressRow {
  return row.kind === "exam_attempts";
}

function isExamConflictError(
  error: { code?: string } | null | undefined,
): boolean {
  return error?.code === "23514" || error?.code === "23505";
}

function isLockedExamSectionStatus(
  status: ExamSectionAttemptSummary["status"],
): boolean {
  return (
    status === "submitted" || status === "timed_out" || status === "skipped"
  );
}

function mergeRemoteAndLocalExamAttempt(
  remote: ExamAttemptProgressRow,
  local: ExamAttemptProgressRow,
): ExamAttemptProgressRow {
  // Keep remote id, attemptNumber and locked sections so Postgres triggers never reject a regression.
  const alignedLocal: ExamAttemptProgressRow = {
    ...local,
    id: remote.id,
    attemptNumber: remote.attemptNumber,
    sections: local.sections.map((localSec) => {
      const remoteSec = remote.sections.find((s) => s.key === localSec.key);
      if (remoteSec && isLockedExamSectionStatus(remoteSec.status)) {
        return { ...remoteSec };
      }
      return localSec;
    }),
  };
  return {
    ...mergeExamAttempts(remote, alignedLocal),
    kind: "exam_attempts",
  };
}

function parseRemoteExamAttempt(
  owner: string,
  wire: RemoteRow | undefined,
): ExamAttemptProgressRow | null {
  if (!wire) return null;
  const row = fromWire("exam_attempts", wire);
  if (row.kind !== "exam_attempts" || row.owner !== owner) {
    throw new Error("Progress pull scope mismatch");
  }
  validateProgressRow(row);
  return row;
}

async function fetchExamAttemptById(
  client: SupabaseClient,
  owner: string,
  id: string,
  signal: AbortSignal,
): Promise<ExamAttemptProgressRow | null> {
  const { data, error } = await client
    .from("exam_attempts")
    .select(
      `user_id,level,client_updated_at,server_updated_at,${kindMeta.exam_attempts.columns}`,
    )
    .eq("user_id", owner)
    .eq("id", id)
    .limit(1)
    .abortSignal(signal)
    .returns<RemoteRow[]>();
  if (error) throw error;
  return parseRemoteExamAttempt(owner, data[0]);
}

async function fetchInProgressExamAttempt(
  client: SupabaseClient,
  owner: string,
  level: Level,
  examId: string,
  signal: AbortSignal,
): Promise<ExamAttemptProgressRow | null> {
  const { data, error } = await client
    .from("exam_attempts")
    .select(
      `user_id,level,client_updated_at,server_updated_at,${kindMeta.exam_attempts.columns}`,
    )
    .eq("user_id", owner)
    .eq("level", level)
    .eq("exam_id", examId)
    .eq("status", "in_progress")
    .limit(1)
    .abortSignal(signal)
    .returns<RemoteRow[]>();
  if (error) throw error;
  return parseRemoteExamAttempt(owner, data[0]);
}

async function resolveExamAttemptConflict(
  client: SupabaseClient,
  owner: string,
  localRow: ExamAttemptProgressRow,
  initialError: PostgrestError,
  signal: AbortSignal,
): Promise<void> {
  let targetId = localRow.id;
  let lastError = initialError;

  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt++) {
    throwIfAborted(signal);
    let remote = await fetchExamAttemptById(client, owner, targetId, signal);
    if (!remote && lastError.code === "23505") {
      remote = await fetchInProgressExamAttempt(
        client,
        owner,
        localRow.level,
        localRow.examId,
        signal,
      );
      if (remote) {
        targetId = remote.id;
      } else {
        const { error: retryError } = await client
          .from("exam_attempts")
          .upsert([toWire(localRow)], {
            onConflict: "id",
            ignoreDuplicates: false,
          })
          .abortSignal(signal);
        if (!retryError) return;
        if (!isExamConflictError(retryError)) throw retryError;
        lastError = retryError;
        continue;
      }
    }
    if (!remote) {
      throw lastError;
    }
    if (remote.status === "completed") {
      return;
    }

    const merged = mergeRemoteAndLocalExamAttempt(remote, localRow);
    const { error: updateError } = await client
      .from("exam_attempts")
      .update(toWire(merged))
      .eq("user_id", owner)
      .eq("id", remote.id)
      .abortSignal(signal);
    if (!updateError) return;
    if (!isExamConflictError(updateError)) throw updateError;
    lastError = updateError;
  }

  throw lastError;
}

export function createSupabaseProgressRemote(
  client: SupabaseClient,
): ProgressRemote {
  return {
    async push(owner, entries, signal) {
      if (
        entries.some(
          (entry) => entry.owner !== owner || entry.row.owner !== owner,
        )
      ) {
        throw new Error("Progress push scope mismatch");
      }
      const acceptedOpIds: string[] = [];
      const rejected: RejectedOutboxOp[] = [];
      type BatchItem = { row: ProgressRow; opIds: string[] };

      const recordAccepted = (items: BatchItem[]) => {
        for (const item of items) {
          acceptedOpIds.push(...item.opIds);
        }
      };

      const recordRejected = (
        item: BatchItem,
        rejection: { code: string; message?: string },
      ) => {
        for (const opId of item.opIds) {
          rejected.push({
            opId,
            code: rejection.code,
            ...(rejection.message ? { message: rejection.message } : {}),
          });
        }
      };

      const pushChunkWithBisect = async (
        kind: ProgressKind,
        meta: KindSyncMeta,
        initialChunk: BatchItem[],
      ): Promise<void> => {
        const queue: BatchItem[][] = [initialChunk];
        while (queue.length > 0) {
          const chunk = queue.shift()!;
          throwIfAborted(signal);
          const { error } = await client
            .from(kind)
            .upsert(
              chunk.map((item) => toWire(item.row)),
              {
                onConflict: meta.onConflict,
                ignoreDuplicates: meta.ignoreDuplicates,
              },
            )
            .abortSignal(signal);
          if (!error) {
            recordAccepted(chunk);
            continue;
          }

          // A full account has every new row refused. Halving would then time out
          // before it settles a single row, and the next sync would start over.
          if (chunk.length > 1 && ACCOUNT_FULL.test(error.message ?? "")) {
            queue.unshift(...chunk.map((item) => [item]));
            continue;
          }

          if (kind === "exam_attempts" && isExamConflictError(error)) {
            if (chunk.length === 1 && isExamAttemptRow(chunk[0].row)) {
              try {
                await resolveExamAttemptConflict(
                  client,
                  owner,
                  chunk[0].row,
                  error,
                  signal,
                );
                recordAccepted(chunk);
              } catch (resolveError) {
                const rejection = deterministicRejectionError(resolveError);
                if (rejection) {
                  recordRejected(chunk[0], rejection);
                } else {
                  throw resolveError;
                }
              }
              continue;
            }
            const mid = Math.ceil(chunk.length / 2);
            queue.push(chunk.slice(0, mid), chunk.slice(mid));
            continue;
          }

          const rejection = deterministicRejectionError(error);
          if (!rejection) {
            throw error;
          }

          if (chunk.length === 1) {
            recordRejected(chunk[0], rejection);
            continue;
          }

          const mid = Math.ceil(chunk.length / 2);
          queue.push(chunk.slice(0, mid), chunk.slice(mid));
        }
      };

      try {
        for (const kind of PROGRESS_KINDS) {
          const meta = kindMeta[kind];
          const status = isStatus(kind);
          const batch = new Map<string, BatchItem>();
          for (const { opId, row } of entries) {
            if (row.kind !== kind) continue;
            const key = status
              ? meta.hasLevel && "level" in row
                ? `${row.level}:${row.id}`
                : row.id
              : row.id;
            const previous = batch.get(key);
            if (!previous) {
              batch.set(key, { row, opIds: [opId] });
            } else {
              previous.opIds.push(opId);
              if (
                status &&
                timestampKey(row.updatedAt) >
                  timestampKey(previous.row.updatedAt)
              ) {
                previous.row = row;
              } else if (
                previous.row.kind === "exam_attempts" &&
                row.kind === "exam_attempts"
              ) {
                previous.row = {
                  ...mergeExamAttempts(previous.row, row),
                  kind: "exam_attempts",
                };
              }
            }
          }
          if (!batch.size) continue;
          const itemsToPush = [...batch.values()];
          for (
            let offset = 0;
            offset < itemsToPush.length;
            offset += MAX_PUSH_BATCH
          ) {
            const chunk = itemsToPush.slice(offset, offset + MAX_PUSH_BATCH);
            await pushChunkWithBisect(kind, meta, chunk);
          }
        }
      } catch (error) {
        if (acceptedOpIds.length > 0 || rejected.length > 0) {
          return {
            acceptedOpIds,
            rejected,
            rejectedOpIds: rejected.map((entry) => entry.opId),
            partial: true,
          };
        }
        throw error;
      }

      if (rejected.length > 0) {
        return {
          acceptedOpIds,
          rejected,
          rejectedOpIds: rejected.map((entry) => entry.opId),
        };
      }
    },

    async pull(owner, kind, after, limit, signal) {
      const meta = kindMeta[kind];
      const idColumn = meta.cursorIdColumn;
      const selectColumns = meta.hasLevel
        ? `user_id,level,client_updated_at,server_updated_at,${meta.columns}`
        : `user_id,client_updated_at,server_updated_at,${meta.columns}`;
      const query = client
        .from(kind)
        .select(selectColumns)
        .eq("user_id", owner)
        .order("server_updated_at", { ascending: true })
        .order(idColumn, { ascending: true })
        .limit(limit)
        .abortSignal(signal);
      if (after) {
        const time = filterValue(after.serverUpdatedAt);
        const id = filterValue(after.id);
        query.or(
          `server_updated_at.gt.${time},and(server_updated_at.eq.${time},${idColumn}.gt.${id})`,
        );
      }
      const { data, error } = await query.returns<RemoteRow[]>();
      if (error) throw error;
      return data.map((wire) => {
        const row = fromWire(kind, wire);
        if (row.owner !== owner)
          throw new Error("Progress pull scope mismatch");
        validateProgressRow(row);
        timestampKey(wire.server_updated_at);
        return {
          row,
          cursor: {
            serverUpdatedAt: wire.server_updated_at,
            id: row.kind === "srs_cards" ? row.itemId : row.id,
          },
        };
      });
    },
  };
}
