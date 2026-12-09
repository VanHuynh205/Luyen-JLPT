import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  CompoundComponent,
  CompoundEntry,
  GrammarConnections,
  GrammarExample,
  GrammarPattern,
  GrammarQuizQuestion,
  KanjiEntry,
  PackTable,
  ReadingPassage,
  ReadingQuestion,
  ReadingVocab,
  VocabSection,
  VocabWord,
} from "../../../frontend/src/core/content/types";
import { importDatasetTables } from "./import-dataset";
import { tableFilename, writeTable } from "./write-table";

const MAX_ID_LENGTH = 128;
const METADATA_KEYS = ["origin", "image_ids", "reference_ids"] as const;
const VOCAB_SECTIONS: readonly VocabSection[] = [
  "từ chính",
  "hội thoại",
  "đọc",
  "ghi tay",
];

export const CANONICAL_N3_WORD_TYPE_TAGS = [
  "danh từ",
  "động từ する",
  "tự động từ",
  "tha động từ",
  "động từ",
  "tính từ い",
  "tính từ な",
  "phó từ",
  "liên từ",
  "liên thể từ",
] as const;

export type CanonicalN3WordTypeTag =
  (typeof CANONICAL_N3_WORD_TYPE_TAGS)[number];

export interface NormalizedWordType {
  wordType: string;
  wordTypeRaw: string;
  wordTypeTags: CanonicalN3WordTypeTag[];
}

const WORD_TYPE_ALIASES: ReadonlyMap<string, CanonicalN3WordTypeTag> = new Map([
  ...CANONICAL_N3_WORD_TYPE_TAGS.map((tag) => [tag, tag] as const),
  ["danh từ (katakana)", "danh từ"],
  ["động từ (tự động từ)", "tự động từ"],
  ["động từ (tha động từ)", "tha động từ"],
  ["động từ (nhóm 3)", "động từ する"],
  ["tính từ đuôi い", "tính từ い"],
  ["tính từ đuôi な", "tính từ な"],
]);

export function normalizeN3WordType(raw: string): NormalizedWordType {
  if (!raw.trim()) {
    throw new Error("empty word_type");
  }
  const seen = new Set<CanonicalN3WordTypeTag>();
  for (const part of raw.split("/")) {
    const key = part.trim().toLowerCase().replace(/\s+/g, " ");
    const canonical = WORD_TYPE_ALIASES.get(key);
    if (!canonical) {
      throw new Error(`unknown word_type tag "${part.trim() || raw}"`);
    }
    seen.add(canonical);
  }
  const wordTypeTags = CANONICAL_N3_WORD_TYPE_TAGS.filter((tag) =>
    seen.has(tag),
  );
  return {
    wordType: wordTypeTags.join(" / "),
    wordTypeRaw: raw,
    wordTypeTags,
  };
}

type RawRow = Record<string, unknown>;

function isPlainObject(value: unknown): value is RawRow {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonl(file: string): { row: RawRow; line: number }[] {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .flatMap((text, index) => {
      if (!text.trim()) return [];
      const line = index + 1;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error(`${file}:${line}: invalid JSON`);
      }
      if (!isPlainObject(raw)) {
        throw new Error(`${file}:${line}: expected an object`);
      }
      return [{ row: raw, line }];
    });
}

function assertAllowedKeys(
  file: string,
  line: number,
  obj: RawRow,
  allowed: ReadonlySet<string>,
): void {
  const unknown = Object.keys(obj).find((key) => !allowed.has(key));
  if (unknown !== undefined) {
    throw new Error(`${file}:${line}: unmapped source field ${unknown}`);
  }
}

function buildId(
  file: string,
  line: number,
  prefix: string,
  rawId: unknown,
  seenIds: Set<string>,
): string {
  if (typeof rawId !== "string" || !rawId.trim()) {
    throw new Error(`${file}:${line}: invalid id`);
  }
  const id = `${prefix}${rawId}`;
  if (id.length > MAX_ID_LENGTH) {
    throw new Error(`${file}:${line}: id exceeds ${MAX_ID_LENGTH} characters`);
  }
  if (seenIds.has(id)) {
    throw new Error(`${file}:${line}: duplicate id ${id}`);
  }
  seenIds.add(id);
  return id;
}

function reqString(
  file: string,
  line: number,
  row: RawRow,
  ...keys: string[]
): string {
  for (const key of keys) {
    if (typeof row[key] === "string") return row[key];
  }
  throw new Error(`${file}:${line}: invalid ${keys.join("/")}`);
}

