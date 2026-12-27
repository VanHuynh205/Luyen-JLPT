import type { ResolvedTheme } from "@/hooks/useThemePreference";
import { useGLTF, useTexture } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import {
  type MutableRefObject,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { ConvexHull } from "three/examples/jsm/math/ConvexHull.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SakuraPetals, TORII_PETALS_PAUSE_EVENT } from "./SakuraPetals";
import {
  EXAM_GATE_INDEX,
  ToriiAtmosphere,
  preloadEnvironment,
  resolveAtmosphereTarget,
} from "./ToriiAtmosphere";
import {
  ASSETS_3D,
  RENDERED_TORII_MODEL_PATHS,
  type StoneTextureTier,
  getStoneTextureTier,
} from "./assetManifest";
import {
  CorridorWalker,
  DESKTOP_EYE_Y,
  DESKTOP_FOV,
  DESKTOP_LOOK_AHEAD_M,
  DESKTOP_LOOK_Y,
  ENTRANCE_OFFSET_Z,
  HOME_LEAN_M,
  computeRestingPose,
  createViewportProfile,
  planCameraTransition,
  scrollApproach,
} from "./cameraRig";
import { TORII_GATES } from "./corridorMap";
import {
  getCorridorRouteSnapshot,
  syncCorridorJourneyProgress,
} from "./corridorRouteStore";
import type {
  CorridorRouteTarget,
  QualityBudget,
  ViewportProfile,
} from "./corridorTypes";
import {
  ENVIRONMENT_CONTACT_SHADOWS,
  SAKURA_TERRAIN_Y,
  WOODLAND_PLACEMENTS,
} from "./environmentLayout";
import {
  configureHaidenBatch,
  courtFront,
  courtGLSL,
  frontColumnZ,
  haidenUvOffset,
  measureShrine,
  shrineCherry,
  shrineWoodland,
} from "./shrineHaiden";
import {
  type Steps,
  type StepsResult,
  WALKWAY_WIDTH,
  finishSteps,
  gardenMaskBounds,
  gardenMaskSteps,
  scatterGardenSteps,
  walkwayEnd,
} from "./springGarden";
import {
  buildGardenBatch,
  gardenLookupGLSL,
  gardenPaletteGLSL,
  gardenVertexGLSL,
} from "./springGardenBatch";
import {
  PAVING_REPEAT,
  type SurfaceKind,
  stylizeSurface,
} from "./stylizedSurface";
import { TORII_SCENE_PALETTE } from "./tokens";
import type {
  RecordFrameInput,
  ToriiTelemetryRecorder,
} from "./toriiTelemetry";
import {
  createContactShadowTexture,
  createHengakuAtlasTexture,
  disposeToriiTextures,
  getHengakuTileUv,
} from "./toriiTextures";

import { paintSprays, swapSprays } from "./foliageSprays";
import { startBuild, warmUpScene } from "./sceneWarmup";
import {
  type SpringSettings,
  type SpringUniforms,
  advanceWind,
  createSpringUniforms,
  springDefaults,
  springWindGLSL,
  useSpringGardenControls,
} from "./springWind";
import { createViewStep } from "./viewStep";

const SpringPostProcessing = lazy(() => import("./SpringPostProcessing"));

export function resolvePetalMode(
  target: CorridorRouteTarget,
  requested: SpringSettings["petalStudyMode"],
  paused: boolean,
) {
  if (paused || target.gateIndex === EXAM_GATE_INDEX || requested === "exam")
    return "off";
  if (requested !== "auto") return requested;
  return target.pathname === "/" ? "home" : "study";
}

export function applyBotanicalRoughness(
  mat: THREE.Material,
  fallbackRoughness: number,
): void {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  if (mat.roughnessMap) {
    // Preserve calibrated bark/twig vs petal/leaf roughness maps (glTF roughnessFactor = 1.0).
    mat.roughness = 1.0;
    mat.roughnessMap.colorSpace = THREE.NoColorSpace;
  } else {
    mat.roughness = fallbackRoughness;
  }
  mat.metalness = 0;
}

export interface KeepRenderingParams {
  cameraMoving: boolean;
  atmosphereBlending: boolean;
  petalsActive: boolean;
  windActive?: boolean;
  examLocked: boolean;
  documentHidden: boolean;
}

export function shouldKeepRendering({
  cameraMoving,
  atmosphereBlending,
  petalsActive,
  windActive = false,
  examLocked,
  documentHidden,
}: KeepRenderingParams): boolean {
  if (documentHidden || examLocked) {
    return false;
  }
  return cameraMoving || atmosphereBlending || petalsActive || windActive;
}

// Sub-native DPR is reserved for software WebGL. If even this resolution
// cannot sustain 8 fps, let decorative animation sleep until the next walk.
export function slowIdleFrames(
  previous: number,
  dpr: number,
  delta: number,
  inTransit: boolean,
) {
  // After sleep only an external invalidation can wake us. The time spent
  // asleep says nothing about renderer speed, so start a new measurement.
  return inTransit || dpr >= 1 || delta < 0.125 || previous >= 3
    ? 0
    : previous + 1;
}

const STUDY_SETTLE_SEC = 2;
const AMBIENT_FRAME_MS = 27;

/** Wait before the next frame of wind and petals, or null to let the scene sleep. */
export function ambientFrameDelay(home: boolean, stillSec: number) {
  return home || stillSec < STUDY_SETTLE_SEC ? AMBIENT_FRAME_MS : null;
}

export interface CameraTweenHandle {
  kill: () => void;
}

export interface CancelCameraTweenParams {
  tweenRef: MutableRefObject<CameraTweenHandle | null>;
  cameraMovingRef: MutableRefObject<boolean>;
  liveZRef: MutableRefObject<number | null>;
  currentCameraZ: number;
  onTransitionFade?: (opacity: number) => void;
}

export function cancelActiveCameraTween({
  tweenRef,
  cameraMovingRef,
  liveZRef,
  currentCameraZ,
  onTransitionFade,
}: CancelCameraTweenParams): boolean {
  const hadActiveTween = tweenRef.current !== null || cameraMovingRef.current;
  if (tweenRef.current) {
    tweenRef.current.kill();
    tweenRef.current = null;
  }
  cameraMovingRef.current = false;
  liveZRef.current = currentCameraZ;
  onTransitionFade?.(0);
  return hadActiveTween;
}

export interface GlbBucketCounts {
  readonly toriiGate: number | MergedGltfBuckets;
  readonly stoneLantern: number | MergedGltfBuckets;
  readonly sakuraTree: number | MergedGltfBuckets;
  readonly sakuraTreeB?: number | MergedGltfBuckets;
  readonly sakuraTreeFar?: number | MergedGltfBuckets;
  readonly shrineFence: number | MergedGltfBuckets;
  readonly shrineLandscape?: number | MergedGltfBuckets;
}

export function estimateMaterialDrawPasses(
  material: Pick<THREE.Material, "transparent" | "side" | "forceSinglePass">,
): number {
  if (
    material.transparent &&
    material.side === THREE.DoubleSide &&
    !material.forceSinglePass
  ) {
    return 2;
  }
  return 1;
}

export function estimateBucketDrawCalls(buckets: MergedGltfBuckets): number {
  let calls = 0;
  if (buckets.opaque) {
    calls += estimateMaterialDrawPasses(buckets.opaque.material);
  }
  if (buckets.emissive) {
    calls += estimateMaterialDrawPasses(buckets.emissive.material);
  }
  if (buckets.bakedShadow) {
    calls += estimateMaterialDrawPasses(buckets.bakedShadow.material);
  }
  return calls;
}

function resolveBucketDrawCalls(entry: number | MergedGltfBuckets): number {
  return typeof entry === "number" ? entry : estimateBucketDrawCalls(entry);
}

export function computeShojiEmissiveIntensity(lanternGlow: number): number {
  const clamped = Math.min(1, Math.max(0, lanternGlow));
  return clamped * 3.5;
}

export function estimateSceneDrawCalls(
  budget: QualityBudget,
  glbBucketCounts: GlbBucketCounts,
): number {
  if (!budget.allowWebGL) {
    return 0;
  }

  let calls = 1; // ToriiAtmosphere sky dome

  if (budget.stonePath) {
    calls += 2; // stone path and shared rock/Haiden pass
    calls +=
      glbBucketCounts.shrineLandscape !== undefined
        ? resolveBucketDrawCalls(glbBucketCounts.shrineLandscape)
        : 1; // sculpted shrine landscape embankments/shrubs/woodland (replaces flat ground skirt)
  }

  if (budget.contactShadows && budget.nearGate) {
    calls += 1; // UnifiedContactShadows (all Torii pillars + lanterns + sakura roots in 1 draw)
  }

  if (budget.nearGate) {
    calls += resolveBucketDrawCalls(glbBucketCounts.toriiGate); // all 10 Torii gates (1 merged instanced batch)
    calls += 1; // merged HengakuPlaques (all 10 gates front + back)
    calls += resolveBucketDrawCalls(glbBucketCounts.stoneLantern); // all 22 stone lanterns (opaque granite + emissive shoji)
    calls += 1; // Packed spring groundcover, including night. Glow shares the contact pass.
    calls += resolveBucketDrawCalls(glbBucketCounts.shrineFence); // all 24 shrine fences (1 merged instanced batch)
    // One indexed pass per atlas. Desktop adds four blossom, three
    // broadleaf and two cedar shoot batches shared across all variants.
    calls += 2;
    if (budget.tier === "high" && budget.textureTier === "stone-2k") calls += 9;
  }

  if (budget.petals && budget.petalCount > 0) {
    calls += 1; // SakuraPetals instanced mesh
  }

  if (budget.dynamicShadows && budget.nearGate) {
    // Directional shadow-map casters: gates only when secondaryShadows is false (1),
    // gates, lanterns and both near blossom batches when secondaryShadows is true.
    calls += budget.secondaryShadows ? 4 : 1;
  }

  return calls;
}

export { RENDERED_TORII_MODEL_PATHS };

export function preloadToriiModels(): void {
  for (const modelPath of RENDERED_TORII_MODEL_PATHS) {
    useGLTF.preload(modelPath, false, false);
  }
}

/** Suspense would otherwise request these only after every model has arrived. */
export function preloadToriiTextures(
  tier: StoneTextureTier,
  envKey: "morning" | "night",
): void {
  // The cache is keyed on the whole list, as in the matching useTexture calls.
  useTexture.preload(getStoneTexturePaths(tier));
  useTexture.preload([...ASSETS_3D.textures.ground]);
  preloadEnvironment(envKey);
}

export function resolveEffectiveStoneTextureTier(
  textureTier: QualityBudget["textureTier"],
): StoneTextureTier {
  return getStoneTextureTier(textureTier === "stone-1k");
}

export function getStoneTexturePaths(tier: StoneTextureTier): [string] {
  return [ASSETS_3D.textures[tier].diffuse];
}

export function clearStoneTextureCache(
  tiers: readonly StoneTextureTier[] = ["stone-1k", "stone-2k"],
): void {
  for (const tier of tiers) {
    try {
      useTexture.clear(getStoneTexturePaths(tier));
    } catch {
      // Ignore if useTexture.clear is unavailable or unmocked in unit tests.
    }
  }
}

export function clearToriiModelCache(): void {
  for (const modelPath of RENDERED_TORII_MODEL_PATHS) {
    try {
      useGLTF.clear(modelPath);
    } catch {
      // Ignore if useGLTF.clear is unavailable or unmocked in unit tests.
    }
  }
}

export function clearToriiLoaderCaches(): void {
  clearStoneTextureCache();
  useTexture.clear([...ASSETS_3D.textures.ground]);
  clearToriiModelCache();
}

let loaderCacheDirty =
  typeof navigator !== "undefined" && navigator.onLine === false;
let sceneAssetsReady = false;

export function markToriiSceneAssetsReady(): void {
  sceneAssetsReady = true;
  loaderCacheDirty = false;
}

export function markToriiLoaderCacheDirty(): void {
  loaderCacheDirty = true;
  sceneAssetsReady = false;
}

export function handleWindowOfflineForLoaders(): void {
  if (!sceneAssetsReady) {
    markToriiLoaderCacheDirty();
  }
}

export function recoverToriiLoaderCachesIfNeeded(): boolean {
  if (!loaderCacheDirty) {
    return false;
  }
  loaderCacheDirty = false;
  sceneAssetsReady = false;
  clearToriiLoaderCaches();
  preloadToriiModels();
  return true;
}

export function resetToriiLoaderRecoveryForTest(): void {
  loaderCacheDirty = false;
  sceneAssetsReady = false;
}

if (typeof window !== "undefined" && !import.meta.env.VITEST) {
  if (typeof window.addEventListener === "function") {
    window.addEventListener("offline", handleWindowOfflineForLoaders);
    window.addEventListener("online", () => {
      recoverToriiLoaderCachesIfNeeded();
    });
  }
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    preloadToriiModels();
  }
}

export interface ToriiCorridorSceneProps {
  target: CorridorRouteTarget;
  theme: ResolvedTheme;
  budget: QualityBudget;
  examLocked: boolean;
  reducedMotion?: boolean;
  journeyId?: number;
  lastNavigationAtMs?: number;
  telemetryRecorder?: ToriiTelemetryRecorder | null;
  activeRenderingRef?: MutableRefObject<boolean>;
  onActiveRenderingChange?: (active: boolean) => void;
  onCameraMoving?: (moving: boolean) => void;
  onReady?: () => void;
  onStoneTierLoaded?: (tier: StoneTextureTier) => void;
  onAssetLoaded?: (assetKey: string) => void;
  onGateClick?: (gateIndex: number) => void;
  onTransitionFade?: (opacity: number) => void;
}

interface PlacementTransform {
  readonly id: string;
  readonly position: readonly [number, number, number];
  readonly rotationY: number;
  readonly scale: number;
}

interface ExtractedMeshPart {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly localMatrix: THREE.Matrix4;
  readonly isBakedShadow: boolean;
  readonly isEmissive: boolean;
}

export interface MergedGltfBucket {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

export interface MergedGltfBuckets {
  readonly opaque: MergedGltfBucket | null;
  readonly emissive: MergedGltfBucket | null;
  readonly bakedShadow: MergedGltfBucket | null;
}

// Strictly 10 Torii gates in the corridor (Gates 1..10: 入口 -> 設).
const ALL_TORII_GATE_TRANSFORMS: readonly PlacementTransform[] =
  TORII_GATES.map((gate) => ({
    id: gate.id,
    position: [0, 0, gate.z] as const,
    rotationY: 0,
    scale: 1,
  }));

// Path-side scenery spans all 10 gates plus the 30m wooded sanctuary beyond Gate 10
// so resting after Gate 10 (設) looks down a serene stone approach with zero cliff or void.
const CORRIDOR_SCENERY_SECTIONS = Array.from({ length: 13 }, (_, index) => ({
  index,
  z: index === 0 ? 0 : -index * 10,
}));

const ALL_LANTERN_POSITIONS: readonly PlacementTransform[] =
  CORRIDOR_SCENERY_SECTIONS.slice(0, 11).flatMap((seg) => [
    {
      id: `lantern-l-${seg.index}`,
      position: [-3.35, 0, seg.z + 1.65] as const,
      rotationY: 0.12,
      scale: 1,
    },
    {
      id: `lantern-r-${seg.index}`,
      position: [3.35, 0, seg.z + 1.65] as const,
      rotationY: -0.12,
      scale: 1,
    },
  ]);

const ORIGINAL_FENCES: readonly PlacementTransform[] =
  CORRIDOR_SCENERY_SECTIONS.slice(0, -1).flatMap((seg) => [
    {
      id: `fence-l-${seg.index}`,
      position: [-4.2, 0, seg.z - 5] as const,
      rotationY: 0,
      scale: 1,
    },
    {
      id: `fence-r-${seg.index}`,
      position: [4.2, 0, seg.z - 5] as const,
      rotationY: Math.PI,
      scale: 1,
    },
  ]);

export const SHRINE_FENCE_TRANSFORMS = ORIGINAL_FENCES.map((t, i) =>
  i < 22
    ? t
    : {
        ...t,
        position: [
          Math.sign(t.position[0]) * 8.55,
          0.105,
          frontColumnZ - 1,
        ] as const,
      },
);

const ORIGINAL_SAKURA: readonly PlacementTransform[] =
  CORRIDOR_SCENERY_SECTIONS.flatMap((seg, idx) => {
    const jitter = ((idx % 3) - 1) * 0.65;
    // Leave space on both sides of each crossbeam for the bilateral crowns.
    // The three sanctuary rows retain their original lantern framing.
    const leftOffset =
      idx < TORII_GATES.length ? 4.25 + ((idx % 3) - 1) * 0.2 : 2.4 - jitter;
    const rightOffset = idx === 5 ? 5.95 : 5.8 + jitter;
    const scaleL = 0.96 + (idx % 4) * 0.05;
    const scaleR = 1.02 - (idx % 3) * 0.04;
    const terrainYR = SAKURA_TERRAIN_Y[idx * 2] ?? 0;
    const terrainYL = SAKURA_TERRAIN_Y[idx * 2 + 1] ?? 0;
    return [
      {
        id: `sakura-l-${seg.index}`,
        position: [
          -5.35 - (idx % 2) * 0.45,
          terrainYL,
          seg.z - leftOffset,
        ] as const,
        rotationY: Math.PI + (idx % 3) * 0.14 - 0.14,
        scale: scaleL,
      },
      {
        id: `sakura-r-${seg.index}`,
        position: [
          5.35 + ((idx + 1) % 2) * 0.45,
          terrainYR,
          seg.z - rightOffset,
        ] as const,
        rotationY: (idx % 3) * 0.14 - 0.14,
        scale: scaleR,
      },
    ];
  });

const RAW_SAKURA_TRANSFORMS = ORIGINAL_SAKURA.map((t, i) =>
  i < 22 ? t : { ...t, position: shrineCherry[i - 22] },
);

type SakuraVariantKey = "A" | "B" | "C";

// Non-symmetric, zero-mirror, zero-adjacent-repeat assignment across all 13 sections (26 trees).
// Section 10 left (`sakura-l-10`, index 20) is locked strictly to Variant A (approved Gate 10 landmark).
const LEFT_SAKURA_VARIANTS: readonly SakuraVariantKey[] = [
  "B",
  "A",
  "C",
  "B",
  "C",
  "A",
  "B",
  "C",
  "A",
  "B",
  "A",
  "C",
  "B",
];
const RIGHT_SAKURA_VARIANTS: readonly SakuraVariantKey[] = [
  "A",
  "C",
  "B",
  "A",
  "B",
  "C",
  "A",
  "B",
  "C",
  "A",
  "B",
  "A",
  "C",
];

type WoodlandBaseSilhouette =
  | "WoodlandTree_Leaning"
  | "WoodlandTree_WideCanopy"
  | "WoodlandTree_TallCedar";

interface PrecomputedWoodlandTree {
  readonly id: string;
  readonly baseProto: WoodlandBaseSilhouette;
  readonly position: readonly [number, number, number];
  readonly rotationY: number;
  readonly scale: number;
  readonly isFar: boolean;
  readonly region: "left" | "right" | "endpoint";
  readonly matrix: THREE.Matrix4;
}

interface PrecomputedSakuraTree {
  readonly id: string;
  readonly index: number;
  readonly variant: SakuraVariantKey;
  readonly side: "left" | "right";
  readonly isEndpoint: boolean;
  readonly position: readonly [number, number, number];
  readonly rotationY: number;
  readonly scale: number;
  readonly matrix: THREE.Matrix4;
}

function buildPlacementMatrix(
  position: readonly [number, number, number],
  rotationY: number,
  scale: number,
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    rotationY,
  );
  m.compose(
    new THREE.Vector3(position[0], position[1], position[2]),
    q,
    new THREE.Vector3(scale, scale, scale),
  );
  return m;
}

