import { resolveQualityBudget } from "@/scene/qualityTier";
import { afterEach, describe, expect, it, vi } from "vitest";

interface BrowserStubOptions {
  initialStorage?: Record<string, string>;
  deviceMemory?: unknown;
  isMobile?: boolean;
}

function setupBrowserStub({
  initialStorage = {},
  deviceMemory,
  isMobile = false,
}: BrowserStubOptions = {}) {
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
  let mobileMatches = isMobile;
  const mobileListeners = new Set<(event: { matches: boolean }) => void>();
  const win = {
    localStorage,
    matchMedia: (query: string) => {
      const isMobileQuery = query.includes("max-width");
      return {
        get matches() {
          return isMobileQuery ? mobileMatches : false;
        },
        addEventListener: (
          type: string,
          listener: (event: { matches: boolean }) => void,
        ) => {
          if (type === "change" && isMobileQuery) {
            mobileListeners.add(listener);
          }
        },
        removeEventListener: (
          type: string,
          listener: (event: { matches: boolean }) => void,
        ) => {
          if (type === "change" && isMobileQuery) {
            mobileListeners.delete(listener);
          }
        },
      };
    },
    addEventListener: () => {},
  };
  const setMobileViewport = (nextMobile: boolean) => {
    mobileMatches = nextMobile;
    for (const listener of mobileListeners) {
      listener({ matches: nextMobile });
    }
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
  const nav = deviceMemory === undefined ? {} : { deviceMemory };

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", nav);
  return { storageMap, doc, setMobileViewport };
}

describe("useMotionPreference residual fixes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  describe("#10 motion/quality persistence parity on reload", () => {
    it("keeps qualityPreference at auto across reload after changing motion from auto to full", async () => {
      const { storageMap } = setupBrowserStub({ deviceMemory: 8 });
      const beforeReload = await import("@/hooks/useMotionPreference");

      expect(beforeReload.getMotionSnapshot().preference).toBe("auto");
      expect(beforeReload.getMotionSnapshot().qualityPreference).toBe("auto");

      beforeReload.setMotionPreference("full");
      const inMemory = beforeReload.getMotionSnapshot();
      expect(inMemory.preference).toBe("full");
      expect(inMemory.mode).toBe("full");
      expect(inMemory.qualityPreference).toBe("auto");
      expect(inMemory.qualityTier).toBe("high");
      expect(storageMap.get("jlpt:motionPreference")).toBe("full");
      expect(storageMap.has("jlpt:corridorQuality")).toBe(false);

      // Simulate page reload with the exact same localStorage contents.
      vi.resetModules();
      setupBrowserStub({
        initialStorage: Object.fromEntries(storageMap.entries()),
        deviceMemory: 8,
      });
      const afterReload = await import("@/hooks/useMotionPreference");
      const reloaded = afterReload.getMotionSnapshot();

      expect(reloaded).toEqual(inMemory);
    });

    it("keeps qualityPreference at auto across reload when motion is reduced and restores 3D when motion is re-enabled", async () => {
      const { storageMap } = setupBrowserStub({
        initialStorage: { "jlpt:motionPreference": "reduced" },
        deviceMemory: 8,
      });
      const store = await import("@/hooks/useMotionPreference");
      const snap = store.getMotionSnapshot();

      expect(snap.preference).toBe("reduced");
      expect(snap.qualityPreference).toBe("auto");
      expect(snap.qualityTier).toBe("static2d");
      expect(storageMap.has("jlpt:corridorQuality")).toBe(false);

      // Re-enabling motion restores 3D cleanly because qualityPreference stayed "auto".
      store.setMotionPreference("full");
      const restored = store.getMotionSnapshot();
      expect(restored.preference).toBe("full");
      expect(restored.qualityPreference).toBe("auto");
      expect(restored.qualityTier).toBe("high");
      expect(storageMap.has("jlpt:corridorQuality")).toBe(false);
    });
  });

  describe("#11a stepDownQualityTier respects explicit user qualityPreference", () => {
    it.each(["high", "eco", "static2d"] as const)(
      "is a strict no-op when qualityPreference is explicitly %s",
      async (explicitPref) => {
        setupBrowserStub({ deviceMemory: 8 });
        const store = await import("@/hooks/useMotionPreference");

        store.setQualityPreference(explicitPref);
        const before = store.getMotionSnapshot();
        expect(before.qualityPreference).toBe(explicitPref);
        expect(before.qualityTier).toBe(explicitPref);
        expect(before.autoStep).toBe(0);
        expect(before.lowPerf).toBe(false);

        for (let i = 0; i < 6; i += 1) {
          store.stepDownQualityTier();
        }

        const after = store.getMotionSnapshot();
        expect(after).toEqual(before);
        expect(after.autoStep).toBe(0);
        expect(after.lowPerf).toBe(false);
        expect(after.qualityTier).toBe(explicitPref);
      },
    );

    it("still demotes auto tier step-by-step down to static2d", async () => {
      setupBrowserStub({ deviceMemory: 8 });
      const store = await import("@/hooks/useMotionPreference");

      for (let i = 0; i < 5; i += 1) {
        store.stepDownQualityTier();
      }

      const snap = store.getMotionSnapshot();
      expect(snap.qualityPreference).toBe("auto");
      expect(snap.autoStep).toBe(5);
      expect(snap.lowPerf).toBe(true);
      expect(snap.qualityTier).toBe("static2d");
    });
  });

  describe("#11b desktop deviceMemoryGb agreement with resolveQualityBudget", () => {
    it("selects balanced on desktop when navigator.deviceMemory is 4", async () => {
      setupBrowserStub({ deviceMemory: 4, isMobile: false });
      const store = await import("@/hooks/useMotionPreference");
      const snap = store.getMotionSnapshot();

      const expectedTier = resolveQualityBudget(
        "auto",
        {
          isMobile: false,
          osReduced: false,
          webglSupported: null,
          lowPerf: false,
          motionReduced: false,
          deviceMemoryGb: 4,
        },
        0,
      ).tier;

      expect(expectedTier).toBe("balanced");
      expect(snap.qualityTier).toBe(expectedTier);
    });

    it("selects high on desktop when navigator.deviceMemory is 8", async () => {
      setupBrowserStub({ deviceMemory: 8, isMobile: false });
      const store = await import("@/hooks/useMotionPreference");
      expect(store.getMotionSnapshot().qualityTier).toBe("high");
    });

    it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -4, "4"])(
      "ignores non-finite or invalid navigator.deviceMemory (%s) and defaults to high on desktop",
      async (badMemory) => {
        setupBrowserStub({ deviceMemory: badMemory, isMobile: false });
        const store = await import("@/hooks/useMotionPreference");
        expect(store.getMotionSnapshot().qualityTier).toBe("high");
      },
    );
  });

  describe("#6 viewport resize across 768px syncs qualityTier", () => {
    it("flips qualityTier and data-quality-tier between high and balanced when MOBILE_QUERY changes under auto", async () => {
      const { doc, setMobileViewport } = setupBrowserStub({
        deviceMemory: 8,
        isMobile: false,
      });
      const store = await import("@/hooks/useMotionPreference");

      expect(store.getMotionSnapshot().qualityPreference).toBe("auto");
      expect(store.getMotionSnapshot().qualityTier).toBe("high");
      expect(doc.documentElement.dataset.qualityTier).toBe("high");

      setMobileViewport(true);
      expect(store.getMotionSnapshot().qualityTier).toBe("balanced");
      expect(doc.documentElement.dataset.qualityTier).toBe("balanced");

      setMobileViewport(false);
      expect(store.getMotionSnapshot().qualityTier).toBe("high");
      expect(doc.documentElement.dataset.qualityTier).toBe("high");
    });
  });

  describe("VITE_ASSET_TIER === mobile forces mobile classification", () => {
    it("keeps mobile classification and balanced auto tier even when MOBILE_QUERY is false and fires change events", async () => {
      vi.stubEnv("VITE_ASSET_TIER", "mobile");
      const { doc, setMobileViewport } = setupBrowserStub({
        deviceMemory: 8,
        isMobile: false,
      });
      const store = await import("@/hooks/useMotionPreference");

      expect(store.readIsMobileDevice()).toBe(true);
      expect(store.getMotionSnapshot().qualityPreference).toBe("auto");
      expect(store.getMotionSnapshot().qualityTier).toBe("balanced");
      expect(doc.documentElement.dataset.qualityTier).toBe("balanced");

      setMobileViewport(false);
      expect(store.readIsMobileDevice()).toBe(true);
      expect(store.getMotionSnapshot().qualityTier).toBe("balanced");
      expect(doc.documentElement.dataset.qualityTier).toBe("balanced");

      const highBudget = resolveQualityBudget(
        "high",
        {
          isMobile: store.readIsMobileDevice(),
          osReduced: false,
          webglSupported: true,
          lowPerf: false,
          motionReduced: false,
          deviceMemoryGb: 8,
        },
        0,
      );
      expect(highBudget.secondaryShadows).toBe(false);
    });
  });
});