function optString(
  file: string,
  line: number,
  row: RawRow,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = row[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      throw new Error(`${file}:${line}: invalid ${key}`);
    }
    return value;
  }
  return undefined;
}

function reqStringArray(
  file: string,
  line: number,
  row: RawRow,
  ...keys: string[]
): string[] {
  for (const key of keys) {
    const value = row[key];
    if (value === undefined) continue;
    if (
      Array.isArray(value) &&
      value.every((item) => typeof item === "string")
    ) {
      return value;
    }
    throw new Error(`${file}:${line}: invalid ${key}`);
  }
  throw new Error(`${file}:${line}: invalid ${keys.join("/")}`);
}

function parseQuestions(
  file: string,
  line: number,
  raw: unknown,
): ReadingQuestion[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${file}:${line}: invalid questions`);
  }
  const allowed = new Set([
    "question",
    "choices",
    "answerIndex",
    "answer_index",
    "explanation",
  ]);
  return raw.map((item) => {
    if (!isPlainObject(item)) {
      throw new Error(`${file}:${line}: invalid question item`);
    }
    assertAllowedKeys(file, line, item, allowed);
    const question = reqString(file, line, item, "question");
    const choices = reqStringArray(file, line, item, "choices");
    const answerIndex = item.answerIndex ?? item.answer_index;
    if (
      typeof answerIndex !== "number" ||
      !Number.isSafeInteger(answerIndex) ||
      answerIndex < 0 ||
      answerIndex >= choices.length
    ) {
      throw new Error(`${file}:${line}: invalid answerIndex`);
    }
    const explanation = reqString(file, line, item, "explanation");
    return { question, choices, answerIndex, explanation };
  });
}

function parseVocabulary(jsonlDir: string, seenIds: Set<string>): VocabWord[] {
  const file = join(jsonlDir, "tu_vung.jsonl");
  const allowed = new Set([
    "id",
    "word",
    "reading",
    "han_viet",
    "meaning_vi",
    "lesson",
    "section",
    "context",
    "note_vi",
    "note",
    "word_type",
    ...METADATA_KEYS,
  ]);
  return readJsonl(file).map(({ row, line }) => {
    assertAllowedKeys(file, line, row, allowed);
    const id = buildId(file, line, "n3-vocab-", row.id, seenIds);
    const word = reqString(file, line, row, "word");
    const reading = reqString(file, line, row, "reading");
    const meaning = reqString(file, line, row, "meaning_vi");
    if (typeof row.lesson !== "number" || !Number.isSafeInteger(row.lesson)) {
      throw new Error(`${file}:${line}: invalid lesson`);
    }
    if (
      typeof row.section !== "string" ||
      !VOCAB_SECTIONS.includes(row.section as VocabSection)
    ) {
      throw new Error(`${file}:${line}: invalid section`);
    }
    const entry: VocabWord = {
      id,
      word,
      reading,
      meaning,
      lesson: row.lesson,
      section: row.section as VocabSection,
    };
    const hanViet = optString(file, line, row, "han_viet");
    if (hanViet !== undefined) entry.hanViet = hanViet;
    const context = optString(file, line, row, "context");
    if (context !== undefined) entry.context = context;
    const note = optString(file, line, row, "note_vi", "note");
    if (note !== undefined) entry.note = note;
    const rawWordType = optString(file, line, row, "word_type");
    if (rawWordType !== undefined) {
      try {
        const normalized = normalizeN3WordType(rawWordType);
        entry.wordType = normalized.wordType;
        entry.wordTypeRaw = normalized.wordTypeRaw;
        entry.wordTypeTags = normalized.wordTypeTags;
      } catch (error) {
        throw new Error(
          `${file}:${line}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return entry;
  });
}

function parseKanji(jsonlDir: string, seenIds: Set<string>): KanjiEntry[] {
  const file = join(jsonlDir, "kanji.jsonl");
  const allowed = new Set([
    "id",
    "kanji",
    "han_viet",
    "onyomi",
    "on_yomi",
    "kunyomi",
    "kun_yomi",
    "meaning_vi",
    "lessons",
    ...METADATA_KEYS,
  ]);
  return readJsonl(file).map(({ row, line }) => {
    assertAllowedKeys(file, line, row, allowed);
    return {
      id: buildId(file, line, "n3-kanji-", row.id, seenIds),
      kanji: reqString(file, line, row, "kanji"),
      hanViet: reqString(file, line, row, "han_viet"),
      onyomi: reqStringArray(file, line, row, "onyomi", "on_yomi"),
      kunyomi: reqStringArray(file, line, row, "kunyomi", "kun_yomi"),
      meaning: reqString(file, line, row, "meaning_vi"),
      lessons: reqStringArray(file, line, row, "lessons"),
    };
  });
}

