import type {
  KanjiMatchCandidate,
  StrokeIndexEntry,
} from "@/core/kanji/kanjivgTypes";
import {
  type DrawnStroke,
  matchKanjiStrokes,
} from "@/core/kanji/strokeMatcher";

export type StrokeMatcherWorkerRequest =
  | { type: "init"; index: StrokeIndexEntry[] }
  | { type: "match"; requestId: number; strokes: DrawnStroke[]; topK?: number };

export type StrokeMatcherWorkerResponse =
  | { type: "result"; requestId: number; candidates: KanjiMatchCandidate[] }
  | { type: "error"; requestId: number; message: string };

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<StrokeMatcherWorkerRequest>) => void) | null;
  postMessage(message: StrokeMatcherWorkerResponse): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

let strokeIndex: StrokeIndexEntry[] = [];

workerScope.onmessage = (event: MessageEvent<StrokeMatcherWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === "init") {
    strokeIndex = msg.index;
    return;
  }

  try {
    const candidates = matchKanjiStrokes(msg.strokes, strokeIndex, msg.topK);
    workerScope.postMessage({
      type: "result",
      requestId: msg.requestId,
      candidates,
    });
  } catch (err) {
    workerScope.postMessage({
      type: "error",
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : "Stroke match failed",
    });
  }
};
