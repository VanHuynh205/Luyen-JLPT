import { Button } from "@/components/ui/button";
import {
  CURRENT_SCENE_NOTICE,
  dismissNoticeForPageLoad,
  dismissNoticePermanently,
  shouldShowSceneNotice,
} from "@/core/sceneNotice";
import { useExamTimedLock } from "@/hooks/useExamTimedLock";
import {
  type QualityPreference,
  useMotionPreference,
} from "@/hooks/useMotionPreference";
import { Sparkles, X } from "lucide-react";
import { useState } from "react";

const NOTICE_MODE_OPTIONS: ReadonlyArray<{
  value: Extract<QualityPreference, "auto" | "eco" | "static2d">;
  label: string;
  ocid: string;
}> = [
  {
    value: "auto",
    label: "3D (Tự động)",
    ocid: "scene_mode.notice.mode_auto",
  },
  {
    value: "eco",
    label: "Tiết kiệm pin",
    ocid: "scene_mode.notice.mode_eco",
  },
  {
    value: "static2d",
    label: "Tĩnh 2D",
    ocid: "scene_mode.notice.mode_static2d",
  },
];

export function SceneModeNotice() {
  const examLocked = useExamTimedLock();
  const { mode, qualityPreference, setPreference, setQualityPreference } =
    useMotionPreference();

  const [dismissed, setDismissed] = useState(
    () => !shouldShowSceneNotice(CURRENT_SCENE_NOTICE.id),
  );

  if (dismissed || examLocked) {
    return null;
  }

  const handleSelectMode = (
    next: Extract<QualityPreference, "auto" | "eco" | "static2d">,
  ) => {
    setQualityPreference(next);
    if (next === "auto" && mode === "reduced") {
      setPreference("full");
    }
  };

  const handleDismissForVisit = () => {
    dismissNoticeForPageLoad(CURRENT_SCENE_NOTICE.id);
    setDismissed(true);
  };

  const handleDismissForever = () => {
    dismissNoticePermanently(CURRENT_SCENE_NOTICE.id);
    setDismissed(true);
  };

  return (
    <div className="mx-auto max-w-6xl px-4 pt-2 md:px-6 print:hidden">
      <section
        aria-label="Thông báo chế độ giao diện"
        data-ocid="scene_mode.notice"
        data-notice-id={CURRENT_SCENE_NOTICE.id}
        className="washi-control-bar desktop-blur-safe rounded-2xl border border-border bg-card px-3.5 py-2.5 text-card-foreground shadow-subtle"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 items-center gap-2 pt-0.5">
              <Sparkles
                className="size-4 shrink-0 text-primary"
                aria-hidden="true"
              />
              <p className="text-sm font-semibold text-foreground">
                Chế độ hiển thị mặc định 3D
              </p>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Ứng dụng mở sẵn hành lang 3D 10 cổng Torii. Bạn có thể chuyển
              nhanh sang{" "}
              <strong className="font-medium text-foreground">
                Tiết kiệm pin
              </strong>{" "}
              hoặc{" "}
              <strong className="font-medium text-foreground">Tĩnh 2D</strong>{" "}
              (dùng ảnh nền 2D) tại đây hoặc trong Cài đặt.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Đóng thông báo"
            data-ocid="scene_mode.notice.close_button"
            className="-mt-1 -mr-1 min-h-11 min-w-11 shrink-0"
            onClick={handleDismissForVisit}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {NOTICE_MODE_OPTIONS.map((option) => {
              const selected = qualityPreference === option.value;
              return (
                <Button
                  key={option.value}
                  type="button"
                  size="sm"
                  variant={selected ? "default" : "outline"}
                  aria-pressed={selected}
                  data-ocid={option.ocid}
                  className="min-h-11 px-3 text-xs"
                  onClick={() => handleSelectMode(option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-ocid="scene_mode.notice.later_button"
              className="min-h-11 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={handleDismissForVisit}
            >
              Để sau
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-ocid="scene_mode.notice.dismiss_forever_button"
              className="min-h-11 px-2.5 text-xs font-medium text-primary hover:text-primary"
              onClick={handleDismissForever}
            >
              Không hiện lại thông báo này
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
