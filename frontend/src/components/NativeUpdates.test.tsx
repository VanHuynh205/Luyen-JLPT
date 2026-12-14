import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NativeUpdates,
  checkForNativeUpdate,
  triggerNativeUpdateInstall,
  useNativeUpdateState,
} from "./NativeUpdates";

const effectHarness = vi.hoisted(() => ({
  cleanups: [] as Array<() => void>,
  runCleanup() {
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup();
    }
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect(effect: () => undefined | (() => void)) {
      const cleanup = effect();
      if (typeof cleanup === "function") {
        effectHarness.cleanups.push(cleanup);
      }
    },
    useSyncExternalStore<T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ) {
      return getSnapshot();
    },
  };
});

const mockState = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  getVersion: vi.fn(async () => "0.6.0"),
  checkAndroidUpdate: vi.fn(),
  downloadAndInstallAndroidUpdate: vi.fn(),
  desktopCheck: vi.fn(),
  openUrl: vi.fn(async (_url?: string) => undefined),
  relaunch: vi.fn(async () => undefined),
  isQuickLookupOverlayWindow: vi.fn(() => false),
  toast: {
    info: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => mockState.isTauri(),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => mockState.getVersion(),
}));

vi.mock("@/adapters/native/androidUpdate", () => ({
  nativeReleases: "https://github.com/VanHuynh205/Luyen-JLPT/releases",
  checkAndroidUpdate: (...args: unknown[]) =>
    mockState.checkAndroidUpdate(...args),
  downloadAndInstallAndroidUpdate: (...args: unknown[]) =>
    mockState.downloadAndInstallAndroidUpdate(...args),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: (...args: unknown[]) => mockState.desktopCheck(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (url: string) => mockState.openUrl(url),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: () => mockState.relaunch(),
}));

vi.mock("@/adapters/native/windowContext", () => ({
  isQuickLookupOverlayWindow: () => mockState.isQuickLookupOverlayWindow(),
}));

vi.mock("sonner", () => ({
  toast: mockState.toast,
}));

function createEventBus() {
  const map = new Map<string, Set<() => void>>();
  return {
    addEventListener(type: string, listener: () => void) {
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      map.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      for (const listener of map.get(type) ?? []) {
        listener();
      }
    },
  };
}

let windowBus: ReturnType<typeof createEventBus>;
let documentBus: ReturnType<typeof createEventBus>;
let visibilityState: DocumentVisibilityState = "visible";

function setPlatform(userAgent: string, onLine = true) {
  vi.stubGlobal("navigator", { userAgent, onLine });
}

describe("NativeUpdates", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    windowBus = createEventBus();
    documentBus = createEventBus();
    visibilityState = "visible";
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: windowBus.addEventListener,
      removeEventListener: windowBus.removeEventListener,
    });
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: documentBus.addEventListener,
      removeEventListener: documentBus.removeEventListener,
    });

    mockState.isTauri.mockReset().mockReturnValue(true);
    mockState.getVersion.mockReset().mockResolvedValue("0.6.0");
    mockState.checkAndroidUpdate.mockReset();
    mockState.downloadAndInstallAndroidUpdate.mockReset();
    mockState.desktopCheck.mockReset();
    mockState.openUrl.mockReset().mockResolvedValue(undefined);
    mockState.relaunch.mockReset().mockResolvedValue(undefined);
    mockState.isQuickLookupOverlayWindow.mockReset().mockReturnValue(false);
    for (const fn of Object.values(mockState.toast)) {
      fn.mockReset();
    }
  });

  afterEach(() => {
    effectHarness.runCleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns 'error' instead of 'up-to-date' when Android check hits internal timeout", async () => {
    setPlatform("Mozilla/5.0 (Linux; Android 14)");
    mockState.checkAndroidUpdate.mockImplementation(
      (_version: string, signal: AbortSignal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(undefined), {
            once: true,
          });
        }),
    );

    const pending = checkForNativeUpdate();
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(pending).resolves.toBe("error");
  });

  it("returns 'error' for invalid metadata and 'incompatible' with releases action for oversized APK", async () => {
    setPlatform("Mozilla/5.0 (Linux; Android 14)");

    mockState.checkAndroidUpdate.mockResolvedValueOnce({ kind: "invalid" });
    await expect(checkForNativeUpdate()).resolves.toBe("error");

    mockState.checkAndroidUpdate.mockResolvedValueOnce({
      kind: "incompatible",
      version: "0.7.0",
      sizeBytes: 120_000_000,
    });
    await expect(checkForNativeUpdate()).resolves.toBe("incompatible");
    const toastCall =
      mockState.toast.warning.mock.calls[0] ??
      mockState.toast.error.mock.calls[0];
    expect(toastCall).toBeDefined();
    toastCall?.[1]?.action?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockState.openUrl).toHaveBeenCalledWith(
      "https://github.com/VanHuynh205/Luyen-JLPT/releases",
    );
  });

  it("throttles Windows download progress toast updates by integer percent and uses 600s timeout", async () => {
    setPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const close = vi.fn(async () => undefined);
    const downloadAndInstall = vi.fn(
      async (
        onEvent: (event: {
          event: "Started" | "Progress" | "Finished";
          data?: { contentLength?: number; chunkLength?: number };
        }) => void,
      ) => {
        onEvent({ event: "Started", data: { contentLength: 1000 } });
        onEvent({ event: "Progress", data: { chunkLength: 10 } });
        onEvent({ event: "Progress", data: { chunkLength: 1 } });
        onEvent({ event: "Progress", data: { chunkLength: 1 } });
        onEvent({ event: "Progress", data: { chunkLength: 1 } });
        onEvent({ event: "Progress", data: { chunkLength: 487 } });
        onEvent({ event: "Finished" });
      },
    );

    mockState.desktopCheck
      .mockResolvedValueOnce({ version: "0.6.1", close })
      .mockResolvedValueOnce({
        version: "0.6.1",
        downloadAndInstall,
        close,
      });

    await expect(checkForNativeUpdate()).resolves.toBe("available");
    expect(mockState.desktopCheck).toHaveBeenCalledWith({ timeout: 15_000 });

    await triggerNativeUpdateInstall();
    expect(downloadAndInstall).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 600_000,
    });
    const progressMessages = mockState.toast.loading.mock.calls.map((call) =>
      String(call[0]),
    );
    expect(progressMessages.filter((msg) => msg.includes("(1%)"))).toHaveLength(
      1,
    );
    expect(progressMessages.some((msg) => msg.includes("(50%)"))).toBe(true);
  });

  it("shows an error toast with releases action when desktop install finds no update", async () => {
    setPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const close = vi.fn(async () => undefined);
    mockState.desktopCheck
      .mockResolvedValueOnce({ version: "0.6.1", close })
      .mockResolvedValueOnce(null);

    await expect(checkForNativeUpdate()).resolves.toBe("available");
    await triggerNativeUpdateInstall();

    expect(mockState.toast.error).toHaveBeenCalledTimes(1);
    mockState.toast.error.mock.calls[0]?.[1]?.action?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockState.openUrl).toHaveBeenCalledWith(
      "https://github.com/VanHuynh205/Luyen-JLPT/releases",
    );
  });

  it("re-checks on visibilitychange after 5-minute cooldown and skips quick-lookup overlay", async () => {
    setPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    mockState.desktopCheck.mockResolvedValue(null);

    mockState.isQuickLookupOverlayWindow.mockReturnValue(true);
    NativeUpdates();
    await vi.advanceTimersByTimeAsync(100);
    expect(mockState.desktopCheck).not.toHaveBeenCalled();
    effectHarness.runCleanup();

    mockState.isQuickLookupOverlayWindow.mockReturnValue(false);
    NativeUpdates();
    await vi.advanceTimersByTimeAsync(100);
    expect(mockState.desktopCheck).toHaveBeenCalledTimes(1);

    visibilityState = "hidden";
    documentBus.dispatch("visibilitychange");
    visibilityState = "visible";
    documentBus.dispatch("visibilitychange");
    await vi.advanceTimersByTimeAsync(100);
    expect(mockState.desktopCheck).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    documentBus.dispatch("visibilitychange");
    await vi.advanceTimersByTimeAsync(100);
    expect(mockState.desktopCheck).toHaveBeenCalledTimes(2);
  });

  it("syncs detected update version into useNativeUpdateState for inline UI", async () => {
    setPlatform("Mozilla/5.0 (Linux; Android 14)");
    const androidUpdate = {
      version: "0.6.1",
      versionCode: 6001,
      url: "https://github.com/VanHuynh205/Luyen-JLPT/releases/download/v0.6.1/Luyen-JLPT-android.apk",
      sha256: "a".repeat(64),
      sizeBytes: 44_000_000,
    };
    mockState.checkAndroidUpdate.mockResolvedValueOnce({
      kind: "available",
      update: androidUpdate,
    });

    await checkForNativeUpdate();
    expect(useNativeUpdateState()).toMatchObject({
      status: "available",
      platform: "android",
      availableVersion: "0.6.1",
      installing: false,
    });
  });

  it("ignores stale out-of-order check results so an older error never overwrites newer available state", async () => {
    setPlatform("Mozilla/5.0 (Linux; Android 14)");
    let rejectSlow!: (reason: Error) => void;
    const slowPromise = new Promise<never>((_resolve, reject) => {
      rejectSlow = reject;
    });
    const androidUpdate = {
      version: "0.6.1",
      versionCode: 6001,
      url: "https://github.com/VanHuynh205/Luyen-JLPT/releases/download/v0.6.1/Luyen-JLPT-android.apk",
      sha256: "a".repeat(64),
      sizeBytes: 44_000_000,
    };

    mockState.checkAndroidUpdate
      .mockReturnValueOnce(slowPromise)
      .mockResolvedValueOnce({ kind: "available", update: androidUpdate });

    const firstCheck = checkForNativeUpdate();
    const secondCheck = checkForNativeUpdate();

    await expect(secondCheck).resolves.toBe("available");
    expect(useNativeUpdateState()).toMatchObject({
      status: "available",
      platform: "android",
      availableVersion: "0.6.1",
    });

    rejectSlow(new Error("network timeout"));
    await expect(firstCheck).resolves.toBe("available");

    expect(useNativeUpdateState()).toMatchObject({
      status: "available",
      platform: "android",
      availableVersion: "0.6.1",
    });

    // Also verify a stale "up-to-date" result returns the newer "available" status
    let resolveSlowUpToDate!: (value: { kind: "up-to-date" }) => void;
    const slowUpToDate = new Promise<{ kind: "up-to-date" }>((resolve) => {
      resolveSlowUpToDate = resolve;
    });
    mockState.checkAndroidUpdate
      .mockReturnValueOnce(slowUpToDate)
      .mockResolvedValueOnce({ kind: "available", update: androidUpdate });

    const staleCheck = checkForNativeUpdate();
    const freshCheck = checkForNativeUpdate();
    await expect(freshCheck).resolves.toBe("available");

    resolveSlowUpToDate({ kind: "up-to-date" });
    await expect(staleCheck).resolves.toBe("available");
    expect(useNativeUpdateState()).toMatchObject({
      status: "available",
      platform: "android",
      availableVersion: "0.6.1",
    });
  });
});
