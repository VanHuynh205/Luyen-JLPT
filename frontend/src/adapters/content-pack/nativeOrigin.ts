import { isTauri } from "@tauri-apps/api/core";
import { isLocalhostRuntime } from "../extensions/dexieExtensionStore";

export const DEFAULT_NATIVE_CONTENT_ORIGIN =
  "https://luyen-jlpt.vanhuynh20050808.workers.dev";

const BUNDLED_PACKS_BASE = "/packs";

export function isBundledPackSource(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed.startsWith("/")) return false;
  const pathname = trimmed.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  return pathname === "/packs" || pathname === "/packs/index.json";
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function normalizeOriginBaseUrl(
  rawUrl: string,
  allowLocalhost = false,
): string | null {
  if (typeof rawUrl !== "string" || hasAsciiControlChar(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    if (parsed.pathname !== "" && parsed.pathname !== "/") {
      return null;
    }
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (
      allowLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveNativeContentPackBaseUrl(options?: {
  isNative?: boolean;
  envContentUrl?: string;
  envExtensionsBaseUrl?: string;
  allowLocalhost?: boolean;
}): string {
  const trimmedContentUrl = options?.envContentUrl?.trim();
  if (trimmedContentUrl) {
    return trimmedContentUrl;
  }
  if (options?.isNative ?? isTauri()) {
    const rawExtensionsBase = options?.envExtensionsBaseUrl;
    if (
      rawExtensionsBase !== undefined &&
      rawExtensionsBase.length > 0 &&
      (hasAsciiControlChar(rawExtensionsBase) ||
        rawExtensionsBase.trim().length > 0)
    ) {
      const origin = normalizeOriginBaseUrl(
        rawExtensionsBase,
        options?.allowLocalhost ?? isLocalhostRuntime(),
      );
      return origin ? `${origin}${BUNDLED_PACKS_BASE}` : BUNDLED_PACKS_BASE;
    }
    return `${DEFAULT_NATIVE_CONTENT_ORIGIN}${BUNDLED_PACKS_BASE}`;
  }
  return BUNDLED_PACKS_BASE;
}
