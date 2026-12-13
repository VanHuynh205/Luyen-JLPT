import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AboutPage from "./AboutPage";

const EXPECTED_URLS = [
  "https://www.edrdg.org/wiki/index.php/KANJIDIC_Project",
  "https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project",
  "https://github.com/scriptin/jmdict-simplified",
  "https://malindo.aa-ken.jp/TUFSOpenLgResources.html",
  "https://github.com/matbahasa/TALPCo",
  "https://github.com/kanjialive/kanji-data-media",
  "https://github.com/mifunetoshiro/kanjium",
  "https://kanjivg.tagaini.net/",
  "https://www.edrdg.org/pub/Nihongo/",
  "https://vi.wiktionary.org/",
  "https://kaikki.org/viwiktionary/",
  "https://clrd.ninjal.ac.jp/unidic/",
  "https://www.unicode.org/reports/tr38/#kVietnamese",
  "https://www.tanos.co.uk/jlpt/",
  "https://creativecommons.org/licenses/by-sa/4.0/",
  "https://creativecommons.org/licenses/by-sa/3.0/",
  "https://creativecommons.org/licenses/by/4.0/",
  "https://polyhaven.com/",
  "https://creativecommons.org/publicdomain/zero/1.0/",
  "https://github.com/VanHuynh205/Luyen-JLPT/releases",
];

type RenderedLink = {
  href: string;
  className: string;
  label: string;
};

function extractLinks(html: string): RenderedLink[] {
  const links: RenderedLink[] = [];
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(anchorPattern)) {
    const attrs = match[1] ?? "";
    const rawLabel = match[2] ?? "";
    const hrefMatch = /\bhref="([^"]+)"/.exec(attrs);
    const classMatch = /\bclass="([^"]*)"/.exec(attrs);
    if (!hrefMatch) continue;
    links.push({
      href: hrefMatch[1],
      className: classMatch?.[1] ?? "",
      label: rawLabel.replace(/<[^>]+>/g, "").trim(),
    });
  }
  return links;
}

describe("AboutPage", () => {
  it("renders the exact 20 external URLs with min-h-11 and no duplicates", () => {
    const html = renderToStaticMarkup(<AboutPage />);
    const links = extractLinks(html);
    const hrefs = links.map((link) => link.href);

    expect(links).toHaveLength(20);
    expect(new Set(hrefs).size).toBe(20);
    expect([...hrefs].sort()).toEqual([...EXPECTED_URLS].sort());

    for (const link of links) {
      expect(link.className.split(/\s+/)).toContain("min-h-11");
    }
  });

  it("preserves exact accessible link names asserted by web E2E tests", () => {
    const html = renderToStaticMarkup(<AboutPage />);
    const links = extractLinks(html);

    expect(links).toContainEqual(
      expect.objectContaining({
        label: "Nguồn KANJIDIC2",
        href: "https://www.edrdg.org/wiki/index.php/KANJIDIC_Project",
      }),
    );
    expect(links).toContainEqual(
      expect.objectContaining({
        label: "Giấy phép CC BY-SA 4.0",
        href: "https://creativecommons.org/licenses/by-sa/4.0/",
      }),
    );
  });

  it("removes IPADIC and KanjiDictVN references and documents settled open sources", () => {
    const html = renderToStaticMarkup(<AboutPage />);

    expect(html).not.toMatch(/ipadic|kanjidictvn/i);
    expect(html).toContain("accents.txt");
    expect(html).toContain("r20260714");
    expect(html).toContain("Kanji alive");
    expect(html).toContain("TUFS");
    expect(html).toContain("TALPCo");
    expect(html).toContain("UniDic CWJ 2.1.2");
    expect(html).toContain("NAIST-jdic 0.6.3b");
    expect(html).toContain("RADKFILE");
    expect(html).toContain("KRADFILE");
    expect(html).toContain("vi.wiktionary.org");
    expect(html).toContain("Kaikki");
    expect(html).toContain("kVietnamese");
    expect(html).toContain("Tanos");
    expect(html).toContain("CC-BY");
    expect(html).toContain("Poly Haven");
    expect(html).toContain("stone_pavers");
    expect(html).toContain("greenwich_park");
    expect(html).toContain("moonlit_golf");
    expect(html).toContain("VOICEVOX Nemo");
  });
});
