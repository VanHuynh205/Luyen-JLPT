import type { VocabWord } from "@/core/content/types";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Flashcard } from "./Flashcard";

const SAMPLE_WORD: VocabWord = {
  id: "v-test-1",
  lesson: 26,
  section: "hội thoại",
  word: "探します",
  reading: "さがします",
  meaning: "tìm kiếm",
};

describe("Flashcard PitchBadge rendering", () => {
  it("omits PitchBadge when pitchAccent is undefined (no fake Heiban [0])", () => {
    const html = renderToStaticMarkup(
      <Flashcard
        word={SAMPLE_WORD}
        status="none"
        flipped={true}
        onFlip={() => undefined}
      />,
    );
    expect(html).not.toContain('data-ocid="flashcard.pitch_badge"');
  });

  it("renders PitchBadge when pitchAccent is explicitly provided (including 0)", () => {
    const heibanHtml = renderToStaticMarkup(
      <Flashcard
        word={SAMPLE_WORD}
        status="none"
        flipped={true}
        pitchAccent={0}
        onFlip={() => undefined}
      />,
    );
    expect(heibanHtml).toContain('data-ocid="flashcard.pitch_badge"');
    expect(heibanHtml).toContain("[0]");

    const nakadakaHtml = renderToStaticMarkup(
      <Flashcard
        word={SAMPLE_WORD}
        status="none"
        flipped={true}
        pitchAccent={2}
        onFlip={() => undefined}
      />,
    );
    expect(nakadakaHtml).toContain('data-ocid="flashcard.pitch_badge"');
    expect(nakadakaHtml).toContain("[2]");
  });
});
