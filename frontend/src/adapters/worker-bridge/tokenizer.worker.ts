import { safeJsonParse } from "../../core/extensions/validate";
import {
  type CompoundMergeRule,
  mergeSuwCompounds,
} from "../../core/reader/compoundMerge";
import type { MorphemeToken } from "../../core/reader/tokenizerPort";

export interface WasmTokenizerBundle {
  wasmBytes: Uint8Array;
  expectedWasmSha256: string;
  dictBytes: Uint8Array;
  expectedDictSha256: string;
  compoundsJsonBytes?: Uint8Array;
  expectedCompoundsSha256?: string;
}

export interface WasmRawToken {
  surface: string;
  details?: readonly string[];
  readingHiragana?: string;
  baseForm?: string;
  pos?: string;
  pitch?: number[];
  jlpt?: unknown;
}

export interface WasmTokenizerEngine {
  tokenize(text: string): readonly WasmRawToken[] | readonly MorphemeToken[];
  dispose?: () => void;
}

export interface TokenizerWorkerHandlerOptions {
  instantiateWasm?: (
    wasmBytes: Uint8Array,
    dictBytes: Uint8Array,
  ) => Promise<WasmTokenizerEngine> | WasmTokenizerEngine;
}

export type TokenizerWorkerRequest =
  | {
      type: "init";
      protocolVersion?: 1;
      requestId: number;
      bytes: Uint8Array;
      expectedSha256: string;
    }
  | {
      type: "init";
      protocolVersion: 2;
      requestId: number;
      bundle: WasmTokenizerBundle;
    }
  | { type: "tokenize"; requestId: number; text: string };

export type TokenizerWorkerResponse =
  | { type: "ready"; requestId: number; sha256: string }
  | { type: "result"; requestId: number; tokens: MorphemeToken[] }
  | {
      type: "error";
      requestId: number;
      code: "wasm-unavailable" | "pack-missing";
      message: string;
    };

export interface WorkerDictEntry {
  surface: string;
  readingKatakana: string;
  baseForm: string;
  pos: string;
  jlpt?: "n5" | "n4" | "n3" | "n2" | "n1";
  pitch?: number[];
  ambiguousReadings?: string[];
}

interface WorkerDictPayload {
  format: string;
  license: string;
  entries: WorkerDictEntry[];
}

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<TokenizerWorkerRequest>) => void) | null;
  postMessage(message: TokenizerWorkerResponse): void;
}

