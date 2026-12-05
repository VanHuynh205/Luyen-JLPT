import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { VocabWord } from "../../../frontend/src/core/content/types";
import type {
  DictEntry,
  DictPack,
} from "../../../frontend/src/core/dictionary/types";
import { validateDictPack } from "../../../frontend/src/core/dictionary/validate";
import { safeJsonParse } from "../../../frontend/src/core/extensions/validate";
import {
  type WordClass,
  inferWordClass,
} from "../../../frontend/src/core/japanese/conjugate";
import { normalizeQuery } from "../../../frontend/src/core/japanese/normalize";

export interface SemanticAuditReport {
  accepted: DictEntry[];
  rejected: Array<{ id: string; word: string; reason: string }>;
  minnaOverlapCount: number;
  minnaMismatchWarnings: Array<{
    word: string;
    dictVi: string;
    minnaVi: string;
  }>;
}

const HTML_TAG = /<[^>]+>/;
const PLACEHOLDER_RE =
  /\b(?:TODO|FIXME|TBD)\b|\?\?\?|\[[^\]]*todo[^\]]*\]|\uFFFD/i;
const VI_DIACRITIC_RE =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const ENGLISH_GLOSS_RE =
  /^(?:to|a|an|the)\s+[a-z]|\b(?:the|and|with|from|into|onto|about|quickly|slowly|something|someone|which|that|this|these|those|being|having|making)\b/i;

const ALLOWED_SOURCES = new Set(["jmdict-vi", "wiktionary-vi"]);
const ALLOWED_JLPT = new Set(["n5", "n4", "n3", "n2", "n1"]);
const ALLOWED_WORD_CLASSES = new Set<WordClass>([
  "v1",
  "v2",
  "v3-suru",
  "v3-kuru",
  "adj-i",
  "adj-na",
]);

function isUnsafeText(value: string): boolean {
  return value.includes("\0") || HTML_TAG.test(value);
}

function isLikelyUntranslatedEnglish(sense: string): boolean {
  if (VI_DIACRITIC_RE.test(sense)) return false;
  if (ENGLISH_GLOSS_RE.test(sense)) return true;
  const asciiWords = sense
    .trim()
    .split(/\s+/)
    .filter((w) => /^[a-z]+$/i.test(w));
  return asciiWords.length >= 4;
}

function tokenizeMeaning(text: string): Set<string> {
  return new Set(
    normalizeQuery(text)
      .split(/[\s,;/()·•\-]+/)
      .filter((token) => token.length >= 2),
  );
}

function hasMeaningOverlap(
  dictSenses: string[],
  minnaMeaning: string,
): boolean {
  const minnaNorm = normalizeQuery(minnaMeaning);
  const dictNorm = normalizeQuery(dictSenses.join(" "));
  if (!minnaNorm || !dictNorm) return false;
  if (dictNorm.includes(minnaNorm) || minnaNorm.includes(dictNorm)) return true;
  const minnaTokens = tokenizeMeaning(minnaMeaning);
  const dictTokens = tokenizeMeaning(dictSenses.join(" "));
  for (const t of minnaTokens) {
    if (dictTokens.has(t)) return true;
  }
  return false;
}

export function auditAndBuildDictPack(
  rawEntries: unknown[],
  minnaVocab: VocabWord[],
  kanjiumPitch: Map<string, number[]>,
): SemanticAuditReport {
  const minnaByKey = new Map<string, VocabWord>();
  const minnaByWord = new Map<string, VocabWord>();
  for (const v of minnaVocab) {
    minnaByKey.set(`${v.word}|${v.reading}`, v);
    if (!minnaByWord.has(v.word)) minnaByWord.set(v.word, v);
  }

  const accepted: DictEntry[] = [];
  const rejected: Array<{ id: string; word: string; reason: string }> = [];
  const minnaMismatchWarnings: Array<{
    word: string;
    dictVi: string;
    minnaVi: string;
  }> = [];
  let minnaOverlapCount = 0;

  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      rejected.push({ id: `row-${i}`, word: "", reason: "invalid-record" });
      continue;
    }
    const row = raw as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : `row-${i}`;
    const word = typeof row.word === "string" ? row.word.trim() : "";
    const reading = typeof row.reading === "string" ? row.reading.trim() : "";

    if (!id || !word || !reading) {
      rejected.push({ id, word, reason: "missing-word-or-reading" });
      continue;
    }
    if (isUnsafeText(id) || isUnsafeText(word) || isUnsafeText(reading)) {
      rejected.push({ id, word, reason: "unsafe-content" });
      continue;
    }
    if (
      typeof row.source !== "string" ||
      !ALLOWED_SOURCES.has(row.source) ||
      row.license !== "CC-BY-SA-4.0"
    ) {
      rejected.push({ id, word, reason: "invalid-source-or-license" });
      continue;
    }
    if (!Array.isArray(row.sensesVi) || row.sensesVi.length === 0) {
      rejected.push({ id, word, reason: "empty-senses" });
      continue;
    }

    const sensesVi: string[] = [];
    let senseFailure: string | null = null;
    for (const s of row.sensesVi) {
      if (typeof s !== "string" || s.trim().length === 0) {
        senseFailure = "empty-sense";
        break;
      }
      const trimmed = s.trim();
      if (isUnsafeText(trimmed)) {
        senseFailure = "html-or-null-byte";
        break;
      }
      if (PLACEHOLDER_RE.test(trimmed)) {
        senseFailure = "placeholder-or-garbled";
        break;
      }
      if (isLikelyUntranslatedEnglish(trimmed)) {
        senseFailure = "untranslated-english";
        break;
      }
      sensesVi.push(trimmed);
    }

    if (senseFailure) {
      rejected.push({ id, word, reason: senseFailure });
      continue;
    }

    const pitch = kanjiumPitch.get(`${word}|${reading}`);
    const wordClass =
      typeof row.wordClass === "string" &&
      ALLOWED_WORD_CLASSES.has(row.wordClass as WordClass)
        ? (row.wordClass as WordClass)
        : (inferWordClass(word, reading) ?? undefined);

    const entry: DictEntry = {
      id,
      word,
      reading,
      readingNorm: normalizeQuery(reading),
      sensesVi,
      source: row.source as DictEntry["source"],
      license: "CC-BY-SA-4.0",
    };
    if (
      typeof row.hanViet === "string" &&
      row.hanViet.trim() &&
      !isUnsafeText(row.hanViet)
    ) {
      entry.hanViet = row.hanViet.trim();
    }
    if (pitch && pitch.length > 0) {
      entry.pitch = pitch;
    }
    if (typeof row.jlpt === "string" && ALLOWED_JLPT.has(row.jlpt)) {
      entry.jlpt = row.jlpt as DictEntry["jlpt"];
    }
    if (wordClass) {
      entry.wordClass = wordClass;
    }

    accepted.push(entry);

    const minnaHit =
      minnaByKey.get(`${word}|${reading}`) ?? minnaByWord.get(word);
    if (minnaHit) {
      minnaOverlapCount += 1;
      if (!hasMeaningOverlap(sensesVi, minnaHit.meaning)) {
        minnaMismatchWarnings.push({
          word,
          dictVi: sensesVi.join("; "),
          minnaVi: minnaHit.meaning,
        });
      }
    }
  }

  return {
    accepted,
    rejected,
    minnaOverlapCount,
    minnaMismatchWarnings,
  };
}

