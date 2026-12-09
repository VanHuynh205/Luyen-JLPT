import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { verifyExtensionsIndex, writeExtensionsIndex } from "./extensions";
import {
  NOTICE_TOKENIZER_BSD3_TEXT,
  TOKENIZER_PAYLOAD_FORMAT_V2,
  buildTokenizerPackFromPinnedArchives,
  buildTokenizerPackManifest,
  serializeTokenizerDictPayload,
  validateTokenizerDictPayload,
} from "./tokenizer-pack";
import {
  type CompoundSupplementEntry,
  NAIST_JDIC_ARCHIVE_NAME,
  PINNED_TOKENIZER_ARCHIVES,
  UNIDIC_COL_ATYPE,
  UNIDIC_COL_KANA,
  UNIDIC_COL_LEMMA,
  UNIDIC_COL_POS1,
  UNIDIC_COL_SURFACE,
  UNIDIC_CWJ_ARCHIVE_NAME,
  assertPinnedFileSha256,
  ingestPinnedTokenizerArchives,
  mergeTokenizerEntries,
  parseNaistJdicCompoundsCsv,
  parseUniDicCsv,
} from "./tokenizer-unidic";

const tempDirs: string[] = [];

const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "__fixtures__",
);

const VALID_SHA256 =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "luyen-tokenizer-pack-"));
  tempDirs.push(dir);
  return dir;
}

function makeValidPayloadBytes(): Uint8Array {
  return serializeTokenizerDictPayload({
    dictionaryName: "unidic-cwj-2.1.2+naist-jdic-0.6.3b",
    sourcePinnedSha256: VALID_SHA256,
    license: "BSD-3-Clause",
    noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    entries: [
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
        pitch: [2],
      },
    ],
  });
}

/** Build a real in-memory single-entry ZIP archive (stored or deflate). */
function buildTestZip(
  memberPath: string,
  payload: Uint8Array,
  compress = true,
): Uint8Array {
  const nameBytes = new TextEncoder().encode(memberPath);
  const method = compress ? 8 : 0;
  const body = compress ? new Uint8Array(deflateRawSync(payload)) : payload;

  const lfh = Buffer.alloc(30 + nameBytes.byteLength);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(body.byteLength, 18);
  lfh.writeUInt32LE(payload.byteLength, 22);
  lfh.writeUInt16LE(nameBytes.byteLength, 26);
  lfh.set(nameBytes, 30);

  const cdOffset = lfh.byteLength + body.byteLength;
  const cd = Buffer.alloc(46 + nameBytes.byteLength);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(body.byteLength, 20);
  cd.writeUInt32LE(payload.byteLength, 24);
  cd.writeUInt16LE(nameBytes.byteLength, 28);
  cd.writeUInt32LE(0, 42);
  cd.set(nameBytes, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.byteLength, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return new Uint8Array(Buffer.concat([lfh, body, cd, eocd]));
}

/** Build a real in-memory single-entry ustar .tar.gz archive. */
function buildTestTarGz(memberPath: string, payload: Uint8Array): Uint8Array {
  const header = Buffer.alloc(512, 0);
  header.write(memberPath, 0, Math.min(memberPath.length, 100), "ascii");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(
    `${payload.byteLength.toString(8).padStart(11, "0")}\0`,
    124,
    12,
    "ascii",
  );
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // '0' regular file
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i] ?? 0;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");

  const padLen = (512 - (payload.byteLength % 512)) % 512;
  const tar = Buffer.concat([
    header,
    payload,
    Buffer.alloc(padLen, 0),
    Buffer.alloc(1024, 0),
  ]);
  return new Uint8Array(gzipSync(tar));
}

