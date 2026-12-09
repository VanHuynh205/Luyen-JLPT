import { PitchBadge } from "@/components/audio/PitchBadge";
import type { SpeakButtonProps } from "@/components/audio/SpeakButton";
import {
  type PitchEntry,
  normalizePitchLookupKey,
  parsePitchEntry,
} from "@/core/audio/pitch";
import type { VocabWord } from "@/core/content/types";
import type { ExtensionPackId } from "@/core/extensions/types";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Flashcard } from "./Flashcard";

const capturedSpeakProps: SpeakButtonProps[] = [];

vi.mock("@/components/audio/SpeakButton", () => ({
  SpeakButton: (props: SpeakButtonProps) => {
    capturedSpeakProps.push(props);
    return (
      <button
        type="button"
        data-ocid={props.ocid}
        data-pack-id={props.packId}
        data-entry-key={props.entryKey}
      >
        speak
      </button>
    );
  },
}));

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => ({ mode: "full" }),
}));

const sampleWord: VocabWord = {
  id: "n3-v042",
  lesson: 1,
  section: "từ chính",
  word: "経験",
  reading: "けいけん",
  meaning: "kinh nghiệm",
};

beforeEach(() => {
  capturedSpeakProps.length = 0;
});

const PITCH_SAMPLE_WORD: VocabWord = {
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
        word={PITCH_SAMPLE_WORD}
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
        word={PITCH_SAMPLE_WORD}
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
        word={PITCH_SAMPLE_WORD}
        status="none"
        flipped={true}
        pitchAccent={2}
        onFlip={() => undefined}
      />,
    );
    expect(nakadakaHtml).toContain('data-ocid="flashcard.pitch_badge"');
    expect(nakadakaHtml).toContain("[2]");
  });

  it("renders dictionary-form PitchEntry with Dạng từ điển label and dictReading contour", () => {
    const mimasuWord: VocabWord = {
      id: "v-test-mimasu",
      lesson: 26,
      section: "từ chính",
      word: "見ます",
      reading: "みます",
      meaning: "xem",
    };
    const dictEntry: PitchEntry = {
      downsteps: [1],
      source: "kanjium",
      matchType: "dictionary-form",
      dictWord: "見る",
      dictReading: "みる",
    };

    const html = renderToStaticMarkup(
      <Flashcard
        word={mimasuWord}
        status="none"
        flipped={true}
        pitchAccent={dictEntry}
        onFlip={() => undefined}
      />,
    );

    expect(html).toContain('data-ocid="flashcard.pitch_badge"');
    expect(html).toContain("Dạng từ điển · 見る");
    expect(html).toContain("[1]");
    expect(html).toContain("dạng từ điển 見る (みる)");
    // Contour must be drawn on dictReading "みる", not surface "みます"
    expect(html).toContain(">み</span>");
    expect(html).toContain(">る</span>");
    expect(html).not.toContain(">ま</span>");
    expect(html).not.toContain(">す</span>");
  });

  it("keeps PitchBadge backward compatible and supports dictionary-form directly", () => {
    const legacyHtml = renderToStaticMarkup(
      <PitchBadge reading="はし" downstep={1} />,
    );
    expect(legacyHtml).toContain('data-ocid="audio.pitch_badge"');
    expect(legacyHtml).toContain("[1]");
    expect(legacyHtml).not.toContain("Dạng từ điển");

    const dictHtml = renderToStaticMarkup(
      <PitchBadge
        reading="みます"
        downstep={1}
        matchType="dictionary-form"
        dictWord="見る"
        dictReading="みる"
      />,
    );
    expect(dictHtml).toContain("Dạng từ điển · 見る");
    expect(dictHtml).toContain("[1]");
    expect(dictHtml).toContain(">る</span>");
  });

  it("separates homographs strictly by word|reading key (開く|あく vs 開く|ひらく)", () => {
    const rawPack: Record<string, unknown> = {
      "開く|あく": { downsteps: [0], source: "kanjium", matchType: "exact" },
      "開く|ひらく": { downsteps: [2], source: "kanjium", matchType: "exact" },
    };
    const lookup = new Map<string, PitchEntry>();
    for (const [rawKey, rawValue] of Object.entries(rawPack)) {
      const parsed = parsePitchEntry(rawValue);
      if (!parsed) continue;
      const sep = rawKey.indexOf("|");
      const key =
        sep >= 0
          ? normalizePitchLookupKey(rawKey.slice(0, sep), rawKey.slice(sep + 1))
          : rawKey;
      lookup.set(key, parsed);
    }

    const akuWord: VocabWord = {
      id: "v-homograph-1",
      lesson: 29,
      section: "từ chính",
      word: "開く",
      reading: "あく",
      meaning: "mở (tự động từ)",
    };
    const hirakuWord: VocabWord = {
      id: "v-homograph-2",
      lesson: 29,
      section: "từ chính",
      word: "開く",
      reading: "ひらく",
      meaning: "mở, tổ chức",
    };
    const unknownReadingWord: VocabWord = {
      id: "v-homograph-3",
      lesson: 29,
      section: "từ chính",
      word: "開く",
      reading: "あける",
      meaning: "mở (tha động từ)",
    };

    const akuHtml = renderToStaticMarkup(
      <Flashcard
        word={akuWord}
        status="none"
        flipped={true}
        pitchAccent={lookup.get(
          normalizePitchLookupKey(akuWord.word, akuWord.reading),
        )}
        onFlip={() => undefined}
      />,
    );
    expect(akuHtml).toContain("[0]");
    expect(akuHtml).not.toContain("[2]");

    const hirakuHtml = renderToStaticMarkup(
      <Flashcard
        word={hirakuWord}
        status="none"
        flipped={true}
        pitchAccent={lookup.get(
          normalizePitchLookupKey(hirakuWord.word, hirakuWord.reading),
        )}
        onFlip={() => undefined}
      />,
    );
    expect(hirakuHtml).toContain("[2]");
    expect(hirakuHtml).not.toContain("[0]");

    const unknownHtml = renderToStaticMarkup(
      <Flashcard
        word={unknownReadingWord}
        status="none"
        flipped={true}
        pitchAccent={lookup.get(
          normalizePitchLookupKey(
            unknownReadingWord.word,
            unknownReadingWord.reading,
          ),
        )}
        onFlip={() => undefined}
      />,
    );
    expect(unknownHtml).not.toContain('data-ocid="flashcard.pitch_badge"');
  });
});

describe("Flashcard", () => {
  it("passes audioPackId and ${word.id}.opus to SpeakButton while preserving ocid", () => {
    const html = renderToStaticMarkup(
      <Flashcard
        word={sampleWord}
        status="none"
        flipped={true}
        audioPackId={"audio-n3-vocab" as ExtensionPackId}
        onFlip={() => {}}
      />,
    );

    expect(html).toContain('data-ocid="flashcard.speak_button"');
    expect(capturedSpeakProps).toHaveLength(1);
    expect(capturedSpeakProps[0]).toMatchObject({
      packId: "audio-n3-vocab",
      entryKey: "n3-v042.opus",
      ocid: "flashcard.speak_button",
      textJa: "けいけん",
      label: "経験",
    });
  });

  it("defaults audioPackId to audio-n4-vocab when omitted", () => {
    renderToStaticMarkup(
      <Flashcard
        word={sampleWord}
        status="none"
        flipped={true}
        onFlip={() => {}}
      />,
    );

    expect(capturedSpeakProps).toHaveLength(1);
    expect(capturedSpeakProps[0]).toMatchObject({
      packId: "audio-n4-vocab",
      entryKey: "n3-v042.opus",
      ocid: "flashcard.speak_button",
    });
  });
});