export function buildDictPackFromFile(
  root: string,
  sourcePath: string,
  options?: { auditOnly?: boolean; version?: string; kanjiumPath?: string },
): { report: SemanticAuditReport; outPath?: string; sha256?: string } {
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing dictionary source JSON: ${sourcePath}`);
  }
  const rawEntries = safeJsonParse<unknown[]>(readFileSync(sourcePath, "utf8"));
  if (!Array.isArray(rawEntries)) {
    throw new Error("Dictionary source JSON must be an array of entries");
  }

  const vocabPath = join(root, "infra/content/n4/vocabulary.json");
  const minnaVocab = safeJsonParse<VocabWord[]>(
    readFileSync(vocabPath, "utf8"),
  );

  const kanjiumPitch = new Map<string, number[]>();
  const pitchPath =
    options?.kanjiumPath ??
    join(root, "infra/extensions-dist/n4/pitch-n4.json");
  if (existsSync(pitchPath)) {
    const pitchRaw = safeJsonParse<Record<string, number[]>>(
      readFileSync(pitchPath, "utf8"),
    );
    for (const [k, v] of Object.entries(pitchRaw)) {
      if (Array.isArray(v)) kanjiumPitch.set(k, v);
    }
  }

  const report = auditAndBuildDictPack(rawEntries, minnaVocab, kanjiumPitch);
  if (options?.auditOnly) {
    return { report };
  }

  const passRate =
    report.minnaOverlapCount === 0
      ? 1
      : (report.minnaOverlapCount - report.minnaMismatchWarnings.length) /
        report.minnaOverlapCount;

  const entriesHash = createHash("sha256")
    .update(JSON.stringify(report.accepted))
    .digest("hex");

  const pack: DictPack = {
    id: "dict-javi-core",
    version: options?.version ?? "1.0.0",
    entryCount: report.accepted.length,
    sha256: entriesHash,
    auditedAt: new Date().toISOString(),
    qaSummary: {
      totalChecked: rawEntries.length,
      rejectedCount: report.rejected.length,
      minnaCrossCheckPassRate: Number(passRate.toFixed(4)),
    },
    entries: report.accepted,
  };

  const checked = validateDictPack(pack);
  if (!checked.ok) {
    throw new Error(
      `Generated dict pack failed validation (${checked.error.code}): ${checked.error.detail}`,
    );
  }

  const outDir = join(root, "infra/extensions-dist/dict-javi-core");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "dict.json");
  const payload = Buffer.from(
    `${JSON.stringify(checked.value, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(outPath, payload);
  const sha256 = createHash("sha256").update(payload).digest("hex");
  return { report, outPath, sha256 };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const mode = process.argv[2] === "audit" ? "audit" : "build";
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const sourcePath =
    process.argv[3] ?? join(root, "infra/sources/jmdict-vi.json");
  const result = buildDictPackFromFile(root, sourcePath, {
    auditOnly: mode === "audit",
  });
  console.log(
    JSON.stringify(
      {
        mode,
        accepted: result.report.accepted.length,
        rejected: result.report.rejected.length,
        minnaOverlapCount: result.report.minnaOverlapCount,
        minnaMismatchWarnings: result.report.minnaMismatchWarnings.length,
        outPath: result.outPath,
        sha256: result.sha256,
      },
      null,
      2,
    ),
  );
}
