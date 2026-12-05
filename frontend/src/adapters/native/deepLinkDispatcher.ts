import { isTauri } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { parseAuthCallback } from "../auth/nativeAuth";

type AuthCallback = NonNullable<ReturnType<typeof parseAuthCallback>>;

export type DispatchedDeepLink =
  | { kind: "auth-callback"; callback: AuthCallback }
  | { kind: "lookup"; query: string };

const MAX_DEEP_LINK_LENGTH = 4096;
const MAX_LOOKUP_CODE_POINTS = 120;
const SEEN_KEY = "luyenjlpt.handledAuthLinks";
const SEEN_LAUNCH_LOOKUP_KEY = "luyenjlpt.handledLaunchLookup";

export function sanitizeLookupQuery(raw: string): string {
  let stripped = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0);
    if (code !== undefined && code > 0x1f && code !== 0x7f) {
      stripped += ch;
    }
  }
  const normalized = stripped.replace(/\s+/g, " ").trim();
  return [...normalized].slice(0, MAX_LOOKUP_CODE_POINTS).join("").trim();
}

export function parseAppDeepLink(raw: string): DispatchedDeepLink | null {
  if (raw.length > MAX_DEEP_LINK_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "luyenjlpt:") return null;

  const host =
    parsed.hostname ||
    (parsed.pathname.startsWith("//")
      ? (parsed.pathname.slice(2).split("/", 1)[0] ?? "")
      : "");

  if (host === "auth-callback") {
    const callback = parseAuthCallback(raw);
    return callback ? { kind: "auth-callback", callback } : null;
  }

  if (host === "lookup") {
    if (parsed.username || parsed.password || parsed.port) return null;
    const validPath = parsed.hostname
      ? parsed.pathname === "" || parsed.pathname === "/"
      : parsed.pathname === "//lookup" || parsed.pathname === "//lookup/";
    if (!validPath) return null;
    const rawQuery = parsed.searchParams.get("q");
    if (rawQuery === null) return null;
    const query = sanitizeLookupQuery(rawQuery);
    return query ? { kind: "lookup", query } : null;
  }

  return null;
}

function readSeen(): string[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export async function listenForAppDeepLinks(handlers: {
  onAuth: (callback: AuthCallback) => void;
  onLookup: (query: string) => void;
}): Promise<() => void> {
  if (!isTauri()) return () => {};

  const seen = readSeen();
  const consume = (urls: string[], isLaunch: boolean) => {
    for (const raw of urls) {
      const dispatched = parseAppDeepLink(raw);
      if (!dispatched) continue;

      if (dispatched.kind === "auth-callback") {
        const identity = dispatched.callback.code
          ? `${dispatched.callback.flowId}:${dispatched.callback.code}`
          : raw;
        if (seen.includes(identity)) continue;
        seen.push(identity);
        if (seen.length > 16) seen.shift();
        try {
          sessionStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        } catch {
          // Storage may be unavailable; duplicates in this page load are still skipped.
        }
        handlers.onAuth(dispatched.callback);
        continue;
      }

      if (isLaunch) {
        try {
          if (sessionStorage.getItem(SEEN_LAUNCH_LOOKUP_KEY) === raw) continue;
          sessionStorage.setItem(SEEN_LAUNCH_LOOKUP_KEY, raw);
        } catch {
          // Storage may be unavailable; deliver the lookup anyway.
        }
      }
      handlers.onLookup(dispatched.query);
    }
  };

  const unlisten = await onOpenUrl((urls) => consume(urls, false));
  try {
    consume((await getCurrent()) ?? [], true);
  } catch (error) {
    unlisten();
    throw error;
  }
  return unlisten;
}
