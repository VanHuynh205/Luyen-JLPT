import { loadStrokeIndex } from "@/adapters/extensions/kanjivgSource";
import {
  getPackMutationVersion,
  subscribePackMutations,
} from "@/adapters/extensions/packEvents";
import type {
  KanjiMatchCandidate,
  StrokeIndexEntry,
} from "@/core/kanji/kanjivgTypes";
import {
  type DrawnStroke,
  WORKER_MATCH_TIMEOUT_MS,
} from "@/core/kanji/strokeMatcher";
import type {
  StrokeMatcherWorkerRequest,
  StrokeMatcherWorkerResponse,
} from "./strokeMatcher.worker";

export interface StrokeMatcherClientOptions {
  workerFactory?: () => Worker;
  loadIndex?: () => Promise<StrokeIndexEntry[] | null>;
  timeoutMs?: number;
}

export interface StrokeMatcherClient {
  recognize(
    strokes: DrawnStroke[],
    topK?: number,
  ): Promise<KanjiMatchCandidate[]>;
  terminate(): void;
}

interface PendingRequest {
  id: number;
  resolve: (candidates: KanjiMatchCandidate[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function defaultWorkerFactory(): Worker {
  return new Worker(new URL("./strokeMatcher.worker.ts", import.meta.url), {
    type: "module",
  });
}

export function createStrokeMatcherClient(
  options: StrokeMatcherClientOptions = {},
): StrokeMatcherClient {
  const workerFactory = options.workerFactory ?? defaultWorkerFactory;
  const fetchIndex = options.loadIndex ?? loadStrokeIndex;
  const timeoutMs = options.timeoutMs ?? WORKER_MATCH_TIMEOUT_MS;

  let worker: Worker | null = null;
  let initialized = false;
  let cachedIndex: StrokeIndexEntry[] | null = null;
  let nextRequestId = 1;
  let pending: PendingRequest | null = null;
  let lastPackVersion = getPackMutationVersion();
  let generation = 0;
  let terminated = false;

  function clearPending(error?: Error) {
    if (!pending) return;
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    if (error) current.reject(error);
  }

  function destroyWorker(reason?: Error) {
    clearPending(reason);
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    initialized = false;
  }

  const unsubscribePackMutations = subscribePackMutations((mutatedPackId) => {
    const latestVersion = getPackMutationVersion();
    if (latestVersion === lastPackVersion) return;
    lastPackVersion = latestVersion;
    if (mutatedPackId && !mutatedPackId.startsWith("kanjivg-")) return;
    generation += 1;
    cachedIndex = null;
    destroyWorker(new Error("KanjiVG pack changed"));
  });

  function ensureWorker(): Worker {
    if (worker) return worker;
    const spawned = workerFactory();
    spawned.onmessage = (event: MessageEvent<StrokeMatcherWorkerResponse>) => {
      const msg = event.data;
      if (!pending || msg.requestId !== pending.id) return;
      const current = pending;
      pending = null;
      clearTimeout(current.timer);
      if (msg.type === "result") {
        current.resolve(msg.candidates);
      } else {
        current.reject(new Error(msg.message));
      }
    };
    spawned.onerror = (event) => {
      destroyWorker(
        new Error(event.message || "Handwriting matcher worker error"),
      );
    };
    worker = spawned;
    initialized = false;
    return spawned;
  }

  return {
    async recognize(
      strokes: DrawnStroke[],
      topK = 10,
    ): Promise<KanjiMatchCandidate[]> {
      if (terminated || strokes.length === 0) return [];
      if (!cachedIndex) {
        const startGen = generation;
        const loaded = await fetchIndex();
        if (terminated || generation !== startGen) {
          return [];
        }
        if (!loaded || loaded.length === 0) {
          return [];
        }
        cachedIndex = loaded;
      }

      const activeWorker = ensureWorker();
      if (!initialized) {
        const initMsg: StrokeMatcherWorkerRequest = {
          type: "init",
          index: cachedIndex,
        };
        activeWorker.postMessage(initMsg);
        initialized = true;
      }

      // Cancel any superseded in-flight request
      if (pending) {
        clearPending(
          new Error("Superseded by newer stroke recognition request"),
        );
      }

      const requestId = nextRequestId++;
      return new Promise<KanjiMatchCandidate[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          destroyWorker(
            new Error(`Stroke matcher worker timeout after ${timeoutMs}ms`),
          );
        }, timeoutMs);

        pending = { id: requestId, resolve, reject, timer };
        const matchMsg: StrokeMatcherWorkerRequest = {
          type: "match",
          requestId,
          strokes,
          topK,
        };
        activeWorker.postMessage(matchMsg);
      });
    },

    terminate() {
      terminated = true;
      generation += 1;
      unsubscribePackMutations();
      cachedIndex = null;
      destroyWorker(new Error("Stroke matcher client terminated"));
    },
  };
}
