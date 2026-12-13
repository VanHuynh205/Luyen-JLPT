import { describe, expect, it } from "vitest";
import {
  ACTIVE_GATE_COUNT,
  DETAIL_STEP_IN_Z,
  GATE_SPACING_M,
  HORIZON_GATES,
  HORIZON_GATE_COUNT,
  TORII_GATES,
  TOTAL_VISUAL_GATES,
  getCorridorGateById,
  getCorridorGateByIndex,
  isQuickLookupPath,
  resolveAheadGateIndex,
  resolveCorridorHudInfo,
  resolveCorridorTarget,
  resolvePassingGateIndex,
} from "./corridorMap";

describe("corridorMap", () => {
  it("defines strictly 10 fixed non-overlapping corridor gates with 0 horizon gates", () => {
    expect(ACTIVE_GATE_COUNT).toBe(10);
    expect(HORIZON_GATE_COUNT).toBe(0);
    expect(TOTAL_VISUAL_GATES).toBe(10);
    expect(GATE_SPACING_M).toBe(10);
    expect(TORII_GATES).toHaveLength(10);
    expect(HORIZON_GATES).toHaveLength(0);

    const ids = new Set(TORII_GATES.map((g) => g.id));
    const paths = new Set(TORII_GATES.map((g) => g.path));
    const plaques = new Set(TORII_GATES.map((g) => g.hengaku));
    const zPositions = new Set(TORII_GATES.map((g) => g.z));

    expect(ids.size).toBe(10);
    expect(paths.size).toBe(10);
    expect(plaques.size).toBe(10);
    expect(zPositions.size).toBe(10);

    expect(Object.is(TORII_GATES[0].z, 0)).toBe(true);
    TORII_GATES.forEach((gate, idx) => {
      expect(gate.index).toBe(idx);
      expect(gate.number).toBe(idx + 1);
      expect(gate.exactNav).toBe(idx === 0);
      expect(gate.z).toBe(idx === 0 ? 0 : -idx * GATE_SPACING_M);
      expect(getCorridorGateByIndex(idx)).toBe(gate);
      expect(getCorridorGateById(gate.id)).toBe(gate);
    });
    expect(getCorridorGateByIndex(-3)).toBe(TORII_GATES[0]);
    expect(getCorridorGateByIndex(99)).toBe(TORII_GATES[9]);
    expect(getCorridorGateByIndex(Number.NaN)).toBe(TORII_GATES[0]);

    expect(TORII_GATES.map((g) => g.hengaku)).toEqual([
      "入口",
      "語",
      "漢",
      "文",
      "読",
      "自",
      "試",
      "帳",
      "進",
      "設",
    ]);
    expect(TORII_GATES.map((g) => g.labelVi)).toEqual([
      "Trang chủ",
      "Từ vựng",
      "Kanji",
      "Ngữ pháp",
      "Đọc hiểu",
      "Tự đọc",
      "Luyện đề",
      "Sổ tay",
      "Tiến độ",
      "Cài đặt",
    ]);
  });

  it("marks only Gate 6 (/luyen-de) as night-in-light-mode", () => {
    const nightGates = TORII_GATES.filter((g) => g.isNightInLightMode);
    expect(nightGates).toHaveLength(1);
    expect(nightGates[0].index).toBe(6);
    expect(nightGates[0].path).toBe("/luyen-de");
  });

  it("returns null for /tra-nhanh and its sub-paths", () => {
    expect(resolveCorridorTarget("/tra-nhanh")).toBeNull();
    expect(resolveCorridorTarget("/tra-nhanh/")).toBeNull();
    expect(resolveCorridorTarget("/tra-nhanh?q=%E6%BC%A2")).toBeNull();
    expect(resolveCorridorTarget("/tra-nhanh/popup")).toBeNull();
  });

  it("maps all 10 primary routes to their exact gate with isDetail=false", () => {
    const primaryRoutes: Array<[string, number]> = [
      ["/", 0],
      ["/tu-vung", 1],
      ["/kanji", 2],
      ["/ngu-phap", 3],
      ["/doc-hieu", 4],
      ["/tu-doc", 5],
      ["/luyen-de", 6],
      ["/so-tay", 7],
      ["/tien-do", 8],
      ["/tai-khoan", 9],
    ];

    for (const [path, expectedIndex] of primaryRoutes) {
      const target = resolveCorridorTarget(path);
      expect(target).not.toBeNull();
      expect(target?.gateIndex).toBe(expectedIndex);
      expect(target?.gate).toBe(TORII_GATES[expectedIndex]);
      expect(target?.isDetail).toBe(false);
      expect(target?.stepInZ).toBe(0);
      expect(target?.pathname).toBe(path);
    }
  });

  it("maps all 10 child/detail routes to their parent gate with stepInZ=-1.55", () => {
    const detailRoutes: Array<[string, number]> = [
      ["/kanji/tra-cuu", 2],
      ["/ngu-phap/so-sanh", 3],
      ["/ngu-phap/so-sanh/cmp-te-iru", 3],
      ["/ngu-phap/cach-chia", 3],
      ["/ngu-phap/kinh-ngu", 3],
      ["/ngu-phap/tu-dong-tha-dong", 3],
      ["/ngu-phap/n4-pattern-01", 3],
      ["/doc-hieu/passage-01", 4],
      ["/luyen-de/n4-mock-01", 6],
      ["/gioi-thieu", 9],
    ];

    for (const [path, expectedIndex] of detailRoutes) {
      const target = resolveCorridorTarget(path);
      expect(target).not.toBeNull();
      expect(target?.gateIndex).toBe(expectedIndex);
      expect(target?.gate).toBe(TORII_GATES[expectedIndex]);
      expect(target?.isDetail).toBe(true);
      expect(target?.stepInZ).toBe(DETAIL_STEP_IN_Z);
      expect(target?.pathname).toBe(path);
    }
  });

  it("normalizes trailing slashes, query strings, hashes, and falls back unknown routes to Gate 0", () => {
    const withQuery = resolveCorridorTarget("/tu-vung/?lesson=26#top");
    expect(withQuery?.gateIndex).toBe(1);
    expect(withQuery?.isDetail).toBe(false);
    expect(withQuery?.pathname).toBe("/tu-vung");

    const unknown = resolveCorridorTarget("/duong-dan-khong-ton-tai");
    expect(unknown?.gateIndex).toBe(0);
    expect(unknown?.isDetail).toBe(false);
    expect(unknown?.stepInZ).toBe(0);
    expect(unknown?.pathname).toBe("/duong-dan-khong-ton-tai");
  });

  it("matches /tra-nhanh and static route prefixes case-insensitively while preserving dynamic param casing", () => {
    expect(isQuickLookupPath("/TRA-NHANH")).toBe(true);
    expect(isQuickLookupPath("/Tra-Nhanh/foo")).toBe(true);
    expect(isQuickLookupPath("/kanji")).toBe(false);

    expect(resolveCorridorTarget("/TRA-NHANH")).toBeNull();
    expect(resolveCorridorTarget("/Tra-Nhanh/foo")).toBeNull();

    const kanjiTarget = resolveCorridorTarget("/KANJI");
    expect(kanjiTarget).not.toBeNull();
    expect(kanjiTarget?.gateIndex).toBe(2);
    expect(kanjiTarget?.gate.id).toBe("kanji");
    expect(kanjiTarget?.isDetail).toBe(false);
    expect(kanjiTarget?.pathname).toBe("/KANJI");

    const grammarDetail = resolveCorridorTarget("/NGU-PHAP/N4-01");
    expect(grammarDetail).not.toBeNull();
    expect(grammarDetail?.gateIndex).toBe(3);
    expect(grammarDetail?.gate.id).toBe("grammar");
    expect(grammarDetail?.isDetail).toBe(true);
    expect(grammarDetail?.stepInZ).toBe(DETAIL_STEP_IN_Z);
    expect(grammarDetail?.pathname).toBe("/NGU-PHAP/N4-01");
  });

  it("decodes percent-encoded first route segments and handles malformed encodings safely", () => {
    expect(isQuickLookupPath("/tr%61-nhanh")).toBe(true);
    expect(resolveCorridorTarget("/tr%61-nhanh")).toBeNull();

    expect(isQuickLookupPath("//tr%61-nhanh")).toBe(true);
    expect(resolveCorridorTarget("//tr%61-nhanh")).toBeNull();
    expect(isQuickLookupPath("///tra-nhanh/sub")).toBe(true);
    expect(resolveCorridorTarget("///tra-nhanh/sub")).toBeNull();

    expect(isQuickLookupPath("/tr%61-nhanh/sub")).toBe(true);
    expect(resolveCorridorTarget("/tr%61-nhanh/sub")).toBeNull();

    const encodedKanji = resolveCorridorTarget("/%6Banji");
    expect(encodedKanji).not.toBeNull();
    expect(encodedKanji?.gateIndex).toBe(2);
    expect(encodedKanji?.gate.id).toBe("kanji");
    expect(encodedKanji?.isDetail).toBe(false);
    expect(encodedKanji?.stepInZ).toBe(0);
    expect(encodedKanji?.pathname).toBe("/%6Banji");

    const encodedGrammarDetail = resolveCorridorTarget("/NGU-%70HAP/N4-01");
    expect(encodedGrammarDetail).not.toBeNull();
    expect(encodedGrammarDetail?.gateIndex).toBe(3);
    expect(encodedGrammarDetail?.gate.id).toBe("grammar");
    expect(encodedGrammarDetail?.isDetail).toBe(true);
    expect(encodedGrammarDetail?.stepInZ).toBe(DETAIL_STEP_IN_Z);
    expect(encodedGrammarDetail?.pathname).toBe("/NGU-%70HAP/N4-01");

    expect(isQuickLookupPath("/%E0%A4%A")).toBe(false);
    const malformed = resolveCorridorTarget("/%E0%A4%A");
    expect(malformed).not.toBeNull();
    expect(malformed?.gateIndex).toBe(0);
    expect(malformed?.isDetail).toBe(false);
    expect(malformed?.stepInZ).toBe(0);
    expect(malformed?.pathname).toBe("/%E0%A4%A");
  });

  it("derives exact HUD labels and ahead-gate cues across all 10 gates and during travel", () => {
    const homeHud = resolveCorridorHudInfo(0, 0, "idle");
    expect(homeHud.primaryLabel).toBe("Cổng 1 · 入口 · Trang chủ");
    expect(homeHud.secondaryLabel).toBe("Trước mặt: Cổng 1 · 入口");
    expect(homeHud.aheadGate?.index).toBe(0);

    const kanjiHud = resolveCorridorHudInfo(2, 2, "idle");
    expect(kanjiHud.primaryLabel).toBe("Cổng 3 · 漢 · Kanji");
    expect(kanjiHud.secondaryLabel).toBe("Trước mặt: Cổng 3 · 漢");
    expect(kanjiHud.aheadGate?.index).toBe(2);

    const progressHud = resolveCorridorHudInfo(8, 8, "idle");
    expect(progressHud.primaryLabel).toBe("Cổng 9 · 進 · Tiến độ");
    expect(progressHud.secondaryLabel).toBe("Trước mặt: Cổng 9 · 進");
    expect(progressHud.aheadGate?.index).toBe(8);

    const settingsHud = resolveCorridorHudInfo(9, 9, "idle");
    expect(settingsHud.primaryLabel).toBe("Cổng 10 · 設 · Cài đặt");
    expect(settingsHud.secondaryLabel).toBe("Trước mặt: Cổng 10 · 設");
    expect(settingsHud.aheadGate?.index).toBe(9);

    const travelingHud = resolveCorridorHudInfo(6, 3, "traveling");
    expect(travelingHud.primaryLabel).toBe("Cổng 7 · 試 · Luyện đề");
    expect(travelingHud.secondaryLabel).toBe("Đang qua Cổng 4 · 文");
  });

  it("resolves passing gate index direction-aware for forward and reverse travel without 10m early jump", () => {
    // Forward (-Z): crossing plane z = -60 switches from Gate 6 (5) -> Gate 7 (6).
    expect(resolvePassingGateIndex(8.4, "forward")).toBe(0);
    expect(resolvePassingGateIndex(-11.6, "forward")).toBe(1);
    expect(resolvePassingGateIndex(-59.5, "forward")).toBe(5);
    expect(resolvePassingGateIndex(-60.1, "forward")).toBe(6);
    expect(resolvePassingGateIndex(-91.6, "forward")).toBe(9);

    // Reverse (+Z): backing past Gate 7 (-60) to -59.5 stays at Gate 7 (6) until reaching Gate 6 (-50).
    expect(resolvePassingGateIndex(-59.5, "backward")).toBe(6);
    expect(resolvePassingGateIndex(-50.5, "backward")).toBe(6);
    expect(resolvePassingGateIndex(-49.9, "backward")).toBe(5);
    expect(resolvePassingGateIndex(-19.9, "backward")).toBe(2);
    expect(resolvePassingGateIndex(-9.9, "backward")).toBe(1);
    expect(resolvePassingGateIndex(0.1, "backward")).toBe(0);
    expect(resolvePassingGateIndex(-89.9, "backward")).toBe(9);

    // At rest ("none"): every resting stop maps to its own gate.
    expect(resolvePassingGateIndex(8.4, "none")).toBe(0);
    expect(resolvePassingGateIndex(-11.6, "none")).toBe(1);
    expect(resolvePassingGateIndex(-61.6, "none")).toBe(6);
    expect(resolvePassingGateIndex(-91.6, "none")).toBe(9);
  });

  it("resolves the exact gate plaque standing ahead along -Z for any cameraZ", () => {
    expect(resolveAheadGateIndex(8.4)).toBe(0);
    expect(resolveAheadGateIndex(0.2)).toBe(0);
    expect(resolveAheadGateIndex(-0.1)).toBe(1);
    expect(resolveAheadGateIndex(-11.6)).toBe(2);
    expect(resolveAheadGateIndex(-57.4)).toBe(6);
    expect(resolveAheadGateIndex(-60.1)).toBe(7);
    expect(resolveAheadGateIndex(-87.4)).toBe(9);
    expect(resolveAheadGateIndex(-90.1)).toBeNull();
    expect(resolveAheadGateIndex(-91.6)).toBeNull();
  });

  it("keeps arriving HUD anchored on the geometrically visible gate ahead", () => {
    // Approaching Gate 7 (z=-60, stop -51.6) at z=-51.0: Gate 7 is ahead, NOT Gate 8!
    const beforeGate7 = resolveCorridorHudInfo(6, 5, "arriving", -51.0);
    expect(beforeGate7.currentGate.index).toBe(6);
    expect(beforeGate7.passingGate.index).toBe(5);
    expect(beforeGate7.aheadGate?.index).toBe(6);
    expect(beforeGate7.secondaryLabel).toBe("Trước mặt: Cổng 7 · 試");
    expect(beforeGate7.secondaryLabel).not.toContain("8");

    // Same guard even when cameraZ is omitted.
    const beforeGate7NoZ = resolveCorridorHudInfo(6, 5, "arriving");
    expect(beforeGate7NoZ.aheadGate?.index).toBe(6);
    expect(beforeGate7NoZ.secondaryLabel).toBe("Trước mặt: Cổng 7 · 試");

    // Approaching Gate 10 (z=-90, stop -81.6) at z=-81.0: Gate 10 stands ahead, NOT "Cuối hành lang"!
    const beforeGate10 = resolveCorridorHudInfo(9, 8, "arriving", -81.0);
    expect(beforeGate10.aheadGate?.index).toBe(9);
    expect(beforeGate10.secondaryLabel).toBe("Trước mặt: Cổng 10 · 設");
    expect(beforeGate10.secondaryLabel).not.toBe("Cuối hành lang");

    // Reverse arrival to Gate 2 (stop -1.6) at z=-4.0: already in front of Gate 2 (-10), Gate 2 stands ahead.
    const reverseToGate2 = resolveCorridorHudInfo(1, 1, "arriving", -4.0);
    expect(reverseToGate2.currentGate.index).toBe(1);
    expect(reverseToGate2.aheadGate?.index).toBe(1);
    expect(reverseToGate2.secondaryLabel).toBe("Trước mặt: Cổng 2 · 語");
  });
});
