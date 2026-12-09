import type { ExtensionPackId } from "../extensions/types";

export interface MediaTrackInfo {
  title: string;
  subtitle: string;
  sectionLabel?: string;
}

export interface AudioSourceSpec {
  packId?: ExtensionPackId;
  entryKey?: string;
  remoteObjectPath?: string;
  fallbackTextJa?: string;
  mediaInfo?: MediaTrackInfo;
}

export interface ShadowingLoop {
  startSec: number;
  endSec: number;
  enabled: boolean;
}

export type AudioPlaybackTier = "offline-opus" | "signed-stream" | "web-speech";

export type AudioErrorCode =
  | "autoplay-blocked"
  | "missing-ja-voice"
  | "auth-required"
  | "network"
  | "missing-local-pack";

export interface AudioPlaybackState {
  status: "idle" | "loading" | "playing" | "paused" | "ended" | "error";
  currentTime: number;
  duration: number;
  playbackRate: number;
  tier: AudioPlaybackTier | null;
  errorCode?: AudioErrorCode;
}

export interface AudioPort {
  play(
    source: AudioSourceSpec,
    options?: {
      rate?: number;
      loop?: ShadowingLoop;
      singlePlayLock?: boolean;
    },
  ): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  seek(seconds: number): void;
  setRate(rate: number): void;
  setLoop(loop: ShadowingLoop | null): void;
  stop(): void;
  subscribe(listener: (state: AudioPlaybackState) => void): () => void;
  dispose(): void;
}
