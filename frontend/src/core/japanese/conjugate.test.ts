import { describe, expect, it } from "vitest";
import { conjugateJapanese, inferWordClass } from "./conjugate";

describe("conjugateJapanese (13 forms + exceptions)", () => {
  it("generates all 13 conjugated forms beyond dictionary form for ichidan verb 食べる", () => {
    const rows = conjugateJapanese("食べる", "たべる", "v2");
    expect(rows).toHaveLength(14);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.form]))).toMatchObject({
      dictionary: "食べる",
      masu: "食べます",
      nai: "食べない",
      ta: "食べた",
      te: "食べて",
      nakatta: "食べなかった",
      potential: "食べられる",
      passive: "食べられる",
      causative: "食べさせる",
      causativePassive: "食べさせられる",
      volitional: "食べよう",
      imperative: "食べろ",
      conditionalBa: "食べれば",
      conditionalTara: "食べたら",
    });
    expect(
      rows.every((r) => r.conjugationRuleId?.startsWith("conjugation-C")),
    ).toBe(true);
  });

  it("handles godan exceptions 行く, 帰る (not ichidan), ある, 問う, and keigo -る", () => {
    const iku = Object.fromEntries(
      conjugateJapanese("行く", "いく", "v1").map((r) => [r.key, r.form]),
    );
    expect(iku.te).toBe("行って");
    expect(iku.ta).toBe("行った");
    expect(iku.conditionalTara).toBe("行ったら");
    expect(iku.nai).toBe("行かない");

    const kaeru = Object.fromEntries(
      conjugateJapanese("帰る", "かえる", "v1").map((r) => [r.key, r.form]),
    );
    expect(kaeru.te).toBe("帰って");
    expect(kaeru.nai).toBe("帰らない");
    expect(kaeru.potential).toBe("帰れる");

    const aru = Object.fromEntries(
      conjugateJapanese("ある", "ある", "v1").map((r) => [r.key, r.form]),
    );
    expect(aru.nai).toBe("ない");
    expect(aru.nakatta).toBe("なかった");
    expect(aru.masu).toBe("あります");

    const tou = Object.fromEntries(
      conjugateJapanese("問う", "とう", "v1").map((r) => [r.key, r.form]),
    );
    expect(tou.te).toBe("問うて");
    expect(tou.ta).toBe("問うた");

    const irassharu = Object.fromEntries(
      conjugateJapanese("いらっしゃる", "いらっしゃる", "v1").map((r) => [
        r.key,
        r.form,
      ]),
    );
    expect(irassharu.masu).toBe("いらっしゃいます");
    expect(irassharu.imperative).toBe("いらっしゃい");
  });

  it("handles irregular v3-suru, v3-kuru, adj-i いい and adj-na", () => {
    const suru = Object.fromEntries(
      conjugateJapanese("勉強する", "べんきょうする", "v3-suru").map((r) => [
        r.key,
        r.form,
      ]),
    );
    expect(suru.masu).toBe("勉強します");
    expect(suru.nai).toBe("勉強しない");
    expect(suru.potential).toBe("勉強できる");
    expect(suru.passive).toBe("勉強される");
    expect(suru.causative).toBe("勉強させる");
    expect(suru.volitional).toBe("勉強しよう");

    const kuruRows = conjugateJapanese("来る", "くる", "v3-kuru");
    const kuruReading = Object.fromEntries(
      kuruRows.map((r) => [r.key, r.reading]),
    );
    expect(kuruReading.nai).toBe("こない");
    expect(kuruReading.masu).toBe("きます");
    expect(kuruReading.potential).toBe("こられる");
    expect(kuruReading.imperative).toBe("こい");

    const ii = Object.fromEntries(
      conjugateJapanese("いい", "いい", "adj-i").map((r) => [r.key, r.form]),
    );
    expect(ii.nai).toBe("よくない");
    expect(ii.ta).toBe("よかった");
    expect(ii.te).toBe("よくて");
    expect(ii.conditionalBa).toBe("よければ");

    const shizuka = Object.fromEntries(
      conjugateJapanese("静か", "しずか", "adj-na").map((r) => [r.key, r.form]),
    );
    expect(shizuka.masu).toBe("静かです");
    expect(shizuka.nai).toBe("静かじゃない");
    expect(shizuka.ta).toBe("静かだった");
    expect(shizuka.te).toBe("静かで");
  });

  it("infers word class from Minna wordType metadata and godan-ru exception list", () => {
    expect(inferWordClass("帰る", "かえる", "I")).toBe("v1");
    expect(inferWordClass("走る", "はしる")).toBe("v1");
    expect(inferWordClass("勉強する", "べんきょうする", "III")).toBe("v3-suru");
    expect(inferWordClass("来る", "くる", "III")).toBe("v3-kuru");
    expect(inferWordClass("食べる", "たべる", "II")).toBe("v2");
    expect(inferWordClass("高い", "たかい", "Aい")).toBe("adj-i");
    expect(inferWordClass("静か", "しずか", "Aな")).toBe("adj-na");
  });
});
