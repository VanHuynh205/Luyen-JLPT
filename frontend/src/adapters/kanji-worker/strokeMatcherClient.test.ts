import type {
  KanjiMatchCandidate,
  StrokeIndexEntry,
} from "@/core/kanji/kanjivgTypes";
import { describe, expect, it, vi } from "vitest";
import type {
  StrokeMatcherWorkerRequest,
  StrokeMatcherWorkerResponse,
} from "./strokeMatcher.worker";
import { createStrokeMatcherClient } from "./strokeMatcherClient";

class FakeWorker {
  onmessage:
    | ((event: MessageEvent<StrokeMatcherWorkerResponse>) => void)
    | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: StrokeMatcherWorkerRequest[] = [];
  terminated = false;

  constructor(
    private readonly behavior: (
      msg: StrokeMatcherWorkerRequest,
      worker: FakeWorker,
    ) => void,
  ) {}

  postMessage(msg: StrokeMatcherWorkerRequest): void {
    this.posted.push(msg);
    this.behavior(msg, this);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: StrokeMatcherWorkerResponse): void {
    this.onmessage?.({ data } as MessageEvent<StrokeMatcherWorkerResponse>);
  }
}

const sampleIndex: StrokeIndexEntry[] = [
  {
    kanji: "一",
    strokeCount: 1,
    vectors: [
      [
        [10, 50],
        [90, 50],
      ],
    ],
  },
];

describe("strokeMatcherClient (FR-34 / AD-16 / SEC-E10-03)", () => {
  it("spawns Worker lazily only on first recognize() and resolves candidates", async () => {
    const created: FakeWorker[] = [];
    const workerFactory = vi.fn(() => {
      const w = new FakeWorker((msg, self) => {
        if (msg.type === "match") {
          const candidates: KanjiMatchCandidate[] = [
            { kanji: "一", score: 0.96, strokeCount: 1 },
          ];
          self.emit({ type: "result", requestId: msg.requestId, candidates });
        }
      });
      created.push(w);
      return w as unknown as Worker;
    });

    const client = createStrokeMatcherClient({
      workerFactory,
      loadIndex: async () => sampleIndex,
    });
    expect(workerFactory).toHaveBeenCalledTimes(0);

    const res = await client.recognize(
      [
        [
          [10, 50],
          [90, 50],
        ],
      ],
      5,
    );
    expect(workerFactory).toHaveBeenCalledTimes(1);
    expect(created[0]?.posted[0]).toEqual({ type: "init", index: sampleIndex });
    expect(res).toEqual([{ kanji: "一", score: 0.96, strokeCount: 1 }]);

    // Second call reuses existing worker
    await client.recognize(
      [
        [
          [10, 50],
          [90, 50],
        ],
      ],
      5,
    );
    expect(workerFactory).toHaveBeenCalledTimes(1);

    client.terminate();
    expect(created[0]?.terminated).toBe(true);
  });

  it("terminates stalled Worker on timeout and spawns a fresh Worker on next call", async () => {
    let spawnCount = 0;
    const workers: FakeWorker[] = [];
    const workerFactory = vi.fn(() => {
      spawnCount++;
      const current = spawnCount;
      const w = new FakeWorker((msg, self) => {
        if (msg.type === "match" && current === 2) {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            candidates: [{ kanji: "一", score: 0.9, strokeCount: 1 }],
          });
        }
      });
      workers.push(w);
      return w as unknown as Worker;
    });

    const client = createStrokeMatcherClient({
      workerFactory,
      loadIndex: async () => sampleIndex,
      timeoutMs: 50,
    });

    await expect(
      client.recognize([
        [
          [10, 50],
          [90, 50],
        ],
      ]),
    ).rejects.toThrow(/timeout/i);
    expect(workers[0]?.terminated).toBe(true);

    const recovered = await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(workerFactory).toHaveBeenCalledTimes(2);
    expect(recovered[0]?.kanji).toBe("一");
    client.terminate();
  });
});
