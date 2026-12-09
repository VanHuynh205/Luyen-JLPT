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
import {
  MAX_EXTENSION_BYTES,
  validateExtensionsIndex,
} from "@/core/extensions/validate";
import { Download, HardDrive, Lock, Trash2, Upload, X } from "lucide-react";
import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

type LocalTarCapableStore = ExtensionPackStore & {
  installLocalTarPack?: (
    packId: ExtensionPackId,
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<InstalledExtensionMeta>;
};

type PackMutationKind = "import" | "remove" | "download";

const packMutationQueues = new Map<ExtensionPackId, Promise<void>>();
const activePackMutations = new Map<ExtensionPackId, PackMutationKind>();
const pendingPackMutationCounts = new Map<ExtensionPackId, number>();
const packMutationListeners = new Set<() => void>();
let packMutationVersion = 0;

function notifyPackMutationListeners(): void {
  for (const listener of packMutationListeners) {
    listener();
  }
}

export function getPackMutationVersion(): number {
  return packMutationVersion;
}

export function subscribePackMutations(listener: () => void): () => void {
  packMutationListeners.add(listener);
  return () => {
    packMutationListeners.delete(listener);
  };
}

export function hasActivePackMutation(): boolean {
  return activePackMutations.size > 0;
}

export function enqueuePackMutation<T>(
  packId: ExtensionPackId,
  kind: PackMutationKind,
  task: () => Promise<T>,
): Promise<T> {
  const nextCount = (pendingPackMutationCounts.get(packId) ?? 0) + 1;
  pendingPackMutationCounts.set(packId, nextCount);
  if (!activePackMutations.has(packId)) {
    activePackMutations.set(packId, kind);
  }
  notifyPackMutationListeners();

  const prev = packMutationQueues.get(packId) ?? Promise.resolve();
  const run = prev
    .catch(() => {})
    .then(async () => {
      activePackMutations.set(packId, kind);
      notifyPackMutationListeners();
      try {
        return await task();
      } finally {
        const remaining = (pendingPackMutationCounts.get(packId) ?? 1) - 1;
        if (remaining <= 0) {
          pendingPackMutationCounts.delete(packId);
          activePackMutations.delete(packId);
        } else {
          pendingPackMutationCounts.set(packId, remaining);
        }
        packMutationVersion += 1;
        notifyPackMutationListeners();
      }
    });

  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  packMutationQueues.set(packId, tail);
  void tail.finally(() => {
    if (packMutationQueues.get(packId) === tail) {
      packMutationQueues.delete(packId);
    }
  });
  return run;
}

export async function importLocalExamAudioTar(
  file: Pick<File, "arrayBuffer" | "name"> & { size?: number },
  store: LocalTarCapableStore,
): Promise<InstalledExtensionMeta> {
  const installLocalTarPack = store.installLocalTarPack;
  if (!installLocalTarPack) {
    throw new Error("Trình duyệt hiện chưa hỗ trợ nạp gói .tar cục bộ.");
  }
  if (typeof file.size === "number") {
    if (file.size <= 0) {
      throw new Error("Tệp .tar rỗng.");
    }
    if (file.size > MAX_EXTENSION_BYTES) {
      throw new Error(
        `Tệp .tar vượt quá giới hạn ${formatMegabytes(MAX_EXTENSION_BYTES)} MB.`,
      );
    }
  }
  return enqueuePackMutation("audio-n4-exams", "import", async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return installLocalTarPack("audio-n4-exams", bytes);
  });
}

function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const base =
      typeof globalThis.location?.href === "string"
        ? globalThis.location.href
        : undefined;
    const parsed = new URL(rawUrl, base);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0";
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function canDownloadExtensionPack(
  entry: ExtensionPackEntry,
  confirmedEmail: boolean,
  allowLocalhost = isLocalhostRuntime(),
): boolean {
  if (entry.id === "audio-n4-exams") {
    return (
      entry.access === "public" &&
      allowLocalhost &&
      isLoopbackHttpUrl(entry.url)
    );
  }
  return entry.access === "public" || confirmedEmail;
}

