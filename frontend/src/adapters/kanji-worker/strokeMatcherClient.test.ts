import { enqueuePackMutation } from "@/components/account/ExtensionPackManagerCard";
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

  it("invalidates cached stroke index when an extension pack mutation completes", async () => {
    let version = 1;
    const loadIndex = vi.fn(async () =>
      version === 1
        ? sampleIndex
        : [
            ...sampleIndex,
            {
              kanji: "二",
              strokeCount: 1,
              vectors: [
                [
                  [10, 40],
                  [90, 40],
                ],
              ],
            },
          ],
    );
    const workerFactory = vi.fn(() => {
      const w = new FakeWorker((msg, self) => {
        if (msg.type === "match") {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            candidates: [{ kanji: "一", score: 0.9, strokeCount: 1 }],
          });
        }
      });
      return w as unknown as Worker;
    });

    const client = createStrokeMatcherClient({ workerFactory, loadIndex });
    await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(loadIndex).toHaveBeenCalledTimes(1);

    await enqueuePackMutation("kanjivg-n4", "download", async () => {
      version = 2;
    });

    await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(loadIndex).toHaveBeenCalledTimes(2);
    expect(workerFactory).toHaveBeenCalledTimes(2);
    client.terminate();
  });

  it("discards stale fetchIndex() result and skips worker creation if a pack mutation completes in flight", async () => {
    let resolveFirst!: (value: StrokeIndexEntry[] | null) => void;
    const firstPromise = new Promise<StrokeIndexEntry[] | null>((resolve) => {
      resolveFirst = resolve;
    });
    let call = 0;
    const loadIndex = vi.fn(async () => {
      call += 1;
      if (call === 1) return firstPromise;
      return sampleIndex;
    });
    const workerFactory = vi.fn(() => {
      const w = new FakeWorker((msg, self) => {
        if (msg.type === "match") {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            candidates: [{ kanji: "一", score: 0.95, strokeCount: 1 }],
          });
        }
      });
      return w as unknown as Worker;
    });

    const client = createStrokeMatcherClient({ workerFactory, loadIndex });
    const inFlight = client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);

    await enqueuePackMutation("kanjivg-n4", "download", async () => {});
    resolveFirst(sampleIndex);

    await expect(inFlight).resolves.toEqual([]);
    expect(workerFactory).toHaveBeenCalledTimes(0);

    const next = await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(loadIndex).toHaveBeenCalledTimes(2);
    expect(workerFactory).toHaveBeenCalledTimes(1);
    expect(next[0]?.kanji).toBe("一");
    client.terminate();
  });

  it("discards fetchIndex() result and skips worker creation if terminate() is called in flight", async () => {
    let resolveIndex!: (value: StrokeIndexEntry[] | null) => void;
    const loadIndex = vi.fn(
      () =>
        new Promise<StrokeIndexEntry[] | null>((resolve) => {
          resolveIndex = resolve;
        }),
    );
    const workerFactory = vi.fn(() => {
      return new FakeWorker(() => {}) as unknown as Worker;
    });

    const client = createStrokeMatcherClient({ workerFactory, loadIndex });
    const inFlight = client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);

    client.terminate();
    resolveIndex(sampleIndex);

    await expect(inFlight).resolves.toEqual([]);
    expect(workerFactory).toHaveBeenCalledTimes(0);
    await expect(
      client.recognize([
        [
          [10, 50],
          [90, 50],
        ],
      ]),
    ).resolves.toEqual([]);
    expect(loadIndex).toHaveBeenCalledTimes(1);
  });

  it("ignores unrelated non-kanjivg pack mutations without resetting cached index or worker", async () => {
    const loadIndex = vi.fn(async () => sampleIndex);
    const workerFactory = vi.fn(() => {
      const w = new FakeWorker((msg, self) => {
        if (msg.type === "match") {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            candidates: [{ kanji: "一", score: 0.96, strokeCount: 1 }],
          });
        }
      });
      return w as unknown as Worker;
    });

    const client = createStrokeMatcherClient({ workerFactory, loadIndex });
    await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(loadIndex).toHaveBeenCalledTimes(1);
    expect(workerFactory).toHaveBeenCalledTimes(1);

    await enqueuePackMutation("dict-javi-core", "download", async () => {});

    await client.recognize([
      [
        [10, 50],
        [90, 50],
      ],
    ]);
    expect(loadIndex).toHaveBeenCalledTimes(1);
    expect(workerFactory).toHaveBeenCalledTimes(1);
    client.terminate();
  });
});
