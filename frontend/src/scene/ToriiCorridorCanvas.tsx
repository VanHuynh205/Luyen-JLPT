import type { ResolvedTheme } from "@/hooks/useThemePreference";
import { PerformanceMonitor } from "@react-three/drei";
import {
  events,
  type Catalogue,
  type ReconcilerRoot,
  type RootState,
  createRoot,
  extend,
  unmountComponentAtNode,
} from "@react-three/fiber";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { ErrorBoundary3D } from "./ErrorBoundary3D";
import {
  SPRING_DAYLIGHT_LIGHTING,
  resolveAtmosphereTarget,
} from "./ToriiAtmosphere";
import {
  ToriiCorridorScene,
  clearStoneTextureCache,
  markToriiLoaderCacheDirty,
  preloadToriiTextures,
  recoverToriiLoaderCachesIfNeeded,
} from "./ToriiCorridorScene";
import { type StoneTextureTier, getStoneTextureTier } from "./assetManifest";
import type {
  CorridorRouteTarget,
  QualityBudget,
  QualityPreference,
} from "./corridorTypes";
import { TORII_SCENE_PALETTE } from "./tokens";
import {
  ScenePerfMonitor,
  ToriiTelemetryRecorder,
  clearToriiTelemetry,
} from "./toriiTelemetry";

extend(THREE as unknown as Catalogue);

// Bound fragment work on software WebGL. CSS sizing, HTML text, camera,
// geometry, travel timing and the hardware renderer's DPR stay unchanged.
export function corridorDpr(
  context: WebGLRenderingContext | WebGL2RenderingContext,
  pixels: number,
  requested: QualityBudget["dpr"],
) {
  const info = context.getExtension?.("WEBGL_debug_renderer_info");
  const name = info && context.getParameter(info.UNMASKED_RENDERER_WEBGL);
  return name &&
    /swiftshader|llvmpipe|softpipe|microsoft basic render driver/i.test(name)
    ? // Always below 1, which is how the scene knows a software renderer.
      Math.min(0.99, Math.sqrt((384 * 240) / pixels))
    : requested;
}

export interface ToriiCorridorCanvasProps {
  target: CorridorRouteTarget;
  theme: ResolvedTheme;
  budget: QualityBudget;
  examLocked: boolean;
  reducedMotion: boolean;
  qualityPreference: QualityPreference;
  journeyId?: number;
  lastNavigationAtMs?: number;
  onReady: () => void;
  onAssetLoaded?: (assetKey: string) => void;
  onGateClick?: (gateIndex: number) => void;
  onStepDownQuality: () => void;
  onContextLost: () => void;
  onAssetError?: () => void;
}

interface CanvasSize {
  width: number;
  height: number;
  top: number;
  left: number;
}

const PERF_WINDOW_SPLIT_BOUNDS = (): [number, number] => [26, 26];
const CAMERA_CONFIG = {
  position: [0, 1.6, 8.4] as [number, number, number],
  fov: 52,
  near: 0.1,
  far: 300,
};

