import { describe, expect, it } from "vitest";
import {
  buildClozeDedupeKey,
  buildDeterministicUuidV4,
  extractSentenceCloze,
} from "./extract";

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("extractSentenceCloze", () => {
  it("extracts exact Japanese sentence delimited by 。！？ and replaces target word with 【 ___ 】", () => {
    const payload = extractSentenceCloze({
      fullText:
        "昨日、駅で友達に会いました。一緒に図書館へ行きました。楽しかったです。",
      targetWord: "図書館",
      targetReading: "としょかん",
      hanViet: "ĐỒ THƯ QUÁN",
      meaningVi: "thư viện",
      sentenceTranslationVi: "Chúng tôi cùng nhau đi đến thư viện.",
      sourceLabel: "N4 Đề 02 · Câu 14",
    });
    expect(payload.sentenceJa).toBe("一緒に図書館へ行きました。");
    expect(payload.clozeJa).toBe("一緒に【 ___ 】へ行きました。");
    expect(payload.targetWord).toBe("図書館");
    expect(payload.targetReading).toBe("としょかん");
    expect(payload.hanViet).toBe("ĐỒ THƯ QUÁN");
    expect(payload.meaningVi).toBe("thư viện");
    expect(payload.sentenceTranslationVi).toBe(
      "Chúng tôi cùng nhau đi đến thư viện.",
    );
    expect(payload.sourceLabel).toBe("N4 Đề 02 · Câu 14");
  });

  it("strips ruby markup {漢字|かんじ} and [[underline]] cleanly before cloze masking", () => {
    const payload = extractSentenceCloze({
      fullText: "毎日{日本語|にほんご}を[[{勉強|べんきょう}]]します。",
      targetWord: "勉強",
      meaningVi: "học tập",
      sourceLabel: "Đọc hiểu 01",
    });
    expect(payload.sentenceJa).toBe("毎日日本語を勉強します。");
    expect(payload.clozeJa).toBe("毎日日本語を【 ___ 】します。");
  });

  it("selects the sentence and occurrence nearest to offsetHint when targetWord repeats", () => {
    const fullText = "本を読みます。友達も本を買いました。本が好きです。";
    const secondIdx = fullText.indexOf("本", 5);
    const payload = extractSentenceCloze({
      fullText,
      targetWord: "本",
      offsetHint: secondIdx,
      meaningVi: "sách",
      sourceLabel: "Đọc hiểu 02",
    });
    expect(payload.sentenceJa).toBe("友達も本を買いました。");
    expect(payload.clozeJa).toBe("友達も【 ___ 】を買いました。");
  });

  it("caps extracted sentence and cloze to 400 chars and keeps JSON payload <= 4096 bytes", () => {
    const longPrefix = "あ".repeat(300);
    const longSuffix = "い".repeat(300);
    const payload = extractSentenceCloze({
      fullText: `${longPrefix}図書館${longSuffix}。`,
      targetWord: "図書館",
      meaningVi: "thư viện",
      sourceLabel: "Đọc hiểu dài",
    });
    expect([...payload.sentenceJa].length).toBeLessThanOrEqual(400);
    expect([...payload.clozeJa].length).toBeLessThanOrEqual(400);
    expect(payload.clozeJa).toContain("【 ___ 】");
    const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
    expect(bytes).toBeLessThanOrEqual(4096);
  });

  it("builds deterministic dedupe keys and UUIDv4 IDs for identical sentence + targetWord", () => {
    const keyA = buildClozeDedupeKey("一緒に図書館へ行きました。", "図書館");
    const keyB = buildClozeDedupeKey("一緒に図書館へ行きました。", "図書館");
    const keyC = buildClozeDedupeKey("一緒に図書館へ行きました。", "一緒");
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(keyA.length).toBeLessThanOrEqual(128);

    const idA = buildDeterministicUuidV4(keyA);
    const idB = buildDeterministicUuidV4(keyB);
    expect(idA).toBe(idB);
    expect(UUID_V4_RE.test(idA)).toBe(true);
  });
});
