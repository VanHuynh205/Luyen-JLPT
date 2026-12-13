import type { ResolvedTheme } from "@/hooks/useThemePreference";
import { Preload, useGLTF, useTexture } from "@react-three/drei";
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
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SakuraPetals, TORII_PETALS_PAUSE_EVENT } from "./SakuraPetals";
import {
  EXAM_GATE_INDEX,
  ToriiAtmosphere,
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
  computeRestingPose,
  createViewportProfile,
  planCameraTransition,
} from "./cameraRig";
import { TORII_GATES } from "./corridorMap";
import { syncCorridorJourneyProgress } from "./corridorRouteStore";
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
  WALKWAY_WIDTH,
  gardenMask,
  gardenMaskBounds,
  scatterGarden,
  walkwayEnd,
} from "./springGarden";
import {
  buildGardenBatch,
  gardenLookupGLSL,
  gardenVertexGLSL,
} from "./springGardenBatch";
import { TORII_SCENE_PALETTE } from "./tokens";
import type {
  RecordFrameInput,
  ToriiTelemetryRecorder,
} from "./toriiTelemetry";
import {
  createContactShadowTexture,
  createHengakuAtlasTexture,
  createKomorebiShadowTexture,
  disposeToriiTextures,
  getHengakuTileUv,
} from "./toriiTextures";

