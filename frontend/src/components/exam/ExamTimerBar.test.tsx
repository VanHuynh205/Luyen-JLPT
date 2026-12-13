import type { ExamQuestion } from "@/core/exam/types";
import { type ReactElement, type ReactNode, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExamQuestionCard,
  type ExamQuestionCardProps,
} from "./ExamQuestionCard";
import { ExamTimerBar } from "./ExamTimerBar";

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: "n4",
    available: ["n4"],
    pack: null,
    status: "ready" as const,
    retry: () => {},
    preferenceSync: { pending: false, synced: false },
  }),
}));

type Cleanup = () => void;
type EffectSlot = {
  deps: readonly unknown[] | undefined;
  effect: () => Cleanup | undefined;
  cleanup?: Cleanup;
  pending: boolean;
};

interface HookInstance {
  cursor: number;
  states: unknown[];
  refs: Array<{ current: unknown }>;
  memos: Array<{ deps: readonly unknown[] | undefined; value: unknown }>;
  effects: Map<number, EffectSlot>;
  onStateChange?: () => void;
}

function createInstance(onStateChange?: () => void): HookInstance {
  return {
    cursor: 0,
    states: [],
    refs: [],
    memos: [],
    effects: new Map(),
    onStateChange,
  };
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, idx) => !Object.is(value, next[idx]));
}

