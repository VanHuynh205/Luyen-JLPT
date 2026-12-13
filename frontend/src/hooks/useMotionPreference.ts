import {
  type MotionMode,
  type MotionPreference,
  type QualityPreference,
  type QualityTier,
  parseMotionPreference,
  parseQualityPreference,
  resolveMotionMode,
  resolveQualityTier,
} from "@/core/motion";
import { MAX_AUTO_QUALITY_STEP } from "@/scene/qualityTier";
import { useSyncExternalStore } from "react";

export type { MotionMode, MotionPreference, QualityPreference, QualityTier };

export interface MotionSnapshot {
  preference: MotionPreference;
  mode: MotionMode;
  qualityPreference: QualityPreference;
  qualityTier: QualityTier;
  autoStep: number;
  osReduced: boolean;
  webglSupported: boolean | null;
  lowPerf: boolean;
}

export interface MotionState extends MotionSnapshot {
  setPreference: (preference: MotionPreference) => void;
  setQualityPreference: (qualityPreference: QualityPreference) => void;
  markLowPerf: () => void;
  stepDownQualityTier: () => void;
}

const STORAGE_KEY = "jlpt:motionPreference";
const QUALITY_STORAGE_KEY = "jlpt:corridorQuality";
const LEGACY_QUALITY_STORAGE_KEY = "jlpt:qualityPreference";
const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
const MOBILE_QUERY = "(max-width: 767px), (pointer: coarse)";

const SERVER_SNAPSHOT: MotionSnapshot = {
  preference: "auto",
  mode: "static",
  qualityPreference: "auto",
  qualityTier: "static2d",
  autoStep: 0,
  osReduced: false,
  webglSupported: null,
  lowPerf: false,
};

const listeners = new Set<() => void>();
let initialized = false;
let snapshot: MotionSnapshot = SERVER_SNAPSHOT;

function readStoredPreferences(): {
  preference: MotionPreference;
  qualityPreference: QualityPreference;
} {
  try {
    const rawMotion = window.localStorage.getItem(STORAGE_KEY);
    const preference = parseMotionPreference(rawMotion);

    const rawQuality = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (rawQuality !== null) {
      return {
        preference,
        qualityPreference: parseQualityPreference(rawQuality),
      };
    }

    const rawLegacyQuality = window.localStorage.getItem(
      LEGACY_QUALITY_STORAGE_KEY,
    );
    if (rawLegacyQuality !== null) {
      return {
        preference,
        qualityPreference: parseQualityPreference(rawLegacyQuality),
      };
    }

    return {
      preference,
      qualityPreference: "auto",
    };
  } catch {
    return { preference: "auto", qualityPreference: "auto" };
  }
}

function writeMotionPreference(preference: MotionPreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function writeQualityPreference(qualityPreference: QualityPreference): void {
  try {
    window.localStorage.setItem(QUALITY_STORAGE_KEY, qualityPreference);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function readOsReduced(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(REDUCED_QUERY).matches
    );
  } catch {
    return false;
  }
}

export function readIsMobileDevice(): boolean {
  if (import.meta.env.VITE_ASSET_TIER === "mobile") {
    return true;
  }
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(MOBILE_QUERY).matches
    );
  } catch {
    return false;
  }
}

function readDeviceMemoryGb(): number | undefined {
  try {
    if (typeof navigator === "undefined") return undefined;
    const raw = (navigator as Navigator & { deviceMemory?: unknown })
      .deviceMemory;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0
      ? raw
      : undefined;
  } catch {
    return undefined;
  }
}

/** Probe WebGL once without logging console errors in headless or SSR runtimes. */
function probeWebGLSupport(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (typeof window.WebGL2RenderingContext !== "function") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const preferredAttrs: WebGLContextAttributes = {
      failIfMajorPerformanceCaveat: true,
      powerPreference: "default",
    };
    const gl =
      canvas.getContext("webgl2", preferredAttrs) ??
      canvas.getContext("webgl2", { powerPreference: "default" });
    if (!gl) return false;
    // Release the probe context immediately to preserve WebView context limits.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function syncDocumentAttributes(
  mode: MotionMode,
  qualityTier: QualityTier,
  preference: MotionPreference,
): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle(
    "reduce-motion",
    mode === "reduced",
  );
  document.documentElement.dataset.qualityTier = qualityTier;
  if (preference === "full") {
    document.documentElement.dataset.motionOverride = "full";
  } else {
    delete document.documentElement.dataset.motionOverride;
  }
}

function buildSnapshot(
  preference: MotionPreference,
  qualityPreference: QualityPreference,
  osReduced: boolean,
  webglSupported: boolean | null,
  lowPerf: boolean,
  autoStep: number,
): MotionSnapshot {
  const mode = resolveMotionMode({
    preference,
    osReduced,
    webglSupported,
    lowPerf,
  });
  const qualityTier = resolveQualityTier({
    qualityPreference,
    osReduced,
    webglSupported,
    lowPerf,
    motionReduced: preference === "reduced",
    motionOverrideFull: preference === "full",
    isMobile: readIsMobileDevice(),
    deviceMemoryGb: readDeviceMemoryGb(),
    autoStep,
  });
  return {
    preference,
    mode,
    qualityPreference,
    qualityTier,
    autoStep,
    osReduced,
    webglSupported,
    lowPerf,
  };
}