/** Build a real-format 30-column UniDic CWJ 2.1.2 kana-accent CSV row. */
function makeUniDicRow(params: {
  surface: string;
  pos1?: string;
  lemma: string;
  pron: string;
  kana: string;
  aType?: string;
}): string {
  const cols = new Array<string>(30).fill("*");
  cols[0] = params.surface;
  cols[1] = "5145";
  cols[2] = "5145";
  cols[3] = "4200";
  cols[4] = params.pos1 ?? "名詞";
  cols[5] = "普通名詞";
  cols[6] = "一般";
  cols[7] = "*";
  cols[10] = params.kana;
  cols[11] = params.lemma;
  cols[12] = params.surface;
  // Column 13 (f[9]) is pron — MUST NEVER be used for furigana/readingKatakana
  cols[13] = params.pron;
  cols[14] = params.surface;
  cols[15] = params.pron;
  cols[21] = params.kana; // f[17]: kana
  cols[22] = params.kana;
  cols[27] = params.aType ?? "*"; // f[23]: aType
  return cols
    .map((c) =>
      c.includes(",") || c.includes('"') ? `"${c.replace(/"/g, '""')}"` : c,
    )
    .join(",");
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("tokenizer-pack (SEC-E12-01 / BSD-3-Clause v2)", () => {
  it("NOTICE_TOKENIZER_BSD3_TEXT and default descriptionVi have 0 IPADIC mentions and cite UniDic Consortium + BSD-3-Clause", () => {
    expect(NOTICE_TOKENIZER_BSD3_TEXT).not.toMatch(/ipadic/i);
    expect(NOTICE_TOKENIZER_BSD3_TEXT).toContain("UniDic Consortium");
    expect(NOTICE_TOKENIZER_BSD3_TEXT).toContain("BSD-3-Clause");
    expect(NOTICE_TOKENIZER_BSD3_TEXT).toContain("NAIST-jdic");

    const entry = buildTokenizerPackManifest({
      version: "2.0.0",
      url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
      bytes: makeValidPayloadBytes(),
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    });
    expect(entry.descriptionVi).not.toMatch(/ipadic/i);
    expect(entry.descriptionVi).toContain("BSD-3-Clause");
  });

  it("builds a valid tokenizer-wasm ExtensionPackEntry for json and json-gzip payloads and computes raw SHA-256", () => {
    const jsonBytes = makeValidPayloadBytes();
    const expectedJsonSha256 = createHash("sha256")
      .update(jsonBytes)
      .digest("hex");

    const entry = buildTokenizerPackManifest({
      version: "2.0.0",
      url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
      bytes: jsonBytes,
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    });

    expect(entry.id).toBe("tokenizer-wasm");
    expect(entry.license).toBe("BSD-3-Clause");
    expect(entry.sha256).toBe(expectedJsonSha256);
    expect(entry.sizeBytes).toBe(jsonBytes.byteLength);
    expect(entry.uncompressedSizeBytes).toBe(jsonBytes.byteLength);

    const gzBytes = new Uint8Array(gzipSync(jsonBytes));
    const gzEntry = buildTokenizerPackManifest({
      version: "2.0.0",
      url: "/packs/extensions/tokenizer-wasm-2.0.0.json.gz",
      bytes: gzBytes,
      format: "json-gzip",
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    });
    expect(gzEntry.sha256).toBe(
      createHash("sha256").update(gzBytes).digest("hex"),
    );
    expect(gzEntry.sizeBytes).toBe(gzBytes.byteLength);
    expect(gzEntry.uncompressedSizeBytes).toBe(jsonBytes.byteLength);

    const root = makeTempRoot();
    const outDir = join(root, "frontend/public/packs");
    writeExtensionsIndex(outDir, {
      version: "2.0.0",
      updatedAt: "2026-12-08T00:00:00Z",
      packs: [gzEntry],
    });
    expect(verifyExtensionsIndex(root)).toEqual([]);
  });

  it("rejects arbitrary non-payload bytes, invalid payloads, unsupported format, and mismatched uncompressedSizeBytes", () => {
    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
        bytes: new TextEncoder().encode("abc"),
        license: "BSD-3-Clause",
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      }),
    ).toThrow();

    const validBytes = makeValidPayloadBytes();
    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.tar",
        bytes: validBytes,
        format: "tar-opus",
        license: "BSD-3-Clause",
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      }),
    ).toThrow(/json.*json-gzip/i);

    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
        bytes: validBytes,
        uncompressedSizeBytes: 1,
        license: "BSD-3-Clause",
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      }),
    ).toThrow(/uncompressedSizeBytes mismatch/i);

    const badPayload = new TextEncoder().encode(
      JSON.stringify({
        format: TOKENIZER_PAYLOAD_FORMAT_V2,
        license: "BSD-3-Clause",
        dictionaryName: "unidic-cwj-2.1.2",
        sourcePinnedSha256: VALID_SHA256,
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
        entries: [
          {
            surface: "図書館",
            readingKatakana: "トショカン",
            baseForm: "図書館",
            pos: "名詞",
            jlpt: "n5",
          },
        ],
      }),
    );
    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
        bytes: badPayload,
        license: "BSD-3-Clause",
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      }),
    ).toThrow(/jlpt/i);
  });

  it("rejects GPL-2.0 and any license other than BSD-3-Clause", () => {
    const bytes = makeValidPayloadBytes();
    for (const badLicense of ["GPL-2.0", "LGPL-2.1", "CC-BY-SA-4.0", ""]) {
      expect(() =>
        buildTokenizerPackManifest({
          version: "2.0.0",
          url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
          bytes,
          license: badLicense,
          noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
        }),
      ).toThrow(/BSD-3-Clause/);
    }
  });

  it("rejects missing/empty NOTICE text and rejects IPADIC in noticeText or descriptionVi", () => {
    const bytes = makeValidPayloadBytes();
    for (const emptyNotice of ["", "   \n\t  "]) {
      expect(() =>
        buildTokenizerPackManifest({
          version: "2.0.0",
          url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
          bytes,
          license: "BSD-3-Clause",
          noticeText: emptyNotice,
        }),
      ).toThrow(/notice/i);
    }

    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
        bytes,
        license: "BSD-3-Clause",
        noticeText: "IPADIC dictionary under BSD-3-Clause",
      }),
    ).toThrow(/ipadic/i);

    expect(() =>
      buildTokenizerPackManifest({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json",
        bytes,
        license: "BSD-3-Clause",
        noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
        descriptionVi: "Từ điển IPADIC cũ",
      }),
    ).toThrow(/ipadic/i);
  });

  it("serializes and validates a clean BSD-3-Clause v2 dictionary payload", () => {
    const payloadBytes = makeValidPayloadBytes();

    const decoded = JSON.parse(new TextDecoder().decode(payloadBytes));
    const validated = validateTokenizerDictPayload(decoded);
    expect(validated.format).toBe(TOKENIZER_PAYLOAD_FORMAT_V2);
    expect(validated.license).toBe("BSD-3-Clause");
    expect(validated.sourcePinnedSha256).toBe(VALID_SHA256);
    expect(validated.entries).toHaveLength(1);
    expect(validated.entries[0]?.readingKatakana).toBe("トショカン");
  });

  it("rejects v2 entries with jlpt, invalid sourcePinnedSha256, non-BSD-3-Clause, v1 format, and IPADIC", () => {
    const validPayload = {
      format: TOKENIZER_PAYLOAD_FORMAT_V2,
      license: "BSD-3-Clause",
      dictionaryName: "unidic-cwj-2.1.2",
      sourcePinnedSha256: VALID_SHA256,
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      entries: [
        {
          surface: "図書館",
          readingKatakana: "トショカン",
          baseForm: "図書館",
          pos: "名詞",
          pitch: [2],
        },
      ],
    };

    expect(() =>
      validateTokenizerDictPayload({
        ...validPayload,
        entries: [{ ...validPayload.entries[0], jlpt: "n5" }],
      }),
    ).toThrow(/jlpt/i);

    expect(() =>
      validateTokenizerDictPayload({ ...validPayload, license: "GPL-2.0" }),
    ).toThrow(/BSD-3-Clause/);

    expect(() =>
      validateTokenizerDictPayload({
        ...validPayload,
        format: "bsd3-ipadic-compact-v1",
      }),
    ).toThrow(/format/i);

    for (const badSha of ["", "abc123", "z".repeat(64)]) {
      expect(() =>
        validateTokenizerDictPayload({
          ...validPayload,
          sourcePinnedSha256: badSha,
        }),
      ).toThrow(/sha256/i);
    }

    expect(() =>
      validateTokenizerDictPayload({
        ...validPayload,
        dictionaryName: "IPADIC-BSD3",
      }),
    ).toThrow(/ipadic/i);
    expect(() =>
      validateTokenizerDictPayload({
        ...validPayload,
        noticeText: "Includes IPADIC data",
      }),
    ).toThrow(/ipadic/i);
  });
});

