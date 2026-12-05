import { safeJsonParse } from "@/core/extensions/validate";
import type { MorphemeToken } from "@/core/reader/tokenizerPort";

export type TokenizerWorkerRequest =
  | {
      type: "init";
      requestId: number;
      bytes: Uint8Array;
      expectedSha256: string;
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

const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf々]/;
const HIRAGANA_RE = /^[\u3040-\u309fー]+/;
const KATAKANA_RE = /^[\u30a0-\u30ffー]+/;
const KANJI_RUN_RE = /^[\u4e00-\u9faf\u3400-\u4dbf々]+/;
const ASCII_RUN_RE = /^[A-Za-z0-9_]+/;
const SPACE_RUN_RE = /^\s+/;
const ALLOWED_JLPT = new Set(["n5", "n4", "n3", "n2", "n1"]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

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
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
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
    if (
      typeof WebAssembly === "undefined" ||
      !WebAssembly.validate(bytes as BufferSource)
    ) {
      throw new Error("Invalid or unsupported WebAssembly tokenizer module");
    }
    // shortcut: native Lindera-WASM binary dictionary hook; falls back to empty entry table until WASM binary bindings are shipped.
    return new Map();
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
    const entry: WorkerDictEntry = {
      surface: item.surface,
      readingKatakana: item.readingKatakana,
      baseForm: item.baseForm,
      pos: item.pos,
    };
    if (typeof item.jlpt === "string" && ALLOWED_JLPT.has(item.jlpt)) {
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

export function tokenizeWithDictionary(
  text: string,
  dict: ReadonlyMap<string, WorkerDictEntry>,
  maxSurfaceLen: number,
): MorphemeToken[] {
  const tokens: MorphemeToken[] = [];
  let i = 0;

  while (i < text.length) {
    let matched: WorkerDictEntry | undefined;
    if (maxSurfaceLen > 0) {
      const upper = Math.min(maxSurfaceLen, text.length - i);
      for (let len = upper; len >= 1; len--) {
        const candidate = dict.get(text.slice(i, i + len));
        if (candidate) {
          matched = candidate;
          break;
        }
      }
    }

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
      const surface = kanjiMatch[0];
      tokens.push({
        surface,
        readingHiragana: surface,
        baseForm: surface,
        pos: "名詞",
        hasKanji: true,
      });
      i += surface.length;
      continue;
    }

    const katakanaMatch = KATAKANA_RE.exec(rest);
    if (katakanaMatch) {
      const surface = katakanaMatch[0];
      tokens.push({
        surface,
        readingHiragana: katakanaToHiragana(surface),
        baseForm: surface,
        pos: "名詞",
        hasKanji: false,
      });
      i += surface.length;
      continue;
    }

    const hiraganaMatch = HIRAGANA_RE.exec(rest);
    if (hiraganaMatch) {
      const surface = hiraganaMatch[0];
      tokens.push({
        surface,
        readingHiragana: surface,
        baseForm: surface,
        pos: "助詞",
        hasKanji: false,
      });
      i += surface.length;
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

    const ch = rest[0] ?? "";
    tokens.push({
      surface: ch,
      readingHiragana: ch,
      baseForm: ch,
      pos: "記号",
      hasKanji: false,
    });
    i += 1;
  }

  return tokens;
}

export function createTokenizerWorkerHandler() {
  let initialized = false;
  let dict = new Map<string, WorkerDictEntry>();
  let maxSurfaceLen = 0;

  return async function handleMessage(
    msg: TokenizerWorkerRequest,
  ): Promise<TokenizerWorkerResponse> {
    if (msg.type === "init") {
      try {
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
      const tokens = tokenizeWithDictionary(msg.text, dict, maxSurfaceLen);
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
