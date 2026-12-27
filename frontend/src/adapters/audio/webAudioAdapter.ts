import type {
  AudioErrorCode,
  AudioPlaybackState,
  AudioPlaybackTier,
  AudioPort,
  AudioSourceSpec,
  ShadowingLoop,
} from "../../core/audio/types";
import type {
  ExtensionPackId,
  ExtensionPackStore,
} from "../../core/extensions/types";
import { supabase } from "../auth/client";
import { extensionPackStore } from "../extensions/index";
import {
  type MediaSessionController,
  attachMediaSession,
} from "./mediaSessionBridge";

const MIN_RATE = 0.75;
const MAX_RATE = 1.25;

export function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

export async function signAudioPackUrl(
  packId: ExtensionPackId,
  objectPath: string,
): Promise<{ signedUrl: string } | { errorCode: AudioErrorCode }> {
  if (!supabase) return { errorCode: "auth-required" };
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { errorCode: "network" };
  }
  const { data: sessionData } = await supabase.auth.getSession();
  const session = sessionData.session;
  if (!session?.access_token || !session.user.email_confirmed_at) {
    return { errorCode: "auth-required" };
  }
  const { data, error } = await supabase.functions.invoke("sign-audio-pack", {
    body: { packId, objectPath },
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (error || !data || typeof data.signedUrl !== "string") {
    return { errorCode: "network" };
  }
  return { signedUrl: data.signedUrl };
}

export interface WebAudioAdapterDeps {
  store?: ExtensionPackStore;
  signAudioUrl?: (
    packId: ExtensionPackId,
    objectPath: string,
  ) => Promise<string | null>;
  createAudioElement?: () => HTMLAudioElement;
}

const INITIAL_STATE: AudioPlaybackState = {
  status: "idle",
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  tier: null,
};

export function createWebAudioAdapter(
  deps: WebAudioAdapterDeps = {},
): AudioPort {
  const store = deps.store ?? extensionPackStore;
  const listeners = new Set<(state: AudioPlaybackState) => void>();

  let state: AudioPlaybackState = { ...INITIAL_STATE };
  let audio: HTMLAudioElement | null = null;
  let activeObjectUrl: string | null = null;
  let activeLoop: ShadowingLoop | null = null;
  let singlePlayLock = false;
  let mediaSession: MediaSessionController | null = null;
  let disposed = false;
  let latestRun = 0;

  const emit = (patch: Partial<AudioPlaybackState>) => {
    state = { ...state, ...patch };
    mediaSession?.updatePlayback(state);
    for (const listener of listeners) {
      listener(state);
    }
  };

  const revokeActiveUrl = () => {
    if (activeObjectUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
      URL.revokeObjectURL(activeObjectUrl);
    }
    activeObjectUrl = null;
  };

  const clearMediaSession = () => {
    mediaSession?.clear();
    mediaSession = null;
  };

  const cancelSpeech = () => {
    if (
      typeof speechSynthesis !== "undefined" &&
      typeof speechSynthesis.cancel === "function"
    ) {
      try {
        speechSynthesis.cancel();
      } catch {
        // Ignore WebView speech cancel errors.
      }
    }
  };

  const handleTimeUpdate = () => {
    if (!audio) return;
    if (
      activeLoop?.enabled &&
      activeLoop.endSec > activeLoop.startSec &&
      audio.currentTime >= activeLoop.endSec
    ) {
      audio.currentTime = activeLoop.startSec;
    }
    emit({
      currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    });
  };

  const handleEnded = () => {
    if (
      activeLoop?.enabled &&
      activeLoop.endSec > activeLoop.startSec &&
      audio
    ) {
      audio.currentTime = activeLoop.startSec;
      void audio.play().catch(() => {});
      return;
    }
    emit({
      status: "ended",
      currentTime:
        audio && Number.isFinite(audio.duration) ? audio.duration : 0,
    });
  };

  const handlePauseEvent = () => {
    if (state.status === "playing") {
      emit({ status: "paused" });
    }
  };

  const handlePlayEvent = () => {
    if (state.status === "paused" || state.status === "loading") {
      emit({ status: "playing", errorCode: undefined });
    }
  };

  const ensureAudioElement = (): HTMLAudioElement => {
    if (audio) return audio;
    const el = deps.createAudioElement
      ? deps.createAudioElement()
      : new Audio();
    el.preload = "auto";
    el.addEventListener("timeupdate", handleTimeUpdate);
    el.addEventListener("ended", handleEnded);
    el.addEventListener("pause", handlePauseEvent);
    el.addEventListener("play", handlePlayEvent);
    audio = el;
    return el;
  };

  const teardownAudio = () => {
    cancelSpeech();
    if (audio) {
      audio.pause();
      audio.src = "";
    }
    revokeActiveUrl();
  };

  const setupMediaSession = (source: AudioSourceSpec) => {
    clearMediaSession();
    if (!source.mediaInfo) return;
    mediaSession = attachMediaSession({
      onPlay: () => {
        void port.resume();
      },
      onPause: () => port.pause(),
      onStop: () => port.stop(),
      onSeekBackward: singlePlayLock
        ? undefined
        : () => {
            port.seek(Math.max(0, state.currentTime - 5));
          },
      onSeekForward: singlePlayLock
        ? undefined
        : () => {
            port.seek(
              state.duration > 0
                ? Math.min(state.duration, state.currentTime + 5)
                : state.currentTime + 5,
            );
          },
    });
    mediaSession.updateMetadata(source.mediaInfo);
  };

  const playUrl = async (
    src: string,
    tier: AudioPlaybackTier,
    rate: number,
  ): Promise<void> => {
    const run = latestRun;
    const el = ensureAudioElement();
    el.src = src;
    el.playbackRate = rate;
    el.currentTime =
      activeLoop?.enabled && activeLoop.startSec > 0 ? activeLoop.startSec : 0;
    try {
      await el.play();
      if (disposed || run !== latestRun) return;
      emit({
        status: "playing",
        tier,
        playbackRate: rate,
        currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        errorCode: undefined,
      });
    } catch (error) {
      if (disposed || run !== latestRun) return;
      const isNotAllowed =
        error instanceof Error && error.name === "NotAllowedError";
      emit({
        status: "error",
        tier,
        errorCode: isNotAllowed ? "autoplay-blocked" : "network",
      });
    }
  };

  const playWebSpeech = (textJa: string, rate: number): void => {
    if (
      typeof speechSynthesis === "undefined" ||
      typeof SpeechSynthesisUtterance === "undefined"
    ) {
      emit({
        status: "error",
        tier: "web-speech",
        errorCode: "missing-ja-voice",
      });
      return;
    }

    const voices = speechSynthesis.getVoices?.() ?? [];
    const jaVoice = voices.find(
      (v) => v.lang?.toLowerCase().startsWith("ja") && v.localService === true,
    );
    if (!jaVoice) {
      emit({
        status: "error",
        tier: "web-speech",
        errorCode: "missing-ja-voice",
      });
      return;
    }

    cancelSpeech();
    const run = latestRun;
    const utterance = new SpeechSynthesisUtterance(textJa);
    utterance.lang = "ja-JP";
    utterance.rate = rate;
    if (jaVoice) utterance.voice = jaVoice;
    utterance.onstart = () => {
      if (!disposed && run === latestRun) {
        emit({
          status: "playing",
          tier: "web-speech",
          playbackRate: rate,
          errorCode: undefined,
        });
      }
    };
    utterance.onend = () => {
      if (!disposed && run === latestRun) {
        emit({ status: "ended", tier: "web-speech" });
      }
    };
    utterance.onerror = () => {
      if (!disposed && run === latestRun) {
        emit({
          status: "error",
          tier: "web-speech",
          errorCode: "missing-ja-voice",
        });
      }
    };
    emit({
      status: "playing",
      tier: "web-speech",
      playbackRate: rate,
      currentTime: 0,
      duration: 0,
      errorCode: undefined,
    });
    speechSynthesis.speak(utterance);
  };

  const port: AudioPort = {
    async play(source, options) {
      if (disposed) return;
      const rate = clampPlaybackRate(options?.rate ?? state.playbackRate);
      activeLoop = options?.loop ?? null;
      singlePlayLock = options?.singlePlayLock === true;

      // Tapping again while a file is still loading must not play both.
      const run = ++latestRun;
      teardownAudio();
      emit({
        status: "loading",
        currentTime: 0,
        duration: 0,
        playbackRate: rate,
        tier: null,
        errorCode: undefined,
      });
      setupMediaSession(source);

      // Tier 1: Offline Opus Blob from ExtensionPackStore
      if (source.packId && source.entryKey) {
        const blob = await store
          .getEntryBlob(source.packId, source.entryKey)
          .catch(() => null);
        if (disposed || run !== latestRun) return;
        if (blob) {
          const objectUrl = URL.createObjectURL(blob);
          activeObjectUrl = objectUrl;
          await playUrl(objectUrl, "offline-opus", rate);
          return;
        }
      }

      if (source.packId === "audio-n4-exams") {
        emit({
          status: "error",
          tier: null,
          errorCode: "missing-local-pack",
        });
        return;
      }

      // Tier 2: Online short-lived Signed URL from sign-audio-pack
      if (source.packId && source.remoteObjectPath) {
        if (deps.signAudioUrl) {
          const signedUrl = await deps
            .signAudioUrl(source.packId, source.remoteObjectPath)
            .catch(() => null);
          if (disposed || run !== latestRun) return;
          if (signedUrl) {
            await playUrl(signedUrl, "signed-stream", rate);
            return;
          }
        } else {
          const signed = await signAudioPackUrl(
            source.packId,
            source.remoteObjectPath,
          );
          if (disposed || run !== latestRun) return;
          if ("signedUrl" in signed) {
            await playUrl(signed.signedUrl, "signed-stream", rate);
            return;
          }
          if (!source.fallbackTextJa) {
            emit({
              status: "error",
              tier: "signed-stream",
              errorCode: signed.errorCode,
            });
            return;
          }
        }
      }

      // Tier 3: Web Speech API ja-JP fallback
      if (source.fallbackTextJa) {
        playWebSpeech(source.fallbackTextJa, rate);
        return;
      }

      emit({
        status: "error",
        tier: null,
        errorCode: "network",
      });
    },

    pause() {
      if (audio && !audio.paused) {
        audio.pause();
      }
      cancelSpeech();
      if (state.status === "playing") {
        emit({ status: "paused" });
      }
    },

    async resume() {
      if (!audio || state.status !== "paused") return;
      const run = latestRun;
      try {
        await audio.play();
        if (!disposed && run === latestRun) {
          emit({ status: "playing", errorCode: undefined });
        }
      } catch (error) {
        if (disposed || run !== latestRun) return;
        const isNotAllowed =
          error instanceof Error && error.name === "NotAllowedError";
        emit({
          status: "error",
          errorCode: isNotAllowed ? "autoplay-blocked" : "network",
        });
      }
    },

    seek(seconds) {
      if (!audio || singlePlayLock) return;
      const clamped = Math.max(
        0,
        Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.min(seconds, audio.duration)
          : seconds,
      );
      audio.currentTime = clamped;
      emit({ currentTime: clamped });
    },

    setRate(rate) {
      const clamped = clampPlaybackRate(rate);
      if (audio) {
        audio.playbackRate = clamped;
      }
      emit({ playbackRate: clamped });
    },

    setLoop(loop) {
      activeLoop = loop;
    },

    stop() {
      latestRun += 1;
      teardownAudio();
      activeLoop = null;
      singlePlayLock = false;
      clearMediaSession();
      emit({
        status: "idle",
        currentTime: 0,
        duration: 0,
        tier: null,
        errorCode: undefined,
      });
    },

    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      disposed = true;
      teardownAudio();
      clearMediaSession();
      if (audio) {
        audio.removeEventListener("timeupdate", handleTimeUpdate);
        audio.removeEventListener("ended", handleEnded);
        audio.removeEventListener("pause", handlePauseEvent);
        audio.removeEventListener("play", handlePlayEvent);
        audio = null;
      }
      listeners.clear();
    },
  };

  return port;
}
