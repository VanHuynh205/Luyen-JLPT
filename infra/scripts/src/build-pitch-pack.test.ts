import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPitchPack,
  deriveMasuPitch,
  mergePitchSources,
  parseKanjiumTsv,
  parseUniDicAccent,
  parseWiktionaryTokyoPitch,
} from "./build-pitch-pack";

function makeUniDicRow(
  surface: string,
  kana: string,
  aType: string,
  pos = "名詞",
  lemma = surface,
): string {
  const cols = new Array<string>(28).fill("*");
  cols[0] = surface;
  cols[1] = "1";
  cols[2] = "1";
  cols[3] = "1000";
  cols[4] = pos;
  cols[11] = lemma;
  cols[21] = kana;
  cols[27] = aType.includes(",") ? `"${aType}"` : aType;
  return cols.join(",");
}

describe("parseKanjiumTsv", () => {
  it("parses Kanjium tab rows into downstep arrays filtered to pack vocabulary", () => {
    const tsv = "食べる\tたべる\t2\n橋\tはし\t2,0\n無関係\tむかんけい\t1\n";
    const result = parseKanjiumTsv(tsv, new Set(["食べる|たべる", "橋|はし"]));
    expect(result).toEqual({ "食べる|たべる": [2], "橋|はし": [2, 0] });
  });

  it("ignores malformed, non-numeric, or out-of-range pitch entries safely", () => {
    const tsv =
      "# comment\n食べる\tたべる\t2, (nakadaka), -1, 99, 0\n\n空\tそら\tabc\n";
    const result = parseKanjiumTsv(tsv, new Set(["食べる|たべる", "空|そら"]));
    expect(result).toEqual({ "食べる|たべる": [2, 0] });
  });
});

