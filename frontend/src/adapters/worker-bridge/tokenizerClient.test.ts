import { readFileSync } from "node:fs";
import {
  LOCAL_READER_LIMITS,
  type MorphemeToken,
} from "@/core/reader/tokenizerPort";
import { describe, expect, it, vi } from "vitest";
import {
  type TokenizerWorkerRequest,
  type TokenizerWorkerResponse,
  createTokenizerWorkerHandler,
  katakanaToHiragana,
  sha256Hex,
} from "./tokenizer.worker";
import { createWasmTokenizerClient } from "./tokenizerClient";

class FakeTokenizerWorker {
  onmessage: ((event: MessageEvent<TokenizerWorkerResponse>) => void) | null =
    null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: Array<{
    msg: TokenizerWorkerRequest;
    transfer?: Transferable[];
  }> = [];
  terminated = false;

  constructor(
    private readonly behavior: (
      msg: TokenizerWorkerRequest,
      worker: FakeTokenizerWorker,
    ) => void,
  ) {}

  postMessage(msg: TokenizerWorkerRequest, transfer?: Transferable[]): void {
    this.posted.push({ msg, transfer });
    this.behavior(msg, this);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: TokenizerWorkerResponse): void {
    this.onmessage?.({ data } as MessageEvent<TokenizerWorkerResponse>);
  }
}

