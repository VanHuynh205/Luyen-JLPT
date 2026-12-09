import { describe, expect, it } from "vitest";
import { type CompoundMergeRule, mergeSuwCompounds } from "./compoundMerge";
import type { MorphemeToken } from "./tokenizerPort";

function tok(
  surface: string,
  readingHiragana = surface,
  pos = "名詞",
): MorphemeToken {
  return {
    surface,
    readingHiragana,
    baseForm: surface,
    pos,
    hasKanji: /\p{Script=Han}|々/u.test(surface),
  };
}

function makeRules(
  entries: CompoundMergeRule[],
): Map<string, CompoundMergeRule> {
  return new Map(entries.map((rule) => [rule.surface, rule]));
}

const STANDARD_RULES = makeRules([
  {
    surface: "日本語",
    readingHiragana: "にほんご",
    baseForm: "日本語",
    pos: "名詞",
    pitch: [0],
  },
  {
    surface: "図書館",
    readingHiragana: "としょかん",
    baseForm: "図書館",
    pos: "名詞",
    pitch: [2],
  },
  {
    surface: "大学生",
    readingHiragana: "だいがくせい",
    baseForm: "大学生",
    pos: "名詞",
    pitch: [3],
  },
  {
    surface: "留学生",
    readingHiragana: "りゅうがくせい",
    baseForm: "留学生",
    pos: "名詞",
    pitch: [3],
  },
  {
    surface: "自動車",
    readingHiragana: "じどうしゃ",
    baseForm: "自動車",
    pos: "名詞",
    pitch: [2],
  },
  {
    surface: "お母さん",
    readingHiragana: "おかあさん",
    baseForm: "お母さん",
    pos: "名詞",
    pitch: [2],
  },
]);

