import { Button } from "@/components/ui/button";
import type { ShadowingLoop } from "@/core/audio/types";
import type { ExamAudioCue } from "@/core/exam/types";
import { useAudio } from "@/hooks/useAudio";
import { cn } from "@/lib/utils";
import {
  Headphones,
  Mic,
  Pause,
  Play,
  Repeat,
  Square,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export const SHADOWING_RATES = [0.75, 0.9, 1.0, 1.15, 1.25] as const;

export interface ChoukaiPlayerProps {
  mode: "exam" | "review";
  examCode: string;
  trackKey: string;
  remoteObjectPath?: string;
  cues?: ExamAudioCue[];
  externalLoop?: ShadowingLoop | null;
  onEnded?: () => void;
}

export function advanceShadowingLoop(
  current: ShadowingLoop | null,
  currentTimeSec: number,
): ShadowingLoop | null {
  const safeTime = Math.max(
    0,
    Number.isFinite(currentTimeSec) ? currentTimeSec : 0,
  );
  if (!current) {
    return { startSec: safeTime, endSec: safeTime, enabled: false };
  }
  if (!current.enabled) {
    const endSec =
      safeTime > current.startSec ? safeTime : current.startSec + 3;
    return { startSec: current.startSec, endSec, enabled: true };
  }
  return null;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function ChoukaiPlayer({
  mode,
  examCode,
  trackKey,
  cues,
  externalLoop,
  onEnded,
}: ChoukaiPlayerProps) {
  const { state, play, pause, resume, seek, setRate, setLoop, stop } =
    useAudio();
  const [hasFinishedExamPlay, setHasFinishedExamPlay] = useState(false);
  const [loop, setLoopState] = useState<ShadowingLoop | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordedUrlRef = useRef<string | null>(null);

  const revokeRecording = useCallback(() => {
    if (recordedUrlRef.current && typeof URL !== "undefined") {
      URL.revokeObjectURL(recordedUrlRef.current);
    }
    recordedUrlRef.current = null;
    setRecordedUrl(null);
  }, []);

  const stopRecorderTracks = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        // Ignore already-stopped recorder.
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setRecording(false);
  }, []);

  useEffect(() => {
    if (state.status === "ended") {
      if (mode === "exam") {
        setHasFinishedExamPlay(true);
      }
      onEnded?.();
    }
  }, [mode, onEnded, state.status]);

  useEffect(() => {
    if (mode !== "review" || !externalLoop) return;
    setLoopState(externalLoop);
    setLoop(externalLoop);
    if (state.status === "playing" || state.status === "paused") {
      seek(externalLoop.startSec);
    }
  }, [externalLoop, mode, seek, setLoop, state.status]);

  // Cleanup audio, shadowing loop, MediaRecorder, and ObjectURLs on unmount or track change
  useEffect(() => {
    void trackKey;
    return () => {
      stop();
      stopRecorderTracks();
      revokeRecording();
    };
  }, [revokeRecording, stop, stopRecorderTracks, trackKey]);

  const handlePlayPrimary = () => {
    if (mode === "exam" && hasFinishedExamPlay) return;
    if (state.status === "playing") {
      if (mode === "review") pause();
      return;
    }
    if (state.status === "paused") {
      void resume();
      return;
    }
    void play(
      {
        packId: "audio-n4-exams",
        entryKey: trackKey,
        mediaInfo: {
          title: `Choukai JLPT N4 · Đề ${examCode}`,
          subtitle:
            mode === "exam" ? "Đang thi Nghe hiểu" : "Ôn nghe Shadowing",
          sectionLabel: "JLPT Choukai",
        },
      },
      {
        rate: mode === "exam" ? 1 : state.playbackRate,
        loop: mode === "review" ? (loop ?? undefined) : undefined,
        singlePlayLock: mode === "exam",
      },
    );
  };

  const handleToggleAbLoop = () => {
    const next = advanceShadowingLoop(loop, state.currentTime);
    setLoopState(next);
    setLoop(next);
    if (next?.enabled) {
      seek(next.startSec);
    }
  };

  const handleJumpCue = (cue: ExamAudioCue) => {
    const nextLoop: ShadowingLoop = {
      startSec: cue.startSec,
      endSec: cue.endSec,
      enabled: true,
    };
    setLoopState(nextLoop);
    setLoop(nextLoop);
    if (state.status === "playing" || state.status === "paused") {
      seek(cue.startSec);
      if (state.status === "paused") void resume();
    } else {
      void play(
        {
          packId: "audio-n4-exams",
          entryKey: trackKey,
          mediaInfo: {
            title: `Choukai JLPT N4 · Đề ${examCode}`,
            subtitle: "Ôn nghe Shadowing",
            sectionLabel: "JLPT Choukai",
          },
        },
        { rate: state.playbackRate, loop: nextLoop },
      );
    }
  };

  const handleToggleRecord = async () => {
    if (recording) {
      stopRecorderTracks();
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      toast.info("Trình duyệt chưa hỗ trợ thu âm cục bộ.");
      return;
    }
    try {
      revokeRecording();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        chunksRef.current = [];
        if (blob.size > 0) {
          const url = URL.createObjectURL(blob);
          recordedUrlRef.current = url;
          setRecordedUrl(url);
        }
      };
      recorder.start();
      setRecording(true);
    } catch {
      stopRecorderTracks();
      toast.error(
        "Không thể mở micro. Hãy cấp quyền micro cho trang để thu giọng so sánh.",
      );
    }
  };

  const abLabel = !loop
    ? "Đặt điểm A"
    : !loop.enabled
      ? `Đặt điểm B (A: ${formatTime(loop.startSec)})`
      : `Tắt lặp A–B (${formatTime(loop.startSec)}–${formatTime(loop.endSec)})`;

  return (
    <section
      data-ocid="choukai.player"
      aria-label="Trình phát âm thanh nghe hiểu Choukai"
      className="mb-6 space-y-4 rounded-xl border border-border bg-card p-4 shadow-subtle sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Headphones className="size-5 text-primary" aria-hidden="true" />
          <div>
            <p className="font-display text-base font-semibold text-foreground">
              Âm thanh Choukai · Đề {examCode}
            </p>
            <p className="text-xs text-muted-foreground">
              {mode === "exam"
                ? "Chế độ thi chuẩn JLPT: phát 1 lần, không tua lại."
                : "Chế độ ôn nghe Shadowing: chỉnh tốc độ 0.75×–1.25× và lặp đoạn A–B."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            data-ocid="choukai.play_button"
            disabled={
              mode === "exam" &&
              (hasFinishedExamPlay || state.status === "playing")
            }
            className="min-h-11 rounded-md"
            onClick={handlePlayPrimary}
          >
            {state.status === "playing" && mode === "review" ? (
              <>
                <Pause className="size-4" aria-hidden="true" />
                Tạm dừng
              </>
            ) : (
              <>
                <Play className="size-4" aria-hidden="true" />
                {mode === "exam"
                  ? hasFinishedExamPlay
                    ? "Đã phát xong (1 lần)"
                    : state.status === "playing"
                      ? "Đang phát băng nghe..."
                      : "Phát băng nghe (1 lần chuẩn JLPT)"
                  : state.status === "paused"
                    ? "Tiếp tục nghe"
                    : "Phát âm thanh"}
              </>
            )}
          </Button>

          {mode === "review" && state.status !== "idle" && (
            <Button
              type="button"
              variant="outline"
              data-ocid="choukai.stop_button"
              className="min-h-11 rounded-md"
              onClick={stop}
            >
              <Square className="size-4" aria-hidden="true" />
              Dừng
            </Button>
          )}
        </div>
      </div>

      {state.status === "error" && (
        <p role="alert" className="text-sm text-destructive">
          {state.errorCode === "missing-local-pack"
            ? "Chưa cài gói audio cục bộ. Hãy vào Tài khoản → Gói mở rộng để nạp tệp .tar cá nhân trên máy, hoặc xem script nghe bên dưới."
            : state.errorCode === "autoplay-blocked"
              ? "Trình duyệt chặn tự phát âm thanh. Hãy nhấn lại nút phát."
              : state.errorCode === "auth-required"
                ? "Hãy đăng nhập và xác nhận email để nghe trực tuyến hoặc tải gói Audio về máy."
                : "Không phát được tệp âm thanh. Bạn có thể xem lại script nghe bên dưới."}
        </p>
      )}

      {mode === "review" && (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
            <span>{formatTime(state.currentTime)}</span>
            <input
              type="range"
              aria-label="Thanh tua âm thanh"
              min={0}
              max={state.duration > 0 ? state.duration : 100}
              step={0.5}
              value={Math.min(
                state.currentTime,
                state.duration > 0 ? state.duration : 100,
              )}
              onChange={(event) => seek(Number(event.target.value))}
              className="h-2 flex-1 cursor-pointer accent-primary"
            />
            <span>{formatTime(state.duration)}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              data-ocid="shadowing.speed.group"
              aria-label="Tốc độ phát Shadowing"
              className="flex flex-wrap items-center gap-1.5 border-0 p-0"
            >
              {SHADOWING_RATES.map((rate) => {
                const active = Math.abs(state.playbackRate - rate) < 0.01;
                return (
                  <Button
                    key={rate}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    className="min-h-11 min-w-11 px-2.5 text-xs tabular-nums"
                    onClick={() => setRate(rate)}
                  >
                    {rate}×
                  </Button>
                );
              })}
            </fieldset>

            <Button
              type="button"
              size="sm"
              variant={loop?.enabled ? "default" : "outline"}
              data-ocid="shadowing.loop_ab.button"
              className="min-h-11 rounded-md"
              onClick={handleToggleAbLoop}
            >
              <Repeat className="size-4" aria-hidden="true" />
              {abLabel}
            </Button>

            <Button
              type="button"
              size="sm"
              variant={recording ? "destructive" : "outline"}
              data-ocid="shadowing.record.button"
              className="min-h-11 rounded-md"
              onClick={() => void handleToggleRecord()}
            >
              <Mic className="size-4" aria-hidden="true" />
              {recording ? "Dừng thu âm" : "Thu giọng so sánh"}
            </Button>
          </div>

          {recordedUrl && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              <Volume2 className="size-4 text-primary" aria-hidden="true" />
              <span>Bản thu tạm trên máy (chỉ lưu trong RAM):</span>
              {/* biome-ignore lint/a11y/useMediaCaption: local user voice comparison clip */}
              <audio controls src={recordedUrl} className="h-8 max-w-full" />
            </div>
          )}

          {cues && cues.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Nhảy câu hội thoại:
              </span>
              {cues.map((cue, idx) => (
                <Button
                  key={`${cue.startSec}-${cue.endSec}-${idx}`}
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-h-11 rounded-md text-xs tabular-nums"
                  onClick={() => handleJumpCue(cue)}
                >
                  {cue.speaker && (
                    <span lang="ja" className="mr-1 font-jp-sans">
                      {cue.speaker}
                    </span>
                  )}
                  {formatTime(cue.startSec)}–{formatTime(cue.endSec)}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