function parseCompounds(
  jsonlDir: string,
  seenIds: Set<string>,
): CompoundEntry[] {
  const file = join(jsonlDir, "tu_ghep_kanji.jsonl");
  const allowed = new Set([
    "id",
    "compound",
    "reading",
    "hiragana",
    "han_viet",
    "meaning_vi",
    "kanji_id",
    "kanji_ids",
    "components",
    "lessons",
    ...METADATA_KEYS,
  ]);
  const componentAllowed = new Set([
    "kanji",
    "han_viet",
    "hanViet",
    "meaning",
    "meaning_vi",
  ]);
  return readJsonl(file).map(({ row, line }) => {
    assertAllowedKeys(file, line, row, allowed);
    const id = buildId(file, line, "n3-compound-", row.id, seenIds);
    const rawKanjiIds: string[] = [];
    if (row.kanji_ids !== undefined) {
      rawKanjiIds.push(...reqStringArray(file, line, row, "kanji_ids"));
    } else {
      rawKanjiIds.push(reqString(file, line, row, "kanji_id"));
    }
    const kanjiIds = rawKanjiIds.map((rawK) => {
      const kId = `n3-kanji-${rawK}`;
      if (kId.length > MAX_ID_LENGTH) {
        throw new Error(
          `${file}:${line}: kanjiId exceeds ${MAX_ID_LENGTH} characters`,
        );
      }
      return kId;
    });
    if (!Array.isArray(row.components)) {
      throw new Error(`${file}:${line}: invalid components`);
    }
    const components: CompoundComponent[] = row.components.map((item) => {
      if (!isPlainObject(item)) {
        throw new Error(`${file}:${line}: invalid component item`);
      }
      assertAllowedKeys(file, line, item, componentAllowed);
      return {
        kanji: reqString(file, line, item, "kanji"),
        hanViet: reqString(file, line, item, "han_viet", "hanViet"),
        meaning: reqString(file, line, item, "meaning", "meaning_vi"),
      };
    });
    const lessons =
      typeof row.lessons === "string"
        ? [row.lessons]
        : reqStringArray(file, line, row, "lessons");
    return {
      id,
      word: reqString(file, line, row, "compound"),
      reading: reqString(file, line, row, "reading", "hiragana"),
      hanViet: reqString(file, line, row, "han_viet"),
      meaning: reqString(file, line, row, "meaning_vi"),
      components,
      kanjiIds,
      lessons,
    };
  });
}

function parseGrammar(
  jsonlDir: string,
  seenIds: Set<string>,
): GrammarPattern[] {
  const file = join(jsonlDir, "ngu_phap.jsonl");
  const allowed = new Set([
    "id",
    "lesson",
    "pattern",
    "connections",
    "meaning_vi",
    "usage_vi",
    "examples",
    "quiz",
    ...METADATA_KEYS,
  ]);
  const connAllowed = new Set(["v", "a_i", "aI", "a_na", "aNa", "n"]);
  const exampleAllowed = new Set(["japanese", "reading", "meaning", "origin"]);
  return readJsonl(file).map(({ row, line }) => {
    assertAllowedKeys(file, line, row, allowed);
    const id = buildId(file, line, "n3-grammar-", row.id, seenIds);
    if (typeof row.lesson !== "number" || !Number.isSafeInteger(row.lesson)) {
      throw new Error(`${file}:${line}: invalid lesson`);
    }
    if (!isPlainObject(row.connections)) {
      throw new Error(`${file}:${line}: invalid connections`);
    }
    assertAllowedKeys(file, line, row.connections, connAllowed);
    const connections: GrammarConnections = {};
    const v = optString(file, line, row.connections, "v");
    if (v !== undefined) connections.v = v;
    const aI = optString(file, line, row.connections, "aI", "a_i");
    if (aI !== undefined) connections.aI = aI;
    const aNa = optString(file, line, row.connections, "aNa", "a_na");
    if (aNa !== undefined) connections.aNa = aNa;
    const n = optString(file, line, row.connections, "n");
    if (n !== undefined) connections.n = n;

    if (!Array.isArray(row.examples)) {
      throw new Error(`${file}:${line}: invalid examples`);
    }
    const examples: GrammarExample[] = row.examples.map((item) => {
      if (!isPlainObject(item)) {
        throw new Error(`${file}:${line}: invalid example item`);
      }
      assertAllowedKeys(file, line, item, exampleAllowed);
      const ex: GrammarExample = {
        japanese: reqString(file, line, item, "japanese"),
        meaning: reqString(file, line, item, "meaning"),
      };
      const reading = optString(file, line, item, "reading");
      if (reading !== undefined) ex.reading = reading;
      return ex;
    });

    const entry: GrammarPattern = {
      id,
      lesson: row.lesson,
      pattern: reqString(file, line, row, "pattern"),
      connections,
      meaning: reqString(file, line, row, "meaning_vi"),
      usage: reqString(file, line, row, "usage_vi"),
      examples,
    };
    if (row.quiz !== undefined && row.quiz !== null) {
      entry.quiz = parseQuestions(
        file,
        line,
        row.quiz,
      ) as GrammarQuizQuestion[];
    }
    return entry;
  });
}

