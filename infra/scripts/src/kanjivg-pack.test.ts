import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type DrawnStroke,
  matchKanjiStrokes,
} from "../../../frontend/src/core/kanji/strokeMatcher";
import {
  NOTICE_KANJIVG_TEXT,
  buildKanjiVgPack,
  compileKanjiVgXml,
  parseJoyoFromKanjidic2,
  resolveTargetKanji,
  sampleSvgPathRaw,
  sampleSvgPathToPoints,
  writeKanjiVgPack,
} from "./kanjivg-pack";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "../../..");

const SAMPLE_SVG_SHOKU = `<svg viewBox="0 0 109 109">
  <g kvg:element="食" kvg:radical="general">
    <path id="kvg:098df-s1" kvg:type="㇒" d="M52.75,10.5c0.11,0.98-0.18,2.63-0.72,3.93"/>
  </g>
</svg>`;

const SAMPLE_SVG_NICHI = `<svg viewBox="0 0 109 109">
  <g kvg:element="日" kvg:radical="general">
    <path id="kvg:065e5-s1" kvg:type="㇑" d="M31.5,24.5v55"/>
  </g>
</svg>`;

describe("compileKanjiVgXml (SEC-T10)", () => {
  it("extracts pure strokes and radical tree while rejecting XSS/XXE payloads", () => {
    const cleanXml = `
      <svg viewBox="0 0 109 109">
        <g kvg:element="食" kvg:radical="general">
          <g kvg:element="人" kvg:position="top">
            <path id="kvg:098df-s1" kvg:type="㇒" d="M52.75,10.5c0.11,0.98-0.18,2.63-0.72,3.93"/>
          </g>
          <g kvg:element="良" kvg:position="bottom">
            <path id="kvg:098df-s2" d="M53.5,16.5c6.5,5.2,17.2,13.5,24.8,17.8"/>
          </g>
        </g>
      </svg>`;
    const entry = compileKanjiVgXml(cleanXml, "食");
    expect(entry.kanji).toBe("食");
    expect(entry.codepoint).toBe("098df");
    expect(entry.strokeCount).toBe(2);
    expect(entry.strokes[0]?.type).toBe("㇒");
    expect(entry.radicals[0]?.element).toBe("食");
    expect(entry.radicals[0]?.radical).toBe("general");
    expect(entry.radicals[0]?.children.map((c) => c.element)).toEqual([
      "人",
      "良",
    ]);

    const maliciousXml = `<svg><script>alert(1)</script><path onclick="alert(1)" d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(maliciousXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const foreignObjXml = `<svg><foreignObject><div>xss</div></foreignObject><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(foreignObjXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const useTagXml = `<svg><use href="#evil"/><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(useTagXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const imageTagXml = `<svg><image href="http://evil.test/x.png"/><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(imageTagXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const eventAttrXml = `<svg><path onmouseover="alert(1)" d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(eventAttrXml, "食")).toThrow(
      /forbidden|unsafe/i,
    );

    const xxeXml = `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><path d="M0,0"/></svg>`;
    expect(() => compileKanjiVgXml(xxeXml, "食")).toThrow(/entity|forbidden/i);
  });

  it("samples SVG path commands into equidistant points normalized to 0..100", () => {
    const pts = sampleSvgPathToPoints("M0,0 L109,109", 16);
    expect(pts).toHaveLength(16);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[15]).toEqual([100, 100]);

    const curvePts = sampleSvgPathToPoints(
      "M10,10 c20,0 40,20 80,80 h5 v5",
      16,
    );
    expect(curvePts).toHaveLength(16);
    for (const [x, y] of curvePts) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(100);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
  });
});

describe("parseJoyoFromKanjidic2 & KANJIDIC2 grade policy (TK-15)", () => {
  it("selects only grades 1..6 and 8, ignoring grades 9/10 and jlpt-only entries", () => {
    const xml = `<kanjidic2>
      <character><literal>一</literal><misc><grade>1</grade><jlpt>4</jlpt></misc></character>
      <character><literal>食</literal><misc><grade>2</grade></misc></character>
      <character><literal>議</literal><misc><grade>4</grade></misc></character>
      <character><literal>鬱</literal><misc><grade>8</grade></misc></character>
      <character><literal>食</literal><misc><grade>2</grade></misc></character>
      <character><literal>亜</literal><misc><grade>9</grade></misc></character>
      <character><literal>麟</literal><misc><grade>10</grade></misc></character>
      <character><literal>噂</literal><misc><jlpt>1</jlpt></misc></character>
      <character><literal>竏</literal><misc></misc></character>
    </kanjidic2>`;

    expect(parseJoyoFromKanjidic2(xml)).toEqual(["一", "食", "議", "鬱"]);
  });

  it("rejects unsafe XML / XXE payloads in KANJIDIC2 input", () => {
    const xxe = `<!DOCTYPE kanjidic2 [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><kanjidic2><character><literal>一</literal><misc><grade>1</grade></misc></character></kanjidic2>`;
    expect(() => parseJoyoFromKanjidic2(xxe)).toThrow(/forbidden|unsafe/i);
  });

  it("never parses or reads <jlpt> anywhere in kanjivg-pack.ts", () => {
    const source = readFileSync(join(TEST_DIR, "kanjivg-pack.ts"), "utf8");
    expect(source).not.toMatch(/<\s*\/?\s*jlpt\b/i);
  });
});

describe("resolveTargetKanji (TK-15)", () => {
  it("resolves 118 kanji for kanjivg-n4 and 330 kanji for kanjivg-n3 from repo datasets (or fixture)", () => {
    const n4Path = join(REPO_ROOT, "infra/content/n4/kanji.json");
    if (existsSync(n4Path)) {
      const n4Kanji = resolveTargetKanji({
        root: REPO_ROOT,
        packId: "kanjivg-n4",
      });
      expect(n4Kanji).toHaveLength(118);
    }

    const n3Path = join(REPO_ROOT, "infra/content/n3/kanji.json");
    if (existsSync(n3Path)) {
      const n3Kanji = resolveTargetKanji({
        root: REPO_ROOT,
        packId: "kanjivg-n3",
      });
      expect(n3Kanji).toHaveLength(330);
    }

    const dir = mkdtempSync(join(tmpdir(), "kvg-resolve-list-"));
    try {
      const jsonList = join(dir, "list.json");
      writeFileSync(
        jsonList,
        JSON.stringify([{ kanji: "食" }, { kanji: "日" }, { kanji: "食" }]),
        "utf8",
      );
      expect(() =>
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-n3",
          kanjiListPath: jsonList,
        }),
      ).toThrow(/330[\s\S]*2|expected.*330/i);

      expect(
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-n3",
          kanjiListPath: jsonList,
          allowCustomCount: true,
        }),
      ).toEqual(["食", "日"]);

      const txtList = join(dir, "list.txt");
      writeFileSync(txtList, "# comment\n食\n日\n", "utf8");
      expect(() =>
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-n4",
          kanjiListPath: txtList,
        }),
      ).toThrow(/118[\s\S]*2|expected.*118/i);

      expect(
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-n4",
          kanjiListPath: txtList,
          allowCustomCount: true,
        }),
      ).toEqual(["食", "日"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires both kanjidic2Path and bunkachoJoyoPath for kanjivg-joyo and compares codepoints strictly", () => {
    const dir = mkdtempSync(join(tmpdir(), "kvg-joyo-"));
    try {
      const kanjidic2Path = join(dir, "kanjidic2.xml");
      writeFileSync(
        kanjidic2Path,
        `<kanjidic2>
          <character><literal>一</literal><misc><grade>1</grade></misc></character>
          <character><literal>食</literal><misc><grade>2</grade></misc></character>
          <character><literal>鬱</literal><misc><grade>8</grade></misc></character>
        </kanjidic2>`,
        "utf8",
      );

      expect(() =>
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-joyo",
          kanjidic2Path,
        }),
      ).toThrow(/bunkachoJoyoPath/i);

      const bunkachoOk = join(dir, "bunkacho-ok.txt");
      writeFileSync(bunkachoOk, "一\n食\n鬱\n", "utf8");
      // Equally truncated Jōyō lists (3 matching chars) must FAIL by default
      expect(() =>
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-joyo",
          kanjidic2Path,
          bunkachoJoyoPath: bunkachoOk,
        }),
      ).toThrow(/2136[\s\S]*3|expected.*2136/i);

      // Explicit allowCustomCount opt-out passes small matching fixture
      expect(
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-joyo",
          kanjidic2Path,
          bunkachoJoyoPath: bunkachoOk,
          allowCustomCount: true,
        }),
      ).toEqual(["一", "食", "鬱"]);

      // Exact 2,136 unique code points pass without allowCustomCount
      const fullJoyoChars = Array.from({ length: 2136 }, (_, i) =>
        String.fromCodePoint(0x4e00 + i),
      );
      const fullKanjidic2Path = join(dir, "kanjidic2-2136.xml");
      const fullBunkachoPath = join(dir, "bunkacho-2136.txt");
      writeFileSync(
        fullKanjidic2Path,
        `<kanjidic2>${fullJoyoChars
          .map(
            (ch, idx) =>
              `<character><literal>${ch}</literal><misc><grade>${idx < 1026 ? 1 : 8}</grade></misc></character>`,
          )
          .join("")}</kanjidic2>`,
        "utf8",
      );
      writeFileSync(fullBunkachoPath, `${fullJoyoChars.join("\n")}\n`, "utf8");
      expect(
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-joyo",
          kanjidic2Path: fullKanjidic2Path,
          bunkachoJoyoPath: fullBunkachoPath,
        }),
      ).toHaveLength(2136);

      const bunkachoMismatch = join(dir, "bunkacho-mismatch.txt");
      writeFileSync(bunkachoMismatch, "一\n食\n日\n", "utf8");
      expect(() =>
        resolveTargetKanji({
          root: dir,
          packId: "kanjivg-joyo",
          kanjidic2Path,
          bunkachoJoyoPath: bunkachoMismatch,
        }),
      ).toThrow(/日.*65E5[\s\S]*鬱.*9B31|鬱.*9B31[\s\S]*日.*65E5/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("writeKanjiVgPack fail-fast, level & NOTICE (TK-15)", () => {
  it("contains required release, archive, license, and modification notice details", () => {
    expect(NOTICE_KANJIVG_TEXT).toContain("r20260714");
    expect(NOTICE_KANJIVG_TEXT).toContain("kanjivg-20260714-main.zip");
    expect(NOTICE_KANJIVG_TEXT).toContain("CC-BY-SA-3.0");
    expect(NOTICE_KANJIVG_TEXT).toContain("JSON stroke paths & radical trees");
  });

  it("throws fail-fast listing missing kanji and codepoints without creating partial .json.gz", () => {
    const dir = mkdtempSync(join(tmpdir(), "kvg-missing-"));
    try {
      const svgDir = join(dir, "svg");
      const kanjiListPath = join(dir, "kanji.json");
      writeFileSync(
        kanjiListPath,
        JSON.stringify([{ kanji: "食" }, { kanji: "日" }]),
        "utf8",
      );
      // Only provide 食 (098df.svg), omit 日 (065e5.svg)
      writeFileSync(join(dir, "098df.svg"), SAMPLE_SVG_SHOKU, "utf8");

      expect(() =>
        writeKanjiVgPack({
          root: dir,
          kanjivgDir: dir,
          packId: "kanjivg-n3",
          kanjiListPath,
          allowCustomCount: true,
        }),
      ).toThrow(/日.*065e5|日.*U\+65E5/i);

      expect(
        existsSync(join(dir, "infra/extensions-dist/kanjivg-n3.json.gz")),
      ).toBe(false);
      expect(existsSync(svgDir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes kanjivg-n3 pack with level 'n3' in extensions-index.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "kvg-n3-write-"));
    try {
      const kanjiListPath = join(dir, "kanji.json");
      writeFileSync(
        kanjiListPath,
        JSON.stringify([{ kanji: "食" }, { kanji: "日" }]),
        "utf8",
      );
      writeFileSync(join(dir, "098df.svg"), SAMPLE_SVG_SHOKU, "utf8");
      writeFileSync(join(dir, "065e5.svg"), SAMPLE_SVG_NICHI, "utf8");

      // Without allowCustomCount, truncated override throws before writing
      expect(() =>
        writeKanjiVgPack({
          root: dir,
          kanjivgDir: dir,
          packId: "kanjivg-n3",
          kanjiListPath,
        }),
      ).toThrow(/330[\s\S]*2|expected.*330/i);
      expect(
        existsSync(join(dir, "infra/extensions-dist/kanjivg-n3.json.gz")),
      ).toBe(false);

      const result = writeKanjiVgPack({
        root: dir,
        kanjivgDir: dir,
        packId: "kanjivg-n3",
        kanjiListPath,
        allowCustomCount: true,
      });

      expect(result.entryCount).toBe(2);
      expect(existsSync(result.outPath)).toBe(true);

      const index = JSON.parse(
        readFileSync(
          join(dir, "infra/extensions-dist/extensions-index.json"),
          "utf8",
        ),
      ) as { packs: Array<{ id: string; level: string }> };
      const n3Entry = index.packs.find((p) => p.id === "kanjivg-n3");
      expect(n3Entry?.level).toBe("n3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("KanjiVG bbox-100 coordinate synchronization (TK-16)", () => {
  it("sampleSvgPathRaw preserves raw SVG coordinates without dividing by 109", () => {
    const pts = sampleSvgPathRaw("M0,0 L109,109", 16);
    expect(pts).toHaveLength(16);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[15]).toEqual([109, 109]);

    const shifted = sampleSvgPathRaw("M20,30 L80,60", 4);
    expect(shifted).toHaveLength(4);
    expect(shifted[0]).toEqual([20, 30]);
    expect(shifted[3]).toEqual([80, 60]);
  });

  it("buildKanjiVgPack stamps coordSpace='bbox-100' and normalizes whole kanji to 0..100 integers", () => {
    const entry = compileKanjiVgXml(
      `<svg viewBox="0 0 109 109">
        <g kvg:element="口">
          <path d="M20,30 L20,70"/>
          <path d="M20,30 L60,30 L60,70"/>
          <path d="M20,70 L60,70"/>
        </g>
      </svg>`,
      "口",
    );

    const pack = buildKanjiVgPack([entry], "1.0.0");
    expect(pack.coordSpace).toBe("bbox-100");
    expect(pack.strokeIndex).toHaveLength(1);

    const vectors = pack.strokeIndex[0]?.vectors ?? [];
    expect(vectors).toHaveLength(3);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const stroke of vectors) {
      expect(stroke).toHaveLength(16);
      for (const [x, y] of stroke) {
        expect(Number.isInteger(x)).toBe(true);
        expect(Number.isInteger(y)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(100);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(100);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    expect(minX).toBe(0);
    expect(maxX).toBe(100);
    expect(minY).toBe(0);
    expect(maxY).toBe(100);
  });

  it("handles 1-stroke horizontal (一) and vertical (丨) kanji without NaN or Infinity", () => {
    const ichi = compileKanjiVgXml(
      `<svg viewBox="0 0 109 109"><g kvg:element="一"><path d="M11,54.5 L98,54.5"/></g></svg>`,
      "一",
    );
    const bo = compileKanjiVgXml(
      `<svg viewBox="0 0 109 109"><g kvg:element="丨"><path d="M54.5,11 L54.5,98"/></g></svg>`,
      "丨",
    );

    const pack = buildKanjiVgPack([ichi, bo], "1.0.0");
    expect(pack.coordSpace).toBe("bbox-100");

    const ichiStroke = pack.strokeIndex[0]?.vectors[0] ?? [];
    const boStroke = pack.strokeIndex[1]?.vectors[0] ?? [];

    for (const stroke of [ichiStroke, boStroke]) {
      expect(stroke).toHaveLength(16);
      for (const [x, y] of stroke) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
        expect(Number.isInteger(x)).toBe(true);
        expect(Number.isInteger(y)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(100);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(100);
      }
    }

    expect(ichiStroke[0]).toEqual([0, 50]);
    expect(ichiStroke[15]).toEqual([100, 50]);
    expect(boStroke[0]).toEqual([50, 0]);
    expect(boStroke[15]).toEqual([50, 100]);
  });

  it("end-to-end compileKanjiVgXml -> buildKanjiVgPack -> matchKanjiStrokes on real KanjiVG r20260714 SVGs (F-15)", () => {
    const REAL_KANJIVG_PATHS: ReadonlyArray<{
      kanji: string;
      paths: string[];
    }> = [
      {
        kanji: "一",
        paths: [
          "M11,54.25c3.19,0.62,6.25,0.75,9.73,0.5c20.64-1.5,50.39-5.12,68.58-5.24c3.6-0.02,5.77,0.24,7.57,0.49",
        ],
      },
      {
        kanji: "丨",
        paths: [
          "M52.25,8.5c1.56,1.56,1.75,2.75,1.75,5.25c0,0.85,0,51.58,0,74.38c0,4.98,0,8.62,0,10.12",
        ],
      },
      {
        kanji: "日",
        paths: [
          "M31.5,24.5c1.12,1.12,1.74,2.75,1.74,4.75c0,1.6-0.16,38.11-0.09,53.5c0.02,3.82,0.05,6.35,0.09,6.75",
          "M33.48,26c0.8-0.05,37.67-3.01,40.77-3.25c3.19-0.25,5,1.75,5,4.25c0,4-0.22,40.84-0.23,56c0,3.48,0,5.72,0,6",
          "M34.22,55.25c7.78-0.5,35.9-2.5,44.06-2.75",
          "M34.23,86.5c10.52-0.75,34.15-2.12,43.81-2.25",
        ],
      },
      {
        kanji: "木",
        paths: [
          "M19.5,39.86c2.45,0.57,5.23,0.8,8.04,0.57C40.75,39.38,63,36.5,79.78,36.15c2.8-0.06,4.54,0.1,7.34,0.5",
          "M51.75,10.5c1.19,1.19,2,3,2,5c0,8.65,0,55.15-0.14,74.75c-0.03,4.19-0.07,7.15-0.11,8.25",
          "M50.75,39.5c0,1.12-0.61,2.44-1.42,3.95C41.75,57.5,26.7,73.93,15.75,80.25",
          "M54.5,39c4.62,6,23,25.75,31.76,34.61c2.27,2.29,4.61,4.39,7.49,5.64",
        ],
      },
      {
        kanji: "休",
        paths: [
          "M35,16.5c0.25,1.75,0.25,4.25-0.88,6.8C28.91,35.01,22.37,46.02,10.5,60.29",
          "M26.28,42.5c0.72,1.25,1.26,3.48,1.26,4.75c0,12.75-0.07,29.88-0.26,42.25c-0.02,1.54-0.04,2.97-0.04,4.25",
          "M37.65,38.83c2.45,0.97,5.18,0.75,7.73,0.54c11.76-0.97,24.94-3.35,37.49-4.01c2.65-0.14,5.39-0.22,7.99,0.39",
          "M61.43,14c0.82,0.75,1.87,2.12,1.87,3.7c0,8.8,0.05,53.72-0.12,72.05c-0.03,2.88-0.06,4.91-0.08,5.75",
          "M62.43,38.32c0,2.18-1.1,4.31-1.9,6.04C54.57,57.4,44.96,71.84,35,78.75",
          "M64.12,38.08c4.45,8.37,16.21,25.33,24.99,33.19c1.96,1.76,4.35,4.18,6.9,5",
        ],
      },
      {
        kanji: "食",
        paths: [
          "M52.75,10.5c0.11,0.98-0.19,2.67-0.97,3.93C45,25.34,31.75,41.19,14,51.5",
          "M52.75,16.25c5.09,4.8,25.71,19.61,33.7,24.9c2.68,1.78,5.37,2.79,8.55,3.35",
          "M52.25,29.25c1,1,1.5,2.25,1.5,3.5c0,2,0,3,0,5.5",
          "M38,40c0.83,0.47,2.19,1,3.86,0.83c9.39-0.96,21.95-2.76,23.25-2.84c1.67-0.1,3.14,0.88,3.11,2.53C68.2,41.8,67,53.25,66.34,62.4c-0.07,0.94-0.13,1.36-0.13,1.99",
          "M40.83,51.73C47.25,51.25,59.5,50,66,49.75",
          "M40.69,63.9c7.04-0.52,16.55-1.62,24.6-2.04",
          "M38.25,40.25c1.12,1.12,1.5,2.62,1.5,4c0,9.12,0,43.62,0,47.25c0,4,1,4.88,4.12,2.88c2.93-1.87,6.75-5.25,10.88-8.38",
          "M74,64c0.25,1.25,0.09,2.57-0.75,3.5c-3.5,3.88-4.5,4.88-7.25,7.5",
          "M51.5,71C55.75,71,77,90,81,92.75c2.49,1.71,4.62,2.62,7.5,3.5",
        ],
      },
    ];

    const entries = REAL_KANJIVG_PATHS.map(({ kanji, paths }) => {
      const pathTags = paths.map((d) => `<path d="${d}"/>`).join("");
      return compileKanjiVgXml(
        `<svg viewBox="0 0 109 109"><g kvg:element="${kanji}">${pathTags}</g></svg>`,
        kanji,
      );
    });

    const pack = buildKanjiVgPack(entries, "1.0.0");
    expect(pack.coordSpace).toBe("bbox-100");

    // Verify all coordinates in strokeIndex are finite integers in [0, 100] (especially 一 and 丨)
    for (const item of pack.strokeIndex) {
      expect(item.vectors).toHaveLength(item.strokeCount);
      for (const stroke of item.vectors) {
        expect(stroke).toHaveLength(16);
        for (const [x, y] of stroke) {
          expect(Number.isFinite(x)).toBe(true);
          expect(Number.isFinite(y)).toBe(true);
          expect(Number.isInteger(x)).toBe(true);
          expect(Number.isInteger(y)).toBe(true);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(100);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(100);
        }
      }
    }

    for (const { kanji, paths } of REAL_KANJIVG_PATHS) {
      // Simulate user drawing on a 300px canvas: scale 2.1x + translate (+35, +22) + deterministic ±3px jitter
      const forwardDrawn: DrawnStroke[] = paths.map((d, sIdx) =>
        sampleSvgPathRaw(d, 16).map(([x, y], pIdx): [number, number] => {
          const jx = (((sIdx * 7 + pIdx * 3) % 7) - 3) * 0.9;
          const jy = (((sIdx * 5 + pIdx * 11) % 7) - 3) * 0.9;
          return [x * 2.1 + 35 + jx, y * 2.1 + 22 + jy];
        }),
      );

      const forwardResults = matchKanjiStrokes(forwardDrawn, pack.strokeIndex);
      const topForward = forwardResults[0];
      expect(topForward).toBeDefined();
      if (!topForward) throw new Error("expected forward match");
      expect(topForward.kanji).toBe(kanji);
      expect(Number.isFinite(topForward.score)).toBe(true);
      expect(topForward.score).toBeGreaterThan(0.85);

      const reversedDrawn: DrawnStroke[] = forwardDrawn.map((stroke) =>
        [...stroke].reverse(),
      );
      const reversedResults = matchKanjiStrokes(
        reversedDrawn,
        pack.strokeIndex,
      );
      const reversedMatch = reversedResults.find((r) => r.kanji === kanji);
      expect(reversedMatch).toBeDefined();
      if (!reversedMatch) throw new Error("expected reversed match");
      expect(Number.isFinite(reversedMatch.score)).toBe(true);
      expect(reversedMatch.score).toBeLessThan(topForward.score - 0.15);
    }
  });
});
