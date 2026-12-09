import { readFileSync } from "node:fs";
import {
  LOCAL_READER_LIMITS,
  type MorphemeToken,
} from "@/core/reader/tokenizerPort";
import { describe, expect, it, vi } from "vitest";
import {
  type TokenizerWorkerRequest,
  type TokenizerWorkerResponse,
  type WasmTokenizerBundle,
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
    if (initPosted?.type === "init" && initPosted.protocolVersion !== 2) {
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

  it("supports bsd3-unidic-compact-v2: strips jlpt, preserves 6 SUW compounds, splits OOV kanji without swallowing, and records ambiguous homograph readings", async () => {
    const payloadBytes = new TextEncoder().encode(
      JSON.stringify({
        format: "bsd3-unidic-compact-v2",
        license: "BSD-3-Clause",
        dictionaryName: "UniDic-CWJ-2.1.2-BSD3",
        noticeText: "UniDic Consortium BSD-3-Clause",
        entries: [
          // SUW fragments alongside the 6 SUW-fragile compounds
          {
            surface: "日本",
            readingKatakana: "ニホン",
            baseForm: "日本",
            pos: "名詞",
            jlpt: "n5",
          },
          {
            surface: "日本",
            readingKatakana: "ニッポン",
            baseForm: "日本",
            pos: "名詞",
          },
          {
            surface: "日本",
            readingKatakana: "ニホン",
            baseForm: "日本",
            pos: "名詞",
          },
          { surface: "語", readingKatakana: "ゴ", baseForm: "語", pos: "名詞" },
          {
            surface: "日本語",
            readingKatakana: "ニホンゴ",
            baseForm: "日本語",
            pos: "名詞",
            jlpt: "n5",
          },
          {
            surface: "図書",
            readingKatakana: "トショ",
            baseForm: "図書",
            pos: "名詞",
          },
          {
            surface: "館",
            readingKatakana: "カン",
            baseForm: "館",
            pos: "名詞",
          },
          {
            surface: "図書館",
            readingKatakana: "トショカン",
            baseForm: "図書館",
            pos: "名詞",
            jlpt: "n5",
          },
          {
            surface: "大学",
            readingKatakana: "ダイガク",
            baseForm: "大学",
            pos: "名詞",
          },
          {
            surface: "生",
            readingKatakana: "セイ",
            baseForm: "生",
            pos: "名詞",
          },
          {
            surface: "大学生",
            readingKatakana: "ダイガクセイ",
            baseForm: "大学生",
            pos: "名詞",
          },
          {
            surface: "留学",
            readingKatakana: "リュウガク",
            baseForm: "留学",
            pos: "名詞",
          },
          {
            surface: "留学生",
            readingKatakana: "リュウガクセイ",
            baseForm: "留学生",
            pos: "名詞",
          },
          {
            surface: "自動",
            readingKatakana: "ジドウ",
            baseForm: "自動",
            pos: "名詞",
          },
          {
            surface: "車",
            readingKatakana: "シャ",
            baseForm: "車",
            pos: "名詞",
          },
          {
            surface: "自動車",
            readingKatakana: "ジドウシャ",
            baseForm: "自動車",
            pos: "名詞",
          },
          {
            surface: "お",
            readingKatakana: "オ",
            baseForm: "お",
            pos: "接頭辞",
          },
          {
            surface: "母",
            readingKatakana: "ハハ",
            baseForm: "母",
            pos: "名詞",
          },
          {
            surface: "さん",
            readingKatakana: "サン",
            baseForm: "さん",
            pos: "接尾辞",
          },
          {
            surface: "お母さん",
            readingKatakana: "オカアサン",
            baseForm: "お母さん",
            pos: "名詞",
          },
          {
            surface: "東京",
            readingKatakana: "トウキョウ",
            baseForm: "東京",
            pos: "名詞",
            jlpt: "n4",
          },
          {
            surface: "コーヒー",
            readingKatakana: "コーヒー",
            baseForm: "コーヒー",
            pos: "名詞",
          },
          {
            surface: "学ぶ",
            readingKatakana: "マナブ",
            baseForm: "学ぶ",
            pos: "動詞",
          },
        ],
      }),
    );

    const validSha = await sha256Hex(payloadBytes);
    const handle = createTokenizerWorkerHandler();
    const ready = await handle({
      type: "init",
      requestId: 200,
      bytes: payloadBytes,
      expectedSha256: validSha,
    });
    expect(ready).toEqual({ type: "ready", requestId: 200, sha256: validSha });

    // 1. Sentence with compounds, katakana, and OOV kanji run ("鬱病")
    const sentenceRes = await handle({
      type: "tokenize",
      requestId: 201,
      text: "東京の図書館で日本語とコーヒーを学ぶ。鬱病",
    });
    expect(sentenceRes.type).toBe("result");
    if (sentenceRes.type === "result") {
      const tokyo = sentenceRes.tokens.find((t) => t.surface === "東京");
      expect(tokyo).toMatchObject({
        surface: "東京",
        readingHiragana: "とうきょう",
        hasKanji: true,
      });
      // v2 must strip/ignore any jlpt field
      expect(tokyo?.jlpt).toBeUndefined();

      const library = sentenceRes.tokens.find((t) => t.surface === "図書館");
      expect(library).toMatchObject({
        surface: "図書館",
        readingHiragana: "としょかん",
        hasKanji: true,
      });
      expect(library?.jlpt).toBeUndefined();

      const japanese = sentenceRes.tokens.find((t) => t.surface === "日本語");
      expect(japanese).toMatchObject({
        surface: "日本語",
        readingHiragana: "にほんご",
        hasKanji: true,
      });
      expect(japanese?.jlpt).toBeUndefined();

      // OOV Kanji returns readingHiragana: "" (never surface)
      const oov = sentenceRes.tokens.find((t) => t.surface === "鬱病");
      expect(oov).toEqual({
        surface: "鬱病",
        readingHiragana: "",
        baseForm: "鬱病",
        pos: "名詞",
        hasKanji: true,
      });
    }

    // 2. OOV Kanji immediately before a known dictionary word must NOT swallow it
    const nonSwallowRes = await handle({
      type: "tokenize",
      requestId: 202,
      text: "鬱図書館",
    });
    expect(nonSwallowRes.type).toBe("result");
    if (nonSwallowRes.type === "result") {
      expect(nonSwallowRes.tokens).toEqual([
        {
          surface: "鬱",
          readingHiragana: "",
          baseForm: "鬱",
          pos: "名詞",
          hasKanji: true,
        },
        {
          surface: "図書館",
          readingHiragana: "としょかん",
          baseForm: "図書館",
          pos: "名詞",
          hasKanji: true,
        },
      ]);
    }

    // 3. Homographs keep deterministic first reading and expose distinct readings in ambiguousReadings
    const homographRes = await handle({
      type: "tokenize",
      requestId: 203,
      text: "日本",
    });
    expect(homographRes.type).toBe("result");
    if (homographRes.type === "result") {
      expect(homographRes.tokens).toEqual([
        {
          surface: "日本",
          readingHiragana: "にほん",
          baseForm: "日本",
          pos: "名詞",
          hasKanji: true,
          ambiguousReadings: ["にほん", "にっぽん"],
        },
      ]);
    }

    // 4. All 6 SUW-fragile compounds remain single tokens
    const compoundsRes = await handle({
      type: "tokenize",
      requestId: 204,
      text: "日本語・図書館・大学生・留学生・自動車・お母さん",
    });
    expect(compoundsRes.type).toBe("result");
    if (compoundsRes.type === "result") {
      const surfaces = compoundsRes.tokens
        .filter((t) => t.surface !== "・")
        .map((t) => [t.surface, t.readingHiragana]);
      expect(surfaces).toEqual([
        ["日本語", "にほんご"],
        ["図書館", "としょかん"],
        ["大学生", "だいがくせい"],
        ["留学生", "りゅうがくせい"],
        ["自動車", "じどうしゃ"],
        ["お母さん", "おかあさん"],
      ]);
    }

    // 5. F-10: OOV kana lookahead stops before known dict entries (e.g. "あのお母さん" -> "あの" + "お母さん")
    const kanaLookaheadRes = await handle({
      type: "tokenize",
      requestId: 205,
      text: "あのお母さんとマイコーヒー",
    });
    expect(kanaLookaheadRes.type).toBe("result");
    if (kanaLookaheadRes.type === "result") {
      expect(
        kanaLookaheadRes.tokens.map((t) => [t.surface, t.readingHiragana]),
      ).toEqual([
        ["あの", "あの"],
        ["お母さん", "おかあさん"],
        ["と", "と"],
        ["マイ", "まい"],
        ["コーヒー", "こーひー"],
      ]);
    }

    // 6. F-10: Extended Han (astral surrogate pair 𠮷 U+20BB7) & astral fallback symbol (😀) stay intact
    const astralRes = await handle({
      type: "tokenize",
      requestId: 206,
      text: "𠮷図書館😀",
    });
    expect(astralRes.type).toBe("result");
    if (astralRes.type === "result") {
      expect(astralRes.tokens).toEqual([
        {
          surface: "𠮷",
          readingHiragana: "",
          baseForm: "𠮷",
          pos: "名詞",
          hasKanji: true,
        },
        {
          surface: "図書館",
          readingHiragana: "としょかん",
          baseForm: "図書館",
          pos: "名詞",
          hasKanji: true,
        },
        {
          surface: "😀",
          readingHiragana: "😀",
          baseForm: "😀",
          pos: "記号",
          hasKanji: false,
        },
      ]);
    }
  });
});

