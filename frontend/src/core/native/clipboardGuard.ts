const MAX_CLIPBOARD_CODE_POINTS = 120;
const URL_RE = /^https?:\/\//i;
const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
const BEARER_RE = /^bearer\s+/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: SEC-E12-03 strips C0/DEL control characters from untrusted clipboard text.
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Sanitizes clipboard text for optional quick-lookup prefill (`SEC-E12-03`).
 * Returns null when opt-in is off, text looks like a URL/token/secret, or nothing remains.
 */
export function filterClipboardForLookup(
  raw: string,
  optInEnabled: boolean,
): string | null {
  if (!optInEnabled) return null;

  const cleaned = raw.replace(CTRL_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  if (URL_RE.test(cleaned) || JWT_RE.test(cleaned) || BEARER_RE.test(cleaned)) {
    return null;
  }

  const chars = [...cleaned];
  return chars.length <= MAX_CLIPBOARD_CODE_POINTS
    ? cleaned
    : chars.slice(0, MAX_CLIPBOARD_CODE_POINTS).join("");
}
