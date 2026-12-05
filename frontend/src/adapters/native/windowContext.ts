import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const QUICK_LOOKUP_WINDOW_LABEL = "quick-lookup";

/** True only inside the isolated Tauri desktop `quick-lookup` overlay window. */
export function isQuickLookupOverlayWindow(): boolean {
  if (!isTauri()) return false;
  try {
    return getCurrentWindow().label === QUICK_LOOKUP_WINDOW_LABEL;
  } catch {
    return false;
  }
}
