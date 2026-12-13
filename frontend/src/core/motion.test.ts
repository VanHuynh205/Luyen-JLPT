import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isMotionPreference,
  isQualityPreference,
  parseMotionPreference,
  parseQualityPreference,
  qualityToLegacyMotionPreference,
  resolveMotionMode,
  resolveQualityTier,
} from "./motion";

describe("motion preference parsing", () => {
  it("accepts valid preferences and falls back to auto for invalid inputs", () => {
    expect(isMotionPreference("auto")).toBe(true);
    expect(isMotionPreference("full")).toBe(true);
    expect(isMotionPreference("reduced")).toBe(true);
    expect(isMotionPreference("off")).toBe(false);
    expect(isMotionPreference(null)).toBe(false);

    expect(parseMotionPreference("full")).toBe("full");
    expect(parseMotionPreference("reduced")).toBe("reduced");
    expect(parseMotionPreference("unknown")).toBe("auto");
    expect(parseMotionPreference(undefined)).toBe("auto");
  });
});

describe("resolveMotionMode", () => {
  it("returns reduced when preference is reduced regardless of OS or hardware", () => {
    expect(
      resolveMotionMode({
        preference: "reduced",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("reduced");
    expect(
      resolveMotionMode({
        preference: "reduced",
        osReduced: true,
        webglSupported: false,
        lowPerf: true,
      }),
    ).toBe("reduced");
  });

  it("follows OS prefers-reduced-motion when preference is auto", () => {
    expect(
      resolveMotionMode({
        preference: "auto",
        osReduced: true,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("reduced");
    expect(
      resolveMotionMode({
        preference: "auto",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("full");
  });

  it("allows explicit full preference to override OS reduced motion while auto still follows OS", () => {
    expect(
      resolveMotionMode({
        preference: "full",
        osReduced: true,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("full");
  });

  it("falls back to static when WebGL is unavailable or performance degraded", () => {
    expect(
      resolveMotionMode({
        preference: "auto",
        osReduced: false,
        webglSupported: false,
        lowPerf: false,
      }),
    ).toBe("static");
    expect(
      resolveMotionMode({
        preference: "full",
        osReduced: false,
        webglSupported: true,
        lowPerf: true,
      }),
    ).toBe("static");
    expect(
      resolveMotionMode({
        preference: "full",
        osReduced: true,
        webglSupported: false,
        lowPerf: false,
      }),
    ).toBe("static");
  });
});

describe("quality preference parsing and legacy mapping", () => {
  it("validates 4-tier quality preferences", () => {
    expect(isQualityPreference("auto")).toBe(true);
    expect(isQualityPreference("high")).toBe(true);
    expect(isQualityPreference("eco")).toBe(true);
    expect(isQualityPreference("static2d")).toBe(true);
    expect(isQualityPreference("full")).toBe(false);
    expect(isQualityPreference("reduced")).toBe(false);
    expect(isQualityPreference(null)).toBe(false);
  });

  it("parses 4-tier values and stays backward-compatible with legacy motion values", () => {
    expect(parseQualityPreference("auto")).toBe("auto");
    expect(parseQualityPreference("high")).toBe("high");
    expect(parseQualityPreference("eco")).toBe("eco");
    expect(parseQualityPreference("static2d")).toBe("static2d");
    expect(parseQualityPreference("full")).toBe("high");
    expect(parseQualityPreference("reduced")).toBe("static2d");
    expect(parseQualityPreference("invalid")).toBe("auto");
    expect(parseQualityPreference(undefined)).toBe("auto");
  });

  it("maps 4-tier quality preference back to legacy MotionPreference", () => {
    expect(qualityToLegacyMotionPreference("static2d")).toBe("reduced");
    expect(qualityToLegacyMotionPreference("high")).toBe("full");
    expect(qualityToLegacyMotionPreference("eco")).toBe("auto");
    expect(qualityToLegacyMotionPreference("auto")).toBe("auto");
  });
});

describe("resolveQualityTier", () => {
  it("resolves static2d when OS reduced, static2d selected, WebGL unsupported, or lowPerf", () => {
    expect(
      resolveQualityTier({
        qualityPreference: "high",
        osReduced: true,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("static2d");
    expect(
      resolveQualityTier({
        qualityPreference: "static2d",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("static2d");
    expect(
      resolveQualityTier({
        qualityPreference: "auto",
        osReduced: false,
        webglSupported: false,
        lowPerf: false,
      }),
    ).toBe("static2d");
    expect(
      resolveQualityTier({
        qualityPreference: "high",
        osReduced: true,
        motionOverrideFull: true,
        webglSupported: true,
        lowPerf: false,
      }),
    ).toBe("high");
    expect(
      resolveQualityTier({
        qualityPreference: "high",
        osReduced: false,
        webglSupported: true,
        lowPerf: true,
      }),
    ).toBe("static2d");
  });

  it("degrades autoStep smoothly across steps 0..5 on desktop", () => {
    const base = {
      qualityPreference: "auto" as const,
      osReduced: false,
      webglSupported: true,
      lowPerf: false,
      isMobile: false,
    };
    expect(resolveQualityTier({ ...base, autoStep: 0 })).toBe("high");
    expect(resolveQualityTier({ ...base, autoStep: 1 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 2 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 3 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 4 })).toBe("eco");
    expect(resolveQualityTier({ ...base, autoStep: 5 })).toBe("static2d");
    expect(resolveQualityTier({ ...base, autoStep: 9 })).toBe("static2d");
  });

  it("starts mobile auto at balanced and degrades across steps 0..5", () => {
    const base = {
      qualityPreference: "auto" as const,
      osReduced: false,
      webglSupported: true,
      lowPerf: false,
      isMobile: true,
    };
    expect(resolveQualityTier({ ...base, autoStep: 0 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 1 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 2 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 3 })).toBe("balanced");
    expect(resolveQualityTier({ ...base, autoStep: 4 })).toBe("eco");
    expect(resolveQualityTier({ ...base, autoStep: 5 })).toBe("static2d");
  });

  it("honors explicit high and eco preferences without autoStep demotion and forces static2d when motionReduced", () => {
    expect(
      resolveQualityTier({
        qualityPreference: "high",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
        isMobile: true,
        autoStep: 4,
      }),
    ).toBe("high");
    expect(
      resolveQualityTier({
        qualityPreference: "eco",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
        isMobile: false,
        autoStep: 4,
      }),
    ).toBe("eco");
    expect(
      resolveQualityTier({
        qualityPreference: "high",
        osReduced: false,
        webglSupported: true,
        lowPerf: false,
        motionReduced: true,
      }),
    ).toBe("static2d");
  });
});

describe("useMotionPreference store persistence and stepDownQualityTier", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function setupBrowserStub(initialStorage: Record<string, string> = {}) {
    const storageMap = new Map<string, string>(Object.entries(initialStorage));
    const localStorage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
    };
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const win = {
      localStorage,
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: (type: string, cb: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(cb);
      },
    };
    const classList = new Set<string>();
    const doc = {
      documentElement: {
        classList: {
          toggle: (name: string, force?: boolean) => {
            if (force) classList.add(name);
            else classList.delete(name);
          },
        },
        dataset: {} as Record<string, string>,
      },
    };
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    return { storageMap, doc };
  }

  it("persists jlpt:motionPreference and jlpt:corridorQuality independently without overwriting motion", async () => {
    const { storageMap } = setupBrowserStub();
    const store = await import("@/hooks/useMotionPreference");

    store.setMotionPreference("reduced");
    expect(storageMap.get("jlpt:motionPreference")).toBe("reduced");
    expect(storageMap.has("jlpt:corridorQuality")).toBe(false);
    expect(store.getMotionSnapshot().mode).toBe("reduced");
    expect(store.getMotionSnapshot().qualityTier).toBe("static2d");

    store.setQualityPreference("eco");
    expect(storageMap.get("jlpt:corridorQuality")).toBe("eco");
    expect(storageMap.get("jlpt:motionPreference")).toBe("reduced");
    expect(store.getMotionSnapshot().preference).toBe("reduced");
    expect(store.getMotionSnapshot().qualityPreference).toBe("eco");
    expect(store.getMotionSnapshot().mode).toBe("reduced");
    expect(store.getMotionSnapshot().qualityTier).toBe("static2d");

    store.setMotionPreference("full");
    expect(storageMap.get("jlpt:motionPreference")).toBe("full");
    expect(storageMap.get("jlpt:corridorQuality")).toBe("eco");
    expect(store.getMotionSnapshot().mode).toBe("full");
    expect(store.getMotionSnapshot().qualityTier).toBe("eco");
  });

  it("reads one-time fallback from jlpt:qualityPreference or jlpt:motionPreference only when jlpt:corridorQuality is absent", async () => {
    setupBrowserStub({
      "jlpt:qualityPreference": "eco",
      "jlpt:motionPreference": "full",
    });
    const storeFromLegacyQuality = await import("@/hooks/useMotionPreference");
    expect(storeFromLegacyQuality.getMotionSnapshot().qualityPreference).toBe(
      "eco",
    );
    expect(storeFromLegacyQuality.getMotionSnapshot().preference).toBe("full");

    vi.resetModules();
    setupBrowserStub({
      "jlpt:corridorQuality": "high",
      "jlpt:qualityPreference": "eco",
      "jlpt:motionPreference": "auto",
    });
    const storeFromPrimary = await import("@/hooks/useMotionPreference");
    expect(storeFromPrimary.getMotionSnapshot().qualityPreference).toBe("high");
    expect(storeFromPrimary.getMotionSnapshot().preference).toBe("auto");

    vi.resetModules();
    setupBrowserStub({
      "jlpt:motionPreference": "reduced",
    });
    const storeFromMotion = await import("@/hooks/useMotionPreference");
    expect(storeFromMotion.getMotionSnapshot().preference).toBe("reduced");
    expect(storeFromMotion.getMotionSnapshot().qualityPreference).toBe("auto");
    expect(storeFromMotion.getMotionSnapshot().qualityTier).toBe("static2d");
  });

  it("caps stepDownQualityTier at autoStep 5 and sets lowPerf at step 5", async () => {
    setupBrowserStub();
    const store = await import("@/hooks/useMotionPreference");

    const expected: Array<[number, string, boolean]> = [
      [1, "balanced", false],
      [2, "balanced", false],
      [3, "balanced", false],
      [4, "eco", false],
      [5, "static2d", true],
      [5, "static2d", true],
    ];

    for (const [step, tier, lowPerf] of expected) {
      store.stepDownQualityTier();
      const snap = store.getMotionSnapshot();
      expect(snap.autoStep).toBe(step);
      expect(snap.qualityTier).toBe(tier);
      expect(snap.lowPerf).toBe(lowPerf);
    }
  });
});
