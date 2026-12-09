import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXPECTED_RADKFILE_PART1_COMPONENTS,
  KATAKANA_SUBSTITUTE_NOTE_VI,
  NOTICE_RADICALS_EDRDG_TEXT,
  PINNED_RADKFILE_PART1_SHA256,
  assertAllowedRadkfileInput,
  assertPinnedRadkfileSha256,
  buildRadicalsPack,
  decodeRadkfileBytes,
  parseRadkfile,
  writeRadicalsPack,
} from "./radicals-pack";

const SAMPLE_RADKFILE_UTF8 = `# RADKFILE
# Copyright (C) 1995-2026 Electronic Dictionary Research and Development Group (EDRDG)
# Part 1 (JIS X 0208)
$ 一 1
一丁七万三上下
$ コ 2
司羽習
$ マ 2
予勇通
$ ノ 1
久乏乗
$ ン 2
冬次冷
$ ユ 2
帰雪尋
$ ヨ 3
当雪尋
$ ハ 2
六共兵
$ 木 4 js01
木本札朱
`;

// EUC-JP bytes for:
// "# Part 1\n$ \u4e00 1\n\u4e00\u4e01\n$ \u30b3 2\n\u53f8\u7fbd\n"
// 一 = 0xB0 0xEC, 丁 = 0xC3 0xFA, コ = 0xA5 0xB3, 司 = 0xBB 0xCA, 羽 = 0xB1 0xA9
const SAMPLE_RADKFILE_EUCJP = Uint8Array.from([
  ...Buffer.from("# Part 1\n$ ", "ascii"),
  0xb0,
  0xec,
  ...Buffer.from(" 1\n", "ascii"),
  0xb0,
  0xec,
  0xc3,
  0xfa,
  ...Buffer.from("\n$ ", "ascii"),
  0xa5,
  0xb3,
  ...Buffer.from(" 2\n", "ascii"),
  0xbb,
  0xca,
  0xb1,
  0xa9,
  0x0a,
]);

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "radicals-pack-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("radicals-pack", () => {
  describe("hard-block RADKFILE2 / KRADFILE2 / Jim Rose / merged Part 1+2", () => {
    it("rejects forbidden filenames", () => {
      for (const badName of [
        "radkfile2",
        "RADKFILE2.txt",
        "kradfile2",
        "KRADFILE2.gz",
        "radkfilex",
        "radkfile1+2",
        "radkfile-merged",
        "jim-rose-radkfile",
        "Jim_Rose.txt",
        "Jim Rose radkfile",
      ]) {
        expect(() =>
          assertAllowedRadkfileInput(badName, SAMPLE_RADKFILE_UTF8),
        ).toThrow(/Forbidden RADKFILE input filename/i);
      }
    });

    it("rejects forbidden content markers", () => {
      for (const badContent of [
        "# RADKFILE2 header\n$ 一 1\n一\n",
        "# KRADFILE2 header\n$ 一 1\n一\n",
        "# Contributed by Jim Rose\n$ 一 1\n一\n",
        "# Combined Part 1+2 file\n$ 一 1\n一\n",
        "# Part 2 extension\n$ 一 1\n一\n",
        "# radkfilex merged\n$ 一 1\n一\n",
      ]) {
        expect(() =>
          assertAllowedRadkfileInput("radkfile", badContent),
        ).toThrow(
          /RADKFILE2|KRADFILE2|Jim Rose|merged|Part 2|Part 1\+2|radkfilex/i,
        );
      }
    });

    it("allows clean Part 1 filename and content", () => {
      expect(() =>
        assertAllowedRadkfileInput("radkfile", SAMPLE_RADKFILE_UTF8),
      ).not.toThrow();
    });
  });

  describe("SHA-256 pinning", () => {
    it("verifies raw bytes against pinned SHA-256", () => {
      const bytes = Buffer.from(SAMPLE_RADKFILE_UTF8, "utf8");
      const sha = createHash("sha256").update(bytes).digest("hex");
      expect(assertPinnedRadkfileSha256(bytes, sha)).toBe(sha);
      expect(assertPinnedRadkfileSha256(bytes, sha.toUpperCase())).toBe(sha);
    });

    it("throws on SHA-256 mismatch before decoding", () => {
      const bytes = Buffer.from(SAMPLE_RADKFILE_UTF8, "utf8");
      expect(() => assertPinnedRadkfileSha256(bytes, "0".repeat(64))).toThrow(
        /SHA-256 mismatch/i,
      );
    });
  });

  describe("strict UTF-8 and EUC-JP decoding", () => {
    it("decodes UTF-8 bytes cleanly", () => {
      const decoded = decodeRadkfileBytes(
        Buffer.from(SAMPLE_RADKFILE_UTF8, "utf8"),
      );
      expect(decoded).toContain("$ 一 1");
      expect(decoded).toContain("$ コ 2");
    });

    it("decodes EUC-JP bytes strictly via TextDecoder('euc-jp')", () => {
      const decoded = decodeRadkfileBytes(SAMPLE_RADKFILE_EUCJP);
      expect(decoded).toContain("$ 一 1");
      expect(decoded).toContain("一丁");
      expect(decoded).toContain("$ コ 2");
      expect(decoded).toContain("司羽");
    });

    it("fails fast on replacement character \\uFFFD", () => {
      const bytesWithReplacement = Buffer.from("$ 一 1\n一\uFFFD丁\n", "utf8");
      expect(() => decodeRadkfileBytes(bytesWithReplacement)).toThrow(
        /\\uFFFD|replacement/i,
      );
    });

    it("fails fast on invalid byte sequences for both UTF-8 and EUC-JP", () => {
      const invalidBytes = Uint8Array.from([0x80, 0x81, 0xff, 0xfe]);
      expect(() => decodeRadkfileBytes(invalidBytes)).toThrow();
    });
  });

  describe("parseRadkfile & Katakana substitute tagging", () => {
    it("parses headers, optional 3rd token, and deduplicated kanji", () => {
      const entries = parseRadkfile(SAMPLE_RADKFILE_UTF8);
      expect(entries).toHaveLength(9);

      const ichi = entries.find((e) => e.symbol === "一");
      expect(ichi).toEqual({
        symbol: "一",
        strokes: 1,
        kanji: ["一", "丁", "七", "万", "三", "上", "下"],
      });

      const ki = entries.find((e) => e.symbol === "木");
      expect(ki).toEqual({
        symbol: "木",
        strokes: 4,
        kanji: ["木", "本", "札", "朱"],
      });
    });

    it("tags Katakana substitutes コ, マ, ノ, ン, ユ, ヨ, ハ with isKatakanaSubstitute and Vietnamese noteVi", () => {
      const entries = parseRadkfile(SAMPLE_RADKFILE_UTF8);
      const requiredKatakana = ["コ", "マ", "ノ", "ン", "ユ", "ヨ", "ハ"];
      for (const sym of requiredKatakana) {
        const entry = entries.find((e) => e.symbol === sym);
        expect(entry, `missing ${sym}`).toBeDefined();
        expect(entry?.isKatakanaSubstitute).toBe(true);
        expect(entry?.noteVi).toBe(KATAKANA_SUBSTITUTE_NOTE_VI);
        expect(entry?.noteVi).toMatch(/EDRDG/);
        expect(entry?.noteVi).toMatch(/Khang Hi/i);
      }

      const ichi = entries.find((e) => e.symbol === "一");
      expect(ichi?.isKatakanaSubstitute).toBeUndefined();
      expect(ichi?.noteVi).toBeUndefined();
    });

    it("enforces exact 253 components unless allowCustomCount is true", () => {
      const entries = parseRadkfile(SAMPLE_RADKFILE_UTF8);
      expect(EXPECTED_RADKFILE_PART1_COMPONENTS).toBe(253);
      expect(() => buildRadicalsPack(entries)).toThrow(/253/);
      const customPack = buildRadicalsPack(entries, { allowCustomCount: true });
      expect(customPack.license).toBe("CC-BY-SA-4.0");
      expect(customPack.source).toBe("EDRDG RADKFILE/KRADFILE Part 1");
      expect(customPack.components).toHaveLength(9);

      const synthetic253 = Array.from({ length: 253 }, (_, i) => ({
        symbol: String.fromCodePoint(0x4e00 + i),
        strokes: (i % 10) + 1,
        kanji: [String.fromCodePoint(0x4e00 + i)],
      }));
      const fullPack = buildRadicalsPack(synthetic253);
      expect(fullPack.components).toHaveLength(253);
    });
  });

  describe("NOTICE & writeRadicalsPack", () => {
    it("NOTICE_RADICALS_EDRDG_TEXT states CC-BY-SA-4.0 and Part 1 ONLY", () => {
      expect(NOTICE_RADICALS_EDRDG_TEXT).toContain("CC-BY-SA-4.0");
      expect(NOTICE_RADICALS_EDRDG_TEXT).toContain(
        "EDRDG RADKFILE/KRADFILE Part 1",
      );
      expect(NOTICE_RADICALS_EDRDG_TEXT).not.toMatch(
        /RADKFILE2|KRADFILE2|Jim Rose/i,
      );
    });

    it("always enforces PINNED_RADKFILE_PART1_SHA256 without writing partial outputs", () => {
      const root = makeTempDir();
      const inputPath = join(root, "radkfile");
      writeFileSync(inputPath, SAMPLE_RADKFILE_EUCJP);

      expect(() =>
        writeRadicalsPack({
          root,
          radkfilePath: inputPath,
        }),
      ).toThrow(/SHA-256 mismatch/i);

      expect(
        existsSync(join(root, "infra/extensions-dist/radicals-edrdg.json.gz")),
      ).toBe(false);
      expect(
        existsSync(
          join(root, "infra/extensions-dist/NOTICE-RADICALS-EDRDG.txt"),
        ),
      ).toBe(false);
    });

    const REAL_PART1_PATH =
      process.env.RADKFILE_PART1_PATH ??
      fileURLToPath(new URL("../../sources/radkfile", import.meta.url));

    it.runIf(existsSync(REAL_PART1_PATH))(
      "writes and verifies real EDRDG radkfile Part 1 (pinned SHA-256, 253 components, Katakana tags, NOTICE, index)",
      () => {
        const root = makeTempDir();
        const result = writeRadicalsPack({
          root,
          radkfilePath: REAL_PART1_PATH,
        });

        expect(result.inputSha256).toBe(PINNED_RADKFILE_PART1_SHA256);
        expect(result.componentCount).toBe(253);
        expect(existsSync(result.outPath)).toBe(true);
        expect(readFileSync(result.noticePath, "utf8")).toBe(
          NOTICE_RADICALS_EDRDG_TEXT,
        );

        const pack = JSON.parse(
          gunzipSync(readFileSync(result.outPath)).toString("utf8"),
        ) as {
          license: string;
          source: string;
          components: Array<{
            symbol: string;
            strokes: number;
            kanji: string[];
            isKatakanaSubstitute?: boolean;
            noteVi?: string;
          }>;
        };
        expect(pack.license).toBe("CC-BY-SA-4.0");
        expect(pack.source).toBe("EDRDG RADKFILE/KRADFILE Part 1");
        expect(pack.components).toHaveLength(253);

        const katakanaEntries = pack.components.filter(
          (c) => c.isKatakanaSubstitute,
        );
        expect(katakanaEntries.map((c) => c.symbol).sort()).toEqual(
          ["ノ", "ハ", "マ", "ユ", "ヨ"].sort(),
        );
        for (const entry of katakanaEntries) {
          expect(entry.noteVi).toBe(KATAKANA_SUBSTITUTE_NOTE_VI);
        }
      },
    );
  });
});
