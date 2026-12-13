import {
  CURRENT_SCENE_NOTICE,
  SCENE_NOTICE_STORAGE_KEY,
  resetPageLoadDismissedNoticesForTests,
} from "@/core/sceneNotice";
import type { MotionState } from "@/hooks/useMotionPreference";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  examLocked: false,
  motion: {
    preference: "auto",
    mode: "full",
    qualityPreference: "auto",
    qualityTier: "high",
    autoStep: 0,
    osReduced: false,
    webglSupported: true,
    lowPerf: false,
    setPreference: vi.fn(),
    setQualityPreference: vi.fn(),
    markLowPerf: vi.fn(),
    stepDownQualityTier: vi.fn(),
  } as MotionState,
}));

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  states: [] as unknown[],
  reset() {
    this.active = false;
    this.cursor = 0;
    this.states = [];
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realUseState = actual.useState;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!hookHarness.active) {
        return realUseState(initial);
      }
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookHarness.states[idx] as T;
        hookHarness.states[idx] =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      };
      return [hookHarness.states[idx] as T, setState] as const;
    },
  };
});

vi.mock("@/hooks/useExamTimedLock", () => ({
  useExamTimedLock: () => mocks.examLocked,
}));

vi.mock("@/hooks/useMotionPreference", () => ({
  useMotionPreference: () => mocks.motion,
}));

import { SceneModeNotice } from "./SceneModeNotice";

function findByOcid(
  node: ReactNode,
  ocid: string,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findByOcid(child, ocid);
      if (match) return match;
    }
    return null;
  }
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props?.["data-ocid"] === ocid) return el;
  return findByOcid(el.props?.children as ReactNode, ocid);
}

function renderWithHarness(): ReactNode {
  hookHarness.active = true;
  hookHarness.cursor = 0;
  try {
    return SceneModeNotice();
  } finally {
    hookHarness.active = false;
  }
}

describe("SceneModeNotice", () => {
  let storageMap: Map<string, string>;

  beforeEach(() => {
    hookHarness.reset();
    resetPageLoadDismissedNoticesForTests();
    storageMap = new Map();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageMap.set(key, value);
        },
        removeItem: (key: string) => {
          storageMap.delete(key);
        },
      },
    });
    mocks.examLocked = false;
    mocks.motion = {
      preference: "auto",
      mode: "full",
      qualityPreference: "auto",
      qualityTier: "high",
      autoStep: 0,
      osReduced: false,
      webglSupported: true,
      lowPerf: false,
      setPreference: vi.fn(),
      setQualityPreference: vi.fn(),
      markLowPerf: vi.fn(),
      stepDownQualityTier: vi.fn(),
    };
  });

  afterEach(() => {
    hookHarness.reset();
    resetPageLoadDismissedNoticesForTests();
    vi.unstubAllGlobals();
  });

  it("renders notice on initial visit with 3D default selected and print:hidden", () => {
    const html = renderToStaticMarkup(<SceneModeNotice />);
    expect(html).toContain('data-ocid="scene_mode.notice"');
    expect(html).toContain(`data-notice-id="${CURRENT_SCENE_NOTICE.id}"`);
    expect(html).toContain('aria-label="Thông báo chế độ giao diện"');
    expect(html).toContain("print:hidden");
    expect(html).toContain("desktop-blur-safe");
    expect(html).toContain('data-ocid="scene_mode.notice.mode_auto"');
    expect(html).toContain('data-ocid="scene_mode.notice.mode_eco"');
    expect(html).toContain('data-ocid="scene_mode.notice.mode_static2d"');
    expect(html).toContain('data-ocid="scene_mode.notice.close_button"');
    expect(html).toContain('data-ocid="scene_mode.notice.later_button"');
    expect(html).toContain(
      'data-ocid="scene_mode.notice.dismiss_forever_button"',
    );
  });

  it("hides during timed exam lock", () => {
    mocks.examLocked = true;
    const html = renderToStaticMarkup(<SceneModeNotice />);
    expect(html).toBe("");
  });

  it("hides immediately when current notice version was permanently dismissed", () => {
    storageMap.set(
      SCENE_NOTICE_STORAGE_KEY,
      JSON.stringify([CURRENT_SCENE_NOTICE.id]),
    );
    const html = renderToStaticMarkup(<SceneModeNotice />);
    expect(html).toBe("");
  });

  it("still shows when only an older notice version was permanently dismissed", () => {
    storageMap.set(
      SCENE_NOTICE_STORAGE_KEY,
      JSON.stringify(["scene-mode-v0.5.0"]),
    );
    const html = renderToStaticMarkup(<SceneModeNotice />);
    expect(html).toContain('data-ocid="scene_mode.notice"');
  });

  it("dismisses temporarily on close/later without writing localStorage, survives remounts, and reappears on reload", () => {
    const initialTree = renderWithHarness();
    const laterBtn = findByOcid(initialTree, "scene_mode.notice.later_button");
    expect(laterBtn).not.toBeNull();
    (laterBtn?.props.onClick as () => void)();

    expect(renderWithHarness()).toBeNull();
    expect(storageMap.has(SCENE_NOTICE_STORAGE_KEY)).toBe(false);

    // Simulating an in-session remount (e.g. AccountProgress sign-in/out) stays hidden.
    hookHarness.reset();
    expect(renderWithHarness()).toBeNull();

    // Simulating a full page reload resets in-memory state and shows the notice again.
    resetPageLoadDismissedNoticesForTests();
    hookHarness.reset();
    expect(renderWithHarness()).not.toBeNull();
  });

  it("persists permanent dismissal for current notice version on dismiss_forever click", () => {
    const initialTree = renderWithHarness();
    const foreverBtn = findByOcid(
      initialTree,
      "scene_mode.notice.dismiss_forever_button",
    );
    expect(foreverBtn).not.toBeNull();
    (foreverBtn?.props.onClick as () => void)();

    expect(renderWithHarness()).toBeNull();
    expect(
      JSON.parse(storageMap.get(SCENE_NOTICE_STORAGE_KEY) ?? "[]"),
    ).toEqual([CURRENT_SCENE_NOTICE.id]);

    // Fresh page reload keeps notice hidden.
    resetPageLoadDismissedNoticesForTests();
    hookHarness.reset();
    expect(renderWithHarness()).toBeNull();
  });

  it("preserves reduced motion when choosing eco/static2d and only overrides reduced motion for 3D auto", () => {
    mocks.motion.mode = "reduced";
    const tree = renderWithHarness();

    const ecoBtn = findByOcid(tree, "scene_mode.notice.mode_eco");
    (ecoBtn?.props.onClick as () => void)();
    expect(mocks.motion.setQualityPreference).toHaveBeenCalledWith("eco");
    expect(mocks.motion.setPreference).not.toHaveBeenCalled();

    const staticBtn = findByOcid(tree, "scene_mode.notice.mode_static2d");
    (staticBtn?.props.onClick as () => void)();
    expect(mocks.motion.setQualityPreference).toHaveBeenCalledWith("static2d");
    expect(mocks.motion.setPreference).not.toHaveBeenCalled();

    const autoBtn = findByOcid(tree, "scene_mode.notice.mode_auto");
    (autoBtn?.props.onClick as () => void)();
    expect(mocks.motion.setQualityPreference).toHaveBeenCalledWith("auto");
    expect(mocks.motion.setPreference).toHaveBeenCalledWith("full");
  });
});
