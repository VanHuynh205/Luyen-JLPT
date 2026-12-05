import { LEVELS, type Level } from "../../core/content/types";
import { mergeExamAttempts } from "../../core/exam/engine";
import {
  EXAM_SECTION_KEYS,
  type ExamAttemptRecord,
} from "../../core/exam/types";
import {
  GUEST_OWNER,
  type KanjiQuizInput,
  PROGRESS_KINDS,
  type ProgressKind,
  type ProgressRow,
  type ProgressScope,
  type ReadingAttemptInput,
  isState,
  summarizeProgress,
  timestampKey,
  toKanjiResult,
  validateProgressRow,
} from "../../core/progress";
import type { Cursor, PulledRow } from "../../core/sync";
import { type ActiveExamDraft, type UserMnemonicRow, db } from "./db";
import { fromExamProgressRow, toExamProgressRow } from "./exams";
import {
  fromNotebookItemProgressRow,
  fromNotebookProgressRow,
  toNotebookItemProgressRow,
  toNotebookProgressRow,
} from "./notebooks";
import { isOwnerRetired, ownerRetirementKey } from "./retirement";
import {
  fromSrsCardProgressRow,
  fromSrsReviewProgressRow,
  srsMigratedKey,
  toSrsCardProgressRow,
  toSrsReviewProgressRow,
} from "./srs";

function newProgressId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-");
}

type LevelScopedProgressRow = Extract<ProgressRow, { level: Level }>;

function rowKey(
  row: LevelScopedProgressRow,
): [string, ProgressScope["level"], ProgressKind, string] {
  return [row.owner, row.level, row.kind, row.id];
}

function getPrevious(row: LevelScopedProgressRow) {
  return isState(row)
    ? db.progress.get(rowKey(row))
    : db.progress
        .where("[owner+kind+id]")
        .equals([row.owner, row.kind, row.id])
        .first();
}

async function queue(row: ProgressRow) {
  if (row.owner !== GUEST_OWNER) {
    await db.progressOutbox.add({
      opId: newProgressId(),
      owner: row.owner,
      row,
    });
  }
}

async function write(row: LevelScopedProgressRow) {
  validateProgressRow(row);
  return db.transaction(
    "rw",
    db.progress,
    db.progressOutbox,
    db.settings,
    async () => {
      if (await isOwnerRetired(row.owner)) throw new Error("Owner is retired");
      const previous = await getPrevious(row);
      if (previous) {
        if (!isState(row)) {
          if ("level" in previous && previous.level !== row.level)
            throw new Error("Progress attempt belongs to a different level");
          return previous;
        }
        if (timestampKey(row.updatedAt) <= timestampKey(previous.updatedAt)) {
          row.updatedAt = new Date(
            Date.parse(previous.updatedAt) + 1,
          ).toISOString();
        }
      }
      await db.progress.put(row);
      await queue(row);
      return row;
    },
  );
}

function shouldClearDraftAfterPull(
  draft: ActiveExamDraft,
  existing: ExamAttemptRecord | undefined,
  merged: ExamAttemptRecord,
): boolean {
  if (draft.attemptId !== merged.id) return false;
  if (merged.status === "completed") return true;

  const activeKey = EXAM_SECTION_KEYS[draft.activeIndex];
  const mergedActive = merged.sections.find((s) => s.key === activeKey);
  if (mergedActive && mergedActive.status !== "pending") {
    return true;
  }

  if (existing) {
    for (const mergedSec of merged.sections) {
      if (mergedSec.status === "pending") continue;
      const prevSec = existing.sections.find((s) => s.key === mergedSec.key);
      if (!prevSec || prevSec.status === "pending") {
        return true;
      }
    }
  }
  return false;
}

function toUserMnemonicProgressRow(
  row: UserMnemonicRow,
): Extract<ProgressRow, { kind: "user_mnemonics" }> {
  return {
    owner: row.owner,
    level: row.level,
    kind: "user_mnemonics",
    id: row.kanjiId,
    kanjiId: row.kanjiId,
    mnemonic: row.mnemonic,
    deleted: row.deleted,
    updatedAt: row.updatedAt,
  };
}

function fromUserMnemonicProgressRow(
  row: Extract<ProgressRow, { kind: "user_mnemonics" }>,
): UserMnemonicRow {
  return {
    owner: row.owner,
    level: row.level,
    kanjiId: row.kanjiId,
    mnemonic: row.mnemonic,
    deleted: row.deleted,
    updatedAt: row.updatedAt,
  };
}

