import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { useExamTimedLock } from "@/hooks/useExamTimedLock";
import {
  checkMotionWebGL,
  readIsMobileDevice,
  useMotionPreference,
} from "@/hooks/useMotionPreference";
import {
  type ResolvedTheme,
  useThemePreference,
} from "@/hooks/useThemePreference";
import { isTauri } from "@tauri-apps/api/core";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ErrorBoundary3D } from "./ErrorBoundary3D";
import { ToriiCorridorFallback } from "./ToriiCorridorFallback";
import {
  ASSETS_3D,
  ASSETS_3D_CACHE_NAME,
  RENDERED_TORII_MODEL_PATHS,
  type StoneTextureTier,
  getStoneTextureTier,
  readRequired3DChunkPaths,
} from "./assetManifest";
import {
  TORII_GATES,
  resolveAtmosphereTarget,
  resolveCorridorTarget,
} from "./corridorMap";
import {
  navigateCorridor,
  setCorridorWebGLActive,
  useCorridorRoute,
} from "./corridorRouteStore";
import type { CorridorRouteTarget, QualityBudget } from "./corridorTypes";
import { resolveQualityBudget } from "./qualityTier";

export interface ToriiCorridorStageProps {
  pathname?: string;
  onNavigateToGate?: (to: string) => void;
}

const PAGE_SELECTOR = 'main [data-ocid$=".page"]';
const PAGE_WAIT_MS = 4_000;
const MOBILE_QUERY = "(max-width: 767px), (pointer: coarse)";

export const ASSETS_3D_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function isCachedResponseFresh(
  response: Response | undefined,
  nowMs = Date.now(),
): boolean {
  if (!response) return false;
  const dateHeader = response.headers?.get?.("date");
  if (dateHeader) {
    const parsed = Date.parse(dateHeader);
    if (Number.isFinite(parsed) && nowMs - parsed > ASSETS_3D_MAX_AGE_MS) {
      return false;
    }
  }
  return true;
}

export function canFetch3DAssetsOfflineSafe(): boolean {
  if (typeof navigator === "undefined") return true;
  if (navigator.onLine !== false) return true;
  return isTauri();
}

