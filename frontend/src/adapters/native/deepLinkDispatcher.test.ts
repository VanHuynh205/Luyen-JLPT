import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listenForAppDeepLinks,
  parseAppDeepLink,
  sanitizeLookupQuery,
} from "./deepLinkDispatcher";

const plugin = vi.hoisted(() => ({
  isTauri: vi.fn(),
  getCurrent: vi.fn(),
  onOpenUrl: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: plugin.isTauri }));
vi.mock("@tauri-apps/plugin-deep-link", () => plugin);

beforeEach(() => {
  vi.resetAllMocks();
  const items = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
  });
});

describe("parseAppDeepLink host isolation (SEC-E12-02 / SEC-T12)", () => {
  it("routes auth-callback strictly to auth handler", () => {
    const parsed = parseAppDeepLink(
      "luyenjlpt://auth-callback?code=abc123&sb_flow_id=flow123456",
    );
    expect(parsed).toEqual({
      kind: "auth-callback",
      callback: { code: "abc123", flowId: "flow123456" },
    });
  });

  it("routes lookup host only to lookup and ignores smuggled auth params", () => {
    const parsed = parseAppDeepLink(
      "luyenjlpt://lookup?q=%E9%A3%9F%E3%81%B9%E3%82%8B&code=fake&sb_flow_id=12345678&error=access_denied",
    );
    expect(parsed).toEqual({ kind: "lookup", query: "食べる" });
  });

  it("returns null for empty or control-only lookup queries", () => {
    expect(parseAppDeepLink("luyenjlpt://lookup?q=")).toBeNull();
    expect(parseAppDeepLink("luyenjlpt://lookup?q=%20%09%0A")).toBeNull();
    expect(
      parseAppDeepLink("luyenjlpt://lookup?code=fake&sb_flow_id=12345678"),
    ).toBeNull();
  });

  it("silently ignores unknown hosts, non-luyenjlpt schemes, and oversized links", () => {
    expect(parseAppDeepLink("luyenjlpt://unknown-host?x=1")).toBeNull();
    expect(parseAppDeepLink("https://evil.test/lookup?q=a")).toBeNull();
    expect(parseAppDeepLink("luyenjlpt://lookup/extra?q=a")).toBeNull();
    expect(parseAppDeepLink("luyenjlpt://user@lookup?q=a")).toBeNull();
    expect(parseAppDeepLink("luyenjlpt://lookup:8080?q=a")).toBeNull();
    expect(
      parseAppDeepLink(`luyenjlpt://lookup?q=${"あ".repeat(5000)}`),
    ).toBeNull();
  });

  it("strips NUL/control chars, normalizes whitespace, and truncates to 120 code points", () => {
    const dirty = `\u0000\u0007${"漢".repeat(150)}\n\t`;
    const clean = sanitizeLookupQuery(dirty);
    expect([...clean]).toHaveLength(120);
    expect(
      [...clean].every((ch) => {
        const cp = ch.codePointAt(0) ?? 0;
        return cp > 0x1f && cp !== 0x7f;
      }),
    ).toBe(true);

    // Surrogate pairs (CJK Extension B) are counted as single Unicode code points
    const surrogateClean = sanitizeLookupQuery("𠮷".repeat(130));
    expect([...surrogateClean]).toHaveLength(120);
    expect(sanitizeLookupQuery("  食\u0000べ   る  ")).toBe("食べ る");
  });
});

describe("listenForAppDeepLinks", () => {
  it("is a no-op outside Tauri", async () => {
    plugin.isTauri.mockReturnValue(false);
    const unlisten = await listenForAppDeepLinks({
      onAuth: vi.fn(),
      onLookup: vi.fn(),
    });
    expect(plugin.onOpenUrl).not.toHaveBeenCalled();
    expect(typeof unlisten).toBe("function");
  });

  it("dispatches auth-callback and lookup separately without cross-triggering", async () => {
    plugin.isTauri.mockReturnValue(true);
    const unlisten = vi.fn();
    const onAuth = vi.fn();
    const onLookup = vi.fn();
    plugin.onOpenUrl.mockImplementation((cb: (urls: string[]) => void) => {
      cb([
        "luyenjlpt://lookup?q=%E9%A3%9F%E3%81%B9%E3%82%8B&code=fake&sb_flow_id=12345678",
        "luyenjlpt://unknown?q=ignored",
      ]);
      return Promise.resolve(unlisten);
    });
    plugin.getCurrent.mockResolvedValue([
      "luyenjlpt://auth-callback?code=ok1&sb_flow_id=flow123456",
    ]);

    expect(await listenForAppDeepLinks({ onAuth, onLookup })).toBe(unlisten);
    expect(onLookup).toHaveBeenCalledExactlyOnceWith("食べる");
    expect(onAuth).toHaveBeenCalledExactlyOnceWith({
      code: "ok1",
      flowId: "flow123456",
    });
  });

  it("preserves SEEN_KEY replay protection for auth-callback across reloads", async () => {
    plugin.isTauri.mockReturnValue(true);
    plugin.onOpenUrl.mockResolvedValue(vi.fn());
    const authUrl =
      "luyenjlpt://auth-callback?code=once&sb_flow_id=0123456789abcdef";
    plugin.getCurrent.mockResolvedValue([authUrl]);
    const onAuth = vi.fn();
    const onLookup = vi.fn();

    await listenForAppDeepLinks({ onAuth, onLookup });
    await listenForAppDeepLinks({ onAuth, onLookup });

    expect(onAuth).toHaveBeenCalledOnce();
    expect(onLookup).not.toHaveBeenCalled();
  });

  it("removes listener when getCurrent fails", async () => {
    plugin.isTauri.mockReturnValue(true);
    const unlisten = vi.fn();
    plugin.onOpenUrl.mockResolvedValue(unlisten);
    plugin.getCurrent.mockRejectedValue(new Error("boom"));

    await expect(
      listenForAppDeepLinks({ onAuth: vi.fn(), onLookup: vi.fn() }),
    ).rejects.toThrow("boom");
    expect(unlisten).toHaveBeenCalledOnce();
  });
});
