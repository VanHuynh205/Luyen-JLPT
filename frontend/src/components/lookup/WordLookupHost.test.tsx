import { ExamQuestionCard } from "@/components/exam/ExamQuestionCard";
import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { ExamQuestion } from "@/core/exam/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InteractiveJaText } from "./InteractiveJaText";
import { WordLookupHost } from "./WordLookupHost";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    [key: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({ session: null }),
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: miniPack.manifest.level,
    available: [miniPack.manifest.level],
    pack: miniPack,
    status: "ready" as const,
    retry: () => {},
    preferenceSync: { pending: false, synced: false },
  }),
  useReadyPack: () => miniPack,
}));

const SAMPLE_QUESTION: ExamQuestion = {
  id: "q-review-focus-2",
  number: 1,
  prompt: "図書館で日本語を勉強します。",
  promptRuby:
    "{図書館|としょかん}で{日本語|にほんご}を{勉強|べんきょう}します。",
  choices: ["いきます", "みます", "します", "きます"],
  answerIndex: 2,
  answerSource: "official_key",
  translation: "Tôi học tiếng Nhật ở thư viện.",
  explanation: "勉強します nghĩa là học tập.",
  script: "図書館で勉強しました。",
  scriptRuby: "{図書館|としょかん}で{勉強|べんきょう}しました。",
  scriptTranslation: "Tôi đã học ở thư viện.",
};

function renderWithQuery(node: ReactNode): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

describe("Review Focus #2: Timed Exam Lock & InteractiveJaText", () => {
  it("renders zero lookup tokens in ExamQuestionCard while locked={false} (in_progress)", () => {
    const html = renderWithQuery(
      <ExamQuestionCard
        question={SAMPLE_QUESTION}
        selected={undefined}
        locked={false}
        onSelect={() => {}}
        onLookupWord={() => {}}
      />,
    );

    expect(html).not.toContain("data-lookup-token");
    expect(html).not.toContain('data-ocid="word_lookup.host"');
  });

  it("renders clickable lookup tokens in ExamQuestionCard when locked={true} (submitted/review)", () => {
    const html = renderWithQuery(
      <ExamQuestionCard
        question={SAMPLE_QUESTION}
        selected={2}
        locked={true}
        onSelect={() => {}}
        onLookupWord={() => {}}
      />,
    );

    expect(html).toContain('data-lookup-token="図書館"');
    expect(html).toContain('data-lookup-token="勉強"');
    expect(html).toContain("<ruby>");
    expect(html).toContain("<rt>としょかん</rt>");
  });

  it("disables lookup tokens in InteractiveJaText when enabled={false}", () => {
    const html = renderWithQuery(
      <InteractiveJaText
        text="{図書館|としょかん}へ行きます。"
        enabled={false}
        sourceLabel="Test"
        onSelectWord={() => {}}
      />,
    );

    expect(html).not.toContain("data-lookup-token");
    expect(html).toContain("<rt>としょかん</rt>");
  });
});

describe("WordLookupHost", () => {
  it("renders Japanese, reading, Han-Viet, meaning, SpeakButton, Save, Cloze (min-h-11) on desktop", () => {
    const firstKanji = miniPack.kanji[0];
    const html = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: firstKanji.kanji,
          reading: firstKanji.onyomi[0],
          sentenceJa: `${firstKanji.kanji}を勉強します。`,
          offsetHint: 0,
          sourceLabel: "Bài đọc 01",
        }}
        onClose={() => {}}
        forceMobile={false}
      />,
    );

    expect(html).toContain('data-ocid="word_lookup.host"');
    expect(html).toContain('data-layout="popover"');
    expect(html).toContain('lang="ja"');
    expect(html).toContain(firstKanji.kanji);
    expect(html).toContain(firstKanji.hanViet);
    expect(html).toContain(firstKanji.meaning);
    expect(html).toContain('data-ocid="word_lookup.speak_button"');
    expect(html).toContain('data-ocid="word_lookup.save_notebook_button"');
    expect(html).toContain('data-ocid="word_lookup.create_cloze_button"');
    expect(html).toContain("Lưu sổ tay");
    expect(html).toContain("Tạo thẻ Cloze");
    expect(html).toContain("min-h-11");
    expect(html).not.toContain("<script");
  });

  it("renders mobile Bottom Sheet with max-h-[45dvh] on narrow viewport (< 768px)", () => {
    const firstVocab = miniPack.vocabulary[0];
    const html = renderWithQuery(
      <WordLookupHost
        selection={{
          surface: firstVocab.word,
          reading: firstVocab.reading,
          sentenceJa: `${firstVocab.word}を使います。`,
          offsetHint: 0,
          sourceLabel: "N4 Đề 01 · Câu 1",
        }}
        onClose={() => {}}
        forceMobile={true}
      />,
    );

    expect(html).toContain('data-ocid="word_lookup.host"');
    expect(html).toContain('data-layout="sheet"');
    expect(html).toContain("max-h-[45dvh]");
    expect(html).toContain("min-h-11");
  });

  it("returns empty markup when selection is null", () => {
    const html = renderWithQuery(
      <WordLookupHost selection={null} onClose={() => {}} />,
    );
    expect(html).toBe("");
  });
});
