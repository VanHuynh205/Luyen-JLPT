import { normalizePitchLookupKey } from "@/core/audio/pitch";
import type {
  UnifiedSearchHit,
  UnifiedSearchIndex,
} from "@/core/dictionary/search";
import { normalizeQuery } from "@/core/japanese/normalize";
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

export type JlptBand = "n5" | "n4" | "n3-plus" | "curriculum" | "none";

export type TokenLevelBadge =
  | { kind: "curriculum"; label: string; lesson?: number }
  | {
      kind: "tanos-estimate";
      level: "n5" | "n4" | "n3" | "n2" | "n1";
      label: string;
    };

export interface AnnotatedToken {
  token: MorphemeToken;
  ruby?: { base: string; reading: string };
  jlptBand: JlptBand;
  levelBadge?: TokenLevelBadge;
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

function normalizeReaderLookupKey(surface: string, reading: string): string {
  const key = normalizePitchLookupKey(surface, reading);
  const sep = key.indexOf("|");
  if (sep < 0) return key;
  // Keep surface exact while folding reading Katakana -> Hiragana so worker readings match Katakana vocab.
  return `${key.slice(0, sep)}|${normalizeQuery(key.slice(sep + 1))}`;
}

function getCurriculumLabel(hit: UnifiedSearchHit): string | undefined {
  return (hit as UnifiedSearchHit & { curriculumLabel?: string })
    .curriculumLabel;
}

function filterHitsForToken(
  token: MorphemeToken,
  lookupSurface: string,
  matchedByBaseForm: boolean,
  hits: readonly UnifiedSearchHit[],
): readonly UnifiedSearchHit[] {
  if (!token.readingHiragana || hits.length === 0) return hits;

  const targetKey = normalizeReaderLookupKey(
    lookupSurface,
    token.readingHiragana,
  );
  const exactReadingHits = hits.filter(
    (h) =>
      h.reading !== undefined &&
      h.reading.length > 0 &&
      normalizeReaderLookupKey(h.primary, h.reading) === targetKey,
  );
  if (exactReadingHits.length > 0) return exactReadingHits;

  if (matchedByBaseForm) {
    // Conjugated tokens carry surface reading (e.g. 行き/いき) while hits use baseForm (行く/いく).
    return hits;
  }

  // Exact surface lookup: prevent homograph cross-contamination from hits with a different reading.
  return hits.filter((h) => !h.reading);
}

function resolveTokenLevel(
  _token: MorphemeToken,
  hits: readonly UnifiedSearchHit[],
): { jlptBand: JlptBand; levelBadge?: TokenLevelBadge } {
  const minnaHits = hits.filter((h) => h.source.startsWith("minna-"));
  if (minnaHits.length > 0) {
    const lesson = minnaHits.find((h) => h.lesson !== undefined)?.lesson;
    const curriculumLabel = minnaHits
      .map(getCurriculumLabel)
      .find((label) => label !== undefined && label.length > 0);
    return {
      jlptBand: "curriculum",
      levelBadge: {
        kind: "curriculum",
        ...(lesson !== undefined ? { lesson } : {}),
        label:
          curriculumLabel ??
          (lesson !== undefined ? `Bài ${lesson} · Minna` : "Giáo trình Minna"),
      },
    };
  }

  const tanosHit = hits.find(
    (h) =>
      h.source === "dict-ext" &&
      h.jlpt !== undefined &&
      h.jlptSource === "tanos",
  );
  if (tanosHit?.jlpt) {
    const jlptBand: JlptBand =
      tanosHit.jlpt === "n5" ? "n5" : tanosHit.jlpt === "n4" ? "n4" : "n3-plus";
    return {
      jlptBand,
      levelBadge: {
        kind: "tanos-estimate",
        level: tanosHit.jlpt,
        label: `${tanosHit.jlpt.toUpperCase()} ước tính (Tanos)`,
      },
    };
  }

  return { jlptBand: "none", levelBadge: undefined };
}

export function annotateMorphemes(
  tokens: readonly MorphemeToken[],
  index: UnifiedSearchIndex,
): AnnotatedToken[] {
  return tokens.map((token) => {
    let lookupSurface = token.surface;
    let matchedByBaseForm = false;
    let rawHits = index.lookupExact(token.surface);
    if (
      rawHits.length === 0 &&
      token.baseForm &&
      token.baseForm !== token.surface
    ) {
      lookupSurface = token.baseForm;
      matchedByBaseForm = true;
      rawHits = index.lookupExact(token.baseForm);
    }

    const hits = filterHitsForToken(
      token,
      lookupSurface,
      matchedByBaseForm,
      rawHits,
    );

    const ruby =
      token.hasKanji &&
      token.readingHiragana &&
      token.readingHiragana !== token.surface
        ? { base: token.surface, reading: token.readingHiragana }
        : undefined;

    const tokenReadingNorm = token.readingHiragana
      ? normalizeQuery(token.readingHiragana)
      : "";
    const pitchHit = matchedByBaseForm
      ? tokenReadingNorm
        ? hits.find(
            (h) =>
              h.pitch &&
              h.pitch.length > 0 &&
              h.reading !== undefined &&
              h.reading.length > 0 &&
              normalizeQuery(h.reading) === tokenReadingNorm,
          )
        : undefined
      : hits.find((h) => h.pitch && h.pitch.length > 0);
    const pitch =
      token.pitch && token.pitch.length > 0 ? token.pitch : pitchHit?.pitch;

    const { jlptBand, levelBadge } = resolveTokenLevel(token, hits);

    return {
      token,
      ...(ruby ? { ruby } : {}),
      jlptBand,
      ...(levelBadge ? { levelBadge } : {}),
      ...(pitch ? { pitch } : {}),
    };
  });
}
