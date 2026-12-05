import type {
  AudioPlaybackState,
  MediaTrackInfo,
} from "../../core/audio/types";

const MAX_METADATA_LENGTH = 80;
const URL_RE = /\bhttps?:\/\/\S+/gi;
const TOKEN_PARAM_RE = /\b(?:token|apikey|key|auth|sig)=[^\s&]+/gi;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;

function sanitizeField(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "")
    .replace(URL_RE, "")
    .replace(TOKEN_PARAM_RE, "")
    .replace(EMAIL_RE, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s·•|-]+|[\s·•|-]+$/g, "")
    .trim();
  const value = cleaned || fallback;
  return value.length > MAX_METADATA_LENGTH
    ? value.slice(0, MAX_METADATA_LENGTH).trimEnd()
    : value;
}

export function sanitizeMediaMetadata(input: MediaTrackInfo): {
  title: string;
  artist: string;
  album: string;
} {
  return {
    title: sanitizeField(input.title, "Luyện nghe JLPT"),
    artist: sanitizeField(input.subtitle, "Luyện JLPT"),
    album: sanitizeField(input.sectionLabel, "JLPT Choukai"),
  };
}

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward?: () => void;
  onSeekForward?: () => void;
  onStop: () => void;
}

export interface MediaSessionController {
  updateMetadata(info: MediaTrackInfo): void;
  updatePlayback(state: AudioPlaybackState): void;
  clear(): void;
}

export function attachMediaSession(
  handlers: MediaSessionHandlers,
): MediaSessionController {
  const session =
    typeof navigator !== "undefined" && "mediaSession" in navigator
      ? navigator.mediaSession
      : null;

  const setHandler = (
    action: MediaSessionAction,
    fn: MediaSessionActionHandler | null,
  ) => {
    if (!session) return;
    try {
      session.setActionHandler(action, fn);
    } catch {
      // Some WebViews do not support every MediaSession action.
    }
  };

  setHandler("play", () => handlers.onPlay());
  setHandler("pause", () => handlers.onPause());
  setHandler("stop", () => handlers.onStop());
  setHandler(
    "seekbackward",
    handlers.onSeekBackward ? () => handlers.onSeekBackward?.() : null,
  );
  setHandler(
    "seekforward",
    handlers.onSeekForward ? () => handlers.onSeekForward?.() : null,
  );

  return {
    updateMetadata(info) {
      if (!session || typeof MediaMetadata === "undefined") return;
      const clean = sanitizeMediaMetadata(info);
      session.metadata = new MediaMetadata({
        title: clean.title,
        artist: clean.artist,
        album: clean.album,
      });
    },

    updatePlayback(state) {
      if (!session) return;
      if (state.status === "playing") {
        session.playbackState = "playing";
      } else if (state.status === "paused") {
        session.playbackState = "paused";
      } else {
        session.playbackState = "none";
      }
      if (
        typeof session.setPositionState === "function" &&
        Number.isFinite(state.duration) &&
        state.duration > 0 &&
        Number.isFinite(state.currentTime) &&
        state.currentTime >= 0 &&
        state.currentTime <= state.duration
      ) {
        try {
          session.setPositionState({
            duration: state.duration,
            playbackRate: state.playbackRate || 1,
            position: state.currentTime,
          });
        } catch {
          // Ignore browsers with stricter position state validation.
        }
      }
    },

    clear() {
      if (!session) return;
      session.metadata = null;
      session.playbackState = "none";
      setHandler("play", null);
      setHandler("pause", null);
      setHandler("stop", null);
      setHandler("seekbackward", null);
      setHandler("seekforward", null);
    },
  };
}