import {
  type SpringSettings,
  type SpringUniforms,
  advanceWind,
  createSpringUniforms,
  springDefaults,
  springWindGLSL,
  useSpringGardenControls,
} from "./springWind";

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
    calls += 3; // stone path, komorebi overlay and shared rock/Haiden pass
    calls +=
      glbBucketCounts.shrineLandscape !== undefined
        ? resolveBucketDrawCalls(glbBucketCounts.shrineLandscape)
        : 1; // sculpted shrine landscape embankments/shrubs/woodland (replaces flat ground skirt)
  }

  if (budget.contactShadows && budget.nearGate) {
    calls += 1; // UnifiedContactShadows (all Torii pillars + lanterns + sakura roots in 1 draw)
  }

  if (budget.nearGate) {
    calls += resolveBucketDrawCalls(glbBucketCounts.toriiGate); // all 13 Torii gates (1 merged instanced batch)
    calls += 1; // merged HengakuPlaques (all 10 gates front + back)
    calls += resolveBucketDrawCalls(glbBucketCounts.stoneLantern); // all 26 stone lanterns (opaque granite + emissive shoji)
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

export function resolveEffectiveStoneTextureTier(
  textureTier: QualityBudget["textureTier"],
): StoneTextureTier {
  return getStoneTextureTier(textureTier === "stone-1k");
}

export function getStoneTextureTriplet(
  tier: StoneTextureTier,
): [string, string, string] {
  const textures = ASSETS_3D.textures[tier];
  return [textures.diffuse, textures.normal, textures.roughness];
}

export function clearStoneTextureCache(
  tiers: readonly StoneTextureTier[] = ["stone-1k", "stone-2k"],
): void {
  for (const tier of tiers) {
    try {
      useTexture.clear(getStoneTextureTriplet(tier));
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

export interface PartitionedSakuraTransforms {
  readonly nearA: readonly PlacementTransform[];
  readonly nearB: readonly PlacementTransform[];
  readonly far: readonly PlacementTransform[];
}

export function partitionSakuraTransforms(
  gateZ: number,
  radiusMeters = NEAR_SAKURA_RADIUS_M,
): PartitionedSakuraTransforms {
  const nearA: PlacementTransform[] = [];
  const nearB: PlacementTransform[] = [];
  const far: PlacementTransform[] = [];
  const behindCutoff = Math.min(8, radiusMeters);
  const aheadCutoff = Math.min(22, radiusMeters);
  for (let i = 0; i < RAW_SAKURA_TRANSFORMS.length; i += 1) {
    const t = RAW_SAKURA_TRANSFORMS[i];
    const dz = t.position[2] - gateZ;
    if (dz <= behindCutoff && dz >= -aheadCutoff) {
      // Alternate Hero A & Hero B across sides & along the corridor so no adjacent pair repeats!
      if ((i + Math.floor(i / 2)) % 2 === 0) {
        nearA.push(t);
      } else {
        nearB.push(t);
      }
    } else {
      far.push(t);
    }
  }
  return { nearA, nearB, far };
}

export const NEAR_SAKURA_RADIUS_M = 30;

export function countNearSakuraTransforms(
  sortedTransforms: readonly PlacementTransform[],
  gateZ: number,
  radiusMeters = NEAR_SAKURA_RADIUS_M,
): number {
  let count = 0;
  for (let i = 0; i < sortedTransforms.length; i += 1) {
    if (Math.abs(sortedTransforms[i].position[2] - gateZ) <= radiusMeters) {
      count += 1;
    }
  }
  return count;
}

export const NEAR_SAKURA_COUNT = countNearSakuraTransforms(
  RAW_SAKURA_TRANSFORMS,
  0,
);

export function sortSakuraTransformsByGateZ(
  gateZ: number,
): readonly PlacementTransform[] {
  return [...RAW_SAKURA_TRANSFORMS].sort(
    (a, b) => Math.abs(a.position[2] - gateZ) - Math.abs(b.position[2] - gateZ),
  );
}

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
}) {
  const buckets = useMemo(
    () => buildMergedGltfBuckets(scene, materialOverride),
    [scene, materialOverride],
  );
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

  // Adjust rendered instance count in-place (e.g., farTrees toggle) with zero unmount.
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

function configurePbrAnisotropy(
  mat: THREE.Material,
  mapAniso: number,
  wrapRepeat = false,
): void {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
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

// The summit haze belongs to the bank and the blades rooted on it.
const ridgeFogGLSL = /* glsl */ `
  float ridgeFog(float x) {
    return daylight * .82 * smoothstep(16.,46.,abs(x));
  }
`;

function enhanceTerrainMacroMaterial(
  baseMat: THREE.MeshStandardMaterial,
  maxAniso: number,
  leafy: THREE.Texture,
  surface: THREE.Texture,
  mossFibers: THREE.Texture,
  daylight: THREE.Uniform<number>,
  mossMap: THREE.Uniform<THREE.DataTexture | null>,
  uniforms: SpringUniforms,
): THREE.MeshStandardMaterial {
  const mat = baseMat.clone();
  configurePbrAnisotropy(mat, Math.min(4, maxAniso), true);
  mat.vertexColors = true;
  mat.normalScale.set(1.35, 1.35);
  // Forest earth and damp moss are matte; replacing near-constant roughnessMap with scalar roughness
  // saves a full-screen texture lookup per ground fragment on mobile GPUs and software WebGL.
  mat.roughnessMap = null;
  mat.roughness = 0.92;
  // Dual-scale macro breakup on the exact same tileable Poly Haven soil+gravel map:
  // blends a low-mip rotated 0.19x macro sample (~10.5m patches) with crisp 2.0m micro soil/pebble grain
  // so distant slopes never tile visibly and close-up verge detail stays sharp without slipping.
  mat.customProgramCacheKey = () => "shrine-terrain-spring-v9";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.leafy = { value: leafy };
    shader.uniforms.mossFibers = { value: mossFibers };
    shader.uniforms.leafSurface = { value: surface };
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
      uniform sampler2D leafSurface;
      uniform sampler2D mossFibers;
      uniform float daylight;
      ${ridgeFogGLSL}
      uniform sampler2D gardenMap;
      uniform vec4 gardenBounds;
      ${springWindGLSL}
    ${shader.fragmentShader
      .replace(
        "#include <map_fragment>",
        /* glsl */ `
      #ifdef USE_MAP
        if (inCourt(bank)) discard;
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        vec2 macroUv = mat2( 0.83, -0.55, 0.55, 0.83 ) * ( vMapUv * 0.19 ) + vec2( 0.37, 0.71 );
        vec3 macroSample = texture2D( map, macroUv, 2.0 ).rgb;
        float macroLum = dot( macroSample, vec3( 0.299, 0.587, 0.114 ) );
        float macroBreakup = mix( 0.74, 1.24, smoothstep( 0.14, 0.62, macroLum ) );
        #ifdef USE_NORMALMAP
          sampledDiffuseColor.rgb *= macroBreakup;
        #else
          sampledDiffuseColor.rgb *= mix(1., macroBreakup, daylight);
        #endif
        // UVs follow arc length across the slope. A second rotated sample
        // breaks repeated leaf clusters across chunk boundaries.
        float patchiness = .5 + .24*sin(dot(bank, vec2(1.61,.64)))
          + .17*sin(dot(bank,vec2(-.75,2.27))) + .12*cos(dot(bank,vec2(4.,3.1)));
        vec2 leafUv = vMapUv * .84;
        vec3 litter = texture2D(leafy, leafUv).rgb;
        vec3 turn = texture2D(leafy, mat2(.71,-.96,.96,.71)*leafUv + .27).rgb;
        float variation = smoothstep(.18,.83,patchiness + (litter.g-.22)*.7);
        vec3 leaf = mix(turn, litter, .22+.67*variation);
        float foliageLight = mix(.72,1.,daylight);
        float cover = foliageLight * smoothstep(3.57,4.15,abs(bank.x)) * (.54+.42*variation);
        vec2 maskUV = (bank-gardenBounds.xy)/gardenBounds.zw;
        vec2 habitat = texture2D(gardenMap,maskUV).rg;
        float habitatWeight = smoothstep(-109.,-104.,bank.y)*(1.-smoothstep(6.,11.,bank.y));
        float uphill = smoothstep(5.2,9.,bank.x)*(1.-smoothstep(13.,23.,bank.x));
        cover = mix(cover,foliageLight*(.89+.10*variation),uphill);
        // A wider world-space sample retains broken colour on the upper bank
        // when the short blades and fine litter shrink below one pixel.
        vec3 slopeSample = texture2D(leafy,bank*.23).rgb;
        float slopeGrain = slopeSample.g;
        // The broad triangles beyond the trunks have stretched atlas UVs.
        // Blend world-space litter and low moss into those banks, retaining
        // the approved entrance material and the bare root pockets.
        float hill = smoothstep(6.,13.,abs(bank.x))*(1.-smoothstep(-20.,-12.,bank.y));
        // Looking down the corridor foreshortens the outward axis of
        // both hills. Stretch the grain along that axis in world space.
        vec2 crossBank = vec2(bank.y + abs(bank.x)*1.12, abs(bank.x));
        vec3 hillLeaf = texture2D(leafy,crossBank*vec2(.41,.075)).rgb;
        float grain = texture2D(mossFibers,crossBank*vec2(.94,.17)).r;
        leaf = mix(leaf, hillLeaf*(.68+.87*grain+.23*variation),hill);
        macroBreakup = mix(macroBreakup,1.,hill);
        cover = mix(cover,.98,hill);
        leaf *= 1.+uphill*smoothstep(8.,15.,bank.x)*(.12+.48*(slopeGrain-.2));
        cover *= 1.-.44*habitat.g*habitatWeight;
        vec3 spring = mix(vec3(.51,.81,.45),vec3(.43,1.08,.56),variation);
        sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, leaf * spring * macroBreakup * mix(vec3(.63,.76,.83),vec3(1.),daylight), cover);
        float matNoise = texture2D(mossFibers,bank*2.38).r;
        float mottling = texture2D(leafy,bank*.78).g;
        float moss = min(1.,uMoss*foliageLight*habitatWeight*smoothstep(.12,.72,habitat.r+.27*(variation-.5)+.48*(mottling-.22)+.32*(matNoise-.34)));
        vec3 velvet = vec3(.099,.184,.047)*(.16+1.62*matNoise+.96*mottling+.22*variation);
        sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb,velvet,moss);
        // Carry the short undergrowth through gaps between the tufts.
        // Keep the litter grain, dark root pockets and the soil at the stone edge.
        // Continue the ground material past the outermost tufts. Terrain
        // extends to -166 m and +18 m, beyond both ends of the route.
        float bankBed = smoothstep(3.60,3.92,abs(bank.x))*(1.-smoothstep(32.,38.,abs(bank.x)));
        float underleaf = (.54+.58*variation+.68*mottling+.52*grain+.48*slopeGrain);
        vec3 bed = vec3(.061,.173,.036)*underleaf*mix(1.12,.94,smoothstep(-5.,5.,bank.x));
        // Long grazing rays can pass above several banks. Carry the tip
        // colour and world-space grain through the far fade in either direction.
        float distant = max(smoothstep(8.,11.,bank.y),smoothstep(20.,40.,abs(cameraPosition.z-bank.y)));
        bed = mix(bed,vec3(.108,.238,.049)*(.48+.73*grain+.55*variation+.58*slopeGrain),distant);
        sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb,bed,
          .74*bankBed*daylight*(1.-.75*habitat.g)*(1.-.68*moss));
        // The end cap rises above the paving and continues across the axis.
        // Use world-space grass grain instead of the stretched atlas there.
        float endHill = 1.-smoothstep(${walkwayEnd.toFixed(1)},-124.,bank.y);
        float meadow = max(smoothstep(3.60,4.25,abs(bank.x)),endHill);
        float bankDistance = distance(cameraPosition.xz,bank);
        float farBed = smoothstep(12.,29.,bankDistance)
          * meadow * (1.-habitat.g*habitatWeight) * (1.-moss);
        float tuft = texture2D(leafy,bank*vec2(.63,.37),-1.35).g;
        float tips = smoothstep(.12,.52,tuft + .30*(variation-.5) + .26*(grain-.35));
        vec3 grassBed = mix(vec3(.064,.158,.032),vec3(.23,.39,.071),tips);
        grassBed = mix(grassBed,vec3(.144,.277,.053),.46*smoothstep(36.,58.,bankDistance));
        grassBed *= (.82+.28*variation+.24*slopeGrain)*mix(vec3(.45,.60,.52),vec3(1.),daylight);
        sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb,grassBed,.86*farBed);
        float bankShade = smoothstep(4.,9.,abs(bank.x))*(1.-daylight);
        sampledDiffuseColor.rgb *= mix(vec3(1.),vec3(.56,.78,.64),bankShade);
        float wave = daylight*(springGust(bank)-.4)*max(cover,farBed)*(1.-moss);
        sampledDiffuseColor.rgb *= 1.+uWave*wave;
        diffuseColor *= sampledDiffuseColor;
      #endif
      `,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `
      #include <roughnessmap_fragment>
      #if defined(USE_MAP) && defined(USE_NORMALMAP_TANGENTSPACE)
        vec3 leafProperties = texture2D(leafSurface,leafUv).rgb;
        roughnessFactor = mix(roughnessFactor,clamp(leafProperties.b,.8,.98),cover)-.024*(uWave/.105)*wave;
      #endif
    `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
      #include <normal_fragment_maps>
      #if defined(USE_MAP) && defined(USE_NORMALMAP_TANGENTSPACE)
        vec2 xy = (leafProperties.rg*2.-1.)*.72;
        normal = normalize(mix(normal,tbn*vec3(xy,sqrt(max(.01,1.-dot(xy,xy)))),cover));
      #endif
    `,
      )
      .replace(
        "#include <opaque_fragment>",
        `
      #if defined(USE_MAP)
        // A matte grassy bank should not mirror the moon at grazing angles.
        float dampBank = smoothstep(4.5,9.,abs(bank.x));
        outgoingLight -= totalSpecular*dampBank*mix(.88,.55*hill,daylight);
      #endif
      #include <opaque_fragment>
    `,
      )
      .replace(
        "#include <fog_fragment>",
        `
      #include <fog_fragment>
      #ifdef USE_FOG
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, ridgeFog(bank.x));
      #endif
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

function ShrineLandscape({
  lanternGlowRef,
  uniforms,
  settings,
  scene,
  visible,
  highDetail,
  compact,
  nightBlendRef,
}: {
  scene: THREE.Object3D;
  lanternGlowRef: MutableRefObject<number>;
  visible: boolean;
  highDetail: boolean;
  compact: boolean;
  uniforms: SpringUniforms;
  settings: SpringSettings;
  nightBlendRef: MutableRefObject<number>;
}) {
  const daylight = useMemo(
    () => new THREE.Uniform(1 - nightBlendRef.current),
    [nightBlendRef],
  );
  const gl = useThree((state) => state.gl);
  const [leafy, surface, mossFibers] = useTexture([
    ...ASSETS_3D.textures.ground,
  ]);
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
    for (const map of [leafy, surface, mossFibers]) {
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.flipY = false;
      map.needsUpdate = true;
    }
    const maxAniso = Math.min(4, gl.capabilities?.getMaxAnisotropy?.() ?? 4);
    const result: {
      terrain: {
        geometry: THREE.BufferGeometry;
        highMaterial: THREE.Material;
        fastMaterial: THREE.Material;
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
        const highMat =
          origMat instanceof THREE.MeshStandardMaterial
            ? enhanceTerrainMacroMaterial(
                origMat,
                maxAniso,
                leafy,
                surface,
                mossFibers,
                daylight,
                mossMap,
                uniforms,
              )
            : origMat.clone();
        const fastMat =
          origMat instanceof THREE.MeshStandardMaterial
            ? enhanceTerrainMacroMaterial(
                origMat,
                2,
                leafy,
                surface,
                mossFibers,
                daylight,
                mossMap,
                uniforms,
              )
            : origMat.clone();
        configurePbrAnisotropy(fastMat, 2, true);
        if (fastMat instanceof THREE.MeshStandardMaterial) {
          fastMat.vertexColors = true;
          fastMat.normalMap = null;
          fastMat.roughnessMap = null;
          fastMat.roughness = 0.92;
        }
        result.terrain = {
          geometry: geom,
          highMaterial: highMat,
          fastMaterial: fastMat,
        };
      }
    });

    if (result.rocks)
      mossMap.value = gardenMask(result.rocks.geometry, GARDEN_LAYOUT);
    const rockBatch = result.rocks
      ? mergeHaidenWithRocks(result.rocks.geometry, haiden)
      : null;
    return { ...result, mossMap, rockBatch };
  }, [
    scene,
    gl,
    leafy,
    surface,
    mossFibers,
    daylight,
    uniforms,
    hall.scene,
    glow,
  ]);

  const expanded = settings.grassDensity > 1 || settings.flowerDensity > 1;
  const understory = useMemo(
    () =>
      parts.terrain && parts.rocks
        ? buildSpringGarden(
            parts.terrain.geometry,
            parts.rocks.geometry,
            garden.scene,
            compact,
            leafy,
            uniforms,
            settings.seed,
            expanded,
          )
        : null,
    [parts, garden.scene, compact, leafy, uniforms, settings.seed, expanded],
  );
  useEffect(() => () => understory?.dispose(), [understory]);

  // Preserve the same planting through the complete Yozakura transition.
  useFrame(({ camera }) => {
    daylight.value = 1 - nightBlendRef.current;
    glow.value = lanternGlowRef.current;
    understory?.select(camera, settings, nightBlendRef.current);
  });

  useEffect(() => {
    return () => {
      parts.mossMap.value?.dispose();
      parts.terrain?.geometry.dispose();
      parts.terrain?.highMaterial.dispose();
      parts.terrain?.fastMaterial.dispose();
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
          material={
            highDetail ? parts.terrain.highMaterial : parts.terrain.fastMaterial
          }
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
  tint?: THREE.Color;
  index: number;
  matrix: THREE.Matrix4;
  levels: (THREE.BufferGeometry | null)[];
  shoots?: Uint8Array;
  wood?: boolean;
}

// Static wood, shrubs and compact mobile crowns share one draw per atlas.
// Reserve just one moving close-up crown per atlas on mobile. Only rewrite
// its vertices when the nearest tree changes, never on every walking frame.
function buildFoliageBatch(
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

  const point = new THREE.Vector3();
  const rotation = new THREE.Matrix3();
  function write(
    g: THREE.BufferGeometry,
    matrix: THREE.Matrix4,
    first: number,
    start: number,
    tint?: THREE.Color,
  ) {
    const pos = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const col = g.getAttribute("color");
    const tex = g.getAttribute("uv");
    rotation.getNormalMatrix(matrix);
    for (let i = 0; i < pos.count; i++) {
      point.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      position.setXYZ(first + i, point.x, point.y, point.z);
      point.fromBufferAttribute(n, i).applyNormalMatrix(rotation);
      normal.setXYZ(first + i, point.x, point.y, point.z);
      color.setXYZ(
        first + i,
        col.getX(i) * (tint?.r ?? 1),
        col.getY(i) * (tint?.g ?? 1),
        col.getZ(i) * (tint?.b ?? 1),
      );
      uv.setXY(first + i, tex.getX(i), tex.getY(i));
    }
    const src = g.index!;
    for (let i = 0; i < src.count; i++)
      original[start + i] = first + src.getX(i);
    return original.subarray(start, start + src.count);
  }
  let first = 0;
  let start = 0;
  const ranges = entries.map(
    ({ index, matrix, levels, shoots, wood, tint }) => ({
      wood,
      shoots,
      matrix,
      index,
      levels: levels.map((g) => {
        if (!g) return null;
        const range = write(g, matrix, first, start, tint);
        first += g.getAttribute("position").count;
        start += range.length;
        return range;
      }),
    }),
  );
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
    }
  }
  let lastMatrix: THREE.Matrix4 | undefined;
  let hero: Uint32Array | undefined;
  return {
    geometry,
    select(
      flags: Uint8Array,
      eye: THREE.Vector3,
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
                planes[j + 3] - 0.001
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

export function buildSpringGarden(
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
  const batch = buildGardenBatch(
    (sink) =>
      scatterGarden(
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
      ${ridgeFogGLSL}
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
      #include <fog_fragment>
      #ifdef USE_FOG
        float haze = ridgeFog(mossUv.x) * smoothstep(32.,46.,length(vViewPosition));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, haze);
      #endif
    `,
      )
      .replace(
        "#include <normal_fragment_begin>",
        "#include <normal_fragment_begin>\nnormal *= faceDirection;",
      );
  };
  material.customProgramCacheKey = () => "spring-upward-normals-v8";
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
    select(camera: THREE.Camera, settings = springDefaults, night = 0) {
      daylight.value = 1 - night;
      material.color.setRGB(1, 1, 1).lerp(moonTint, night);
      batch.select(camera, settings);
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
function expandCrown(shoots: THREE.InstancedMesh, cherry: boolean) {
  const matrix = new THREE.Matrix4();
  const tint = new THREE.Color();
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < shoots.count; i++) {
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

// Project tight world bounds onto intervening gate planes. The inner
// silhouettes from build_torii_assets.py exclude chamfers and roof tips.
function behindGate(eye: THREE.Vector3, box: THREE.Box3) {
  const { min, max } = box;
  const sign = min.z > eye.z ? 1 : -1;
  const near = sign > 0 ? min.z - eye.z : eye.z - max.z;
  if (near < 10) return false;
  const far = near + max.z - min.z;
  const left = (min.x - eye.x) / (min.x < eye.x ? near : far);
  const right = (max.x - eye.x) / (max.x > eye.x ? near : far);
  const bottom = (min.y - eye.y) / (min.y < eye.y ? near : far);
  const top = (max.y - eye.y) / (max.y > eye.y ? near : far);
  for (const gate of TORII_GATES) {
    const d = sign * (gate.z - eye.z);
    if (d <= 0 || d >= near) continue;
    const x0 = eye.x + d * left;
    const x1 = eye.x + d * right;
    const y0 = eye.y + d * bottom;
    const y1 = eye.y + d * top;
    const outer = Math.max(Math.abs(x0), Math.abs(x1));
    const inner = Math.max(x0, -x1);
    if (
      (y0 > 0.3 &&
        y1 < 5.1 &&
        inner > 2.16 - 0.01 * y0 &&
        outer < 2.8 - 0.044 * y1) ||
      (outer < 3.58 && y0 > 4.06 && y1 < 4.42) ||
      (outer < 3.76 && y0 > 5.13 + 0.22 * (outer / 3.78) ** 2 && y1 < 5.71)
    )
      return true;
  }
  return false;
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
  sharedMaterial?: THREE.Material | null;
  castShadow?: boolean;
};

// Group by shoot template rather than tree. One instance buffer spans both
// banks, all silhouettes using that template, and both walking directions.
export function createFoliageRenderer({
  family,
  roots,
  highTier,
  legacy,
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

  const prototypes = new Map<string, THREE.BufferGeometry>();
  function prototype(name: string) {
    const cached = prototypes.get(name);
    if (cached) return cached;
    const obj = mesh(name);
    const result =
      obj instanceof THREE.InstancedMesh
        ? expandCrown(obj, cherry)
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
  const trees = placements.map((tree, index) => {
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
    const vertices = names.map((name) =>
      mesh(name).geometry.getAttribute("position"),
    );
    for (let i = 0; i < shoots.count; i++) {
      shoots.getMatrixAt(i, local);
      bounds.union(envelope.clone().applyMatrix4(local));
      const world = new THREE.Matrix4().multiplyMatrices(matrix, local);
      const box = new THREE.Box3();
      for (const positions of vertices) {
        for (let v = 0; v < positions.count; v++)
          box.expandByPoint(
            point.fromBufferAttribute(positions, v).applyMatrix4(world),
          );
      }
      shootInstances.push({
        world,
        box,
        center: center.clone().applyMatrix4(world),
        shade: shootShade(cherry, local.elements[13]),
        // Stagger changes within a crown. Larger sprays keep individual petals longer.
        detailDistanceSq:
          (THREE.MathUtils.clamp(world.getMaxScaleOnAxis(), 0.85, 1.25) *
            (cherry ? 10 : 9)) **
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
  });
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
        levels: [geometry],
      });
      shrubBounds.push(geometry.boundingBox!.clone().applyMatrix4(matrix));
    }
  }
  const batch = buildFoliageBatch(entries, [...mobileCrowns]);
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
  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  const lastEye = new THREE.Vector3(
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  const lastView = new THREE.Matrix4().multiplyScalar(0);
  const color = new THREE.Color();
  const night = cherry ? NIGHT_SAKURA_TINT : NIGHT_WOODLAND_TINT;
  const assignments: Record<string, string> = {};
  const byLod: Record<string, number> = {};
  const duplicates = trees
    .filter((tree, i) => trees.findIndex((other) => other.id === tree.id) !== i)
    .map((tree) => tree.id);

  function update(camera: THREE.Camera, blend: number) {
    material.color.copy(DAY_FOLIAGE_TINT).lerp(night, blend);
    camera.updateMatrixWorld();
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (lastView.equals(view)) return;
    lastView.copy(view);
    frustum.setFromProjectionMatrix(view);
    for (const pass of passes.values()) {
      pass.mesh.count = 0;
      pass.firstChanged = Number.POSITIVE_INFINITY;
      pass.lastChanged = -1;
    }
    for (let i = 0; i < shrubBounds.length; i++)
      selection[trees.length + i] = frustum.intersectsBox(shrubBounds[i])
        ? 0
        : 255;
    for (const name in byLod) byLod[name] = 0;
    let closest = -1;
    let nearest = cherry ? 12 : 6;
    let changed = false;
    if (!highTier && !legacy) {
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
      const visible = frustum.intersectsBox(tree.bounds);
      selection[i] = visible ? Math.min(1, lod) : 255;
      const crown = tree.crown;
      if (!crown) continue;
      const { levels, shootInstances, cedar, choices } = crown;
      // Wood and shoots can simplify independently within the logical crown LOD.
      if (visible)
        selection[i] = distance > (previous[i] === 0 ? 21 : 19) ? 1 : 0;
      for (let j = 0; j < shootInstances.length; j++) {
        const shoot = shootInstances[j];
        let level = 255;
        if (
          visible &&
          frustum.intersectsBox(shoot.box) &&
          !behindGate(camera.position, shoot.box)
        ) {
          const d2 = camera.position.distanceToSquared(shoot.center);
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
      batch.select(selection, camera.position, trees[closest]?.crown?.closeUp);
      lastEye.copy(camera.position);
      previous.set(selection);
    }
    for (const { mesh, firstChanged, lastChanged } of passes.values()) {
      mesh.visible = mesh.count > 0;
      if (lastChanged < 0) continue;
      for (const attr of [mesh.instanceMatrix, mesh.instanceColor!]) {
        attr.clearUpdateRanges();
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
  legacy = false,
  highTier,
  visible,
  castShadow,
  nightBlendRef,
  auditRef,
}: {
  sceneA: THREE.Object3D;
  sceneB: THREE.Object3D;
  sceneFar: THREE.Object3D;
  scene: THREE.Object3D;
  sharedMaterial: THREE.Material | null;
  legacy?: boolean;
  highTier: boolean;
  visible: boolean;
  castShadow: boolean;
  nightBlendRef: MutableRefObject<number>;
  auditRef: MutableRefObject<ToriiFoliageAuditSnapshot>;
}) {
  const sakura = useMemo(
    () =>
      createFoliageRenderer({
        family: "sakura",
        roots: [sceneA, sceneB, sceneFar],
        sharedMaterial,
        highTier,
        legacy,
        castShadow,
      }),
    [sceneA, sceneB, sceneFar, sharedMaterial, highTier, legacy, castShadow],
  );
  const green = useMemo(
    () =>
      createFoliageRenderer({
        family: "green",
        roots: [scene],
        highTier,
        legacy,
      }),
    [scene, highTier, legacy],
  );
  useEffect(() => () => sakura.dispose(), [sakura]);
  useEffect(() => () => green.dispose(), [green]);

  useFrame(({ camera }) => {
    if (!visible) return;
    const blend = THREE.MathUtils.clamp(nightBlendRef.current, 0, 1);
    sakura.update(camera, blend);
    green.update(camera, blend);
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
  return (
    <group visible={visible} dispose={null}>
      <primitive object={green.group} />
      <primitive object={sakura.group} />
    </group>
  );
}

export function walkwayToCourt() {
  // Extend the original paving to the stair with the same tile phase on both passes.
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
  nightBlendRef,
  onLoaded,
}: {
  textureTier: QualityBudget["textureTier"];
  visible: boolean;
  nightBlendRef: MutableRefObject<number>;
  onLoaded?: (tier: StoneTextureTier) => void;
}) {
  const effectiveTier = resolveEffectiveStoneTextureTier(textureTier);
  const textureInput = useMemo(() => {
    const texturePaths = ASSETS_3D.textures[effectiveTier];
    return {
      map: texturePaths.diffuse,
      normalMap: texturePaths.normal,
      roughnessMap: texturePaths.roughness,
    };
  }, [effectiveTier]);
  const stoneMaps = useTexture(textureInput);

  useEffect(() => {
    onLoaded?.(effectiveTier);
  }, [effectiveTier, onLoaded]);

  const komorebiTexture = useMemo(() => createKomorebiShadowTexture(), []);
  const komorebiMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  const pathGeometry = useMemo(walkwayToCourt, []);
  const komorebiGeometry = useMemo(walkwayToCourt, []);

  useEffect(() => {
    stoneMaps.map.colorSpace = THREE.SRGBColorSpace;
    stoneMaps.normalMap.colorSpace = THREE.NoColorSpace;
    stoneMaps.roughnessMap.colorSpace = THREE.NoColorSpace;

    for (const tex of [
      stoneMaps.map,
      stoneMaps.normalMap,
      stoneMaps.roughnessMap,
    ]) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 46);
      tex.anisotropy = 4;
      tex.needsUpdate = true;
    }
  }, [stoneMaps.map, stoneMaps.normalMap, stoneMaps.roughnessMap]);

  useEffect(() => {
    if (komorebiTexture) {
      komorebiTexture.repeat.set(2, 26);
      komorebiTexture.needsUpdate = true;
    }
  }, [komorebiTexture]);

  useEffect(() => {
    return () => {
      pathGeometry.dispose();
      komorebiGeometry.dispose();
      disposeToriiTextures([komorebiTexture]);
    };
  }, [pathGeometry, komorebiGeometry, komorebiTexture]);

  useFrame(() => {
    if (komorebiMatRef.current) {
      komorebiMatRef.current.opacity =
        0.2 * (1 - Math.min(1, Math.max(0, nightBlendRef.current)) * 0.9);
    }
  });

  return (
    <group name="torii-stone-walkway" visible={visible}>
      <mesh
        name="stone-paver-path"
        geometry={pathGeometry}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, -58]}
        receiveShadow
      >
        <meshStandardMaterial
          map={stoneMaps.map}
          normalMap={stoneMaps.normalMap}
          roughnessMap={stoneMaps.roughnessMap}
          roughness={0.88}
          metalness={0.04}
        />
      </mesh>

      {komorebiTexture && (
        <mesh
          name="komorebi-overlay"
          geometry={komorebiGeometry}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.003, -58]}
          renderOrder={1}
        >
          <meshBasicMaterial
            ref={komorebiMatRef}
            map={komorebiTexture}
            transparent
            opacity={0.2}
            depthWrite={false}
            blending={THREE.MultiplyBlending}
          />
        </mesh>
      )}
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
    proxy.y = res.y;
    proxy.lookY = res.lookY;
    proxy.lookZ = res.lookZ;
    proxy.fov = res.fov;
    camera.position.set(proxy.x, proxy.y, proxy.z);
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
    return;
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
      cameraZ: res.z,
      crossedGates: res.crossedGates,
    });
    applyProxyToCamera();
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

  // Notify parent once the scene mounts with all GLTFs resolved.
  useEffect(() => {
    if (!readyFiredRef.current) {
      readyFiredRef.current = true;
      markToriiSceneAssetsReady();
      onReady?.();
      if (!documentHiddenRef.current) {
        invalidate();
      }
    }
  }, [onReady, invalidate]);

  const shadowBakeKey = `${target.gate.z}:${budget.dynamicShadows}:${budget.secondaryShadows}:${budget.nearGate}`;

  // Re-bake the static directional shadow map once after child InstancedGltfBatch matrices
  // and ToriiAtmosphere sun frustum update for the active gate or shadow budget.
  // React prop changes that update shadowBakeKey already queue the single R3F render frame.
  useEffect(() => {
    void shadowBakeKey;
    if (gl.shadowMap) {
      gl.shadowMap.needsUpdate = true;
    }
  }, [gl, shadowBakeKey]);

  // Evict rejected inactive stone-texture triplet when connectivity returns without re-suspending active textures.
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
  ]);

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

    const walker = walkerRef.current;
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
      state.camera.position.set(stepRes.x, stepRes.y, stepRes.z);
      liveZRef.current = stepRes.z;
      lookAtVecRef.current.set(stepRes.lookX, stepRes.lookY, stepRes.lookZ);
      state.camera.lookAt(lookAtVecRef.current);
      if (
        state.camera instanceof THREE.PerspectiveCamera &&
        Math.abs(state.camera.fov - stepRes.fov) > 0.01
      ) {
        state.camera.fov = stepRes.fov;
        state.camera.updateProjectionMatrix();
      }
      cameraMovingRef.current = stepRes.moving;

      syncCorridorJourneyProgress({
        journeyId: stepRes.journeyId,
        phase: stepRes.phase,
        passingGateIndex: stepRes.passingGateIndex,
        cameraZ: stepRes.z,
        crossedGates: stepRes.crossedGates,
      });

      if (stepRes.arrived && state.gl.shadowMap) {
        state.gl.shadowMap.needsUpdate = true;
      }
    }

    const petalsCanDrift =
      budget.petals &&
      budget.petalCount > 0 &&
      !reducedMotion &&
      !examLockedRef.current &&
      petalsActiveRef.current;

    const keepInput = keepRenderingInputRef.current;
    keepInput.cameraMoving = cameraMovingRef.current;
    keepInput.atmosphereBlending = atmosphereBlendingRef.current;
    slowIdleRef.current = slowIdleFrames(
      slowIdleRef.current,
      state.viewport.dpr,
      delta,
      keepInput.cameraMoving || keepInput.atmosphereBlending,
    );
    const resting = slowIdleRef.current >= 3;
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

    if (keepRendering) {
      invalidate();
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
      loadedEnvKeyRef.current = envKey;
      const { effectiveTextureTier: targetTier, activeEnvKey: targetEnv } =
        activeAssetTargetRef.current;
      maybeNotifyAssetLoaded(targetTier, targetEnv);
    },
    [maybeNotifyAssetLoaded],
  );

  useEffect(() => {
    maybeNotifyAssetLoaded(effectiveTextureTier, activeEnvKey);
  }, [effectiveTextureTier, activeEnvKey, maybeNotifyAssetLoaded]);

  const petalMode = resolvePetalMode(
    target,
    spring.settings.petalStudyMode,
    examLocked || reducedMotion || domStudyPaused,
  );

  return (
    <group name="torii-corridor-scene">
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
      />

      <ShrineLandscape
        lanternGlowRef={lanternGlowRef}
        uniforms={spring.uniforms}
        settings={spring.settings}
        nightBlendRef={nightBlendRef}
        scene={landscapeLod0.scene}
        visible={budget.stonePath}
        highDetail={budget.tier !== "eco"}
        compact={spring.mobile || budget.tier === "eco"}
      />
      <StoneWalkway
        textureTier={budget.textureTier}
        visible={budget.stonePath}
        nightBlendRef={nightBlendRef}
        onLoaded={handleWalkwayLoaded}
      />

      <UnifiedContactShadows
        lanternGlowRef={lanternGlowRef}
        visible={budget.contactShadows && budget.nearGate}
      />

      {/* Strictly 10 Torii gates (Gate 1 入口 .. Gate 10 設) in ONE merged instanced batch. */}
      <InstancedGltfBatch
        name="torii-gates"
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
        sharedMaterial={sharedSakuraMaterial}
        highTier={highFoliageTier}
        visible={budget.nearGate}
        castShadow={castSecondaryShadows}
        nightBlendRef={nightBlendRef}
        auditRef={foliageAuditRef}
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

      <Preload all />
    </group>
  );
}