const WOODLAND_TREE_ENTRIES: readonly PrecomputedWoodlandTree[] =
  WOODLAND_PLACEMENTS.flatMap((p, idx) => {
    if (p.proto.startsWith("Shrub_")) return [];
    const position = shrineWoodland[idx - 40] ?? p.position;
    const baseProto = p.proto.replace(/_Far$/, "") as WoodlandBaseSilhouette;
    const region: "left" | "right" | "endpoint" =
      position[2] < -125 ? "endpoint" : position[0] < 0 ? "left" : "right";
    return [
      {
        id: `woodland-${idx}`,
        baseProto,
        position,
        rotationY: p.rotationY,
        scale: p.scale,
        isFar: p.isFar,
        region,
        matrix: buildPlacementMatrix(position, p.rotationY, p.scale),
      },
    ];
  });

const WOODLAND_SHRUB_ENTRIES = WOODLAND_PLACEMENTS.filter((p) =>
  p.proto.startsWith("Shrub_"),
);

export const SAKURA_TREE_ENTRIES: readonly PrecomputedSakuraTree[] =
  RAW_SAKURA_TRANSFORMS.map((t, idx) => {
    const row = Math.floor(idx / 2);
    const side: "left" | "right" = idx % 2 === 0 ? "left" : "right";
    const variant =
      side === "left"
        ? (LEFT_SAKURA_VARIANTS[row] ?? "A")
        : (RIGHT_SAKURA_VARIANTS[row] ?? "B");
    return {
      id: t.id,
      index: idx,
      variant,
      side,
      isEndpoint: row >= 10,
      position: t.position,
      rotationY: t.rotationY,
      scale: t.scale,
      matrix: buildPlacementMatrix(t.position, t.rotationY, t.scale),
    };
  });

export interface ToriiFoliageAuditSnapshot {
  mode: "new";
  tier: QualityBudget["tier"];
  cameraZ: number;
  layoutCounts: {
    greenTotal: number;
    greenLeft: number;
    greenRight: number;
    greenEndpoint: number;
    shrubsTotal: number;
    sakuraTotal: number;
    sakuraLeft: number;
    sakuraRight: number;
    sakuraEndpoint: number;
  };
  renderedCounts: {
    greenTotal: number;
    greenByLod: Record<string, number>;
    shrubsTotal: number;
    sakuraTotal: number;
    sakuraByLod: Record<string, number>;
  };
  missingGreenIds: string[];
  duplicateGreenIds: string[];
  missingSakuraIds: string[];
  duplicateSakuraIds: string[];
  gate10SakuraLod: string;
  gate1GreenLod: string;
  sakuraAssignments: Record<string, string>;
  greenAssignments: Record<string, string>;
}

const LAYOUT_COUNTS_STATIC = {
  greenTotal: WOODLAND_TREE_ENTRIES.length,
  greenLeft: WOODLAND_TREE_ENTRIES.filter((t) => t.region === "left").length,
  greenRight: WOODLAND_TREE_ENTRIES.filter((t) => t.region === "right").length,
  greenEndpoint: WOODLAND_TREE_ENTRIES.filter((t) => t.region === "endpoint")
    .length,
  shrubsTotal: WOODLAND_SHRUB_ENTRIES.length,
  sakuraTotal: SAKURA_TREE_ENTRIES.length,
  sakuraLeft: SAKURA_TREE_ENTRIES.filter((t) => t.side === "left").length,
  sakuraRight: SAKURA_TREE_ENTRIES.filter((t) => t.side === "right").length,
  sakuraEndpoint: SAKURA_TREE_ENTRIES.filter((t) => t.isEndpoint).length,
} as const;

function publishFoliageAudit(snapshot: ToriiFoliageAuditSnapshot): void {
  if (typeof window === "undefined") return;
  (
    window as Window & {
      __toriiFoliageAudit?: ToriiFoliageAuditSnapshot;
    }
  ).__toriiFoliageAudit = snapshot;
}

const WOODLAND_NEAR_ENTER_M = 38;
const WOODLAND_NEAR_EXIT_M = 42;
const SAKURA_NEAR_ENTER_M = 28;
const SAKURA_NEAR_EXIT_M = 31;
const SAKURA_MID_ENTER_M = 66;
const SAKURA_MID_EXIT_M = 70;

const DAY_FOLIAGE_TINT = new THREE.Color(1, 1, 1);
const NIGHT_SAKURA_TINT = new THREE.Color(0.74, 0.73, 0.84);
const NIGHT_WOODLAND_TINT = new THREE.Color(0.8, 0.84, 0.9);

const CONTACT_SHADOW_TRANSFORMS: readonly PlacementTransform[] = [
  // All 20 Torii pillar bases (left & right of the 10 corridor gates)
  ...TORII_GATES.flatMap((gate) => [
    {
      id: `cs-torii-l-${gate.index}`,
      position: [-2.48, 0.004, gate.z] as const,
      rotationY: 0,
      scale: 1.85,
    },
    {
      id: `cs-torii-r-${gate.index}`,
      position: [2.48, 0.004, gate.z] as const,
      rotationY: 0,
      scale: 1.85,
    },
  ]),
  // All 22 stone lantern plinths
  ...ALL_LANTERN_POSITIONS.map((p) => ({
    id: `cs-${p.id}`,
    position: [p.position[0], 0.004, p.position[2]] as const,
    rotationY: 0,
    scale: 1.55,
  })),
  // All 26 sakura tree root flares (anchored at terrain elevation)
  ...RAW_SAKURA_TRANSFORMS.map((p) => ({
    id: `cs-${p.id}`,
    position: [p.position[0], p.position[1] + 0.03, p.position[2]] as const,
    rotationY: 0,
    scale: 2.35 * p.scale,
  })),
  // Visible roadside mossy boulders & near woodland tree roots
  ...ENVIRONMENT_CONTACT_SHADOWS.map((p) => ({
    id: p.id,
    position: p.position,
    rotationY: 0,
    scale: p.scale,
  })),
];

// The same unit plane carries both contact shadows and additive pools.
const GROUND_DECALS = [
  ...CONTACT_SHADOW_TRANSFORMS,
  ...ALL_LANTERN_POSITIONS.map((p) => ({
    id: `pool-${p.id}`,
    position: [Math.sign(p.position[0]) * 2.68, 0.008, p.position[2]] as const,
    rotationY: 0,
    scale: 3.8,
  })),
];

const DEFAULT_FALLBACK_COLOR = new THREE.Color(0xffffff);

function isEmissiveMaterial(mat: THREE.Material): boolean {
  if (mat.name === "LanternShojiGlow") {
    return true;
  }
  if (
    "emissive" in mat &&
    mat.emissive instanceof THREE.Color &&
    (mat.emissive.r > 0 || mat.emissive.g > 0 || mat.emissive.b > 0)
  ) {
    return true;
  }
  return false;
}

function extractMeshParts(root: THREE.Object3D): ExtractedMeshPart[] {
  root.updateMatrixWorld(true);
  const rootInverse = root.matrixWorld.clone().invert();
  const parts: ExtractedMeshPart[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!obj.geometry || !obj.material) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;

    const localMatrix = rootInverse.clone().multiply(obj.matrixWorld);
    const isBakedShadow =
      obj.name.toLowerCase().includes("shadow") ||
      mat.name === "ContactShadowMat";
    const isEmissive = !isBakedShadow && isEmissiveMaterial(mat);

    parts.push({
      geometry: obj.geometry,
      material: mat,
      localMatrix,
      isBakedShadow,
      isEmissive,
    });
  });

  return parts;
}

function getMaterialColor(mat: THREE.Material): THREE.Color {
  if ("color" in mat && mat.color instanceof THREE.Color) {
    return mat.color;
  }
  return DEFAULT_FALLBACK_COLOR;
}

function normalizeGeometryForMerge(
  source: THREE.BufferGeometry,
  localMatrix: THREE.Matrix4,
  vertexColor: THREE.Color | null,
  keepIndex = false,
): THREE.BufferGeometry | null {
  const posAttr = source.getAttribute("position");
  if (!posAttr || posAttr.count === 0) {
    return null;
  }

  const working =
    keepIndex || !source.index ? source.clone() : source.toNonIndexed();
  // Expand normalized GLB normals before transforms and merges with float prototypes.
  const packed = working.getAttribute("normal");
  if (packed?.normalized) {
    const normals = new THREE.BufferAttribute(
      new Float32Array(packed.count * 3),
      3,
    );
    for (let i = 0; i < packed.count; i++) {
      normals.setXYZ(i, packed.getX(i), packed.getY(i), packed.getZ(i));
    }
    working.setAttribute("normal", normals);
  }
  working.applyMatrix4(localMatrix);

  const pos = working.getAttribute("position");
  const vertexCount = pos.count;

  if (!working.getAttribute("normal")) {
    working.computeVertexNormals();
  }
  const norm = working.getAttribute("normal");

  const existingUv = working.getAttribute("uv");
  const uv = existingUv
    ? existingUv.clone()
    : new THREE.Float32BufferAttribute(new Float32Array(vertexCount * 2), 2);

  // Use a strictly uniform attribute schema so mergeGeometries never returns null,
  // while preserving index buffers on single-mesh GLBs for 3x faster GPU vertex reuse.
  const clean = new THREE.BufferGeometry();
  clean.setAttribute("position", pos.clone());
  clean.setAttribute("normal", norm.clone());
  clean.setAttribute("uv", uv);
  if (keepIndex && working.index) {
    clean.setIndex(working.index.clone());
  }

  if (vertexColor) {
    const colors = new Float32Array(vertexCount * 3);
    const existingColor = working.getAttribute("color");
    for (let i = 0; i < vertexCount; i += 1) {
      const i3 = i * 3;
      if (existingColor) {
        colors[i3] = existingColor.getX(i) * vertexColor.r;
        colors[i3 + 1] = existingColor.getY(i) * vertexColor.g;
        colors[i3 + 2] = existingColor.getZ(i) * vertexColor.b;
      } else {
        colors[i3] = vertexColor.r;
        colors[i3 + 1] = vertexColor.g;
        colors[i3 + 2] = vertexColor.b;
      }
    }
    clean.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  }

  working.dispose();
  return clean;
}

export function buildMergedGltfBuckets(
  root: THREE.Object3D,
  materialOverride?: THREE.Material | null,
): MergedGltfBuckets {
  const parts = extractMeshParts(root);
  const opaqueParts = parts.filter((p) => !p.isBakedShadow && !p.isEmissive);
  const emissiveParts = parts.filter((p) => !p.isBakedShadow && p.isEmissive);
  const shadowParts = parts.filter((p) => p.isBakedShadow);

  const opaqueGeoms: THREE.BufferGeometry[] = [];
  const emissiveGeoms: THREE.BufferGeometry[] = [];
  const shadowGeoms: THREE.BufferGeometry[] = [];

  let roughnessSum = 0;
  let metalnessSum = 0;
  let standardCount = 0;
  let firstTexturedOpaqueMaterial: THREE.MeshStandardMaterial | null = null;
  let firstEmissiveMaterial: THREE.Material | null = null;
  let firstShadowMaterial: THREE.Material | null = null;

  for (const part of shadowParts) {
    const normalized = normalizeGeometryForMerge(
      part.geometry,
      part.localMatrix,
      null,
      shadowParts.length === 1,
    );
    if (normalized) {
      shadowGeoms.push(normalized);
      if (!firstShadowMaterial) {
        firstShadowMaterial = part.material;
      }
    }
  }

  for (const part of emissiveParts) {
    const color = getMaterialColor(part.material);
    const normalized = normalizeGeometryForMerge(
      part.geometry,
      part.localMatrix,
      color,
      emissiveParts.length === 1,
    );
    if (normalized) {
      emissiveGeoms.push(normalized);
      if (!firstEmissiveMaterial) {
        firstEmissiveMaterial = part.material;
      }
    }
  }

  for (const part of opaqueParts) {
    const color = getMaterialColor(part.material);
    const normalized = normalizeGeometryForMerge(
      part.geometry,
      part.localMatrix,
      color,
      opaqueParts.length === 1,
    );
    if (!normalized) continue;
    opaqueGeoms.push(normalized);
    if (part.material instanceof THREE.MeshStandardMaterial) {
      if (
        !firstTexturedOpaqueMaterial &&
        (part.material.map ||
          part.material.normalMap ||
          part.material.roughnessMap)
      ) {
        firstTexturedOpaqueMaterial = part.material;
      }
      roughnessSum += part.material.roughness;
      metalnessSum += part.material.metalness;
      standardCount += 1;
    }
  }

  let opaque: MergedGltfBucket | null = null;
  if (opaqueGeoms.length > 0) {
    const mergedOpaque =
      opaqueGeoms.length === 1
        ? opaqueGeoms[0]
        : mergeGeometries(opaqueGeoms, false);
    if (opaqueGeoms.length > 1) {
      for (const geom of opaqueGeoms) {
        geom.dispose();
      }
    }
    if (mergedOpaque) {
      const baseMat =
        materialOverride instanceof THREE.MeshStandardMaterial
          ? materialOverride
          : firstTexturedOpaqueMaterial;
      let opaqueMaterial: THREE.MeshStandardMaterial;
      if (baseMat) {
        opaqueMaterial = baseMat.clone();
        dropIdleMetalness(opaqueMaterial);
        opaqueMaterial.vertexColors = true;
        opaqueMaterial.color.setHex(0xffffff);
        if (opaqueMaterial.alphaTest > 0) {
          opaqueMaterial.transparent = false;
          opaqueMaterial.depthWrite = true;
        }
      } else {
        opaqueMaterial = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: standardCount > 0 ? roughnessSum / standardCount : 0.72,
          metalness: standardCount > 0 ? metalnessSum / standardCount : 0.05,
        });
      }
      opaque = {
        geometry: mergedOpaque,
        material: opaqueMaterial,
      };
    }
  }

  let emissive: MergedGltfBucket | null = null;
  if (emissiveGeoms.length > 0 && firstEmissiveMaterial) {
    const mergedEmissive =
      emissiveGeoms.length === 1
        ? emissiveGeoms[0]
        : mergeGeometries(emissiveGeoms, false);
    if (emissiveGeoms.length > 1) {
      for (const geom of emissiveGeoms) {
        geom.dispose();
      }
    }
    if (mergedEmissive) {
      const emissiveMaterial = firstEmissiveMaterial.clone();
      if (emissiveMaterial instanceof THREE.MeshStandardMaterial) {
        emissiveMaterial.vertexColors = true;
        emissiveMaterial.color.setHex(0xffffff);
        if (
          emissiveMaterial.emissive.r === 0 &&
          emissiveMaterial.emissive.g === 0 &&
          emissiveMaterial.emissive.b === 0
        ) {
          emissiveMaterial.emissive.set(TORII_SCENE_PALETTE.night.lanternAmber);
        }
      }
      emissive = {
        geometry: mergedEmissive,
        material: emissiveMaterial,
      };
    }
  }

  let bakedShadow: MergedGltfBucket | null = null;
  if (shadowGeoms.length > 0 && firstShadowMaterial) {
    const mergedShadow =
      shadowGeoms.length === 1
        ? shadowGeoms[0]
        : mergeGeometries(shadowGeoms, false);
    if (shadowGeoms.length > 1) {
      for (const geom of shadowGeoms) {
        geom.dispose();
      }
    }
    if (mergedShadow) {
      const shadowMaterial = firstShadowMaterial.clone();
      // Ground contact shadows are flat +Y quads; single-pass FrontSide avoids
      // Three.js transparent DoubleSide two-pass rendering.
      shadowMaterial.side = THREE.FrontSide;
      shadowMaterial.forceSinglePass = true;
      bakedShadow = {
        geometry: mergedShadow,
        material: shadowMaterial,
      };
    }
  }

  return { opaque, emissive, bakedShadow };
}

