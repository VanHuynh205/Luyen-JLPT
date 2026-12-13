import { throwIfAborted, withAbortDeadline } from "../abort";
import {
  GUEST_OWNER,
  PROGRESS_KINDS,
  type ProgressKind,
  type ProgressRow,
  timestampKey,
} from "../progress";

export type Cursor = { serverUpdatedAt: string; id: string };
export type PulledRow = { cursor: Cursor; row: ProgressRow };
export type OutboxEntry = { opId: string; owner: string; row: ProgressRow };

export type RejectedOutboxOp = {
  opId: string;
  code: string;
  message?: string;
};

// biome-ignore lint/suspicious/noConfusingVoidType: backward-compatible push handlers return Promise<void>
export type PushResult = void | {
  acceptedOpIds?: string[];
  rejectedOpIds?: string[];
  rejected?: RejectedOutboxOp[];
  partial?: boolean;
};

export interface ProgressSyncStore {
  listPending(owner: string, limit: number): Promise<OutboxEntry[]>;
  acknowledge(owner: string, opIds: string[]): Promise<void>;
  quarantine?(
    owner: string,
    entries:
      | string[]
      | Array<{
          opId: string;
          code?: string;
          reason?: string;
          message?: string;
        }>,
    reason?: string,
  ): Promise<void>;
  getCursor(owner: string, kind: ProgressKind): Promise<Cursor | null>;
  applyPulledPage(
    owner: string,
    kind: ProgressKind,
    after: Cursor | null,
    page: PulledRow[],
  ): Promise<boolean>;
}

export interface ProgressRemote {
  push(
    owner: string,
    entries: OutboxEntry[],
    signal: AbortSignal,
  ): Promise<PushResult>;
  pull(
    owner: string,
    kind: ProgressKind,
    after: Cursor | null,
    limit: number,
    signal: AbortSignal,
  ): Promise<PulledRow[]>;
}

function cursorIdForRow(row: ProgressRow): string {
  return row.kind === "srs_cards" ? row.itemId : row.id;
}

function assertPage(
  owner: string,
  kind: ProgressKind,
  after: Cursor | null,
  page: PulledRow[],
  limit: number,
) {
  if (page.length > limit) throw new Error("Progress page exceeds its limit");
  const afterTime = after && timestampKey(after.serverUpdatedAt);
  let previousTime = afterTime;
  const seenRowIds = new Set<string>();
  for (const { row, cursor } of page) {
    if (
      row.owner !== owner ||
      row.kind !== kind ||
      cursorIdForRow(row) !== cursor.id
    ) {
      throw new Error("Progress page scope mismatch");
    }
    const currentTime = timestampKey(cursor.serverUpdatedAt);
    if (previousTime && currentTime < previousTime)
      throw new Error("Progress cursor did not advance");
    if (after && currentTime === afterTime && cursor.id === after.id) {
      throw new Error("Progress cursor did not advance");
    }
    if (currentTime !== previousTime) seenRowIds.clear();
    if (seenRowIds.has(row.id)) {
      throw new Error("Progress cursor did not advance");
    }
    seenRowIds.add(row.id);
    previousTime = currentTime;
  }
}

export const DEFAULT_BACKGROUND_INTERVAL_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_PULL_CONCURRENCY = 3;
const DEFAULT_MUTATION_DEBOUNCE_MS = 400;

