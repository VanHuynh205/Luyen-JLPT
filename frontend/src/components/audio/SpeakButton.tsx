import { Button } from "@/components/ui/button";
import type { AudioSourceSpec } from "@/core/audio/types";
import { useAudio } from "@/hooks/useAudio";
import { cn } from "@/lib/utils";
import { Loader2, Square, Volume2 } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef } from "react";
import { toast } from "sonner";

export interface SpeakButtonProps {
  textJa: string;
  packId?: AudioSourceSpec["packId"];
  entryKey?: string;
  label?: string;
  ocid?: string;
  className?: string;
}

export function SpeakButton({
  textJa,
  packId,
  entryKey,
  label,
  ocid = "audio.speak_button",
  className,
}: SpeakButtonProps) {
  const { state, play, stop } = useAudio();
  const isPlaying = state.status === "playing";
  const isLoading = state.status === "loading";
  const userTriggeredRef = useRef(false);

  useEffect(() => {
    if (!userTriggeredRef.current || state.status !== "error") return;
    userTriggeredRef.current = false;
    if (state.errorCode === "missing-ja-voice") {
      toast.info(
        "Thiết bị chưa có giọng đọc tiếng Nhật (ja-JP). Hãy cài gói giọng đọc trong cài đặt hệ thống.",
      );
    } else if (state.errorCode === "autoplay-blocked") {
      toast.info(
        "Trình duyệt đang chặn tự phát âm thanh. Hãy nhấn lại nút loa.",
      );
    }
  }, [state.status, state.errorCode]);

  const trigger = () => {
    if (isPlaying || isLoading) {
      userTriggeredRef.current = false;
      stop();
      return;
    }
    userTriggeredRef.current = true;
    void play({
      packId,
      entryKey,
      fallbackTextJa: textJa,
      mediaInfo: {
        title: textJa,
        subtitle: "Phát âm tiếng Nhật",
      },
    });
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    trigger();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.stopPropagation();
    }
  };

  const ariaLabel = isPlaying
    ? `Dừng phát âm ${label ?? textJa}`
    : `Nghe phát âm ${label ?? textJa}`;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-ocid={ocid}
      aria-label={ariaLabel}
      aria-pressed={isPlaying}
      title={ariaLabel}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        "min-h-11 min-w-11 shrink-0 rounded-full text-muted-foreground hover:text-primary",
        isPlaying && "text-primary",
        className,
      )}
    >
      {isLoading ? (
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      ) : isPlaying ? (
        <Square className="size-3.5 fill-current" aria-hidden="true" />
      ) : (
        <Volume2 className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}
