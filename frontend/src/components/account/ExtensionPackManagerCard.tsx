import { supabase } from "@/adapters/auth/client";
import { useAuth } from "@/adapters/auth/session";
import { isLocalhostRuntime } from "@/adapters/extensions/dexieExtensionStore";
import { extensionPackStore } from "@/adapters/extensions/index";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  ExtensionPackEntry,
  ExtensionPackId,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "@/core/extensions/types";
import { validateExtensionsIndex } from "@/core/extensions/validate";
import { Download, HardDrive, Lock, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0";
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function canDownloadExtensionPack(
  entry: ExtensionPackEntry,
  confirmedEmail: boolean,
): boolean {
  return entry.access === "public" || confirmedEmail;
}

function deferredV040Note(packId: ExtensionPackId): string | null {
  if (packId === "tokenizer-wasm") {
    return "Đang chờ phát hành gói dữ liệu thật trong v0.4.0; trình tự đọc sẽ dùng chế độ đọc trực tiếp an toàn khi chưa có gói.";
  }
  if (packId.startsWith("audio-n4-")) {
    return "Đang chờ phát hành gói âm thanh thật cho v0.4.0; khi chưa cài gói, ứng dụng chỉ dùng giọng đọc nội bộ trên máy.";
  }
  return null;
}

function deriveObjectPath(entry: ExtensionPackEntry): string {
  try {
    const parsed = new URL(entry.url);
    const trimmed = parsed.pathname.replace(/^\/+/, "");
    const match = trimmed.match(/((?:n4|n3)\/[a-z0-9/_.-]+)$/i);
    if (match?.[1]) return match[1].toLowerCase();
  } catch {
    // Fall back to canonical pack object path.
  }
  const ext = entry.format === "tar-opus" ? "tar" : "json";
  return `${entry.level}/${entry.id}-${entry.version}.${ext}`;
}

export interface ExtensionPackManagerCardProps {
  store?: ExtensionPackStore;
  confirmedEmail?: boolean;
  initialPacks?: ExtensionPackEntry[];
  initialInstalled?: InstalledExtensionMeta[];
  initialQuota?: {
    usageBytes: number;
    quotaBytes: number;
    persisted: boolean;
  };
}

export function ExtensionPackManagerCard({
  store = extensionPackStore,
  confirmedEmail,
  initialPacks,
  initialInstalled,
  initialQuota,
}: ExtensionPackManagerCardProps) {
  const { session } = useAuth();
  const isConfirmedEmail =
    confirmedEmail ?? Boolean(session?.user.email_confirmed_at);

  const [packs, setPacks] = useState<ExtensionPackEntry[]>(initialPacks ?? []);
  const [installed, setInstalled] = useState<
    Record<string, InstalledExtensionMeta>
  >(() => {
    const map: Record<string, InstalledExtensionMeta> = {};
    for (const meta of initialInstalled ?? []) {
      map[meta.packId] = meta;
    }
    return map;
  });
  const [quota, setQuota] = useState(
    initialQuota ?? { usageBytes: 0, quotaBytes: 0, persisted: false },
  );
  const [loadingIndex, setLoadingIndex] = useState(!initialPacks);
  const [downloadingId, setDownloadingId] = useState<ExtensionPackId | null>(
    null,
  );
  const [progressText, setProgressText] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const abortRef = useRef<AbortController | null>(null);

  const refreshLocalState = useCallback(async () => {
    const [list, est] = await Promise.all([
      store.listInstalled().catch(() => []),
      store.estimateQuota().catch(() => ({
        usageBytes: 0,
        quotaBytes: 0,
        persisted: false,
      })),
    ]);
    const nextMap: Record<string, InstalledExtensionMeta> = {};
    for (const meta of list) {
      nextMap[meta.packId] = meta;
    }
    setInstalled(nextMap);
    setQuota(est);
  }, [store]);

  useEffect(() => {
    let active = true;
    void refreshLocalState();

    if (initialPacks)
      return () => {
        active = false;
      };

    void fetch("/packs/extensions-index.json", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((raw) => {
        if (!active || !raw) return;
        const validated = validateExtensionsIndex(raw, {
          allowLocalhost: isLocalhostRuntime(),
        });
        if (validated.ok) {
          setPacks(validated.value.packs);
        }
      })
      .catch(() => {
        // Extension catalog is optional until built/deployed.
      })
      .finally(() => {
        if (active) setLoadingIndex(false);
      });

    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, [initialPacks, refreshLocalState]);

  const handleDownload = async (entry: ExtensionPackEntry) => {
    if (!canDownloadExtensionPack(entry, isConfirmedEmail)) {
      setErrorMessage(
        "Đăng nhập và xác nhận email để tải gói âm thanh riêng tư.",
      );
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setDownloadingId(entry.id);
    setProgressText("Đang tải...");
    setErrorMessage("");
    setStatusMessage("");

    try {
      await store.installPack(entry, {
        signal: controller.signal,
        onProgress: (loaded, total) => {
          const pct =
            total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
          setProgressText(`Đang tải ${pct}% (${formatMegabytes(loaded)} MB)`);
        },
        resolveSignedUrl:
          entry.access === "private-signed"
            ? async () => {
                if (!supabase || !session?.access_token) {
                  throw new Error("AUTH_REQUIRED");
                }
                const { data, error } = await supabase.functions.invoke(
                  "sign-audio-pack",
                  {
                    body: {
                      packId: entry.id,
                      objectPath: deriveObjectPath(entry),
                    },
                    headers: {
                      Authorization: `Bearer ${session.access_token}`,
                    },
                  },
                );
                if (error || !data || typeof data.signedUrl !== "string") {
                  throw new Error("SIGN_FAILED");
                }
                return data.signedUrl;
              }
            : undefined,
      });
      await refreshLocalState();
      setStatusMessage(`Đã tải và xác thực gói ${entry.id} thành công.`);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        setStatusMessage(`Đã hủy tải gói ${entry.id}.`);
      } else if (error instanceof Error && /sha-?256/i.test(error.message)) {
        setErrorMessage(
          "Gói tải về không khớp mã kiểm tra SHA-256. Đã hủy cài đặt để bảo vệ dữ liệu.",
        );
      } else if (error instanceof Error && error.message === "AUTH_REQUIRED") {
        setErrorMessage(
          "Đăng nhập và xác nhận email để tải gói âm thanh riêng tư.",
        );
      } else {
        setErrorMessage(
          "Không tải được gói mở rộng. Hãy kiểm tra kết nối và thử lại.",
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setDownloadingId(null);
      setProgressText("");
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleRemove = async (packId: ExtensionPackId) => {
    setErrorMessage("");
    setStatusMessage("");
    await store.removePack(packId);
    await refreshLocalState();
    setStatusMessage(`Đã xóa gói ${packId} khỏi bộ nhớ máy.`);
  };

  return (
    <div
      data-ocid="account.extensions.card"
      className="space-y-4 rounded-xl border bg-card p-5 shadow-subtle"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-foreground">
            <HardDrive className="size-4 text-primary" aria-hidden="true" />
            Gói mở rộng &amp; Audio ngoại tuyến
          </h2>
          <p className="text-sm text-muted-foreground">
            Tải theo nhu cầu và kiểm tra toàn vẹn SHA-256 trước khi lưu vào máy.
          </p>
        </div>
        {quota.quotaBytes > 0 && (
          <p className="text-xs text-muted-foreground tabular-nums">
            Đã dùng {formatMegabytes(quota.usageBytes)} MB /{" "}
            {formatMegabytes(quota.quotaBytes)} MB
          </p>
        )}
      </div>

      {loadingIndex ? (
        <p className="text-sm text-muted-foreground">
          Đang kiểm tra danh mục gói mở rộng...
        </p>
      ) : packs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Hiện chưa có gói mở rộng nào được phát hành trong phiên bản này.
        </p>
      ) : (
        <ul className="space-y-3">
          {packs.map((entry) => {
            const meta = installed[entry.id];
            const isDownloading = downloadingId === entry.id;
            const lockedByAuth = !canDownloadExtensionPack(
              entry,
              isConfirmedEmail,
            );
            const deferredNote = deferredV040Note(entry.id);

            return (
              <li
                key={entry.id}
                data-ocid={`account.extensions.item.${entry.id}`}
                className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {entry.id}
                    </span>
                    <Badge variant="outline" className="text-xs tabular-nums">
                      v{entry.version} · {formatMegabytes(entry.sizeBytes)} MB
                    </Badge>
                    {deferredNote && !meta && (
                      <Badge variant="secondary" className="text-xs">
                        Chờ gói dữ liệu v0.4.0
                      </Badge>
                    )}
                    {meta && (
                      <Badge
                        variant="default"
                        data-ocid={`account.extensions.installed.${entry.id}`}
                        className="text-xs"
                      >
                        Đã tải
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {entry.descriptionVi}
                  </p>
                  {deferredNote && !meta && (
                    <p className="text-xs text-muted-foreground">
                      {deferredNote}
                    </p>
                  )}
                  {lockedByAuth && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                      Đăng nhập và xác nhận email để tải gói này.
                    </p>
                  )}
                  {isDownloading && progressText && (
                    <p className="text-xs font-medium text-primary tabular-nums">
                      {progressText}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {isDownloading ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-ocid={`account.extensions.cancel.${entry.id}`}
                      className="min-h-11 rounded-md"
                      onClick={handleCancel}
                    >
                      <X className="size-4" aria-hidden="true" />
                      Hủy tải
                    </Button>
                  ) : meta ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-ocid={`account.extensions.remove.${entry.id}`}
                      className="min-h-11 rounded-md"
                      onClick={() => void handleRemove(entry.id)}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      Xóa gói
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={lockedByAuth || downloadingId !== null}
                      data-ocid={`account.extensions.download.${entry.id}`}
                      className="min-h-11 rounded-md"
                      onClick={() => void handleDownload(entry)}
                    >
                      <Download className="size-4" aria-hidden="true" />
                      Tải gói
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div
        aria-live="polite"
        data-ocid="account.extensions.status"
        className="space-y-1 text-sm"
      >
        {statusMessage && <p className="text-primary">{statusMessage}</p>}
        {errorMessage && (
          <p role="alert" className="text-destructive">
            {errorMessage}
          </p>
        )}
      </div>
    </div>
  );
}
