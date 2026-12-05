import { describe, expect, it } from "vitest";
import {
  ANKI_IMPORT_LIMITS,
  exportNotebookAnki,
  neutralizeFormulaCell,
  parseAnkiImportBytes,
  stripHtmlToPlainText,
} from "./ankiCodec";

describe("ankiCodec security & Anki compatibility (SEC-T11)", () => {
  it("neutralizes leading formula triggers (=, +, -, @, tab, CR) even after leading spaces", () => {
    expect(neutralizeFormulaCell("=1+1")).toBe("'=1+1");
    expect(neutralizeFormulaCell("  +cmd|' /C calc'!A0")).toBe(
      "'  +cmd|' /C calc'!A0",
    );
    expect(neutralizeFormulaCell("-2+3")).toBe("'-2+3");
    expect(neutralizeFormulaCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutralizeFormulaCell("\t1+1")).toBe("'\t1+1");
    expect(neutralizeFormulaCell("\r1+1")).toBe("'\r1+1");
    expect(neutralizeFormulaCell("thư viện")).toBe("thư viện");
  });

  it("adds UTF-8 BOM on CSV export and escapes tabs/newlines on TSV export", () => {
    const item = {
      id: "1",
      owner: "u1",
      notebookId: "n1",
      itemType: "vocab" as const,
      front: "食べる",
      reading: "たべる",
      hanViet: "THỰC",
      meaning: "=ăn\tngon\ncơm",
      note: "+ghi chú",
      payload: {},
      updatedAt: "2026-11-27T00:00:00Z",
    };
    const csv = exportNotebookAnki([item], "csv", "minna-n4");
    expect(csv.content.startsWith("\uFEFF")).toBe(true);
    expect(csv.content).toContain("'=ăn");
    expect(csv.content).toContain("'+ghi chú");

    const tsv = exportNotebookAnki([item], "tsv", "minna-n4");
    const lines = tsv.content.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1].split("\t")).toHaveLength(7);
  });

  it("strips HTML tags, blocks prototype pollution JSON, rejects >5MB, >5000 rows, >1000-char cells, and invalid UTF-8", () => {
    expect(
      stripHtmlToPlainText('<b>ăn</b><img src=x onerror="alert(1)">'),
    ).toBe("ăn");

    const polluted = new TextEncoder().encode(
      '{"__proto__":{"polluted":true},"items":[{"front":"猫","reading":"ねこ","meaning":"<i>mèo</i>"}]}',
    );
    const jsonRes = parseAnkiImportBytes(polluted, "json");
    expect(jsonRes.ok).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    if (jsonRes.ok) expect(jsonRes.value[0].meaning).toBe("mèo");

    const oversized = new Uint8Array(ANKI_IMPORT_LIMITS.maxBytes + 1);
    const sizeRes = parseAnkiImportBytes(oversized, "tsv");
    expect(sizeRes.ok).toBe(false);
    if (!sizeRes.ok) expect(sizeRes.error.code).toBe("too-large");

    const badUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
    const utf8Res = parseAnkiImportBytes(badUtf8, "csv");
    expect(utf8Res.ok).toBe(false);
    if (!utf8Res.ok) expect(utf8Res.error.code).toBe("invalid-utf8");

    const tooManyLines = new TextEncoder().encode(
      Array.from(
        { length: ANKI_IMPORT_LIMITS.maxRows + 1 },
        (_, i) => `語${i}\tnghĩa ${i}`,
      ).join("\n"),
    );
    const rowsRes = parseAnkiImportBytes(tooManyLines, "tsv");
    expect(rowsRes.ok).toBe(false);
    if (!rowsRes.ok) expect(rowsRes.error.code).toBe("too-many-rows");

    const longCell = new TextEncoder().encode(
      `猫\t${"a".repeat(ANKI_IMPORT_LIMITS.maxCellChars + 1)}`,
    );
    const cellRes = parseAnkiImportBytes(longCell, "tsv");
    expect(cellRes.ok).toBe(false);
    if (!cellRes.ok) expect(cellRes.error.code).toBe("cell-too-long");
  });

  it("round-trips exported TSV, CSV, and JSON notebooks", () => {
    const item = {
      id: "1",
      owner: "u1",
      notebookId: "n1",
      itemType: "kanji" as const,
      front: "届ける",
      reading: "とどける",
      hanViet: "GIỚI",
      meaning: "giao đến, gửi đến",
      note: "Bài 38",
      payload: { example: "荷物を届ける" },
      updatedAt: "2026-11-27T00:00:00Z",
    };

    for (const fmt of ["tsv", "csv", "json"] as const) {
      const exported = exportNotebookAnki([item], fmt, "minna-n4");
      const parsed = parseAnkiImportBytes(
        new TextEncoder().encode(exported.content),
        fmt,
      );
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toHaveLength(1);
        expect(parsed.value[0].front).toBe("届ける");
        expect(parsed.value[0].reading).toBe("とどける");
        expect(parsed.value[0].hanViet).toBe("GIỚI");
        expect(parsed.value[0].meaning).toBe("giao đến, gửi đến");
      }
    }
  });

  it("preserves sanitized Cloze payload fields on JSON import and enforces the 4096-byte payload cap", () => {
    const clozeItem = {
      id: "cloze-1",
      owner: "u1",
      notebookId: "n1",
      itemType: "cloze" as const,
      front: "荷物を___。",
      reading: "とどける",
      hanViet: "GIỚI",
      meaning: "giao đến",
      note: "Bài 38",
      payload: {
        example: "<b>荷物を届ける</b>",
        sentenceJa: "明日荷物を届けます。",
        clozeJa: "明日荷物を{{c1::届けます}}。",
        targetWord: "届ける",
        targetReading: "とどける",
        hanViet: "GIỚI",
        meaningVi: "giao đến",
        sentenceTranslationVi: "Ngày mai tôi sẽ giao hành lý.",
        sourceLabel: "Minna N4 Bài 38",
        audioKey: "audio/n4/l38-01.mp3",
        ignoredField: "should-be-dropped",
      },
      updatedAt: "2026-11-27T00:00:00Z",
    };

    const exported = exportNotebookAnki([clozeItem], "json", "cloze-deck");
    const parsed = parseAnkiImportBytes(
      new TextEncoder().encode(exported.content),
      "json",
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value[0].itemType).toBe("cloze");
      expect(parsed.value[0].payload).toEqual({
        example: "荷物を届ける",
        sentenceJa: "明日荷物を届けます。",
        clozeJa: "明日荷物を{{c1::届けます}}。",
        targetWord: "届ける",
        targetReading: "とどける",
        hanViet: "GIỚI",
        meaningVi: "giao đến",
        sentenceTranslationVi: "Ngày mai tôi sẽ giao hành lý.",
        sourceLabel: "Minna N4 Bài 38",
        audioKey: "audio/n4/l38-01.mp3",
      });
    }

    // Multi-byte Japanese strings across all 10 fields would exceed 4096 bytes if uncapped
    const bigJa = "あ".repeat(350); // 1050 bytes each in UTF-8
    const oversizedPayloadJson = JSON.stringify({
      version: 1,
      items: [
        {
          itemType: "cloze",
          front: "テスト",
          meaning: "kiểm tra",
          payload: {
            example: bigJa,
            sentenceJa: bigJa,
            clozeJa: bigJa,
            targetWord: bigJa,
            targetReading: bigJa,
            hanViet: bigJa,
            meaningVi: bigJa,
            sentenceTranslationVi: bigJa,
            sourceLabel: bigJa,
            audioKey: bigJa,
          },
        },
      ],
    });
    const capped = parseAnkiImportBytes(
      new TextEncoder().encode(oversizedPayloadJson),
      "json",
    );
    expect(capped.ok).toBe(true);
    if (capped.ok) {
      const payloadBytes = new TextEncoder().encode(
        JSON.stringify(capped.value[0].payload),
      ).byteLength;
      expect(payloadBytes).toBeLessThanOrEqual(4096);
      expect(Object.keys(capped.value[0].payload).length).toBeGreaterThan(0);
    }
  });
});