function parseReading(
  jsonlDir: string,
  seenIds: Set<string>,
): ReadingPassage[] {
  const file = join(jsonlDir, "doc_hieu.jsonl");
  const allowed = new Set([
    "id",
    "title",
    "length",
    "text",
    "text_ruby",
    "textRuby",
    "translation_vi",
    "translation",
    "vocabulary",
    "questions",
    ...METADATA_KEYS,
  ]);
  const vocabAllowed = new Set(["word", "reading", "meaning", "meaning_vi"]);
  return readJsonl(file).map(({ row, line }) => {
    assertAllowedKeys(file, line, row, allowed);
    const id = buildId(file, line, "n3-reading-", row.id, seenIds);
    if (row.length !== "short" && row.length !== "medium") {
      throw new Error(`${file}:${line}: invalid length`);
    }
    if (!Array.isArray(row.vocabulary)) {
      throw new Error(`${file}:${line}: invalid vocabulary`);
    }
    const vocabulary: ReadingVocab[] = row.vocabulary.map((item) => {
      if (!isPlainObject(item)) {
        throw new Error(`${file}:${line}: invalid vocabulary item`);
      }
      assertAllowedKeys(file, line, item, vocabAllowed);
      return {
        word: reqString(file, line, item, "word"),
        reading: reqString(file, line, item, "reading"),
        meaning: reqString(file, line, item, "meaning", "meaning_vi"),
      };
    });
    const entry: ReadingPassage = {
      id,
      title: reqString(file, line, row, "title"),
      length: row.length,
      text: reqString(file, line, row, "text"),
      translation: reqString(file, line, row, "translation_vi", "translation"),
      vocabulary,
      questions: parseQuestions(file, line, row.questions),
    };
    const textRuby = optString(file, line, row, "text_ruby", "textRuby");
    if (textRuby !== undefined) entry.textRuby = textRuby;
    return entry;
  });
}

export function importN3Dataset(
  jsonlDir: string,
  outDir: string,
): { counts: Record<PackTable, number> } {
  const seenIds = new Set<string>();
  const vocabulary = parseVocabulary(jsonlDir, seenIds);
  const kanji = parseKanji(jsonlDir, seenIds);
  const compounds = parseCompounds(jsonlDir, seenIds);
  const grammar = parseGrammar(jsonlDir, seenIds);
  const reading = parseReading(jsonlDir, seenIds);

  importDatasetTables(jsonlDir, outDir, "n3-");

  writeTable(outDir, "vocabulary", vocabulary);
  writeTable(outDir, "kanji", kanji);
  writeTable(outDir, "compounds", compounds);
  writeTable(outDir, "grammar", grammar);
  writeTable(outDir, "reading", reading);

  const countWritten = (table: PackTable): number =>
    (
      JSON.parse(
        readFileSync(join(outDir, tableFilename(table)), "utf8"),
      ) as unknown[]
    ).length;

  return {
    counts: {
      vocabulary: vocabulary.length,
      kanji: kanji.length,
      compounds: compounds.length,
      grammar: grammar.length,
      comparisons: countWritten("comparisons"),
      conjugations: countWritten("conjugations"),
      keigo: countWritten("keigo"),
      verbPairs: countWritten("verbPairs"),
      reading: reading.length,
    },
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const source = fileURLToPath(
    new URL("../../dataset_n3/jsonl/", import.meta.url),
  );
  const output = fileURLToPath(new URL("../../content/n3/", import.meta.url));
  const { counts } = importN3Dataset(source, output);
  console.log(`[content:n3] imported ${JSON.stringify(counts)}`);
}
