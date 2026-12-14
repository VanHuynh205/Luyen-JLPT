import {
  type AndroidUpdate,
  checkAndroidUpdate,
  downloadAndInstallAndroidUpdate,
  nativeReleases,
} from "@/adapters/native/androidUpdate";
import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";

const UPDATE_TOAST_ID = "native-update";
const CHECK_TIMEOUT_MS = 15_000;
const DESKTOP_DOWNLOAD_TIMEOUT_MS = 600_000;
const VISIBILITY_CHECK_COOLDOWN_MS = 5 * 60_000;

export type NativeUpdateCheckStatus =
  | "available"
  | "incompatible"
  | "up-to-date"
  | "offline"
  | "unsupported"
  | "error";

export type NativeUpdateState = {
  status: NativeUpdateCheckStatus | "idle";
  platform?: "android" | "windows";
  availableVersion?: string;
  installing: boolean;
};

let activeInstall = false;
let latestCheckSeq = 0;
let pendingAndroidUpdate: AndroidUpdate | undefined;
let pendingWindowsVersion: string | undefined;
let updateState: NativeUpdateState = { status: "idle", installing: false };
const stateListeners = new Set<() => void>();

function setUpdateState(next: NativeUpdateState) {
  updateState = next;
  for (const listener of stateListeners) {
    listener();
  }
}

function subscribeUpdateState(listener: () => void) {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function getUpdateStateSnapshot() {
  return updateState;
}

export function useNativeUpdateState(): NativeUpdateState {
  return useSyncExternalStore(subscribeUpdateState, getUpdateStateSnapshot);
}

export async function openNativeReleasesPage() {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(nativeReleases);
  } catch (error) {
    console.error("[NativeUpdates] Failed to open releases page:", error);
  }
}

const releasesAction = {
  label: "Mở trang tải",
  onClick: () => void openNativeReleasesPage(),
};

async function relaunchDesktopApp() {
  try {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (error) {
    console.error("[NativeUpdates] Failed to relaunch desktop app:", error);
    toast.error(
      "Không thể tự khởi động lại. Vui lòng đóng và mở lại ứng dụng thủ công.",
      { id: UPDATE_TOAST_ID },
    );
  }
}

async function installDesktopUpdate(version: string) {
  if (activeInstall) return;
  activeInstall = true;
  setUpdateState({ ...updateState, installing: true });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: CHECK_TIMEOUT_MS });
    if (!update) {
      toast.error(
        "Không tìm thấy gói cập nhật Windows. Vui lòng thử lại hoặc tải trực tiếp.",
        {
          id: UPDATE_TOAST_ID,
          action: releasesAction,
        },
      );
      return;
    }
    let totalBytes = 0;
    let downloadedBytes = 0;
    let lastPercent = 0;
    toast.loading(`Đang tải bản Windows ${version} (0%)...`, {
      id: UPDATE_TOAST_ID,
      duration: Number.POSITIVE_INFINITY,
    });
    try {
      await update.downloadAndInstall(
        (event) => {
          if (event.event === "Started") {
            totalBytes = event.data.contentLength ?? 0;
            downloadedBytes = 0;
            lastPercent = 0;
          } else if (event.event === "Progress") {
            downloadedBytes += event.data.chunkLength;
            if (totalBytes > 0) {
              const percent = Math.min(
                99,
                Math.round((downloadedBytes / totalBytes) * 100),
              );
              if (percent !== lastPercent) {
                lastPercent = percent;
                toast.loading(
                  `Đang tải bản Windows ${version} (${percent}%)...`,
                  {
                    id: UPDATE_TOAST_ID,
                    duration: Number.POSITIVE_INFINITY,
                  },
                );
              }
            }
          } else if (event.event === "Finished") {
            toast.loading(`Đang cài đặt bản Windows ${version}...`, {
              id: UPDATE_TOAST_ID,
              duration: Number.POSITIVE_INFINITY,
            });
          }
        },
        { timeout: DESKTOP_DOWNLOAD_TIMEOUT_MS },
      );
      toast.success(`Đã cài bản Windows ${version}`, {
        id: UPDATE_TOAST_ID,
        duration: Number.POSITIVE_INFINITY,
        action: {
          label: "Khởi động lại để áp dụng",
          onClick: () => void relaunchDesktopApp(),
        },
      });
    } finally {
      await update.close();
    }
  } catch (error) {
    console.error("[NativeUpdates] Desktop update install failed:", error);
    toast.error("Không cài được bản cập nhật. Vui lòng thử lại sau.", {
      id: UPDATE_TOAST_ID,
      action: releasesAction,
    });
  } finally {
    activeInstall = false;
    setUpdateState({ ...updateState, installing: false });
  }
}

