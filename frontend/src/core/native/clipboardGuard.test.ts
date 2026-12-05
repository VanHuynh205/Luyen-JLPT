import { describe, expect, it } from "vitest";
import { filterClipboardForLookup } from "./clipboardGuard";

describe("filterClipboardForLookup (SEC-E12-03 / SEC-T12)", () => {
  it("returns null when opt-in is disabled", () => {
    expect(filterClipboardForLookup("食べる", false)).toBeNull();
  });

  it("skips URLs, JWT tokens, and Bearer secrets even when opt-in is enabled", () => {
    expect(
      filterClipboardForLookup("https://secret.test/?token=abc", true),
    ).toBeNull();
    expect(
      filterClipboardForLookup("http://localhost:5173/tai-khoan?code=1", true),
    ).toBeNull();
    expect(
      filterClipboardForLookup("  HTTPS://example.com/path?secret=1  ", true),
    ).toBeNull();
    expect(
      filterClipboardForLookup(
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
        true,
      ),
    ).toBeNull();
    expect(
      filterClipboardForLookup("Bearer sk_live_1234567890", true),
    ).toBeNull();
    expect(filterClipboardForLookup("  bearer token-xyz  ", true)).toBeNull();
  });

  it("accepts Japanese/Vietnamese lookup text, strips controls, collapses whitespace, and truncates to 120 code points", () => {
    expect(filterClipboardForLookup("  図書館\n", true)).toBe("図書館");
    expect(
      filterClipboardForLookup("食べる\0\u0007  \t  cơm\u007F", true),
    ).toBe("食べる cơm");
    const truncated = filterClipboardForLookup("あ".repeat(200), true);
    expect(truncated).not.toBeNull();
    expect([...(truncated ?? "")]).toHaveLength(120);
  });

  it("returns null for empty or control-only input", () => {
    expect(filterClipboardForLookup("", true)).toBeNull();
    expect(filterClipboardForLookup("   \n\t\0\u001F  ", true)).toBeNull();
  });
});