describe("deriveMasuPitch", () => {
  it("derives OJAD [moraCount - 1] for verified polite affirmative 〜ます verbs", () => {
    expect(
      deriveMasuPitch("食べます", "たべます", { isPoliteMasuVerb: true }),
    ).toEqual({
      downsteps: [3],
      source: "ojad-masu",
      matchType: "exact",
    });

    // べ・ん・きょ・う・し・ま・す = 7 morae -> [6]
    expect(
      deriveMasuPitch("勉強します", "べんきょうします", {
        isPoliteMasuVerb: true,
      }),
    ).toEqual({
      downsteps: [6],
      source: "ojad-masu",
      matchType: "exact",
    });

    // N4 vocab often omits wordType (e.g., 見ます)
    expect(deriveMasuPitch("見ます", "みます")).toEqual({
      downsteps: [2],
      source: "ojad-masu",
      matchType: "exact",
    });

    // Strips textbook markers via normalizePitchLookupKey
    expect(deriveMasuPitch("～見ます (を)", "みます")).toEqual({
      downsteps: [2],
      source: "ojad-masu",
      matchType: "exact",
    });

    // Verified morphological flag allows compound verb with に (間に合います)
    expect(
      deriveMasuPitch("間に合います", "まにあいます", {
        isPoliteMasuVerb: true,
      }),
    ).toEqual({
      downsteps: [5],
      source: "ojad-masu",
      matchType: "exact",
    });

    // Verified N4 〜に〜ます compound verbs work even without isPoliteMasuVerb flag
    expect(deriveMasuPitch("間に合います", "まにあいます")).toEqual({
      downsteps: [5],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(deriveMasuPitch("気に入ります", "きにいります")).toEqual({
      downsteps: [5],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(deriveMasuPitch("役に立ちます", "やくにたちます")).toEqual({
      downsteps: [6],
      source: "ojad-masu",
      matchType: "exact",
    });

    // Hiragana verbs starting with と are NOT falsely rejected
    expect(deriveMasuPitch("とまります", "とまります")).toEqual({
      downsteps: [4],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(deriveMasuPitch("とります", "とります")).toEqual({
      downsteps: [3],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(deriveMasuPitch("とびます", "とびます")).toEqual({
      downsteps: [3],
      source: "ojad-masu",
      matchType: "exact",
    });
  });

  it("returns null for plain dictionary verbs ending in ます, negatives, and particle phrases", () => {
    // Plain dictionary verbs ending in ます
    expect(deriveMasuPitch("冷ます", "さます")).toBeNull();
    expect(deriveMasuPitch("だます", "だます")).toBeNull();
    expect(deriveMasuPitch("覚ます", "さます")).toBeNull();
    expect(deriveMasuPitch("増す", "ます")).toBeNull();
    expect(deriveMasuPitch("ます", "ます")).toBeNull();
    expect(deriveMasuPitch("励ます", "はげます")).toBeNull();
    expect(
      deriveMasuPitch("冷ます", "さます", { isPoliteMasuVerb: true }),
    ).toBeNull();

    // Explicit false flag
    expect(
      deriveMasuPitch("見ます", "みます", { isPoliteMasuVerb: false }),
    ).toBeNull();

    // Negative 〜ません
    expect(
      deriveMasuPitch("食べません", "たべません", { isPoliteMasuVerb: true }),
    ).toBeNull();

    // Phrases containing particles
    expect(
      deriveMasuPitch("夢を見ます", "ゆめをみます", { isPoliteMasuVerb: true }),
    ).toBeNull();
    expect(deriveMasuPitch("目が覚めます", "めがさめます")).toBeNull();
    expect(deriveMasuPitch("火にかけます", "ひにかけます")).toBeNull();
    expect(deriveMasuPitch("犬がいます", "いぬがいます")).toBeNull();
    expect(deriveMasuPitch("子どもがいます", "こどもがいます")).toBeNull();
    expect(deriveMasuPitch("母と話します", "ははとはなします")).toBeNull();
    expect(deriveMasuPitch("～と言います", "といいます")).toBeNull();
  });
});

describe("parseUniDicAccent", () => {
  it("parses UniDic aType column keyed by normalized word|reading", () => {
    const csv = [
      makeUniDicRow("橋", "ハシ", "2"),
      makeUniDicRow("食べる", "タベル", "2,0", "動詞"),
      makeUniDicRow("無関係", "ムカンケイ", "0"),
      makeUniDicRow("無効", "ムコウ", "*"),
    ].join("\n");

    const map = parseUniDicAccent(
      csv,
      new Set(["橋|はし", "食べる|たべる", "無効|むこう"]),
    );

    expect(map.get("橋|はし")).toEqual({
      downsteps: [2],
      source: "unidic",
      matchType: "exact",
    });
    expect(map.get("食べる|たべる")).toEqual({
      downsteps: [2, 0],
      source: "unidic",
      matchType: "exact",
    });
    expect(map.has("無関係|むかんけい")).toBe(false);
    expect(map.has("無効|むこう")).toBe(false);
  });
});

describe("parseWiktionaryTokyoPitch", () => {
  it("accepts strictly Tokyo accent entries and rejects Osaka/Kyoto/Keihan/Kansai/unknown regions", () => {
    const jsonl = [
      JSON.stringify({
        word: "橋",
        sounds: [
          { tags: ["Tokyo"], hira: "はし", accent: "[2]" },
          { tags: ["Osaka"], hira: "はし", accent: "[1]" },
        ],
      }),
      JSON.stringify({
        word: "雨",
        reading: "あめ",
        region: "Kyoto",
        downsteps: [0],
      }),
      JSON.stringify({
        word: "飴",
        reading: "あめ",
        region: "Keihan",
        downsteps: [2],
      }),
      JSON.stringify({
        word: "空",
        reading: "そら",
        tags: ["Kansai"],
        downsteps: [1],
      }),
      JSON.stringify({
        word: "山",
        reading: "やま",
        downsteps: [2],
      }),
      JSON.stringify({
        word: "川",
        reading: "かわ",
        region: "Tokyo",
        downsteps: [2],
      }),
      "{broken-json",
    ].join("\n");

    const allowed = new Set([
      "橋|はし",
      "雨|あめ",
      "飴|あめ",
      "空|そら",
      "山|やま",
      "川|かわ",
    ]);
    const map = parseWiktionaryTokyoPitch(jsonl, allowed);

    expect(map.get("橋|はし")).toEqual({
      downsteps: [2],
      source: "wiktionary-tokyo",
      matchType: "exact",
    });
    expect(map.get("川|かわ")).toEqual({
      downsteps: [2],
      source: "wiktionary-tokyo",
      matchType: "exact",
    });
    expect(map.has("雨|あめ")).toBe(false);
    expect(map.has("飴|あめ")).toBe(false);
    expect(map.has("空|そら")).toBe(false);
    expect(map.has("山|やま")).toBe(false);
  });
});

describe("mergePitchSources & buildPitchPack", () => {
  it("follows merge priority: Kanjium -> UniDic -> Wiktionary Tokyo -> OJAD masu -> dictionary-form", () => {
    const vocab = [
      { word: "開く", reading: "あく" },
      { word: "開く", reading: "ひらく" },
      { word: "川", reading: "かわ" },
      { word: "見ます", reading: "みます" },
      { word: "間に合います", reading: "まにあいます" },
      { word: "ボランティア", reading: "ボランティア" },
      {
        word: "見ません",
        reading: "みません",
        dictForm: "見る",
        dictReading: "みる",
      },
    ];

    const kanjiumTsv =
      "開く\tあく\t0\n見る\tみる\t1\nボランティア\tぼらんてぃあ\t2\n";
    const unidicCsv = [
      makeUniDicRow("開く", "アク", "2", "動詞"),
      makeUniDicRow("開く", "ヒラク", "2", "動詞"),
    ].join("\n");
    const wiktionaryJsonl = [
      JSON.stringify({
        word: "開く",
        reading: "ひらく",
        region: "Tokyo",
        downsteps: [0],
      }),
      JSON.stringify({
        word: "川",
        reading: "かわ",
        region: "Tokyo",
        downsteps: [2],
      }),
    ].join("\n");

    const merged = mergePitchSources(vocab, {
      kanjiumTsv,
      unidicCsv,
      wiktionaryJsonl,
    });

    // 1. Kanjium wins over UniDic
    expect(merged["開く|あく"]).toEqual({
      downsteps: [0],
      source: "kanjium",
      matchType: "exact",
    });
    // 2. UniDic wins over Wiktionary
    expect(merged["開く|ひらく"]).toEqual({
      downsteps: [2],
      source: "unidic",
      matchType: "exact",
    });
    // 3. Wiktionary Tokyo
    expect(merged["川|かわ"]).toEqual({
      downsteps: [2],
      source: "wiktionary-tokyo",
      matchType: "exact",
    });
    // 4. OJAD 〜ます (including verified N4 compound verb 間に合います)
    expect(merged["見ます|みます"]).toEqual({
      downsteps: [2],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(merged["間に合います|まにあいます"]).toEqual({
      downsteps: [5],
      source: "ojad-masu",
      matchType: "exact",
    });
    // Katakana word with Hiragana Kanjium reading unifies via normalizePitchLookupKey
    expect(merged["ボランティア|ボランティア"]).toEqual({
      downsteps: [2],
      source: "kanjium",
      matchType: "exact",
    });
    // 5. dictionary-form fallback
    expect(merged["見ません|みません"]).toEqual({
      downsteps: [1],
      source: "kanjium",
      matchType: "dictionary-form",
      dictWord: "見る",
      dictReading: "みる",
    });
  });

  it("builds cleanly on public-open checkout without personal infra/content/n4/vocabulary.json and supports --level=n3", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "pitch-pack-test-"));
    try {
      const n4SampleDir = join(tmpRoot, "infra/content/n4-open-sample");
      const n3SampleDir = join(tmpRoot, "infra/content/n3-open-sample");
      const sourcesDir = join(tmpRoot, "infra/sources");
      mkdirSync(n4SampleDir, { recursive: true });
      mkdirSync(n3SampleDir, { recursive: true });
      mkdirSync(sourcesDir, { recursive: true });

      writeFileSync(
        join(n4SampleDir, "vocabulary.json"),
        JSON.stringify([
          {
            id: "open-n4-vocab-01",
            word: "準備",
            reading: "じゅんび",
            wordType: "danh từ",
          },
          { id: "open-n4-vocab-02", word: "見ます", reading: "みます" },
        ]),
        "utf8",
      );
      writeFileSync(
        join(n3SampleDir, "vocabulary.json"),
        JSON.stringify([
          {
            id: "open-n3-vocab-01",
            word: "冷ます",
            reading: "さます",
            wordType: "tha động từ",
          },
          {
            id: "open-n3-vocab-02",
            word: "届ける",
            reading: "とどける",
            wordType: "tha động từ",
          },
        ]),
        "utf8",
      );
      const kanjiumPath = join(sourcesDir, "kanjium-accents.txt");
      writeFileSync(
        kanjiumPath,
        "準備\tじゅんび\t1\n届ける\tとどける\t3\n",
        "utf8",
      );

      // N4 fallback to n4-open-sample when infra/content/n4/vocabulary.json is absent
      const n4Result = buildPitchPack(tmpRoot, {
        level: "n4",
        kanjiumTsvPath: kanjiumPath,
      });
      expect(n4Result.outPath).toMatch(/pitch-n4\.json$/);
      expect(n4Result.entryCount).toBe(2);
      const n4Payload = JSON.parse(readFileSync(n4Result.outPath, "utf8"));
      expect(n4Payload["準備|じゅんび"]).toEqual({
        downsteps: [1],
        source: "kanjium",
        matchType: "exact",
      });
      expect(n4Payload["見ます|みます"]).toEqual({
        downsteps: [2],
        source: "ojad-masu",
        matchType: "exact",
      });

      // N3 fallback to n3-open-sample; 冷ます must NOT get OJAD masu pitch
      const n3Result = buildPitchPack(tmpRoot, {
        level: "n3",
        profile: "public-open",
        kanjiumTsvPath: kanjiumPath,
      });
      expect(n3Result.outPath).toMatch(/pitch-n3\.json$/);
      expect(n3Result.entryCount).toBe(1);
      const n3Payload = JSON.parse(readFileSync(n3Result.outPath, "utf8"));
      expect(n3Payload["届ける|とどける"]).toEqual({
        downsteps: [3],
        source: "kanjium",
        matchType: "exact",
      });
      expect(n3Payload["冷ます|さます"]).toBeUndefined();
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handles slash-joined N3 wordType tags without falsely suppressing verbs", () => {
    const merged = mergePitchSources(
      [
        {
          word: "勉強します",
          reading: "べんきょうします",
          wordType: "danh từ / động từ",
        },
        {
          word: "見ます",
          reading: "みます",
          wordType: "danh từ / phó từ",
        },
      ],
      {},
    );
    expect(merged["勉強します|べんきょうします"]).toEqual({
      downsteps: [6],
      source: "ojad-masu",
      matchType: "exact",
    });
    expect(merged["見ます|みます"]).toBeUndefined();
  });

  it("defaults to public-open open-sample even when personal vocab exists, rejects personal --vocab under public-open, and routes personal-study to personal output dir", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "pitch-pack-profile-"));
    try {
      const n4PersonalDir = join(tmpRoot, "infra/content/n4");
      const n4SampleDir = join(tmpRoot, "infra/content/n4-open-sample");
      const sourcesDir = join(tmpRoot, "infra/sources");
      mkdirSync(n4PersonalDir, { recursive: true });
      mkdirSync(n4SampleDir, { recursive: true });
      mkdirSync(sourcesDir, { recursive: true });

      const personalVocabPath = join(n4PersonalDir, "vocabulary.json");
      writeFileSync(
        personalVocabPath,
        JSON.stringify([{ word: "個人語", reading: "こじんご" }]),
        "utf8",
      );
      writeFileSync(
        join(n4SampleDir, "vocabulary.json"),
        JSON.stringify([
          { id: "open-n4-vocab-01", word: "準備", reading: "じゅんび" },
        ]),
        "utf8",
      );

      const kanjiumPath = join(sourcesDir, "kanjium-accents.txt");
      writeFileSync(
        kanjiumPath,
        "準備\tじゅんび\t1\n個人語\tこじんご\t0\n",
        "utf8",
      );
      const unidicPath = join(sourcesDir, "unidic.csv");
      writeFileSync(unidicPath, makeUniDicRow("準備", "ジュンビ", "1"), "utf8");
      const wiktionaryPath = join(sourcesDir, "wiktionary.jsonl");
      writeFileSync(
        wiktionaryPath,
        JSON.stringify({
          word: "準備",
          reading: "じゅんび",
          region: "Tokyo",
          downsteps: [1],
        }),
        "utf8",
      );

      // Default profile (public-open) MUST pick open-sample even when personal exists
      const openResult = buildPitchPack(tmpRoot, {
        level: "n4",
        kanjiumTsvPath: kanjiumPath,
        unidicCsvPath: unidicPath,
        wiktionaryJsonlPath: wiktionaryPath,
        env: {},
      });
      expect(openResult.vocabPath).toMatch(
        /n4-open-sample[\\/]vocabulary\.json$/,
      );
      expect(openResult.outPath).toMatch(
        /extensions-dist[\\/]n4[\\/]pitch-n4\.json$/,
      );
      const openPayload = JSON.parse(readFileSync(openResult.outPath, "utf8"));
      expect(openPayload["準備|じゅんび"]).toBeDefined();
      expect(openPayload["個人語|こじんご"]).toBeUndefined();

      // Notice files emitted for UniDic & Wiktionary when included
      const openDir = join(tmpRoot, "infra/extensions-dist/n4");
      expect(
        readFileSync(join(openDir, "NOTICE-KANJIUM.txt"), "utf8"),
      ).toContain("Kanjium");
      expect(
        readFileSync(join(openDir, "NOTICE-UNIDIC.txt"), "utf8"),
      ).toContain("BSD-3-Clause");
      expect(
        readFileSync(join(openDir, "NOTICE-WIKTIONARY.txt"), "utf8"),
      ).toContain("CC BY-SA 4.0");

      // Explicit personal --vocab under public-open MUST be rejected (n4, n3, n3-sample)
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "public-open",
          vocabPath: personalVocabPath,
          kanjiumTsvPath: kanjiumPath,
          env: {},
        }),
      ).toThrow(/public-open/i);

      const n3SampleDir = join(tmpRoot, "infra/content/n3-sample");
      mkdirSync(n3SampleDir, { recursive: true });
      const n3SampleVocabPath = join(n3SampleDir, "vocabulary.json");
      writeFileSync(
        n3SampleVocabPath,
        JSON.stringify([
          { id: "n3-vocab-01", word: "準備", reading: "じゅんび" },
        ]),
        "utf8",
      );
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n3",
          profile: "public-open",
          vocabPath: n3SampleVocabPath,
          kanjiumTsvPath: kanjiumPath,
          env: {},
        }),
      ).toThrow(/public-open/i);

      // Non-open-* or missing/non-string IDs inside infra/content/ under public-open MUST be rejected
      const poisonedOpenDir = join(tmpRoot, "infra/content/n4-custom-open");
      mkdirSync(poisonedOpenDir, { recursive: true });
      const poisonedPath = join(poisonedOpenDir, "vocabulary.json");
      writeFileSync(
        poisonedPath,
        JSON.stringify([
          { id: "vocab-TV-26-01", word: "見ます", reading: "みます" },
        ]),
        "utf8",
      );
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "public-open",
          vocabPath: poisonedPath,
          kanjiumTsvPath: kanjiumPath,
          env: {},
        }),
      ).toThrow(/non-open/i);

      const missingIdPath = join(poisonedOpenDir, "missing-id.json");
      writeFileSync(
        missingIdPath,
        JSON.stringify([{ word: "見ます", reading: "みます" }]),
        "utf8",
      );
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "public-open",
          vocabPath: missingIdPath,
          kanjiumTsvPath: kanjiumPath,
          env: {},
        }),
      ).toThrow(/non-open|missing/i);

      const nonStringIdPath = join(poisonedOpenDir, "non-string-id.json");
      writeFileSync(
        nonStringIdPath,
        JSON.stringify([{ id: 123, word: "見ます", reading: "みます" }]),
        "utf8",
      );
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "public-open",
          vocabPath: nonStringIdPath,
          kanjiumTsvPath: kanjiumPath,
          env: {},
        }),
      ).toThrow(/non-open|missing/i);

      // Cross-staging --out-dir MUST be rejected in both directions
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "personal-study",
          kanjiumTsvPath: kanjiumPath,
          outDir: join(tmpRoot, "infra/extensions-dist/n4"),
          env: {},
        }),
      ).toThrow(/personal-study/i);
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "personal-study",
          kanjiumTsvPath: kanjiumPath,
          outDir: join(tmpRoot, "frontend/public/packs"),
          env: {},
        }),
      ).toThrow(/personal-study/i);
      expect(() =>
        buildPitchPack(tmpRoot, {
          level: "n4",
          profile: "public-open",
          kanjiumTsvPath: kanjiumPath,
          outDir: join(tmpRoot, "infra/extensions-dist/personal/n4"),
          env: {},
        }),
      ).toThrow(/public-open/i);

      // personal-study selects personal vocab and writes to infra/extensions-dist/personal/n4
      const personalResult = buildPitchPack(tmpRoot, {
        level: "n4",
        profile: "personal-study",
        kanjiumTsvPath: kanjiumPath,
        env: {},
      });
      expect(personalResult.vocabPath).toMatch(
        /infra[\\/]content[\\/]n4[\\/]vocabulary\.json$/,
      );
      expect(personalResult.outPath).toMatch(
        /extensions-dist[\\/]personal[\\/]n4[\\/]pitch-n4\.json$/,
      );
      const personalPayload = JSON.parse(
        readFileSync(personalResult.outPath, "utf8"),
      );
      expect(personalPayload["個人語|こじんご"]).toEqual({
        downsteps: [0],
        source: "kanjium",
        matchType: "exact",
      });
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