function uninstalledFallbackNote(packId: ExtensionPackId): string | null {
  if (packId === "tokenizer-wasm") {
    return "Khi chưa cài gói, trình tự đọc dùng chế độ đọc trực tiếp an toàn.";
  }
  if (packId.startsWith("audio-n4-")) {
    return "Khi chưa cài gói, ứng dụng dùng giọng đọc nội bộ trên máy.";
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
  const ext =
    entry.format === "tar-opus" || entry.format === "wasm-bundle"
      ? "tar"
      : "json";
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
  const [removingId, setRemovingId] = useState<ExtensionPackId | null>(null);
  const [importingLocalTar, setImportingLocalTar] = useState(false);
  const [hasGlobalMutation, setHasGlobalMutation] = useState(() =>
    hasActivePackMutation(),
  );
  const [progressText, setProgressText] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const refreshSeqRef = useRef(0);
  const seenMutationVersionRef = useRef(getPackMutationVersion());

  const refreshLocalState = useCallback(async () => {
    const reqId = ++refreshSeqRef.current;
    const [list, est] = await Promise.all([
      store.listInstalled().catch(() => []),
      store.estimateQuota().catch(() => ({
        usageBytes: 0,
        quotaBytes: 0,
        persisted: false,
      })),
    ]);
    if (!mountedRef.current || reqId !== refreshSeqRef.current) return;
    const nextMap: Record<string, InstalledExtensionMeta> = {};
    for (const meta of list) {
      nextMap[meta.packId] = meta;
    }
    setInstalled(nextMap);
    setQuota(est);
  }, [store]);

  useEffect(() => {
    mountedRef.current = true;
    const syncMutationState = () => {
      if (!mountedRef.current) return;
      setHasGlobalMutation(hasActivePackMutation());
      const latestVersion = getPackMutationVersion();
      if (latestVersion !== seenMutationVersionRef.current) {
        seenMutationVersionRef.current = latestVersion;
        void refreshLocalState();
      }
    };
    syncMutationState();
    const unsubscribe = subscribePackMutations(syncMutationState);
    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, [refreshLocalState]);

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
        entry.id === "audio-n4-exams"
          ? "Gói audio-n4-exams chỉ hỗ trợ nạp cục bộ (.tar hoặc catalog localhost), không tải qua mạng hay signed URL."
          : "Đăng nhập và xác nhận email để tải gói âm thanh riêng tư.",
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
      await enqueuePackMutation(entry.id, "download", () =>
        store.installPack(entry, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            const pct =
              total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
            setProgressText(`Đang tải ${pct}% (${formatMegabytes(loaded)} MB)`);
          },
          resolveSignedUrl:
            entry.access === "private-signed" && entry.id !== "audio-n4-exams"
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
        }),
      );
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

  const isMutating =
    importingLocalTar ||
    downloadingId !== null ||
    removingId !== null ||
    hasGlobalMutation;

  const handleRemove = async (packId: ExtensionPackId) => {
    if (isMutating) return;
    setRemovingId(packId);
    setErrorMessage("");
    setStatusMessage("");
    try {
      await enqueuePackMutation(packId, "remove", () =>
        store.removePack(packId),
      );
      await refreshLocalState();
      setStatusMessage(`Đã xóa gói ${packId} khỏi bộ nhớ máy.`);
    } catch (error) {
      await refreshLocalState().catch(() => {});
      const detail = error instanceof Error ? error.message : "";
      setErrorMessage(
        detail
          ? `Không thể xóa gói ${packId}: ${detail}`
          : `Không thể xóa gói ${packId}. Hãy thử lại.`,
      );
    } finally {
      setRemovingId(null);
    }
  };

  const handleImportLocalTar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || isMutating) return;

    setImportingLocalTar(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      await importLocalExamAudioTar(file, store as LocalTarCapableStore);
      await refreshLocalState();
      setStatusMessage(
        `Đã nạp gói audio-n4-exams cục bộ (${file.name}) thành công.`,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      setErrorMessage(
        detail
          ? `Không thể nạp tệp .tar: ${detail}`
          : "Không thể nạp tệp .tar cục bộ. Hãy kiểm tra lại định dạng gói audio-n4-exams.",
      );
    } finally {
      setImportingLocalTar(false);
    }
  };

  const localExamAudioMeta = installed["audio-n4-exams"];
  const supportsLocalTarImport =
    typeof (store as LocalTarCapableStore).installLocalTarPack === "function";
  const examInCatalog = packs.some((p) => p.id === "audio-n4-exams");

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
            const fallbackNote = uninstalledFallbackNote(entry.id);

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
                  {fallbackNote && !meta && (
                    <p className="text-xs text-muted-foreground">
                      {fallbackNote}
                    </p>
                  )}
                  {lockedByAuth && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                      {entry.id === "audio-n4-exams"
                        ? "Gói audio-n4-exams chỉ hỗ trợ nạp cục bộ từ tệp .tar trên máy."
                        : "Đăng nhập và xác nhận email để tải gói này."}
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
                      disabled={isMutating}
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
                      disabled={lockedByAuth || isMutating}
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

      {supportsLocalTarImport && (
        <div
          data-ocid="account.extensions.local_tar.audio-n4-exams"
          className="flex flex-col gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">
                Nạp gói audio đề thi cục bộ (audio-n4-exams)
              </span>
              {localExamAudioMeta && (
                <Badge
                  variant="default"
                  data-ocid="account.extensions.local_tar.installed"
                  className="text-xs"
                >
                  Đã nạp v{localExamAudioMeta.version}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Chọn tệp <code>.tar</code> cá nhân trên máy để phát nghe hiểu
              Choukai ngoại tuyến (không tải qua mạng).
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground">
              <Upload className="size-4" aria-hidden="true" />
              <span>{importingLocalTar ? "Đang nạp..." : "Chọn tệp .tar"}</span>
              <input
                type="file"
                accept=".tar"
                disabled={isMutating}
                data-ocid="account.extensions.import_tar.audio-n4-exams"
                className="sr-only"
                onChange={(event) => void handleImportLocalTar(event)}
              />
            </label>
            {localExamAudioMeta && !examInCatalog && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isMutating}
                data-ocid="account.extensions.remove.audio-n4-exams"
                className="min-h-11 rounded-md"
                onClick={() => void handleRemove("audio-n4-exams")}
              >
                <Trash2 className="size-4" aria-hidden="true" />
                Xóa gói
              </Button>
            )}
          </div>
        </div>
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