export function createProgressSync({
  store,
  remote,
  owner,
  onChange,
  onComplete,
  onError,
  pageSize = 100,
  backgroundIntervalMs = DEFAULT_BACKGROUND_INTERVAL_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  pullConcurrency = DEFAULT_PULL_CONCURRENCY,
  mutationDebounceMs = DEFAULT_MUTATION_DEBOUNCE_MS,
}: {
  store: ProgressSyncStore;
  remote: ProgressRemote;
  owner: string;
  onChange?: () => void;
  onComplete?: () => void;
  onError?: (error: unknown) => void;
  pageSize?: number;
  backgroundIntervalMs?: number;
  requestTimeoutMs?: number;
  pullConcurrency?: number;
  mutationDebounceMs?: number;
}) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw new Error("Invalid progress page size");
  const resolvedPullConcurrency = Number.isFinite(pullConcurrency)
    ? Math.min(4, Math.max(1, Math.floor(pullConcurrency)))
    : DEFAULT_PULL_CONCURRENCY;
  let inFlight:
    | { controller: AbortController; promise: Promise<void> }
    | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let mutationTimer: ReturnType<typeof setTimeout> | undefined;
  let dirtyAfterPush = false;
  let started = false;
  let stopped = false;
  const online = () => globalThis.navigator?.onLine !== false;
  const isHidden = () =>
    typeof document !== "undefined" && document.visibilityState === "hidden";

  function startBackgroundTimer() {
    if (timer !== undefined || !started || stopped || isHidden()) return;
    timer = setInterval(tick, backgroundIntervalMs);
  }

  function stopBackgroundTimer() {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  }

  function clearMutationTimer() {
    if (mutationTimer === undefined) return;
    clearTimeout(mutationTimer);
    mutationTimer = undefined;
  }

  async function run(signal: AbortSignal) {
    dirtyAfterPush = false;
    let changed = false;
    let pushIncomplete = false;
    try {
      while (true) {
        throwIfAborted(signal);
        const batch = await store.listPending(owner, pageSize);
        if (!batch.length) break;
        throwIfAborted(signal);
        const result = await withAbortDeadline(
          signal,
          requestTimeoutMs,
          (request) => remote.push(owner, batch, request),
        );
        throwIfAborted(signal);
        const batchOpIds = batch.map(({ opId }) => opId);
        const batchOpIdSet = new Set(batchOpIds);
        const rawRejected: RejectedOutboxOp[] = Array.isArray(result?.rejected)
          ? result.rejected
          : (result?.rejectedOpIds ?? []).map((opId) => ({
              opId,
              code: "server_rejected",
            }));
        const rejectedByOpId = new Map<string, RejectedOutboxOp>();
        for (const entry of rawRejected) {
          if (batchOpIdSet.has(entry.opId) && !rejectedByOpId.has(entry.opId)) {
            rejectedByOpId.set(entry.opId, entry);
          }
        }
        const rejected = [...rejectedByOpId.values()];
        const acceptedOpIds = Array.isArray(result?.acceptedOpIds)
          ? [
              ...new Set(
                result.acceptedOpIds.filter(
                  (opId) => batchOpIdSet.has(opId) && !rejectedByOpId.has(opId),
                ),
              ),
            ]
          : batchOpIds.filter((opId) => !rejectedByOpId.has(opId));
        if (rejected.length > 0) {
          if (store.quarantine) {
            await store.quarantine(owner, rejected);
          } else {
            await store.acknowledge(
              owner,
              rejected.map((entry) => entry.opId),
            );
          }
        }
        if (acceptedOpIds.length > 0) {
          await store.acknowledge(owner, acceptedOpIds);
        }
        if (result?.partial) {
          pushIncomplete = true;
          break;
        }
      }

      const pullController = new AbortController();
      const abortPull = () => pullController.abort(signal.reason);
      if (signal.aborted) {
        abortPull();
      } else {
        signal.addEventListener("abort", abortPull, { once: true });
      }
      let nextKindIndex = 0;
      let firstPullError: unknown;
      let hasPullError = false;

      async function pullWorker() {
        while (true) {
          if (pullController.signal.aborted) return;
          const index = nextKindIndex;
          if (index >= PROGRESS_KINDS.length) return;
          nextKindIndex = index + 1;
          const kind = PROGRESS_KINDS[index];
          try {
            while (true) {
              throwIfAborted(pullController.signal);
              if (isHidden()) {
                throw new DOMException("Aborted", "AbortError");
              }
              const cursor = await store.getCursor(owner, kind);
              throwIfAborted(pullController.signal);
              if (isHidden()) {
                throw new DOMException("Aborted", "AbortError");
              }
              const page = await withAbortDeadline(
                pullController.signal,
                requestTimeoutMs,
                (request) =>
                  remote.pull(owner, kind, cursor, pageSize, request),
              );
              throwIfAborted(pullController.signal);
              if (!page.length) break;
              assertPage(owner, kind, cursor, page, pageSize);
              if (await store.applyPulledPage(owner, kind, cursor, page)) {
                changed = true;
                if (page.length < pageSize) break;
              }
            }
          } catch (error) {
            if (!hasPullError) {
              hasPullError = true;
              firstPullError = error;
              pullController.abort(error);
            }
            return;
          }
        }
      }

      try {
        const workerCount = Math.min(
          resolvedPullConcurrency,
          PROGRESS_KINDS.length,
        );
        await Promise.all(
          Array.from({ length: workerCount }, () => pullWorker()),
        );
      } finally {
        signal.removeEventListener("abort", abortPull);
      }
      if (hasPullError) throw firstPullError;
      throwIfAborted(signal);
    } finally {
      // Notify UI whenever at least one page was already committed, even if aborted later.
      if (changed) onChange?.();
    }
    if (!signal.aborted && !pushIncomplete) onComplete?.();
  }

  function syncNow(): Promise<void> {
    if (stopped || !owner || owner === GUEST_OWNER || !online() || isHidden())
      return Promise.resolve();
    if (inFlight) {
      if (!inFlight.controller.signal.aborted) return inFlight.promise;
      return inFlight.promise.catch(() => {}).then(syncNow);
    }
    const controller = new AbortController();
    const flushDirtyFollowUp = () => {
      if (dirtyAfterPush && !stopped && !isHidden() && online()) {
        dirtyAfterPush = false;
        tick();
      }
    };
    const promise = run(controller.signal).then(
      () => {
        inFlight = undefined;
        flushDirtyFollowUp();
      },
      (error) => {
        inFlight = undefined;
        flushDirtyFollowUp();
        throw error;
      },
    );
    inFlight = { controller, promise };
    return promise;
  }

  function tick() {
    if (stopped || isHidden() || !online()) return;
    void syncNow().catch((error) => {
      if (!stopped && !isHidden() && online() && error?.name !== "AbortError")
        onError?.(error);
    });
  }

  function cancel() {
    inFlight?.controller.abort();
  }

  function notifyLocalMutation() {
    if (stopped || !owner || owner === GUEST_OWNER) return;
    if (inFlight) {
      dirtyAfterPush = true;
      clearMutationTimer();
      return;
    }
    clearMutationTimer();
    mutationTimer = setTimeout(() => {
      mutationTimer = undefined;
      if (stopped) return;
      if (inFlight) {
        dirtyAfterPush = true;
        return;
      }
      tick();
    }, mutationDebounceMs);
  }

  function handleVisibilityChange() {
    if (stopped || !started) return;
    if (isHidden()) {
      stopBackgroundTimer();
      clearMutationTimer();
      cancel();
    } else {
      startBackgroundTimer();
      tick();
    }
  }

  return {
    syncNow,
    notifyLocalMutation,
    start() {
      if (started || !owner || owner === GUEST_OWNER) return;
      stopped = false;
      started = true;
      globalThis.window?.addEventListener("online", tick);
      globalThis.window?.addEventListener("offline", cancel);
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", handleVisibilityChange);
      }
      if (!isHidden()) {
        startBackgroundTimer();
        tick();
      }
    },
    stop() {
      stopped = true;
      started = false;
      dirtyAfterPush = false;
      stopBackgroundTimer();
      clearMutationTimer();
      globalThis.window?.removeEventListener("online", tick);
      globalThis.window?.removeEventListener("offline", cancel);
      if (typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      }
      cancel();
      return inFlight?.promise.catch(() => {}) ?? Promise.resolve();
    },
  };
}
