export const nativeReleases =
  "https://github.com/VanHuynh205/Luyen-JLPT/releases";
const metadataLimit = 65_536;
export const MAX_ANDROID_APK_BYTES = 100_663_296; // 96 MiB hard ceiling (SEC-E7-06)

export type AndroidUpdate = {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  sizeBytes: number;
};

export type AndroidUpdateStage = "downloading" | "verifying";

export type AndroidUpdateCheckResult =
  | { kind: "available"; update: AndroidUpdate }
  | { kind: "up-to-date" }
  | { kind: "incompatible"; version: string; sizeBytes?: number }
  | { kind: "invalid" };

type AndroidProgressPayload = {
  percent?: unknown;
  stage?: unknown;
};

function versionCode(version: unknown) {
  if (
    typeof version !== "string" ||
    !/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version)
  ) {
    return 0;
  }
  const [major, minor, patch] = version.split(".").map(Number);
  const code = major * 1_000_000 + minor * 1_000 + patch;
  return code <= 2_100_000_000 ? code : 0;
}

function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const trimmed = value.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(trimmed) ? trimmed : undefined;
}

function parseSizeBytes(value: unknown): number | undefined {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_ANDROID_APK_BYTES
  ) {
    return;
  }
  return value;
}

function canonicalAndroidApkUrl(version: string) {
  return `${nativeReleases}/download/v${version}/Luyen-JLPT-android.apk`;
}

export function inspectAndroidUpdateMetadata(
  current: string,
  metadata: unknown,
): AndroidUpdateCheckResult {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { kind: "invalid" };
  }
  const {
    version,
    versionCode: publishedCode,
    url,
    sha256,
    sizeBytes,
  } = metadata as Partial<AndroidUpdate>;
  const installedCode = versionCode(current);
  const nextCode = versionCode(version);
  const normalizedSha = normalizeSha256(sha256);
  if (
    typeof version !== "string" ||
    typeof url !== "string" ||
    !installedCode ||
    !nextCode ||
    publishedCode !== nextCode ||
    !normalizedSha ||
    url !== canonicalAndroidApkUrl(version) ||
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1
  ) {
    return { kind: "invalid" };
  }
  if (nextCode <= installedCode) {
    return { kind: "up-to-date" };
  }
  if (sizeBytes > MAX_ANDROID_APK_BYTES) {
    return { kind: "incompatible", version, sizeBytes };
  }
  return {
    kind: "available",
    update: {
      version,
      versionCode: nextCode,
      url,
      sha256: normalizedSha,
      sizeBytes,
    },
  };
}

export function availableAndroidUpdate(
  current: string,
  metadata: unknown,
): AndroidUpdate | undefined {
  const result = inspectAndroidUpdateMetadata(current, metadata);
  return result.kind === "available" ? result.update : undefined;
}

export async function checkAndroidUpdate(
  current: string,
  signal: AbortSignal,
): Promise<AndroidUpdateCheckResult | undefined> {
  if (signal.aborted) return;
  const { invoke } = await import("@tauri-apps/api/core");
  let onAbort: (() => void) | undefined;
  const raw = await new Promise<string | undefined>((resolve, reject) => {
    onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    invoke<string>("fetch_android_update_metadata").then(resolve, reject);
  }).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
  if (signal.aborted || typeof raw !== "string") return;
  if (new TextEncoder().encode(raw).byteLength > metadataLimit) {
    return { kind: "invalid" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  return inspectAndroidUpdateMetadata(current, parsed);
}

export async function downloadAndInstallAndroidUpdate(
  update: AndroidUpdate,
  onProgress?: (percent: number, stage?: AndroidUpdateStage) => void,
): Promise<void> {
  const nextCode = versionCode(update.version);
  const normalizedSha = normalizeSha256(update.sha256);
  const validSize = parseSizeBytes(update.sizeBytes);
  if (
    !nextCode ||
    update.versionCode !== nextCode ||
    !normalizedSha ||
    validSize === undefined ||
    update.url !== canonicalAndroidApkUrl(update.version)
  ) {
    throw new Error("Thông tin bản cập nhật Android không hợp lệ.");
  }

  const [{ invoke }, { listen }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ]);

  const unlisten = await listen<AndroidProgressPayload>(
    "android-update-progress",
    (event) => {
      if (!onProgress) return;
      const rawPercent = event.payload?.percent;
      const percent =
        typeof rawPercent === "number" && Number.isFinite(rawPercent)
          ? Math.max(0, Math.min(100, Math.round(rawPercent)))
          : 0;
      const stage: AndroidUpdateStage =
        event.payload?.stage === "verifying" ? "verifying" : "downloading";
      onProgress(percent, stage);
    },
  );

  try {
    await invoke("install_android_apk", {
      url: update.url,
      expectedSha256: normalizedSha,
      expectedSizeBytes: validSize,
      expectedVersionCode: nextCode,
    });
  } finally {
    unlisten();
  }
}