async function installAndroidUpdate(update: AndroidUpdate) {
  if (activeInstall) return;
  activeInstall = true;
  setUpdateState({ ...updateState, installing: true });
  toast.loading(`Đang tải bản Android ${update.version} (0%)...`, {
    id: UPDATE_TOAST_ID,
    duration: Number.POSITIVE_INFINITY,
  });
  try {
    await downloadAndInstallAndroidUpdate(update, (percent, stage) => {
      if (stage === "verifying") {
        toast.loading(
          `Đang xác minh SHA-256 & chứng chỉ bản ${update.version}...`,
          {
            id: UPDATE_TOAST_ID,
            duration: Number.POSITIVE_INFINITY,
          },
        );
      } else {
        toast.loading(
          `Đang tải bản Android ${update.version} (${percent}%)...`,
          {
            id: UPDATE_TOAST_ID,
            duration: Number.POSITIVE_INFINITY,
          },
        );
      }
    });
    toast.success(
      `Đã xác minh SHA-256 bản ${update.version}. Chọn "Cập nhật" trên hộp thoại hệ thống.`,
      { id: UPDATE_TOAST_ID },
    );
  } catch (error) {
    console.error("[NativeUpdates] Android update install failed:", error);
    const rawMessage = error instanceof Error ? error.message : String(error);
    const permissionPrefix = "PERMISSION_REQUIRED:";
    const isPermission = rawMessage.includes(permissionPrefix);
    const message = isPermission
      ? rawMessage.split(permissionPrefix)[1]?.trim() ||
        "Hãy bật quyền cài ứng dụng từ nguồn này rồi thử lại."
      : "Không tải hoặc xác minh được bản cập nhật Android. Vui lòng thử lại sau.";
    toast.error(message, {
      id: UPDATE_TOAST_ID,
      action: isPermission ? undefined : releasesAction,
    });
  } finally {
    activeInstall = false;
    setUpdateState({ ...updateState, installing: false });
  }
}

export async function triggerNativeUpdateInstall(): Promise<void> {
  if (pendingAndroidUpdate) {
    await installAndroidUpdate(pendingAndroidUpdate);
  } else if (pendingWindowsVersion) {
    await installDesktopUpdate(pendingWindowsVersion);
  }
}

async function desktopVersionAvailable() {
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: CHECK_TIMEOUT_MS });
  if (!update) return;
  const { version } = update;
  await update.close();
  return version;
}