describe("mergeSuwCompounds", () => {
  it("merges 2-token SUW compounds", () => {
    const cases: Array<[MorphemeToken[], string, string]> = [
      [[tok("日本", "にほん"), tok("語", "ご")], "日本語", "にほんご"],
      [[tok("図書", "としょ"), tok("館", "かん")], "図書館", "としょかん"],
      [[tok("大学", "だいがく"), tok("生", "せい")], "大学生", "だいがくせい"],
      [
        [tok("留学", "りゅうがく"), tok("生", "せい")],
        "留学生",
        "りゅうがくせい",
      ],
      [[tok("自動", "じどう"), tok("車", "しゃ")], "自動車", "じどうしゃ"],
    ];

    for (const [tokens, expectedSurface, expectedReading] of cases) {
      const merged = mergeSuwCompounds(tokens, STANDARD_RULES);
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({
        surface: expectedSurface,
        readingHiragana: expectedReading,
        baseForm: expectedSurface,
        pos: "名詞",
        hasKanji: true,
      });
    }
  });

  it("merges 3-token SUW compounds and copies pitch array", () => {
    const pitch = [2];
    const rules = makeRules([
      {
        surface: "お母さん",
        readingHiragana: "おかあさん",
        baseForm: "お母さん",
        pos: "名詞",
        pitch,
      },
    ]);
    const tokens = [
      tok("お", "お", "接頭辞"),
      tok("母", "はは", "名詞"),
      tok("さん", "さん", "接尾辞"),
    ];

    const merged = mergeSuwCompounds(tokens, rules);
    expect(merged).toEqual([
      {
        surface: "お母さん",
        readingHiragana: "おかあさん",
        baseForm: "お母さん",
        pos: "名詞",
        hasKanji: true,
        pitch: [2],
      },
    ]);

    pitch.push(99);
    expect(merged[0]?.pitch).toEqual([2]);
  });

  it("never merges across whitespace or punctuation boundaries", () => {
    const spaced = [
      tok("日本", "にほん"),
      tok(" ", " ", "空白"),
      tok("語", "ご"),
    ];
    expect(mergeSuwCompounds(spaced, STANDARD_RULES)).toEqual(spaced);

    const punctuated = [
      tok("図書", "としょ"),
      tok("、", "、", "記号"),
      tok("館", "かん"),
    ];
    expect(mergeSuwCompounds(punctuated, STANDARD_RULES)).toEqual(punctuated);

    const rulesWithSpace = makeRules([
      {
        surface: "日本 語",
        readingHiragana: "にほんご",
        baseForm: "日本語",
        pos: "名詞",
      },
      {
        surface: "図書、館",
        readingHiragana: "としょかん",
        baseForm: "図書館",
        pos: "名詞",
      },
    ]);
    expect(mergeSuwCompounds(spaced, rulesWithSpace)).toEqual(spaced);
    expect(mergeSuwCompounds(punctuated, rulesWithSpace)).toEqual(punctuated);
  });

  it("blocks UniDic 補助記号 and Unicode punctuation/symbol tokens from merging", () => {
    const colonTokens = [
      tok("日本", "にほん"),
      tok("：", "：", "補助記号"),
      tok("語", "ご"),
    ];
    const colonRules = makeRules([
      {
        surface: "日本：語",
        readingHiragana: "にほんご",
        baseForm: "日本語",
        pos: "名詞",
      },
    ]);
    const colonMerged = mergeSuwCompounds(colonTokens, colonRules);
    expect(colonMerged).toHaveLength(3);
    expect(colonMerged).toEqual(colonTokens);

    const symbolTokens = [
      tok("日本", "にほん"),
      tok("※", "※", "名詞"),
      tok("語", "ご"),
    ];
    const symbolRules = makeRules([
      {
        surface: "日本※語",
        readingHiragana: "にほんご",
        baseForm: "日本語",
        pos: "名詞",
      },
    ]);
    expect(mergeSuwCompounds(symbolTokens, symbolRules)).toEqual(symbolTokens);
  });

  it("preserves exact surface concatenation invariant across mixed sentences", () => {
    const rawTokens: MorphemeToken[] = [
      tok("お", "お", "接頭辞"),
      tok("母", "はは", "名詞"),
      tok("さん", "さん", "接尾辞"),
      tok("は", "は", "助詞"),
      tok(" ", " ", "空白"),
      tok("留学", "りゅうがく"),
      tok("生", "せい"),
      tok("と", "と", "助詞"),
      tok("図書", "としょ"),
      tok("館", "かん"),
      tok("で", "で", "助詞"),
      tok("日本", "にほん"),
      tok("語", "ご"),
      tok("を", "を", "助詞"),
      tok("勉強", "べんきょう"),
      tok("。", "。", "記号"),
    ];

    const merged = mergeSuwCompounds(rawTokens, STANDARD_RULES);

    expect(merged.map((t) => t.surface).join("")).toBe(
      rawTokens.map((t) => t.surface).join(""),
    );
    expect(merged.map((t) => t.surface)).toEqual([
      "お母さん",
      "は",
      " ",
      "留学生",
      "と",
      "図書館",
      "で",
      "日本語",
      "を",
      "勉強",
      "。",
    ]);
  });

  it("prefers the longest matching window when both 2-token and 3-token rules exist", () => {
    const rules = makeRules([
      {
        surface: "お母",
        readingHiragana: "おかあ",
        baseForm: "お母",
        pos: "名詞",
      },
      {
        surface: "お母さん",
        readingHiragana: "おかあさん",
        baseForm: "お母さん",
        pos: "名詞",
      },
    ]);
    const tokens = [
      tok("お", "お", "接頭辞"),
      tok("母", "はは", "名詞"),
      tok("さん", "さん", "接尾辞"),
    ];

    const merged3 = mergeSuwCompounds(tokens, rules);
    expect(merged3.map((t) => t.surface)).toEqual(["お母さん"]);

    const merged2 = mergeSuwCompounds(tokens, rules, 2);
    expect(merged2.map((t) => t.surface)).toEqual(["お母", "さん"]);
  });

  it("returns a shallow copy when compounds is empty, tokens < 2, or maxTokensPerCompound < 2", () => {
    const tokens = [tok("日本", "にほん"), tok("語", "ご")];

    const emptyRes = mergeSuwCompounds(tokens, new Map());
    expect(emptyRes).toEqual(tokens);
    expect(emptyRes).not.toBe(tokens);

    const single = [tok("日本", "にほん")];
    const singleRes = mergeSuwCompounds(single, STANDARD_RULES);
    expect(singleRes).toEqual(single);
    expect(singleRes).not.toBe(single);

    const capRes = mergeSuwCompounds(tokens, STANDARD_RULES, 1);
    expect(capRes).toEqual(tokens);
    expect(capRes).not.toBe(tokens);
  });
});