const KANJI_RE = /\p{Script=Han}|々/u;
const HIRAGANA_RE = /^[\u3040-\u309fー]+/;
const KATAKANA_RE = /^[\u30a0-\u30ffー]+/;
const KANJI_RUN_RE = /^(?:\p{Script=Han}|々)+/u;
const ASCII_RUN_RE = /^[A-Za-z0-9_]+/;
const SPACE_RUN_RE = /^\s+/;
const ALLOWED_JLPT = new Set(["n5", "n4", "n3", "n2", "n1"]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const MAX_WASM_DICT_BYTES = 12 * 1024 * 1024;

/** Convert Katakana (U+30A1..U+30F6) to Hiragana for <ruby> readings. */
export function katakanaToHiragana(value: string): string {
  return value.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}

export function containsKanji(value: string): boolean {
  return KANJI_RE.test(value);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer
      : bytes.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function isWasmBinary(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

function parseDictionaryEntries(
  bytes: Uint8Array,
): Map<string, WorkerDictEntry> {
  if (isWasmBinary(bytes)) {
    throw new Error(
      "WASM binary tokenizer bindings are not yet shipped in v0.4.0",
    );
  }

  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const raw = safeJsonParse<Partial<WorkerDictPayload>>(text);
  if (
    !raw ||
    typeof raw !== "object" ||
    raw.license !== "BSD-3-Clause" ||
    !Array.isArray(raw.entries)
  ) {
    throw new Error(
      "Tokenizer dictionary pack must declare BSD-3-Clause entries",
    );
  }

  const stripJlpt = raw.format === "bsd3-unidic-compact-v2";
  const map = new Map<string, WorkerDictEntry>();
  for (const item of raw.entries) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.surface !== "string" ||
      item.surface.length === 0 ||
      typeof item.readingKatakana !== "string" ||
      typeof item.baseForm !== "string" ||
      typeof item.pos !== "string"
    ) {
      continue;
    }
    const existing = map.get(item.surface);
    if (existing) {
      const nextReading = katakanaToHiragana(item.readingKatakana);
      if (existing.ambiguousReadings) {
        if (!existing.ambiguousReadings.includes(nextReading)) {
          existing.ambiguousReadings.push(nextReading);
        }
      } else {
        const primaryReading = katakanaToHiragana(existing.readingKatakana);
        if (nextReading !== primaryReading) {
          existing.ambiguousReadings = [primaryReading, nextReading];
        }
      }
      continue;
    }
    const entry: WorkerDictEntry = {
      surface: item.surface,
      readingKatakana: item.readingKatakana,
      baseForm: item.baseForm,
      pos: item.pos,
    };
    if (
      !stripJlpt &&
      typeof item.jlpt === "string" &&
      ALLOWED_JLPT.has(item.jlpt)
    ) {
      entry.jlpt = item.jlpt;
    }
    if (
      Array.isArray(item.pitch) &&
      item.pitch.every((n) => typeof n === "number" && Number.isInteger(n))
    ) {
      entry.pitch = item.pitch;
    }
    map.set(entry.surface, entry);
  }
  return map;
}

function matchLongestDictEntry(
  text: string,
  start: number,
  dict: ReadonlyMap<string, WorkerDictEntry>,
  maxSurfaceLen: number,
): WorkerDictEntry | undefined {
  if (maxSurfaceLen <= 0) return undefined;
  const upper = Math.min(maxSurfaceLen, text.length - start);
  for (let len = upper; len >= 1; len--) {
    const candidate = dict.get(text.slice(start, start + len));
    if (candidate) return candidate;
  }
  return undefined;
}

function codePointLengthAt(text: string, index: number): number {
  const cp = text.codePointAt(index);
  return cp !== undefined && cp > 0xffff ? 2 : 1;
}

function scanOovRunEnd(
  text: string,
  start: number,
  runEnd: number,
  dict: ReadonlyMap<string, WorkerDictEntry>,
  maxSurfaceLen: number,
): number {
  let end = start + codePointLengthAt(text, start);
  while (
    end < runEnd &&
    !matchLongestDictEntry(text, end, dict, maxSurfaceLen)
  ) {
    end += codePointLengthAt(text, end);
  }
  return end;
}

export function tokenizeWithDictionary(
  text: string,
  dict: ReadonlyMap<string, WorkerDictEntry>,
  maxSurfaceLen: number,
): MorphemeToken[] {
  const tokens: MorphemeToken[] = [];
  let i = 0;

  while (i < text.length) {
    const matched = matchLongestDictEntry(text, i, dict, maxSurfaceLen);

    if (matched) {
      const token: MorphemeToken = {
        surface: matched.surface,
        readingHiragana: katakanaToHiragana(matched.readingKatakana),
        baseForm: matched.baseForm,
        pos: matched.pos,
        hasKanji: containsKanji(matched.surface),
      };
      if (matched.jlpt) token.jlpt = matched.jlpt;
      if (matched.pitch) token.pitch = matched.pitch;
      if (matched.ambiguousReadings && matched.ambiguousReadings.length > 1) {
        token.ambiguousReadings = [...matched.ambiguousReadings];
      }
      tokens.push(token);
      i += matched.surface.length;
      continue;
    }

    const rest = text.slice(i);
    const spaceMatch = SPACE_RUN_RE.exec(rest);
    if (spaceMatch) {
      const surface = spaceMatch[0];
      tokens.push({
        surface,
        readingHiragana: surface,
        baseForm: surface,
        pos: "空白",
        hasKanji: false,
      });
      i += surface.length;
      continue;
    }

    const kanjiMatch = KANJI_RUN_RE.exec(rest);
    if (kanjiMatch) {
      const end = scanOovRunEnd(
        text,
        i,
        i + kanjiMatch[0].length,
        dict,
        maxSurfaceLen,
      );
      const surface = text.slice(i, end);
      tokens.push({
        surface,
        readingHiragana: "",
        baseForm: surface,
        pos: "名詞",
        hasKanji: true,
      });
      i = end;
      continue;
    }

    const katakanaMatch = KATAKANA_RE.exec(rest);
    if (katakanaMatch) {
      const end = scanOovRunEnd(
        text,
        i,
        i + katakanaMatch[0].length,
        dict,
        maxSurfaceLen,
      );
      const surface = text.slice(i, end);
      tokens.push({
        surface,
        readingHiragana: katakanaToHiragana(surface),
        baseForm: surface,
        pos: "名詞",
        hasKanji: false,
      });
      i = end;
      continue;
    }

    const hiraganaMatch = HIRAGANA_RE.exec(rest);
    if (hiraganaMatch) {
      const end = scanOovRunEnd(
        text,
        i,
        i + hiraganaMatch[0].length,
        dict,
        maxSurfaceLen,
      );
      const surface = text.slice(i, end);
      tokens.push({
        surface,
        readingHiragana: surface,
        baseForm: surface,
        pos: "助詞",
        hasKanji: false,
      });
      i = end;
      continue;
    }

    const asciiMatch = ASCII_RUN_RE.exec(rest);
    if (asciiMatch) {
      const surface = asciiMatch[0];
      tokens.push({
        surface,
        readingHiragana: surface,
        baseForm: surface,
        pos: "名詞",
        hasKanji: false,
      });
      i += surface.length;
      continue;
    }

    const charLen = codePointLengthAt(text, i);
    const ch = text.slice(i, i + charLen);
    tokens.push({
      surface: ch,
      readingHiragana: ch,
      baseForm: ch,
      pos: "記号",
      hasKanji: false,
    });
    i += charLen;
  }

  return tokens;
}

async function verifySha256(
  bytes: Uint8Array | undefined,
  expectedSha256: string | undefined,
  label: string,
): Promise<string> {
  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`Empty ${label} bytes`);
  }
  if (
    typeof expectedSha256 !== "string" ||
    !SHA256_HEX_RE.test(expectedSha256)
  ) {
    throw new Error(`Missing or invalid expected SHA-256 for ${label}`);
  }
  const actual = await sha256Hex(bytes);
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(
      `SHA-256 mismatch for ${label} (expected ${expectedSha256}, got ${actual})`,
    );
  }
  return actual;
}

