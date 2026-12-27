import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";

export function LoadMore({
  shown,
  total,
  onMore,
  ocid,
}: {
  shown: number;
  total: number;
  onMore: () => void;
  ocid: string;
}) {
  if (shown >= total) return null;
  return (
    <div className="mt-6 flex flex-col items-center gap-2">
      <p className="washi-floating-pill rounded-full px-3.5 py-1 text-sm tabular-nums text-foreground">
        Đang hiển thị {shown} / {total}
      </p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 rounded-lg"
        onClick={onMore}
        data-ocid={ocid}
      >
        Xem thêm
        <ChevronDown className="ml-1 h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
