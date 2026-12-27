import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ExamQuestionCard } from "@/components/exam/ExamQuestionCard";
import { QuizQuestion } from "@/components/kanji-quiz/QuizQuestion";
import { QuizStart } from "@/components/kanji-quiz/QuizStart";
import { QuestionCard } from "@/components/reading/QuestionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Flashcard } from "@/components/vocabulary/Flashcard";
import { KanjiQuizMode } from "@/core/progress/types";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: {
    children?: React.ReactNode;
    to?: string;
    [key: string]: unknown;
  }) => (
    <a href={to ?? "#"} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => ({ mode: "reduced" }),
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({ pack: null, level: "n4" }),
}));

vi.mock("@/components/audio/SpeakButton", () => ({
  SpeakButton: () => <button type="button">speak</button>,
}));

const INDEX_CSS = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
const KANJI_QUIZ_PAGE = readFileSync(
  resolve(process.cwd(), "src/pages/KanjiQuizPage.tsx"),
  "utf8",
);
const KANJI_LIBRARY_PAGE = readFileSync(
  resolve(process.cwd(), "src/pages/KanjiLibraryPage.tsx"),
  "utf8",
);

function oklchToLinearRgb(
  l: number,
  c: number,
  hDeg: number,
): [number, number, number] {
  const hRad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const r = Math.min(
    1,
    Math.max(0, 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
  );
  const g = Math.min(
    1,
    Math.max(0, -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
  );
  const bl = Math.min(
    1,
    Math.max(0, -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3),
  );
  return [r, g, bl];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(
  fg: [number, number, number],
  bg: [number, number, number],
): number {
  const l1 = relativeLuminance(oklchToLinearRgb(...fg));
  const l2 = relativeLuminance(oklchToLinearRgb(...bg));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseTokens(
  blockCss: string,
): Record<string, [number, number, number]> {
  const tokens: Record<string, [number, number, number]> = {};
  const re = /(--[a-z0-9-]+):\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*;/g;
  for (const match of blockCss.matchAll(re)) {
    tokens[match[1]] = [Number(match[2]), Number(match[3]), Number(match[4])];
  }
  return tokens;
}

function parseScalars(blockCss: string): Record<string, number> {
  const scalars: Record<string, number> = {};
  const re = /(--[a-z0-9-]+):\s*([0-9.]+)\s*;/g;
  for (const match of blockCss.matchAll(re)) {
    scalars[match[1]] = Number(match[2]);
  }
  return scalars;
}

describe("Washi surface & contrast tokens (index.css)", () => {
  const rootBlock = INDEX_CSS.match(/:root\s*\{([\s\S]*?)\n {2}\}/)?.[1] ?? "";
  const darkBlock = INDEX_CSS.match(/\.dark\s*\{([\s\S]*?)\n {2}\}/)?.[1] ?? "";
  const lightTokens = parseTokens(rootBlock);
  const darkTokens = parseTokens(darkBlock);
  const lightScalars = parseScalars(rootBlock);
  const darkScalars = parseScalars(darkBlock);

  it("enforces >= 0.94 washi surface opacity in both light and dark modes", () => {
    expect(lightScalars["--surface-card-alpha"]).toBeGreaterThanOrEqual(0.94);
    expect(lightScalars["--surface-shell-alpha"]).toBeGreaterThanOrEqual(0.94);
    expect(darkScalars["--surface-card-alpha"]).toBeGreaterThanOrEqual(0.94);
    expect(darkScalars["--surface-shell-alpha"]).toBeGreaterThanOrEqual(0.94);
  });

  it("defines shared washi utility classes and disables WebGL backdrop blur", () => {
    for (const cls of [
      ".washi-header-panel",
      ".washi-control-bar",
      ".washi-surface",
      ".washi-paper-solid",
      ".washi-selected-card",
      ".washi-answer-correct",
      ".washi-answer-wrong",
      ".washi-warning-surface",
      ".washi-floating-badge",
      ".washi-floating-pill",
    ]) {
      expect(INDEX_CSS).toContain(cls);
    }
    expect(INDEX_CSS).not.toContain("backdrop-filter: blur(");
  });

  it("guards active 3D stage .bg-card against overriding .bg-primary and eliminates mid-travel ghost", () => {
    const bgCardIdx = INDEX_CSS.indexOf(
      ':where(html[data-torii-stage="active"]) .bg-card',
    );
    const bgPrimaryIdx = INDEX_CSS.indexOf(
      ':where(html[data-torii-stage="active"]) .bg-primary',
    );
    expect(bgCardIdx).toBeGreaterThan(-1);
    expect(bgPrimaryIdx).toBeGreaterThan(bgCardIdx);
    expect(INDEX_CSS).toMatch(
      /\.corridor-content-stage\[data-corridor-travel="traveling"\]\s*\{[\s\S]*?opacity:\s*0\.004;[\s\S]*?pointer-events:\s*none;/,
    );
    expect(KANJI_QUIZ_PAGE).toContain("inactiveProps");
    expect(KANJI_LIBRARY_PAGE).toContain("inactiveProps");
  });

  it("meets WCAG 2.2 AA (>= 4.5:1) for text, furigana, buttons, and selected surfaces in light and dark themes", () => {
    for (const [name, tokens] of [
      ["light", lightTokens],
      ["dark", darkTokens],
    ] as const) {
      const pairs: Array<[string, string, number]> = [
        ["--foreground", "--card", 7.0],
        ["--muted-foreground", "--card", 4.5],
        ["--muted-foreground", "--muted", 4.5],
        ["--primary-foreground", "--primary", 4.5],
        ["--secondary-foreground", "--secondary", 4.5],
        ["--accent-foreground", "--accent", 4.5],
        ["--destructive-foreground", "--destructive", 4.5],
        ["--success-foreground", "--success", 4.5],
        ["--warning-foreground", "--warning", 4.5],
        ["--card-foreground", "--surface-selected", 4.5],
        ["--muted-foreground", "--surface-selected", 4.5],
        ["--card-foreground", "--surface-correct", 4.5],
        ["--card-foreground", "--surface-wrong", 4.5],
        ["--card-foreground", "--surface-warning", 4.5],
        ["--foreground", "--surface-input", 7.0],
        ["--muted-foreground", "--surface-input", 4.5],
        ["--surface-ink-pill-foreground", "--surface-ink-pill", 7.0],
      ];

      for (const [fgKey, bgKey, minRatio] of pairs) {
        const ratio = contrastRatio(tokens[fgKey], tokens[bgKey]);
        expect(
          ratio,
          `${name}: ${fgKey} on ${bgKey} contrast ${ratio.toFixed(2)}:1 < ${minRatio}:1`,
        ).toBeGreaterThanOrEqual(minRatio);
      }
    }
  });
});

describe("Opaque UI primitives and selected study surfaces", () => {
  it("renders opaque surfaces on Input, Textarea, outline Button, Tabs, and outline Badge", () => {
    const inputHtml = renderToStaticMarkup(<Input placeholder="Tìm kiếm" />);
    expect(inputHtml).toContain("washi-input-surface");
    expect(inputHtml).not.toMatch(/\sbg-transparent(?:\s|")/);
    expect(inputHtml).not.toContain("dark:bg-input/30");

    const textareaHtml = renderToStaticMarkup(<Textarea />);
    expect(textareaHtml).toContain("washi-input-surface");
    expect(textareaHtml).not.toContain("bg-transparent");

    const outlineBtnHtml = renderToStaticMarkup(
      <Button variant="outline">Trước</Button>,
    );
    expect(outlineBtnHtml).toContain("bg-card");
    expect(outlineBtnHtml).toContain("disabled:bg-muted");
    expect(outlineBtnHtml).not.toContain("dark:bg-input/30");

    const tabsHtml = renderToStaticMarkup(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">Kanji đơn</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    expect(tabsHtml).toContain("data-[state=active]:bg-card");
    expect(tabsHtml).not.toContain("dark:data-[state=active]:bg-input/30");

    const badgeHtml = renderToStaticMarkup(
      <Badge variant="outline">Bài 26</Badge>,
    );
    expect(badgeHtml).toContain("bg-card");
  });

  it("keeps selected mode cards in QuizStart opaque with washi-selected-card", () => {
    const html = renderToStaticMarkup(
      <QuizStart
        mode={KanjiQuizMode.single}
        count={10}
        poolSize={20}
        lessons={["26"]}
        lesson="all"
        onModeChange={() => {}}
        onCountChange={() => {}}
        onLessonChange={() => {}}
        onStart={() => {}}
      />,
    );
    expect(html).toContain("washi-selected-card");
    expect(html).not.toContain("bg-primary/5");
    expect(html).not.toContain("bg-muted/40");
  });

  it("keeps Flashcard 100% opaque with washi-paper-solid", () => {
    const html = renderToStaticMarkup(
      <Flashcard
        word={{
          id: "w1",
          lesson: 26,
          section: "từ chính",
          word: "確認",
          reading: "かくにん",
          meaning: "xác nhận",
        }}
        status="none"
        flipped={false}
        onFlip={() => {}}
      />,
    );
    expect(html).toContain("washi-paper-solid");
  });

  it("keeps selected and answered states opaque in ExamQuestionCard, reading QuestionCard, and QuizQuestion", () => {
    const examSelectedHtml = renderToStaticMarkup(
      <ExamQuestionCard
        question={{
          id: "q1",
          number: 1,
          prompt: "テスト",
          promptRuby: "テスト",
          choices: ["A", "B", "C", "D"],
          answerIndex: 0,
          answerSource: "official_key",
          translation: "test",
          explanation: "exp",
        }}
        selected={1}
        locked={false}
      />,
    );
    expect(examSelectedHtml).toContain("washi-selected-card");
    expect(examSelectedHtml).not.toContain("bg-primary/5");

    const readingAnsweredHtml = renderToStaticMarkup(
      <QuestionCard
        question={{
          question: "どれですか。",
          choices: ["A", "B"],
          answerIndex: 0,
          explanation: "Giải thích",
        }}
        index={0}
        selected={1}
        submitted={true}
        onSelect={() => {}}
      />,
    );
    expect(readingAnsweredHtml).toContain("washi-answer-correct");
    expect(readingAnsweredHtml).toContain("washi-answer-wrong");
    expect(readingAnsweredHtml).not.toContain("bg-success/10");
    expect(readingAnsweredHtml).not.toContain("bg-destructive/10");

    const quizAnsweredHtml = renderToStaticMarkup(
      <QuizQuestion
        question={{
          key: "k1",
          type: "reading",
          instruction: "Chọn cách đọc",
          subject: "確認",
          subjectIsJapanese: true,
          choices: ["かくにん", "かいにん"],
          choicesAreJapanese: true,
          correctIndex: 0,
          item: {
            kind: "compound",
            id: "c1",
            entry: {
              id: "c1",
              word: "確認",
              reading: "かくにん",
              hanViet: "XÁC NHẬN",
              meaning: "xác nhận",
              lessons: ["26"],
              kanjiIds: [],
              components: [],
            },
          },
        }}
        number={1}
        total={10}
        selected={1}
        onSelect={() => {}}
        onNext={() => {}}
      />,
    );
    expect(quizAnsweredHtml).toContain("washi-answer-correct");
    expect(quizAnsweredHtml).toContain("washi-answer-wrong");
    expect(quizAnsweredHtml).not.toContain("bg-success/10");
    expect(quizAnsweredHtml).not.toContain("bg-destructive/10");
  });
});
