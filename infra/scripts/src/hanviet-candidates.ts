export type ReviewedHanVietSourceBasis =
  | "curriculum"
  | "unihan-kVietnamese"
  | "kanjidic2-vietnam";

export interface HanVietCandidateRow {
  kanji: string;
  codePoint: string;
  unihanCandidates: string[];
  kanjidic2Candidates: string[];
  agreed: boolean;
  status: "pending_review";
}

export interface ReviewedHanVietEntry {
  kanji: string;
  hanViet: string;
  status: "reviewed";
  reviewedBy: string;
  reviewedAt: string;
  sourceBasis: Array<ReviewedHanVietSourceBasis>;
}

const KANJIDICTVN_RE = /kanji[\s_-]*dict[\s_-]*vn/i;
const UNIHAN_CODEPOINT_RE = /^U\+([0-9A-Fa-f]{4,6})$/;
const CHARACTER_BLOCK_RE = /<character\b[^>]*>([\s\S]*?)<\/character>/g;
const LITERAL_RE = /<literal>([^<]+)<\/literal>/;
const READING_RE = /<reading\b([^>]*)>([^<]+)<\/reading>/g;
const VIETNAM_RTYPE_RE = /\br_type\s*=\s*(?:"vietnam"|'vietnam')/;
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;

const ALLOWED_SOURCE_BASIS: ReadonlySet<string> =
  new Set<ReviewedHanVietSourceBasis>([
    "curriculum",
    "unihan-kVietnamese",
    "kanjidic2-vietnam",
  ]);

function normalizeCandidate(value: string): string {
  return value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

function appendUnique(target: string[], value: string): void {
  if (value && !target.includes(value)) {
    target.push(value);
  }
}

function formatCodePoint(kanji: string): string {
  const cp = kanji.codePointAt(0);
  if (cp === undefined) {
    throw new Error("Cannot compute codePoint for empty kanji string");
  }
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
}

function areCandidateSetsAgreed(
  unihanCandidates: readonly string[],
  kanjidic2Candidates: readonly string[],
): boolean {
  const unihanSet = new Set(
    unihanCandidates.map(normalizeCandidate).filter(Boolean),
  );
  const kanjidic2Set = new Set(
    kanjidic2Candidates.map(normalizeCandidate).filter(Boolean),
  );
  if (unihanSet.size === 0 || kanjidic2Set.size === 0) {
    return false;
  }
  if (unihanSet.size !== kanjidic2Set.size) {
    return false;
  }
  for (const item of unihanSet) {
    if (!kanjidic2Set.has(item)) {
      return false;
    }
  }
  return true;
}

export function assertNoKanjiDictVn(sources: readonly string[]): void {
  for (const source of sources) {
    if (KANJIDICTVN_RE.test(source)) {
      throw new Error(
        `Disallowed KanjiDictVN source reference detected: "${source}"`,
      );
    }
  }
}

export function parseUnihanVietnamese(content: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const parts = line.split("\t");
    if (parts.length < 3 || parts[1] !== "kVietnamese") {
      continue;
    }
    const cpMatch = UNIHAN_CODEPOINT_RE.exec(parts[0].trim());
    if (!cpMatch) {
      continue;
    }
    const cp = Number.parseInt(cpMatch[1], 16);
    if (!Number.isFinite(cp) || cp > 0x10ffff) {
      continue;
    }
    const kanji = String.fromCodePoint(cp);
    const readings = parts[2].trim().split(/\s+/).filter(Boolean);
    if (readings.length === 0) {
      continue;
    }
    const existing = result.get(kanji) ?? [];
    for (const reading of readings) {
      appendUnique(existing, reading);
    }
    result.set(kanji, existing);
  }
  return result;
}

export function parseKanjidic2Vietnamese(xml: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  CHARACTER_BLOCK_RE.lastIndex = 0;

  let blockMatch: RegExpExecArray | null = CHARACTER_BLOCK_RE.exec(xml);
  while (blockMatch !== null) {
    const block = blockMatch[1];
    const literalMatch = LITERAL_RE.exec(block);
    if (literalMatch) {
      const kanji = literalMatch[1].trim();
      if (kanji) {
        READING_RE.lastIndex = 0;
        const readings = result.get(kanji) ?? [];
        let readingMatch: RegExpExecArray | null = READING_RE.exec(block);
        while (readingMatch !== null) {
          if (VIETNAM_RTYPE_RE.test(readingMatch[1])) {
            appendUnique(readings, readingMatch[2].trim());
          }
          readingMatch = READING_RE.exec(block);
        }
        if (readings.length > 0) {
          result.set(kanji, readings);
        }
      }
    }
    blockMatch = CHARACTER_BLOCK_RE.exec(xml);
  }

  return result;
}

