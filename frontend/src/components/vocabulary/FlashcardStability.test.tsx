import type { SpeakButtonProps } from "@/components/audio/SpeakButton";
import type { VocabWord } from "@/core/content/types";
import type { KeyboardEvent, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Flashcard } from "./Flashcard";

vi.mock("@/components/audio/SpeakButton", () => ({
  SpeakButton: (props: SpeakButtonProps) => (
    <button type="button" data-ocid={props.ocid}>
      speak
    </button>
  ),
}));

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => ({ mode: "full" }),
}));

const SAMPLE_WORD: VocabWord = {
  id: "v-stability-1",
  lesson: 26,
  section: "từ chính",
  word: "探します",
  reading: "さがします",
  hanViet: "THÁM",
  meaning: "tìm kiếm",
};

interface FlashcardRootProps {
  "data-ocid"?: string;
  "aria-pressed"?: boolean;
  onClick?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

function renderFlashcard(props: Parameters<typeof Flashcard>[0]) {
  let rootElement: ReactElement<FlashcardRootProps> | null = null;
  function Harness() {
    rootElement = Flashcard(props) as ReactElement<FlashcardRootProps>;
    return rootElement;
  }
  const html = renderToStaticMarkup(<Harness />);
  if (!rootElement) {
    throw new Error("Expected Flashcard to return a React element");
  }
  return {
    element: rootElement as ReactElement<FlashcardRootProps>,
    html,
  };
}

function makeKeyEvent(key: string) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key,
    preventDefault,
    stopPropagation,
  } as unknown as KeyboardEvent<HTMLDivElement>;
  return { event, preventDefault, stopPropagation };
}

describe("Flashcard camera & layout stability", () => {
  const originalWindow = globalThis.window;
  let pushStateSpy: ReturnType<typeof vi.fn>;
  let replaceStateSpy: ReturnType<typeof vi.fn>;
  let mockLocation: { pathname: string; href: string };

  beforeEach(() => {
    pushStateSpy = vi.fn();
    replaceStateSpy = vi.fn();
    mockLocation = {
      pathname: "/tu-vung",
      href: "http://localhost/tu-vung",
    };

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: mockLocation,
        history: {
          pushState: pushStateSpy,
          replaceState: replaceStateSpy,
        },
        getSelection: () => ({ toString: () => "" }),
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  });

  it("toggles flipped state on click without triggering navigation or mutating location.pathname", () => {
    let flipped = false;
    const onFlip = vi.fn(() => {
      flipped = !flipped;
    });

    const first = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped,
      onFlip,
    });
    expect(first.element.props["data-ocid"]).toBe("flashcard.card");
    expect(first.element.props["aria-pressed"]).toBe(false);

    first.element.props.onClick?.();
    expect(onFlip).toHaveBeenCalledTimes(1);
    expect(flipped).toBe(true);
    expect(window.location.pathname).toBe("/tu-vung");
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();

    const second = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped,
      onFlip,
    });
    expect(second.element.props["aria-pressed"]).toBe(true);

    second.element.props.onClick?.();
    expect(onFlip).toHaveBeenCalledTimes(2);
    expect(flipped).toBe(false);
    expect(window.location.pathname).toBe("/tu-vung");
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();
  });

  it("toggles flipped state on Space and Enter keys without mutating location.pathname", () => {
    let flipped = false;
    const onFlip = vi.fn(() => {
      flipped = !flipped;
    });

    const initial = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped,
      onFlip,
    });

    const space = makeKeyEvent(" ");
    initial.element.props.onKeyDown?.(space.event);
    expect(space.preventDefault).toHaveBeenCalledTimes(1);
    expect(space.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onFlip).toHaveBeenCalledTimes(1);
    expect(flipped).toBe(true);
    expect(window.location.pathname).toBe("/tu-vung");
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();

    const afterSpace = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped,
      onFlip,
    });

    const enter = makeKeyEvent("Enter");
    afterSpace.element.props.onKeyDown?.(enter.event);
    expect(enter.preventDefault).toHaveBeenCalledTimes(1);
    expect(enter.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onFlip).toHaveBeenCalledTimes(2);
    expect(flipped).toBe(false);
    expect(window.location.pathname).toBe("/tu-vung");
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();

    // Unrelated key does not flip
    const escapeKey = makeKeyEvent("Escape");
    afterSpace.element.props.onKeyDown?.(escapeKey.event);
    expect(onFlip).toHaveBeenCalledTimes(2);
  });

  it("keeps data-ocid, Japanese word, and Vietnamese meaning as crisp flat HTML/CSS elements without 3D transform classes", () => {
    const forbidden3dClasses = [
      "perspective-1000",
      "preserve-3d",
      "rotate-y-180",
      "backface-hidden",
    ];

    for (const flipped of [false, true]) {
      const { html } = renderFlashcard({
        word: SAMPLE_WORD,
        status: "known",
        flipped,
        onFlip: () => undefined,
      });

      expect(html).toContain('data-ocid="flashcard.card"');
      expect(html).toContain('role="button"');
      expect(html).toContain('lang="ja"');
      expect(html).toContain(`>${SAMPLE_WORD.word}</span>`);
      expect(html).toContain(`>${SAMPLE_WORD.word}</p>`);
      expect(html).toContain(`>${SAMPLE_WORD.reading}</p>`);
      expect(html).toContain(`>${SAMPLE_WORD.meaning}</p>`);
      expect(html).not.toContain("<canvas");
      for (const cls of forbidden3dClasses) {
        expect(html).not.toContain(cls);
      }
    }
  });

  it("marks the hidden face as inert so its controls stay out of keyboard tab order", () => {
    const frontShown = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped: false,
      onFlip: () => undefined,
    });
    const frontInner = (
      frontShown.element.props as unknown as {
        children: ReactElement<{
          children: [
            ReactElement<{ "aria-hidden"?: boolean; inert?: boolean }>,
            ReactElement<{ "aria-hidden"?: boolean; inert?: boolean }>,
          ];
        }>;
      }
    ).children;
    const [frontFaceWhenFront, backFaceWhenFront] = frontInner.props.children;
    expect(frontFaceWhenFront.props["aria-hidden"]).toBe(false);
    expect(frontFaceWhenFront.props.inert).toBeUndefined();
    expect(backFaceWhenFront.props["aria-hidden"]).toBe(true);
    expect(backFaceWhenFront.props.inert).toBe(true);
    expect(frontShown.html).toContain('aria-hidden="true" inert=""');

    const backShown = renderFlashcard({
      word: SAMPLE_WORD,
      status: "none",
      flipped: true,
      onFlip: () => undefined,
    });
    const backInner = (
      backShown.element.props as unknown as {
        children: ReactElement<{
          children: [
            ReactElement<{ "aria-hidden"?: boolean; inert?: boolean }>,
            ReactElement<{ "aria-hidden"?: boolean; inert?: boolean }>,
          ];
        }>;
      }
    ).children;
    const [frontFaceWhenBack, backFaceWhenBack] = backInner.props.children;
    expect(frontFaceWhenBack.props["aria-hidden"]).toBe(true);
    expect(frontFaceWhenBack.props.inert).toBe(true);
    expect(backFaceWhenBack.props["aria-hidden"]).toBe(false);
    expect(backFaceWhenBack.props.inert).toBeUndefined();
    expect(backShown.html).toContain('aria-hidden="true" inert=""');
  });
});