export interface QuarantinedOutboxSummary {
  opId: string;
  kind: ProgressKind;
  itemId: string;
  reason: string;
  quarantinedAt: string;
}

const MAX_QUARANTINED_SUMMARIES = 50;

export function outboxRejectedKey(owner: string): string {
  return `outboxRejected:${owner}`;
}

export const progressStore = {
  async setCardStatus(scope: ProgressScope, itemId: string, known: boolean) {
    await write({
      ...scope,
      kind: "card_status",
      id: itemId,
      known,
      updatedAt: new Date().toISOString(),
    });
  },

  async setGrammarLearned(
    scope: ProgressScope,
    itemId: string,
    learned: boolean,
  ) {
    await write({
      ...scope,
      kind: "grammar_learned",
      id: itemId,
      learned,
      updatedAt: new Date().toISOString(),
    });
  },

  async recordKanjiQuiz(
    scope: ProgressScope,
    { mode, score, total, wrongItemIds, id = newProgressId() }: KanjiQuizInput,
  ) {
    const attempt = await write({
      ...scope,
      kind: "kanji_quiz_attempts",
      id,
      mode,
      score,
      total,
      wrongItemIds,
      updatedAt: new Date().toISOString(),
    });
    if (attempt.kind !== "kanji_quiz_attempts")
      throw new Error("Unexpected progress attempt");
    return toKanjiResult(attempt);
  },

  async recordReadingAttempt(
    scope: ProgressScope,
    { passageId, score, total, id = newProgressId() }: ReadingAttemptInput,
  ) {
    const attempt = await write({
      ...scope,
      kind: "reading_attempts",
      id,
      passageId,
      score,
      total,
      updatedAt: new Date().toISOString(),
    });
    const results = (await progressStore.getSummary(scope)).readingResults;
    return results.find(
      (result) =>
        attempt.kind === "reading_attempts" &&
        result.passageId === attempt.passageId,
    )!;
  },

  async getSummary({ owner, level }: ProgressScope) {
    return summarizeProgress(
      await db.progress.where("[owner+level]").equals([owner, level]).toArray(),
    );
  },

  async setKanjiMnemonic(
    scope: ProgressScope,
    kanjiId: string,
    mnemonic: string,
  ): Promise<UserMnemonicRow> {
    const trimmed = mnemonic.trim();
    const next: UserMnemonicRow = {
      owner: scope.owner,
      level: scope.level,
      kanjiId,
      mnemonic: trimmed,
      deleted: false,
      updatedAt: new Date().toISOString(),
    };
    const progressRow = toUserMnemonicProgressRow(next);
    validateProgressRow(progressRow);
    return db.transaction(
      "rw",
      [db.userMnemonics, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(scope.owner)) {
          throw new Error("Owner is retired");
        }
        const previous = await db.userMnemonics.get([
          scope.owner,
          scope.level,
          kanjiId,
        ]);
        if (
          previous &&
          timestampKey(next.updatedAt) <= timestampKey(previous.updatedAt)
        ) {
          next.updatedAt = new Date(
            Date.parse(previous.updatedAt) + 1,
          ).toISOString();
          progressRow.updatedAt = next.updatedAt;
        }
        await db.userMnemonics.put(next);
        await queue(progressRow);
        return next;
      },
    );
  },

  async deleteKanjiMnemonic(
    scope: ProgressScope,
    kanjiId: string,
  ): Promise<void> {
    const next: UserMnemonicRow = {
      owner: scope.owner,
      level: scope.level,
      kanjiId,
      mnemonic: "",
      deleted: true,
      updatedAt: new Date().toISOString(),
    };
    const progressRow = toUserMnemonicProgressRow(next);
    validateProgressRow(progressRow);
    await db.transaction(
      "rw",
      [db.userMnemonics, db.progressOutbox, db.settings],
      async () => {
        if (await isOwnerRetired(scope.owner)) {
          throw new Error("Owner is retired");
        }
        const previous = await db.userMnemonics.get([
          scope.owner,
          scope.level,
          kanjiId,
        ]);
        if (
          previous &&
          timestampKey(next.updatedAt) <= timestampKey(previous.updatedAt)
        ) {
          next.updatedAt = new Date(
            Date.parse(previous.updatedAt) + 1,
          ).toISOString();
          progressRow.updatedAt = next.updatedAt;
        }
        await db.userMnemonics.put(next);
        await queue(progressRow);
      },
    );
  },

  async listKanjiMnemonics({
    owner,
    level,
  }: ProgressScope): Promise<UserMnemonicRow[]> {
    const rows = await db.userMnemonics
      .where("[owner+level]")
      .equals([owner, level])
      .toArray();
    return rows.filter((row) => !row.deleted);
  },

  async hasGuestProgress() {
    const [
      progressCount,
      examCount,
      draftCount,
      srsCardCount,
      srsReviewCount,
      mnemonicCount,
      notebookCount,
      notebookItemCount,
    ] = await Promise.all([
      db.progress.where("owner").equals(GUEST_OWNER).count(),
      db.examAttempts.where("owner").equals(GUEST_OWNER).count(),
      db.activeExamDrafts.where("owner").equals(GUEST_OWNER).count(),
      db.srsCards.where("owner").equals(GUEST_OWNER).count(),
      db.srsReviews.where("owner").equals(GUEST_OWNER).count(),
      db.userMnemonics.where("owner").equals(GUEST_OWNER).count(),
      db.notebooks.where("owner").equals(GUEST_OWNER).count(),
      db.notebookItems.where("owner").equals(GUEST_OWNER).count(),
    ]);
    return (
      progressCount +
        examCount +
        draftCount +
        srsCardCount +
        srsReviewCount +
        mnemonicCount +
        notebookCount +
        notebookItemCount >
      0
    );
  },

  isRetired: isOwnerRetired,

  async purgeOwner(owner: string) {
    if (!owner || owner === GUEST_OWNER) return;
    await db.transaction(
      "rw",
      [
        db.progress,
        db.progressOutbox,
        db.progressCursors,
        db.examAttempts,
        db.activeExamDrafts,
        db.srsCards,
        db.srsReviews,
        db.notebooks,
        db.notebookItems,
        db.userMnemonics,
        db.settings,
      ],
      async () => {
        await db.settings.put({ key: ownerRetirementKey(owner), value: true });
        await db.settings.delete(`level:${owner}`);
        await db.settings.delete(`dailyGoal:${owner}`);
        await db.settings.delete(outboxRejectedKey(owner));
        await db.settings.bulkDelete(
          LEVELS.map((level) => srsMigratedKey(owner, level)),
        );
        await db.progress.where("owner").equals(owner).delete();
        await db.progressOutbox.where("owner").equals(owner).delete();
        await db.progressCursors.bulkDelete(
          PROGRESS_KINDS.map((kind) => [owner, kind]),
        );
        await db.examAttempts.where("owner").equals(owner).delete();
        await db.activeExamDrafts.where("owner").equals(owner).delete();
        await db.srsCards.where("owner").equals(owner).delete();
        await db.srsReviews.where("owner").equals(owner).delete();
        await db.notebooks.where("owner").equals(owner).delete();
        await db.notebookItems.where("owner").equals(owner).delete();
        await db.userMnemonics.where("owner").equals(owner).delete();
      },
    );
  },

  async mergeGuest(owner: string, consent: boolean) {
    if (!consent || !owner || owner === GUEST_OWNER) return false;
    return db.transaction(
      "rw",
      [
        db.progress,
        db.progressOutbox,
        db.examAttempts,
        db.activeExamDrafts,
        db.srsCards,
        db.srsReviews,
        db.userMnemonics,
        db.notebooks,
        db.notebookItems,
        db.settings,
      ],
      async () => {
        if (await isOwnerRetired(owner)) return false;

        const guest = db.progress.where("owner").equals(GUEST_OWNER);
        const rows = await guest.toArray();
        for (const source of rows) {
          if (!("level" in source)) continue;
          const row: LevelScopedProgressRow = { ...source, owner };
          const previous = await getPrevious(row);
          if (
            previous &&
            (!isState(row) ||
              timestampKey(previous.updatedAt) >= timestampKey(row.updatedAt))
          )
            continue;
          await db.progress.put(row);
          await queue(row);
        }
        await guest.delete();

        const guestAttempts = await db.examAttempts
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        guestAttempts.sort(
          (left, right) =>
            timestampKey(left.startedAt).localeCompare(
              timestampKey(right.startedAt),
            ) ||
            left.attemptNumber - right.attemptNumber ||
            left.id.localeCompare(right.id),
        );

        const migratedInProgressIds = new Set<string>();
        for (const source of guestAttempts) {
          const existingSameId = await db.examAttempts.get(source.id);
          if (existingSameId && existingSameId.owner === owner) continue;

          const ownerExamAttempts = await db.examAttempts
            .where("[owner+level+examId]")
            .equals([owner, source.level, source.examId])
            .toArray();
          const hasOwnerInProgress = ownerExamAttempts.some(
            (attempt) => attempt.status === "in_progress",
          );
          if (source.status === "in_progress" && hasOwnerInProgress) {
            continue;
          }

          let maxAttemptNumber = 0;
          for (const attempt of ownerExamAttempts) {
            if (attempt.attemptNumber > maxAttemptNumber) {
              maxAttemptNumber = attempt.attemptNumber;
            }
          }
          const migrated: ExamAttemptRecord = {
            ...source,
            owner,
            attemptNumber: maxAttemptNumber + 1,
          };
          const progressRow = toExamProgressRow(migrated);
          validateProgressRow(progressRow);
          await db.examAttempts.put(migrated);
          await queue(progressRow);
          if (migrated.status === "in_progress") {
            migratedInProgressIds.add(migrated.id);
          }
        }
        await db.examAttempts.where("owner").equals(GUEST_OWNER).delete();

        const guestDrafts = await db.activeExamDrafts
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const draft of guestDrafts) {
          const existingDraft = await db.activeExamDrafts.get([
            owner,
            draft.level,
            draft.examId,
          ]);
          if (existingDraft) continue;
          const activeOwnerAttempts = await db.examAttempts
            .where("[owner+level+examId+status]")
            .equals([owner, draft.level, draft.examId, "in_progress"])
            .toArray();
          const conflictsWithOtherActive = activeOwnerAttempts.some(
            (attempt) =>
              attempt.id !== draft.attemptId &&
              !migratedInProgressIds.has(draft.attemptId),
          );
          if (conflictsWithOtherActive) continue;
          await db.activeExamDrafts.put({ ...draft, owner });
        }
        await db.activeExamDrafts.where("owner").equals(GUEST_OWNER).delete();

        const guestSrsCards = await db.srsCards
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const source of guestSrsCards) {
          const migratedCard = { ...source, owner };
          const existing = await db.srsCards.get([
            owner,
            migratedCard.level,
            migratedCard.cardType,
            migratedCard.itemId,
          ]);
          if (
            existing &&
            timestampKey(existing.updatedAt) >=
              timestampKey(migratedCard.updatedAt)
          ) {
            continue;
          }
          const progressRow = toSrsCardProgressRow(migratedCard);
          validateProgressRow(progressRow);
          await db.srsCards.put(migratedCard);
          await queue(progressRow);
        }
        await db.srsCards.where("owner").equals(GUEST_OWNER).delete();

        const guestSrsReviews = await db.srsReviews
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const source of guestSrsReviews) {
          const existing = await db.srsReviews.get(source.id);
          if (existing && existing.owner === owner) continue;
          const migratedReview = { ...source, owner };
          const progressRow = toSrsReviewProgressRow(migratedReview);
          validateProgressRow(progressRow);
          await db.srsReviews.put(migratedReview);
          await queue(progressRow);
        }
        await db.srsReviews.where("owner").equals(GUEST_OWNER).delete();

        const guestMnemonics = await db.userMnemonics
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const source of guestMnemonics) {
          const migrated: UserMnemonicRow = { ...source, owner };
          const existing = await db.userMnemonics.get([
            owner,
            migrated.level,
            migrated.kanjiId,
          ]);
          if (
            existing &&
            timestampKey(existing.updatedAt) >= timestampKey(migrated.updatedAt)
          ) {
            continue;
          }
          const progressRow = toUserMnemonicProgressRow(migrated);
          validateProgressRow(progressRow);
          await db.userMnemonics.put(migrated);
          await queue(progressRow);
        }
        await db.userMnemonics.where("owner").equals(GUEST_OWNER).delete();

        const guestNotebooks = await db.notebooks
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const source of guestNotebooks) {
          const migrated = { ...source, owner };
          const existing = await db.notebooks.get(migrated.id);
          if (
            existing &&
            existing.owner === owner &&
            timestampKey(existing.updatedAt) >= timestampKey(migrated.updatedAt)
          ) {
            continue;
          }
          const progressRow = toNotebookProgressRow(migrated);
          validateProgressRow(progressRow);
          await db.notebooks.put(migrated);
          await queue(progressRow);
        }
        await db.notebooks.where("owner").equals(GUEST_OWNER).delete();

        const guestNotebookItems = await db.notebookItems
          .where("owner")
          .equals(GUEST_OWNER)
          .toArray();
        for (const source of guestNotebookItems) {
          const migrated = { ...source, owner };
          const existing = await db.notebookItems.get(migrated.id);
          if (
            existing &&
            existing.owner === owner &&
            timestampKey(existing.updatedAt) >= timestampKey(migrated.updatedAt)
          ) {
            continue;
          }
          const progressRow = toNotebookItemProgressRow(migrated);
          validateProgressRow(progressRow);
          await db.notebookItems.put(migrated);
          await queue(progressRow);
        }
        await db.notebookItems.where("owner").equals(GUEST_OWNER).delete();

        return (
          rows.length > 0 ||
          guestAttempts.length > 0 ||
          guestDrafts.length > 0 ||
          guestSrsCards.length > 0 ||
          guestSrsReviews.length > 0 ||
          guestMnemonics.length > 0 ||
          guestNotebooks.length > 0 ||
          guestNotebookItems.length > 0
        );
      },
    );
  },

  async listPending(owner: string, limit: number) {
    const entries = await db.progressOutbox
      .where("owner")
      .equals(owner)
      .toArray();
    entries.sort(
      (left, right) =>
        PROGRESS_KINDS.indexOf(left.row.kind) -
          PROGRESS_KINDS.indexOf(right.row.kind) ||
        timestampKey(left.row.updatedAt).localeCompare(
          timestampKey(right.row.updatedAt),
        ) ||
        left.opId.localeCompare(right.opId),
    );
    return entries.slice(0, limit);
  },

  async acknowledge(owner: string, opIds: string[]) {
    await db.progressOutbox
      .where("opId")
      .anyOf(opIds)
      .and((entry) => entry.owner === owner)
      .delete();
  },

  async quarantine(
    owner: string,
    entries:
      | string[]
      | Array<{
          opId: string;
          code?: string;
          reason?: string;
          message?: string;
        }>,
    fallbackReason = "server_rejected",
  ) {
    if (!entries.length) return;
    const reasonByOpId = new Map<string, string>();
    for (const entry of entries) {
      if (typeof entry === "string") {
        if (!reasonByOpId.has(entry)) reasonByOpId.set(entry, fallbackReason);
      } else if (!reasonByOpId.has(entry.opId)) {
        reasonByOpId.set(
          entry.opId,
          entry.code ?? entry.reason ?? fallbackReason,
        );
      }
    }
    const opIds = [...reasonByOpId.keys()];
    await db.transaction("rw", [db.progressOutbox, db.settings], async () => {
      const matched = await db.progressOutbox
        .where("opId")
        .anyOf(opIds)
        .and((entry) => entry.owner === owner)
        .toArray();
      if (!matched.length) return;
      const key = outboxRejectedKey(owner);
      const existingRow = await db.settings.get(key);
      const existing = Array.isArray(existingRow?.value)
        ? (existingRow.value as QuarantinedOutboxSummary[])
        : [];
      const quarantinedAt = new Date().toISOString();
      const added: QuarantinedOutboxSummary[] = matched.map((entry) => ({
        opId: entry.opId,
        kind: entry.row.kind,
        itemId: entry.row.id,
        reason: reasonByOpId.get(entry.opId) ?? fallbackReason,
        quarantinedAt,
      }));
      const combined = [...existing, ...added].slice(
        -MAX_QUARANTINED_SUMMARIES,
      );
      await db.settings.put({ key, value: combined });
      await db.progressOutbox.bulkDelete(matched.map((entry) => entry.opId));
    });
  },

  async getCursor(owner: string, kind: ProgressKind) {
    return (await db.progressCursors.get([owner, kind]))?.cursor ?? null;
  },

  async applyPulledPage(
    owner: string,
    kind: ProgressKind,
    after: Cursor | null,
    page: PulledRow[],
  ) {
    if (!page.length) return false;
    return db.transaction(
      "rw",
      [
        db.progress,
        db.progressCursors,
        db.examAttempts,
        db.activeExamDrafts,
        db.srsCards,
        db.srsReviews,
        db.userMnemonics,
        db.notebooks,
        db.notebookItems,
        db.settings,
      ],
      async () => {
        if (await isOwnerRetired(owner))
          throw new DOMException("Owner is retired", "AbortError");
        const current = await progressStore.getCursor(owner, kind);
        if (
          current?.serverUpdatedAt !== after?.serverUpdatedAt ||
          current?.id !== after?.id
        )
          return false;
        for (const { row } of page) {
          if (row.owner !== owner || row.kind !== kind)
            throw new Error("Progress page scope mismatch");
          validateProgressRow(row);
          if (row.kind === "exam_attempts") {
            const incoming = fromExamProgressRow(row);
            const existing = await db.examAttempts.get(incoming.id);
            const merged = existing
              ? mergeExamAttempts(existing, incoming)
              : incoming;
            await db.examAttempts.put(merged);
            let draft = await db.activeExamDrafts.get([
              merged.owner,
              merged.level,
              merged.examId,
            ]);
            const inProgressSameExam = await db.examAttempts
              .where("[owner+level+examId+status]")
              .equals([
                merged.owner,
                merged.level,
                merged.examId,
                "in_progress",
              ])
              .toArray();
            for (const stale of inProgressSameExam) {
              if (stale.id === merged.id) continue;
              if (
                merged.status === "in_progress" ||
                stale.attemptNumber <= merged.attemptNumber
              ) {
                await db.examAttempts.delete(stale.id);
                if (draft && draft.attemptId === stale.id) {
                  await db.activeExamDrafts.delete([
                    merged.owner,
                    merged.level,
                    merged.examId,
                  ]);
                  draft = undefined;
                }
              }
            }
            if (draft && shouldClearDraftAfterPull(draft, existing, merged)) {
              await db.activeExamDrafts.delete([
                merged.owner,
                merged.level,
                merged.examId,
              ]);
            }
            continue;
          }
          if (row.kind === "srs_cards") {
            const incoming = fromSrsCardProgressRow(row);
            const existing = await db.srsCards.get([
              incoming.owner,
              incoming.level,
              incoming.cardType,
              incoming.itemId,
            ]);
            if (
              !existing ||
              timestampKey(incoming.updatedAt) >=
                timestampKey(existing.updatedAt)
            ) {
              await db.srsCards.put(incoming);
            }
            continue;
          }
          if (row.kind === "srs_reviews") {
            const incoming = fromSrsReviewProgressRow(row);
            const existing = await db.srsReviews.get(incoming.id);
            if (!existing) {
              await db.srsReviews.put(incoming);
            }
            continue;
          }
          if (row.kind === "user_mnemonics") {
            const incoming = fromUserMnemonicProgressRow(row);
            const existing = await db.userMnemonics.get([
              incoming.owner,
              incoming.level,
              incoming.kanjiId,
            ]);
            if (
              !existing ||
              timestampKey(incoming.updatedAt) >=
                timestampKey(existing.updatedAt)
            ) {
              await db.userMnemonics.put(incoming);
            }
            continue;
          }
          if (row.kind === "notebooks") {
            const incoming = fromNotebookProgressRow(row);
            const existing = await db.notebooks.get(incoming.id);
            if (
              !existing ||
              (existing.owner === owner &&
                timestampKey(incoming.updatedAt) >=
                  timestampKey(existing.updatedAt))
            ) {
              await db.notebooks.put(incoming);
            }
            continue;
          }
          if (row.kind === "notebook_items") {
            const incoming = fromNotebookItemProgressRow(row);
            const existing = await db.notebookItems.get(incoming.id);
            if (
              !existing ||
              (existing.owner === owner &&
                timestampKey(incoming.updatedAt) >=
                  timestampKey(existing.updatedAt))
            ) {
              await db.notebookItems.put(incoming);
            }
            continue;
          }
          const previous = await getPrevious(row);
          if (previous && "level" in previous && previous.level !== row.level)
            await db.progress.delete(rowKey(previous));
          if (
            !previous ||
            !isState(row) ||
            timestampKey(row.updatedAt) >= timestampKey(previous.updatedAt)
          ) {
            await db.progress.put(row);
          }
        }
        await db.progressCursors.put({
          owner,
          kind,
          cursor: page[page.length - 1].cursor,
        });
        return true;
      },
    );
  },
};