function parseCompoundsJson(bytes: Uint8Array): Map<string, CompoundMergeRule> {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const raw = safeJsonParse<unknown>(text);
  if (!Array.isArray(raw)) {
    throw new Error("Compounds table must be a JSON array");
  }
  const map = new Map<string, CompoundMergeRule>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<CompoundMergeRule>;
    if (
      typeof candidate.surface !== "string" ||
      candidate.surface.length === 0 ||
      typeof candidate.readingHiragana !== "string" ||
      typeof candidate.baseForm !== "string" ||
      typeof candidate.pos !== "string"
    ) {
      continue;
    }
    const rule: CompoundMergeRule = {
      surface: candidate.surface,
      readingHiragana: candidate.readingHiragana,
      baseForm: candidate.baseForm,
      pos: candidate.pos,
    };
    if (
      Array.isArray(candidate.pitch) &&
      candidate.pitch.every((n) => typeof n === "number" && Number.isInteger(n))
    ) {
      rule.pitch = [...candidate.pitch];
    }
    map.set(rule.surface, rule);
  }
  return map;
}

function normalizeWasmToken(raw: WasmRawToken): MorphemeToken {
  const surface = raw.surface;
  const hasKanji = containsKanji(surface);
  const details = Array.isArray(raw.details) ? raw.details : undefined;

  const posDetail = details?.[0];
  const lemmaDetail = details?.[7];
  // UniDic CWJ: column 17 is orthographic kana (never use column 9 pron).
  const kanaDetail = details?.[17];

  const pos =
    typeof posDetail === "string" && posDetail.length > 0 && posDetail !== "*"
      ? posDetail
      : (raw.pos ?? "名詞");
  const baseForm =
    typeof lemmaDetail === "string" &&
    lemmaDetail.length > 0 &&
    lemmaDetail !== "*"
      ? lemmaDetail
      : (raw.baseForm ?? surface);

  let readingHiragana: string;
  if (
    typeof kanaDetail === "string" &&
    kanaDetail.length > 0 &&
    kanaDetail !== "*"
  ) {
    readingHiragana = katakanaToHiragana(kanaDetail);
  } else if (typeof raw.readingHiragana === "string") {
    readingHiragana = katakanaToHiragana(raw.readingHiragana);
  } else {
    readingHiragana = hasKanji ? "" : katakanaToHiragana(surface);
  }

  const token: MorphemeToken = {
    surface,
    readingHiragana,
    baseForm,
    pos,
    hasKanji,
  };
  if (
    Array.isArray(raw.pitch) &&
    raw.pitch.every((n) => typeof n === "number" && Number.isInteger(n))
  ) {
    token.pitch = [...raw.pitch];
  }
  return token;
}

async function defaultInstantiateWasm(
  wasmBytes: Uint8Array,
  _dictBytes: Uint8Array,
): Promise<WasmTokenizerEngine> {
  const buffer =
    wasmBytes.byteOffset === 0 &&
    wasmBytes.byteLength === wasmBytes.buffer.byteLength &&
    wasmBytes.buffer instanceof ArrayBuffer
      ? wasmBytes.buffer
      : wasmBytes.slice().buffer;
  await WebAssembly.instantiate(buffer, {});
  throw new Error(
    "WASM binary tokenizer bindings are not available in this module",
  );
}