export function ToriiCorridorCanvas({
  target,
  theme,
  budget,
  examLocked,
  reducedMotion,
  qualityPreference,
  journeyId = 0,
  lastNavigationAtMs = 0,
  onReady,
  onAssetLoaded,
  onGateClick,
  onStepDownQuality,
  onContextLost,
  onAssetError,
}: ToriiCorridorCanvasProps) {
  const mountedAtMsRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : Date.now(),
  );
  const activeRenderingRef = useRef<boolean>(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mountedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fadeOverlayRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const rootRef = useRef<ReconcilerRoot<HTMLCanvasElement> | null>(null);
  const configuredRef = useRef<boolean>(false);
  const initFailedRef = useRef<boolean>(false);
  const unmountedRef = useRef<boolean>(false);
  const readyReportedRef = useRef<boolean>(false);
  const contextLostCleanupRef = useRef<(() => void) | null>(null);
  const onContextLostRef = useRef(onContextLost);
  onContextLostRef.current = onContextLost;

  const [size, setSize] = useState<CanvasSize>({
    width: 0,
    height: 0,
    top: 0,
    left: 0,
  });
  const [documentHidden, setDocumentHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const perfMonitorRef = useRef(new ScenePerfMonitor());
  const maxDpr = budget.dpr[1];
  const effectiveTextureTier = getStoneTextureTier(
    budget.textureTier === "stone-1k",
  );
  const effectiveTextureTierRef =
    useRef<StoneTextureTier>(effectiveTextureTier);
  effectiveTextureTierRef.current = effectiveTextureTier;
  const pendingTextureTierRef = useRef<StoneTextureTier | null>(
    effectiveTextureTier,
  );
  const prevEffectiveTextureTierRef =
    useRef<StoneTextureTier>(effectiveTextureTier);
  if (prevEffectiveTextureTierRef.current !== effectiveTextureTier) {
    prevEffectiveTextureTierRef.current = effectiveTextureTier;
    pendingTextureTierRef.current = effectiveTextureTier;
  }
  const qualityConfigKey = `${qualityPreference}:${budget.tier}:${budget.petals}:${budget.dynamicShadows}:${budget.secondaryShadows}:${effectiveTextureTier}:${maxDpr}`;
  const prevQualityConfigKeyRef = useRef(qualityConfigKey);
  if (prevQualityConfigKeyRef.current !== qualityConfigKey) {
    prevQualityConfigKeyRef.current = qualityConfigKey;
    perfMonitorRef.current.reset();
  }

  const telemetryRecorder = useMemo(() => new ToriiTelemetryRecorder(), []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => {
      setDocumentHidden(document.hidden);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  const handleActiveRenderingChange = useCallback((active: boolean) => {
    // Active-window gating uses activeRenderingRef directly without re-rendering Canvas.
    if (!active) perfMonitorRef.current.sleep();
  }, []);

  const handleCameraMoving = useCallback((moving: boolean) => {
    perfMonitorRef.current.setMoving(moving);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setSize((prev) =>
        prev.width === rect.width &&
        prev.height === rect.height &&
        prev.top === rect.top &&
        prev.left === rect.left
          ? prev
          : {
              width: rect.width,
              height: rect.height,
              top: rect.top,
              left: rect.left,
            },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (!readyReportedRef.current) {
        markToriiLoaderCacheDirty();
      } else if (pendingTextureTierRef.current !== null) {
        clearStoneTextureCache([pendingTextureTierRef.current]);
      }
      const canvas = mountedCanvasRef.current ?? canvasRef.current;
      if (rootRef.current && canvas) {
        try {
          unmountComponentAtNode(canvas);
        } catch {
          // ignore cleanup error
        }
      }
      mountedCanvasRef.current = null;
      rootRef.current = null;
      configuredRef.current = false;
      rendererRef.current = null;
      contextLostCleanupRef.current?.();
      contextLostCleanupRef.current = null;
      clearToriiTelemetry();
    };
  }, []);

  const handleCreated = useCallback(
    ({ gl, scene, camera }: RootState) => {
      gl.toneMapping = THREE.ACESFilmicToneMapping;
      gl.toneMappingExposure = SPRING_DAYLIGHT_LIGHTING.toneMappingExposure;
      // All shadow casters are static: bake the shadow map when the sun frustum steps
      // along the walk or the budget changes instead of every petal frame.
      gl.shadowMap.autoUpdate = false;
      gl.shadowMap.needsUpdate = true;
      if (gl.extensions.has("KHR_parallel_shader_compile")) {
        void gl.compileAsync?.(scene, camera).catch(() => {});
      }

      contextLostCleanupRef.current?.();
      const domElement = gl.domElement;
      const bootMs =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) -
        mountedAtMsRef.current;
      telemetryRecorder.recordBootTiming({ webglBootMs: Math.max(0, bootMs) });
      const handleContextLost = (event: Event) => {
        event.preventDefault();
        onContextLostRef.current();
      };
      domElement.addEventListener("webglcontextlost", handleContextLost, false);
      contextLostCleanupRef.current = () => {
        domElement.removeEventListener(
          "webglcontextlost",
          handleContextLost,
          false,
        );
      };
    },
    [telemetryRecorder],
  );

  const handlePerfWindow = useCallback(
    (api: { fps: number; frames?: number[] }) => {
      if (
        qualityPreference !== "auto" ||
        !activeRenderingRef.current ||
        examLocked ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      const walking = telemetryRecorder.getSnapshot().travelPhase !== "idle";
      if (perfMonitorRef.current.record(api, walking, budget.petals))
        onStepDownQuality();
    },
    [
      qualityPreference,
      examLocked,
      onStepDownQuality,
      telemetryRecorder,
      budget.petals,
    ],
  );

  const handleTransitionFade = useCallback((opacity: number) => {
    const el = fadeOverlayRef.current;
    if (!el) return;
    const clamped = Math.min(1, Math.max(0, opacity));
    el.style.opacity = String(clamped);
  }, []);

  const handleSceneReady = useCallback(() => {
    readyReportedRef.current = true;
    const readyMs =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) -
      mountedAtMsRef.current;
    telemetryRecorder.recordBootTiming({
      firstAssetReadyMs: Math.max(0, readyMs),
    });
    onReady();
  }, [onReady, telemetryRecorder]);

  const handleStoneTierLoaded = useCallback((tier: StoneTextureTier) => {
    if (pendingTextureTierRef.current === tier) {
      pendingTextureTierRef.current = null;
    }
  }, []);

  const handleInnerBoundaryError = useCallback(() => {
    if (!readyReportedRef.current) {
      markToriiLoaderCacheDirty();
    } else {
      const failedTier =
        pendingTextureTierRef.current ?? effectiveTextureTierRef.current;
      pendingTextureTierRef.current = null;
      clearStoneTextureCache([failedTier]);
    }
    (onAssetError ?? onContextLost)();
  }, [onAssetError, onContextLost]);

  const isNight = resolveAtmosphereTarget(target.gateIndex, theme) === 1;
  const isNightRef = useRef(isNight);
  isNightRef.current = isNight;
  const monitorEnabled =
    qualityPreference === "auto" && !examLocked && !documentHidden;

  const sceneJsx = useMemo(
    () => (
      <>
        {monitorEnabled && (
          <PerformanceMonitor
            key={qualityConfigKey}
            iterations={1}
            ms={250}
            bounds={PERF_WINDOW_SPLIT_BOUNDS}
            flipflops={Number.POSITIVE_INFINITY}
            onIncline={handlePerfWindow}
            onDecline={handlePerfWindow}
          />
        )}
        <ErrorBoundary3D fallback={null} onError={handleInnerBoundaryError}>
          <Suspense fallback={null}>
            <ToriiCorridorScene
              target={target}
              theme={theme}
              budget={budget}
              examLocked={examLocked}
              reducedMotion={reducedMotion}
              journeyId={journeyId}
              lastNavigationAtMs={lastNavigationAtMs}
              telemetryRecorder={telemetryRecorder}
              activeRenderingRef={activeRenderingRef}
              onActiveRenderingChange={handleActiveRenderingChange}
              onCameraMoving={handleCameraMoving}
              onReady={handleSceneReady}
              onStoneTierLoaded={handleStoneTierLoaded}
              onAssetLoaded={onAssetLoaded}
              onGateClick={onGateClick}
              onTransitionFade={handleTransitionFade}
            />
          </Suspense>
        </ErrorBoundary3D>
      </>
    ),
    [
      monitorEnabled,
      qualityConfigKey,
      handlePerfWindow,
      handleInnerBoundaryError,
      target,
      theme,
      budget,
      examLocked,
      reducedMotion,
      journeyId,
      lastNavigationAtMs,
      telemetryRecorder,
      handleActiveRenderingChange,
      handleCameraMoving,
      handleSceneReady,
      handleStoneTierLoaded,
      onAssetLoaded,
      onGateClick,
      handleTransitionFade,
    ],
  );

  const latestSceneJsxRef = useRef(sceneJsx);
  latestSceneJsxRef.current = sceneJsx;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (
      size.width <= 0 ||
      size.height <= 0 ||
      !canvas ||
      initFailedRef.current
    ) {
      return;
    }

    if (!rendererRef.current) {
      let renderer: THREE.WebGLRenderer;
      try {
        const context = canvas.getContext("webgl2", {
          antialias: true,
          alpha: false,
          powerPreference: "high-performance",
        });
        if (!context) {
          initFailedRef.current = true;
          onContextLostRef.current();
          return;
        }
        renderer = new THREE.WebGLRenderer({
          canvas,
          context,
          antialias: true,
          alpha: false,
          powerPreference: "high-performance",
        });
      } catch {
        initFailedRef.current = true;
        onContextLostRef.current();
        return;
      }
      rendererRef.current = renderer;
      mountedCanvasRef.current = canvas;
      recoverToriiLoaderCachesIfNeeded();
      preloadToriiTextures(
        effectiveTextureTierRef.current,
        isNightRef.current ? "night" : "morning",
      );
      rootRef.current = createRoot(canvas);
    }

    const root = rootRef.current;
    const renderer = rendererRef.current;
    if (!root || !renderer) return;

    let cancelled = false;
    void (async () => {
      try {
        await root.configure({
          gl: renderer,
          events,
          shadows: "percentage",
          frameloop: "demand",
          dpr: corridorDpr(
            renderer.getContext(),
            size.width * size.height,
            budget.dpr,
          ),
          camera: CAMERA_CONFIG,
          size,
          onCreated: (state) => {
            state.events.connect?.(containerRef.current ?? canvas);
            handleCreated(state);
          },
        });
        if (cancelled || unmountedRef.current || rootRef.current !== root) {
          return;
        }
        configuredRef.current = true;
        root.render(latestSceneJsxRef.current);
      } catch {
        if (unmountedRef.current) return;
        try {
          unmountComponentAtNode(canvas);
        } catch {
          // ignore cleanup error
        }
        rendererRef.current?.dispose();
        mountedCanvasRef.current = null;
        rootRef.current = null;
        configuredRef.current = false;
        rendererRef.current = null;
        initFailedRef.current = true;
        onContextLostRef.current();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [size, budget.dpr, handleCreated]);

  // Synchronous R3F tree updates without re-running async root.configure() on route clicks.
  useEffect(() => {
    if (!configuredRef.current || unmountedRef.current || !rootRef.current) {
      return;
    }
    rootRef.current.render(sceneJsx);
  }, [sceneJsx]);

  return (
    <div
      ref={containerRef}
      data-ocid="torii.canvas"
      className="relative h-full w-full"
    >
      <canvas
        ref={canvasRef}
        style={{ display: "block", width: "100%", height: "100%" }}
      />
      <div
        ref={fadeOverlayRef}
        data-ocid="torii.transition_fade"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: 0,
          backgroundColor: isNight
            ? TORII_SCENE_PALETTE.night.fogTint
            : TORII_SCENE_PALETTE.morning.fogTint,
        }}
      />
    </div>
  );
}

export default ToriiCorridorCanvas;