describe("createWasmTokenizerClient (AD-16 / SEC-E12-01)", () => {
  it("rejects input exceeding 50,000 characters before calling loadPackBytes or waking the worker", async () => {
    const loadPackBytes = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const createWorker = vi.fn();
    const client = createWasmTokenizerClient({
      loadPackBytes,
      createWorker: createWorker as unknown as () => Worker,
    });

    const res = await client.tokenize(
      "あ".repeat(LOCAL_READER_LIMITS.maxChars + 1),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("input-too-large");
    expect(loadPackBytes).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();
    client.dispose();
  });

  it("returns pack-missing gracefully when optional tokenizer-wasm pack is not installed", async () => {
    const createWorker = vi.fn();
    const client = createWasmTokenizerClient({
      loadPackBytes: async () => null,
      createWorker: createWorker as unknown as () => Worker,
    });

    const res = await client.tokenize("図書館へ行きます。");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("pack-missing");
    expect(createWorker).not.toHaveBeenCalled();
    client.dispose();
  });

  it("falls back cleanly with wasm-unavailable if Worker or WebAssembly throws OOM", async () => {
    const client = createWasmTokenizerClient({
      loadPackBytes: async () => {
        throw new RangeError("WebAssembly.Memory(): could not allocate memory");
      },
    });

    const res = await client.tokenize("図書館へ行きます。");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("wasm-unavailable");
    client.dispose();
  });

  it("spawns Worker lazily, transfers pack bytes with expectedSha256, and reuses Worker", async () => {
    const workers: FakeTokenizerWorker[] = [];
    const sampleTokens: MorphemeToken[] = [
      {
        surface: "図書館",
        readingHiragana: "としょかん",
        baseForm: "図書館",
        pos: "名詞",
        jlpt: "n5",
        hasKanji: true,
      },
    ];
    const createWorker = vi.fn(() => {
      const w = new FakeTokenizerWorker((msg, self) => {
        if (msg.type === "init") {
          self.emit({
            type: "ready",
            requestId: msg.requestId,
            sha256: "a".repeat(64),
          });
        } else if (msg.type === "tokenize") {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            tokens: sampleTokens,
          });
        }
      });
      workers.push(w);
      return w as unknown as Worker;
    });

    const client = createWasmTokenizerClient({
      loadPack: async () => ({
        bytes: new Uint8Array([10, 20, 30]),
        expectedSha256: "a".repeat(64),
      }),
      createWorker,
    });
    expect(createWorker).not.toHaveBeenCalled();

    const first = await client.tokenize("図書館");
    expect(first).toEqual({ ok: true, value: sampleTokens });
    expect(createWorker).toHaveBeenCalledTimes(1);
    const initPosted = workers[0]?.posted[0]?.msg;
    expect(initPosted?.type).toBe("init");
    if (initPosted?.type === "init") {
      expect(initPosted.expectedSha256).toBe("a".repeat(64));
    }
    expect(workers[0]?.posted[0]?.transfer?.length).toBe(1);

    const second = await client.tokenize("図書館");
    expect(second).toEqual({ ok: true, value: sampleTokens });
    expect(createWorker).toHaveBeenCalledTimes(1);

    client.dispose();
    expect(workers[0]?.terminated).toBe(true);
  });

  it("terminates stalled Worker on timeout and recovers with a fresh Worker on next call", async () => {
    let spawnCount = 0;
    const workers: FakeTokenizerWorker[] = [];
    const createWorker = vi.fn(() => {
      spawnCount++;
      const current = spawnCount;
      const w = new FakeTokenizerWorker((msg, self) => {
        if (msg.type === "init") {
          self.emit({
            type: "ready",
            requestId: msg.requestId,
            sha256: "b".repeat(64),
          });
        } else if (msg.type === "tokenize" && current === 2) {
          self.emit({
            type: "result",
            requestId: msg.requestId,
            tokens: [
              {
                surface: "行く",
                readingHiragana: "いく",
                baseForm: "行く",
                pos: "動詞",
                hasKanji: true,
              },
            ],
          });
        }
      });
      workers.push(w);
      return w as unknown as Worker;
    });

    const client = createWasmTokenizerClient({
      loadPackBytes: async () => new Uint8Array([1, 2, 3]),
      expectedSha256: "b".repeat(64),
      workerTimeoutMs: 40,
      createWorker,
    });

    const timedOut = await client.tokenize("行く");
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) expect(timedOut.error.code).toBe("timeout");
    expect(workers[0]?.terminated).toBe(true);

    const recovered = await client.tokenize("行く");
    expect(recovered.ok).toBe(true);
    expect(createWorker).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  it("static SEC-E12-01 check: tokenizer.worker.ts makes zero network or eval calls", () => {
    const workerSource = readFileSync(
      new URL("./tokenizer.worker.ts", import.meta.url),
      "utf8",
    );
    expect(workerSource).not.toMatch(/\bfetch\s*\(/);
    expect(workerSource).not.toContain("XMLHttpRequest");
    expect(workerSource).not.toMatch(/importScripts\s*\(\s*["']https?:/i);
    expect(workerSource).not.toMatch(/\beval\s*\(/);
  });

  it("verifies raw SHA-256 inside worker handler, rejects mismatches, and converts Katakana readings to Hiragana", async () => {
    const payloadBytes = new TextEncoder().encode(
      JSON.stringify({
        format: "bsd3-ipadic-compact-v1",
        license: "BSD-3-Clause",
        dictionaryName: "IPADIC-BSD3",
        noticeText: "BSD-3-Clause",
        entries: [
          {
            surface: "図書館",
            readingKatakana: "トショカン",
            baseForm: "図書館",
            pos: "名詞",
            jlpt: "n5",
            pitch: [2],
          },
          {
            surface: "行き",
            readingKatakana: "イキ",
            baseForm: "行く",
            pos: "動詞",
          },
        ],
      }),
    );

    const validSha = await sha256Hex(payloadBytes);
    const handle = createTokenizerWorkerHandler();

    const missingSha = await handle({
      type: "init",
      requestId: 10,
      bytes: payloadBytes,
      expectedSha256: "",
    });
    expect(missingSha).toMatchObject({
      type: "error",
      requestId: 10,
      code: "wasm-unavailable",
    });

    const invalidSha = await handle({
      type: "init",
      requestId: 11,
      bytes: payloadBytes,
      expectedSha256: "not-a-valid-64-hex-sha256",
    });
    expect(invalidSha).toMatchObject({
      type: "error",
      requestId: 11,
      code: "wasm-unavailable",
    });

    const mismatch = await handle({
      type: "init",
      requestId: 1,
      bytes: payloadBytes,
      expectedSha256: "0".repeat(64),
    });
    expect(mismatch.type).toBe("error");

    const ready = await handle({
      type: "init",
      requestId: 2,
      bytes: payloadBytes,
      expectedSha256: validSha,
    });
    expect(ready).toEqual({ type: "ready", requestId: 2, sha256: validSha });

    const tokenized = await handle({
      type: "tokenize",
      requestId: 3,
      text: "図書館へ行きます。",
    });
    expect(tokenized.type).toBe("result");
    if (tokenized.type === "result") {
      expect(tokenized.tokens[0]).toEqual({
        surface: "図書館",
        readingHiragana: "としょかん",
        baseForm: "図書館",
        pos: "名詞",
        jlpt: "n5",
        pitch: [2],
        hasKanji: true,
      });
      expect(tokenized.tokens[1]?.surface).toBe("へ");
      expect(tokenized.tokens[1]?.hasKanji).toBe(false);
      expect(tokenized.tokens[2]?.baseForm).toBe("行く");
      expect(tokenized.tokens[2]?.readingHiragana).toBe("いき");
    }

    expect(katakanaToHiragana("トショカン")).toBe("としょかん");
  });

  it("fails closed on raw .wasm binary instead of returning ready with an empty dictionary", async () => {
    // Minimal valid WebAssembly module header (\0asm v1)
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const validSha = await sha256Hex(wasmBytes);
    const handle = createTokenizerWorkerHandler();

    const response = await handle({
      type: "init",
      requestId: 99,
      bytes: wasmBytes,
      expectedSha256: validSha,
    });

    expect(response).toEqual({
      type: "error",
      requestId: 99,
      code: "wasm-unavailable",
      message: "WASM binary tokenizer bindings are not yet shipped in v0.4.0",
    });

    // Worker must remain uninitialized after fail-closed rejection
    const tokenizeRes = await handle({
      type: "tokenize",
      requestId: 100,
      text: "図書館",
    });
    expect(tokenizeRes).toMatchObject({
      type: "error",
      requestId: 100,
      code: "pack-missing",
    });
  });
});
