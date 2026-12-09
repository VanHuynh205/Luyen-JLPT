import { createHash } from "node:crypto";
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
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { validateDictPack } from "../../../frontend/src/core/dictionary/validate";
import {
  auditAndBuildDictPack,
  buildDictPackFromFile,
  filterSensesEn,
  filterSensesVi,
  mergeCleanDictSources,
  parseDictPackCliArgs,
} from "./dict-pack";

const VALID_WIKTIONARY_ATTR = {
  url: "https://vi.wiktionary.org/wiki/%E5%9B%B3%E6%9B%B8%E9%A4%A8",
  revision: "2026-12-01",
  modified: false,
  shareAlike: true,
};

describe("auditAndBuildDictPack semantic QA gate (v2)", () => {
  it("returns minnaCrossCheckPassRate: null and unmeasured when minnaOverlapCount === 0", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j1",
          word: "図書館",
          reading: "としょかん",
          sensesVi: [
            {
              text: "thư viện",
              source: "wiktionary-vi",
              license: "CC-BY-SA-4.0",
              reviewed: true,
              attribution: VALID_WIKTIONARY_ATTR,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.minnaOverlapCount).toBe(0);
    expect(report.minnaCrossCheckPassRate).toBeNull();
    expect(report.minnaCrossCheckStatus).toBe("unmeasured");
    expect(report.coverageN4).toEqual({
      total: 0,
      coveredVi: 0,
      coveredEn: 0,
      coverageRateVi: null,
      status: "unmeasured",
    });
    expect(report.coverageN3).toEqual({
      total: 0,
      coveredVi: 0,
      coveredEn: 0,
      coverageRateVi: null,
      status: "unmeasured",
    });
    expect(report.stratifiedSample).toEqual({
      sampleSize: 0,
      verifiedCorrect: 0,
      accuracy: null,
      status: "unmeasured",
    });
  });

  it("blocks disallowed bridge/reverse/mt/tatoeba/kanjidictvn sources and NC/ND or mismatched licenses", () => {
    const disallowedSources = [
      "jmdict-en-bridge",
      "en-wikt-bridge",
      "wiktionary-vi-reverse",
      "mt-vi",
      "tatoeba-vi",
      "tatoeba",
      "kanjidictvn",
    ];

    const entries = [
      ...disallowedSources.map((source, idx) => ({
        id: `bad-src-${idx}`,
        word: "食べる",
        reading: "たべる",
        sensesVi: ["ăn"],
        source,
        license: "CC-BY-SA-4.0",
      })),
      {
        id: "bad-nc",
        word: "飲む",
        reading: "のむ",
        sensesVi: [
          {
            text: "uống",
            source: "tufs-vi",
            license: "CC-BY-NC-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "bad-nd",
        word: "見る",
        reading: "みる",
        sensesVi: [
          {
            text: "xem",
            source: "tufs-vi",
            license: "CC-BY-ND-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "bad-matrix",
        word: "行く",
        reading: "いく",
        sensesVi: [
          {
            text: "đi",
            source: "tufs-vi",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
      {
        id: "bad-wikt-attr",
        word: "図書館",
        reading: "としょかん",
        sensesVi: [
          {
            text: "thư viện",
            source: "wiktionary-vi",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
    ];

    const report = auditAndBuildDictPack(entries, [], new Map());
    expect(report.accepted).toHaveLength(0);
    expect(report.rejected).toHaveLength(entries.length);
    expect(
      report.rejected
        .slice(0, disallowedSources.length)
        .every((r) => r.reason === "disallowed-bridge-or-reverse-source"),
    ).toBe(true);
    expect(report.rejected.find((r) => r.id === "bad-nc")?.reason).toBe(
      "disallowed-license",
    );
    expect(report.rejected.find((r) => r.id === "bad-nd")?.reason).toBe(
      "disallowed-license",
    );
    expect(report.rejected.find((r) => r.id === "bad-matrix")?.reason).toBe(
      "disallowed-license",
    );
    expect(report.rejected.find((r) => r.id === "bad-wikt-attr")?.reason).toBe(
      "missing-wiktionary-attribution",
    );
  });

  it("filters per-sense: keeps clean VI sense while logging untranslated English and bad senses in rejectedSenses", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "mix-1",
          word: "走る",
          reading: "はしる",
          sensesVi: [
            {
              text: "chạy",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: true,
            },
            {
              text: "to run quickly",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "<b>chạy bộ</b>",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "chạy ??? [TODO]",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "   ",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toEqual([
      {
        text: "chạy",
        source: "tufs-vi",
        license: "CC-BY-4.0",
        reviewed: true,
      },
    ]);
    expect(report.rejected).toHaveLength(0);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "mix-1",
        word: "走る",
        lang: "vi",
        rawText: "to run quickly",
        reason: "untranslated-english",
      },
      {
        entryId: "mix-1",
        word: "走る",
        lang: "vi",
        rawText: "<b>chạy bộ</b>",
        reason: "html-or-null-byte",
      },
      {
        entryId: "mix-1",
        word: "走る",
        lang: "vi",
        rawText: "chạy ??? [TODO]",
        reason: "placeholder-or-garbled",
      },
      {
        entryId: "mix-1",
        word: "走る",
        lang: "vi",
        rawText: "   ",
        reason: "empty-sense",
      },
    ]);
  });

  it("exposes filterSensesVi and filterSensesEn helpers directly", () => {
    const viRes = filterSensesVi(
      [
        {
          text: "thư viện",
          source: "wiktionary-vi",
          license: "CC-BY-SA-4.0",
          reviewed: false,
          attribution: {
            url: "https://en.wiktionary.org/wiki/library",
            revision: "1",
            modified: false,
            shareAlike: true,
          },
        },
      ],
      { entryId: "w1", word: "図書館" },
    );
    expect(viRes.kept).toHaveLength(0);
    expect(viRes.rejected[0]?.reason).toBe("missing-wiktionary-attribution");

    const enRes = filterSensesEn(
      [
        {
          text: "to run quickly",
          source: "jmdict-en",
          license: "CC-BY-SA-4.0",
          reviewed: false,
        },
        {
          text: "bad bridge",
          source: "jmdict-en-bridge",
          license: "CC-BY-SA-4.0",
          reviewed: false,
        },
      ],
      { entryId: "e1", word: "走る" },
    );
    expect(enRes.kept).toHaveLength(1);
    expect(enRes.kept[0]?.text).toBe("to run quickly");
    expect(enRes.rejected).toEqual([
      {
        entryId: "e1",
        word: "走る",
        lang: "en",
        rawText: "bad bridge",
        reason: "disallowed-bridge-or-reverse-source",
      },
    ]);
  });

  it("accepts entries with sensesEn only and forwards jlpt only when jlptSource === 'tanos'", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "en-only-1",
          word: "検討",
          reading: "けんとう",
          jlpt: "n3",
          jlptSource: "tanos",
          sensesEn: [
            {
              text: "consideration; examination",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "en-only-no-tanos",
          word: "調整",
          reading: "ちょうせい",
          jlpt: "n3",
          sensesEn: [
            {
              text: "adjustment; regulation",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(2);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.accepted[0]?.sensesEn).toHaveLength(1);
    expect(report.accepted[0]?.jlpt).toBe("n3");
    expect(report.accepted[0]?.jlptSource).toBe("tanos");

    expect(report.accepted[1]?.jlpt).toBeUndefined();
    expect(report.accepted[1]?.jlptSource).toBeUndefined();
  });

  it("merges 4 clean open sources (JMdict + TUFS + vi.wiktionary + TALPCo) and guards TUFS by POS/transitivity or reviewed", () => {
    const merged = mergeCleanDictSources({
      jmdict: [
        {
          id: "jm-1",
          word: "開く",
          reading: "あく",
          wordClass: "v1",
          transitivity: "vi",
          jlpt: "n4",
          jlptSource: "tanos",
          sensesEn: ["to open (intransitive)"],
        },
        {
          id: "jm-2",
          word: "図書館",
          reading: "としょかん",
          sensesEn: ["library"],
        },
      ],
      tufs: [
        {
          word: "開く",
          reading: "あく",
          wordClass: "v1",
          transitivity: "vi",
          sensesVi: ["mở (tự động từ)"],
          reviewed: false,
        },
        {
          // Mismatched transitivity (vt vs vi) and not reviewed -> MUST NOT attach
          word: "開く",
          reading: "あく",
          wordClass: "v1",
          transitivity: "vt",
          sensesVi: ["mở cửa (tha động từ sai khớp)"],
          reviewed: false,
        },
        {
          // Reviewed override -> allowed
          word: "図書館",
          reading: "としょかん",
          sensesVi: ["thư viện (TUFS)"],
          reviewed: true,
        },
      ],
      wiktionaryVi: [
        {
          word: "図書館",
          reading: "としょかん",
          sensesVi: [
            {
              text: "thư viện",
              attribution: VALID_WIKTIONARY_ATTR,
              reviewed: true,
            },
          ],
        },
      ],
      talpco: [
        {
          word: "図書館",
          reading: "としょかん",
          ja: "図書館で本を借ります。",
          vi: "Tôi mượn sách ở thư viện.",
          sentenceId: "talpco-001",
        },
      ],
    });

    const report = auditAndBuildDictPack(
      merged,
      [
        {
          id: "n4-1",
          word: "開く",
          reading: "あく",
          meaning: "mở",
          lesson: 29,
          section: "từ chính",
        },
        {
          id: "n4-2",
          word: "食べる",
          reading: "たべる",
          meaning: "ăn",
          lesson: 26,
          section: "từ chính",
        },
      ],
      new Map([["図書館|としょかん", [2]]]),
      {
        n3Vocab: [
          {
            id: "n3-1",
            word: "図書館",
            reading: "としょかん",
            meaning: "thư viện",
            lesson: 1,
            section: "từ chính",
          },
        ],
        stratifiedSample: {
          sampleSize: 20,
          verifiedCorrect: 19,
        },
      },
    );

    expect(report.accepted).toHaveLength(2);
    const aku = report.accepted.find((e) => e.id === "jm-1");
    expect(aku?.sensesVi?.map((s) => s.text)).toEqual(["mở (tự động từ)"]);
    expect(aku?.sensesEn?.map((s) => s.text)).toEqual([
      "to open (intransitive)",
    ]);
    expect(aku?.jlpt).toBe("n4");
    expect(aku?.jlptSource).toBe("tanos");

    const lib = report.accepted.find((e) => e.id === "jm-2");
    expect(lib?.sensesVi?.map((s) => s.source)).toEqual([
      "tufs-vi",
      "wiktionary-vi",
    ]);
    // TALPCo stays strictly in examples, never mixed into sensesVi
    expect(lib?.examples).toEqual([
      {
        ja: "図書館で本を借ります。",
        vi: "Tôi mượn sách ở thư viện.",
        source: "talpco",
        license: "CC-BY-4.0",
        sentenceId: "talpco-001",
      },
    ]);
    expect(lib?.sensesVi?.some((s) => s.text.includes("mượn sách"))).toBe(
      false,
    );

    // 3 independent QA metrics
    expect(report.minnaOverlapCount).toBe(1);
    expect(report.minnaCrossCheckPassRate).toBe(1);
    expect(report.minnaCrossCheckStatus).toBe("measured");
    expect(report.coverageN4).toEqual({
      total: 2,
      coveredVi: 1,
      coveredEn: 1,
      coverageRateVi: 0.5,
      status: "measured",
    });
    expect(report.coverageN3).toEqual({
      total: 1,
      coveredVi: 1,
      coveredEn: 1,
      coverageRateVi: 1,
      status: "measured",
    });
    expect(report.humanReviewedSenses).toEqual({
      "tufs-vi": 1,
      "wiktionary-vi": 1,
    });
    expect(report.stratifiedSample).toEqual({
      sampleSize: 20,
      verifiedCorrect: 19,
      accuracy: 0.95,
      status: "measured",
    });
  });

  it("builds gzipped DictPackV2Raw from public checkout without N4/N3 Minna vocab and round-trips through gunzipSync + validateDictPack", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-public-"));
    try {
      const sourcePath = join(tmpRoot, "sources.json");
      writeFileSync(
        sourcePath,
        JSON.stringify({
          jmdict: [
            {
              id: "jm-1",
              word: "図書館",
              reading: "としょかん",
              sensesEn: ["library"],
            },
          ],
          wiktionaryVi: [
            {
              word: "図書館",
              reading: "としょかん",
              sensesVi: [
                {
                  text: "thư viện",
                  attribution: VALID_WIKTIONARY_ATTR,
                  reviewed: true,
                },
              ],
            },
          ],
          talpco: [
            {
              word: "図書館",
              reading: "としょかん",
              ja: "図書館に行きます。",
              vi: "Tôi đi đến thư viện.",
              sentenceId: "t-1",
            },
          ],
        }),
      );

      const { report, outPath, sha256 } = buildDictPackFromFile(
        tmpRoot,
        sourcePath,
      );
      expect(outPath).toBe(
        join(tmpRoot, "infra/extensions-dist/dict-javi-core.json.gz"),
      );
      expect(sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(report.minnaOverlapCount).toBe(0);
      expect(report.minnaCrossCheckPassRate).toBeNull();
      expect(report.minnaCrossCheckStatus).toBe("unmeasured");

      const compressed = readFileSync(outPath as string);
      const actualCompressedSha = createHash("sha256")
        .update(compressed)
        .digest("hex");
      expect(sha256).toBe(actualCompressedSha);

      const rawPack = JSON.parse(gunzipSync(compressed).toString("utf8"));
      expect(rawPack.schemaVersion).toBe(2);
      const expectedEntriesSha = createHash("sha256")
        .update(JSON.stringify(rawPack.entries))
        .digest("hex");
      expect(rawPack.sha256).toBe(expectedEntriesSha);

      const checked = validateDictPack(rawPack);
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.value.schemaVersion).toBe(2);
      expect(checked.value.entries).toHaveLength(1);
      expect(checked.value.qaSummary.minnaCrossCheckPassRate).toBeNull();
      expect(checked.value.qaSummary.minnaCrossCheckStatus).toBe("unmeasured");
      expect(checked.value.qaSummary.coverageN4?.status).toBe("unmeasured");
      expect(checked.value.qaSummary.coverageN3?.status).toBe("unmeasured");
      expect(checked.value.qaSummary.humanReviewedSenses).toEqual({
        "wiktionary-vi": 1,
      });
      expect(checked.value.qaSummary.stratifiedSample?.status).toBe(
        "unmeasured",
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("emits minnaMismatchWarnings and measured coverage when N4 vocab exists on disk", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-minna-"));
    try {
      mkdirSync(join(tmpRoot, "infra/content/n4"), { recursive: true });
      writeFileSync(
        join(tmpRoot, "infra/content/n4/vocabulary.json"),
        JSON.stringify([
          {
            id: "vocab-1",
            word: "食べる",
            reading: "たべる",
            meaning: "ăn",
            lesson: 26,
            section: "từ chính",
          },
        ]),
      );

      const sourcePath = join(tmpRoot, "source.json");
      writeFileSync(
        sourcePath,
        JSON.stringify([
          {
            id: "j1",
            word: "食べる",
            reading: "たべる",
            sensesVi: ["ngủ trưa"],
            source: "jmdict-vi",
            license: "CC-BY-SA-4.0",
          },
        ]),
      );

      const { report, outPath } = buildDictPackFromFile(tmpRoot, sourcePath);
      expect(report.minnaOverlapCount).toBe(1);
      expect(report.minnaMismatchWarnings).toHaveLength(1);
      expect(report.minnaCrossCheckPassRate).toBe(0);
      expect(report.minnaCrossCheckStatus).toBe("measured");
      expect(report.coverageN4.status).toBe("measured");
      expect(report.coverageN4.coverageRateVi).toBe(1);

      const rawPack = JSON.parse(
        gunzipSync(readFileSync(outPath as string)).toString("utf8"),
      );
      const checked = validateDictPack(rawPack);
      expect(checked.ok).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("(#17 P0) preserves explicit bad source/license across all 5 grouped-source paths without overwriting", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-bad-src",
            word: "橋",
            reading: "はし",
            sensesEn: [
              {
                text: "bridge",
                source: "jmdict-en-bridge",
                license: "CC-BY-SA-4.0",
              },
              {
                text: "overpass",
                source: "jmdict-en",
                license: "CC-BY-NC-4.0",
              },
            ],
          },
          {
            id: "jm-ok",
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            reviewed: true,
            sensesVi: [
              {
                text: "thư viện xấu",
                source: "mt-vi",
                license: "CC-BY-4.0",
              },
              {
                text: "thư viện NC",
                source: "tufs-vi",
                license: "CC-BY-NC-4.0",
              },
            ],
            examples: [
              {
                ja: "図書館です。",
                vi: "Đây là thư viện.",
                source: "tatoeba-vi",
                license: "CC-BY-4.0",
              },
              {
                ja: "図書館に行きます。",
                vi: "Đi thư viện.",
                source: "tufs",
                license: "CC-BY-NC-4.0",
              },
            ],
          },
        ],
        wiktionaryVi: [
          {
            word: "図書館",
            reading: "としょかん",
            sensesVi: [
              {
                text: "thư viện đảo chiều",
                source: "wiktionary-vi-reverse",
                license: "CC-BY-SA-4.0",
                attribution: VALID_WIKTIONARY_ATTR,
              },
              {
                text: "thư viện phi thương mại",
                source: "wiktionary-vi",
                license: "CC-BY-NC-4.0",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
        talpco: [
          {
            word: "図書館",
            reading: "としょかん",
            ja: "本を借ります。",
            vi: "Mượn sách.",
            source: "tatoeba-vi",
            license: "CC-BY-4.0",
          },
          {
            word: "図書館",
            reading: "としょかん",
            ja: "本を読みます。",
            vi: "Đọc sách.",
            source: "talpco",
            license: "CC-BY-NC-4.0",
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.rejected.map((r) => r.id)).toEqual(["jm-bad-src"]);
    expect(report.accepted.map((e) => e.id)).toEqual(["jm-ok"]);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.accepted[0]?.examples).toBeUndefined();

    expect(report.rejectedSenses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entryId: "jm-bad-src",
          lang: "en",
          rawText: "bridge",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-bad-src",
          lang: "en",
          rawText: "overpass",
          reason: "disallowed-license",
        }),
        expect.objectContaining({
          entryId: "jm-ok",
          lang: "vi",
          rawText: "thư viện xấu",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-ok",
          lang: "vi",
          rawText: "thư viện NC",
          reason: "disallowed-license",
        }),
        expect.objectContaining({
          entryId: "jm-ok",
          lang: "vi",
          rawText: "thư viện đảo chiều",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-ok",
          lang: "vi",
          rawText: "thư viện phi thương mại",
          reason: "disallowed-license",
        }),
      ]),
    );
  });

  it("(#18 P1 & #19 P1) preserves distinct JMdict entries sharing word|reading and checks TUFS senseHintEn before POS match", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-hashi-chopsticks",
            word: "はし",
            reading: "はし",
            pos: "n",
            sensesEn: ["chopsticks"],
          },
          {
            id: "jm-hashi-edge",
            word: "はし",
            reading: "はし",
            pos: "n",
            sensesEn: ["edge; rim; border"],
          },
        ],
        tufs: [
          {
            word: "はし",
            reading: "はし",
            pos: "n",
            senseHintEn: "chopsticks",
            sensesVi: ["đôi đũa"],
            reviewed: false,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(2);
    const chopsticks = report.accepted.find(
      (e) => e.id === "jm-hashi-chopsticks",
    );
    const edge = report.accepted.find((e) => e.id === "jm-hashi-edge");
    expect(chopsticks?.sensesVi?.map((s) => s.text)).toEqual(["đôi đũa"]);
    // Contradictory senseHintEn MUST reject even though pos === "n" matches
    expect(edge?.sensesVi).toBeUndefined();
  });

  it("(#20 P1) matches coverage and minnaOverlapCount strictly by word|reading without spelling-only fallback", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-nama",
          word: "生",
          reading: "なま",
          sensesVi: [
            {
              text: "tươi sống",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: true,
            },
          ],
          sensesEn: [
            {
              text: "raw; fresh",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [
        {
          id: "n4-sei",
          word: "生",
          reading: "せい",
          meaning: "cuộc sống",
          lesson: 30,
          section: "từ chính",
        },
      ],
      new Map(),
      {
        n3Vocab: [
          {
            id: "n3-sei",
            word: "生",
            reading: "せい",
            meaning: "cuộc sống",
            lesson: 1,
            section: "từ chính",
          },
        ],
      },
    );

    expect(report.minnaOverlapCount).toBe(0);
    expect(report.minnaCrossCheckPassRate).toBeNull();
    expect(report.minnaCrossCheckStatus).toBe("unmeasured");
    expect(report.coverageN4.coveredVi).toBe(0);
    expect(report.coverageN4.coveredEn).toBe(0);
    expect(report.coverageN3.coveredVi).toBe(0);
    expect(report.coverageN3.coveredEn).toBe(0);
  });

  it("(#21 P1) leaves TALPCo unmatched on missing reading match or ambiguous word-only match", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-sei",
            word: "生",
            reading: "せい",
            sensesEn: ["life"],
          },
          {
            id: "jm-nama",
            word: "生",
            reading: "なま",
            sensesEn: ["raw"],
          },
          {
            id: "jm-solo",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        talpco: [
          {
            // Reading supplied ("う") has no exact match -> MUST stay unmatched
            word: "生",
            reading: "う",
            ja: "生まれる",
            vi: "Được sinh ra",
          },
          {
            // No reading supplied, ambiguous (2 entries for "生") -> MUST stay unmatched
            word: "生",
            ja: "生ビール",
            vi: "Bia tươi",
          },
          {
            // No reading supplied, unambiguous (1 entry for "図書館") -> attaches
            word: "図書館",
            ja: "図書館で勉強します。",
            vi: "Học ở thư viện.",
          },
        ],
      },
      [],
      new Map(),
    );

    expect(
      report.accepted.find((e) => e.id === "jm-sei")?.examples,
    ).toBeUndefined();
    expect(
      report.accepted.find((e) => e.id === "jm-nama")?.examples,
    ).toBeUndefined();
    expect(
      report.accepted.find((e) => e.id === "jm-solo")?.examples,
    ).toHaveLength(1);
  });

  it("(#24 P2) rejects unreviewed ASCII-only sensesVi glosses matching sensesEn as untranslated-english", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-paper",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "giấy",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "paper",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual(["giấy"]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-paper",
        word: "紙",
        lang: "vi",
        rawText: "paper",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(#25 P2) preserves pos and transitivity through buildDictPackFromFile and validateDictPack", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-pos-"));
    try {
      const sourcePath = join(tmpRoot, "sources.json");
      writeFileSync(
        sourcePath,
        JSON.stringify({
          jmdict: [
            {
              id: "jm-aku",
              word: "開く",
              reading: "あく",
              pos: "v5k",
              transitivity: "vi",
              sensesEn: ["to open"],
            },
          ],
        }),
      );

      const { outPath } = buildDictPackFromFile(tmpRoot, sourcePath);
      const rawPack = JSON.parse(
        gunzipSync(readFileSync(outPath as string)).toString("utf8"),
      );
      const checked = validateDictPack(rawPack);
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.value.entries[0]?.pos).toBe("v5k");
      expect(checked.value.entries[0]?.transitivity).toBe("vi");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("(#26 P2) throws on invalid or inconsistent stratifiedSample counts instead of clamping", () => {
    const baseEntry = [
      {
        id: "j1",
        word: "紙",
        reading: "かみ",
        sensesEn: [
          {
            text: "paper",
            source: "jmdict-en",
            license: "CC-BY-SA-4.0",
            reviewed: false,
          },
        ],
      },
    ];

    expect(() =>
      auditAndBuildDictPack(baseEntry, [], new Map(), {
        stratifiedSample: { sampleSize: 10, verifiedCorrect: -1 },
      }),
    ).toThrow(/verifiedCorrect/i);

    expect(() =>
      auditAndBuildDictPack(baseEntry, [], new Map(), {
        stratifiedSample: { sampleSize: 10, verifiedCorrect: 11 },
      }),
    ).toThrow(/exceeds sampleSize/i);

    expect(() =>
      auditAndBuildDictPack(baseEntry, [], new Map(), {
        stratifiedSample: { sampleSize: -5, verifiedCorrect: 0 },
      }),
    ).toThrow(/sampleSize/i);

    expect(() =>
      auditAndBuildDictPack(baseEntry, [], new Map(), {
        stratifiedSample: { sampleSize: 10.5, verifiedCorrect: 5 },
      }),
    ).toThrow(/sampleSize/i);

    const zeroSample = auditAndBuildDictPack(baseEntry, [], new Map(), {
      stratifiedSample: { sampleSize: 0, verifiedCorrect: 0 },
    });
    expect(zeroSample.stratifiedSample).toEqual({
      sampleSize: 0,
      verifiedCorrect: 0,
      accuracy: null,
      status: "unmeasured",
    });
  });

  it("(#17 P0 Round 2) enforces parent provenance allowlist precedence over child labels on all 5 grouped-source paths", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-parent-blocked",
            word: "橋",
            reading: "はし",
            source: "jmdict-en-bridge",
            license: "CC-BY-SA-4.0",
            sensesEn: [
              {
                text: "bridge",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
          {
            id: "jm-parent-unknown",
            word: "川",
            reading: "かわ",
            source: "unknown-en-source",
            license: "CC-BY-SA-4.0",
            sensesEn: [
              {
                text: "river",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
          {
            id: "jm-clean",
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            reviewed: true,
            source: "unknown-tufs-source",
            license: "CC-BY-NC-4.0",
            sensesVi: [
              {
                text: "thư viện sạch giả",
                source: "tufs-vi",
                license: "CC-BY-4.0",
              },
            ],
            examples: [
              {
                ja: "図書館です。",
                vi: "Đây là thư viện.",
                source: "tufs",
                license: "CC-BY-4.0",
              },
            ],
          },
        ],
        wiktionaryVi: [
          {
            word: "図書館",
            reading: "としょかん",
            source: "wiktionary-vi-reverse",
            license: "CC-BY-SA-4.0",
            sensesVi: [
              {
                text: "thư viện giả mạo",
                source: "wiktionary-vi",
                license: "CC-BY-SA-4.0",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
          {
            word: "図書館",
            reading: "としょかん",
            source: "unknown-wikt-source",
            license: "CC-BY-4.0",
            sensesVi: [
              {
                text: "thư viện nguồn lạ",
                source: "wiktionary-vi",
                license: "CC-BY-SA-4.0",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
        talpco: [
          {
            word: "図書館",
            reading: "としょかん",
            ja: "本を借ります。",
            vi: "Mượn sách.",
            source: "unknown-example-source",
            license: "CC-BY-4.0",
          },
          {
            word: "図書館",
            reading: "としょかん",
            ja: "本を読みます。",
            vi: "Đọc sách.",
            source: "talpco",
            license: "CC-BY-SA-4.0",
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.rejected.map((r) => r.id)).toEqual([
      "jm-parent-blocked",
      "jm-parent-unknown",
    ]);
    expect(report.accepted.map((e) => e.id)).toEqual(["jm-clean"]);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.accepted[0]?.examples).toBeUndefined();

    expect(report.rejectedSenses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entryId: "jm-parent-blocked",
          lang: "en",
          rawText: "bridge",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-parent-unknown",
          lang: "en",
          rawText: "river",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-clean",
          lang: "vi",
          rawText: "thư viện sạch giả",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-clean",
          lang: "vi",
          rawText: "thư viện giả mạo",
          reason: "disallowed-bridge-or-reverse-source",
        }),
        expect.objectContaining({
          entryId: "jm-clean",
          lang: "vi",
          rawText: "thư viện nguồn lạ",
          reason: "disallowed-bridge-or-reverse-source",
        }),
      ]),
    );
  });

  it("(#18-19 P1 Round 2) enforces unambiguous Wiktionary/TUFS targeting and strict turn on vs turn off matching", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-turn-on",
            word: "つける",
            reading: "つける",
            pos: "v1",
            transitivity: "vt",
            sensesEn: ["to turn on"],
          },
          {
            id: "jm-turn-off",
            word: "つける",
            reading: "つける",
            pos: "v1",
            transitivity: "vt",
            sensesEn: ["to turn off"],
          },
          {
            id: "jm-other",
            word: "読む",
            reading: "よむ",
            sensesEn: ["to read"],
          },
        ],
        tufs: [
          {
            // "turn on" MUST match ONLY jm-turn-on, NEVER jm-turn-off
            word: "つける",
            reading: "つける",
            pos: "v1",
            transitivity: "vt",
            senseHintEn: "to turn on",
            sensesVi: ["bật"],
            reviewed: false,
          },
          {
            // reviewed without explicit entryId on ambiguous 2-candidate key -> skipped
            word: "つける",
            reading: "つける",
            sensesVi: ["mơ hồ không rõ ID"],
            reviewed: true,
          },
          {
            // reviewed WITH explicit entryId -> attaches only to jm-turn-off
            entryId: "jm-turn-off",
            word: "つける",
            reading: "つける",
            sensesVi: ["tắt (đã duyệt ID)"],
            reviewed: true,
          },
        ],
        wiktionaryVi: [
          {
            // Mismatched word|reading for id jm-other -> MUST be skipped
            id: "jm-other",
            word: "書く",
            reading: "かく",
            sensesVi: [
              {
                text: "viết (lệch ID)",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
          {
            // Ambiguous 2-candidate key without id -> MUST be skipped
            word: "つける",
            reading: "つける",
            sensesVi: [
              {
                text: "gắn (mơ hồ)",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    const turnOn = report.accepted.find((e) => e.id === "jm-turn-on");
    const turnOff = report.accepted.find((e) => e.id === "jm-turn-off");
    const other = report.accepted.find((e) => e.id === "jm-other");

    expect(turnOn?.sensesVi?.map((s) => s.text)).toEqual(["bật"]);
    expect(turnOff?.sensesVi?.map((s) => s.text)).toEqual([
      "tắt (đã duyệt ID)",
    ]);
    expect(other?.sensesVi).toBeUndefined();
  });

  it("(#23 P2 & #24 P2 Round 2) rejects /api/rest_v1/page Wiktionary URL and rejects unreviewed 'swim' against 'to swim'", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-swim",
          word: "泳ぐ",
          reading: "およぐ",
          sensesEn: [
            {
              text: "to swim (in water)",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "bơi",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "swim",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "bơi lội",
              source: "wiktionary-vi",
              license: "CC-BY-SA-4.0",
              reviewed: false,
              attribution: {
                url: "https://vi.wiktionary.org/api/rest_v1/page",
                revision: "123",
                modified: false,
                shareAlike: true,
              },
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual(["bơi"]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-swim",
        word: "泳ぐ",
        lang: "vi",
        rawText: "swim",
        reason: "untranslated-english",
      },
      {
        entryId: "j-swim",
        word: "泳ぐ",
        lang: "vi",
        rawText: "bơi lội",
        reason: "missing-wiktionary-attribution",
      },
    ]);
  });

  it("(#17 P0 Round 3) blocks incompatible parent (wiktionary-vi + CC-BY-4.0) even when child sets source: 'tufs-vi'", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        wiktionaryVi: [
          {
            word: "図書館",
            reading: "としょかん",
            source: "wiktionary-vi",
            license: "CC-BY-4.0",
            sensesVi: [
              {
                text: "thư viện rửa nguồn",
                source: "tufs-vi",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "vi",
        rawText: "thư viện rửa nguồn",
        reason: "disallowed-license",
      },
    ]);
  });

  it("(#18-19 P1 Round 3) honors explicit TUFS entryId first and skips missing/mismatched entryId even when single candidate & reviewed", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
          {
            id: "jm-book",
            word: "本",
            reading: "ほん",
            sensesEn: ["book"],
          },
        ],
        tufs: [
          {
            // Missing entryId -> MUST NOT attach even though candidates.length === 1 and reviewed === true
            entryId: "jm-nonexistent",
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện sai ID"],
            examples: [{ ja: "図書館です。", vi: "Là thư viện." }],
          },
          {
            // Mismatched entryId (points to jm-book, not 図書館|としょかん) -> MUST NOT attach
            entryId: "jm-book",
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện lệch ID"],
            examples: [{ ja: "図書館です。", vi: "Là thư viện." }],
          },
        ],
      },
      [],
      new Map(),
    );

    const lib = report.accepted.find((e) => e.id === "jm-lib");
    const book = report.accepted.find((e) => e.id === "jm-book");
    expect(lib?.sensesVi).toBeUndefined();
    expect(lib?.examples).toBeUndefined();
    expect(book?.sensesVi).toBeUndefined();
    expect(book?.examples).toBeUndefined();
  });

  it("(#24 P2 Round 3) normalizes VI candidate side so unreviewed 'swim (in water)' is rejected against English 'swim'", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-swim-2",
          word: "泳ぐ",
          reading: "およぐ",
          sensesEn: [
            {
              text: "swim",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "bơi",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "swim (in water)",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual(["bơi"]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-swim-2",
        word: "泳ぐ",
        lang: "vi",
        rawText: "swim (in water)",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(#17 P0 Round 4) blocks bucket-implied parent license violation even when parent source is omitted and child sets tufs-vi", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        wiktionaryVi: [
          {
            // parent source omitted (bucket implies wiktionary-vi -> requires CC-BY-SA-4.0)
            word: "図書館",
            reading: "としょかん",
            license: "CC-BY-4.0",
            sensesVi: [
              {
                text: "thư viện rửa giấy phép",
                source: "tufs-vi",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
        tufs: [
          {
            // Verify valid TUFS parent source: "tufs-vi" + license: "CC-BY-4.0" still passes for examples
            word: "図書館",
            reading: "としょかん",
            source: "tufs-vi",
            license: "CC-BY-4.0",
            reviewed: true,
            sensesVi: ["thư viện hợp lệ"],
            examples: [
              {
                ja: "図書館で勉強します。",
                vi: "Tôi học ở thư viện.",
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "thư viện hợp lệ",
    ]);
    expect(report.accepted[0]?.examples).toHaveLength(1);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "vi",
        rawText: "thư viện rửa giấy phép",
        reason: "disallowed-license",
      },
    ]);
  });

  it("(#18-19 P1 Round 4) skips reviewed TUFS rows with explicitly empty or whitespace entryId", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            entryId: "",
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện ID rỗng"],
            examples: [{ ja: "図書館です。", vi: "Là thư viện." }],
          },
          {
            entryId: "   ",
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện ID trắng"],
            examples: [{ ja: "図書館です。", vi: "Là thư viện." }],
          },
        ],
      },
      [],
      new Map(),
    );

    const lib = report.accepted.find((e) => e.id === "jm-lib");
    expect(lib?.sensesVi).toBeUndefined();
    expect(lib?.examples).toBeUndefined();
  });

  it("(#24 P2 Round 4) rejects unreviewed VI lists of English glosses without falsely rejecting mixed/non-EN VI strings", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-paper-list",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
            {
              text: "sheet",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "paper; sheet",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "paper, sheet (thin)",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "paper / giay",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "tờ giấy",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "paper / giay",
      "tờ giấy",
    ]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-paper-list",
        word: "紙",
        lang: "vi",
        rawText: "paper; sheet",
        reason: "untranslated-english",
      },
      {
        entryId: "j-paper-list",
        word: "紙",
        lang: "vi",
        rawText: "paper, sheet (thin)",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(P0 Round 5) pins bucket provenance and preserves explicit null license without defaulting", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        wiktionaryVi: [
          {
            // (a) Omitted parent provenance + child source: "tufs-vi", license: "CC-BY-4.0" inside wiktionaryVi bucket
            word: "図書館",
            reading: "としょかん",
            sensesVi: [
              {
                text: "thư viện lệch bucket",
                source: "tufs-vi",
                license: "CC-BY-4.0",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
          {
            // (b) Explicit parent license: null must NOT default to CC-BY-SA-4.0
            word: "図書館",
            reading: "としょかん",
            license: null as unknown as string,
            sensesVi: [
              {
                text: "thư viện giấy phép null",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "vi",
        rawText: "thư viện lệch bucket",
        reason: "disallowed-bridge-or-reverse-source",
      },
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "vi",
        rawText: "thư viện giấy phép null",
        reason: "disallowed-license",
      },
    ]);
  });

  it("(P1 Round 5) blocks unknown explicit Wiktionary id fallthrough and standalone TUFS id collision", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-A",
            word: "紙",
            reading: "かみ",
            sensesEn: ["paper"],
          },
        ],
        wiktionaryVi: [
          {
            // Unknown explicit id "jm-typo" MUST NOT fall through to jm-A
            id: "jm-typo",
            word: "紙",
            reading: "かみ",
            sensesVi: [
              {
                text: "giấy sai ID",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
        tufs: [
          {
            // Standalone TUFS row reusing existing JMdict id "jm-A" MUST NOT overwrite 紙
            id: "jm-A",
            word: "図書館",
            reading: "としょかん",
            sensesVi: ["thư viện đụng ID"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.id).toBe("jm-A");
    expect(report.accepted[0]?.word).toBe("紙");
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
  });

  it("(P1 Round 5) rejects loose token-subset TUFS senseHintEn ('to give' vs 'to give up')", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-give",
            word: "あげる",
            reading: "あげる",
            pos: "v1",
            transitivity: "vt",
            sensesEn: ["to give"],
          },
        ],
        tufs: [
          {
            word: "あげる",
            reading: "あげる",
            pos: "v1",
            transitivity: "vt",
            senseHintEn: "to give up",
            sensesVi: ["từ bỏ"],
            reviewed: false,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
  });

  it("(P2 Round 5) unifies EN/VI '/' delimiter and cleanly skips non-string/null explicit IDs", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-paper",
            word: "紙",
            reading: "かみ",
            sensesEn: ["paper / sheet"],
          },
        ],
        tufs: [
          {
            // Slash-delimited EN glosses vs semicolon-delimited unreviewed VI glosses
            word: "紙",
            reading: "かみ",
            reviewed: false,
            senseHintEn: "paper",
            sensesVi: ["paper; sheet", "tờ giấy"],
          },
          {
            // Explicit null entryId must not throw and must skip row
            entryId: null as unknown as string,
            word: "紙",
            reading: "かみ",
            reviewed: true,
            sensesVi: ["bỏ qua null entryId"],
          },
        ],
        wiktionaryVi: [
          {
            // Explicit null id must not throw and must skip row
            id: null as unknown as string,
            word: "紙",
            reading: "かみ",
            sensesVi: [
              {
                text: "bỏ qua null id",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "tờ giấy",
    ]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-paper",
        word: "紙",
        lang: "vi",
        rawText: "paper; sheet",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(P1 Round 6 #1) filters JMdict EN glosses through provenance check before TUFS sense matching", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-spin",
            word: "回す",
            reading: "まわす",
            pos: "v5s",
            transitivity: "vt",
            sensesEn: [
              "to spin",
              {
                text: "to lend",
                source: "jmdict-en-bridge",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
        ],
        tufs: [
          {
            word: "回す",
            reading: "まわす",
            pos: "v5s",
            transitivity: "vt",
            senseHintEn: "to lend",
            sensesVi: ["cho vay"],
            reviewed: false,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesEn?.map((s) => s.text)).toEqual([
      "to spin",
    ]);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
  });

  it("(P1 Round 6 #2) enforces ordered sense matching and preserves differing parenthetical qualifiers", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-translate",
            word: "訳す",
            reading: "やくす",
            pos: "v5s",
            transitivity: "vt",
            sensesEn: ["to translate English into French"],
          },
          {
            id: "jm-pass",
            word: "通る",
            reading: "とおる",
            pos: "v5r",
            transitivity: "vi",
            sensesEn: ["to pass (an exam)"],
          },
        ],
        tufs: [
          {
            word: "訳す",
            reading: "やくす",
            pos: "v5s",
            transitivity: "vt",
            senseHintEn: "to translate French into English",
            sensesVi: ["dịch ngược"],
            reviewed: false,
          },
          {
            word: "通る",
            reading: "とおる",
            pos: "v5r",
            transitivity: "vi",
            senseHintEn: "to pass (an object)",
            sensesVi: ["chuyền đồ"],
            reviewed: false,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(
      report.accepted.find((e) => e.id === "jm-translate")?.sensesVi,
    ).toBeUndefined();
    expect(
      report.accepted.find((e) => e.id === "jm-pass")?.sensesVi,
    ).toBeUndefined();
  });

  it("(P1 Round 6 #3 & P2 #7) rejects duplicate flat IDs, invalid flat IDs, and TUFS null id before branches", () => {
    const flatReport = auditAndBuildDictPack(
      [
        {
          id: "dup",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "dup",
          word: "橋",
          reading: "はし",
          sensesEn: [
            {
              text: "bridge",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: null,
          word: "川",
          reading: "かわ",
          sensesEn: [
            {
              text: "river",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(flatReport.accepted.map((e) => e.word)).toEqual(["紙"]);
    expect(flatReport.rejected).toEqual([
      { id: "dup", word: "橋", reason: "duplicate-id" },
      { id: "row-2", word: "川", reason: "invalid-id" },
    ]);

    const tufsNullIdReport = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            id: null as unknown as string,
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện id null"],
          },
        ],
      },
      [],
      new Map(),
    );
    expect(tufsNullIdReport.accepted[0]?.sensesVi).toBeUndefined();
  });

  it("(P2 Round 6 #4) logs rejected example provenance in rejectedSenses", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        talpco: [
          {
            word: "図書館",
            reading: "としょかん",
            ja: "図書館に行きます。",
            vi: "Đi thư viện.",
            source: "tufs",
            license: "CC-BY-4.0",
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.examples).toBeUndefined();
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "example",
        rawText: "図書館に行きます。 | Đi thư viện.",
        reason: "disallowed-bridge-or-reverse-source",
      },
    ]);
  });

  it("(P2 Round 6 #5) pre-reserves explicit IDs before allocating standalone auto IDs", () => {
    const report = auditAndBuildDictPack(
      {
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            sensesVi: ["thư viện"],
          },
          {
            id: "tufs-1",
            word: "学校",
            reading: "がっこう",
            sensesVi: ["trường học"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual(["tufs-2", "tufs-1"]);
  });

  it("(P2 Round 6 #6) splits EN glosses outside parens so 'paper (sheet, material) / page' rejects unreviewed VI 'paper; page'", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-paren-split",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper (sheet, material) / page",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "paper; page",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "tờ giấy",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "tờ giấy",
    ]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-paren-split",
        word: "紙",
        lang: "vi",
        rawText: "paper; page",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(P1 Round 7 #1) preserves infinitive 'to ' vs noun articles so 'to saw' does not attach to 'a saw'", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-saw-noun",
            word: "鋸",
            reading: "のこぎり",
            sensesEn: [
              "a saw",
              {
                text: "to saw",
                source: "jmdict-en-bridge",
                license: "CC-BY-SA-4.0",
              },
            ],
          },
        ],
        tufs: [
          {
            word: "鋸",
            reading: "のこぎり",
            senseHintEn: "to saw",
            sensesVi: ["cưa gỗ"],
            reviewed: false,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
  });

  it("(P2 Round 7 #2) pre-reserves explicit flat IDs so ID-less row before 'row-0' both survive", () => {
    const report = auditAndBuildDictPack(
      [
        {
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "row-0",
          word: "橋",
          reading: "はし",
          sensesEn: [
            {
              text: "bridge",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual(["row-1", "row-0"]);
  });

  it("(P2 Round 7 #3 & #4) guards malformed grouped examples and audits examples before empty-senses exit", () => {
    const tufsNullEx = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện"],
            examples: [null as unknown as { ja: string; vi: string }],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(tufsNullEx.accepted).toHaveLength(1);
    expect(tufsNullEx.accepted[0]?.examples).toBeUndefined();
    expect(tufsNullEx.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "example",
        rawText: "",
        reason: "empty-sense",
      },
    ]);

    const emptySensesWithBadEx = auditAndBuildDictPack(
      [
        {
          id: "flat-empty",
          word: "本",
          reading: "ほん",
          sensesVi: [],
          sensesEn: [],
          examples: [
            {
              ja: "本を読む。",
              vi: "Đọc sách.",
              source: "tatoeba",
              license: "CC-BY-4.0",
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(emptySensesWithBadEx.rejected).toEqual([
      { id: "flat-empty", word: "本", reason: "empty-senses" },
    ]);
    expect(emptySensesWithBadEx.rejectedSenses).toEqual([
      {
        entryId: "flat-empty",
        word: "本",
        lang: "example",
        rawText: "本を読む。 | Đọc sách.",
        reason: "disallowed-bridge-or-reverse-source",
      },
    ]);
  });

  it("(P2 Round 7 #5) strips nested balanced parentheses when checking unreviewed VI against EN glosses", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "j-nested-paren",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper (thin (writing material)) / page",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
          sensesVi: [
            {
              text: "paper; page",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
            {
              text: "tờ giấy",
              source: "tufs-vi",
              license: "CC-BY-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "tờ giấy",
    ]);
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "j-nested-paren",
        word: "紙",
        lang: "vi",
        rawText: "paper; page",
        reason: "untranslated-english",
      },
    ]);
  });

  it("(P2 Round 8 #1) preserves positional flat IDs ([custom, <idless>] -> row-1) while avoiding collision ([<idless>, row-0] -> row-1, row-0)", () => {
    const positionalReport = auditAndBuildDictPack(
      [
        {
          id: "custom",
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          word: "橋",
          reading: "はし",
          sensesEn: [
            {
              text: "bridge",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );
    expect(positionalReport.accepted.map((e) => e.id)).toEqual([
      "custom",
      "row-1",
    ]);

    const collisionReport = auditAndBuildDictPack(
      [
        {
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "row-0",
          word: "橋",
          reading: "はし",
          sensesEn: [
            {
              text: "bridge",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );
    expect(collisionReport.accepted.map((e) => e.id)).toEqual([
      "row-1",
      "row-0",
    ]);
  });

  it("(P2 Round 8 #2) guards malformed grouped bucket rows and records them in report.rejected as invalid-record", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          null as unknown as {
            word: string;
            reading: string;
            sensesVi: string[];
          },
        ],
        talpco: [
          null as unknown as { word: string; ja: string; vi: string },
          {
            word: "図書館",
            reading: 123 as unknown as string,
            ja: "図書館です。",
            vi: "Là thư viện.",
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual(["jm-lib"]);
    expect(report.rejected).toEqual([
      { id: "tufs-row-0", word: "", reason: "invalid-record" },
      { id: "talpco-row-0", word: "", reason: "invalid-record" },
      { id: "talpco-row-1", word: "図書館", reason: "invalid-record" },
    ]);
  });

  it("(P2 Round 9 #1) reserves unaffected positional row-i IDs so [<idless>, <idless>, row-0] produces [row-2, row-1, row-0]", () => {
    const report = auditAndBuildDictPack(
      [
        {
          word: "紙",
          reading: "かみ",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          word: "橋",
          reading: "はし",
          sensesEn: [
            {
              text: "bridge",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "row-0",
          word: "川",
          reading: "かわ",
          sensesEn: [
            {
              text: "river",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual([
      "row-2",
      "row-1",
      "row-0",
    ]);
  });

  it("(P2 Round 9 #2) guards malformed grouped sub-fields (examples: {}, senseHintEn: 42, tags: 1, id: 7) without throwing", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: 7 as unknown as string,
            word: "川",
            reading: "かわ",
            sensesEn: ["river"],
          },
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            tags: 1 as unknown as string[],
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            senseHintEn: 42 as unknown as string,
            sensesVi: ["thư viện"],
            examples: {} as unknown as Array<{ ja: string; vi: string }>,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.rejected).toEqual([
      { id: "7", word: "川", reason: "invalid-record" },
    ]);
    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.id).toBe("jm-lib");
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual([
      "thư viện",
    ]);
    expect(report.accepted[0]?.examples).toBeUndefined();
    expect(report.rejectedSenses).toEqual([
      {
        entryId: "jm-lib",
        word: "図書館",
        lang: "example",
        rawText: "",
        reason: "empty-sense",
      },
    ]);
  });

  it("(P2 Round 10 #1) rejects non-array TUFS examples object outright even when it looks like an example", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            word: "図書館",
            reading: "としょかん",
            pos: "n",
            reviewed: true,
            sensesVi: ["thư viện"],
            examples: {
              ja: "図書館に行く。",
              vi: "Tôi đến thư viện.",
            } as unknown as Array<{ ja: string; vi: string }>,
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.examples).toBeUndefined();
    expect(report.rejectedSenses.length).toBeGreaterThan(0);
    expect(report.rejectedSenses[0]?.lang).toBe("example");
  });

  it("(P2 Round 10 #2) safely stringifies malformed JMdict id ({ toString: 7 }) without throwing", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: { toString: 7 } as unknown as string,
            word: "川",
            reading: "かわ",
            sensesEn: ["river"],
          },
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.rejected).toEqual([
      { id: "grouped-jmdict-0", word: "川", reason: "invalid-record" },
    ]);
    expect(report.accepted.map((e) => e.id)).toEqual(["jm-lib"]);
  });

  it("(P2 Round 10 #3) guards non-array grouped buckets (tufs: {}) and records invalid-bucket without throwing", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: {} as unknown as Array<{
          word: string;
          reading: string;
          sensesVi: string[];
        }>,
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual(["jm-lib"]);
    expect(report.rejected).toEqual([
      { id: "grouped-tufs", word: "", reason: "invalid-bucket" },
    ]);
  });

  it("(P2 Round 11 #1) preserves invalid-bucket diagnostics in buildDictPackFromFile when all supplied buckets are malformed", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-bad-bucket-"));
    try {
      const sourcePath = join(tmpRoot, "sources.json");
      writeFileSync(sourcePath, JSON.stringify({ tufs: {} }));
      const { report } = buildDictPackFromFile(tmpRoot, sourcePath, {
        auditOnly: true,
      });
      expect(report.accepted).toHaveLength(0);
      expect(report.rejected).toEqual([
        { id: "grouped-tufs", word: "", reason: "invalid-bucket" },
      ]);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("(P2 Round 11 #2) logs malformed TUFS and Wiktionary IDs ({ toString: 7 }, null, '') into report.rejected without throwing", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            id: { toString: 7 } as unknown as string,
            word: "図書館",
            reading: "としょかん",
            sensesVi: ["thư viện"],
          },
          {
            entryId: "",
            word: "図書館",
            reading: "としょかん",
            sensesVi: ["thư viện rỗng"],
          },
        ],
        wiktionaryVi: [
          {
            id: { toString: 7 } as unknown as string,
            word: "図書館",
            reading: "としょかん",
            sensesVi: [
              {
                text: "thư viện wikt",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.id)).toEqual(["jm-lib"]);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.rejected).toEqual([
      { id: "grouped-tufs-0", word: "図書館", reason: "invalid-record" },
      { id: "grouped-tufs-1", word: "図書館", reason: "invalid-record" },
      {
        id: "grouped-wiktionaryVi-0",
        word: "図書館",
        reason: "invalid-record",
      },
    ]);
  });

  it("(P2 Round 12 #4) throws in normal buildDictPackFromFile and refuses to write empty pack when all grouped buckets are malformed", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-bad-bucket-build-"));
    try {
      const sourcePath = join(tmpRoot, "sources.json");
      writeFileSync(sourcePath, JSON.stringify({ tufs: {} }));
      expect(() => buildDictPackFromFile(tmpRoot, sourcePath)).toThrow(
        /malformed/i,
      );
      expect(
        existsSync(
          join(tmpRoot, "infra/extensions-dist/dict-javi-core.json.gz"),
        ),
      ).toBe(false);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("(P2 Round 12 #5) records duplicate grouped JMdict IDs in report.rejected", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "same",
            word: "紙",
            reading: "かみ",
            sensesEn: ["paper"],
          },
          {
            id: "same",
            word: "橋",
            reading: "はし",
            sensesEn: ["bridge"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.word)).toEqual(["紙"]);
    expect(report.rejected).toEqual([
      { id: "same", word: "橋", reason: "duplicate-id" },
    ]);
  });

  it("(P2 Round 12 #6) rejects unsafe explicit IDs ('<a>') up front in TUFS and Wiktionary before gloss merge", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: ["library"],
          },
        ],
        tufs: [
          {
            id: "<a>",
            word: "図書館",
            reading: "としょかん",
            reviewed: true,
            sensesVi: ["thư viện không an toàn"],
          },
        ],
        wiktionaryVi: [
          {
            id: "<b>",
            word: "図書館",
            reading: "としょかん",
            sensesVi: [
              {
                text: "thư viện wikt không an toàn",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.sensesVi).toBeUndefined();
    expect(report.rejected).toEqual([
      { id: "<a>", word: "図書館", reason: "unsafe-content" },
      { id: "<b>", word: "図書館", reason: "unsafe-content" },
    ]);
  });

  it("(P2 Round 13 #1) records duplicate Wiktionary IDs for different words in report.rejected", () => {
    const report = auditAndBuildDictPack(
      {
        wiktionaryVi: [
          {
            id: "same",
            word: "紙",
            reading: "かみ",
            sensesVi: [
              {
                text: "giấy",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
          {
            id: "same",
            word: "橋",
            reading: "はし",
            sensesVi: [
              {
                text: "cây cầu",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.accepted.map((e) => e.word)).toEqual(["紙"]);
    expect(report.rejected).toEqual([
      { id: "same", word: "橋", reason: "duplicate-id" },
    ]);
  });

  it("(P2 Round 13 #2) rejects unsafe JMdict IDs before register() so valid TUFS rows survive intact", () => {
    const report = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "<invalid>",
            word: "紙",
            reading: "かみ",
            sensesEn: ["paper"],
          },
        ],
        tufs: [
          {
            id: "tufs-valid",
            word: "紙",
            reading: "かみ",
            reviewed: true,
            sensesVi: ["giấy"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(report.rejected).toEqual([
      { id: "<invalid>", word: "紙", reason: "unsafe-content" },
    ]);
    expect(report.accepted).toHaveLength(1);
    expect(report.accepted[0]?.id).toBe("tufs-valid");
    expect(report.accepted[0]?.sensesVi?.map((s) => s.text)).toEqual(["giấy"]);
  });

  it("(P2 Round 14 #4) prevents blank-word JMdict/TUFS rows and unsafe flat rows from squatting on valid IDs", () => {
    const blankJmdictReport = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "shared",
            word: "   ",
            reading: "よみ",
            sensesEn: ["x"],
          },
        ],
        tufs: [
          {
            id: "shared",
            word: "食べる",
            reading: "たべる",
            sensesVi: ["ăn"],
          },
        ],
      },
      [],
      new Map(),
    );
    expect(blankJmdictReport.rejected).toEqual([
      { id: "shared", word: "", reason: "missing-word-or-reading" },
    ]);
    expect(blankJmdictReport.accepted).toHaveLength(1);
    expect(blankJmdictReport.accepted[0]?.id).toBe("shared");
    expect(blankJmdictReport.accepted[0]?.word).toBe("食べる");

    const blankTufsReport = auditAndBuildDictPack(
      {
        tufs: [
          {
            id: "shared-tw",
            word: "   ",
            reading: "よみ",
            sensesVi: ["x"],
          },
        ],
        wiktionaryVi: [
          {
            id: "shared-tw",
            word: "食べる",
            reading: "たべる",
            sensesVi: [
              {
                text: "ăn",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      },
      [],
      new Map(),
    );
    expect(blankTufsReport.rejected).toEqual([
      { id: "shared-tw", word: "", reason: "missing-word-or-reading" },
    ]);
    expect(blankTufsReport.accepted).toHaveLength(1);
    expect(blankTufsReport.accepted[0]?.id).toBe("shared-tw");
    expect(blankTufsReport.accepted[0]?.word).toBe("食べる");

    const unsafeFlatReport = auditAndBuildDictPack(
      [
        {
          id: "shared-flat",
          word: "<script>",
          reading: "あ",
          sensesEn: [
            {
              text: "bad",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "shared-flat",
          word: "食べる",
          reading: "たべる",
          sensesEn: [
            {
              text: "to eat",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );
    expect(unsafeFlatReport.rejected).toEqual([
      { id: "shared-flat", word: "<script>", reason: "unsafe-content" },
    ]);
    expect(unsafeFlatReport.accepted).toHaveLength(1);
    expect(unsafeFlatReport.accepted[0]?.id).toBe("shared-flat");
    expect(unsafeFlatReport.accepted[0]?.word).toBe("食べる");
  });

  it("(P2 Round 15 #1) prevents disallowed-license flat row and empty-senses JMdict row from squatting on valid IDs", () => {
    const flatReport = auditAndBuildDictPack(
      [
        {
          id: "shared-lic",
          word: "紙",
          reading: "かみ",
          source: "jmdict-en",
          license: "CC-BY-NC-4.0",
          sensesEn: [
            {
              text: "paper",
              source: "jmdict-en",
              license: "CC-BY-NC-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "shared-lic",
          word: "食べる",
          reading: "たべる",
          sensesEn: [
            {
              text: "to eat",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      new Map(),
    );

    expect(flatReport.rejected).toEqual([
      { id: "shared-lic", word: "紙", reason: "disallowed-license" },
    ]);
    expect(flatReport.accepted).toHaveLength(1);
    expect(flatReport.accepted[0]?.id).toBe("shared-lic");
    expect(flatReport.accepted[0]?.word).toBe("食べる");

    const emptyJmdictReport = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "shared-empty",
            word: "紙",
            reading: "かみ",
            sensesEn: [],
          },
        ],
        tufs: [
          {
            id: "shared-empty",
            word: "食べる",
            reading: "たべる",
            sensesVi: ["ăn"],
          },
        ],
      },
      [],
      new Map(),
    );

    expect(emptyJmdictReport.rejected).toEqual([
      { id: "shared-empty", word: "紙", reason: "empty-senses" },
    ]);
    expect(emptyJmdictReport.accepted).toHaveLength(1);
    expect(emptyJmdictReport.accepted[0]?.id).toBe("shared-empty");
    expect(emptyJmdictReport.accepted[0]?.word).toBe("食べる");
  });
});

describe("Task 7: PitchEntry reader and word|reading pitch lookup", () => {
  it("reads both new PitchEntry format and legacy number[] from pitch file and distinguishes 開く|あく vs 開く|ひらく", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-pitch-"));
    try {
      const pitchPath = join(tmpRoot, "pitch.json");
      writeFileSync(
        pitchPath,
        JSON.stringify({
          "開く|あく": {
            downsteps: [0],
            source: "kanjium",
            matchType: "exact",
          },
          "開く|ヒラク": {
            downsteps: [2],
            source: "unidic",
            matchType: "exact",
          },
          "図書館|としょかん": [2],
          "橋|はし": {
            downsteps: [-1],
            source: "kanjium",
            matchType: "exact",
          },
          "雨|あめ": {
            downsteps: [1],
            source: "unknown-source",
            matchType: "exact",
          },
          "見ます|みます": {
            downsteps: [1],
            source: "kanjium",
            matchType: "dictionary-form",
            dictWord: "見る",
            dictReading: "みる",
          },
          橋: [0],
        }),
      );

      const sourcePath = join(tmpRoot, "source.json");
      writeFileSync(
        sourcePath,
        JSON.stringify([
          {
            id: "aku",
            word: "開く",
            reading: "あく",
            sensesEn: [
              {
                text: "to open (intransitive)",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "hiraku",
            word: "開く",
            reading: "ひらく",
            sensesEn: [
              {
                text: "to open (transitive)",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "lib",
            word: "図書館",
            reading: "としょかん",
            sensesEn: [
              {
                text: "library",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "hashi",
            word: "橋",
            reading: "はし",
            sensesEn: [
              {
                text: "bridge",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "ame",
            word: "雨",
            reading: "あめ",
            sensesEn: [
              {
                text: "rain",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
          {
            id: "mimasu",
            word: "見ます",
            reading: "みます",
            sensesEn: [
              {
                text: "to see (polite)",
                source: "jmdict-en",
                license: "CC-BY-SA-4.0",
                reviewed: false,
              },
            ],
          },
        ]),
      );

      const { report, outPath } = buildDictPackFromFile(tmpRoot, sourcePath, {
        kanjiumPath: pitchPath,
      });

      expect(report.accepted.find((e) => e.id === "aku")?.pitch).toEqual([0]);
      expect(report.accepted.find((e) => e.id === "hiraku")?.pitch).toEqual([
        2,
      ]);
      expect(report.accepted.find((e) => e.id === "lib")?.pitch).toEqual([2]);
      expect(
        report.accepted.find((e) => e.id === "hashi")?.pitch,
      ).toBeUndefined();
      expect(
        report.accepted.find((e) => e.id === "ame")?.pitch,
      ).toBeUndefined();
      // F-05: dictionary-form PitchEntry must NOT be flattened into DictEntry.pitch
      expect(
        report.accepted.find((e) => e.id === "mimasu")?.pitch,
      ).toBeUndefined();

      const rawPack = JSON.parse(
        gunzipSync(readFileSync(outPath as string)).toString("utf8"),
      );
      expect(validateDictPack(rawPack).ok).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("distinguishes 開く|あく and 開く|ひらく via normalized word|reading key in auditAndBuildDictPack", () => {
    const pitchMap = new Map<string, number[]>([
      ["開く|アク", [0]],
      ["開く|ひらく", [2]],
    ]);

    const report = auditAndBuildDictPack(
      [
        {
          id: "aku",
          word: "開く",
          reading: "あく",
          sensesEn: [
            {
              text: "to open",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
        {
          id: "hiraku",
          word: "開く",
          reading: "ひらく",
          sensesEn: [
            {
              text: "to open",
              source: "jmdict-en",
              license: "CC-BY-SA-4.0",
              reviewed: false,
            },
          ],
        },
      ],
      [],
      pitchMap,
    );

    expect(report.accepted.find((e) => e.id === "aku")?.pitch).toEqual([0]);
    expect(report.accepted.find((e) => e.id === "hiraku")?.pitch).toEqual([2]);
  });
});

describe("Task 11: Hán Việt reviewed-only, ateji/gikun, and okurigana guards", () => {
  const enSense = [
    {
      text: "example",
      source: "jmdict-en",
      license: "CC-BY-SA-4.0",
      reviewed: false,
    },
  ];

  it("omits unreviewed hanViet, ateji/gikun, and okurigana while accepting reviewed single-kanji and jukugo", () => {
    const report = auditAndBuildDictPack(
      [
        {
          id: "unreviewed-missing-status",
          word: "新聞",
          reading: "しんぶん",
          hanViet: "TÂN VĂN",
          sensesEn: enSense,
        },
        {
          id: "unreviewed-legacy",
          word: "学校",
          reading: "がっこう",
          hanViet: "HỌC HIỆU",
          hanVietStatus: "legacy-unverified",
          sensesEn: enSense,
        },
        {
          id: "ateji-tag",
          word: "寿司",
          reading: "すし",
          tags: ["Ateji"],
          hanViet: "THỌ TI",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "gikun-tag",
          word: "大人",
          reading: "おとな",
          tags: ["gikun"],
          hanViet: "ĐẠI NHÂN",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "ateji-pos",
          word: "珈琲",
          reading: "こーひー",
          pos: "n, ateji",
          hanViet: "GIA PHI",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "gikun-pos",
          word: "今日",
          reading: "きょう",
          pos: "Gikun",
          hanViet: "KIM NHẬT",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "okurigana-taberu",
          word: "食べる",
          reading: "たべる",
          hanViet: "THỰC",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "okurigana-miru",
          word: "見る",
          reading: "みる",
          hanViet: "KIẾN",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "untrusted-self-declared",
          word: "病院",
          reading: "びょういん",
          source: "curriculum-vi",
          license: "CC-BY-4.0",
          hanViet: "BỆNH VIỆN",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "ok-single-kanji",
          word: "見",
          reading: "けん",
          hanViet: "SPOOFED",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "ok-jukugo",
          word: "図書館",
          reading: "としょかん",
          sensesEn: enSense,
        },
      ],
      [
        {
          id: "n4-hv-1",
          word: "見",
          reading: "けん",
          hanViet: "KIẾN",
          meaning: "nhìn",
          lesson: 26,
          section: "từ chính",
        },
        {
          id: "n4-hv-2",
          word: "図書館",
          reading: "としょかん",
          hanViet: "ĐỒ THƯ QUÁN",
          meaning: "thư viện",
          lesson: 26,
          section: "từ chính",
        },
      ],
      new Map(),
    );

    const byId = new Map(report.accepted.map((e) => [e.id, e]));
    for (const omittedId of [
      "unreviewed-missing-status",
      "unreviewed-legacy",
      "untrusted-self-declared",
      "ateji-tag",
      "gikun-tag",
      "ateji-pos",
      "gikun-pos",
      "okurigana-taberu",
      "okurigana-miru",
    ]) {
      expect(byId.get(omittedId)?.hanViet, omittedId).toBeUndefined();
      expect(byId.get(omittedId)?.hanVietStatus, omittedId).toBeUndefined();
    }

    expect(byId.get("ok-single-kanji")?.hanViet).toBe("KIẾN");
    expect(byId.get("ok-single-kanji")?.hanVietStatus).toBe("reviewed");
    expect(byId.get("ok-jukugo")?.hanViet).toBe("ĐỒ THƯ QUÁN");
    expect(byId.get("ok-jukugo")?.hanVietStatus).toBe("reviewed");
  });

  it("F-04: wires --reviewed-hanviet CLI flag for build/audit, prefers reviewedHanVietMap over external hanViet, and blocks KanjiDictVN variants", () => {
    expect(
      parseDictPackCliArgs(
        ["build", "custom.json", "--reviewed-hanviet=hv.json"],
        "default.json",
      ),
    ).toEqual({
      mode: "build",
      sourcePath: "custom.json",
      reviewedHanVietPath: "hv.json",
    });
    expect(
      parseDictPackCliArgs(
        ["audit", "--reviewed-hanviet=hv-audit.json"],
        "default.json",
      ),
    ).toEqual({
      mode: "audit",
      sourcePath: "default.json",
      reviewedHanVietPath: "hv-audit.json",
    });
    expect(() =>
      parseDictPackCliArgs(["build", "--reviewed-hanviet="], "default.json"),
    ).toThrow(/--reviewed-hanviet/);

    // reviewedHanVietMap wins over untrusted external self-declared hanViet
    const mapPrecedence = auditAndBuildDictPack(
      [
        {
          id: "ext-override",
          word: "見",
          reading: "けん",
          hanViet: "GIẢ MẠO",
          hanVietStatus: "reviewed",
          sensesEn: enSense,
        },
        {
          id: "kanjidictvn-variant-source",
          word: "山",
          reading: "やま",
          source: "trungnt2910/KanjiDictVN",
          license: "CC-BY-SA-4.0",
          sensesEn: enSense,
        },
      ],
      [],
      new Map(),
      {
        reviewedHanVietMap: new Map([
          [
            "見",
            {
              kanji: "見",
              hanViet: "KIẾN",
              status: "reviewed",
              reviewedBy: "editor",
              reviewedAt: "2026-12-09",
              sourceBasis: ["curriculum"],
            },
          ],
        ]),
      },
    );
    expect(mapPrecedence.accepted[0]?.hanViet).toBe("KIẾN");
    expect(mapPrecedence.accepted[0]?.hanVietStatus).toBe("reviewed");
    expect(mapPrecedence.rejected).toEqual([
      {
        id: "kanjidictvn-variant-source",
        word: "山",
        reason: "disallowed-bridge-or-reverse-source",
      },
    ]);

    // hanVietSource referencing KanjiDictVN variant fails fast (flat & grouped TUFS/Wiktionary)
    expect(() =>
      auditAndBuildDictPack(
        [
          {
            id: "hv-src-bad",
            word: "見",
            reading: "けん",
            hanVietSource: "trungnt2910/KanjiDictVN",
            sensesEn: enSense,
          },
        ],
        [],
        new Map(),
      ),
    ).toThrow(/KanjiDictVN/i);

    expect(() =>
      auditAndBuildDictPack(
        {
          jmdict: [
            {
              id: "jm-1",
              word: "図書館",
              reading: "としょかん",
              sensesEn: ["library"],
            },
          ],
          tufs: [
            {
              word: "図書館",
              reading: "としょかん",
              sensesVi: ["thư viện"],
              reviewed: true,
              hanVietSource: "KanjiDictVN",
            },
          ],
        },
        [],
        new Map(),
      ),
    ).toThrow(/KanjiDictVN/i);

    expect(() =>
      mergeCleanDictSources({
        wiktionaryVi: [
          {
            word: "図書館",
            reading: "としょかん",
            hanVietSource: "trungnt2910/KanjiDictVN",
            sensesVi: [
              {
                text: "thư viện",
                attribution: VALID_WIKTIONARY_ATTR,
              },
            ],
          },
        ],
      }),
    ).toThrow(/KanjiDictVN/i);
  });

  it("preserves tags through mergeCleanDictSources and supports reviewedHanVietMap / reviewedHanVietPath with KanjiDictVN fail-fast", () => {
    const mergedReport = auditAndBuildDictPack(
      {
        jmdict: [
          {
            id: "jm-ateji",
            word: "寿司",
            reading: "すし",
            tags: ["ateji"],
            hanViet: "THỌ TI",
            hanVietStatus: "reviewed",
            sensesEn: ["sushi"],
          },
          {
            id: "jm-kanji",
            word: "見",
            reading: "けん",
            sensesEn: ["view"],
          },
          {
            id: "jm-okuri",
            word: "食べる",
            reading: "たべる",
            sensesEn: ["to eat"],
          },
        ],
      },
      [],
      new Map(),
      {
        reviewedHanVietMap: new Map([
          [
            "見",
            {
              kanji: "見",
              hanViet: "KIẾN",
              status: "reviewed",
              reviewedBy: "reviewer-1",
              reviewedAt: "2026-12-09",
              sourceBasis: ["curriculum"],
            },
          ],
          [
            "食べる",
            {
              kanji: "食べる",
              hanViet: "THỰC",
              status: "reviewed",
              reviewedBy: "reviewer-1",
              reviewedAt: "2026-12-09",
              sourceBasis: ["curriculum"],
            },
          ],
        ]),
      },
    );

    const byId = new Map(mergedReport.accepted.map((e) => [e.id, e]));
    expect(byId.get("jm-ateji")?.hanViet).toBeUndefined();
    expect(byId.get("jm-okuri")?.hanViet).toBeUndefined();
    expect(byId.get("jm-kanji")?.hanViet).toBe("KIẾN");
    expect(byId.get("jm-kanji")?.hanVietStatus).toBe("reviewed");

    // Fail-fast on KanjiDictVN in reviewedHanVietMap
    expect(() =>
      auditAndBuildDictPack([], [], new Map(), {
        reviewedHanVietMap: new Map([
          [
            "見",
            {
              kanji: "見",
              hanViet: "KIẾN",
              status: "reviewed",
              reviewedBy: "KanjiDictVN",
              reviewedAt: "2026-12-09",
              sourceBasis: ["curriculum"],
            },
          ],
        ]),
      }),
    ).toThrow(/KanjiDictVN/i);

    // File-based loading via buildDictPackFromFile + reviewedHanVietPath
    const tmpRoot = mkdtempSync(join(tmpdir(), "dict-pack-hv-"));
    try {
      const sourcePath = join(tmpRoot, "source.json");
      writeFileSync(
        sourcePath,
        JSON.stringify([
          {
            id: "hv-1",
            word: "図書館",
            reading: "としょかん",
            sensesEn: enSense,
          },
        ]),
      );

      const reviewedPath = join(tmpRoot, "reviewed-hanviet.json");
      writeFileSync(
        reviewedPath,
        JSON.stringify([
          {
            kanji: "図書館",
            hanViet: "ĐỒ THƯ QUÁN",
            status: "reviewed",
            reviewedBy: "editor",
            reviewedAt: "2026-12-09",
            sourceBasis: ["curriculum"],
          },
        ]),
      );

      const { report, outPath } = buildDictPackFromFile(tmpRoot, sourcePath, {
        reviewedHanVietPath: reviewedPath,
      });
      expect(report.accepted[0]?.hanViet).toBe("ĐỒ THƯ QUÁN");
      expect(report.accepted[0]?.hanVietStatus).toBe("reviewed");
      const rawPack = JSON.parse(
        gunzipSync(readFileSync(outPath as string)).toString("utf8"),
      );
      expect(validateDictPack(rawPack).ok).toBe(true);

      const badReviewedPath = join(tmpRoot, "bad-reviewed-hanviet.json");
      writeFileSync(
        badReviewedPath,
        JSON.stringify([
          {
            kanji: "見",
            hanViet: "KIẾN",
            status: "reviewed",
            reviewedBy: "editor",
            reviewedAt: "2026-12-09",
            sourceBasis: ["KanjiDictVN"],
          },
        ]),
      );
      expect(() =>
        buildDictPackFromFile(tmpRoot, sourcePath, {
          reviewedHanVietPath: badReviewedPath,
        }),
      ).toThrow(/KanjiDictVN/i);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