function writeInstanceTransforms(
  mesh: THREE.InstancedMesh,
  transforms: readonly PlacementTransform[],
): void {
  const dummy = new THREE.Object3D();
  for (let i = 0; i < transforms.length; i += 1) {
    const t = transforms[i];
    dummy.position.set(t.position[0], t.position[1], t.position[2]);
    dummy.rotation.set(0, t.rotationY, 0);
    dummy.scale.set(t.scale, t.scale, t.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

function createMergedHengakuGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const frontMatrix = new THREE.Matrix4();
  const backMatrix = new THREE.Matrix4();
  const rotY = new THREE.Matrix4().makeRotationY(Math.PI);

  for (const gate of TORII_GATES) {
    const tile = getHengakuTileUv(gate.index);

    const buildFace = (matrix: THREE.Matrix4) => {
      const plane = new THREE.PlaneGeometry(0.6, 0.7);
      const uvAttr = plane.attributes.uv;
      for (let i = 0; i < uvAttr.count; i += 1) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        uvAttr.setXY(
          i,
          tile.offsetX + u * tile.repeatX,
          tile.offsetY + v * tile.repeatY,
        );
      }
      const nonIndexed = plane.toNonIndexed();
      plane.dispose();
      nonIndexed.applyMatrix4(matrix);
      parts.push(nonIndexed);
    };

    frontMatrix.makeTranslation(0, 4.74, gate.z + 0.132);
    buildFace(frontMatrix);

    backMatrix.makeTranslation(0, 4.74, gate.z - 0.132).multiply(rotY);
    buildFace(backMatrix);
  }

  const merged = mergeGeometries(parts, false);
  for (const part of parts) {
    part.dispose();
  }
  return merged;
}

function InstancedGltfBatch({
  scene,
  transforms,
  count,
  maxCapacity,
  materialOverride,
  visible = true,
  castShadow = false,
  receiveShadow = false,
  name,
  onInstanceClick,
  emissiveGlowRef,
  surface,
}: {
  scene: THREE.Object3D;
  transforms: readonly PlacementTransform[];
  count?: number;
  maxCapacity?: number;
  materialOverride?: THREE.Material | null;
  visible?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  name: string;
  onInstanceClick?: (instanceId: number) => void;
  emissiveGlowRef?: MutableRefObject<number>;
  surface: SurfaceKind;
}) {
  const buckets = useMemo(() => {
    const merged = buildMergedGltfBuckets(scene, materialOverride);
    if (merged.opaque?.material instanceof THREE.MeshStandardMaterial)
      stylizeSurface(merged.opaque.material, surface);
    return merged;
  }, [scene, materialOverride, surface]);
  const opaqueMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const emissiveMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const shadowMeshRef = useRef<THREE.InstancedMesh | null>(null);

  const maxCount = Math.max(transforms.length, maxCapacity ?? 0);
  const activeCount = Math.max(
    0,
    Math.min(
      transforms.length,
      count !== undefined ? Math.floor(count) : transforms.length,
    ),
  );

  // Populate instance matrices once per transform list or bucket rebuild.
  useEffect(() => {
    if (opaqueMeshRef.current && buckets.opaque) {
      writeInstanceTransforms(opaqueMeshRef.current, transforms);
    }
    if (emissiveMeshRef.current && buckets.emissive) {
      writeInstanceTransforms(emissiveMeshRef.current, transforms);
    }
    if (shadowMeshRef.current && buckets.bakedShadow) {
      writeInstanceTransforms(shadowMeshRef.current, transforms);
    }
  }, [buckets, transforms]);

  // Adjust rendered instance count in-place with zero unmount.
  useEffect(() => {
    if (opaqueMeshRef.current && buckets.opaque) {
      opaqueMeshRef.current.count = activeCount;
    }
    if (emissiveMeshRef.current && buckets.emissive) {
      emissiveMeshRef.current.count = activeCount;
    }
    if (shadowMeshRef.current && buckets.bakedShadow) {
      shadowMeshRef.current.count = activeCount;
    }
  }, [buckets, activeCount]);

  // Sync initial emissive intensity before first demand-loop frame.
  useEffect(() => {
    if (!emissiveGlowRef || !buckets.emissive) return;
    const mat = buckets.emissive.material;
    if (mat instanceof THREE.MeshStandardMaterial) {
      mat.emissiveIntensity = computeShojiEmissiveIntensity(
        emissiveGlowRef.current,
      );
    }
  }, [buckets, emissiveGlowRef]);

  // Drive emissive shoji panel intensity smoothly from lanternGlowRef (0 setState in useFrame).
  useFrame(() => {
    if (!emissiveGlowRef || !buckets.emissive) return;
    const mat = buckets.emissive.material;
    if (mat instanceof THREE.MeshStandardMaterial) {
      mat.emissiveIntensity = computeShojiEmissiveIntensity(
        emissiveGlowRef.current,
      );
    }
  });

  // Dispose our dynamically created merged geometries & vertex-colored materials (never cached useGLTF assets).
  useEffect(() => {
    return () => {
      if (buckets.opaque) {
        buckets.opaque.geometry.dispose();
        buckets.opaque.material.dispose();
      }
      if (buckets.emissive) {
        buckets.emissive.geometry.dispose();
        buckets.emissive.material.dispose();
      }
      if (buckets.bakedShadow) {
        buckets.bakedShadow.geometry.dispose();
        buckets.bakedShadow.material.dispose();
      }
    };
  }, [buckets]);

  // Dispose InstancedMesh-owned GPU buffers (instanceMatrix / instanceColor) on unmount or rebuild.
  useEffect(() => {
    if (maxCount === 0) return;
    const opaqueMesh = buckets.opaque ? opaqueMeshRef.current : null;
    const emissiveMesh = buckets.emissive ? emissiveMeshRef.current : null;
    const shadowMesh = buckets.bakedShadow ? shadowMeshRef.current : null;
    return () => {
      opaqueMesh?.dispose();
      emissiveMesh?.dispose();
      shadowMesh?.dispose();
    };
  }, [buckets, maxCount]);

  if (maxCount === 0) {
    return null;
  }

  return (
    <group name={name} visible={visible}>
      {buckets.opaque && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: R3F 3D mesh portal; keyboard access lives in the HTML Home portal button.
        <instancedMesh
          ref={opaqueMeshRef}
          name={`${name}-opaque`}
          args={[buckets.opaque.geometry, buckets.opaque.material, maxCount]}
          castShadow={castShadow}
          receiveShadow={receiveShadow}
          frustumCulled={false}
          dispose={null}
          onClick={
            onInstanceClick
              ? (event) => {
                  if (event.instanceId !== undefined) {
                    event.stopPropagation();
                    onInstanceClick(event.instanceId);
                  }
                }
              : undefined
          }
        />
      )}
      {buckets.emissive && (
        <instancedMesh
          ref={emissiveMeshRef}
          name={`${name}-emissive`}
          args={[
            buckets.emissive.geometry,
            buckets.emissive.material,
            maxCount,
          ]}
          castShadow={false}
          receiveShadow={false}
          frustumCulled={false}
          dispose={null}
        />
      )}
      {buckets.bakedShadow && (
        <instancedMesh
          ref={shadowMeshRef}
          name={`${name}-shadow`}
          args={[
            buckets.bakedShadow.geometry,
            buckets.bakedShadow.material,
            maxCount,
          ]}
          castShadow={false}
          receiveShadow={false}
          frustumCulled={false}
          dispose={null}
        />
      )}
    </group>
  );
}

