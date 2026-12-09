import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type GrammarPattern,
  PACK_TABLES,
  type PackTable,
  type ReadingPassage,
} from "../../../frontend/src/core/content/types";
import { normalizeN3WordType } from "./import-n3";
import {
  auditFuriganaString,
  findUnannotatedKanji,
  hasKanji,
} from "./verify-furigana";
import { removedIds } from "./verify-packs";
import { tableFilename } from "./write-table";

const MAX_ID_LENGTH = 128;

const n3Tables = [
  { table: "vocabulary", source: "tu_vung", prefix: "n3-vocab-" },
  { table: "kanji", source: "kanji", prefix: "n3-kanji-" },
  { table: "compounds", source: "tu_ghep_kanji", prefix: "n3-compound-" },
  { table: "grammar", source: "ngu_phap", prefix: "n3-grammar-" },
  { table: "comparisons", source: "so_sanh", prefix: "n3-comparison-" },
  { table: "conjugations", source: "cach_chia", prefix: "n3-conjugation-" },
  { table: "keigo", source: "kinh_ngu", prefix: "n3-keigo-" },
  { table: "verbPairs", source: "tu_dong_tha_dong", prefix: "n3-verbpair-" },
  { table: "reading", source: "doc_hieu", prefix: "n3-reading-" },
] as const satisfies readonly {
  table: PackTable;
  source: string;
  prefix: string;
}[];

function readRows(dir: string, filename: string): Record<string, unknown>[] {
  const rows: unknown = JSON.parse(readFileSync(join(dir, filename), "utf8"));
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))
  ) {
    throw new Error(`${filename}: expected array of objects`);
  }
  return rows as Record<string, unknown>[];
}

function readJsonLines(dir: string, source: string): Record<string, unknown>[] {
  const filename = `${source}.jsonl`;
  return readFileSync(join(dir, filename), "utf8")
    .split(/\r?\n/)
    .flatMap((line, index) => {
      if (!line.trim()) return [];
      try {
        const row: unknown = JSON.parse(line);
        if (!row || typeof row !== "object" || Array.isArray(row)) {
          throw new Error("expected object");
        }
        return [row as Record<string, unknown>];
      } catch (error) {
        throw new Error(`${filename}:${index + 1}: ${String(error)}`);
      }
    });
}

function collectPackIds(packDir: string): Set<string> {
  const ids = new Set<string>();
  for (const table of PACK_TABLES) {
    for (const row of readRows(packDir, tableFilename(table))) {
      if (typeof row.id === "string" && row.id) ids.add(row.id);
    }
  }
  return ids;
}

export function findCrossLevelIdCollisions(
  n3PackDir: string,
  n4PackDir: string,
): string[] {
  const errors: string[] = [];
  try {
    const n4Ids = collectPackIds(n4PackDir);
    for (const table of PACK_TABLES) {
      for (const row of readRows(n3PackDir, tableFilename(table))) {
        if (typeof row.id === "string" && n4Ids.has(row.id)) {
          errors.push(`${table}: cross-level ID collision with N4: ${row.id}`);
        }
      }
    }
  } catch (error) {
    errors.push(`cross-level collision check: ${String(error)}`);
  }
  return errors;
}

