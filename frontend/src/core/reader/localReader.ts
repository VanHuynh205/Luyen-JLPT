import type {
  UnifiedSearchHit,
  UnifiedSearchIndex,
} from "@/core/dictionary/search";
import type { Result } from "@/core/result";
import { LOCAL_READER_LIMITS, type MorphemeToken } from "./tokenizerPort";

export type ReaderFileErrorCode =
  | "unsupported-ext"
  | "file-too-large"
  | "invalid-utf8"
  | "text-too-long";

export interface ReaderFileError {
  code: ReaderFileErrorCode;
  detail: string;
}

export type JlptBand = "n5" | "n4" | "n3-plus" | "none";

export interface AnnotatedToken {
  token: MorphemeToken;
  ruby?: { base: string; reading: string };
  jlptBand: JlptBand;
  pitch?: number[];
}

const ALLOWED_EXT_RE = /\.(txt|md)$/i;

function failFile(
  code: ReaderFileErrorCode,
  detail: string,
): Result<never, ReaderFileError> {
  return { ok: false, error: { code, detail } };
}

export function decodeReaderFileBytes(
  bytes: Uint8Array,
  filename: string,
): Result<string, ReaderFileError> {
  if (!ALLOWED_EXT_RE.test(filename.trim())) {
    return failFile("unsupported-ext", "Chỉ hỗ trợ tệp văn bản .txt hoặc .md.");
  }

  if (bytes.byteLength > LOCAL_READER_LIMITS.maxFileBytes) {
    return failFile(
      "file-too-large",
      `Tệp vượt quá giới hạn ${Math.floor(LOCAL_READER_LIMITS.maxFileBytes / 1024)} KB.`,
    );
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return failFile("invalid-utf8", "Tệp không phải định dạng UTF-8 hợp lệ.");
  }

  if (text.length > LOCAL_READER_LIMITS.maxChars) {
    return failFile(
      "text-too-long",
      `Văn bản vượt quá giới hạn ${LOCAL_READER_LIMITS.maxChars.toLocaleString("vi-VN")} ký tự.`,
    );
  }

  return { ok: true, value: text };
}

function resolveJlptBand(
  token: MorphemeToken,
  hits: readonly UnifiedSearchHit[],
): JlptBand {
  if (token.jlpt === "n5") return "n5";
  if (token.jlpt === "n4") return "n4";
  if (token.jlpt === "n3" || token.jlpt === "n2" || token.jlpt === "n1") {
    return "n3-plus";
  }
  if (hits.some((h) => h.source.startsWith("minna-"))) {
    return "n4";
  }
  if (hits.some((h) => h.source === "dict-ext")) {
    return "n3-plus";
  }
  return "none";
}

export function annotateMorphemes(
  tokens: readonly MorphemeToken[],
  index: UnifiedSearchIndex,
): AnnotatedToken[] {
  return tokens.map((token) => {
    let hits = index.lookupExact(token.surface);
    if (
      hits.length === 0 &&
      token.baseForm &&
      token.baseForm !== token.surface
    ) {
      hits = index.lookupExact(token.baseForm);
    }

    const ruby =
      token.hasKanji &&
      token.readingHiragana &&
      token.readingHiragana !== token.surface
        ? { base: token.surface, reading: token.readingHiragana }
        : undefined;

    const pitch =
      token.pitch && token.pitch.length > 0
        ? token.pitch
        : hits.find((h) => h.pitch && h.pitch.length > 0)?.pitch;

    return {
      token,
      ...(ruby ? { ruby } : {}),
      jlptBand: resolveJlptBand(token, hits),
      ...(pitch ? { pitch } : {}),
    };
  });
}