export function buildHanVietReviewQueue(params: {
  targetKanji: readonly string[];
  curriculumReviewed: ReadonlyMap<string, string>;
  unihanMap: ReadonlyMap<string, string[]>;
  kanjidic2Map: ReadonlyMap<string, string[]>;
  sourceNames?: readonly string[];
}): HanVietCandidateRow[] {
  assertNoKanjiDictVn(params.sourceNames ?? []);

  const queue: HanVietCandidateRow[] = [];
  const seen = new Set<string>();

  for (const rawKanji of params.targetKanji) {
    const kanji = rawKanji.trim();
    if (!kanji || seen.has(kanji)) {
      continue;
    }
    seen.add(kanji);

    if (params.curriculumReviewed.get(kanji)?.trim()) {
      continue;
    }

    const unihanCandidates = [...(params.unihanMap.get(kanji) ?? [])];
    const kanjidic2Candidates = [...(params.kanjidic2Map.get(kanji) ?? [])];

    queue.push({
      kanji,
      codePoint: formatCodePoint(kanji),
      unihanCandidates,
      kanjidic2Candidates,
      agreed: areCandidateSetsAgreed(unihanCandidates, kanjidic2Candidates),
      status: "pending_review",
    });
  }

  return queue;
}

function collectStringValues(record: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const value of Object.values(record)) {
    if (typeof value === "string") {
      values.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") {
          values.push(item);
        }
      }
    }
  }
  return values;
}

export function loadReviewedHanVietMap(
  raw: unknown,
): Map<string, ReviewedHanVietEntry> {
  if (!Array.isArray(raw)) {
    throw new Error("Reviewed Han Viet data must be an array");
  }

  const map = new Map<string, ReviewedHanVietEntry>();

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Reviewed Han Viet row[${i}] must be an object`);
    }
    const record = item as Record<string, unknown>;

    assertNoKanjiDictVn(collectStringValues(record));

    if (typeof record.kanji !== "string" || record.kanji.trim().length === 0) {
      throw new Error(`Reviewed Han Viet row[${i}] has invalid kanji`);
    }
    const kanji = record.kanji.trim();
    if (map.has(kanji)) {
      throw new Error(
        `Duplicate kanji "${kanji}" in reviewed Han Viet data at row[${i}]`,
      );
    }

    if (
      typeof record.hanViet !== "string" ||
      record.hanViet.trim().length === 0
    ) {
      throw new Error(
        `Reviewed Han Viet row[${i}] (${kanji}) has invalid hanViet`,
      );
    }
    const hanViet = record.hanViet.trim();

    if (record.status !== "reviewed") {
      throw new Error(
        `Reviewed Han Viet row[${i}] (${kanji}) must have status "reviewed"`,
      );
    }

    if (
      typeof record.reviewedBy !== "string" ||
      record.reviewedBy.trim().length === 0
    ) {
      throw new Error(
        `Reviewed Han Viet row[${i}] (${kanji}) must have non-empty reviewedBy`,
      );
    }
    const reviewedBy = record.reviewedBy.trim();

    if (
      typeof record.reviewedAt !== "string" ||
      !ISO_DATE_RE.test(record.reviewedAt.trim()) ||
      Number.isNaN(Date.parse(record.reviewedAt.trim()))
    ) {
      throw new Error(
        `Reviewed Han Viet row[${i}] (${kanji}) must have valid ISO reviewedAt`,
      );
    }
    const reviewedAt = record.reviewedAt.trim();

    if (!Array.isArray(record.sourceBasis) || record.sourceBasis.length === 0) {
      throw new Error(
        `Reviewed Han Viet row[${i}] (${kanji}) must have non-empty sourceBasis`,
      );
    }
    const sourceBasis: ReviewedHanVietSourceBasis[] = [];
    for (const basis of record.sourceBasis) {
      if (typeof basis !== "string" || !ALLOWED_SOURCE_BASIS.has(basis)) {
        throw new Error(
          `Reviewed Han Viet row[${i}] (${kanji}) has invalid sourceBasis: ${String(basis)}`,
        );
      }
      sourceBasis.push(basis as ReviewedHanVietSourceBasis);
    }

    map.set(kanji, {
      kanji,
      hanViet,
      status: "reviewed",
      reviewedBy,
      reviewedAt,
      sourceBasis,
    });
  }

  return map;
}