export function verifyN3AgainstDataset(
  packDir: string,
  datasetDir: string,
  options?: { n4PackDir?: string; previousN3Dir?: string },
): string[] {
  const errors: string[] = [];
  const globalIds = new Set<string>();

  for (const { table, source, prefix } of n3Tables) {
    try {
      const rows = readRows(packDir, tableFilename(table));
      const raw = readJsonLines(datasetDir, source);
      if (rows.length !== raw.length) {
        errors.push(`${table}: expected ${raw.length}, got ${rows.length}`);
      }
      const expectedIds = new Set<string>();
      for (const row of raw) {
        if (typeof row.id !== "string" || !row.id.trim()) {
          errors.push(`${source}: invalid id`);
          continue;
        }
        const expected = `${prefix}${row.id}`;
        if (expected.length > MAX_ID_LENGTH) {
          errors.push(
            `${source}: id ${expected} exceeds ${MAX_ID_LENGTH} characters`,
          );
        }
        if (expectedIds.has(expected)) {
          errors.push(`${source}: duplicate ID ${expected}`);
        }
        expectedIds.add(expected);
      }

      const actualIds = new Set<string>();
      for (const row of rows) {
        if (typeof row.id !== "string" || !row.id.trim()) {
          errors.push(`${table}: invalid id`);
          continue;
        }
        if (!row.id.startsWith(prefix)) {
          errors.push(
            `${table}: id ${row.id} missing required prefix ${prefix}`,
          );
        }
        if (row.id.length > MAX_ID_LENGTH) {
          errors.push(
            `${table}: id ${row.id} exceeds ${MAX_ID_LENGTH} characters`,
          );
        }
        if (actualIds.has(row.id) || globalIds.has(row.id)) {
          errors.push(`${table}: duplicate ID ${row.id}`);
        }
        actualIds.add(row.id);
        globalIds.add(row.id);
      }

      for (const id of expectedIds) {
        if (!actualIds.has(id)) errors.push(`${table}: missing ${id}`);
      }
      for (const id of actualIds) {
        if (!expectedIds.has(id)) errors.push(`${table}: unexpected ${id}`);
      }

      if (table === "vocabulary") {
        const rawById = new Map<string, Record<string, unknown>>();
        for (const row of raw) {
          if (typeof row.id === "string" && row.id.trim()) {
            rawById.set(`${prefix}${row.id}`, row);
          }
        }
        for (const row of rows) {
          if (typeof row.id !== "string") continue;
          const src = rawById.get(row.id);
          if (!src) continue;
          const srcWordType = src.word_type;
          if (srcWordType === undefined || srcWordType === null) {
            if (
              row.wordType !== undefined ||
              row.wordTypeRaw !== undefined ||
              row.wordTypeTags !== undefined
            ) {
              errors.push(
                `vocabulary[${row.id}]: unexpected wordType fields without source word_type`,
              );
            }
            continue;
          }
          if (typeof srcWordType !== "string") {
            errors.push(`vocabulary[${row.id}]: invalid source word_type`);
            continue;
          }
          try {
            const expected = normalizeN3WordType(srcWordType);
            if (row.wordType !== expected.wordType) {
              errors.push(
                `vocabulary[${row.id}]: wordType mismatch (expected "${expected.wordType}", got "${String(row.wordType)}")`,
              );
            }
            if (row.wordTypeRaw !== expected.wordTypeRaw) {
              errors.push(
                `vocabulary[${row.id}]: wordTypeRaw mismatch (expected "${expected.wordTypeRaw}", got "${String(row.wordTypeRaw)}")`,
              );
            }
            const actualTags = row.wordTypeTags;
            const tagsMatch =
              Array.isArray(actualTags) &&
              actualTags.length === expected.wordTypeTags.length &&
              actualTags.every((t, i) => t === expected.wordTypeTags[i]);
            if (!tagsMatch) {
              errors.push(
                `vocabulary[${row.id}]: wordTypeTags mismatch (expected ${JSON.stringify(expected.wordTypeTags)}, got ${JSON.stringify(actualTags)})`,
              );
            }
          } catch (error) {
            errors.push(
              `vocabulary[${row.id}]: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    } catch (error) {
      errors.push(`${table}/${source}: ${String(error)}`);
    }
  }

  try {
    const kanjiRows = readRows(packDir, tableFilename("kanji"));
    const kanjiIds = new Set(
      kanjiRows
        .map((row) => row.id)
        .filter((id): id is string => typeof id === "string"),
    );
    const compounds = readRows(packDir, tableFilename("compounds"));
    for (const compound of compounds) {
      if (!Array.isArray(compound.kanjiIds)) {
        errors.push(`compounds[${String(compound.id)}]: invalid kanjiIds`);
        continue;
      }
      for (const kId of compound.kanjiIds) {
        if (typeof kId !== "string" || !kanjiIds.has(kId)) {
          errors.push(
            `compounds[${String(compound.id)}]: unknown kanjiId ${String(kId)}`,
          );
        }
      }
    }
  } catch (error) {
    errors.push(`compounds/kanjiIds: ${String(error)}`);
  }

  try {
    const readingRows = readRows(
      packDir,
      tableFilename("reading"),
    ) as unknown as ReadingPassage[];
    for (const passage of readingRows) {
      if (typeof passage.textRuby !== "string") {
        if (hasKanji(passage.text)) {
          errors.push(`reading[${passage.id}]: missing textRuby`);
        }
        continue;
      }
      for (const err of auditFuriganaString(passage.text, passage.textRuby)) {
        errors.push(`reading[${passage.id}].textRuby: ${err}`);
      }
      const unannotated = findUnannotatedKanji(passage.textRuby);
      if (unannotated.length > 0) {
        errors.push(
          `reading[${passage.id}].textRuby: unannotated Kanji ${unannotated.join("")}`,
        );
      }
    }
  } catch (error) {
    errors.push(`reading/furigana: ${String(error)}`);
  }

  try {
    const grammarRows = readRows(
      packDir,
      tableFilename("grammar"),
    ) as unknown as GrammarPattern[];
    for (const pattern of grammarRows) {
      for (let i = 0; i < pattern.examples.length; i++) {
        const example = pattern.examples[i];
        if (!example) continue;
        const needsFurigana = hasKanji(example.japanese);
        if (needsFurigana && typeof example.reading !== "string") {
          errors.push(
            `grammar[${pattern.id}].examples[${i}]: missing reading for Kanji example`,
          );
          continue;
        }
        if (
          typeof example.reading === "string" &&
          (needsFurigana ||
            example.reading.includes("{") ||
            example.reading.includes("}"))
        ) {
          for (const err of auditFuriganaString(
            example.japanese,
            example.reading,
          )) {
            errors.push(
              `grammar[${pattern.id}].examples[${i}].reading: ${err}`,
            );
          }
          const unannotated = findUnannotatedKanji(example.reading);
          if (unannotated.length > 0) {
            errors.push(
              `grammar[${pattern.id}].examples[${i}].reading: unannotated Kanji ${unannotated.join("")}`,
            );
          }
        }
      }
    }
  } catch (error) {
    errors.push(`grammar/furigana: ${String(error)}`);
  }

  if (options?.n4PackDir) {
    errors.push(...findCrossLevelIdCollisions(packDir, options.n4PackDir));
  }

  if (options?.previousN3Dir) {
    try {
      const missing = removedIds(options.previousN3Dir, packDir);
      if (missing.length) {
        errors.push(`Removed N3 IDs: ${missing.join(", ")}`);
      }
    } catch (error) {
      errors.push(`previousN3Dir: ${String(error)}`);
    }
  }

  return errors;
}
