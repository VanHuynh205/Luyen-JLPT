export const SCENE_NOTICE_STORAGE_KEY = "jlpt:dismissedNotices";

export const CURRENT_SCENE_NOTICE = {
  id: "scene-mode-v0.6.0",
  version: "0.6.0",
} as const;

// In-memory per-page-load dismissals survive AccountProgress remounts (sign-in/out)
// while resetting automatically on full page reload or next visit.
const pageLoadDismissedIds = new Set<string>();

export function dismissNoticeForPageLoad(id: string): void {
  if (!id) return;
  pageLoadDismissedIds.add(id);
}

export function isNoticeDismissedForPageLoad(id: string): boolean {
  if (!id) return false;
  return pageLoadDismissedIds.has(id);
}

export function resetPageLoadDismissedNoticesForTests(): void {
  pageLoadDismissedIds.clear();
}

export function readDismissedNoticeIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SCENE_NOTICE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string" && item.trim().length > 0) {
        unique.add(item);
      }
    }
    return [...unique];
  } catch {
    return [];
  }
}

export function isNoticePermanentlyDismissed(id: string): boolean {
  if (!id) return false;
  return readDismissedNoticeIds().includes(id);
}

export function dismissNoticePermanently(id: string): void {
  if (!id || typeof window === "undefined") return;
  const existing = readDismissedNoticeIds();
  if (existing.includes(id)) return;
  try {
    window.localStorage.setItem(
      SCENE_NOTICE_STORAGE_KEY,
      JSON.stringify([...existing, id]),
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function shouldShowSceneNotice(
  id: string = CURRENT_SCENE_NOTICE.id,
): boolean {
  return !isNoticeDismissedForPageLoad(id) && !isNoticePermanentlyDismissed(id);
}
