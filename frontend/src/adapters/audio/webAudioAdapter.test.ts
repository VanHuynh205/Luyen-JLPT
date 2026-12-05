import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackStore } from "../../core/extensions/types";
import { createWebAudioAdapter } from "./webAudioAdapter";

class FakeAudioElement extends EventTarget {
  src = "";
  playbackRate = 1;
  currentTime = 0;
  duration = 12;
  preload = "auto";
  paused = true;
  playImpl: () => Promise<void> = async () => {
    this.paused = false;
  };
  pauseCount = 0;

  play(): Promise<void> {
    return this.playImpl();
  }

  pause(): void {
    this.paused = true;
    this.pauseCount += 1;
  }

  load(): void {}
}

function makeStore(
  overrides: Partial<ExtensionPackStore> = {},
): ExtensionPackStore {
  return {
    listInstalled: vi.fn().mockResolvedValue([]),
    getMeta: vi.fn().mockResolvedValue(null),
    getEntryBlob: vi.fn().mockResolvedValue(null),
    getEntryJson: vi.fn().mockResolvedValue(null),
    installPack: vi.fn(),
    removePack: vi.fn().mockResolvedValue(undefined),
    estimateQuota: vi
      .fn()
      .mockResolvedValue({ usageBytes: 0, quotaBytes: 0, persisted: false }),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("webAudioAdapter", () => {
  it("plays offline Opus Blob via ObjectURL without calling sign-audio-pack or speechSynthesis, and revokes ObjectURL on stop/dispose", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], {
      type: "audio/ogg; codecs=opus",
    });
    const store = makeStore({
      getEntryBlob: vi.fn().mockResolvedValue(blob),
    });
    const signUrl = vi.fn();
    const audioEl = new FakeAudioElement();
    const createObjectURL = vi.fn().mockReturnValue("blob:offline-1");
    const revokeObjectURL = vi.fn();
    const speak = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "ja-JP" }],
      speak,
      cancel: vi.fn(),
    });

    const adapter = createWebAudioAdapter({
      store,
      signAudioUrl: signUrl,
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });

    const states: string[] = [];
    adapter.subscribe((s) => states.push(`${s.status}:${s.tier}`));

    await adapter.play({
      packId: "audio-n4-exams",
      entryKey: "n4-2024-07/q1.opus",
      remoteObjectPath: "n4/audio-n4-exams-1.0.0.tar",
      fallbackTextJa: "こんにちは",
    });

    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(audioEl.src).toBe("blob:offline-1");
    expect(signUrl).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
    expect(states).toContain("playing:offline-opus");

    adapter.stop();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:offline-1");

    adapter.dispose();
  });

  it("falls back to Web Speech ja-JP and surfaces missing-ja-voice when no Japanese voice exists", async () => {
    const store = makeStore();
    const speak = vi.fn();
    const cancel = vi.fn();

    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "ja-JP", localService: true }],
      speak,
      cancel,
    });

    const adapter = createWebAudioAdapter({
      store,
      signAudioUrl: vi.fn().mockResolvedValue(null),
    });

    await adapter.play({ fallbackTextJa: "食べる" });
    expect(speak).toHaveBeenCalledTimes(1);
    const spoken = speak.mock.calls[0]?.[0] as FakeUtterance;
    expect(spoken.lang).toBe("ja-JP");
    expect(spoken.text).toBe("食べる");

    // Reject cloud-only Japanese voices (localService: false) without calling speak()
    const cloudSpeak = vi.fn();
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "ja-JP", localService: false }],
      speak: cloudSpeak,
      cancel,
    });
    let lastError: string | undefined;
    adapter.subscribe((s) => {
      if (s.status === "error") lastError = s.errorCode;
    });

    await adapter.play({ fallbackTextJa: "食べる" });
    expect(cloudSpeak).not.toHaveBeenCalled();
    expect(lastError).toBe("missing-ja-voice");

    // Reject empty voice list without calling speak()
    const emptySpeak = vi.fn();
    lastError = undefined;
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [],
      speak: emptySpeak,
      cancel,
    });

    await adapter.play({ fallbackTextJa: "食べる" });
    expect(emptySpeak).not.toHaveBeenCalled();
    expect(lastError).toBe("missing-ja-voice");

    // Now test missing ja-JP voice
    const enOnlySpeak = vi.fn();
    lastError = undefined;
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "en-US", localService: true }],
      speak: enOnlySpeak,
      cancel,
    });

    await adapter.play({ fallbackTextJa: "食べる" });
    expect(enOnlySpeak).not.toHaveBeenCalled();
    expect(lastError).toBe("missing-ja-voice");
  });

  it("rejects Japanese voice with unverified localService: undefined without calling speak()", async () => {
    const store = makeStore();
    const speak = vi.fn();
    const cancel = vi.fn();

    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "ja-JP", localService: undefined }],
      speak,
      cancel,
    });

    const adapter = createWebAudioAdapter({
      store,
      signAudioUrl: vi.fn().mockResolvedValue(null),
    });

    let lastError: string | undefined;
    adapter.subscribe((s) => {
      if (s.status === "error") lastError = s.errorCode;
    });

    await adapter.play({ fallbackTextJa: "食べる" });
    expect(speak).not.toHaveBeenCalled();
    expect(lastError).toBe("missing-ja-voice");
  });

  it("handles NotAllowedError from audio.play() as autoplay-blocked cleanly", async () => {
    const blob = new Blob([new Uint8Array([1, 2])], { type: "audio/ogg" });
    const store = makeStore({ getEntryBlob: vi.fn().mockResolvedValue(blob) });
    const audioEl = new FakeAudioElement();
    const notAllowed = new Error("user gesture required");
    notAllowed.name = "NotAllowedError";
    audioEl.playImpl = async () => {
      throw notAllowed;
    };

    vi.stubGlobal("URL", {
      createObjectURL: vi.fn().mockReturnValue("blob:blocked"),
      revokeObjectURL: vi.fn(),
    });

    const adapter = createWebAudioAdapter({
      store,
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });

    let lastState = {
      status: "idle",
      errorCode: undefined as string | undefined,
    };
    adapter.subscribe((s) => {
      lastState = { status: s.status, errorCode: s.errorCode };
    });

    await expect(
      adapter.play({
        packId: "audio-n4-exams",
        entryKey: "n4-2024-07/q1.opus",
      }),
    ).resolves.toBeUndefined();

    expect(lastState).toEqual({
      status: "error",
      errorCode: "autoplay-blocked",
    });
  });

  it("clamps setRate strictly to 0.75..1.25", () => {
    const audioEl = new FakeAudioElement();
    const adapter = createWebAudioAdapter({
      store: makeStore(),
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });

    const rates: number[] = [];
    adapter.subscribe((s) => rates.push(s.playbackRate));

    adapter.setRate(0.2);
    adapter.setRate(2.5);
    adapter.setRate(1.15);

    expect(rates.slice(-3)).toEqual([0.75, 1.25, 1.15]);
  });
});