describe("WasmTokenizerBundle protocol v2 (TK-14)", () => {
  const MINIMAL_WASM = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ]);
  const SAMPLE_DICT = new Uint8Array([0x44, 0x49, 0x43, 0x54, 0x01, 0x02]);
  const SAMPLE_COMPOUNDS = new TextEncoder().encode(
    JSON.stringify([
      {
        surface: "日本語",
        readingHiragana: "にほんご",
        baseForm: "日本語",
        pos: "名詞",
      },
      {
        surface: "お母さん",
        readingHiragana: "おかあさん",
        baseForm: "お母さん",
        pos: "名詞",
        pitch: [2],
      },
    ]),
  );

  async function buildValidBundle(
    includeCompounds = true,
  ): Promise<WasmTokenizerBundle> {
    const [wasmSha, dictSha, compoundsSha] = await Promise.all([
      sha256Hex(MINIMAL_WASM),
      sha256Hex(SAMPLE_DICT),
      sha256Hex(SAMPLE_COMPOUNDS),
    ]);
    return {
      wasmBytes: MINIMAL_WASM.slice(),
      expectedWasmSha256: wasmSha,
      dictBytes: SAMPLE_DICT.slice(),
      expectedDictSha256: dictSha,
      ...(includeCompounds
        ? {
            compoundsJsonBytes: SAMPLE_COMPOUNDS.slice(),
            expectedCompoundsSha256: compoundsSha,
          }
        : {}),
    };
  }

  function makeUnidicDetails(
    pos: string,
    lemma: string,
    pron: string,
    kana: string,
  ): string[] {
    const details = Array.from({ length: 18 }, () => "*");
    details[0] = pos;
    details[7] = lemma;
    details[9] = pron;
    details[17] = kana;
    return details;
  }

  it("verifies independent SHA-256 digests for wasm, dict, and compoundsJson (fail-closed on any mismatch)", async () => {
    const validBundle = await buildValidBundle(true);
    const instantiateWasm = vi.fn(() => ({
      tokenize: () => [],
    }));
    const handle = createTokenizerWorkerHandler({ instantiateWasm });

    // Mismatch on wasmBytes
    const badWasm = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 1,
      bundle: { ...validBundle, expectedWasmSha256: "0".repeat(64) },
    });
    expect(badWasm).toMatchObject({
      type: "error",
      requestId: 1,
      code: "wasm-unavailable",
    });

    // Mismatch on dictBytes
    const badDict = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 2,
      bundle: { ...validBundle, expectedDictSha256: "0".repeat(64) },
    });
    expect(badDict).toMatchObject({
      type: "error",
      requestId: 2,
      code: "wasm-unavailable",
    });

    // Mismatch on compoundsJsonBytes
    const badCompounds = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 3,
      bundle: { ...validBundle, expectedCompoundsSha256: "0".repeat(64) },
    });
    expect(badCompounds).toMatchObject({
      type: "error",
      requestId: 3,
      code: "wasm-unavailable",
    });

    // Missing expectedCompoundsSha256 when compoundsJsonBytes is provided
    const missingCompoundsSha = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 4,
      bundle: { ...validBundle, expectedCompoundsSha256: "" },
    });
    expect(missingCompoundsSha).toMatchObject({
      type: "error",
      requestId: 4,
      code: "wasm-unavailable",
    });

    // Non-WASM magic bytes
    const nonWasmBytes = new Uint8Array([0x7b, 0x7d, 0x00, 0x00]);
    const nonWasmSha = await sha256Hex(nonWasmBytes);
    const badMagic = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 5,
      bundle: {
        ...validBundle,
        wasmBytes: nonWasmBytes,
        expectedWasmSha256: nonWasmSha,
      },
    });
    expect(badMagic).toMatchObject({
      type: "error",
      requestId: 5,
      code: "wasm-unavailable",
    });

    expect(instantiateWasm).not.toHaveBeenCalled();

    // Valid bundle succeeds
    const ok = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 6,
      bundle: validBundle,
    });
    expect(ok).toEqual({
      type: "ready",
      requestId: 6,
      sha256: validBundle.expectedWasmSha256,
    });
    expect(instantiateWasm).toHaveBeenCalledTimes(1);
  });

  it("extracts UniDic kana (details[17], never pron details[9]), strips jlpt, and runs mergeSuwCompounds post-Viterbi", async () => {
    const bundle = await buildValidBundle(true);
    const handle = createTokenizerWorkerHandler({
      instantiateWasm: () => ({
        tokenize: () => [
          {
            surface: "東京",
            details: makeUnidicDetails(
              "名詞",
              "東京",
              "トーキョー",
              "トウキョウ",
            ),
            jlpt: "n4",
          },
          {
            surface: "の",
            details: makeUnidicDetails("助詞", "の", "ノ", "ノ"),
          },
          {
            surface: "お",
            details: makeUnidicDetails("接頭辞", "お", "オ", "オ"),
          },
          {
            surface: "母",
            details: makeUnidicDetails("名詞", "母", "ハハ", "ハハ"),
          },
          {
            surface: "さん",
            details: makeUnidicDetails("接尾辞", "さん", "サン", "サン"),
          },
          {
            surface: "は",
            details: makeUnidicDetails("助詞", "は", "ワ", "ハ"),
          },
          {
            surface: "日本",
            details: makeUnidicDetails("名詞", "日本", "ニッポン", "ニホン"),
          },
          {
            surface: "語",
            details: makeUnidicDetails("名詞", "語", "ゴ", "ゴ"),
          },
        ],
      }),
    });

    const ready = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 10,
      bundle,
    });
    expect(ready.type).toBe("ready");

    const res = await handle({
      type: "tokenize",
      requestId: 11,
      text: "東京のお母さんは日本語",
    });
    expect(res.type).toBe("result");
    if (res.type === "result") {
      expect(res.tokens).toEqual([
        {
          surface: "東京",
          readingHiragana: "とうきょう",
          baseForm: "東京",
          pos: "名詞",
          hasKanji: true,
        },
        {
          surface: "の",
          readingHiragana: "の",
          baseForm: "の",
          pos: "助詞",
          hasKanji: false,
        },
        {
          surface: "お母さん",
          readingHiragana: "おかあさん",
          baseForm: "お母さん",
          pos: "名詞",
          hasKanji: true,
          pitch: [2],
        },
        {
          surface: "は",
          readingHiragana: "は",
          baseForm: "は",
          pos: "助詞",
          hasKanji: false,
        },
        {
          surface: "日本語",
          readingHiragana: "にほんご",
          baseForm: "日本語",
          pos: "名詞",
          hasKanji: true,
        },
      ]);
      // Ensure jlpt is stripped
      expect(res.tokens[0]?.jlpt).toBeUndefined();
    }
  });

  it("tokenizes 5,000 characters in under 500ms while preserving surface invariant", async () => {
    const bundle = await buildValidBundle(true);
    const unit = "日本";
    const unit2 = "語";
    const unit3 = "は";
    const unit4 = "楽しい";
    const repeatCount = 715; // 715 * 7 = 5,005 chars
    const input = `${unit}${unit2}${unit3}${unit4}。`
      .repeat(repeatCount)
      .slice(0, 5000);

    const handle = createTokenizerWorkerHandler({
      instantiateWasm: () => ({
        tokenize: (text: string) => {
          const out: Array<{ surface: string; details: string[] }> = [];
          let i = 0;
          while (i < text.length) {
            if (text.startsWith("日本", i)) {
              out.push({
                surface: "日本",
                details: makeUnidicDetails("名詞", "日本", "ニホン", "ニホン"),
              });
              i += 2;
            } else if (text.startsWith("楽しい", i)) {
              out.push({
                surface: "楽しい",
                details: makeUnidicDetails(
                  "形容詞",
                  "楽しい",
                  "タノシー",
                  "タノシイ",
                ),
              });
              i += 3;
            } else {
              const ch = text[i] ?? "";
              out.push({
                surface: ch,
                details: makeUnidicDetails("名詞", ch, ch, ch),
              });
              i += 1;
            }
          }
          return out;
        },
      }),
    });

    const ready = await handle({
      type: "init",
      protocolVersion: 2,
      requestId: 20,
      bundle,
    });
    expect(ready.type).toBe("ready");

    const start = performance.now();
    const res = await handle({
      type: "tokenize",
      requestId: 21,
      text: input,
    });
    const elapsedMs = performance.now() - start;

    expect(res.type).toBe("result");
    if (res.type === "result") {
      expect(res.tokens.map((t) => t.surface).join("")).toBe(input);
      expect(res.tokens[0]?.surface).toBe("日本語");
      expect(res.tokens[0]?.readingHiragana).toBe("にほんご");
    }
    expect(elapsedMs).toBeLessThan(500);
  });

  it("falls back to wasm-unavailable on OOM (RangeError) or stub WASM module without bindings", async () => {
    const bundle = await buildValidBundle(false);

    const oomHandle = createTokenizerWorkerHandler({
      instantiateWasm: () => {
        throw new RangeError("WebAssembly.Memory(): could not allocate memory");
      },
    });
    const oomRes = await oomHandle({
      type: "init",
      protocolVersion: 2,
      requestId: 30,
      bundle,
    });
    expect(oomRes).toMatchObject({
      type: "error",
      requestId: 30,
      code: "wasm-unavailable",
    });

    // Default handler without instantiateWasm on minimal stub \0asm fails cleanly
    const defaultHandle = createTokenizerWorkerHandler();
    const stubRes = await defaultHandle({
      type: "init",
      protocolVersion: 2,
      requestId: 31,
      bundle,
    });
    expect(stubRes).toMatchObject({
      type: "error",
      requestId: 31,
      code: "wasm-unavailable",
    });
  });

  it("transfers v2 bundle buffers via client and releases worker + cached pack on dispose()", async () => {
    const bundle = await buildValidBundle(true);
    const workers: FakeTokenizerWorker[] = [];
    const loadPack = vi.fn(async () => ({
      protocolVersion: 2 as const,
      bundle,
    }));

    const client = createWasmTokenizerClient({
      loadPack,
      createWorker: () => {
        const w = new FakeTokenizerWorker((msg, self) => {
          if (msg.type === "init") {
            self.emit({
              type: "ready",
              requestId: msg.requestId,
              sha256: bundle.expectedWasmSha256,
            });
          } else if (msg.type === "tokenize") {
            self.emit({
              type: "result",
              requestId: msg.requestId,
              tokens: [
                {
                  surface: "日本語",
                  readingHiragana: "にほんご",
                  baseForm: "日本語",
                  pos: "名詞",
                  hasKanji: true,
                },
              ],
            });
          }
        });
        workers.push(w);
        return w as unknown as Worker;
      },
    });

    const first = await client.tokenize("日本語");
    expect(first.ok).toBe(true);
    expect(loadPack).toHaveBeenCalledTimes(1);
    const initPosted = workers[0]?.posted[0];
    expect(initPosted?.msg.type).toBe("init");
    if (initPosted?.msg.type === "init") {
      expect(initPosted.msg.protocolVersion).toBe(2);
    }
    expect(initPosted?.transfer?.length).toBe(3);

    client.dispose();
    expect(workers[0]?.terminated).toBe(true);

    // After dispose(), cachedPack must have been released so loadPack is called again
    const afterDispose = await client.tokenize("日本語");
    expect(afterDispose.ok).toBe(true);
    expect(loadPack).toHaveBeenCalledTimes(2);
    expect(workers.length).toBe(2);
    client.dispose();
  });

  it("fails closed with wasm-unavailable when compounds.json bytes and expectedCompoundsSha256 are mismatched (F-10)", async () => {
    const bundle = await buildValidBundle(true);
    const createWorker = vi.fn();

    const missingBytesClient = createWasmTokenizerClient({
      loadPack: async () => ({
        protocolVersion: 2,
        bundle: {
          wasmBytes: bundle.wasmBytes,
          expectedWasmSha256: bundle.expectedWasmSha256,
          dictBytes: bundle.dictBytes,
          expectedDictSha256: bundle.expectedDictSha256,
          expectedCompoundsSha256: bundle.expectedCompoundsSha256,
        },
      }),
      createWorker: createWorker as unknown as () => Worker,
    });
    const res1 = await missingBytesClient.tokenize("日本語");
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error.code).toBe("wasm-unavailable");

    const missingShaClient = createWasmTokenizerClient({
      loadPack: async () => ({
        protocolVersion: 2,
        bundle: {
          wasmBytes: bundle.wasmBytes,
          expectedWasmSha256: bundle.expectedWasmSha256,
          dictBytes: bundle.dictBytes,
          expectedDictSha256: bundle.expectedDictSha256,
          compoundsJsonBytes: bundle.compoundsJsonBytes,
        },
      }),
      createWorker: createWorker as unknown as () => Worker,
    });
    const res2 = await missingShaClient.tokenize("日本語");
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error.code).toBe("wasm-unavailable");

    expect(createWorker).not.toHaveBeenCalled();
    missingBytesClient.dispose();
    missingShaClient.dispose();
  });

  it("does not spawn or leak a Worker if dispose() is called while loadPack() is still pending (F-12)", async () => {
    const bundle = await buildValidBundle(false);
    let resolveLoad!: (
      value: { protocolVersion: 2; bundle: WasmTokenizerBundle } | null,
    ) => void;
    const loadPack = vi.fn(
      () =>
        new Promise<{ protocolVersion: 2; bundle: WasmTokenizerBundle } | null>(
          (resolve) => {
            resolveLoad = resolve;
          },
        ),
    );
    const createWorker = vi.fn();

    const client = createWasmTokenizerClient({
      loadPack,
      createWorker: createWorker as unknown as () => Worker,
    });

    const pendingTokenize = client.tokenize("日本語");
    client.dispose();
    resolveLoad({ protocolVersion: 2, bundle });

    const res = await pendingTokenize;
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("timeout");
    expect(createWorker).not.toHaveBeenCalled();
  });
});
