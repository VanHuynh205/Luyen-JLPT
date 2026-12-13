import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_SCENE_NOTICE,
  SCENE_NOTICE_STORAGE_KEY,
  dismissNoticePermanently,
  isNoticePermanentlyDismissed,
  readDismissedNoticeIds,
  shouldShowSceneNotice,
} from "./sceneNotice";

function stubLocalStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  const localStorage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
  vi.stubGlobal("window", { localStorage });
  return { map, localStorage };
}

describe("sceneNotice", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the current scene notice on a clean storage state", () => {
    stubLocalStorage();
    expect(readDismissedNoticeIds()).toEqual([]);
    expect(isNoticePermanentlyDismissed(CURRENT_SCENE_NOTICE.id)).toBe(false);
    expect(shouldShowSceneNotice()).toBe(true);
  });

  it("persists permanent dismissal for the current notice version only", () => {
    const { map } = stubLocalStorage();
    dismissNoticePermanently(CURRENT_SCENE_NOTICE.id);

    expect(isNoticePermanentlyDismissed(CURRENT_SCENE_NOTICE.id)).toBe(true);
    expect(shouldShowSceneNotice(CURRENT_SCENE_NOTICE.id)).toBe(false);
    expect(shouldShowSceneNotice()).toBe(false);

    // Calling again does not duplicate the ID.
    dismissNoticePermanently(CURRENT_SCENE_NOTICE.id);
    expect(readDismissedNoticeIds()).toEqual([CURRENT_SCENE_NOTICE.id]);
    expect(JSON.parse(map.get(SCENE_NOTICE_STORAGE_KEY) ?? "[]")).toEqual([
      CURRENT_SCENE_NOTICE.id,
    ]);

    // A future notice version ID still shows automatically.
    expect(shouldShowSceneNotice("scene-mode-v0.7.0")).toBe(true);
  });

  it("preserves previously dismissed notice IDs when dismissing a newer version", () => {
    stubLocalStorage({
      [SCENE_NOTICE_STORAGE_KEY]: JSON.stringify(["scene-mode-v0.5.0"]),
    });

    expect(shouldShowSceneNotice(CURRENT_SCENE_NOTICE.id)).toBe(true);
    dismissNoticePermanently(CURRENT_SCENE_NOTICE.id);

    expect(readDismissedNoticeIds()).toEqual([
      "scene-mode-v0.5.0",
      CURRENT_SCENE_NOTICE.id,
    ]);
    expect(shouldShowSceneNotice("scene-mode-v0.5.0")).toBe(false);
    expect(shouldShowSceneNotice(CURRENT_SCENE_NOTICE.id)).toBe(false);
    expect(shouldShowSceneNotice("scene-mode-v0.7.0")).toBe(true);
  });

  it("handles malformed or non-array localStorage gracefully", () => {
    stubLocalStorage({
      [SCENE_NOTICE_STORAGE_KEY]: "{not-valid-json",
    });
    expect(readDismissedNoticeIds()).toEqual([]);
    expect(shouldShowSceneNotice()).toBe(true);

    stubLocalStorage({
      [SCENE_NOTICE_STORAGE_KEY]: JSON.stringify({ id: "bad" }),
    });
    expect(readDismissedNoticeIds()).toEqual([]);
    expect(shouldShowSceneNotice()).toBe(true);

    stubLocalStorage({
      [SCENE_NOTICE_STORAGE_KEY]: JSON.stringify([
        123,
        "",
        "   ",
        "scene-mode-v0.5.0",
        "scene-mode-v0.5.0",
      ]),
    });
    expect(readDismissedNoticeIds()).toEqual(["scene-mode-v0.5.0"]);
  });

  it("ignores storage errors safely", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("quota");
        },
      },
    });
    expect(readDismissedNoticeIds()).toEqual([]);
    expect(shouldShowSceneNotice()).toBe(true);
    expect(() =>
      dismissNoticePermanently(CURRENT_SCENE_NOTICE.id),
    ).not.toThrow();
  });
});
