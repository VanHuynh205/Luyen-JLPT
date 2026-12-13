import type { ActiveExamDraft } from "@/adapters/local-store/db";
import type {
  ExamAttemptRecord,
  ExamDocument,
  ExamIndex,
} from "@/core/exam/types";
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  isValidElement,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Cleanup = () => void;
type EffectSlot = {
  deps: readonly unknown[] | undefined;
  effect: () => Cleanup | undefined;
  cleanup?: Cleanup;
  pending: boolean;
};

interface HookInstance {
  path: string;
  type: unknown;
  props: Record<string, unknown>;
  cursor: number;
  states: unknown[];
  refs: Array<{ current: unknown }>;
  memos: Array<{ deps: readonly unknown[] | undefined; value: unknown }>;
  effects: Map<number, EffectSlot>;
  lastOutput: ReactNode;
  renderCount: number;
  onStateChange: () => void;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, idx) => !Object.is(value, next[idx]));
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

const hookRuntime = vi.hoisted(() => ({
  current: null as HookInstance | null,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realState = actual.useState;
  const realRef = actual.useRef;
  const realMemo = actual.useMemo;
  const realCallback = actual.useCallback;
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
          inst.onStateChange();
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
    useCallback: <T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) => {
      const inst = hookRuntime.current;
      if (!inst) return realCallback(fn, deps);
      const idx = inst.cursor++;
      const existing = inst.memos[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        inst.memos[idx] = { deps, value: fn };
        return fn;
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

const SAMPLE_EXAM: ExamDocument = {
  id: "exam-test-1",
  level: "n4",
  year: 2024,
  month: 7,
  code: "N4-2024-07",
  title: "Đề luyện thi N4 mẫu",
  answerSourceSummary: "official_key",
  hasListeningScript: false,
  hasSourceAudio: false,
  sections: [
    {
      key: "vocab",
      title: "Từ vựng",
      titleJa: "文字・語彙",
      durationSeconds: 5,
      audioAvailable: false,
      groups: [
        {
          id: "g-vocab-1",
          label: "Mondai 1",
          instructionJa: "ことばをえらんでください。",
          instructionVi: "Chọn từ đúng.",
          questions: [
            {
              id: "q1",
              number: 1,
              prompt: "毎日日本語を勉強します。",
              promptRuby:
                "{毎日|まいにち}{日本語|にほんご}を{勉強|べんきょう}します。",
              choices: ["いきます", "みます", "します", "きます"],
              answerIndex: 2,
              answerSource: "official_key",
              translation: "Tôi học tiếng Nhật mỗi ngày.",
              explanation: "勉強します nghĩa là học tập.",
            },
            {
              id: "q2",
              number: 2,
              prompt: "図書館で本を読みます。",
              promptRuby: "{図書館|としょかん}で{本|ほん}を{読|よ}みます。",
              choices: ["よみます", "かきます", "ききます", "はなします"],
              answerIndex: 0,
              answerSource: "official_key",
              translation: "Tôi đọc sách ở thư viện.",
              explanation: "読みます nghĩa là đọc.",
            },
          ],
        },
      ],
    },
    {
      key: "grammar_reading",
      title: "Ngữ pháp & Đọc hiểu",
      titleJa: "文法・読解",
      durationSeconds: 60,
      audioAvailable: false,
      groups: [
        {
          id: "g-gram-1",
          label: "Mondai 1",
          instructionJa: "ぶんぽうをえらんでください。",
          instructionVi: "Chọn ngữ pháp đúng.",
          questions: [
            {
              id: "q3",
              number: 1,
              prompt: "雨が降っているので、傘を持っていきます。",
              promptRuby:
                "{雨|あめ}が{降|ふ}っているので、{傘|かさ}を{持|も}っていきます。",
              choices: ["ので", "のに", "でも", "から"],
              answerIndex: 0,
              answerSource: "official_key",
              translation: "Vì trời đang mưa nên tôi mang ô đi.",
              explanation: "ので diễn tả nguyên nhân khách quan.",
            },
          ],
        },
      ],
    },
  ],
};

function makeExamIndex(sha256: string): ExamIndex {
  return {
    level: "n4",
    version: "1.0.0",
    exams: [
      {
        id: SAMPLE_EXAM.id,
        level: "n4",
        year: 2024,
        month: 7,
        code: SAMPLE_EXAM.code,
        title: SAMPLE_EXAM.title,
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        questionCounts: { vocab: 2, grammar_reading: 1, listening: 0 },
        totalQuestions: 3,
        totalDurationSeconds: 65,
        sha256,
      },
    ],
  };
}

const mockState = vi.hoisted(() => ({
  examId: "exam-test-1",
  owner: "guest",
  authReady: true,
  examDoc: null as ExamDocument | null,
  examDocsBySha: {} as Record<string, ExamDocument>,
  examIndex: null as ExamIndex | null,
  activeAttempt: null as ExamAttemptRecord | null,
  draft: null as ActiveExamDraft | null,
  attempts: [] as ExamAttemptRecord[],
  draftFetchedAfterMount: true,
  activeAttemptFetchedAfterMount: true,
  attemptsFetchedAfterMount: true,
  savedDrafts: [] as ActiveExamDraft[],
  clearedDraftCount: 0,
  saveProgressMutate: vi.fn(),
  saveProgressReset: vi.fn(),
  useExamDocumentCalls: [] as Array<{
    examId: string | undefined;
    options?: { pinnedSha256?: string };
  }>,
  timedLockStates: [] as boolean[],
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ examId: mockState.examId }),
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
  useAuth: () => ({
    session:
      mockState.owner === "guest" ? null : { user: { id: mockState.owner } },
    authReady: mockState.authReady,
  }),
}));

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

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => ({ mode: "reduced" as const }),
}));