const hookRuntime = vi.hoisted(() => ({
  current: null as HookInstance | null,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realState = actual.useState;
  const realRef = actual.useRef;
  const realMemo = actual.useMemo;
  const realEffect = actual.useEffect;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const inst = hookRuntime.current;
      if (!inst) return realState(initial);
      const idx = inst.cursor++;
      if (!(idx in inst.states)) {
        inst.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = inst.states[idx] as T;
        const resolved =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (!Object.is(prev, resolved)) {
          inst.states[idx] = resolved;
          inst.onStateChange?.();
        }
      };
      return [inst.states[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      const inst = hookRuntime.current;
      if (!inst) return realRef(initial);
      const idx = inst.cursor++;
      if (!(idx in inst.refs)) {
        inst.refs[idx] = { current: initial };
      }
      return inst.refs[idx] as { current: T };
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      const inst = hookRuntime.current;
      if (!inst) return realMemo(factory, deps);
      const idx = inst.cursor++;
      const existing = inst.memos[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        inst.memos[idx] = { deps, value };
        return value;
      }
      return existing.value as T;
    },
    useEffect: (
      effect: () => Cleanup | undefined,
      deps?: readonly unknown[],
    ) => {
      const inst = hookRuntime.current;
      if (!inst) return realEffect(effect, deps);
      const idx = inst.cursor++;
      const existing = inst.effects.get(idx);
      if (!existing) {
        inst.effects.set(idx, { deps, effect, pending: true });
      } else if (depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
  };
});

function flushEffects(inst: HookInstance) {
  for (const slot of inst.effects.values()) {
    if (!slot.pending) continue;
    slot.pending = false;
    slot.cleanup?.();
    slot.cleanup = undefined;
    const cleanup = slot.effect();
    if (typeof cleanup === "function") {
      slot.cleanup = cleanup;
    }
  }
}

function unmountInstance(inst: HookInstance) {
  for (const slot of inst.effects.values()) {
    slot.cleanup?.();
  }
  inst.effects.clear();
}

function shallowEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.is(a[k], b[k]));
}

const SAMPLE_QUESTION: ExamQuestion = {
  id: "q-timer-isolation-1",
  number: 1,
  prompt: "毎日日本語を勉強します。",
  promptRuby: "{毎日|まいにち}{日本語|にほんご}を{勉強|べんきょう}します。",
  choices: ["いきます", "みます", "します", "きます"],
  answerIndex: 2,
  answerSource: "official_key",
  translation: "Tôi học tiếng Nhật mỗi ngày.",
  explanation: "勉強します nghĩa là học tập.",
};

describe("ExamTimerBar & ExamQuestionCard isolation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T10:00:00.000Z"));
  });

  afterEach(() => {
    hookRuntime.current = null;
    vi.useRealTimers();
  });

  it("ticks internally every 250ms over 5,000ms, fires onTimeout once, and causes 0 re-renders on sibling memoized ExamQuestionCard", () => {
    const startMs = Date.now();
    const deadlineMs = startMs + 5_000;
    const onTimeout = vi.fn();
    const stableSelectChoice = vi.fn();

    let timerHtml = "";
    let timerRenders = 0;
    let cardRenders = 0;

    // Verify ExamQuestionCard is wrapped in React.memo
    const memoCard = ExamQuestionCard as unknown as {
      $$typeof?: symbol;
      type?: (props: Record<string, unknown>) => ReactNode;
    };
    expect(memoCard.$$typeof).toBe(Symbol.for("react.memo"));

    const timerInst = createInstance(() => {
      renderTimer();
    });

    const timerProps = {
      sectionTitle: "Phần 1: Từ vựng",
      sectionTitleJa: "文字・語彙",
      answered: 0,
      total: 10,
      remainingSeconds: 5,
      deadlineMs,
      status: "in_progress" as const,
      onTimeout,
    };

    const renderTimer = () => {
      timerRenders += 1;
      timerInst.cursor = 0;
      hookRuntime.current = timerInst;
      const tree = ExamTimerBar(timerProps);
      hookRuntime.current = null;
      timerHtml = renderToStaticMarkup(tree);
      flushEffects(timerInst);
    };

    let prevCardProps: ExamQuestionCardProps | null = null;
    const renderSiblingCard = (props: ExamQuestionCardProps) => {
      if (
        prevCardProps &&
        shallowEqual(
          prevCardProps as unknown as Record<string, unknown>,
          props as unknown as Record<string, unknown>,
        )
      ) {
        return;
      }
      prevCardProps = props;
      cardRenders += 1;
      renderToStaticMarkup(<ExamQuestionCard {...props} />);
    };

    // Initial mount of both siblings
    renderTimer();
    renderSiblingCard({
      question: SAMPLE_QUESTION,
      selected: undefined,
      locked: false,
      onSelectChoice: stableSelectChoice,
    });

    expect(cardRenders).toBe(1);
    expect(timerHtml).toContain('data-ocid="exam_runner.timer_bar"');
    expect(timerHtml).toContain('data-ocid="exam_runner.timer_value"');
    expect(timerHtml).toContain("00:05");
    expect(timerHtml).not.toContain("Hết giờ");
    expect(onTimeout).not.toHaveBeenCalled();

    // Advance 5,000 ms across 20 ticks x 250 ms
    for (let tick = 1; tick <= 20; tick++) {
      vi.advanceTimersByTime(250);
      if (tick === 4) expect(timerHtml).toContain("00:04");
      if (tick === 8) expect(timerHtml).toContain("00:03");
      if (tick === 16) expect(timerHtml).toContain("00:01");
    }

    expect(timerHtml).toContain("00:00");
    expect(timerHtml).toContain("Hết giờ");
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith(deadlineMs);

    // Extra ticks after expiry must NOT fire onTimeout again
    vi.advanceTimersByTime(2_500);
    expect(onTimeout).toHaveBeenCalledTimes(1);

    // Sibling ExamQuestionCard had 0 re-renders during timer ticks
    expect(cardRenders).toBe(1);
    expect(timerRenders).toBeGreaterThanOrEqual(6);

    // Even if parent re-renders with identical props + stable callback, memoized card skips re-render
    renderSiblingCard({
      question: SAMPLE_QUESTION,
      selected: undefined,
      locked: false,
      onSelectChoice: stableSelectChoice,
    });
    expect(cardRenders).toBe(1);

    unmountInstance(timerInst);
  });

  it("keeps backward compatibility when deadlineMs is omitted", () => {
    const html = renderToStaticMarkup(
      <ExamTimerBar
        sectionTitle="Phần 1: Từ vựng"
        sectionTitleJa="文字・語彙"
        answered={3}
        total={10}
        remainingSeconds={90}
        status="in_progress"
      />,
    );
    expect(html).toContain('data-ocid="exam_runner.timer_bar"');
    expect(html).toContain('data-ocid="exam_runner.timer_value"');
    expect(html).toContain("01:30");
    expect(html).not.toContain("Hết giờ");

    const timedOutHtml = renderToStaticMarkup(
      <ExamTimerBar
        sectionTitle="Phần 1: Từ vựng"
        sectionTitleJa="文字・語彙"
        answered={3}
        total={10}
        remainingSeconds={0}
        status="timed_out"
      />,
    );
    expect(timedOutHtml).toContain("00:00");
    expect(timedOutHtml).toContain("Hết giờ");
  });

  it("supports stable onSelectChoice(questionId, choiceIndex) on ExamQuestionCard", () => {
    const onSelectChoice = vi.fn();
    const memoCard = ExamQuestionCard as unknown as {
      type?: (props: Record<string, unknown>) => ReactNode;
    };
    const cardFn =
      typeof memoCard.type === "function"
        ? memoCard.type
        : (ExamQuestionCard as unknown as (
            props: Record<string, unknown>,
          ) => ReactNode);
    const cardInst = createInstance();
    hookRuntime.current = cardInst;
    const tree = cardFn({
      question: SAMPLE_QUESTION,
      selected: undefined,
      locked: false,
      onSelectChoice,
    });
    hookRuntime.current = null;

    const findChoiceButton = (node: ReactNode): ReactElement | null => {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findChoiceButton(child);
          if (found) return found;
        }
        return null;
      }
      if (isValidElement(node)) {
        const props = node.props as Record<string, unknown>;
        if (
          props["data-ocid"] === `exam_runner.choice.${SAMPLE_QUESTION.id}.3`
        ) {
          return node;
        }
        return findChoiceButton(props.children as ReactNode);
      }
      return null;
    };

    const btn = findChoiceButton(tree);
    expect(btn).not.toBeNull();
    const onClick = (btn?.props as { onClick?: () => void }).onClick;
    expect(onClick).toBeTypeOf("function");
    onClick?.();
    expect(onSelectChoice).toHaveBeenCalledTimes(1);
    expect(onSelectChoice).toHaveBeenCalledWith(SAMPLE_QUESTION.id, 2);
  });
});
