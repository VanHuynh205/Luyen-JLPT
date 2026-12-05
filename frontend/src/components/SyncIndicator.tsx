import { useAccountProgress } from "@/adapters/auth/AccountProgress";
import { useContent } from "@/hooks/useContent";
import {
  AlertTriangle,
  CircleCheck,
  CloudOff,
  CloudUpload,
} from "lucide-react";

export function SyncIndicator() {
  const {
    enabled,
    online,
    queued,
    rejected = 0,
    synced,
  } = useAccountProgress();
  const { preferenceSync } = useContent();
  if (!enabled && online) return null;

  const count =
    queued === null ? null : queued + Number(preferenceSync.pending);
  const hasRejected = online && count === 0 && rejected > 0;
  const isSynced =
    synced && preferenceSync.synced && count === 0 && rejected === 0;
  const Icon = !online
    ? CloudOff
    : hasRejected
      ? AlertTriangle
      : isSynced
        ? CircleCheck
        : CloudUpload;
  const pending = count ? `Chờ đồng bộ ${count}` : null;
  const label = !online
    ? ["Ngoại tuyến", pending].filter(Boolean).join(" · ")
    : hasRejected
      ? `Có ${rejected} mục bị từ chối`
      : (pending ?? (isSynced ? "Đã đồng bộ" : "Chưa đồng bộ"));

  return (
    <output
      className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs leading-tight text-muted-foreground"
      data-ocid="sync.status"
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </output>
  );
}
