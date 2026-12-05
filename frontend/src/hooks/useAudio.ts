import { createWebAudioAdapter } from "@/adapters/audio/webAudioAdapter";
import type {
  AudioPlaybackState,
  AudioPort,
  AudioSourceSpec,
  ShadowingLoop,
} from "@/core/audio/types";
import { useCallback, useEffect, useRef, useState } from "react";

const INITIAL_STATE: AudioPlaybackState = {
  status: "idle",
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  tier: null,
};

export function useAudio(portOverride?: AudioPort) {
  const portRef = useRef<AudioPort | null>(portOverride ?? null);
  const ownsPortRef = useRef(!portOverride);

  const [state, setState] = useState<AudioPlaybackState>(INITIAL_STATE);

  useEffect(() => {
    let port = portRef.current;
    if (!port) {
      port = createWebAudioAdapter();
      portRef.current = port;
      ownsPortRef.current = true;
    }
    const unsubscribe = port.subscribe(setState);
    return () => {
      unsubscribe();
      if (ownsPortRef.current) {
        port.dispose();
        portRef.current = null;
      }
    };
  }, []);

  const play = useCallback(
    (
      source: AudioSourceSpec,
      options?: {
        rate?: number;
        loop?: ShadowingLoop;
        singlePlayLock?: boolean;
      },
    ) => {
      if (!portRef.current) {
        portRef.current = createWebAudioAdapter();
        ownsPortRef.current = true;
      }
      return portRef.current.play(source, options);
    },
    [],
  );

  const pause = useCallback(() => portRef.current?.pause(), []);
  const resume = useCallback(
    () => portRef.current?.resume() ?? Promise.resolve(),
    [],
  );
  const seek = useCallback(
    (seconds: number) => portRef.current?.seek(seconds),
    [],
  );
  const setRate = useCallback(
    (rate: number) => portRef.current?.setRate(rate),
    [],
  );
  const setLoop = useCallback(
    (loop: ShadowingLoop | null) => portRef.current?.setLoop(loop),
    [],
  );
  const stop = useCallback(() => portRef.current?.stop(), []);

  return {
    state,
    play,
    pause,
    resume,
    seek,
    setRate,
    setLoop,
    stop,
  };
}