vi.mock("@/hooks/useExamTimedLock", () => ({
  setExamTimedLock: (locked: boolean) => {
    mockState.timedLockStates.push(locked);
  },
}));

vi.mock("@/adapters/extensions/packEvents", () => ({
  useExtensionPackVersion: () => 0,
}));

vi.mock("@/adapters/extensions/index", () => ({
  extensionPackStore: {
    getMeta: vi.fn(async () => null),
  },
}));

vi.mock("@/adapters/local-store/exams", () => ({
  examStore: {
    saveDraft: vi.fn(async (draft: ActiveExamDraft) => {
      mockState.savedDrafts.push(draft);
      mockState.draft = draft;
    }),
    clearDraft: vi.fn(async () => {
      mockState.clearedDraftCount += 1;
      mockState.draft = null;
    }),
  },
}));

vi.mock("@/hooks/useExams", () => ({
  useExamIndex: () => ({
    data: mockState.examIndex,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useExamDocument: (
    examId: string | undefined,
    options?: { pinnedSha256?: string },
  ) => {
    mockState.useExamDocumentCalls.push({ examId, options });
    const entrySha = mockState.examIndex?.exams.find(
      (item) => item.id === examId,
    )?.sha256;
    const requestedSha = options?.pinnedSha256 ?? entrySha;
    const resolvedDoc =
      (requestedSha && mockState.examDocsBySha[requestedSha]) ||
      mockState.examDoc;
    return {
      data: examId ? resolvedDoc : undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
  useActiveExamAttempt: () => ({
    data: mockState.activeAttempt,
    isPending: false,
    isFetchedAfterMount: mockState.activeAttemptFetchedAfterMount,
  }),
  useExamDraft: () => ({
    data: mockState.draft,
    isPending: false,
    isFetchedAfterMount: mockState.draftFetchedAfterMount,
  }),
  useExamAttempts: () => ({
    data: mockState.attempts,
    isPending: false,
    isFetchedAfterMount: mockState.attemptsFetchedAfterMount,
  }),
  useSaveExamProgress: () => ({
    mutate: mockState.saveProgressMutate,
    reset: mockState.saveProgressReset,
    isSuccess: false,
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@/components/lookup/WordLookupHost", () => ({
  WordLookupHost: () => null,
}));

vi.mock("@/components/exam/QuickRemediationModal", () => ({
  QuickRemediationModal: () => null,
}));

vi.mock("@/components/exam/ChoukaiPlayer", () => ({
  ChoukaiPlayer: () => null,
}));

import ExamRunnerPage from "./ExamRunnerPage";

const MEMO_TYPE = Symbol.for("react.memo");

function isMemoComponent(type: unknown): type is {
  $$typeof: symbol;
  type: (props: Record<string, unknown>) => ReactNode;
} {
  return (
    typeof type === "object" &&
    type !== null &&
    (type as { $$typeof?: symbol }).$$typeof === MEMO_TYPE &&
    typeof (type as { type?: unknown }).type === "function"
  );
}

interface ComponentSlot {
  readonly __slotPath: string;
}

function isComponentSlot(node: unknown): node is ComponentSlot {
  return (
    typeof node === "object" &&
    node !== null &&
    "__slotPath" in node &&
    typeof (node as ComponentSlot).__slotPath === "string"
  );
}

interface MountedTree {
  rerender(): void;
  unmount(): void;
  getRoot(): ReactNode;
  getRenderCountByName(name: string): number;
  getQuestionCardRenderCount(questionId: string): number;
  findByOcid(ocid: string): ReactElement | null;
  findAllByOcidPrefix(prefix: string): ReactElement[];
  textContent(node?: ReactNode): string;
}

function mountComponent(element: ReactElement): MountedTree {
  const instances = new Map<string, HookInstance>();
  let rootTree: ReactNode = null;
  let dirtyPaths = new Set<string>();
  let isRendering = false;
  let unmounted = false;

  const flushPendingEffects = (activePaths: Set<string>) => {
    for (const [path, inst] of Array.from(instances.entries())) {
      if (!activePaths.has(path)) {
        for (const slot of inst.effects.values()) {
          slot.cleanup?.();
        }
        inst.effects.clear();
        instances.delete(path);
      }
    }
    for (const path of activePaths) {
      const inst = instances.get(path);
      if (!inst) continue;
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
  };

  const renderNode = (
    node: ReactNode,
    path: string,
    activePaths: Set<string>,
    forceSubtree: boolean,
  ): ReactNode => {
    if (
      node === null ||
      node === undefined ||
      typeof node === "boolean" ||
      typeof node === "string" ||
      typeof node === "number"
    ) {
      return node;
    }

    if (Array.isArray(node)) {
      return node.map((child, idx) =>
        renderNode(child, `${path}[${idx}]`, activePaths, forceSubtree),
      );
    }

    if (!isValidElement(node)) return node;

    const { type, props, key } = node as ReactElement<Record<string, unknown>>;
    const segKey = key !== null ? `k:${String(key)}` : "";

    if (type === Fragment) {
      return renderNode(
        props.children as ReactNode,
        `${path}/frag${segKey}`,
        activePaths,
        forceSubtree,
      );
    }

    const isFn = typeof type === "function";
    const isMemo = isMemoComponent(type);

    if (isFn || isMemo) {
      const fn = isMemo
        ? type.type
        : (type as (p: Record<string, unknown>) => ReactNode);
      const compName = fn.name || "Anonymous";
      const compPath = `${path}/${compName}${segKey ? `[${segKey}]` : ""}`;
      activePaths.add(compPath);

      const existing = instances.get(compPath);
      const isNew = !existing || existing.type !== type;

      let inst: HookInstance;
      if (!existing || existing.type !== type) {
        if (existing) {
          for (const slot of existing.effects.values()) {
            slot.cleanup?.();
          }
        }
        inst = {
          path: compPath,
          type,
          props,
          cursor: 0,
          states: [],
          refs: [],
          memos: [],
          effects: new Map(),
          lastOutput: null,
          renderCount: 0,
          onStateChange: () => {
            if (unmounted) return;
            dirtyPaths.add(compPath);
            if (!isRendering) {
              drainUpdates();
            }
          },
        };
        instances.set(compPath, inst);
      } else {
        inst = existing;
      }

      const canSkipMemo =
        !isNew &&
        isMemo &&
        !dirtyPaths.has(compPath) &&
        shallowEqual(inst.props, props);

      const shouldRun =
        isNew || forceSubtree || dirtyPaths.has(compPath) || !canSkipMemo;

      if (!shouldRun) {
        // Memoized component with identical props: reuse previous rendered subtree
        markSubtreeActive(compPath, activePaths);
        return { __slotPath: compPath } as unknown as ReactNode;
      }

      dirtyPaths.delete(compPath);
      inst.props = props;
      inst.cursor = 0;
      inst.renderCount += 1;

      const prevRuntime = hookRuntime.current;
      hookRuntime.current = inst;
      const rawChild = fn(props);
      hookRuntime.current = prevRuntime;

      const renderedChild = renderNode(rawChild, compPath, activePaths, false);
      inst.lastOutput = renderedChild;
      return { __slotPath: compPath } as unknown as ReactNode;
    }

    // Host element (div, button, section, etc.)
    const hostPath = `${path}/${String(type)}${segKey ? `[${segKey}]` : ""}`;
    if (props.children !== undefined) {
      const renderedChildren = renderNode(
        props.children as ReactNode,
        hostPath,
        activePaths,
        forceSubtree,
      );
      return {
        ...node,
        props: { ...props, children: renderedChildren },
      };
    }
    return node;
  };

  const markSubtreeActive = (prefix: string, activePaths: Set<string>) => {
    activePaths.add(prefix);
    const childPrefix = `${prefix}/`;
    for (const p of instances.keys()) {
      if (p.startsWith(childPrefix) || p.startsWith(`${prefix}[`)) {
        activePaths.add(p);
      }
    }
  };

  const rerenderSubtree = (targetPath: string) => {
    const inst = instances.get(targetPath);
    if (!inst) return;
    const activePaths = new Set<string>();
    for (const p of instances.keys()) {
      if (!p.startsWith(`${targetPath}/`) && !p.startsWith(`${targetPath}[`)) {
        activePaths.add(p);
      }
    }
    activePaths.add(targetPath);
    dirtyPaths.delete(targetPath);

    const fn = isMemoComponent(inst.type)
      ? inst.type.type
      : (inst.type as (p: Record<string, unknown>) => ReactNode);

    inst.cursor = 0;
    inst.renderCount += 1;

    const prevRuntime = hookRuntime.current;
    hookRuntime.current = inst;
    const rawChild = fn(inst.props);
    hookRuntime.current = prevRuntime;

    inst.lastOutput = renderNode(rawChild, targetPath, activePaths, false);
    flushPendingEffects(activePaths);
  };

  const fullRender = () => {
    isRendering = true;
    try {
      const activePaths = new Set<string>();
      dirtyPaths.clear();
      rootTree = renderNode(element, "root", activePaths, true);
      flushPendingEffects(activePaths);
    } finally {
      isRendering = false;
    }
    if (dirtyPaths.size > 0) {
      drainUpdates();
    }
  };

  const drainUpdates = () => {
    if (isRendering || unmounted) return;
    isRendering = true;
    try {
      let guard = 0;
      while (dirtyPaths.size > 0 && guard < 50) {
        guard += 1;
        // Sort shortest path first so ancestor re-render subsumes descendant
        const nextPaths = Array.from(dirtyPaths).sort(
          (a, b) => a.length - b.length,
        );
        const target = nextPaths[0];
        if (!target) break;
        dirtyPaths.delete(target);
        if (instances.has(target)) {
          rerenderSubtree(target);
        }
      }
    } finally {
      isRendering = false;
    }
  };

  fullRender();

  const findAll = (
    node: ReactNode,
    predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
    acc: ReactElement[] = [],
  ): ReactElement[] => {
    if (!node || typeof node !== "object") return acc;
    if (isComponentSlot(node)) {
      return findAll(
        instances.get(node.__slotPath)?.lastOutput ?? null,
        predicate,
        acc,
      );
    }
    if (Array.isArray(node)) {
      for (const child of node) findAll(child, predicate, acc);
      return acc;
    }
    if (isValidElement(node)) {
      const el = node as ReactElement<Record<string, unknown>>;
      if (predicate(el)) acc.push(el);
      findAll(el.props.children as ReactNode, predicate, acc);
    }
    return acc;
  };

  const extractText = (node: ReactNode): string => {
    if (node === null || node === undefined || typeof node === "boolean") {
      return "";
    }
    if (typeof node === "string" || typeof node === "number") {
      return String(node);
    }
    if (isComponentSlot(node)) {
      return extractText(instances.get(node.__slotPath)?.lastOutput ?? null);
    }
    if (Array.isArray(node)) {
      return node.map(extractText).join("");
    }
    if (isValidElement(node)) {
      return extractText(
        (node.props as Record<string, unknown>).children as ReactNode,
      );
    }
    return "";
  };

  return {
    rerender: () => {
      if (!unmounted) fullRender();
    },
    unmount: () => {
      unmounted = true;
      for (const inst of instances.values()) {
        for (const slot of inst.effects.values()) {
          slot.cleanup?.();
        }
        inst.effects.clear();
      }
      instances.clear();
    },
    getRoot: () => rootTree,
    getRenderCountByName: (name: string) => {
      let total = 0;
      for (const inst of instances.values()) {
        const fn = isMemoComponent(inst.type)
          ? inst.type.type
          : (inst.type as { name?: string });
        if (fn.name === name) total += inst.renderCount;
      }
      return total;
    },
    getQuestionCardRenderCount: (questionId: string) => {
      for (const inst of instances.values()) {
        const fn = isMemoComponent(inst.type)
          ? inst.type.type
          : (inst.type as { name?: string });
        if (
          fn.name === "ExamQuestionCard" &&
          (inst.props.question as { id?: string } | undefined)?.id ===
            questionId
        ) {
          return inst.renderCount;
        }
      }
      return 0;
    },
    findByOcid: (ocid: string) =>
      findAll(rootTree, (el) => el.props["data-ocid"] === ocid)[0] ?? null,
    findAllByOcidPrefix: (prefix: string) =>
      findAll(
        rootTree,
        (el) =>
          typeof el.props["data-ocid"] === "string" &&
          el.props["data-ocid"].startsWith(prefix),
      ),
    textContent: (node = rootTree) => extractText(node),
  };
}

function clickElement(el: ReactElement | null) {
  expect(el).not.toBeNull();
  const onClick = (el?.props as { onClick?: () => void }).onClick;
  expect(onClick).toBeTypeOf("function");
  onClick?.();
}

describe("ExamRunnerPage", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T10:00:00.000Z"));

    mockState.examId = SAMPLE_EXAM.id;
    mockState.owner = "guest";
    mockState.authReady = true;
    mockState.examDoc = SAMPLE_EXAM;
    mockState.examDocsBySha = {};
    mockState.examIndex = makeExamIndex("sha-v1");
    mockState.activeAttempt = null;
    mockState.draft = null;
    mockState.attempts = [];
    mockState.draftFetchedAfterMount = true;
    mockState.activeAttemptFetchedAfterMount = true;
    mockState.attemptsFetchedAfterMount = true;
    mockState.savedDrafts = [];
    mockState.clearedDraftCount = 0;
    mockState.saveProgressMutate.mockReset();
    mockState.saveProgressReset.mockReset();
    mockState.useExamDocumentCalls = [];
    mockState.timedLockStates = [];

    const stubWindow = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      scrollTo: vi.fn(),
    };
    const stubDocument = {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(globalThis, "window", {
      value: stubWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: stubDocument,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    hookRuntime.current = null;
    vi.useRealTimers();
    Object.defineProperty(globalThis, "window", {
      value: origWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: origDocument,
      configurable: true,
      writable: true,
    });
  });

  it("timer ticks do NOT re-render ExamRunnerSession or ExamQuestionCard", () => {
    const tree = mountComponent(<ExamRunnerPage />);

    clickElement(tree.findByOcid("exam_runner.start_section_button"));

    const sessionRendersBefore = tree.getRenderCountByName("ExamRunnerSession");
    const q1RendersBefore = tree.getQuestionCardRenderCount("q1");
    const q2RendersBefore = tree.getQuestionCardRenderCount("q2");
    const timerRendersBefore = tree.getRenderCountByName("ExamTimerBar");

    expect(q1RendersBefore).toBe(1);
    expect(q2RendersBefore).toBe(1);
    expect(tree.textContent(tree.findByOcid("exam_runner.timer_value"))).toBe(
      "00:05",
    );

    // Advance 4,000 ms across 16 ticks x 250 ms (still before 5s timeout)
    for (let i = 0; i < 16; i++) {
      vi.advanceTimersByTime(250);
    }

    expect(tree.textContent(tree.findByOcid("exam_runner.timer_value"))).toBe(
      "00:01",
    );
    expect(tree.getRenderCountByName("ExamTimerBar")).toBeGreaterThan(
      timerRendersBefore,
    );
    expect(tree.getRenderCountByName("ExamRunnerSession")).toBe(
      sessionRendersBefore,
    );
    expect(tree.getQuestionCardRenderCount("q1")).toBe(q1RendersBefore);
    expect(tree.getQuestionCardRenderCount("q2")).toBe(q2RendersBefore);

    tree.unmount();
  });

  it("selecting an answer on Q1 does NOT re-render Q2", () => {
    const tree = mountComponent(<ExamRunnerPage />);

    clickElement(tree.findByOcid("exam_runner.start_section_button"));

    const q1Before = tree.getQuestionCardRenderCount("q1");
    const q2Before = tree.getQuestionCardRenderCount("q2");
    expect(q1Before).toBe(1);
    expect(q2Before).toBe(1);

    clickElement(tree.findByOcid("exam_runner.choice.q1.3"));

    expect(tree.getQuestionCardRenderCount("q1")).toBe(q1Before + 1);
    expect(tree.getQuestionCardRenderCount("q2")).toBe(q2Before);

    const q1Choice3 = tree.findByOcid("exam_runner.choice.q1.3");
    expect((q1Choice3?.props as Record<string, unknown>)["aria-pressed"]).toBe(
      true,
    );

    tree.unmount();
  });

  it("timeout auto-submits once, locks all choices, reveals explanations, and unlocks section 2", () => {
    const tree = mountComponent(<ExamRunnerPage />);

    clickElement(tree.findByOcid("exam_runner.start_section_button"));
    clickElement(tree.findByOcid("exam_runner.choice.q1.1"));

    // Fast-forward past 5s duration + extra ticks
    vi.advanceTimersByTime(5_250);
    vi.advanceTimersByTime(2_500);

    const timerText = tree.textContent(
      tree.findByOcid("exam_runner.timer_value"),
    );
    expect(timerText).toContain("00:00");
    expect(timerText).toContain("Hết giờ");

    const timeoutNotice = tree.findByOcid("exam_runner.timeout_notice");
    expect(timeoutNotice).not.toBeNull();
    expect(tree.textContent(timeoutNotice)).toContain("Hết giờ");

    const allChoices = tree.findAllByOcidPrefix("exam_runner.choice.");
    expect(allChoices.length).toBe(8);
    for (const choice of allChoices) {
      expect((choice.props as Record<string, unknown>).disabled).toBe(true);
    }

    const explanation = tree.findByOcid("exam_runner.explanation.q1");
    expect(explanation).not.toBeNull();
    expect(tree.textContent(explanation)).toContain("Dịch nghĩa:");
    expect(tree.textContent(explanation)).toContain("Vì sao chọn:");

    const step2 = tree.findByOcid("exam_runner.step.2");
    expect((step2?.props as Record<string, unknown>).disabled).toBe(false);

    expect(mockState.saveProgressMutate).toHaveBeenCalledTimes(1);
    const savedSnapshot = mockState.saveProgressMutate.mock
      .calls[0]?.[0] as ExamAttemptRecord;
    expect(savedSnapshot.sections[0]?.status).toBe("timed_out");

    tree.unmount();
  });

  it("hydrates active draft answers and deadline cleanly when navigating away and remounting", () => {
    const examWithLongerSection: ExamDocument = {
      ...SAMPLE_EXAM,
      sections: [
        { ...SAMPLE_EXAM.sections[0]!, durationSeconds: 60 },
        SAMPLE_EXAM.sections[1]!,
      ],
    };
    mockState.examDoc = examWithLongerSection;

    const firstMount = mountComponent(<ExamRunnerPage />);
    clickElement(firstMount.findByOcid("exam_runner.start_section_button"));
    const expectedDeadline = Date.now() + 60_000;

    clickElement(firstMount.findByOcid("exam_runner.choice.q1.2"));
    vi.advanceTimersByTime(200);

    expect(mockState.draft).not.toBeNull();
    expect(mockState.draft?.answers).toEqual({ q1: 1 });
    expect(mockState.draft?.deadlineMs.vocab).toBe(expectedDeadline);

    // Navigate away (unmount)
    firstMount.unmount();

    // 10 seconds pass while away
    vi.advanceTimersByTime(10_000);

    // Simulate returning while Dexie draft query has not yet fetched after mount (stale null)
    const persistedDraft = mockState.draft;
    mockState.draft = null;
    mockState.draftFetchedAfterMount = false;

    const secondMount = mountComponent(<ExamRunnerPage />);
    expect(secondMount.findByOcid("exam_runner.loading_state")).not.toBeNull();
    expect(secondMount.getRenderCountByName("ExamRunnerSession")).toBe(0);

    // Fresh Dexie snapshot resolves
    mockState.draft = persistedDraft;
    mockState.draftFetchedAfterMount = true;
    secondMount.rerender();

    expect(secondMount.findByOcid("exam_runner.loading_state")).toBeNull();
    const q1Choice2 = secondMount.findByOcid("exam_runner.choice.q1.2");
    expect((q1Choice2?.props as Record<string, unknown>)["aria-pressed"]).toBe(
      true,
    );

    // 60s - 10.2s = 49.8s -> Math.ceil = 50s -> "00:50"
    expect(
      secondMount.textContent(
        secondMount.findByOcid("exam_runner.timer_value"),
      ),
    ).toBe("00:50");

    secondMount.unmount();
  });

  it("pins active exam sha256 during an in-progress attempt even when index updates in background", () => {
    const tree = mountComponent(<ExamRunnerPage />);

    // Before starting, no sha256 is pinned
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: SAMPLE_EXAM.id,
      options: undefined,
    });

    // Start Section 1 -> attempt is now in progress, pins sha-v1
    clickElement(tree.findByOcid("exam_runner.start_section_button"));
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: SAMPLE_EXAM.id,
      options: { pinnedSha256: "sha-v1" },
    });

    // Background SWR pack update changes entry sha256 to sha-v2
    mockState.examIndex = makeExamIndex("sha-v2");
    tree.rerender();

    // Active attempt MUST remain pinned to sha-v1
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: SAMPLE_EXAM.id,
      options: { pinnedSha256: "sha-v1" },
    });

    // Finish Section 1 -> move to Section 2 -> start & submit Section 2
    clickElement(tree.findByOcid("exam_runner.submit_section_button"));
    clickElement(tree.findByOcid("exam_runner.next_section_button"));
    clickElement(tree.findByOcid("exam_runner.start_section_button"));
    clickElement(tree.findByOcid("exam_runner.submit_section_button"));

    // All sections completed -> pin is released
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: SAMPLE_EXAM.id,
      options: undefined,
    });

    tree.unmount();
  });

  it("persists examSha256 in ActiveExamDraft and loads v1 (not v2) when reopening draft after index updates", () => {
    const examV1: ExamDocument = {
      ...SAMPLE_EXAM,
      title: "Đề luyện thi N4 bản V1",
    };
    const examV2: ExamDocument = {
      ...SAMPLE_EXAM,
      title: "Đề luyện thi N4 bản V2",
    };
    mockState.examDocsBySha = {
      "sha-v1": examV1,
      "sha-v2": examV2,
    };
    mockState.examDoc = examV2;
    mockState.examIndex = makeExamIndex("sha-v1");

    // 1. Start exam on sha-v1 and save draft
    const firstMount = mountComponent(<ExamRunnerPage />);
    clickElement(firstMount.findByOcid("exam_runner.start_section_button"));
    clickElement(firstMount.findByOcid("exam_runner.choice.q1.2"));
    vi.advanceTimersByTime(200);

    expect(mockState.draft).not.toBeNull();
    expect(mockState.draft?.examSha256).toBe("sha-v1");

    // 2. Unmount and update index in background to sha-v2
    firstMount.unmount();
    const persistedDraft = mockState.draft;
    mockState.examIndex = makeExamIndex("sha-v2");
    mockState.useExamDocumentCalls = [];

    // 3. Remount while draft is still loading -> must NOT request examId/sha-v2 prematurely
    mockState.draft = null;
    mockState.draftFetchedAfterMount = false;
    const secondMount = mountComponent(<ExamRunnerPage />);
    expect(secondMount.findByOcid("exam_runner.loading_state")).not.toBeNull();
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: undefined,
      options: undefined,
    });

    // 4. Draft resolves with examSha256: "sha-v1" -> must request pinnedSha256: "sha-v1" and render V1
    mockState.draft = persistedDraft;
    mockState.draftFetchedAfterMount = true;
    secondMount.rerender();

    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: SAMPLE_EXAM.id,
      options: { pinnedSha256: "sha-v1" },
    });
    expect(secondMount.textContent()).toContain("Đề luyện thi N4 bản V1");
    expect(secondMount.textContent()).not.toContain("Đề luyện thi N4 bản V2");

    secondMount.unmount();
  });

  it("stays in loading skeleton while !authReady so ExamRunnerSession never mounts with GUEST_OWNER", () => {
    mockState.authReady = false;
    mockState.owner = "guest";

    const tree = mountComponent(<ExamRunnerPage />);
    expect(tree.findByOcid("exam_runner.loading_state")).not.toBeNull();
    expect(tree.getRenderCountByName("ExamRunnerSession")).toBe(0);
    expect(mockState.useExamDocumentCalls.at(-1)).toEqual({
      examId: undefined,
      options: undefined,
    });

    // Auth settles to signed-in user
    mockState.authReady = true;
    mockState.owner = "user-99";
    tree.rerender();

    expect(tree.findByOcid("exam_runner.loading_state")).toBeNull();
    expect(tree.getRenderCountByName("ExamRunnerSession")).toBeGreaterThan(0);

    clickElement(tree.findByOcid("exam_runner.start_section_button"));
    expect(mockState.draft?.owner).toBe("user-99");

    tree.unmount();
  });
});