export async function checkForNativeUpdate(
  signal?: AbortSignal,
): Promise<NativeUpdateCheckStatus> {
  if (activeInstall) {
    return updateState.status === "idle" ? "available" : updateState.status;
  }
  const seq = ++latestCheckSeq;
  const commit = (next: NativeUpdateState) => {
    if (seq !== latestCheckSeq || activeInstall) return false;
    setUpdateState(next);
    return true;
  };
  const resolveStatus = (
    fallback: NativeUpdateCheckStatus,
  ): NativeUpdateCheckStatus =>
    seq !== latestCheckSeq && updateState.status !== "idle"
      ? updateState.status
      : fallback;

  if (!isTauri()) {
    commit({ status: "unsupported", installing: activeInstall });
    return resolveStatus("unsupported");
  }
  const android = /Android/i.test(navigator.userAgent);
  const windows = /Windows/i.test(navigator.userAgent);
  if (!android && !windows) {
    commit({ status: "unsupported", installing: activeInstall });
    return resolveStatus("unsupported");
  }
  const platform = android ? "android" : "windows";
  if (!navigator.onLine) {
    commit({ status: "offline", platform, installing: activeInstall });
    return resolveStatus("offline");
  }

  const request = new AbortController();
  const forwardAbort = () => request.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  const timeout = window.setTimeout(() => request.abort(), CHECK_TIMEOUT_MS);
  try {
    if (android) {
      const result = await checkAndroidUpdate(
        await getVersion(),
        request.signal,
      );
      if (signal?.aborted || request.signal.aborted || !result) {
        commit({ status: "error", platform, installing: activeInstall });
        return resolveStatus("error");
      }
      if (result.kind === "invalid") {
        commit({ status: "error", platform, installing: activeInstall });
        return resolveStatus("error");
      }
      if (result.kind === "incompatible") {
        if (
          commit({
            status: "incompatible",
            platform,
            availableVersion: result.version,
            installing: activeInstall,
          })
        ) {
          pendingAndroidUpdate = undefined;
          toast.warning(
            `Có bản Android ${result.version}, nhưng cần tải trực tiếp từ trang phát hành.`,
            {
              id: UPDATE_TOAST_ID,
              duration: Number.POSITIVE_INFINITY,
              action: releasesAction,
            },
          );
        }
        return resolveStatus("incompatible");
      }
      if (result.kind === "up-to-date") {
        if (
          commit({ status: "up-to-date", platform, installing: activeInstall })
        ) {
          pendingAndroidUpdate = undefined;
        }
        return resolveStatus("up-to-date");
      }
      const { update } = result;
      if (
        commit({
          status: "available",
          platform,
          availableVersion: update.version,
          installing: activeInstall,
        })
      ) {
        pendingAndroidUpdate = update;
        pendingWindowsVersion = undefined;
        toast.info(`Có bản Android ${update.version}`, {
          id: UPDATE_TOAST_ID,
          duration: Number.POSITIVE_INFINITY,
          action: {
            label: "Tải & cài đặt",
            onClick: () => void installAndroidUpdate(update),
          },
        });
      }
      return resolveStatus("available");
    }
    const version = await desktopVersionAvailable();
    if (signal?.aborted || request.signal.aborted) {
      commit({ status: "error", platform, installing: activeInstall });
      return resolveStatus("error");
    }
    if (!version) {
      if (
        commit({ status: "up-to-date", platform, installing: activeInstall })
      ) {
        pendingWindowsVersion = undefined;
      }
      return resolveStatus("up-to-date");
    }
    if (
      commit({
        status: "available",
        platform,
        availableVersion: version,
        installing: activeInstall,
      })
    ) {
      pendingWindowsVersion = version;
      pendingAndroidUpdate = undefined;
      toast.info(`Có bản Windows ${version}`, {
        id: UPDATE_TOAST_ID,
        duration: Number.POSITIVE_INFINITY,
        action: {
          label: "Cài cập nhật",
          onClick: () => void installDesktopUpdate(version),
        },
      });
    }
    return resolveStatus("available");
  } catch (error) {
    console.error("[NativeUpdates] Update check failed:", error);
    commit({ status: "error", platform, installing: activeInstall });
    return resolveStatus("error");
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

export function NativeUpdates() {
  useEffect(() => {
    if (!isTauri() || isQuickLookupOverlayWindow()) return;
    const android = /Android/i.test(navigator.userAgent);
    const windows = /Windows/i.test(navigator.userAgent);
    if (!android && !windows) return;
    let active = true;
    let pending = false;
    let lastCheckAt = 0;
    let controller: AbortController | undefined;

    const checkUpdate = async () => {
      if (pending || !navigator.onLine || !active) return;
      pending = true;
      lastCheckAt = Date.now();
      const request = new AbortController();
      controller = request;
      try {
        await checkForNativeUpdate(request.signal);
      } finally {
        pending = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastCheckAt < VISIBILITY_CHECK_COOLDOWN_MS) return;
      void checkUpdate();
    };

    void checkUpdate();
    window.addEventListener("online", checkUpdate);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener("online", checkUpdate);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      toast.dismiss(UPDATE_TOAST_ID);
    };
  }, []);
  return null;
}
