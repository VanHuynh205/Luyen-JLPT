import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PACK_TABLES } from "../../../frontend/src/core/content/types";
import { validatePack } from "../../../frontend/src/core/content/validate";
import {
  CANONICAL_N3_WORD_TYPE_TAGS,
  type CanonicalN3WordTypeTag,
  importN3Dataset,
  normalizeN3WordType,
} from "./import-n3";
import { verifyN3AgainstDataset } from "./verify-n3";
import { tableFilename } from "./write-table";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFullSampleDataset(jsonlDir: string): void {
  mkdirSync(jsonlDir, { recursive: true });
  writeFileSync(
    join(jsonlDir, "tu_vung.jsonl"),
    `${JSON.stringify({
      id: "TV001",
      word: "経験",
      reading: "けいけん",
      han_viet: "KINH NGHIỆM",
      meaning_vi: "kinh nghiệm",
      lesson: 1,
      section: "từ chính",
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "kanji.jsonl"),
    `${JSON.stringify({
      id: "K001",
      kanji: "経",
      han_viet: "KINH",
      onyomi: ["ケイ"],
      kunyomi: ["へる"],
      meaning_vi: "trải qua",
      lessons: ["1"],
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "tu_ghep_kanji.jsonl"),
    `${JSON.stringify({
      id: "C001",
      compound: "経験",
      reading: "けいけん",
      han_viet: "KINH NGHIỆM",
      meaning_vi: "kinh nghiệm",
      kanji_id: "K001",
      components: [{ kanji: "経", han_viet: "KINH", meaning: "trải qua" }],
      lessons: ["1"],
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "ngu_phap.jsonl"),
    `${JSON.stringify({
      id: "G001",
      lesson: 1,
      pattern: "～うちに",
      connections: { v: "Vる／Vている" },
      meaning_vi: "nhân lúc",
      usage_vi: "làm việc trước khi thay đổi",
      examples: [
        {
          japanese: "若いうちに旅行したい。",
          reading: "{若|わか}いうちに{旅行|りょこう}したい。",
          meaning: "Muốn du lịch nhân lúc còn trẻ.",
        },
      ],
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "so_sanh.jsonl"),
    `${JSON.stringify({
      id: "SS001",
      group: "Thời gian",
      patterns: "～うちに vs ～間に",
      distinction_vi: "Khác về tính biến đổi trạng thái",
      when_to_use_vi: "Dùng うちに khi trạng thái sắp thay đổi",
      example_ja: "温かいうちに食べてください。",
      example_vi: "Hãy ăn khi còn nóng.",
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "cach_chia.jsonl"),
    `${JSON.stringify({
      id: "CC001",
      ten_vi: "Thể bị động sai khiến",
      label_ja: "使役受身形",
      recognition_vi: "～させられる",
      v_group_1: "u -> asareru",
      v_group_2: "ru -> saserareru",
      v_group_3: "する -> させられる",
      examples_g1: "書かされる",
      examples_g2: "食べさせられる",
      examples_g3: "勉強させられる",
      a_i: "",
      a_na: "",
      n: "",
      exceptions_vi: "す -> させられる",
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "kinh_ngu.jsonl"),
    `${JSON.stringify({
      id: "KN001",
      plain_ja: "言う",
      plain_hiragana: "いう",
      sonkeigo: "おっしゃる",
      sonkeigo_masu: "おっしゃいます",
      kenjogo_i: "申し上げる",
      kenjogo_ii: "申す",
      teineigo: "言います",
      recognition_vi: "Kính ngữ đặc biệt",
      example_ja: "先生がおっしゃいました。",
      example_vi: "Thầy đã nói.",
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "tu_dong_tha_dong.jsonl"),
    `${JSON.stringify({
      id: "VP001",
      tadong_ja: "決める",
      tadong_hiragana: "きめる",
      tudong_ja: "決まる",
      tudong_hiragana: "きまる",
      meaning_vi: "quyết định",
    })}\n`,
  );
  writeFileSync(
    join(jsonlDir, "doc_hieu.jsonl"),
    `${JSON.stringify({
      id: "R001",
      title: "Kinh nghiệm mới",
      length: "short",
      text: "新しい経験は大切です。",
      text_ruby: "{新|あたら}しい{経験|けいけん}は{大切|たいせつ}です。",
      translation_vi: "Kinh nghiệm mới rất quan trọng.",
      vocabulary: [
        { word: "経験", reading: "けいけん", meaning: "kinh nghiệm" },
      ],
      questions: [
        {
          question: "何が大切ですか。",
          choices: ["新しい経験", "古い本"],
          answerIndex: 0,
          explanation: "Đoạn văn nêu rõ 新しい経験は大切です。",
        },
      ],
    })}\n`,
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("importN3Dataset & verifyN3AgainstDataset", () => {
  it("imports all 9 JSONL tables with n3- prefixes and passes verification", () => {
    const dir = makeTempDir("n3-import-");
    const jsonlDir = join(dir, "jsonl");
    const outDir = join(dir, "content");
    writeFullSampleDataset(jsonlDir);

    const { counts } = importN3Dataset(jsonlDir, outDir);
    expect(counts).toEqual({
      vocabulary: 1,
      kanji: 1,
      compounds: 1,
      grammar: 1,
      comparisons: 1,
      conjugations: 1,
      keigo: 1,
      verbPairs: 1,
      reading: 1,
    });

    const vocab = JSON.parse(
      readFileSync(join(outDir, "vocabulary.json"), "utf8"),
    );
    const compounds = JSON.parse(
      readFileSync(join(outDir, "compounds.json"), "utf8"),
    );
    expect(vocab[0].id).toBe("n3-vocab-TV001");
    expect(compounds[0].id).toBe("n3-compound-C001");
    expect(compounds[0].kanjiIds).toEqual(["n3-kanji-K001"]);
    expect(verifyN3AgainstDataset(outDir, jsonlDir)).toEqual([]);
  });

  it("rejects IDs exceeding 128 characters", () => {
    const dir = makeTempDir("n3-bad-id-");
    const jsonlDir = join(dir, "jsonl");
    mkdirSync(jsonlDir, { recursive: true });
    writeFileSync(
      join(jsonlDir, "tu_vung.jsonl"),
      `${JSON.stringify({
        id: "X".repeat(130),
        word: "a",
        reading: "a",
        meaning_vi: "a",
        lesson: 1,
        section: "từ chính",
      })}\n`,
    );
    expect(() => importN3Dataset(jsonlDir, join(dir, "out"))).toThrow(/128/);
  });

  it("rejects unmapped source fields and duplicate IDs on import", () => {
    const dir = makeTempDir("n3-unmapped-");
    const jsonlDir = join(dir, "jsonl");
    writeFullSampleDataset(jsonlDir);
    writeFileSync(
      join(jsonlDir, "tu_vung.jsonl"),
      `${JSON.stringify({
        id: "TV001",
        word: "経験",
        reading: "けいけん",
        meaning_vi: "kinh nghiệm",
        lesson: 1,
        section: "từ chính",
        extra_field: "unexpected",
      })}\n`,
    );
    expect(() => importN3Dataset(jsonlDir, join(dir, "out"))).toThrow(
      /unmapped source field extra_field/,
    );

    writeFullSampleDataset(jsonlDir);
    const dupLine = JSON.stringify({
      id: "TV001",
      word: "経験",
      reading: "けいけん",
      meaning_vi: "kinh nghiệm",
      lesson: 1,
      section: "từ chính",
    });
    writeFileSync(join(jsonlDir, "tu_vung.jsonl"), `${dupLine}\n${dupLine}\n`);
    expect(() => importN3Dataset(jsonlDir, join(dir, "out2"))).toThrow(
      /duplicate id/i,
    );
  });

  it("detects cross-level N4 ID collisions, invalid kanjiIds, furigana issues, and removed IDs", () => {
    const dir = makeTempDir("n3-verify-");
    const jsonlDir = join(dir, "jsonl");
    const outDir = join(dir, "content");
    const n4Dir = join(dir, "n4");
    const prevDir = join(dir, "prev-n3");
    writeFullSampleDataset(jsonlDir);
    importN3Dataset(jsonlDir, outDir);

    // Prepare an N4 pack containing a colliding ID
    importN3Dataset(jsonlDir, n4Dir);
    const collisionErrors = verifyN3AgainstDataset(outDir, jsonlDir, {
      n4PackDir: n4Dir,
    });
    expect(collisionErrors.some((e) => /collision/i.test(e))).toBe(true);

    // Prepare a previous N3 pack with an extra ID that was removed
    importN3Dataset(jsonlDir, prevDir);
    const prevVocabPath = join(prevDir, "vocabulary.json");
    const prevVocab = JSON.parse(readFileSync(prevVocabPath, "utf8"));
    prevVocab.push({ ...prevVocab[0], id: "n3-vocab-RETIRED" });
    writeFileSync(prevVocabPath, JSON.stringify(prevVocab, null, 1));
    const removedErrors = verifyN3AgainstDataset(outDir, jsonlDir, {
      previousN3Dir: prevDir,
    });
    expect(removedErrors.some((e) => e.includes("n3-vocab-RETIRED"))).toBe(
      true,
    );

    // Corrupt kanjiIds and reading furigana
    const compoundsPath = join(outDir, "compounds.json");
    const compounds = JSON.parse(readFileSync(compoundsPath, "utf8"));
    compounds[0].kanjiIds = ["n3-kanji-MISSING"];
    writeFileSync(compoundsPath, JSON.stringify(compounds, null, 1));

    const readingPath = join(outDir, "reading.json");
    const reading = JSON.parse(readFileSync(readingPath, "utf8"));
    reading[0].textRuby = "新しい{経験|けいけん}は{大切|たいせつ}です。";
    writeFileSync(readingPath, JSON.stringify(reading, null, 1));

    const auditErrors = verifyN3AgainstDataset(outDir, jsonlDir);
    expect(auditErrors.some((e) => e.includes("n3-kanji-MISSING"))).toBe(true);
    expect(auditErrors.some((e) => /unannotated Kanji/i.test(e))).toBe(true);
  });

  it("normalizes all 31 N3 word_type variants, deduplicates in canonical order, and rejects unknown tags", () => {
    expect(CANONICAL_N3_WORD_TYPE_TAGS).toEqual([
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
    ]);

    const cases: readonly [string, readonly CanonicalN3WordTypeTag[]][] = [
      ["danh từ", ["danh từ"]],
      ["danh từ / động từ する", ["danh từ", "động từ する"]],
      ["Danh từ", ["danh từ"]],
      ["phó từ", ["phó từ"]],
      ["tha động từ", ["tha động từ"]],
      ["Tha động từ", ["tha động từ"]],
      ["Danh từ / Động từ する", ["danh từ", "động từ する"]],
      ["tự động từ", ["tự động từ"]],
      ["động từ (tha động từ)", ["tha động từ"]],
      ["động từ (tự động từ)", ["tự động từ"]],
      ["Tự động từ", ["tự động từ"]],
      ["tính từ な", ["tính từ な"]],
      ["danh từ (katakana)", ["danh từ"]],
      ["tính từ đuôi な", ["tính từ な"]],
      ["tính từ đuôi い", ["tính từ い"]],
      ["liên từ", ["liên từ"]],
      ["tính từ い", ["tính từ い"]],
      ["Tự động từ / Tha động từ", ["tự động từ", "tha động từ"]],
      ["tính từ な / động từ する", ["động từ する", "tính từ な"]],
      ["phó từ / động từ する", ["động từ する", "phó từ"]],
      [
        "Danh từ / Động từ する / Tính từ な",
        ["danh từ", "động từ する", "tính từ な"],
      ],
      ["Danh từ / Tính từ な", ["danh từ", "tính từ な"]],
      ["động từ", ["động từ"]],
      [
        "danh từ / động từ する / tính từ な",
        ["danh từ", "động từ する", "tính từ な"],
      ],
      ["tính từ な / phó từ", ["tính từ な", "phó từ"]],
      ["danh từ / phó từ", ["danh từ", "phó từ"]],
      ["phó từ / danh từ", ["danh từ", "phó từ"]],
      ["liên thể từ", ["liên thể từ"]],
      ["Danh từ / Phó từ", ["danh từ", "phó từ"]],
      ["động từ (nhóm 3)", ["động từ する"]],
      ["danh từ / tính từ đuôi な", ["danh từ", "tính từ な"]],
    ];

    expect(cases).toHaveLength(31);
    for (const [raw, expectedTags] of cases) {
      expect(normalizeN3WordType(raw)).toEqual({
        wordType: expectedTags.join(" / "),
        wordTypeRaw: raw,
        wordTypeTags: [...expectedTags],
      });
    }

    expect(normalizeN3WordType("danh từ / danh từ (katakana)")).toEqual({
      wordType: "danh từ",
      wordTypeRaw: "danh từ / danh từ (katakana)",
      wordTypeTags: ["danh từ"],
    });
    expect(normalizeN3WordType("tính từ đuôi な / Tính từ な")).toEqual({
      wordType: "tính từ な",
      wordTypeRaw: "tính từ đuôi な / Tính từ な",
      wordTypeTags: ["tính từ な"],
    });

    expect(() => normalizeN3WordType("từ cảm thán")).toThrow(/từ cảm thán/);
    expect(() => normalizeN3WordType("")).toThrow();
    expect(() => normalizeN3WordType("danh từ / ")).toThrow();
  });

  it("throws with file:line on unknown word_type during import and catches invalid normalized fields in verifyN3AgainstDataset", () => {
    const dir = makeTempDir("n3-wordtype-");
    const jsonlDir = join(dir, "jsonl");
    const outDir = join(dir, "content");
    writeFullSampleDataset(jsonlDir);
    writeFileSync(
      join(jsonlDir, "tu_vung.jsonl"),
      `${JSON.stringify({
        id: "TV001",
        word: "経験",
        reading: "けいけん",
        meaning_vi: "kinh nghiệm",
        lesson: 1,
        section: "từ chính",
        word_type: "từ cảm thán",
      })}\n`,
    );
    expect(() => importN3Dataset(jsonlDir, outDir)).toThrow(
      /tu_vung\.jsonl:1:.*từ cảm thán/,
    );

    writeFileSync(
      join(jsonlDir, "tu_vung.jsonl"),
      `${JSON.stringify({
        id: "TV001",
        word: "経験",
        reading: "けいけん",
        meaning_vi: "kinh nghiệm",
        lesson: 1,
        section: "từ chính",
        word_type: "phó từ / danh từ",
      })}\n`,
    );
    importN3Dataset(jsonlDir, outDir);
    expect(verifyN3AgainstDataset(outDir, jsonlDir)).toEqual([]);

    const vocabPath = join(outDir, "vocabulary.json");
    const vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
    vocab[0].wordType = "phó từ / danh từ";
    vocab[0].wordTypeTags = ["phó từ", "danh từ"];
    writeFileSync(vocabPath, JSON.stringify(vocab, null, 1));

    const errors = verifyN3AgainstDataset(outDir, jsonlDir);
    expect(errors.some((e) => e.includes("wordType"))).toBe(true);
    expect(errors.some((e) => e.includes("wordTypeTags"))).toBe(true);
  });

  const realDatasetDir = fileURLToPath(
    new URL("../../dataset_n3/jsonl/", import.meta.url),
  );
  const realContentDir = fileURLToPath(
    new URL("../../content/n3/", import.meta.url),
  );

  it.runIf(existsSync(realDatasetDir) && existsSync(realContentDir))(
    "verifies local N3 v1.0.1 dataset: 880 normalized word types, 330 kanji with p.90 gap, and mock-07 Q1 fix",
    () => {
      expect(readFileSync(join(realContentDir, "VERSION"), "utf8").trim()).toBe(
        "1.0.1",
      );
      expect(verifyN3AgainstDataset(realContentDir, realDatasetDir)).toEqual(
        [],
      );

      const vocab = JSON.parse(
        readFileSync(join(realContentDir, "vocabulary.json"), "utf8"),
      ) as {
        id: string;
        wordType?: string;
        wordTypeRaw?: string;
        wordTypeTags?: string[];
      }[];
      expect(vocab).toHaveLength(880);
      const canonicalSet = new Set<string>(CANONICAL_N3_WORD_TYPE_TAGS);
      for (const row of vocab) {
        expect(row.wordType).toBeTruthy();
        expect(row.wordTypeRaw).toBeTruthy();
        expect(row.wordTypeTags?.length).toBeGreaterThan(0);
        expect(row.wordTypeTags?.every((tag) => canonicalSet.has(tag))).toBe(
          true,
        );
        expect(row.wordType).toBe(row.wordTypeTags?.join(" / "));
      }

      const kanji = JSON.parse(
        readFileSync(join(realContentDir, "kanji.json"), "utf8"),
      ) as { id: string }[];
      expect(kanji).toHaveLength(330);
      const kanjiIds = kanji.map((k) => k.id);
      const k274Index = kanjiIds.indexOf("n3-kanji-k274");
      expect(k274Index).toBeGreaterThanOrEqual(0);
      expect(kanjiIds[k274Index + 1]).toBe("n3-kanji-k281");
      for (let n = 275; n <= 280; n++) {
        expect(kanjiIds).not.toContain(`n3-kanji-k${n}`);
      }

      const reading = JSON.parse(
        readFileSync(join(realContentDir, "reading.json"), "utf8"),
      ) as {
        id: string;
        questions: { question: string; answerIndex: number }[];
      }[];
      const mock07 = reading.find((r) => r.id === "n3-reading-mock-07");
      expect(mock07).toBeDefined();
      expect(mock07?.questions[0]?.question).toBe("①「それ」は何を指すか。");
      expect(mock07?.questions[0]?.answerIndex).toBe(3);

      const tables: Record<string, unknown> = {};
      const counts: Record<string, number> = {};
      const sha256: Record<string, string> = {};
      for (const table of PACK_TABLES) {
        const rows = JSON.parse(
          readFileSync(join(realContentDir, tableFilename(table)), "utf8"),
        ) as unknown[];
        tables[table] = rows;
        counts[table] = rows.length;
        sha256[table] = "0".repeat(64);
      }
      const validation = validatePack({
        manifest: {
          level: "n3",
          version: "1.0.1",
          profile: "personal-study",
          counts,
          sha256,
        },
        ...tables,
      });
      expect(validation.ok).toBe(true);
    },
  );
});