describe("tokenizer-unidic (UniDic CWJ 2.1.2 + NAIST-jdic 0.6.3b)", () => {
  it("locks UniDic CWJ 2.1.2 column indices and real pinned archive specs", () => {
    expect(UNIDIC_CWJ_ARCHIVE_NAME).toBe("unidic-cwj-2.1.2");
    expect(NAIST_JDIC_ARCHIVE_NAME).toBe("naist-jdic-0.6.3b-20111013");
    expect(UNIDIC_COL_SURFACE).toBe(0);
    expect(UNIDIC_COL_POS1).toBe(4);
    expect(UNIDIC_COL_LEMMA).toBe(11);
    expect(UNIDIC_COL_KANA).toBe(21);
    expect(UNIDIC_COL_ATYPE).toBe(27);

    expect(PINNED_TOKENIZER_ARCHIVES.unidic.archiveName).toBe(
      "unidic-mecab_kana-accent-2.1.2_src.zip",
    );
    expect(PINNED_TOKENIZER_ARCHIVES.unidic.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(PINNED_TOKENIZER_ARCHIVES.naistJdic.archiveName).toBe(
      "mecab-naist-jdic_0.6.3.b-20111013.orig.tar.gz",
    );
    expect(PINNED_TOKENIZER_ARCHIVES.naistJdic.sha256).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("parses verbatim upstream UniDic CWJ 2.1.2 fixture (kana f[17], NOT pron f[9], multi-value aType '0,1' & '0,2')", () => {
    const csv = readFileSync(
      join(FIXTURES_DIR, "unidic-cwj-2.1.2-sample.csv"),
      "utf8",
    );
    const entries = parseUniDicCsv(csv);

    // 7 verbatim fixture lines: 東京, 先生, 母, コーヒー, アイアン ("0,1"), あいくち ("0,2"), and 。 (empty kana -> skipped)
    expect(entries).toHaveLength(6);
    expect(entries[0]).toEqual({
      surface: "東京",
      readingKatakana: "トウキョウ",
      baseForm: "トウキョウ",
      pos: "名詞",
      pitch: [0],
    });
    expect(entries[1]).toEqual({
      surface: "先生",
      readingKatakana: "センセイ",
      baseForm: "先生",
      pos: "名詞",
      pitch: [3],
    });
    expect(entries[2]).toEqual({
      surface: "母",
      readingKatakana: "ハハ",
      baseForm: "母",
      pos: "名詞",
      pitch: [1],
    });
    expect(entries[3]).toEqual({
      surface: "コーヒー",
      readingKatakana: "コーヒー",
      baseForm: "コーヒー-coffee",
      pos: "名詞",
      pitch: [3],
    });
    expect(entries[4]).toEqual({
      surface: "アイアン",
      readingKatakana: "アイアン",
      baseForm: "アイアン-iron",
      pos: "名詞",
      pitch: [0, 1],
    });
    expect(entries[5]).toEqual({
      surface: "あいくち",
      readingKatakana: "アイクチ",
      baseForm: "匕首",
      pos: "名詞",
      pitch: [0, 2],
    });
  });

  it("parses synthetic UniDic rows covering kana='*' and truncated rows", () => {
    const csv = [
      makeUniDicRow({
        surface: "。",
        pos1: "補助記号",
        lemma: "。",
        pron: "*",
        kana: "*",
        aType: "*",
      }),
      "短い,1,2,3,名詞",
    ].join("\n");

    expect(parseUniDicCsv(csv)).toEqual([]);
  });

  it("parses verbatim upstream NAIST-jdic 0.6.3b raw EUC-JP fixture (including お母さん -> オカアサン) and rejects invalid EUC-JP bytes", () => {
    const rawEucJpBytes = new Uint8Array(
      readFileSync(join(FIXTURES_DIR, "naist-jdic-0.6.3b-sample.eucjp.csv")),
    );
    const fromFixture = parseNaistJdicCompoundsCsv(rawEucJpBytes);

    // Note: UniDic CWJ 2.1.2 SUW has 0 "お母さん" rows, so "お母さん" comes verbatim from the NAIST-jdic compound supplement
    // where %f[7] (col 11) is オカアサン and %f[8] (col 12 pron) is オカーサン.
    // 6 raw EUC-JP lines: 図書館, 日本語, お母さん, 新幹線, ああなる, and 本 (1-char -> filtered).
    expect(fromFixture).toEqual([
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "日本語",
        readingKatakana: "ニホンゴ",
        baseForm: "日本語",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "お母さん",
        readingKatakana: "オカアサン",
        baseForm: "お母さん",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "新幹線",
        readingKatakana: "シンカンセン",
        baseForm: "新幹線",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "ああなる",
        readingKatakana: "アアナル",
        baseForm: "ああなる",
        pos: "動詞",
        tier: "naist-jdic",
      },
    ]);

    // Quoted fields and fallback baseForm when %f[6] is "*"
    const csvString = [
      '"図書館",1285,1285,5000,"名詞","一般",*,*,*,*,"図書館","トショカン","トショカン"',
      "未知語,1285,1285,6000,名詞,一般,*,*,*,*,未知語,*,*",
      '"日本語",1285,1285,4100,名詞,一般,*,*,*,*,*,ニホンゴ,ニホンゴ',
    ].join("\r\n");
    expect(parseNaistJdicCompoundsCsv(csvString)).toEqual([
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "日本語",
        readingKatakana: "ニホンゴ",
        baseForm: "日本語",
        pos: "名詞",
        tier: "naist-jdic",
      },
    ]);

    // Invalid EUC-JP byte sequence must fail closed (fatal: true)
    expect(() =>
      parseNaistJdicCompoundsCsv(new Uint8Array([0xff, 0xfe, 0x80])),
    ).toThrow();
  });

  it("extracts lex.csv & naist-jdic.csv directly from verified in-memory ZIP & .tar.gz archives and builds a pack end-to-end", () => {
    const unidicCsvBytes = new Uint8Array(
      readFileSync(join(FIXTURES_DIR, "unidic-cwj-2.1.2-sample.csv")),
    );
    const naistEucJpBytes = new Uint8Array(
      readFileSync(join(FIXTURES_DIR, "naist-jdic-0.6.3b-sample.eucjp.csv")),
    );

    const unidicZipDeflate = buildTestZip(
      "unidic-mecab_kana-accent-2.1.2_src/lex.csv",
      unidicCsvBytes,
      true,
    );
    const unidicZipStored = buildTestZip(
      "unidic-mecab_kana-accent-2.1.2_src/lex.csv",
      unidicCsvBytes,
      false,
    );
    const naistTarGz = buildTestTarGz(
      "mecab-naist-jdic-0.6.3b-20111013/naist-jdic.csv",
      naistEucJpBytes,
    );

    const pinnedDeflate = {
      unidic: {
        archiveName: PINNED_TOKENIZER_ARCHIVES.unidic.archiveName,
        sha256: createHash("sha256").update(unidicZipDeflate).digest("hex"),
      },
      naistJdic: {
        archiveName: PINNED_TOKENIZER_ARCHIVES.naistJdic.archiveName,
        sha256: createHash("sha256").update(naistTarGz).digest("hex"),
      },
    };

    const ingested = ingestPinnedTokenizerArchives({
      unidic: {
        archiveName: pinnedDeflate.unidic.archiveName,
        archiveBytes: unidicZipDeflate,
      },
      naistJdic: {
        archiveName: pinnedDeflate.naistJdic.archiveName,
        archiveBytes: naistTarGz,
      },
      curriculumCompounds: [
        {
          surface: "図書館",
          readingKatakana: "トショカン",
          baseForm: "図書館",
          pos: "名詞",
          pitch: [2],
          tier: "curriculum",
        },
      ],
      pinnedArchives: pinnedDeflate,
    });

    const rawPayloadBytes = serializeTokenizerDictPayload({
      dictionaryName: `${pinnedDeflate.unidic.archiveName}+${pinnedDeflate.naistJdic.archiveName}`,
      sourcePinnedSha256: ingested.sourcePinnedSha256,
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
      entries: ingested.entries,
    });
    const gzPayloadBytes = new Uint8Array(gzipSync(rawPayloadBytes));
    const manifest = buildTokenizerPackManifest({
      version: "2.0.0",
      url: "/packs/extensions/tokenizer-wasm-2.0.0.json.gz",
      bytes: gzPayloadBytes,
      uncompressedSizeBytes: rawPayloadBytes.byteLength,
      format: "json-gzip",
      license: "BSD-3-Clause",
      noticeText: NOTICE_TOKENIZER_BSD3_TEXT,
    });

    expect(manifest.id).toBe("tokenizer-wasm");
    expect(manifest.format).toBe("json-gzip");
    expect(ingested.sourcePinnedSha256).toMatch(/^[0-9a-f]{64}$/);

    const unpackedPayload = validateTokenizerDictPayload(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          gunzipSync(gzPayloadBytes),
        ),
      ),
    );
    expect(unpackedPayload.entries).toHaveLength(ingested.entries.length);
    expect(
      unpackedPayload.entries.find((e) => e.surface === "図書館")?.pitch,
    ).toEqual([2]);
    expect(
      unpackedPayload.entries.find((e) => e.surface === "お母さん")
        ?.readingKatakana,
    ).toBe("オカアサン");
    expect(
      unpackedPayload.entries.find((e) => e.surface === "あいくち")?.pitch,
    ).toEqual([0, 2]);
    expect(
      unpackedPayload.entries.find((e) => e.surface === "東京")
        ?.readingKatakana,
    ).toBe("トウキョウ");

    // Production entry point buildTokenizerPackFromPinnedArchives ALWAYS enforces checked-in PINNED_TOKENIZER_ARCHIVES hashes
    expect(() =>
      buildTokenizerPackFromPinnedArchives({
        version: "2.0.0",
        url: "/packs/extensions/tokenizer-wasm-2.0.0.json.gz",
        format: "json-gzip",
        unidic: {
          archiveName: PINNED_TOKENIZER_ARCHIVES.unidic.archiveName,
          archiveBytes: unidicZipDeflate,
        },
        naistJdic: {
          archiveName: PINNED_TOKENIZER_ARCHIVES.naistJdic.archiveName,
          archiveBytes: naistTarGz,
        },
      }),
    ).toThrow(/SHA-256 mismatch/);

    // Stored (uncompressed) ZIP member is also supported
    const pinnedStored = {
      unidic: {
        archiveName: PINNED_TOKENIZER_ARCHIVES.unidic.archiveName,
        sha256: createHash("sha256").update(unidicZipStored).digest("hex"),
      },
      naistJdic: pinnedDeflate.naistJdic,
    };
    const storedIngested = ingestPinnedTokenizerArchives({
      unidic: {
        archiveName: pinnedStored.unidic.archiveName,
        archiveBytes: unidicZipStored,
      },
      naistJdic: {
        archiveName: pinnedStored.naistJdic.archiveName,
        archiveBytes: naistTarGz,
      },
      pinnedArchives: pinnedStored,
    });
    expect(
      storedIngested.entries.find((e) => e.surface === "先生")?.readingKatakana,
    ).toBe("センセイ");

    // Mutating 1 byte of the ZIP archive MUST fail SHA-256 verification BEFORE any extraction/parsing
    const tamperedZip = new Uint8Array(unidicZipDeflate);
    tamperedZip[0] ^= 0xff;
    expect(() =>
      ingestPinnedTokenizerArchives({
        unidic: {
          archiveName: pinnedDeflate.unidic.archiveName,
          archiveBytes: tamperedZip,
        },
        naistJdic: {
          archiveName: pinnedDeflate.naistJdic.archiveName,
          archiveBytes: naistTarGz,
        },
        pinnedArchives: pinnedDeflate,
      }),
    ).toThrow(/SHA-256 mismatch/);

    // Mutating 1 byte of the .tar.gz archive MUST fail SHA-256 verification BEFORE any extraction/parsing
    const tamperedTarGz = new Uint8Array(naistTarGz);
    tamperedTarGz[0] ^= 0xff;
    expect(() =>
      ingestPinnedTokenizerArchives({
        unidic: {
          archiveName: pinnedDeflate.unidic.archiveName,
          archiveBytes: unidicZipDeflate,
        },
        naistJdic: {
          archiveName: pinnedDeflate.naistJdic.archiveName,
          archiveBytes: tamperedTarGz,
        },
        pinnedArchives: pinnedDeflate,
      }),
    ).toThrow(/SHA-256 mismatch/);

    // Wrong archive name fails fast before hashing/parsing
    expect(() =>
      ingestPinnedTokenizerArchives({
        unidic: {
          archiveName: "unidic-wrong.zip",
          archiveBytes: unidicZipDeflate,
        },
        naistJdic: {
          archiveName: pinnedDeflate.naistJdic.archiveName,
          archiveBytes: naistTarGz,
        },
        pinnedArchives: pinnedDeflate,
      }),
    ).toThrow(/Unexpected UniDic archive name/);
  });

  it("assertPinnedFileSha256 passes on match and throws descriptive error on mismatch or invalid hash", () => {
    const bytes = new TextEncoder().encode("unidic-archive-content");
    const actualHash = createHash("sha256").update(bytes).digest("hex");

    expect(() =>
      assertPinnedFileSha256(bytes, actualHash, UNIDIC_CWJ_ARCHIVE_NAME),
    ).not.toThrow();
    expect(() =>
      assertPinnedFileSha256(
        bytes,
        actualHash.toUpperCase(),
        UNIDIC_CWJ_ARCHIVE_NAME,
      ),
    ).not.toThrow();

    const wrongHash = "0".repeat(64);
    expect(() =>
      assertPinnedFileSha256(bytes, wrongHash, NAIST_JDIC_ARCHIVE_NAME),
    ).toThrow(
      new RegExp(
        `${NAIST_JDIC_ARCHIVE_NAME}.*${wrongHash}.*${actualHash}`,
        "s",
      ),
    );

    expect(() =>
      assertPinnedFileSha256(bytes, "not-a-sha256", UNIDIC_CWJ_ARCHIVE_NAME),
    ).toThrow(/sha256|64/i);
  });

  it("mergeTokenizerEntries strictly prioritizes curriculum > naist-jdic > unidic without comparing cost", () => {
    const curriculumCompounds: CompoundSupplementEntry[] = [
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
        pitch: [2],
        tier: "curriculum",
      },
    ];
    const naistCompounds: CompoundSupplementEntry[] = [
      {
        surface: "図書館",
        readingKatakana: "ズショカン",
        baseForm: "図書館",
        pos: "名詞",
        tier: "naist-jdic",
      },
      {
        surface: "日本語",
        readingKatakana: "ニホンゴ",
        baseForm: "日本語",
        pos: "名詞",
        tier: "naist-jdic",
      },
    ];
    const unidicEntries = [
      {
        surface: "図書館",
        readingKatakana: "トショカン_UNIDIC",
        baseForm: "図書館",
        pos: "名詞",
        pitch: [0],
      },
      {
        surface: "日本語",
        readingKatakana: "ニッポンゴ",
        baseForm: "日本語",
        pos: "名詞",
        pitch: [0],
      },
      {
        surface: "東京",
        readingKatakana: "トウキョウ",
        baseForm: "東京",
        pos: "名詞",
        pitch: [0],
      },
    ];

    const merged = mergeTokenizerEntries({
      curriculumCompounds,
      naistCompounds,
      unidicEntries,
    });

    expect(merged).toEqual([
      {
        surface: "図書館",
        readingKatakana: "トショカン",
        baseForm: "図書館",
        pos: "名詞",
        pitch: [2],
      },
      {
        surface: "日本語",
        readingKatakana: "ニホンゴ",
        baseForm: "日本語",
        pos: "名詞",
      },
      {
        surface: "東京",
        readingKatakana: "トウキョウ",
        baseForm: "東京",
        pos: "名詞",
        pitch: [0],
      },
    ]);

    for (const entry of merged) {
      expect("tier" in entry).toBe(false);
      expect("jlpt" in entry).toBe(false);
    }
  });
});