function UnifiedContactShadows({
  visible,
  lanternGlowRef,
}: { visible: boolean; lanternGlowRef: MutableRefObject<number> }) {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const shadowTexture = useMemo(() => createContactShadowTexture(), []);

  const geometry = useMemo(() => {
    const geom = new THREE.PlaneGeometry(1, 1);
    geom.rotateX(-Math.PI / 2);
    return geom;
  }, []);

  const intensity = useMemo(() => new THREE.Uniform(0), []);
  const material = useMemo(() => {
    const mat = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      color: "#000000",
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      premultipliedAlpha: true,
      side: THREE.FrontSide,
      forceSinglePass: true,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPool = {
        value: new THREE.Color(TORII_SCENE_PALETTE.night.lanternAmber),
      };
      shader.uniforms.uGlow = intensity;
      shader.vertexShader = `varying float vPool;
        ${shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vPool=gl_InstanceID >= ${CONTACT_SHADOW_TRANSFORMS.length} ? 1. : 0.;`,
        )}`;
      // ONE / ONE_MINUS_SRC_ALPHA: zero alpha adds the warm RGB to the
      // destination, normal premultiplied alpha retains the original shadows.
      shader.fragmentShader = `uniform vec3 uPool;
        uniform float uGlow;
        varying float vPool;
        ${shader.fragmentShader.replace(
          "#include <premultiplied_alpha_fragment>",
          `
          #include <premultiplied_alpha_fragment>
          if(vPool>.5){
            float r=length(vMapUv*2.-1.);
            float falloff=pow(max(0.,1.-smoothstep(0.,1.,r)),2.1);
            float alpha=falloff*uGlow;
            if(alpha<.005)discard;
            gl_FragColor=vec4(uPool*alpha,0.);
          }`,
        )}`;
    };
    return mat;
  }, [shadowTexture, intensity]);
  useEffect(() => {
    if (meshRef.current)
      writeInstanceTransforms(meshRef.current, GROUND_DECALS);
  }, []);
  useFrame(() => {
    intensity.value = lanternGlowRef.current * 0.56;
    if (meshRef.current)
      meshRef.current.count =
        lanternGlowRef.current > 0.01
          ? GROUND_DECALS.length
          : CONTACT_SHADOW_TRANSFORMS.length;
  });

  useEffect(() => {
    const mesh = meshRef.current;
    return () => {
      mesh?.dispose();
      geometry.dispose();
      material.dispose();
      disposeToriiTextures([shadowTexture]);
    };
  }, [geometry, material, shadowTexture]);

  if (!shadowTexture) {
    return null;
  }

  return (
    <instancedMesh
      ref={meshRef}
      name="torii-unified-contact-shadows"
      args={[geometry, material, GROUND_DECALS.length]}
      visible={visible}
      frustumCulled={false}
      renderOrder={1}
      dispose={null}
    />
  );
}

/** glTF packs metalness with roughness, so a zero factor still costs a read. */
function dropIdleMetalness(mat: THREE.MeshStandardMaterial) {
  if (mat.metalness === 0) mat.metalnessMap = null;
}

export function configurePbrAnisotropy(
  mat: THREE.Material,
  mapAniso: number,
  wrapRepeat = false,
): void {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  dropIdleMetalness(mat);
  if (mat.map) {
    mat.map.anisotropy = mapAniso;
    if (wrapRepeat) {
      mat.map.wrapS = THREE.RepeatWrapping;
      mat.map.wrapT = THREE.RepeatWrapping;
    }
    mat.map.needsUpdate = true;
  }
  // Keep normal/roughness maps at 1x anisotropy so oblique ground pixels do not
  // multiply fragment texture fetches on mobile tile GPUs or software WebGL.
  for (const tex of [mat.normalMap, mat.roughnessMap]) {
    if (!tex) continue;
    tex.anisotropy = 1;
    if (wrapRepeat) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
    }
    tex.needsUpdate = true;
  }
}

// Grass and ground fade through the same sunlit blue-green, so far hills
// separate into layers before the scene fog takes over.
const hillHazeGLSL = /* glsl */ `
  vec3 hillHaze(vec3 color, vec3 fog, float distance) {
    return mix(color, fog*vec3(.72,.93,.80), daylight*.64*smoothstep(22.,100.,distance));
  }
`;

function enhanceTerrainMacroMaterial(
  baseMat: THREE.MeshStandardMaterial,
  maxAniso: number,
  leafy: THREE.Texture,
  daylight: THREE.Uniform<number>,
  mossMap: THREE.Uniform<THREE.DataTexture | null>,
  uniforms: SpringUniforms,
): THREE.MeshStandardMaterial {
  const mat = baseMat.clone();
  configurePbrAnisotropy(mat, Math.min(2, maxAniso), true);
  mat.vertexColors = true;
  // The painted meadow is matte and hidden under the blades. Its colour comes
  // from world-space fields, so three texture reads cover every pixel.
  mat.normalMap = null;
  mat.roughnessMap = null;
  mat.roughness = 0.92;
  mat.customProgramCacheKey = () => "shrine-terrain-meadow-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.leafy = { value: leafy };
    shader.uniforms.daylight = daylight;
    Object.assign(shader.uniforms, uniforms);
    shader.uniforms.gardenMap = mossMap;
    shader.uniforms.gardenBounds = { value: gardenMaskBounds };
    shader.vertexShader = `varying vec2 bank;\n${shader.vertexShader.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\nbank = position.xz;",
    )}`;
    shader.fragmentShader = `varying vec2 bank;
      ${courtGLSL}
      uniform sampler2D leafy;
      uniform float daylight;
      ${hillHazeGLSL}
      ${gardenPaletteGLSL}
      uniform sampler2D gardenMap;
      uniform vec4 gardenBounds;
      ${springWindGLSL}
    ${shader.fragmentShader
      .replace(
        "#include <map_fragment>",
        /* glsl */ `
      #ifdef USE_MAP
        if (inCourt(bank)) discard;
        float side = abs(bank.x);
        float bankDistance = distance(cameraPosition.xz,bank);
        vec3 soil = texture2D(map,vMapUv).rgb;
        float grain = texture2D(leafy,bank*.47).g;
        // The mask ends at 16 m. Its clamped edge would smear root pockets uphill.
        vec2 habitat = texture2D(gardenMap,(bank-gardenBounds.xy)/gardenBounds.zw).rg
          * (1.-smoothstep(15.,16.,side))*smoothstep(-109.,-104.,bank.y)*(1.-smoothstep(6.,11.,bank.y));
        // Broad soft patches, with no texture axis to stretch along the slope.
        float patches = .5 + .24*sin(dot(bank,vec2(.41,.16)))
          + .17*sin(dot(bank,vec2(-.19,.57))) + .12*cos(dot(bank,vec2(1.,.78)));
        // The end cap rises above the paving and continues across the axis.
        float endHill = 1.-smoothstep(${walkwayEnd.toFixed(1)},-124.,bank.y);
        float meadow = max(smoothstep(3.60,4.05,side),endHill)*(1.-.72*habitat.g);
        // Shade between near tufts gives way to the tips seen at grazing angles.
        vec3 grass = mix(gardenGround,gardenTips,smoothstep(9.,34.,bankDistance));
        // Grazing views squeeze any pattern into streaks, so far slopes go plain.
        float calm = 1.-.85*smoothstep(26.,62.,bankDistance);
        grass *= (.97+.62*(patches-.5)*calm)*(.70+1.05*grain);
        grass = mix(grass,vec3(.047,.122,.026)*(.55+1.6*grain),min(1.,.8*uMoss*habitat.r));
        grass *= mix(vec3(.31,.43,.46),vec3(1.),daylight);
        grass *= 1.+uWave*daylight*calm*(springGust(bank)-.4);
        // The baked vertex colour is brown soil. Grass keeps only its shading.
        grass *= clamp(.68+1.25*dot(vColor,vec3(.3333)),.78,1.08);
        diffuseColor.rgb *= mix(soil*vColor,grass,meadow);
      #endif
      `,
      )
      .replace("#include <color_fragment>", "")
      .replace(
        "#include <opaque_fragment>",
        `
      #if defined(USE_MAP)
        // A matte grassy bank should not mirror the moon at grazing angles.
        outgoingLight -= totalSpecular*.88*smoothstep(4.5,9.,side);
      #endif
      #include <opaque_fragment>
    `,
      )
      .replace(
        "#include <fog_fragment>",
        `
      #ifdef USE_FOG
        gl_FragColor.rgb = hillHaze(gl_FragColor.rgb, fogColor, length(vViewPosition));
      #endif
      #include <fog_fragment>
    `,
      )}`;
  };
  return mat;
}

export function mergeHaidenWithRocks(
  rocks: THREE.BufferGeometry,
  mesh: THREE.Mesh,
) {
  // Expand packed GLB attributes before transforming. Writing world offsets
  // into the normalized SHORT position buffer would clamp the whole hall.
  const packed = mesh.geometry;
  const position = packed.getAttribute("position");
  const tex = packed.getAttribute("uv");
  const geometry = new THREE.BufferGeometry();
  const xyz = new THREE.BufferAttribute(
    new Float32Array(position.count * 3),
    3,
  );
  const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
  for (let i = 0; i < position.count; ++i) {
    xyz.setXYZ(i, position.getX(i), position.getY(i), position.getZ(i));
    uv.setXY(i, tex.getX(i), tex.getY(i) + haidenUvOffset);
  }
  geometry.setAttribute("position", xyz);
  geometry.setAttribute("uv", uv);
  geometry.setAttribute("normal", packed.getAttribute("normal"));
  geometry.setAttribute("color", packed.getAttribute("color"));
  geometry.setIndex(packed.index);
  mesh.updateWorldMatrix(true, false);
  const transform = new THREE.Matrix4()
    .makeTranslation(0, 0, frontColumnZ)
    .multiply(mesh.matrixWorld);
  const hall = normalizeGeometryForMerge(
    geometry,
    transform,
    DEFAULT_FALLBACK_COLOR,
    true,
  );
  geometry.dispose();
  if (!hall) throw new Error("Empty Haiden geometry");
  const batch = mergeGeometries([rocks, hall]);
  hall.dispose();
  if (!batch) throw new Error("Incompatible shrine geometry");
  batch.computeBoundingSphere();
  return batch;
}

/**
 * Building the plants takes hundreds of milliseconds, so it is spread over many
 * frames. The previous result stays on screen until the next one is finished.
 */
function useBuiltInFrames<T extends { dispose(): void }>(
  build: () => Steps<T | null>,
  onBuilt: () => void,
) {
  const [built, setBuilt] = useState<T | null>(null);
  useEffect(
    () =>
      startBuild(
        build(),
        (result) => {
          setBuilt(result);
          onBuilt();
        },
        (error) => {
          // Rethrown while rendering, so that the error boundary sees it.
          setBuilt(() => {
            throw error;
          });
        },
      ),
    [build, onBuilt],
  );
  useEffect(() => () => built?.dispose(), [built]);
  return built;
}

function ShrineLandscape({
  lanternGlowRef,
  uniforms,
  settings,
  scene,
  visible,
  compact,
  nightBlendRef,
  cameraMovingRef,
  onPlanted,
}: {
  onPlanted: () => void;
  scene: THREE.Object3D;
  lanternGlowRef: MutableRefObject<number>;
  visible: boolean;
  compact: boolean;
  uniforms: SpringUniforms;
  settings: SpringSettings;
  nightBlendRef: MutableRefObject<number>;
  cameraMovingRef: MutableRefObject<boolean>;
}) {
  const daylight = useMemo(
    () => new THREE.Uniform(1 - nightBlendRef.current),
    [nightBlendRef],
  );
  const gl = useThree((state) => state.gl);
  // Request the preloaded set, since the loader caches by the whole list.
  const [leafy] = useTexture([...ASSETS_3D.textures.ground]);
  const garden = useGLTF(ASSETS_3D.models.springGarden, false, false);
  const hall = useGLTF(ASSETS_3D.models.shrineHaiden, false, false);
  const glow = useMemo(
    () => new THREE.Uniform(lanternGlowRef.current),
    [lanternGlowRef],
  );

  const parts = useMemo(() => {
    const haiden = hall.scene.getObjectByName("Haiden");
    if (
      !(haiden instanceof THREE.Mesh) ||
      !(haiden.material instanceof THREE.MeshStandardMaterial)
    ) {
      throw new Error("Missing Haiden PBR mesh");
    }
    scene.updateMatrixWorld(true);
    const mossMap = new THREE.Uniform<THREE.DataTexture | null>(null);
    const rootInverse = scene.matrixWorld.clone().invert();
    leafy.colorSpace = THREE.SRGBColorSpace;
    leafy.wrapS = leafy.wrapT = THREE.RepeatWrapping;
    leafy.flipY = false;
    leafy.needsUpdate = true;
    const maxAniso = Math.min(4, gl.capabilities?.getMaxAnisotropy?.() ?? 4);
    const result: {
      terrain: {
        geometry: THREE.BufferGeometry;
        material: THREE.Material;
      } | null;
      rocks: {
        geometry: THREE.BufferGeometry;
        material: THREE.Material;
      } | null;
    } = { terrain: null, rocks: null };

    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry || !obj.material) {
        return;
      }
      const origMat = Array.isArray(obj.material)
        ? obj.material[0]
        : obj.material;
      if (!origMat) return;
      const localMatrix = rootInverse.clone().multiply(obj.matrixWorld);
      const geom = normalizeGeometryForMerge(
        obj.geometry,
        localMatrix,
        DEFAULT_FALLBACK_COLOR,
        true,
      );
      if (!geom) return;

      const lower = obj.name.toLowerCase();
      if (lower.includes("rock")) {
        const cloned = origMat.clone();
        configurePbrAnisotropy(cloned, Math.min(2, maxAniso), true);
        if (cloned instanceof THREE.MeshStandardMaterial) {
          cloned.roughnessMap = null;
          cloned.roughness = 0.88;
          configurePbrAnisotropy(haiden.material, maxAniso);
          configureHaidenBatch(cloned, haiden.material, glow);
        }
        result.rocks = { geometry: geom, material: cloned };
      } else {
        result.terrain = {
          geometry: geom,
          material:
            origMat instanceof THREE.MeshStandardMaterial
              ? enhanceTerrainMacroMaterial(
                  origMat,
                  maxAniso,
                  leafy,
                  daylight,
                  mossMap,
                  uniforms,
                )
              : origMat.clone(),
        };
      }
    });

    const rockBatch = result.rocks
      ? mergeHaidenWithRocks(result.rocks.geometry, haiden)
      : null;
    return { ...result, mossMap, rockBatch };
  }, [scene, gl, leafy, daylight, uniforms, hall.scene, glow]);

  const expanded = settings.grassDensity > 1 || settings.flowerDensity > 1;
  const build = useCallback(
    function* () {
      const { terrain, rocks, mossMap } = parts;
      if (!terrain || !rocks) return null;
      mossMap.value ??= yield* gardenMaskSteps(rocks.geometry, GARDEN_LAYOUT);
      return yield* springGardenSteps(
        terrain.geometry,
        rocks.geometry,
        garden.scene,
        compact,
        leafy,
        uniforms,
        settings.seed,
        expanded,
      );
    },
    [parts, garden.scene, compact, leafy, uniforms, settings.seed, expanded],
  );
  const understory = useBuiltInFrames(build, onPlanted);

  // Preserve the same planting through the complete Yozakura transition.
  useFrame(({ camera }) => {
    daylight.value = 1 - nightBlendRef.current;
    glow.value = lanternGlowRef.current;
    understory?.select(
      camera,
      settings,
      nightBlendRef.current,
      cameraMovingRef.current,
    );
  });

  useEffect(() => {
    return () => {
      parts.mossMap.value?.dispose();
      parts.terrain?.geometry.dispose();
      parts.terrain?.material.dispose();
      parts.rocks?.geometry.dispose();
      parts.rockBatch?.dispose();
      parts.rocks?.material.dispose();
    };
  }, [parts]);

  return (
    <group name="shrine-landscape-group" visible={visible}>
      {understory && <primitive object={understory.group} dispose={null} />}
      {parts.terrain && (
        <mesh
          name="shrine-terrain"
          geometry={parts.terrain.geometry}
          material={parts.terrain.material}
          receiveShadow={false}
          frustumCulled={false}
          dispose={null}
        />
      )}
      {parts.rocks && parts.rockBatch && (
        <mesh
          name="shrine-rocks"
          geometry={parts.rockBatch}
          material={parts.rocks.material}
          receiveShadow={false}
          frustumCulled={false}
          dispose={null}
        />
      )}
    </group>
  );
}

interface FoliageStamp {
  index: number;
  matrix: THREE.Matrix4;
  levels: (THREE.BufferGeometry | null)[];
  shoots?: Uint8Array;
  wood?: boolean;
}

// Static wood, shrubs and compact mobile crowns share one draw per atlas.
// Reserve just one moving close-up crown per atlas on mobile. Only rewrite
// its vertices when the nearest tree changes, never on every walking frame.
function* buildFoliageBatch(
  entries: FoliageStamp[],
  close: THREE.BufferGeometry[],
) {
  let vertices = 0;
  let indices = 0;
  for (const { levels } of entries) {
    for (const g of levels) {
      if (!g) continue;
      vertices += g.getAttribute("position").count;
      indices += g.index!.count;
    }
  }
  const capacity =
    vertices +
    Math.max(0, ...close.map((g) => g.getAttribute("position").count));
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  const normal = new THREE.BufferAttribute(
    new Int8Array(capacity * 3),
    3,
    true,
  );
  const color = new THREE.BufferAttribute(
    new Uint8Array(capacity * 3),
    3,
    true,
  );
  const uv = new THREE.BufferAttribute(new Uint16Array(capacity * 2), 2, true);
  geometry.setAttribute("position", position);
  geometry.setAttribute("normal", normal);
  geometry.setAttribute("color", color);
  geometry.setAttribute("uv", uv);
  const original = new Uint32Array(
    indices + Math.max(0, ...close.map((g) => g.index!.count)),
  );
  const index = new THREE.BufferAttribute(new Uint32Array(original.length), 1);
  geometry.setIndex(index);
  index.setUsage(THREE.DynamicDrawUsage);
  geometry.setDrawRange(0, 0);

  // Decode each prototype once. The attribute accessors cost tens of
  // milliseconds per crown, which stalled the walk at every new closest tree.
  const decoded = new Map<
    THREE.BufferGeometry,
    {
      position: Float32Array;
      normal: Float32Array;
      color: Uint8Array;
      uv: Uint16Array;
    }
  >();
  function decode(g: THREE.BufferGeometry) {
    let source = decoded.get(g);
    if (source) return source;
    const pos = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const col = g.getAttribute("color");
    const tex = g.getAttribute("uv");
    source = {
      position: new Float32Array(pos.count * 3),
      normal: new Float32Array(pos.count * 3),
      color: new Uint8Array(pos.count * 3),
      uv: new Uint16Array(pos.count * 2),
    };
    for (let i = 0; i < pos.count; i++) {
      source.position.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3);
      source.normal.set([n.getX(i), n.getY(i), n.getZ(i)], i * 3);
      for (let k = 0; k < 3; k++)
        source.color[i * 3 + k] = Math.round(col.getComponent(i, k) * 255);
      for (let k = 0; k < 2; k++)
        source.uv[i * 2 + k] = Math.round(tex.getComponent(i, k) * 65535);
    }
    decoded.set(g, source);
    return source;
  }
  const rotation = new THREE.Matrix3();
  function write(
    g: THREE.BufferGeometry,
    matrix: THREE.Matrix4,
    first: number,
    start: number,
  ) {
    const from = decode(g);
    const p = from.position;
    const n = from.normal;
    const e = matrix.elements;
    const r = rotation.getNormalMatrix(matrix).elements;
    const outP = position.array;
    const outN = normal.array;
    for (let i = 0, o = first * 3; i < p.length; i += 3, o += 3) {
      const x = p[i];
      const y = p[i + 1];
      const z = p[i + 2];
      outP[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      outP[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      outP[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      const nx = r[0] * n[i] + r[3] * n[i + 1] + r[6] * n[i + 2];
      const ny = r[1] * n[i] + r[4] * n[i + 1] + r[7] * n[i + 2];
      const nz = r[2] * n[i] + r[5] * n[i + 1] + r[8] * n[i + 2];
      const scale = 127 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      outN[o] = Math.round(nx * scale);
      outN[o + 1] = Math.round(ny * scale);
      outN[o + 2] = Math.round(nz * scale);
    }
    color.array.set(from.color, first * 3);
    uv.array.set(from.uv, first * 2);
    const src = g.index!;
    for (let i = 0; i < src.count; i++)
      original[start + i] = first + src.getX(i);
    return original.subarray(start, start + src.count);
  }
  for (const g of close) {
    decode(g);
    yield;
  }
  let first = 0;
  let start = 0;
  const ranges: (Omit<FoliageStamp, "levels"> & {
    levels: (Uint32Array | null)[];
  })[] = [];
  for (const { levels, ...entry } of entries) {
    const written: (Uint32Array | null)[] = [];
    for (const g of levels) {
      if (!g) {
        written.push(null);
        continue;
      }
      const range = write(g, entry.matrix, first, start);
      first += g.getAttribute("position").count;
      start += range.length;
      written.push(range);
      yield;
    }
    ranges.push({ ...entry, levels: written });
  }
  for (const g of decoded.keys()) if (!close.includes(g)) decoded.delete(g);
  // Only the opaque wood tubes have a closed circumference. Test their
  // face planes before submission. Thin leaves and petals stay two-sided.
  const faces = new Map<Uint32Array, Float32Array>();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (const entry of ranges) {
    if (!entry.wood) continue;
    for (const range of entry.levels) {
      if (!range) continue;
      const planes = new Float32Array((range.length / 3) * 4);
      for (let i = 0, j = 0; i < range.length; i += 3, j += 4) {
        a.fromBufferAttribute(position, range[i]);
        b.fromBufferAttribute(position, range[i + 1]).sub(a);
        c.fromBufferAttribute(position, range[i + 2]).sub(a);
        b.cross(c).normalize().toArray(planes, j);
        planes[j + 3] = b.dot(a);
      }
      faces.set(range, planes);
      yield;
    }
  }
  let lastMatrix: THREE.Matrix4 | undefined;
  let hero: Uint32Array | undefined;
  return {
    geometry,
    select(
      flags: Uint8Array,
      eye: THREE.Vector3,
      margin: number,
      closeUp?: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 },
    ) {
      if (closeUp && closeUp.matrix !== lastMatrix) {
        hero = write(closeUp.geometry, closeUp.matrix, vertices, indices);
        for (const attr of [position, normal, color, uv]) {
          attr.clearUpdateRanges();
          attr.addUpdateRange(
            vertices * attr.itemSize,
            closeUp.geometry.getAttribute("position").count * attr.itemSize,
          );
          attr.needsUpdate = true;
        }
        lastMatrix = closeUp.matrix;
      }
      let count = 0;
      for (const entry of ranges) {
        const { shoots, levels } = entry;
        if (!shoots) {
          const range = levels[flags[entry.index]];
          if (!range) continue;
          const planes = faces.get(range);
          if (!planes) {
            index.array.set(range, count);
            count += range.length;
          } else {
            for (let i = 0, j = 0; i < range.length; i += 3, j += 4) {
              if (
                planes[j] * eye.x +
                  planes[j + 1] * eye.y +
                  planes[j + 2] * eye.z <
                planes[j + 3] - 0.001 - margin * Math.abs(planes[j + 2])
              )
                continue;
              index.array[count++] = range[i];
              index.array[count++] = range[i + 1];
              index.array[count++] = range[i + 2];
            }
          }
          continue;
        }
        // Expanded crowns store consecutive, equal-size shoots. Copy a run
        // at a time, omitting invisible shoots, even on the two-draw path.
        for (let i = 0; i < shoots.length; ) {
          const level = shoots[i];
          const first = i++;
          while (i < shoots.length && shoots[i] === level) i++;
          const range =
            levels[level] ??
            (level === 0 && entry.matrix === lastMatrix ? hero : null);
          if (!range) continue;
          const stride = range.length / shoots.length;
          index.array.set(range.subarray(first * stride, i * stride), count);
          count += (i - first) * stride;
        }
      }
      geometry.setDrawRange(0, count);
      index.clearUpdateRanges();
      if (count) index.addUpdateRange(0, count);
      index.needsUpdate = true;
    },
  };
}

export const GARDEN_LAYOUT = {
  lanterns: ALL_LANTERN_POSITIONS,
  // Preserve the original random sequence outside the excavation.
  fences: ORIGINAL_FENCES,
  cherry: ORIGINAL_SAKURA,
};

export const buildSpringGarden = (
  ...args: Parameters<typeof springGardenSteps>
) => finishSteps(springGardenSteps(...args));

export function* springGardenSteps(
  terrain: THREE.BufferGeometry,
  rocks: THREE.BufferGeometry,
  source: THREE.Object3D,
  compact: boolean,
  leafy: THREE.Texture,
  uniforms = createSpringUniforms(),
  seed = springDefaults.seed,
  expanded = false,
) {
  const group = new THREE.Group();
  group.name = "spring-garden";
  group.renderOrder = 100;
  const batch = yield* buildGardenBatch(
    (sink) =>
      scatterGardenSteps(
        terrain,
        rocks,
        GARDEN_LAYOUT,
        seed,
        expanded,
        compact,
        sink,
      ),
    source,
    compact,
  );
  const daylight = new THREE.Uniform(1);
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.91,
  });
  // Keep upward normals on both sides. The GLB carries a root-to-tip
  // wind weight in UV.y for both levels of detail.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.gardenPlants = { value: batch.matrices };
    shader.uniforms.gardenVertices = { value: batch.vertices };
    shader.uniforms.daylight = daylight;
    shader.uniforms.leafy = { value: leafy };
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
      #include <common>
      ${springWindGLSL}
      ${gardenVertexGLSL}
      varying float debugLod;
      varying vec3 mossUv;
      varying vec2 bentPlantXZ;
    `,
      )
      .replace("#include <beginnormal_vertex>", "")
      .replace("#include <color_vertex>", gardenLookupGLSL)
      .replace(
        "#include <begin_vertex>",
        `
      vec3 transformed = plantPosition;
      vec2 root = gardenRoot.xz;
      if(gardenRoot.w > .5) transformed.y = gardenRoot.y+(plantPosition.y-gardenRoot.y)*uHeight;
      debugLod = uDebug ? gardenRoot.w : 0.;
      float weight = bladeUv.y * bladeUv.y;
      float bend = uBend*mix(.3611,1.,step(.55,bladeUv.x))*springGust(root)*weight;
      vec3 drift = vec3(windDir.x,-.11,windDir.y)*bend;
      transformed += drift * growth;
      mossUv = vec3(plantPosition.xz, 1. - step(.2,bladeUv.x));
      bentPlantXZ = transformed.xz;
    `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
      #include <common>
      uniform sampler2D leafy;
      uniform float daylight;
      ${hillHazeGLSL}
      ${courtGLSL}
      varying float debugLod;
      varying vec3 mossUv;
      varying vec2 bentPlantXZ;
    `,
      )
      .replace(
        "#include <color_fragment>",
        `
      #include <color_fragment>
      if (inCourt(bentPlantXZ, 0.13)) discard;
      if(debugLod>.5) diffuseColor.rgb = debugLod>1.5 ? vec3(.9,.22,.04) : vec3(.03,.8,1.);
      if (mossUv.z>.5) {
        float grain = texture2D(leafy,mossUv.xy*1.37).g;
        diffuseColor.rgb *= .94+.55*grain;
      }
    `,
      )
      .replace(
        "#include <fog_fragment>",
        `
      #ifdef USE_FOG
        gl_FragColor.rgb = hillHaze(gl_FragColor.rgb, fogColor, length(vViewPosition));
      #endif
      #include <fog_fragment>
    `,
      )
      .replace(
        "#include <normal_fragment_begin>",
        "#include <normal_fragment_begin>\nnormal *= faceDirection;",
      );
  };
  material.customProgramCacheKey = () => "spring-upward-normals-v9";
  const details = new THREE.Mesh(batch.geometry, material);
  details.name = "spring-groundcover";
  details.renderOrder = 101;
  details.raycast = () => {};
  details.onBeforeRender = (renderer) =>
    batch.limit(renderer.info.render.triangles);
  group.add(details);
  const moonTint = new THREE.Color(0.56, 0.71, 0.79);
  return {
    group,
    select(
      camera: THREE.Camera,
      settings = springDefaults,
      night = 0,
      moving = false,
    ) {
      daylight.value = 1 - night;
      material.color.setRGB(1, 1, 1).lerp(moonTint, night);
      batch.select(camera, settings, moving);
      details.visible = batch.visible;
    },
    dispose() {
      batch.dispose();
      material.dispose();
    },
  };
}

type CrownFamily = "sakura" | "green";

export function crownLod(
  family: CrownFamily,
  distance: number,
  previous: number,
) {
  if (family === "green")
    return distance <=
      (previous === 0 ? WOODLAND_NEAR_EXIT_M : WOODLAND_NEAR_ENTER_M)
      ? 0
      : 1;
  if (distance <= (previous === 0 ? SAKURA_NEAR_EXIT_M : SAKURA_NEAR_ENTER_M))
    return 0;
  return distance <= (previous === 2 ? SAKURA_MID_ENTER_M : SAKURA_MID_EXIT_M)
    ? 1
    : 2;
}

const identity = new THREE.Matrix4();

// Lower mobile LODs share one indexed draw with their wood. Expand each
// prototype once, then reuse it for every placement of its silhouette.
function* expandCrown(shoots: THREE.InstancedMesh, cherry: boolean) {
  const matrix = new THREE.Matrix4();
  const tint = new THREE.Color();
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < shoots.count; i++) {
    if (i % 8 === 0) yield;
    shoots.getMatrixAt(i, matrix);
    const part = normalizeGeometryForMerge(
      shoots.geometry,
      matrix,
      tint.setScalar(shootShade(cherry, matrix.elements[13])),
      true,
    );
    if (part) parts.push(part);
  }
  const geometry = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  if (!geometry) throw new Error(`Invalid crown ${shoots.name}`);
  return geometry;
}

function shootShade(cherry: boolean, height: number) {
  return Math.min(1, cherry ? 0.86 + height * 0.02 : 0.69 + height * 0.042);
}

// A shadow texel spans several petal folds. Draw the matching mid cup at
// each full-detail instance for the depth pass, then restore its petal range.
function attachBlossomShadow(
  pass: THREE.InstancedMesh,
  mid: THREE.BufferGeometry,
) {
  const parts = [pass.geometry, mid].map(
    (g) =>
      normalizeGeometryForMerge(g, identity, DEFAULT_FALLBACK_COLOR, true)!,
  );
  const geometry = mergeGeometries(parts, false);
  if (!geometry) throw new Error("Incompatible blossom depth geometry");
  const fullCount = parts[0].index!.count;
  const depthCount = parts[1].index!.count;
  for (const part of parts) part.dispose();
  pass.geometry = geometry;
  pass.castShadow = true;
  geometry.setDrawRange(0, fullCount);
  pass.onBeforeShadow = () => geometry.setDrawRange(fullCount, depthCount);
  pass.onAfterShadow = () => geometry.setDrawRange(0, fullCount);
}

// Project tight world bounds onto one gate plane. The inner silhouettes from
// build_torii_assets.py exclude chamfers and roof tips. Returns the convex part
// that covers the box: a post (1, 2), the tie beam (3) or the lintel (4).
function gatePart(eye: THREE.Vector3, box: THREE.Box3, gateZ: number) {
  const { min, max } = box;
  const sign = min.z > eye.z ? 1 : -1;
  const near = sign > 0 ? min.z - eye.z : eye.z - max.z;
  const d = sign * (gateZ - eye.z);
  if (near < 10 || d <= 0 || d >= near) return 0;
  const far = near + max.z - min.z;
  const x0 = eye.x + (d * (min.x - eye.x)) / (min.x < eye.x ? near : far);
  const x1 = eye.x + (d * (max.x - eye.x)) / (max.x > eye.x ? near : far);
  const y0 = eye.y + (d * (min.y - eye.y)) / (min.y < eye.y ? near : far);
  const y1 = eye.y + (d * (max.y - eye.y)) / (max.y > eye.y ? near : far);
  const outer = Math.max(Math.abs(x0), Math.abs(x1));
  const inner = Math.max(x0, -x1);
  if (
    y0 > 0.3 &&
    y1 < 5.1 &&
    inner > 2.16 - 0.01 * y0 &&
    outer < 2.8 - 0.044 * y1
  )
    return x0 > 0 ? 1 : 2;
  if (outer < 3.58 && y0 > 4.06 && y1 < 4.42) return 3;
  return outer < 3.76 && y0 > 5.13 + 0.22 * (outer / 3.78) ** 2 && y1 < 5.71
    ? 4
    : 0;
}

/**
 * True if a gate hides the box from every eye between the two. Both ends must
 * look at the same convex part: a post at one end and a beam at the other leave
 * a gap in between.
 */
export function hiddenByGate(
  ahead: THREE.Vector3,
  behind: THREE.Vector3,
  box: THREE.Box3,
) {
  for (const gate of TORII_GATES) {
    const part = gatePart(ahead, box, gate.z);
    if (part && part === gatePart(behind, box, gate.z)) return true;
  }
  return false;
}

/** Vertices that can touch the bounding box of the shapes in any orientation. */
export function hullPoints(shapes: readonly THREE.BufferGeometry[]) {
  const points: THREE.Vector3[] = [];
  for (const shape of shapes) {
    const position = shape.getAttribute("position");
    for (let v = 0; v < position.count; v++)
      points.push(new THREE.Vector3().fromBufferAttribute(position, v));
  }
  const corners = new Set<THREE.Vector3>();
  for (const face of new ConvexHull().setFromPoints(points).faces) {
    let edge = face.edge;
    do {
      corners.add(edge.head().point);
      edge = edge.next;
    } while (edge !== face.edge);
  }
  return [...corners];
}

// Room for the sway in paintSprays.
const SWAY_M = 0.03;

// Longer than the corridor, so only a scaled view loses its last trees. There
// they stand under 50 px tall, behind the nearer ones.
const TREE_REACH_M = 180;

/** Trees shrink with the picture, so a phone on its side needs fewer petals. */
export function foliageDetail(viewHeight: number) {
  return Math.min(1, viewHeight / 700);
}

type ShootPass = {
  mesh: THREE.InstancedMesh;
  slots: THREE.Matrix4[];
  firstChanged: number;
  lastChanged: number;
};

type FoliageSource = {
  family: CrownFamily;
  roots: THREE.Object3D[];
  highTier: boolean;
  legacy: boolean;
  sprays?: THREE.Object3D;
  wind?: SpringUniforms;
  sharedMaterial?: THREE.Material | null;
  castShadow?: boolean;
};

// Group by shoot template rather than tree. One instance buffer spans both
// banks, all silhouettes using that template, and both walking directions.
export const createFoliageRenderer = (source: FoliageSource) =>
  finishSteps(foliageSteps(source));

function* foliageSteps({
  family,
  roots,
  highTier,
  legacy,
  sprays,
  wind = createSpringUniforms(),
  sharedMaterial,
  castShadow,
}: FoliageSource) {
  const cherry = family === "sakura";
  const placements = cherry ? SAKURA_TREE_ENTRIES : WOODLAND_TREE_ENTRIES;
  const prefix = cherry ? "sakura-trees" : "woodland";
  const sources = new Map<string, THREE.Mesh>();
  for (const root of roots)
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) sources.set(obj.name, obj);
    });
  if (sprays) swapSprays(sources, sprays, cherry, highTier);
  function mesh(name: string): THREE.Mesh {
    const obj = sources.get(name);
    if (!obj) throw new Error(`Missing foliage mesh ${name}`);
    return obj;
  }
  const source =
    sharedMaterial ??
    (cherry
      ? mesh(legacy ? "SakuraTree_HeroA" : "Sakura_VariantA_Wood")
      : mesh("Shrub_Azalea_Proto")
    ).material;
  if (!(source instanceof THREE.MeshStandardMaterial))
    throw new Error("Expected PBR foliage");
  const material = source.clone();
  configurePbrAnisotropy(material, 1);
  applyBotanicalRoughness(material, cherry ? 0.88 : 0.9);
  material.vertexColors = true;
  material.color.setHex(0xffffff);
  material.transparent = false;
  material.depthWrite = true;
  // The new blossom shapes use only opaque atlas patches. Avoid discard so
  // depth rejection can run before the PBR shader on overlapping petals.
  if (cherry && !legacy) material.alphaTest = 0;
  const daylight = sprays && paintSprays(material, cherry, wind);

  const prototypes = new Map<string, THREE.BufferGeometry>();
  function* expand(name: string) {
    const obj = mesh(name);
    if (obj instanceof THREE.InstancedMesh && !prototypes.has(name))
      prototypes.set(name, yield* expandCrown(obj, cherry));
  }
  function prototype(name: string) {
    const cached = prototypes.get(name);
    if (cached) return cached;
    const obj = mesh(name);
    const result =
      obj instanceof THREE.InstancedMesh
        ? finishSteps(expandCrown(obj, cherry))
        : normalizeGeometryForMerge(
            obj.geometry,
            identity,
            DEFAULT_FALLBACK_COLOR,
            true,
          );
    if (!result?.index) throw new Error(`Missing indexed foliage ${name}`);
    prototypes.set(name, result);
    return result;
  }

  const group = new THREE.Group();
  group.name = `${prefix}-group`;
  const passes = new Map<string, ShootPass>();
  const entries: FoliageStamp[] = [];
  const mobileCrowns = new Set<THREE.BufferGeometry>();
  const hulls = new Map<string, THREE.Vector3[]>();
  function* grow(tree: (typeof placements)[number], index: number) {
    const variant = "variant" in tree ? tree.variant : "";
    const base =
      "baseProto" in tree ? tree.baseProto : `Sakura_Variant${variant}`;
    const cedar = base === "WoodlandTree_TallCedar";
    const labels = cherry
      ? [base, "Sakura_Mid", "Sakura_Far"]
      : [base, `${base}_Far`];
    const bounds = new THREE.Box3();
    const matrix = tree.matrix;
    if (legacy) {
      const original = cherry
        ? [
            variant === "A" ? "SakuraTree_HeroA" : "SakuraTree_HeroB",
            "SakuraTree_FarLOD",
          ]
        : labels;
      const levels = original.map(prototype);
      entries.push({ index, matrix, levels });
      for (const geometry of levels) {
        geometry.computeBoundingBox();
        bounds.union(geometry.boundingBox!);
      }
      return {
        id: tree.id,
        z: tree.position[2],
        labels: original,
        bounds: bounds.applyMatrix4(matrix),
        crown: null,
      };
    }

    const wood = prototype(`${base}_Wood`);
    wood.computeBoundingBox();
    bounds.copy(wood.boundingBox!);
    entries.push({
      index,
      matrix,
      wood: true,
      levels: [wood, prototype(`${base}_WoodFar`)],
    });
    const names = cherry
      ? [
          base,
          `${base}_Canopy`,
          `Sakura_Mid_${variant}`,
          `Sakura_Far_${variant}`,
        ]
      : cedar
        ? [base, `${base}_Far`]
        : [base, `${base}_Canopy`, `${base}_Far`];
    if (!highTier) for (const name of names) yield* expand(name);
    const shoots = mesh(base);
    if (!(shoots instanceof THREE.InstancedMesh))
      throw new Error(`Missing shoot instances ${base}`);
    const local = new THREE.Matrix4();
    const shootInstances: {
      world: THREE.Matrix4;
      box: THREE.Box3;
      center: THREE.Vector3;
      shade: number;
      detailDistanceSq: number;
    }[] = [];
    const envelope = new THREE.Box3();
    for (const name of names) {
      const geometry = mesh(name).geometry;
      geometry.computeBoundingBox();
      envelope.union(geometry.boundingBox!);
    }
    const center = envelope.getCenter(new THREE.Vector3());
    const point = new THREE.Vector3();
    const shapes = names.map((name) => mesh(name).geometry);
    // Variants that share their sprays share the hull.
    const hullKey = shapes.map((shape) => shape.uuid).join();
    const hull = hulls.get(hullKey) ?? hullPoints(shapes);
    hulls.set(hullKey, hull);
    for (let i = 0; i < shoots.count; i++) {
      shoots.getMatrixAt(i, local);
      bounds.union(envelope.clone().applyMatrix4(local));
      const world = new THREE.Matrix4().multiplyMatrices(matrix, local);
      const box = new THREE.Box3();
      for (const extreme of hull)
        box.expandByPoint(point.copy(extreme).applyMatrix4(world));
      box.expandByScalar(SWAY_M);
      shootInstances.push({
        world,
        box,
        center: center.clone().applyMatrix4(world),
        shade: shootShade(cherry, local.elements[13]),
        // Stagger changes within a crown. Larger sprays keep individual petals longer.
        detailDistanceSq:
          (THREE.MathUtils.clamp(world.getMaxScaleOnAxis(), 0.85, 1.25) *
            (cherry ? 8 : 9)) **
          2,
      });
    }
    const levels = names.map((name, level) => {
      if (!highTier) return null;
      const key = `${cedar ? "cedar" : prefix}-${level}`;
      let pass = passes.get(key);
      if (!pass) {
        const instance = new THREE.InstancedMesh(
          mesh(name).geometry,
          material,
          placements.length * shoots.count,
        );
        instance.name = `${prefix}-${key}`;
        instance.frustumCulled = false;
        instance.renderOrder = level + 1;
        if (cherry && castShadow && level <= 1)
          attachBlossomShadow(instance, mesh(names[2]).geometry);
        instance.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        instance.count = 0;
        pass = {
          mesh: instance,
          slots: [],
          firstChanged: Number.POSITIVE_INFINITY,
          lastChanged: -1,
        };
        passes.set(key, pass);
        group.add(instance);
      }
      return pass;
    });
    const closeUp =
      !highTier && !cedar ? { geometry: prototype(base), matrix } : undefined;
    if (closeUp) mobileCrowns.add(closeUp.geometry);
    const choices = highTier ? null : new Uint8Array(shoots.count).fill(255);
    if (!highTier) {
      entries.push({
        index,
        shoots: choices!,
        matrix,
        levels: names.map((name, i) =>
          i === 0 && !cedar ? null : prototype(name),
        ),
      });
    }
    return {
      id: tree.id,
      z: tree.position[2],
      labels,
      bounds: bounds.applyMatrix4(matrix),
      crown: { levels, shootInstances, cedar, closeUp, choices },
    };
  }
  const trees: StepsResult<ReturnType<typeof grow>>[] = [];
  for (const [index, tree] of placements.entries()) {
    trees.push(yield* grow(tree, index));
    yield;
  }
  const shrubBounds: THREE.Box3[] = [];
  if (!cherry) {
    for (const shrub of WOODLAND_SHRUB_ENTRIES) {
      const matrix = buildPlacementMatrix(
        shrub.position,
        shrub.rotationY,
        shrub.scale,
      );
      const geometry = prototype(shrub.proto);
      geometry.computeBoundingBox();
      entries.push({
        index: placements.length + shrubBounds.length,
        matrix,
        levels: [geometry, sprays ? prototype(`${shrub.proto}_Far`) : geometry],
      });
      shrubBounds.push(geometry.boundingBox!.clone().applyMatrix4(matrix));
    }
  }
  const batch = yield* buildFoliageBatch(entries, [...mobileCrowns]);
  for (const geometry of prototypes.values())
    if (!mobileCrowns.has(geometry)) geometry.dispose();
  prototypes.clear();
  const trunks = new THREE.Mesh(batch.geometry, material);
  trunks.name = `${prefix}-indexed`;
  trunks.frustumCulled = false;
  group.add(trunks);

  const selection = new Uint8Array(placements.length + shrubBounds.length);
  const previous = new Uint8Array(selection.length).fill(255);
  const lods = new Uint8Array(trees.length).fill(1);
  const view = createViewStep(cherry ? 0 : 1 / 3);
  const { frustum, ahead, behind } = view;
  let closest = -1;
  let lastScale = 1;
  const lastEye = new THREE.Vector3(
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  const color = new THREE.Color();
  const night = cherry ? NIGHT_SAKURA_TINT : NIGHT_WOODLAND_TINT;
  const assignments: Record<string, string> = {};
  const byLod: Record<string, number> = {};
  const duplicates = trees
    .filter((tree, i) => trees.findIndex((other) => other.id === tree.id) !== i)
    .map((tree) => tree.id);

  function update(
    camera: THREE.Camera,
    blend: number,
    moving = false,
    scale = 1,
  ) {
    material.color.copy(DAY_FOLIAGE_TINT).lerp(night, blend);
    if (daylight) daylight.value = 1 - blend;
    const rescaled = scale !== lastScale;
    lastScale = scale;
    if (!view.update(camera, moving) && !rescaled) return;
    for (const pass of passes.values()) {
      pass.mesh.count = 0;
      pass.firstChanged = Number.POSITIVE_INFINITY;
      pass.lastChanged = -1;
    }
    for (let i = 0; i < shrubBounds.length; i++) {
      const slot = trees.length + i;
      const far =
        shrubBounds[i].distanceToPoint(camera.position) >
        (previous[slot] === 0 ? 14 : 12);
      selection[slot] = frustum.intersectsBox(shrubBounds[i])
        ? Number(far)
        : 255;
    }
    for (const name in byLod) byLod[name] = 0;
    let nearest = cherry ? 12 : 6;
    let changed = false;
    // Rewriting the close-up crown takes several frames of CPU time on a phone.
    // Keep the current one during a walk and pick the next at the stop.
    if (moving) {
      if (
        closest >= 0 &&
        Math.abs(trees[closest].z - camera.position.z) >= nearest
      )
        closest = -1;
    } else if (!highTier && !legacy) {
      closest = -1;
      for (let i = 0; i < trees.length; i++) {
        const { z, crown } = trees[i];
        const distance = Math.abs(z - camera.position.z);
        if (
          distance < nearest &&
          crown?.closeUp &&
          crown.shootInstances.some((shoot) => frustum.intersectsBox(shoot.box))
        ) {
          closest = i;
          nearest = distance;
        }
      }
    }
    for (let i = 0; i < trees.length; i++) {
      const tree = trees[i];
      const distance = Math.abs(tree.z - camera.position.z);
      const lod = crownLod(family, distance, lods[i]);
      lods[i] = lod;
      const label = tree.labels[Math.min(lod, tree.labels.length - 1)];
      assignments[tree.id] = label;
      byLod[label] = (byLod[label] ?? 0) + 1;
      // All placements retain a logical LOD. Suppress only bounds entirely
      // outside the current view, including when inspecting or walking back.
      const visible =
        distance < TREE_REACH_M * scale && frustum.intersectsBox(tree.bounds);
      selection[i] = visible ? Math.min(1, lod) : 255;
      const crown = tree.crown;
      if (!crown) continue;
      const { levels, shootInstances, cedar, choices } = crown;
      // Wood and shoots can simplify independently within the logical crown LOD.
      if (visible)
        selection[i] = distance / scale > (previous[i] === 0 ? 21 : 19) ? 1 : 0;
      for (let j = 0; j < shootInstances.length; j++) {
        const shoot = shootInstances[j];
        let level = 255;
        if (
          visible &&
          frustum.intersectsBox(shoot.box) &&
          !hiddenByGate(ahead, behind, shoot.box)
        ) {
          const d2 =
            camera.position.distanceToSquared(shoot.center) / scale ** 2;
          const detail =
            (highTier || closest === i) && d2 < shoot.detailDistanceSq;
          level = cedar
            ? d2 < 24 * 24
              ? 0
              : 1
            : detail
              ? 0
              : d2 < 16 * 16
                ? 1
                : cherry && d2 > 33 * 33
                  ? 3
                  : 2;
        }
        if (choices) {
          if (choices[j] !== level) {
            choices[j] = level;
            changed = true;
          }
          continue;
        }
        if (level === 255) continue;
        const pass = levels[level]!;
        const slot = pass.mesh.count++;
        if (pass.slots[slot] === shoot.world) continue;
        pass.slots[slot] = shoot.world;
        pass.firstChanged = Math.min(pass.firstChanged, slot);
        pass.lastChanged = slot;
        pass.mesh.setMatrixAt(slot, shoot.world);
        pass.mesh.setColorAt(slot, color.setScalar(shoot.shade));
      }
    }
    if (
      changed ||
      (!legacy && lastEye.distanceToSquared(camera.position) > 1e-8) ||
      selection.some((value, i) => value !== previous[i])
    ) {
      batch.select(
        selection,
        camera.position,
        view.margin,
        trees[closest]?.crown?.closeUp,
      );
      lastEye.copy(camera.position);
      previous.set(selection);
    }
    for (const { mesh, firstChanged, lastChanged } of passes.values()) {
      mesh.visible = mesh.count > 0;
      if (lastChanged < 0) continue;
      for (const attr of [mesh.instanceMatrix, mesh.instanceColor!]) {
        attr.addUpdateRange(
          firstChanged * attr.itemSize,
          (lastChanged - firstChanged + 1) * attr.itemSize,
        );
        attr.needsUpdate = true;
      }
    }
  }

  return {
    group,
    update,
    assignments,
    byLod,
    duplicates,
    dispose() {
      for (const { mesh: pass } of passes.values()) {
        if (pass.castShadow) pass.geometry.dispose();
        pass.dispose();
      }
      for (const geometry of mobileCrowns) geometry.dispose();
      batch.geometry.dispose();
      material.dispose();
    },
  };
}

function CorridorFoliage({
  sceneA,
  sceneB,
  sceneFar,
  sharedMaterial,
  scene,
  sprays,
  wind,
  legacy = false,
  highTier,
  visible,
  castShadow,
  phone,
  nightBlendRef,
  cameraMovingRef,
  auditRef,
  onGrown,
}: {
  onGrown: () => void;
  sceneA: THREE.Object3D;
  sceneB: THREE.Object3D;
  sceneFar: THREE.Object3D;
  scene: THREE.Object3D;
  sprays: THREE.Object3D;
  wind: SpringUniforms;
  sharedMaterial: THREE.Material | null;
  legacy?: boolean;
  highTier: boolean;
  visible: boolean;
  castShadow: boolean;
  phone: boolean;
  nightBlendRef: MutableRefObject<number>;
  cameraMovingRef: MutableRefObject<boolean>;
  auditRef: MutableRefObject<ToriiFoliageAuditSnapshot>;
}) {
  const build = useCallback(
    function* () {
      const sakura = yield* foliageSteps({
        family: "sakura",
        roots: [sceneA, sceneB, sceneFar],
        sprays,
        wind,
        sharedMaterial,
        highTier,
        legacy,
        castShadow,
      });
      const green = yield* foliageSteps({
        family: "green",
        roots: [scene],
        sprays,
        wind,
        highTier,
        legacy,
      });
      return {
        sakura,
        green,
        dispose() {
          sakura.dispose();
          green.dispose();
        },
      };
    },
    [
      sceneA,
      sceneB,
      sceneFar,
      scene,
      sprays,
      wind,
      sharedMaterial,
      highTier,
      legacy,
      castShadow,
    ],
  );
  const foliage = useBuiltInFrames(build, onGrown);
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  // The shadows of a new quality level were baked while the old trees still stood.
  useEffect(() => {
    if (!foliage) return;
    if (gl.shadowMap) gl.shadowMap.needsUpdate = true;
    invalidate();
  }, [foliage, gl, invalidate]);

  useFrame(({ camera, size }) => {
    if (!visible || !foliage) return;
    const { sakura, green } = foliage;
    const detail = phone ? foliageDetail(size.height) : 1;
    const blend = THREE.MathUtils.clamp(nightBlendRef.current, 0, 1);
    sakura.update(camera, blend, cameraMovingRef.current, detail);
    green.update(camera, blend, cameraMovingRef.current, detail);
    const audit = auditRef.current;
    audit.cameraZ = camera.position.z;
    if (
      audit.sakuraAssignments !== sakura.assignments ||
      audit.greenAssignments !== green.assignments
    ) {
      audit.sakuraAssignments = sakura.assignments;
      audit.greenAssignments = green.assignments;
      audit.renderedCounts.sakuraByLod = sakura.byLod;
      audit.renderedCounts.greenByLod = green.byLod;
      audit.renderedCounts.sakuraTotal = Object.keys(sakura.assignments).length;
      audit.renderedCounts.greenTotal = Object.keys(green.assignments).length;
      audit.renderedCounts.shrubsTotal = WOODLAND_SHRUB_ENTRIES.length;
      audit.missingGreenIds = WOODLAND_TREE_ENTRIES.filter(
        (tree) => !green.assignments[tree.id],
      ).map((tree) => tree.id);
      audit.missingSakuraIds = SAKURA_TREE_ENTRIES.filter(
        (tree) => !sakura.assignments[tree.id],
      ).map((tree) => tree.id);
      audit.duplicateSakuraIds = sakura.duplicates;
      audit.duplicateGreenIds = green.duplicates;
    }
    audit.gate10SakuraLod = sakura.assignments["sakura-l-10"];
    audit.gate1GreenLod = green.assignments["woodland-3"];
    publishFoliageAudit(audit);
  });
  if (!foliage) return null;
  return (
    <group visible={visible} dispose={null}>
      <primitive object={foliage.green.group} />
      <primitive object={foliage.sakura.group} />
    </group>
  );
}

export function walkwayToCourt() {
  // Extend the original paving to the stair.
  const geometry = new THREE.PlaneGeometry(WALKWAY_WIDTH, 152, 1, 2);
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (const [row, z] of [frontColumnZ + 1.95, courtFront, 18].entries()) {
    const width = row === 0 ? 4.8 : WALKWAY_WIDTH;
    for (const side of [0, 1]) {
      const i = 2 * row + side;
      const x = (side - 0.5) * width;
      position.setXY(i, x, -58 - z);
      uv.setXY(i, 0.5 + x / WALKWAY_WIDTH, (18 - z) / 152);
    }
  }
  return geometry;
}

function StoneWalkway({
  textureTier,
  visible,
  onLoaded,
}: {
  textureTier: QualityBudget["textureTier"];
  visible: boolean;
  onLoaded?: (tier: StoneTextureTier) => void;
}) {
  const effectiveTier = resolveEffectiveStoneTextureTier(textureTier);
  const [map] = useTexture(getStoneTexturePaths(effectiveTier));

  useEffect(() => {
    onLoaded?.(effectiveTier);
  }, [effectiveTier, onLoaded]);

  const pathGeometry = useMemo(walkwayToCourt, []);
  // Slabs, joints and bevels are drawn in the shader. The photo lends its grain.
  const material = useMemo(() => {
    const mat = new THREE.MeshStandardMaterial({
      map,
      roughness: 0.86,
    });
    stylizeSurface(mat, "paving");
    return mat;
  }, [map]);

  useEffect(() => {
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(...PAVING_REPEAT);
    map.anisotropy = 4;
    map.needsUpdate = true;
  }, [map]);

  useEffect(() => () => pathGeometry.dispose(), [pathGeometry]);
  useEffect(() => () => material.dispose(), [material]);

  return (
    <group name="torii-stone-walkway" visible={visible}>
      <mesh
        name="stone-paver-path"
        geometry={pathGeometry}
        material={material}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, -58]}
        receiveShadow
      />
    </group>
  );
}

function HengakuPlaques({ visible }: { visible: boolean }) {
  const atlasTexture = useMemo(() => createHengakuAtlasTexture(), []);

  const plaqueMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map: atlasTexture,
        color: atlasTexture ? "#FFFFFF" : "#1C1815",
        roughness: 0.42,
        metalness: 0.25,
      }),
    [atlasTexture],
  );

  const mergedGeometry = useMemo(() => createMergedHengakuGeometry(), []);

  useEffect(() => {
    return () => {
      mergedGeometry?.dispose();
      plaqueMaterial.dispose();
      disposeToriiTextures([atlasTexture]);
    };
  }, [mergedGeometry, plaqueMaterial, atlasTexture]);

  if (!mergedGeometry) {
    return null;
  }

  return (
    <mesh
      name="torii-hengaku-plaques"
      geometry={mergedGeometry}
      material={plaqueMaterial}
      visible={visible}
      frustumCulled={false}
    />
  );
}

export interface CameraProxyState {
  x: number;
  y: number;
  z: number;
  lookX: number;
  lookY: number;
  lookZ: number;
  fov: number;
  fade: number;
}

export interface RunCameraTransitionParams {
  prevTargetRef: MutableRefObject<CorridorRouteTarget | null>;
  target: CorridorRouteTarget;
  liveZRef: MutableRefObject<number | null>;
  viewport: ViewportProfile;
  reducedMotion: boolean;
  examLockedRef: MutableRefObject<boolean>;
  documentHiddenRef: MutableRefObject<boolean>;
  activeTimelineRef: MutableRefObject<CameraTweenHandle | null>;
  cameraMovingRef: MutableRefObject<boolean>;
  cameraProxyRef: MutableRefObject<CameraProxyState>;
  lookAtVecRef: MutableRefObject<THREE.Vector3>;
  camera: THREE.Camera;
  invalidate: () => void;
  onTransitionFade?: (opacity: number) => void;
  walker?: CorridorWalker;
  journeyId?: number;
  /** Metres that the scroll of the target page brings the view past its stop. */
  scrolled?: number;
}

export function runCameraTransition({
  prevTargetRef,
  target,
  liveZRef,
  viewport,
  reducedMotion,
  examLockedRef,
  documentHiddenRef,
  activeTimelineRef,
  cameraMovingRef,
  cameraProxyRef,
  lookAtVecRef,
  camera,
  invalidate,
  onTransitionFade,
  walker,
  journeyId,
  scrolled = 0,
}: RunCameraTransitionParams): void {
  if (examLockedRef.current) {
    walker?.freezeInPlace();
    cancelActiveCameraTween({
      tweenRef: activeTimelineRef,
      cameraMovingRef,
      liveZRef,
      currentCameraZ: camera.position.z,
      onTransitionFade,
    });
    return;
  }

  // Re-clicking the same active destination while walking simply continues the running journey
  // (still syncing viewport pitch/FOV if the window resized mid-flight),
  // unless a newer store journeyId was issued (e.g., rapid same-batch retarget 2 -> 3 -> 2).
  if (
    walker?.isMoving() &&
    prevTargetRef.current &&
    prevTargetRef.current.pathname === target.pathname &&
    prevTargetRef.current.gateIndex === target.gateIndex &&
    prevTargetRef.current.isDetail === target.isDetail &&
    (journeyId === undefined || walker.getJourneyId() === journeyId)
  ) {
    const res = walker.syncViewport(computeRestingPose(target, viewport));
    const proxy = cameraProxyRef.current;
    proxy.x = res.x;
    proxy.y = res.y;
    proxy.z = res.z;
    proxy.lookX = res.lookX;
    proxy.lookY = res.lookY;
    proxy.lookZ = res.lookZ;
    proxy.fov = res.fov;
    placeView(camera, walker, lookAtVecRef.current);
    if (
      camera instanceof THREE.PerspectiveCamera &&
      Math.abs(camera.fov - proxy.fov) > 0.01
    ) {
      camera.fov = proxy.fov;
      camera.updateProjectionMatrix();
    }
    if (!documentHiddenRef.current && !examLockedRef.current) {
      invalidate();
    }
    return;
  }

  // Leave from where the scroll had brought the view, not from the stop.
  if (
    walker &&
    liveZRef.current !== null &&
    (prevTargetRef.current?.pathname !== target.pathname ||
      (journeyId !== undefined && walker.getJourneyId() !== journeyId))
  ) {
    liveZRef.current = walker.headFor(prevTargetRef.current, target, scrolled);
  }

  const plan = planCameraTransition(
    prevTargetRef.current,
    target,
    liveZRef.current,
    viewport,
    reducedMotion,
  );
  prevTargetRef.current = target;

  if (activeTimelineRef.current) {
    activeTimelineRef.current.kill();
    activeTimelineRef.current = null;
  }

  const proxy = cameraProxyRef.current;
  const applyProxyToCamera = () => {
    camera.position.set(proxy.x, proxy.y, proxy.z);
    liveZRef.current = proxy.z;
    lookAtVecRef.current.set(proxy.lookX, proxy.lookY, proxy.lookZ);
    camera.lookAt(lookAtVecRef.current);
    if (
      camera instanceof THREE.PerspectiveCamera &&
      Math.abs(camera.fov - proxy.fov) > 0.01
    ) {
      camera.fov = proxy.fov;
      camera.updateProjectionMatrix();
    }
    if (!documentHiddenRef.current && !examLockedRef.current) {
      invalidate();
    }
  };

  onTransitionFade?.(0);
  proxy.fade = 0;

  if (walker) {
    const res = walker.applyPlan(plan, journeyId);
    proxy.x = res.x;
    proxy.y = res.y;
    proxy.z = res.z;
    proxy.lookX = res.lookX;
    proxy.lookY = res.lookY;
    proxy.lookZ = res.lookZ;
    proxy.fov = res.fov;
    cameraMovingRef.current = res.moving;
    syncCorridorJourneyProgress({
      journeyId: res.journeyId,
      phase: res.phase,
      passingGateIndex: res.passingGateIndex,
      cameraZ: res.viewZ,
      crossedGates: res.crossedGates,
    });
    applyProxyToCamera();
    // The foliage of the next frame is picked before that frame moves the camera.
    placeView(camera, walker, lookAtVecRef.current);
    return;
  }

  // Fallback for standalone unit tests calling runCameraTransition without a walker.
  if (plan.kind === "instant") {
    proxy.x = plan.toPose.position[0];
    proxy.y = plan.toPose.position[1];
    proxy.z = plan.toPose.position[2];
    proxy.lookX = plan.toPose.lookAt[0];
    proxy.lookY = plan.toPose.lookAt[1];
    proxy.lookZ = plan.toPose.lookAt[2];
    proxy.fov = plan.toPose.fov;
    cameraMovingRef.current = false;
    applyProxyToCamera();
    return;
  }

  proxy.x = plan.fromPose.position[0];
  proxy.y = plan.fromPose.position[1];
  proxy.z = liveZRef.current ?? plan.fromPose.position[2];
  proxy.lookX = plan.fromPose.lookAt[0];
  proxy.lookY = plan.fromPose.lookAt[1];
  proxy.lookZ = plan.fromPose.lookAt[2];
  proxy.fov = plan.fromPose.fov;
  cameraMovingRef.current = true;
  applyProxyToCamera();
}

export function placeView(
  camera: THREE.Camera,
  walker: CorridorWalker,
  target: THREE.Vector3,
) {
  const { position, lookAt } = walker.getCurrentPose();
  camera.position.set(...position);
  camera.lookAt(target.set(...lookAt));
}

/** Three clears needsUpdate only if a light casts shadows, so check that as well. */
export function bakesShadows(
  casting: boolean,
  shadowMap: Pick<THREE.WebGLShadowMap, "enabled" | "needsUpdate">,
) {
  return casting && shadowMap.enabled && shadowMap.needsUpdate;
}

/**
 * Three r176 stamps instance uploads with this counter and raises it before the
 * shadow pass, so the next frame would skip every shadow caster's upload.
 */
export function beginUploadFrame(renderer: THREE.WebGLRenderer) {
  renderer.info.render.frame++;
}

const WARM_UP_LIMIT_MS = 30_000;

export function ToriiCorridorScene({
  target,
  theme,
  budget,
  examLocked,
  reducedMotion = false,
  journeyId = 0,
  lastNavigationAtMs = 0,
  telemetryRecorder,
  activeRenderingRef,
  onActiveRenderingChange,
  onCameraMoving,
  onReady,
  onStoneTierLoaded,
  onAssetLoaded,
  onGateClick,
  onTransitionFade,
}: ToriiCorridorSceneProps) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    // Read on demand so paused frames, inspection cameras and resize stay current.
    Object.defineProperty(window, "__toriiShrineAudit", {
      configurable: true,
      get: () =>
        measureShrine(
          camera,
          size,
          document
            .querySelector('[data-ocid="account.header"]')
            ?.getBoundingClientRect(),
        ),
    });
    return () => {
      Reflect.deleteProperty(window, "__toriiShrineAudit");
    };
  }, [camera, size]);

  const spring = useSpringGardenControls(budget, invalidate);
  const toriiLod0 = useGLTF(ASSETS_3D.models.toriiGateLod0, false, false);
  const lanternLod0 = useGLTF(ASSETS_3D.models.stoneLanternLod0, false, false);
  const sakuraLod0 = useGLTF(ASSETS_3D.models.sakuraTreeLod0, false, false);
  const sakuraBLod0 = useGLTF(ASSETS_3D.models.sakuraTreeBLod0, false, false);
  const sakuraFarLod1 = useGLTF(ASSETS_3D.models.sakuraTreeLod1, false, false);
  const foliageSprays = useGLTF(ASSETS_3D.models.foliageSprays, false, false);
  const fenceLod0 = useGLTF(ASSETS_3D.models.shrineFenceLod0, false, false);
  const landscapeLod0 = useGLTF(
    ASSETS_3D.models.shrineLandscapeLod0,
    false,
    false,
  );
  const woodlandLod0 = useGLTF(
    ASSETS_3D.models.shrineWoodlandLod0,
    false,
    false,
  );

  // Extract the shared Sakura PBR atlas material from Hero A so Variant B & Far LOD reuse 0 extra textures.
  const sharedSakuraMaterial = useMemo(() => {
    let found: THREE.Material | null = null;
    sakuraLod0.scene.traverse((obj) => {
      if (found || !(obj instanceof THREE.Mesh)) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (mat instanceof THREE.MeshStandardMaterial && mat.map) {
        found = mat;
      }
    });
    return found;
  }, [sakuraLod0.scene]);

  const atmosphereTarget = resolveAtmosphereTarget(target.gateIndex, theme);
  const nightBlendRef = useRef<number>(atmosphereTarget);
  const lanternGlowRef = useRef<number>(atmosphereTarget === 1 ? 1 : 0);
  const atmosphereBlendingRef = useRef<boolean>(false);
  const cameraMovingRef = useRef<boolean>(false);
  const examLockedRef = useRef<boolean>(examLocked);
  examLockedRef.current = examLocked;

  const [documentHidden, setDocumentHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const documentHiddenRef = useRef<boolean>(documentHidden);

  const prevTargetRef = useRef<CorridorRouteTarget | null>(null);
  const liveZRef = useRef<number | null>(null);
  const lookAtVecRef = useRef<THREE.Vector3>(
    new THREE.Vector3(
      0,
      DESKTOP_LOOK_Y,
      ENTRANCE_OFFSET_Z - DESKTOP_LOOK_AHEAD_M,
    ),
  );
  const walkerRef = useRef<CorridorWalker>(new CorridorWalker());
  const resumedFromHiddenRef = useRef<boolean>(false);
  const pendingClickLatencyAtRef = useRef<number | null>(null);
  const petalsActiveRef = useRef<boolean>(false);
  const [domStudyPaused, setDomStudyPaused] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.toriiPetalsPause === "true",
  );
  const readyFiredRef = useRef<boolean>(false);
  const activeTimelineRef = useRef<CameraTweenHandle | null>(null);
  const prevActiveRef = useRef<boolean>(false);
  const slowIdleRef = useRef(0);
  const stillSecRef = useRef(0);
  const bakeStopShadowRef = useRef(false);
  const ambientTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(ambientTimerRef.current), []);
  const onActiveRenderingChangeRef = useRef(onActiveRenderingChange);
  onActiveRenderingChangeRef.current = onActiveRenderingChange;
  const keepRenderingInputRef = useRef<KeepRenderingParams>({
    cameraMoving: false,
    atmosphereBlending: false,
    petalsActive: false,
    examLocked: false,
    documentHidden: false,
  });
  const telemetryInputRef = useRef<RecordFrameInput>({
    deltaSec: 0,
    active: false,
    activeTier: budget.tier,
    gateIndex: target.gateIndex,
    passingGateIndex: target.gateIndex,
    travelPhase: "idle",
    journeyId,
    crossedGates: [],
    cameraZ: ENTRANCE_OFFSET_Z,
    atmosphereBlend: atmosphereTarget,
    petalsPaused: true,
    drawCalls: 0,
    triangles: 0,
  });
  const cameraProxyRef = useRef({
    x: 0,
    y: DESKTOP_EYE_Y,
    z: ENTRANCE_OFFSET_Z,
    lookX: 0,
    lookY: DESKTOP_LOOK_Y,
    lookZ: ENTRANCE_OFFSET_Z - DESKTOP_LOOK_AHEAD_M,
    fov: DESKTOP_FOV,
    fade: 0,
  });

  useEffect(() => markToriiSceneAssetsReady(), []);

  // The scene stays hidden behind the still picture until its shaders are built.
  // The sky comes first, because its light is part of every shader.
  const rootRef = useRef<THREE.Group>(null);
  const [skySettled, setSkySettled] = useState(false);
  // Counted, so that a rebuild during the warm-up starts it again.
  const [planted, setPlanted] = useState(0);
  const [grown, setGrown] = useState(0);
  const [warm, setWarm] = useState(false);
  const offscreen = spring.enabled;
  useEffect(() => {
    const root = rootRef.current;
    if (!skySettled || !planted || !grown || warm || !root) return;
    let cancelled = false;
    const show = () => {
      if (!cancelled) setWarm(true);
    };
    // If the warm-up fails, the first frame builds what is missing.
    warmUpScene(gl, scene, camera, root, offscreen, () => cancelled).then(
      show,
      show,
    );
    return () => {
      cancelled = true;
    };
  }, [skySettled, planted, grown, warm, gl, scene, camera, offscreen]);

  // A request that never answers must not hide the scene for good.
  useEffect(() => {
    if (warm) return;
    const timer = setTimeout(() => setWarm(true), WARM_UP_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [warm]);

  // Notify parent once the first complete frame is on the canvas.
  useEffect(() => {
    if (!warm || readyFiredRef.current) return;
    if (gl.shadowMap) gl.shadowMap.needsUpdate = true;
    invalidate(2);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        readyFiredRef.current = true;
        onReady?.();
        // Decoding the exam's night sky takes 70 ms, so do it before the walk there.
        if (atmosphereTarget === 0 && navigator.onLine !== false)
          preloadEnvironment("night");
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [warm, gl, onReady, invalidate, atmosphereTarget]);

  // Only trees in view cast shadows, so a resize needs new ones as well.
  const shadowBakeKey = `${budget.dynamicShadows}:${budget.secondaryShadows}:${budget.nearGate}:${size.width}x${size.height}`;

  // Re-bake the shadow map once after child InstancedGltfBatch matrices update for a new
  // shadow budget. ToriiAtmosphere re-bakes it as the sun frustum steps along the walk.
  // React prop changes that update shadowBakeKey already queue the single R3F render frame.
  useEffect(() => {
    void shadowBakeKey;
    if (gl.shadowMap) {
      gl.shadowMap.needsUpdate = true;
    }
  }, [gl, shadowBakeKey]);

  // Evict a rejected inactive stone texture when connectivity returns without re-suspending active textures.
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const activeTier = resolveEffectiveStoneTextureTier(budget.textureTier);
    const inactiveTier: StoneTextureTier =
      activeTier === "stone-1k" ? "stone-2k" : "stone-1k";
    const handleOnline = () => {
      clearStoneTextureCache([inactiveTier]);
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [budget.textureTier]);

  // An explicit pause takes precedence over the presentation selected for the route.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const syncStudyFocus = () => {
      const next = document.documentElement.dataset.toriiPetalsPause === "true";
      setDomStudyPaused((prev) => (prev === next ? prev : next));
    };
    const handlePauseEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ paused?: boolean } | null>).detail;
      if (typeof detail?.paused === "boolean") {
        setDomStudyPaused((prev) =>
          prev === detail.paused ? prev : Boolean(detail.paused),
        );
      } else {
        syncStudyFocus();
      }
    };

    syncStudyFocus();
    window.addEventListener(TORII_PETALS_PAUSE_EVENT, handlePauseEvent);

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(syncStudyFocus);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-torii-petals-pause"],
      });
    }

    return () => {
      window.removeEventListener(TORII_PETALS_PAUSE_EVENT, handlePauseEvent);
      observer?.disconnect();
    };
  }, []);

  // Pause demand-loop frames immediately when browser tab is hidden.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => {
      const hidden = document.hidden;
      documentHiddenRef.current = hidden;
      setDocumentHidden(hidden);
      if (hidden) {
        telemetryRecorder?.markInactive();
        if (activeRenderingRef) {
          activeRenderingRef.current = false;
        }
        if (prevActiveRef.current) {
          prevActiveRef.current = false;
          onActiveRenderingChangeRef.current?.(false);
        }
      } else if (!examLockedRef.current) {
        resumedFromHiddenRef.current = true;
        invalidate();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [invalidate, telemetryRecorder, activeRenderingRef]);

  // Immediately freeze any active camera walk when examLock engages.
  useEffect(() => {
    if (!examLocked) return;
    telemetryRecorder?.markInactive();
    const frozen = walkerRef.current.freezeInPlace();
    syncCorridorJourneyProgress({
      journeyId: frozen.journeyId,
      phase: "idle",
      passingGateIndex: frozen.passingGateIndex,
      cameraZ: frozen.z,
      crossedGates: frozen.crossedGates,
    });
    cancelActiveCameraTween({
      tweenRef: activeTimelineRef,
      cameraMovingRef,
      liveZRef,
      currentCameraZ: camera.position.z,
      onTransitionFade,
    });
  }, [examLocked, camera, onTransitionFade, telemetryRecorder]);

  const viewportWidth = size.width > 0 ? Math.round(size.width) : 1280;
  const viewportHeight = size.height > 0 ? Math.round(size.height) : 800;
  const viewport = useMemo(
    () => createViewportProfile(viewportWidth, viewportHeight),
    [viewportWidth, viewportHeight],
  );

  // Software renderers run below one pixel ratio and rest at home, so scrolling
  // must not make them repaint.
  const softwareRendered = useThree((state) => state.viewport.dpr < 1);
  const drifts = !reducedMotion && !softwareRendered;
  const leans = drifts && target.pathname === "/";
  const scrolled = useCallback(
    () =>
      drifts
        ? scrollApproach(target.pathname, window.scrollY, window.innerHeight)
        : 0,
    [drifts, target.pathname],
  );

  // Real-time continuous camera walker (zero setState in useFrame, wakes demand loop immediately).
  useEffect(() => {
    if (examLocked) {
      walkerRef.current.freezeInPlace();
      cancelActiveCameraTween({
        tweenRef: activeTimelineRef,
        cameraMovingRef,
        liveZRef,
        currentCameraZ: camera.position.z,
        onTransitionFade,
      });
      return;
    }
    if (lastNavigationAtMs > 0) {
      pendingClickLatencyAtRef.current = lastNavigationAtMs;
    }
    runCameraTransition({
      prevTargetRef,
      target,
      liveZRef,
      viewport,
      reducedMotion,
      examLockedRef,
      documentHiddenRef,
      activeTimelineRef,
      cameraMovingRef,
      cameraProxyRef,
      lookAtVecRef,
      camera,
      invalidate,
      onTransitionFade,
      walker: walkerRef.current,
      journeyId,
      scrolled: scrolled(),
    });
  }, [
    target,
    viewport,
    reducedMotion,
    examLocked,
    journeyId,
    lastNavigationAtMs,
    camera,
    invalidate,
    onTransitionFade,
    scrolled,
  ]);

  useEffect(() => {
    if (!drifts) return;
    const wake = () => {
      // Past the first screen the view rests, so a sleeping scene stays asleep.
      const walker = walkerRef.current;
      if (walker.driftGoal(scrolled()) !== walker.drift.z) invalidate();
    };
    window.addEventListener("scroll", wake, { passive: true });
    return () => window.removeEventListener("scroll", wake);
  }, [drifts, scrolled, invalidate]);
  useEffect(() => {
    if (!leans) return;
    const lean = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const walker = walkerRef.current;
      walker.lean = ((event.clientX / window.innerWidth) * 2 - 1) * HOME_LEAN_M;
      if (walker.lean !== walker.drift.x) invalidate();
    };
    window.addEventListener("pointermove", lean, { passive: true });
    return () => window.removeEventListener("pointermove", lean);
  }, [leans, invalidate]);

  useEffect(() => {
    return () => {
      if (activeTimelineRef.current) {
        activeTimelineRef.current.kill();
        activeTimelineRef.current = null;
      }
      if (prevActiveRef.current) {
        prevActiveRef.current = false;
        onActiveRenderingChangeRef.current?.(false);
      }
      onTransitionFade?.(0);
    };
  }, [onTransitionFade]);

  // Diagnostic camera / material inspection hook (triggered only by explicit CustomEvent).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedMaterials = new Map<
      THREE.Mesh,
      THREE.Material | THREE.Material[]
    >();
    let checkerTex: THREE.CanvasTexture | null = null;

    const restoreMaterials = () => {
      for (const [mesh, orig] of savedMaterials.entries()) {
        const current = mesh.material;
        mesh.material = orig;
        if (current !== orig && !Array.isArray(current)) {
          current.dispose();
        }
      }
      savedMaterials.clear();
      checkerTex?.dispose();
      checkerTex = null;
    };

    const handleInspect = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          position?: [number, number, number];
          lookAt?: [number, number, number];
          fov?: number;
          mode?: "normal" | "checker" | "clay";
        } | null>
      ).detail;

      if (!detail) {
        restoreMaterials();
        invalidate();
        return;
      }

      if (detail.position) {
        if (activeTimelineRef.current) {
          activeTimelineRef.current.kill();
          activeTimelineRef.current = null;
        }
        cameraMovingRef.current = false;
        const inspectLook = detail.lookAt ?? [
          lookAtVecRef.current.x,
          lookAtVecRef.current.y,
          lookAtVecRef.current.z,
        ];
        const inspectFov =
          detail.fov ??
          (camera instanceof THREE.PerspectiveCamera
            ? camera.fov
            : DESKTOP_FOV);
        walkerRef.current.setManualPose({
          position: detail.position,
          lookAt: inspectLook,
          fov: inspectFov,
        });
        liveZRef.current = detail.position[2];
        camera.position.set(
          detail.position[0],
          detail.position[1],
          detail.position[2],
        );
        if (detail.lookAt) {
          lookAtVecRef.current.set(
            detail.lookAt[0],
            detail.lookAt[1],
            detail.lookAt[2],
          );
          camera.lookAt(lookAtVecRef.current);
        }
        if (
          detail.fov !== undefined &&
          camera instanceof THREE.PerspectiveCamera
        ) {
          camera.fov = detail.fov;
          camera.updateProjectionMatrix();
        }
      }

      if (detail.mode === "normal") {
        restoreMaterials();
      } else if (detail.mode === "checker") {
        restoreMaterials();
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 256;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const cells = 8;
          const step = canvas.width / cells;
          for (let y = 0; y < cells; y += 1) {
            for (let x = 0; x < cells; x += 1) {
              ctx.fillStyle = (x + y) % 2 === 0 ? "#F2EFE9" : "#2D5A3C";
              ctx.fillRect(x * step, y * step, step, step);
            }
          }
          ctx.strokeStyle = "#D64026";
          ctx.lineWidth = 3;
          ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
        }
        checkerTex = new THREE.CanvasTexture(canvas);
        checkerTex.colorSpace = THREE.SRGBColorSpace;
        checkerTex.wrapS = THREE.RepeatWrapping;
        checkerTex.wrapT = THREE.RepeatWrapping;
        checkerTex.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
        scene.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh &&
            (obj.name === "shrine-landscape" ||
              obj.name === "shrine-terrain" ||
              obj.name.startsWith("shrine-terrain"))
          ) {
            savedMaterials.set(obj, obj.material);
            obj.material = new THREE.MeshStandardMaterial({
              map: checkerTex,
              roughness: 0.85,
              metalness: 0,
            });
          }
        });
      } else if (detail.mode === "clay") {
        restoreMaterials();
        scene.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh &&
            (obj.name.includes("woodland") ||
              obj.name.includes("sakura-trees") ||
              obj.name === "shrine-landscape" ||
              obj.name === "shrine-terrain" ||
              obj.name === "shrine-rocks")
          ) {
            const origMat = Array.isArray(obj.material)
              ? obj.material[0]
              : obj.material;
            savedMaterials.set(obj, obj.material);
            const hasAlphaCutout =
              origMat instanceof THREE.MeshStandardMaterial &&
              origMat.alphaTest > 0 &&
              origMat.map != null;
            const clayMat = new THREE.MeshStandardMaterial({
              color: "#C4C1BA",
              roughness: 0.9,
              metalness: 0,
              map: hasAlphaCutout ? origMat.map : null,
              alphaTest: hasAlphaCutout ? origMat.alphaTest : 0,
              side: origMat?.side ?? THREE.FrontSide,
            });
            if (hasAlphaCutout) {
              clayMat.customProgramCacheKey = () => "torii-inspect-clay-alpha";
              clayMat.onBeforeCompile = (shader) => {
                shader.fragmentShader = shader.fragmentShader.replace(
                  "#include <map_fragment>",
                  /* glsl */ `
                  #ifdef USE_MAP
                    float sampledAlpha = texture2D( map, vMapUv ).a;
                    diffuseColor = vec4( vec3( 0.68 ), sampledAlpha );
                  #endif
                  `,
                );
              };
            }
            obj.material = clayMat;
          }
        });
      }

      invalidate();
    };

    window.addEventListener("torii:inspect", handleInspect);
    return () => {
      window.removeEventListener("torii:inspect", handleInspect);
      restoreMaterials();
    };
  }, [camera, gl, invalidate, scene]);

  // Publish exact current-frame drawCalls & triangles (including shadow passes) AFTER gl.render completes.
  useEffect(() => {
    if (!telemetryRecorder) return;
    const prevAutoReset = gl.info.autoReset;
    const prevOnBeforeRender = scene.onBeforeRender;
    const prevOnAfterRender = scene.onAfterRender;

    gl.info.autoReset = false;

    scene.onBeforeRender = (
      renderer,
      renderedScene,
      renderedCamera,
      geometry,
      material,
      group,
    ) => {
      beginUploadFrame(renderer);
      if (renderer.getRenderTarget() === null) {
        renderer.info.reset();
      }
      prevOnBeforeRender?.call(
        scene,
        renderer,
        renderedScene,
        renderedCamera,
        geometry,
        material,
        group,
      );
    };

    scene.onAfterRender = (
      renderer,
      renderedScene,
      renderedCamera,
      geometry,
      material,
      group,
    ) => {
      prevOnAfterRender?.call(
        scene,
        renderer,
        renderedScene,
        renderedCamera,
        geometry,
        material,
        group,
      );
      if (renderer.getRenderTarget() === null) {
        telemetryRecorder.updateRenderStats(
          renderer.info.render.calls,
          renderer.info.render.triangles,
        );
      }
    };

    return () => {
      gl.info.autoReset = prevAutoReset;
      scene.onBeforeRender = prevOnBeforeRender;
      scene.onAfterRender = prevOnAfterRender;
    };
  }, [gl, scene, telemetryRecorder]);

  // Sole owner of recurring frameloop="demand" invalidation & real-time corridor walking.
  useFrame((state, delta) => {
    clearTimeout(ambientTimerRef.current);
    if (documentHiddenRef.current) {
      telemetryRecorder?.markInactive();
      if (activeRenderingRef) {
        activeRenderingRef.current = false;
      }
      if (prevActiveRef.current) {
        prevActiveRef.current = false;
        onActiveRenderingChangeRef.current?.(false);
      }
      return;
    }

    if (bakeStopShadowRef.current) {
      bakeStopShadowRef.current = false;
      state.gl.shadowMap.needsUpdate = true;
    }

    const walker = walkerRef.current;
    const wasMoving = cameraMovingRef.current;
    // On navigation the page returns to its top a few frames before the walk to
    // the new target is planned. Hold the view, or it would first step backwards.
    const leaving =
      drifts &&
      getCorridorRouteSnapshot().pathname !== prevTargetRef.current?.pathname;
    const drifting =
      !leaving && walker.driftTo(scrolled(), Math.min(delta, 0.05));
    if (walker.isMoving() && !examLockedRef.current) {
      const resumed = resumedFromHiddenRef.current;
      resumedFromHiddenRef.current = false;

      if (pendingClickLatencyAtRef.current !== null) {
        const now =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        telemetryRecorder?.recordClickToFirstFrame(
          Math.max(0, now - pendingClickLatencyAtRef.current),
        );
        pendingClickLatencyAtRef.current = null;
      }

      const stepRes = walker.step(delta, { resumedFromHidden: resumed });
      placeView(state.camera, walker, lookAtVecRef.current);
      liveZRef.current = stepRes.z;
      if (
        state.camera instanceof THREE.PerspectiveCamera &&
        Math.abs(state.camera.fov - stepRes.fov) > 0.01
      ) {
        state.camera.fov = stepRes.fov;
        state.camera.updateProjectionMatrix();
      }

      syncCorridorJourneyProgress({
        journeyId: stepRes.journeyId,
        phase: stepRes.phase,
        passingGateIndex: stepRes.passingGateIndex,
        cameraZ: stepRes.viewZ,
        crossedGates: stepRes.crossedGates,
      });

      // The shadows wait for the exact foliage of the stop.
      if (stepRes.arrived) bakeStopShadowRef.current = true;
    }

    if (drifting) placeView(state.camera, walker, lookAtVecRef.current);
    cameraMovingRef.current = walker.isMoving() || drifting;
    onCameraMoving?.(cameraMovingRef.current);
    // One more frame picks the exact foliage for the stop, even at night.
    if (wasMoving && !cameraMovingRef.current) invalidate();

    const petalsCanDrift =
      budget.petals &&
      budget.petalCount > 0 &&
      !reducedMotion &&
      !examLockedRef.current &&
      petalsActiveRef.current;

    const keepInput = keepRenderingInputRef.current;
    keepInput.cameraMoving = cameraMovingRef.current;
    keepInput.atmosphereBlending = atmosphereBlendingRef.current;
    const inTransit = keepInput.cameraMoving || keepInput.atmosphereBlending;
    slowIdleRef.current = slowIdleFrames(
      slowIdleRef.current,
      state.viewport.dpr,
      delta,
      inTransit,
    );
    stillSecRef.current = inTransit ? 0 : stillSecRef.current + delta;
    const ambientDelay = ambientFrameDelay(
      target.pathname === "/",
      stillSecRef.current,
    );
    const resting = slowIdleRef.current >= 3 || ambientDelay === null;
    keepInput.petalsActive = petalsCanDrift && !resting;
    keepInput.windActive = advanceWind(
      spring.time,
      spring.settings,
      delta,
      resting ||
        reducedMotion ||
        examLockedRef.current ||
        nightBlendRef.current >= 1,
    );
    keepInput.examLocked = examLockedRef.current;
    keepInput.documentHidden = documentHiddenRef.current;
    const keepRendering = shouldKeepRendering(keepInput);

    if (activeRenderingRef) {
      activeRenderingRef.current = keepRendering;
    }
    if (prevActiveRef.current !== keepRendering) {
      prevActiveRef.current = keepRendering;
      onActiveRenderingChangeRef.current?.(keepRendering);
    }

    if (telemetryRecorder) {
      const sample = telemetryInputRef.current;
      sample.deltaSec = delta;
      sample.active = keepRendering;
      sample.activeTier = budget.tier;
      sample.gateIndex = target.gateIndex;
      sample.passingGateIndex = walker.getPassingGateIndex();
      sample.travelPhase = walker.getPhase();
      sample.journeyId = walker.getJourneyId();
      sample.crossedGates = walker.getCrossedGates();
      sample.cameraZ = state.camera.position.z;
      sample.atmosphereBlend = nightBlendRef.current;
      sample.petalsPaused = !keepInput.petalsActive;
      sample.drawCalls = state.gl.info.render.calls;
      sample.triangles = state.gl.info.render.triangles;
      telemetryRecorder.recordFrame(sample);
    }

    if (inTransit && keepRendering) {
      invalidate();
    } else if (bakesShadows(budget.dynamicShadows, state.gl.shadowMap)) {
      // The bake takes its share of the triangle budget from the grass, so the
      // scene must not come to rest on this frame.
      invalidate();
    } else if (keepRendering && ambientDelay !== null) {
      // Measured from the start of this frame, so slow frames are not delayed.
      ambientTimerRef.current = setTimeout(invalidate, ambientDelay);
    }
  });

  const castSecondaryShadows = budget.dynamicShadows && budget.secondaryShadows;
  // Mobile high and balanced both use one indexed draw per foliage atlas.
  const highFoliageTier =
    budget.tier === "high" && budget.textureTier === "stone-2k";
  const foliageAuditRef = useRef<ToriiFoliageAuditSnapshot>({
    mode: "new",
    tier: budget.tier,
    cameraZ: ENTRANCE_OFFSET_Z,
    layoutCounts: { ...LAYOUT_COUNTS_STATIC },
    renderedCounts: {
      greenTotal: 0,
      greenByLod: {},
      shrubsTotal: 0,
      sakuraTotal: 0,
      sakuraByLod: {},
    },
    missingGreenIds: [],
    duplicateGreenIds: [],
    missingSakuraIds: [],
    duplicateSakuraIds: [],
    gate10SakuraLod: "unknown",
    gate1GreenLod: "unknown",
    sakuraAssignments: {},
    greenAssignments: {},
  });
  foliageAuditRef.current.mode = "new";
  foliageAuditRef.current.tier = budget.tier;
  const effectiveTextureTier = resolveEffectiveStoneTextureTier(
    budget.textureTier,
  );
  const activeEnvKey: "morning" | "night" =
    atmosphereTarget === 1 ? "night" : "morning";
  const loadedTextureTierRef = useRef<StoneTextureTier | null>(null);
  const loadedEnvKeyRef = useRef<"morning" | "night" | null>(null);
  const onAssetLoadedRef = useRef(onAssetLoaded);
  onAssetLoadedRef.current = onAssetLoaded;
  const activeAssetTargetRef = useRef({ effectiveTextureTier, activeEnvKey });
  activeAssetTargetRef.current = { effectiveTextureTier, activeEnvKey };

  const maybeNotifyAssetLoaded = useCallback(
    (targetTier: StoneTextureTier, targetEnv: "morning" | "night") => {
      if (
        loadedTextureTierRef.current === targetTier &&
        loadedEnvKeyRef.current === targetEnv
      ) {
        onAssetLoadedRef.current?.(`${targetTier}:${targetEnv}`);
      }
    },
    [],
  );

  const handleWalkwayLoaded = useCallback(
    (loadedTier: StoneTextureTier) => {
      loadedTextureTierRef.current = loadedTier;
      onStoneTierLoaded?.(loadedTier);
      const { effectiveTextureTier: targetTier, activeEnvKey: targetEnv } =
        activeAssetTargetRef.current;
      maybeNotifyAssetLoaded(targetTier, targetEnv);
    },
    [onStoneTierLoaded, maybeNotifyAssetLoaded],
  );

  const handleEnvLoaded = useCallback(
    (envKey: "morning" | "night") => {
      setSkySettled(true);
      loadedEnvKeyRef.current = envKey;
      const { effectiveTextureTier: targetTier, activeEnvKey: targetEnv } =
        activeAssetTargetRef.current;
      maybeNotifyAssetLoaded(targetTier, targetEnv);
    },
    [maybeNotifyAssetLoaded],
  );

  const handleGrown = useCallback(() => setGrown((n) => n + 1), []);
  const handlePlanted = useCallback(() => setPlanted((n) => n + 1), []);
  const handleEnvFailed = useCallback(() => setSkySettled(true), []);

  useEffect(() => {
    maybeNotifyAssetLoaded(effectiveTextureTier, activeEnvKey);
  }, [effectiveTextureTier, activeEnvKey, maybeNotifyAssetLoaded]);

  const petalMode = resolvePetalMode(
    target,
    spring.settings.petalStudyMode,
    examLocked || reducedMotion || domStudyPaused,
  );

  return (
    <group ref={rootRef} name="torii-corridor-scene" visible={warm}>
      {spring.enabled && (
        <Suspense fallback={null}>
          <SpringPostProcessing telemetry={telemetryRecorder} />
        </Suspense>
      )}
      <ToriiAtmosphere
        uniforms={spring.uniforms}
        settings={spring.settings}
        gateIndex={target.gateIndex}
        gateZ={target.gate.z}
        theme={theme}
        budget={budget}
        reducedMotion={reducedMotion}
        nightBlendRef={nightBlendRef}
        lanternGlowRef={lanternGlowRef}
        atmosphereBlendingRef={atmosphereBlendingRef}
        liveCameraZRef={liveZRef}
        cameraMovingRef={cameraMovingRef}
        onEnvLoaded={handleEnvLoaded}
        onEnvFailed={handleEnvFailed}
      />

      <ShrineLandscape
        lanternGlowRef={lanternGlowRef}
        uniforms={spring.uniforms}
        settings={spring.settings}
        nightBlendRef={nightBlendRef}
        cameraMovingRef={cameraMovingRef}
        scene={landscapeLod0.scene}
        visible={budget.stonePath}
        compact={spring.mobile || budget.tier === "eco"}
        onPlanted={handlePlanted}
      />
      <StoneWalkway
        textureTier={budget.textureTier}
        visible={budget.stonePath}
        onLoaded={handleWalkwayLoaded}
      />

      <UnifiedContactShadows
        lanternGlowRef={lanternGlowRef}
        visible={budget.contactShadows && budget.nearGate}
      />

      {/* Strictly 10 Torii gates (Gate 1 入口 .. Gate 10 設) in ONE merged instanced batch. */}
      <InstancedGltfBatch
        name="torii-gates"
        surface="lacquer"
        scene={toriiLod0.scene}
        transforms={ALL_TORII_GATE_TRANSFORMS}
        visible={budget.nearGate}
        castShadow={budget.dynamicShadows}
        receiveShadow
        onInstanceClick={
          onGateClick
            ? (instanceId) => {
                if (instanceId === 0) {
                  onGateClick(1);
                }
              }
            : undefined
        }
      />

      <HengakuPlaques visible={budget.nearGate} />

      {/* 22 Stone lanterns (tōrō) flanking all 10 gates + sanctuary pair + warm night ground glow pools. */}
      <InstancedGltfBatch
        name="stone-lanterns"
        surface="stone"
        scene={lanternLod0.scene}
        transforms={ALL_LANTERN_POSITIONS}
        visible={budget.nearGate}
        castShadow={castSecondaryShadows}
        receiveShadow
        emissiveGlowRef={lanternGlowRef}
      />

      {/* All 24 Tamagaki shrine fences flanking the walkway in ONE merged instanced batch. */}
      <InstancedGltfBatch
        name="shrine-fences"
        surface="lacquer"
        scene={fenceLod0.scene}
        transforms={SHRINE_FENCE_TRANSFORMS}
        visible={budget.nearGate}
        castShadow={false}
        receiveShadow
      />

      <CorridorFoliage
        scene={woodlandLod0.scene}
        sceneA={sakuraLod0.scene}
        sceneB={sakuraBLod0.scene}
        sceneFar={sakuraFarLod1.scene}
        sprays={foliageSprays.scene}
        wind={spring.uniforms}
        phone={spring.mobile}
        sharedMaterial={sharedSakuraMaterial}
        highTier={highFoliageTier}
        visible={budget.nearGate}
        castShadow={castSecondaryShadows}
        nightBlendRef={nightBlendRef}
        cameraMovingRef={cameraMovingRef}
        auditRef={foliageAuditRef}
        onGrown={handleGrown}
      />

      <SakuraPetals
        count={budget.petalCount}
        visible={budget.petals}
        paused={petalMode === "off"}
        study={petalMode === "study"}
        nightBlendRef={nightBlendRef}
        documentHidden={documentHidden}
        mobile={spring.mobile}
        settings={spring.settings}
        uniforms={spring.uniforms}
        trees={SAKURA_TREE_ENTRIES}
        audit={spring.audit}
        petalsActiveRef={petalsActiveRef}
      />
    </group>
  );
}
