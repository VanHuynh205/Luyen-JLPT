import type { RadicalsEdrdgPack } from "@/core/kanji/radicalsTypes";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  RadicalLookupPanel,
  groupComponentsByStrokes,
  toggleComponentSymbol,
} from "./RadicalLookupPanel";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const samplePack: RadicalsEdrdgPack = {
  version: "1.0.0",
  license: "CC-BY-SA-4.0",
  source: "EDRDG RADKFILE/KRADFILE Part 1",
  attribution: "EDRDG RADKFILE/KRADFILE Part 1 (CC-BY-SA-4.0)",
  components: [
    {
      symbol: "口",
      strokes: 3,
      kanji: ["吃", "古", "名"],
    },
    {
      symbol: "ノ",
      strokes: 1,
      kanji: ["千", "年"],
      isKatakanaSubstitute: true,
      noteVi: "Ký hiệu Katakana thay thế cho nét phẩy (丿) trong RADKFILE.",
    },
    {
      symbol: "マ",
      strokes: 2,
      kanji: ["勇", "通"],
      isKatakanaSubstitute: true,
      noteVi: "Ký hiệu Katakana thay thế cho nét móc trên (龴) trong RADKFILE.",
    },
    {
      symbol: "木",
      strokes: 4,
      kanji: ["休", "本", "校"],
    },
  ],
};

describe("RadicalLookupPanel (TK-17)", () => {
  it('renders heading "Thành phần tra cứu" without forbidden "214 bộ thủ" or "Khang Hi" terms', () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).not.toMatch(/214\s*bộ\s*thủ/i);
    expect(html).not.toMatch(/khang\s*hi/i);
    expect(html).toContain("min-h-11");
  });

  it("groups components by stroke count ascending and shows Vietnamese Katakana substitute notes", () => {
    const grouped = groupComponentsByStrokes(samplePack.components);
    expect(grouped.map((g) => g.strokes)).toEqual([1, 2, 3, 4]);

    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={["ノ"]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain("1 nét");
    expect(html).toContain("2 nét");
    expect(html).toContain("3 nét");
    expect(html).toContain("4 nét");
    expect(html).toContain(
      "Ký hiệu Katakana thay thế cho nét phẩy (丿) trong RADKFILE.",
    );
    expect(html).toContain(
      "Ký hiệu Katakana thay thế cho nét móc trên (龴) trong RADKFILE.",
    );
  });

  it("supports multi-component selection toggling and renders clear-selection button", () => {
    let selected: string[] = [];
    selected = toggleComponentSymbol(selected, "口");
    expect(selected).toEqual(["口"]);
    selected = toggleComponentSymbol(selected, "木");
    expect(selected).toEqual(["口", "木"]);
    selected = toggleComponentSymbol(selected, "口");
    expect(selected).toEqual(["木"]);

    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={["口", "木"]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={samplePack}
      />,
    );

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Đã chọn 2 thành phần");
    expect(html).toContain("Xóa chọn");
  });

  it("renders graceful notice with link to /tai-khoan and never crashes when pack is absent", () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
        initialPack={null}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).not.toMatch(/214\s*bộ\s*thủ/i);
    expect(html).not.toMatch(/khang\s*hi/i);
    expect(html).toContain('href="/tai-khoan"');
    expect(html).toContain("radicals-edrdg");
    expect(html).toContain("min-h-11");
  });

  it("renders dynamic loading state when initialPack is omitted without static component data", () => {
    const html = renderToStaticMarkup(
      <RadicalLookupPanel
        selectedSymbols={[]}
        onToggleSymbol={vi.fn()}
        onClearSelection={vi.fn()}
      />,
    );

    expect(html).toContain("Thành phần tra cứu");
    expect(html).toContain("Đang tải thành phần tra cứu");
    expect(html).not.toContain("1 nét");
  });
});
