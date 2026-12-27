import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPackStore } from "../../core/extensions/types";
import { unpackTarEntries } from "../extensions/extensionTransport";
import { createWebAudioAdapter } from "./webAudioAdapter";

function buildTestTar(
  files: ReadonlyArray<{ name: string; bytes: Uint8Array }>,
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  for (const file of files) {
    const header = new Uint8Array(512);
    const nameBytes = new TextEncoder().encode(file.name);
    header.set(nameBytes, 0);
    header.set(new TextEncoder().encode("0000644\0"), 100);
    header.set(new TextEncoder().encode("0000000\0"), 108);
    header.set(new TextEncoder().encode("0000000\0"), 116);
    const sizeOctal = `${file.bytes.byteLength.toString(8).padStart(11, "0")}\0`;
    header.set(new TextEncoder().encode(sizeOctal), 124);
    header.set(new TextEncoder().encode("00000000000\0"), 136);
    header.fill(0x20, 148, 156);
    header[156] = 48; // '0' regular file
    header.set(new TextEncoder().encode("ustar\0"), 257);
    header.set(new TextEncoder().encode("00"), 263);

    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i] ?? 0;
    const checksum = `${sum.toString(8).padStart(6, "0")}\0 `;
    header.set(new TextEncoder().encode(checksum), 148);

    chunks.push(header);
    chunks.push(file.bytes);
    const pad = (512 - (file.bytes.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(new Uint8Array(pad));
  }
  chunks.push(new Uint8Array(1024));

  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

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

  it("plays only the newest of several quick taps, and nothing after stop", async () => {
    const waiting: ((blob: Blob) => void)[] = [];
    const store = makeStore({
      getEntryBlob: vi.fn(
        () => new Promise<Blob>((resolve) => waiting.push(resolve)),
      ),
    });
    const createObjectURL = vi.fn((blob: Blob) => `blob:${blob.size}`);
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const audioEl = new FakeAudioElement();
    const play = vi.spyOn(audioEl, "play");
    const adapter = createWebAudioAdapter({
      store,
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });
    const tap = () => adapter.play({ packId: "audio-n4-vocab", entryKey: "k" });

    const taps = [tap(), tap()];
    waiting[1](new Blob(["22"]));
    waiting[0](new Blob(["1"]));
    await Promise.all(taps);
    expect(play).toHaveBeenCalledOnce();
    expect(audioEl.src).toBe("blob:2");

    const late = tap();
    adapter.stop();
    waiting[2](new Blob(["333"]));
    await late;
    expect(play).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledOnce();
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

    // The browser reports the end of a cancelled word after the next one started.
    let status: string | undefined;
    adapter.subscribe((state) => {
      status = state.status;
    });
    await adapter.play({ fallbackTextJa: "飲む" });
    spoken.onerror?.();
    spoken.onend?.();
    expect(status).toBe("playing");
    speak.mockClear();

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

  it("always emits missing-local-pack without calling signAudioUrl or fetch for audio-n4-exams in both public-open and personal-study builds", async () => {
    for (const profile of ["public-open", "personal-study"] as const) {
      vi.stubEnv("VITE_PACK_PROFILE", profile);
      const store = makeStore({
        getEntryBlob: vi.fn().mockResolvedValue(null),
      });
      const signUrl = vi
        .fn()
        .mockResolvedValue("https://signed.example/q1.opus");
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const adapter = createWebAudioAdapter({
        store,
        signAudioUrl: signUrl,
        createAudioElement: () =>
          new FakeAudioElement() as unknown as HTMLAudioElement,
      });

      const states: Array<{
        status: string;
        tier: string | null;
        errorCode?: string;
      }> = [];
      adapter.subscribe((s) =>
        states.push({ status: s.status, tier: s.tier, errorCode: s.errorCode }),
      );

      await adapter.play({
        packId: "audio-n4-exams",
        entryKey: "n4-2024-07/full.opus",
        remoteObjectPath: "n4/audio-n4-exams-1.0.0.tar",
      });

      expect(signUrl).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(states.at(-1)).toEqual({
        status: "error",
        tier: null,
        errorCode: "missing-local-pack",
      });
      vi.unstubAllEnvs();
    }
  });

  it("uses Tier 2 signed streaming fallback for non-exam packs when local blob is absent", async () => {
    const store = makeStore({
      getEntryBlob: vi.fn().mockResolvedValue(null),
    });
    const signUrl = vi
      .fn()
      .mockResolvedValue("https://signed.example/v001.opus");
    const audioEl = new FakeAudioElement();

    const adapter = createWebAudioAdapter({
      store,
      signAudioUrl: signUrl,
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });

    const states: string[] = [];
    adapter.subscribe((s) => states.push(`${s.status}:${s.tier}`));

    await adapter.play({
      packId: "audio-n4-vocab",
      entryKey: "v001.opus",
      remoteObjectPath: "n4/audio-n4-vocab-1.0.0.tar",
    });

    expect(signUrl).toHaveBeenCalledWith(
      "audio-n4-vocab",
      "n4/audio-n4-vocab-1.0.0.tar",
    );
    expect(audioEl.src).toBe("https://signed.example/v001.opus");
    expect(states).toContain("playing:signed-stream");
  });

  it("plays audio-n4-exams as offline-opus from a locally unpacked .tar archive containing manifest.json and full.opus", async () => {
    const opusBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
    const manifestBytes = new TextEncoder().encode(
      JSON.stringify({
        packId: "audio-n4-exams",
        version: "1.0.0",
        codec: "opus",
      }),
    );
    const tarBytes = buildTestTar([
      { name: "manifest.json", bytes: manifestBytes },
      { name: "n4-2024-07/full.opus", bytes: opusBytes },
    ]);

    const entries = unpackTarEntries(tarBytes);
    const store = makeStore({
      getEntryBlob: vi.fn(async (packId, entryKey) => {
        if (packId !== "audio-n4-exams") return null;
        const raw = entries.get(entryKey);
        return raw ? new Blob([raw], { type: "audio/ogg; codecs=opus" }) : null;
      }),
    });

    const signUrl = vi.fn();
    const fetchSpy = vi.fn();
    const createObjectURL = vi.fn().mockReturnValue("blob:local-tar-exam");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const audioEl = new FakeAudioElement();
    const adapter = createWebAudioAdapter({
      store,
      signAudioUrl: signUrl,
      createAudioElement: () => audioEl as unknown as HTMLAudioElement,
    });

    const states: string[] = [];
    adapter.subscribe((s) => states.push(`${s.status}:${s.tier}`));

    await adapter.play({
      packId: "audio-n4-exams",
      entryKey: "n4-2024-07/full.opus",
    });

    expect(signUrl).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(audioEl.src).toBe("blob:local-tar-exam");
    expect(states).toContain("playing:offline-opus");
    adapter.dispose();
  });
});