export function createTokenizerWorkerHandler(
  options?: TokenizerWorkerHandlerOptions,
) {
  let initialized = false;
  let dict = new Map<string, WorkerDictEntry>();
  let maxSurfaceLen = 0;
  let wasmEngine: WasmTokenizerEngine | null = null;
  let compoundsMap = new Map<string, CompoundMergeRule>();

  return async function handleMessage(
    msg: TokenizerWorkerRequest,
  ): Promise<TokenizerWorkerResponse> {
    if (msg.type === "init") {
      try {
        if (msg.protocolVersion === 2) {
          const { bundle } = msg;
          if (!bundle) {
            return {
              type: "error",
              requestId: msg.requestId,
              code: "pack-missing",
              message: "Missing WasmTokenizerBundle payload",
            };
          }
          const actualWasmSha = await verifySha256(
            bundle.wasmBytes,
            bundle.expectedWasmSha256,
            "lindera.wasm",
          );
          if (!isWasmBinary(bundle.wasmBytes)) {
            return {
              type: "error",
              requestId: msg.requestId,
              code: "wasm-unavailable",
              message: "Invalid WebAssembly binary magic header",
            };
          }
          await verifySha256(
            bundle.dictBytes,
            bundle.expectedDictSha256,
            "dict.bin",
          );
          if (bundle.dictBytes.byteLength > MAX_WASM_DICT_BYTES) {
            return {
              type: "error",
              requestId: msg.requestId,
              code: "wasm-unavailable",
              message: `Tokenizer dictionary exceeds ${MAX_WASM_DICT_BYTES} byte limit`,
            };
          }

          let nextCompounds = new Map<string, CompoundMergeRule>();
          if (
            bundle.compoundsJsonBytes !== undefined ||
            bundle.expectedCompoundsSha256 !== undefined
          ) {
            await verifySha256(
              bundle.compoundsJsonBytes,
              bundle.expectedCompoundsSha256,
              "compounds.json",
            );
            if (bundle.compoundsJsonBytes) {
              nextCompounds = parseCompoundsJson(bundle.compoundsJsonBytes);
            }
          }

          const instantiate =
            options?.instantiateWasm ?? defaultInstantiateWasm;
          const engine = await instantiate(bundle.wasmBytes, bundle.dictBytes);

          wasmEngine?.dispose?.();
          wasmEngine = engine;
          compoundsMap = nextCompounds;
          dict = new Map<string, WorkerDictEntry>();
          maxSurfaceLen = 0;
          initialized = true;
          return {
            type: "ready",
            requestId: msg.requestId,
            sha256: actualWasmSha,
          };
        }

        if (!msg.bytes || msg.bytes.byteLength === 0) {
          return {
            type: "error",
            requestId: msg.requestId,
            code: "pack-missing",
            message: "Empty tokenizer-wasm pack bytes",
          };
        }
        if (
          typeof msg.expectedSha256 !== "string" ||
          !SHA256_HEX_RE.test(msg.expectedSha256)
        ) {
          return {
            type: "error",
            requestId: msg.requestId,
            code: "wasm-unavailable",
            message:
              "Missing or invalid expectedSha256 for tokenizer-wasm pack verification",
          };
        }
        const actualSha256 = await sha256Hex(msg.bytes);
        if (actualSha256 !== msg.expectedSha256.toLowerCase()) {
          return {
            type: "error",
            requestId: msg.requestId,
            code: "wasm-unavailable",
            message: `SHA-256 mismatch for tokenizer-wasm pack (expected ${msg.expectedSha256}, got ${actualSha256})`,
          };
        }

        const parsed = parseDictionaryEntries(msg.bytes);
        let maxLen = 0;
        for (const key of parsed.keys()) {
          if (key.length > maxLen) maxLen = key.length;
        }
        wasmEngine?.dispose?.();
        wasmEngine = null;
        compoundsMap = new Map<string, CompoundMergeRule>();
        dict = parsed;
        maxSurfaceLen = maxLen;
        initialized = true;
        return {
          type: "ready",
          requestId: msg.requestId,
          sha256: actualSha256,
        };
      } catch (error) {
        return {
          type: "error",
          requestId: msg.requestId,
          code: "wasm-unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Failed to initialize tokenizer worker",
        };
      }
    }

    if (!initialized) {
      return {
        type: "error",
        requestId: msg.requestId,
        code: "pack-missing",
        message: "Tokenizer worker not initialized",
      };
    }

    try {
      const tokens = wasmEngine
        ? mergeSuwCompounds(
            wasmEngine.tokenize(msg.text).map(normalizeWasmToken),
            compoundsMap,
          )
        : tokenizeWithDictionary(msg.text, dict, maxSurfaceLen);
      return {
        type: "result",
        requestId: msg.requestId,
        tokens,
      };
    } catch (error) {
      return {
        type: "error",
        requestId: msg.requestId,
        code: "wasm-unavailable",
        message: error instanceof Error ? error.message : "Tokenization failed",
      };
    }
  };
}

const workerScope = globalThis as unknown as WorkerScopeLike;

if (typeof workerScope.postMessage === "function") {
  const handle = createTokenizerWorkerHandler();
  workerScope.onmessage = (event: MessageEvent<TokenizerWorkerRequest>) => {
    void handle(event.data).then((response) => {
      workerScope.postMessage(response);
    });
  };
}