export async function hasCached3DAssetsOffline(options: {
  textureTier: StoneTextureTier;
  envKey: "morning" | "night";
}): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.serviceWorker?.controller
  ) {
    return false;
  }
  if (typeof caches === "undefined" || typeof caches.open !== "function") {
    return false;
  }
  const requiredUrls = [
    ...readRequired3DChunkPaths(),
    ...RENDERED_TORII_MODEL_PATHS,
    ...Object.values(ASSETS_3D.textures[options.textureTier]),
    ...Object.values(ASSETS_3D.textures.ground),
    ASSETS_3D.env[options.envKey],
  ];
  try {
    if (
      typeof caches.has === "function" &&
      !(await caches.has(ASSETS_3D_CACHE_NAME))
    ) {
      return false;
    }
    const cache = await caches.open(ASSETS_3D_CACHE_NAME);
    const matches = await Promise.all(
      requiredUrls.map((url) => cache.match(url, { ignoreVary: true })),
    );
    return matches.every((res) => isCachedResponseFresh(res));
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

export function ToriiCorridorStage({
  pathname,
  onNavigateToGate,
}: ToriiCorridorStageProps) {
  const routeState = useCorridorRoute();
  const effectivePathname = pathname ?? routeState.pathname;
  const target = useMemo(
    () =>
      isQuickLookupOverlayWindow()
        ? null
        : resolveCorridorTarget(effectivePathname),
    [effectivePathname],
  );

  const {
    preference,
    mode,
    qualityPreference,
    autoStep,
    osReduced,
    webglSupported,
    lowPerf,
    markLowPerf,
    stepDownQualityTier,
  } = useMotionPreference();
  const { resolved } = useThemePreference();
  const examLocked = useExamTimedLock();

  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileDevice);
  const [fallenBack, setFallenBack] = useState<boolean>(false);
  const [canvasReady, setCanvasReady] = useState<boolean>(false);
  const [loadedAssets, setLoadedAssets] = useState<{
    readonly textureTiers: ReadonlySet<StoneTextureTier>;
    readonly residentEnvKey: "morning" | "night" | null;
  }>(() => ({ textureTiers: new Set(), residentEnvKey: null }));
  const [stageHydrated, setStageHydrated] = useState<boolean>(() =>
    Boolean(import.meta.env.VITEST),
  );
  const [isOnlineOrTauri, setIsOnlineOrTauri] = useState<boolean>(
    canFetch3DAssetsOfflineSafe,
  );
  const [offlineCheckState, setOfflineCheckState] = useState<{
    readonly key: string;
    readonly status: "checking" | "verified" | "missing";
  } | null>(null);
  const [offlineImportFailed, setOfflineImportFailed] =
    useState<boolean>(false);
  const [canvasRetryKey, setCanvasRetryKey] = useState<number>(0);
  const committedCanvasPropsRef = useRef<{
    readonly target: CorridorRouteTarget;
    readonly theme: ResolvedTheme;
    readonly budget: QualityBudget;
    readonly journeyId: number;
    readonly lastNavigationAtMs: number;
  } | null>(null);

  const LazyToriiCorridorCanvas = useMemo(() => {
    void canvasRetryKey;
    return lazy(() => import("./ToriiCorridorCanvas"));
  }, [canvasRetryKey]);

  const isStageActive = target !== null;

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.assetTier =
      (import.meta.env as Record<string, string | undefined>)
        .VITE_ASSET_TIER === "mobile"
        ? "mobile"
        : "desktop";
    if (isStageActive) {
      document.documentElement.dataset.toriiStage = "active";
    } else {
      delete document.documentElement.dataset.toriiStage;
    }
    return () => {
      delete document.documentElement.dataset.toriiStage;
    };
  }, [isStageActive]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia(MOBILE_QUERY);
    setIsMobile(readIsMobileDevice());
    const onChange = () => {
      setIsMobile(readIsMobileDevice());
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => {
        mql.removeEventListener("change", onChange);
      };
    }
    if (typeof mql.addListener === "function") {
      mql.addListener(onChange);
      return () => {
        mql.removeListener(onChange);
      };
    }
  }, []);

  useEffect(() => {
    if (!isStageActive || stageHydrated) return;
    if (typeof window === "undefined") {
      setStageHydrated(true);
      return;
    }
    let cancelled = false;
    let rafId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const markHydrated = () => {
      if (!cancelled) {
        setStageHydrated(true);
      }
    };

    // Building the scene blocks a slow phone for seconds, so let the page show first.
    const deadline = Date.now() + PAGE_WAIT_MS;
    const scheduleAfterPaint = () => {
      if (cancelled) return;
      const ready =
        document.querySelector(PAGE_SELECTOR) !== null ||
        Date.now() >= deadline;
      timerId = setTimeout(ready ? markHydrated : scheduleAfterPaint, 120);
    };

    if (typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(scheduleAfterPaint);
    } else {
      scheduleAfterPaint();
    }

    return () => {
      cancelled = true;
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [isStageActive, stageHydrated]);

  const budget = useMemo(
    () =>
      resolveQualityBudget(
        qualityPreference,
        {
          isMobile,
          osReduced,
          webglSupported,
          deviceMemoryGb: readDeviceMemoryGb(),
          motionReduced: preference === "reduced",
          motionOverrideFull: preference === "full",
          lowPerf,
        },
        autoStep,
      ),
    [
      qualityPreference,
      isMobile,
      osReduced,
      webglSupported,
      preference,
      lowPerf,
      autoStep,
    ],
  );

  const effectiveTextureTier = getStoneTextureTier(
    budget.textureTier === "stone-1k",
  );
  const activeEnvKey: "morning" | "night" =
    target && resolveAtmosphereTarget(target.gateIndex, resolved) === 1
      ? "night"
      : "morning";
  const currentAssetKey = `${effectiveTextureTier}:${activeEnvKey}`;
  const hasLoadedCurrentAssets =
    loadedAssets.textureTiers.has(effectiveTextureTier) &&
    loadedAssets.residentEnvKey === activeEnvKey;
  const hasAnyResidentAssets =
    loadedAssets.residentEnvKey !== null && loadedAssets.textureTiers.size > 0;
  const isOfflineVerifiedForCurrent =
    offlineCheckState?.key === currentAssetKey &&
    offlineCheckState.status === "verified";
  const isOfflineMissingForCurrent =
    offlineCheckState?.key === currentAssetKey &&
    offlineCheckState.status === "missing";
  const canLoad3DNetwork = isOnlineOrTauri || isOfflineVerifiedForCurrent;
  const canUseCurrentTarget = hasLoadedCurrentAssets || canLoad3DNetwork;
  const isVerifyingOfflineTransition =
    !canUseCurrentTarget &&
    !isOnlineOrTauri &&
    hasAnyResidentAssets &&
    !isOfflineMissingForCurrent &&
    committedCanvasPropsRef.current !== null;

  useEffect(() => {
    let cancelled = false;
    let checkSeq = 0;
    const syncNetworkState = () => {
      const currentSeq = ++checkSeq;
      if (canFetch3DAssetsOfflineSafe()) {
        setIsOnlineOrTauri(true);
        setOfflineCheckState(null);
        setOfflineImportFailed((prev) => {
          if (prev) {
            setCanvasRetryKey((k) => k + 1);
          }
          return false;
        });
        return;
      }
      setIsOnlineOrTauri(false);
      setOfflineCheckState({ key: currentAssetKey, status: "checking" });
      void hasCached3DAssetsOffline({
        textureTier: effectiveTextureTier,
        envKey: activeEnvKey,
      }).then((cached) => {
        if (!cancelled && currentSeq === checkSeq) {
          setOfflineCheckState({
            key: currentAssetKey,
            status: cached ? "verified" : "missing",
          });
        }
      });
    };

    const handleOnline = () => {
      // Match ToriiCorridorScene's "online" inactive-tier eviction so a later offline
      // switch to the evicted tier still verifies cache freshness.
      setLoadedAssets((prev) => {
        if (prev.textureTiers.size === 0) return prev;
        const retained = new Set<StoneTextureTier>();
        if (prev.textureTiers.has(effectiveTextureTier)) {
          retained.add(effectiveTextureTier);
        }
        if (retained.size === prev.textureTiers.size) return prev;
        return { ...prev, textureTiers: retained };
      });
      syncNetworkState();
    };

    syncNetworkState();

    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return () => {
        cancelled = true;
      };
    }

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", syncNetworkState);
    return () => {
      cancelled = true;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", syncNetworkState);
    };
  }, [effectiveTextureTier, activeEnvKey, currentAssetKey]);

  useEffect(() => {
    if (
      !isStageActive ||
      !stageHydrated ||
      !budget.allowWebGL ||
      (!hasLoadedCurrentAssets && !canLoad3DNetwork)
    ) {
      return;
    }
    if (mode === "full") {
      checkMotionWebGL();
    }
  }, [
    isStageActive,
    stageHydrated,
    budget.allowWebGL,
    hasLoadedCurrentAssets,
    canLoad3DNetwork,
    mode,
  ]);

  useEffect(() => {
    void qualityPreference;
    if (!lowPerf && budget.allowWebGL) {
      setFallenBack(false);
    }
  }, [lowPerf, qualityPreference, budget.allowWebGL]);

  const shouldRender3D =
    isStageActive &&
    stageHydrated &&
    (canUseCurrentTarget || isVerifyingOfflineTransition) &&
    mode === "full" &&
    budget.allowWebGL &&
    webglSupported === true &&
    !fallenBack &&
    !offlineImportFailed;

  if (shouldRender3D && target !== null && canUseCurrentTarget) {
    committedCanvasPropsRef.current = {
      target,
      theme: resolved,
      budget,
      journeyId: routeState.journeyId,
      lastNavigationAtMs: routeState.lastNavigationAtMs,
    };
  }
  const canvasProps =
    shouldRender3D &&
    isVerifyingOfflineTransition &&
    committedCanvasPropsRef.current
      ? committedCanvasPropsRef.current
      : target !== null
        ? {
            target,
            theme: resolved,
            budget,
            journeyId: routeState.journeyId,
            lastNavigationAtMs: routeState.lastNavigationAtMs,
          }
        : null;

  const reducedMotionActive = mode === "reduced";

  useEffect(() => {
    const active =
      shouldRender3D && canvasReady && !reducedMotionActive && !examLocked;
    setCorridorWebGLActive(active);
    return () => {
      setCorridorWebGLActive(false);
    };
  }, [shouldRender3D, canvasReady, reducedMotionActive, examLocked]);

  useEffect(() => {
    if (!shouldRender3D) {
      committedCanvasPropsRef.current = null;
      setCanvasReady(false);
      setLoadedAssets((prev) =>
        prev.textureTiers.size === 0 && prev.residentEnvKey === null
          ? prev
          : { textureTiers: new Set(), residentEnvKey: null },
      );
    }
  }, [shouldRender3D]);

  const handleCanvasReady = useCallback(() => {
    setCanvasReady(true);
  }, []);

  const handleAssetLoaded = useCallback((assetKey: string) => {
    const [tier, env] = assetKey.split(":");
    if (
      (tier !== "stone-1k" && tier !== "stone-2k") ||
      (env !== "morning" && env !== "night")
    ) {
      return;
    }
    setLoadedAssets((prev) => {
      if (prev.textureTiers.has(tier) && prev.residentEnvKey === env) {
        return prev;
      }
      const nextTiers = new Set(prev.textureTiers);
      nextTiers.add(tier);
      return { textureTiers: nextTiers, residentEnvKey: env };
    });
  }, []);

  const handleContextLost = useCallback(() => {
    setFallenBack(true);
    setCanvasReady(false);
    setLoadedAssets((prev) =>
      prev.textureTiers.size === 0 && prev.residentEnvKey === null
        ? prev
        : { textureTiers: new Set(), residentEnvKey: null },
    );
    markLowPerf();
  }, [markLowPerf]);

  const handleCanvasBoundaryError = useCallback(() => {
    if (!canFetch3DAssetsOfflineSafe()) {
      committedCanvasPropsRef.current = null;
      setOfflineImportFailed(true);
      setOfflineCheckState(null);
      setCanvasReady(false);
      setLoadedAssets((prev) =>
        prev.textureTiers.size === 0 && prev.residentEnvKey === null
          ? prev
          : { textureTiers: new Set(), residentEnvKey: null },
      );
      return;
    }
    handleContextLost();
  }, [handleContextLost]);

  const handleGateClick = useCallback(
    (gateIndex: number) => {
      const path = TORII_GATES[gateIndex]?.path ?? "/tu-vung";
      if (onNavigateToGate) {
        onNavigateToGate(path);
      } else {
        navigateCorridor(path);
      }
    },
    [onNavigateToGate],
  );

  if (!target) {
    return null;
  }

  const isNight = resolved === "dark" || target.gate.isNightInLightMode;

  return (
    <div
      className="torii-stage-root pointer-events-none fixed inset-0 z-0 overflow-hidden print:hidden"
      aria-hidden="true"
      data-ocid="torii.stage"
      data-gate-index={target.gateIndex}
      data-gate-id={target.gate.id}
      data-passing-gate-index={routeState.passingGateIndex}
      data-travel-phase={routeState.travelPhase}
      data-quality-tier={budget.tier}
      data-stone-tier={effectiveTextureTier}
      data-scene-atmosphere={isNight ? "night" : "morning"}
    >
      {shouldRender3D && canvasProps && (
        <div className="absolute inset-0 z-0">
          <ErrorBoundary3D fallback={null} onError={handleCanvasBoundaryError}>
            <Suspense fallback={null}>
              <LazyToriiCorridorCanvas
                target={canvasProps.target}
                theme={canvasProps.theme}
                budget={canvasProps.budget}
                examLocked={examLocked}
                reducedMotion={reducedMotionActive}
                qualityPreference={qualityPreference}
                journeyId={canvasProps.journeyId}
                lastNavigationAtMs={canvasProps.lastNavigationAtMs}
                onReady={handleCanvasReady}
                onAssetLoaded={handleAssetLoaded}
                onGateClick={handleGateClick}
                onStepDownQuality={stepDownQualityTier}
                onContextLost={handleContextLost}
                onAssetError={handleCanvasBoundaryError}
              />
            </Suspense>
          </ErrorBoundary3D>
        </div>
      )}
      <div
        className={
          shouldRender3D && canvasReady
            ? reducedMotionActive
              ? "pointer-events-none absolute inset-0 z-10 opacity-0"
              : "pointer-events-none absolute inset-0 z-10 opacity-0 transition-opacity duration-500"
            : "pointer-events-none absolute inset-0 z-10 opacity-100"
        }
      >
        <ToriiCorridorFallback
          theme={resolved}
          gateIndex={target.gateIndex}
          mode={budget.tier === "eco" ? "eco" : "static2d"}
          className="h-full w-full"
        />
      </div>
    </div>
  );
}