function updateSnapshot(next: MotionSnapshot): void {
  if (
    snapshot.preference === next.preference &&
    snapshot.mode === next.mode &&
    snapshot.qualityPreference === next.qualityPreference &&
    snapshot.qualityTier === next.qualityTier &&
    snapshot.autoStep === next.autoStep &&
    snapshot.osReduced === next.osReduced &&
    snapshot.webglSupported === next.webglSupported &&
    snapshot.lowPerf === next.lowPerf
  ) {
    return;
  }
  snapshot = next;
  syncDocumentAttributes(next.mode, next.qualityTier, next.preference);
  for (const listener of listeners) listener();
}

function ensureInitialized(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  const { preference, qualityPreference } = readStoredPreferences();
  const osReduced = readOsReduced();
  snapshot = buildSnapshot(
    preference,
    qualityPreference,
    osReduced,
    null,
    false,
    0,
  );
  syncDocumentAttributes(
    snapshot.mode,
    snapshot.qualityTier,
    snapshot.preference,
  );

  try {
    if (typeof window.matchMedia === "function") {
      const mql = window.matchMedia(REDUCED_QUERY);
      const onMediaChange = (event: MediaQueryListEvent) => {
        updateSnapshot(
          buildSnapshot(
            snapshot.preference,
            snapshot.qualityPreference,
            event.matches,
            snapshot.webglSupported,
            snapshot.lowPerf,
            snapshot.autoStep,
          ),
        );
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onMediaChange);
      } else if (typeof mql.addListener === "function") {
        mql.addListener(onMediaChange);
      }

      const mobileMql = window.matchMedia(MOBILE_QUERY);
      const onMobileChange = () => {
        updateSnapshot(
          buildSnapshot(
            snapshot.preference,
            snapshot.qualityPreference,
            snapshot.osReduced,
            snapshot.webglSupported,
            snapshot.lowPerf,
            snapshot.autoStep,
          ),
        );
      };
      if (typeof mobileMql.addEventListener === "function") {
        mobileMql.addEventListener("change", onMobileChange);
      } else if (typeof mobileMql.addListener === "function") {
        mobileMql.addListener(onMobileChange);
      }
    }
  } catch {
    // Ignore unsupported matchMedia listeners.
  }

  window.addEventListener("storage", (event) => {
    if (event.key === QUALITY_STORAGE_KEY) {
      const nextQuality = parseQualityPreference(event.newValue);
      updateSnapshot(
        buildSnapshot(
          snapshot.preference,
          nextQuality,
          snapshot.osReduced,
          snapshot.webglSupported,
          false,
          0,
        ),
      );
      return;
    }
    if (event.key === STORAGE_KEY) {
      const nextPref = parseMotionPreference(event.newValue);
      updateSnapshot(
        buildSnapshot(
          nextPref,
          snapshot.qualityPreference,
          snapshot.osReduced,
          snapshot.webglSupported,
          snapshot.lowPerf,
          snapshot.autoStep,
        ),
      );
    }
  });
}

function subscribe(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getMotionSnapshot(): MotionSnapshot {
  ensureInitialized();
  return snapshot;
}

function getServerSnapshot(): MotionSnapshot {
  return SERVER_SNAPSHOT;
}

export function setMotionPreference(preference: MotionPreference): void {
  ensureInitialized();
  writeMotionPreference(preference);
  const resetPerf = preference === "full";
  updateSnapshot(
    buildSnapshot(
      preference,
      snapshot.qualityPreference,
      snapshot.osReduced,
      snapshot.webglSupported,
      resetPerf ? false : snapshot.lowPerf,
      resetPerf ? 0 : snapshot.autoStep,
    ),
  );
}

export function setQualityPreference(
  qualityPreference: QualityPreference,
): void {
  ensureInitialized();
  writeQualityPreference(qualityPreference);
  updateSnapshot(
    buildSnapshot(
      snapshot.preference,
      qualityPreference,
      snapshot.osReduced,
      snapshot.webglSupported,
      false,
      0,
    ),
  );
}

export function markMotionLowPerf(): void {
  ensureInitialized();
  if (snapshot.lowPerf) return;
  updateSnapshot(
    buildSnapshot(
      snapshot.preference,
      snapshot.qualityPreference,
      snapshot.osReduced,
      snapshot.webglSupported,
      true,
      snapshot.autoStep,
    ),
  );
}

export function stepDownQualityTier(): void {
  ensureInitialized();
  if (snapshot.qualityPreference !== "auto") return;
  if (snapshot.qualityTier === "static2d" && snapshot.lowPerf) return;
  const nextStep = Math.min(MAX_AUTO_QUALITY_STEP, snapshot.autoStep + 1);
  const nextLowPerf = snapshot.lowPerf || nextStep >= MAX_AUTO_QUALITY_STEP;
  updateSnapshot(
    buildSnapshot(
      snapshot.preference,
      snapshot.qualityPreference,
      snapshot.osReduced,
      snapshot.webglSupported,
      nextLowPerf,
      nextStep,
    ),
  );
}

export function checkMotionWebGL(): void {
  ensureInitialized();
  if (snapshot.mode !== "full" || snapshot.webglSupported !== null) return;
  updateSnapshot(
    buildSnapshot(
      snapshot.preference,
      snapshot.qualityPreference,
      snapshot.osReduced,
      probeWebGLSupport(),
      snapshot.lowPerf,
      snapshot.autoStep,
    ),
  );
}

export function useMotionPreference(): MotionState {
  const current = useSyncExternalStore(
    subscribe,
    getMotionSnapshot,
    getServerSnapshot,
  );
  return {
    ...current,
    setPreference: setMotionPreference,
    setQualityPreference,
    markLowPerf: markMotionLowPerf,
    stepDownQualityTier,
  };
}
